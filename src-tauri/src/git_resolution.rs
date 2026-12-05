// Read Git's exact conflict stages and perform reviewed index-only hunk updates.
use crate::{
    encoding, files,
    git::{self, Action, DiffSide, Repository, Status},
    local_tools,
};
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path, sync::atomic::AtomicBool};

const PATCH_LIMIT: u64 = 512 * 1024;
const OUTPUT: u64 = 1024 * 1024;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Read {
    Overview,
    Remotes,
    Conflict {
        path: String,
        encoding: Option<String>,
    },
    Hunks {
        path: String,
        mode: String,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ResultData {
    Overview(crate::advanced_git::Overview),
    Remotes(Vec<crate::advanced_git::RemoteConfig>),
    Conflict(Conflict),
    Hunks(Hunks),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    base: Stage,
    current: Stage,
    incoming: Stage,
    working: DiffSide,
    stamp: String,
    operation: Option<&'static str>,
    code: String,
}

#[derive(Serialize)]
struct Stage {
    number: usize,
    oid: Option<String>,
    commit: Option<String>,
    content: DiffSide,
}

#[derive(Serialize)]
pub struct Hunks {
    stamp: String,
    rows: Vec<Hunk>,
}

#[derive(Serialize)]
struct Hunk {
    number: usize,
    title: String,
    preview: String,
}

struct StageRecord {
    mode: String,
    oid: String,
}

/// Runs the selected bounded read, with repository identity already authorized by the caller.
pub fn read(repo: &Repository, request: &Read) -> Result<ResultData, String> {
    match request {
        Read::Overview => crate::advanced_git::overview(repo).map(ResultData::Overview),
        Read::Remotes => crate::advanced_git::remote_configs(repo).map(ResultData::Remotes),
        Read::Conflict { path, encoding } => {
            conflict(repo, path, encoding.as_deref()).map(ResultData::Conflict)
        }
        Read::Hunks { path, mode } => hunks(repo, path, mode).map(ResultData::Hunks),
    }
}

/// Rejects historical, Git metadata and outside-worktree paths before native lookups.
fn scoped_path(repo: &Repository, path: &str) -> Result<(), String> {
    let candidate = repo.root.join(files::relative(path)?);
    if !candidate.starts_with(&repo.scope) {
        return Err("path_outside_workspace".into());
    }
    match std::fs::symlink_metadata(&candidate) {
        Ok(meta) if meta.is_file() && !meta.is_symlink() => {
            if files::existing(&repo.root, path)?.starts_with(&repo.scope) {
                Ok(())
            } else {
                Err("path_outside_workspace".into())
            }
        }
        Ok(_) => Err("regular_file_required".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("file_unavailable".into()),
    }
}

/// Reads unmerged stage records for one exact path. Missing sides stay distinct from empty blobs.
fn stages(repo: &Repository, path: &str) -> Result<([Option<StageRecord>; 3], String), String> {
    scoped_path(repo, path)?;
    let raw = git::command(
        &repo.root,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--unmerged",
            "-z",
            "--",
            path,
        ],
        OUTPUT,
        None,
        None,
    )?;
    if raw.is_empty() {
        return Err("git_conflict_changed".into());
    }
    let mut sides = [None, None, None];
    for entry in std::str::from_utf8(&raw)
        .map_err(|_| "git_advanced_output")?
        .split_terminator('\0')
    {
        let (header, filename) = entry.split_once('\t').ok_or("git_advanced_output")?;
        let record: Vec<_> = header.split_ascii_whitespace().collect();
        let [mode, oid, number] = record.as_slice() else {
            return Err("git_advanced_output".into());
        };
        let number = number.parse::<usize>().map_err(|_| "git_advanced_output")?;
        if filename != path
            || !(1..=3).contains(&number)
            || !git::object_id(oid)
            || sides[number - 1].is_some()
        {
            return Err("git_advanced_output".into());
        }
        sides[number - 1] = Some(StageRecord {
            mode: (*mode).into(),
            oid: (*oid).into(),
        });
    }
    Ok((sides, git::fingerprint(&raw)))
}

/// Resolves a known operation ref for display. Its absence never substitutes for a stage object.
fn operation_oid(repo: &Repository, name: &str) -> Option<String> {
    let raw = git::command(
        &repo.root,
        &["rev-parse", "--verify", name],
        4096,
        None,
        None,
    )
    .ok()?;
    let value = git::line(&raw).ok()?;
    git::object_id(value).then(|| value.to_owned())
}

/// Returns the actual three immutable stage objects plus the versioned working resolution.
fn conflict(repo: &Repository, path: &str, codec: Option<&str>) -> Result<Conflict, String> {
    let status = git::status(repo, false)?;
    let (records, stamp) = stages(repo, path)?;
    let code = status
        .changes
        .iter()
        .find(|row| row.path == path && row.conflict)
        .map(|row| format!("{}{}", row.index, row.worktree))
        .ok_or("git_conflict_changed")?;
    let (current_label, incoming_label, incoming_ref) = match status.operation {
        Some("rebase") => (
            "目标基线与已重放提交",
            "正在重放的提交",
            Some("REBASE_HEAD"),
        ),
        Some("merge") => ("当前 HEAD", "合并来源", Some("MERGE_HEAD")),
        Some("cherry-pick") => ("当前 HEAD", "正在拣选的提交", Some("CHERRY_PICK_HEAD")),
        Some("revert") => ("当前 HEAD", "反向变更侧", Some("REVERT_HEAD")),
        _ => ("当前侧 · Stage 2", "对方侧 · Stage 3", None),
    };
    let side = |number, label, commit| -> Result<Stage, String> {
        let record: Option<&StageRecord> = records.get(number - 1).and_then(Option::as_ref);
        let content = match record {
            Some(entry) if matches!(entry.mode.as_str(), "100644" | "100755") => {
                git::object_with_cancel(repo, label, path, &entry.oid, codec, None)?
            }
            Some(_) => DiffSide {
                label,
                path: path.into(),
                kind: "object",
                encoding: None,
                text: None,
                version: None,
            },
            None => git::side(label, path.into(), None, codec),
        };
        Ok(Stage {
            number,
            oid: record.map(|value| value.oid.clone()),
            commit,
            content,
        })
    };
    let base = side(1, "共同基线 · Stage 1", None)?;
    let current = side(2, current_label, status.head.clone())?;
    let incoming = side(
        3,
        incoming_label,
        incoming_ref.and_then(|name| operation_oid(repo, name)),
    )?;
    let working = git::side("工作区结果", path.into(), git::working(repo, path)?, codec);
    if stages(repo, path)?.1 != stamp {
        return Err("git_conflict_changed".into());
    }
    Ok(Conflict {
        base,
        current,
        incoming,
        working,
        stamp,
        operation: status.operation,
        code,
    })
}

/// Applies one explicitly chosen side, deletion or edited result and stages only that path.
pub(crate) fn resolve(
    repo: &Repository,
    snapshot: &Status,
    index: &[u8],
    request: &Action,
    cancel: &AtomicBool,
) -> Result<(), String> {
    if !request.confirmed || request.paths.len() != 1 {
        return Err("git_confirmation_required".into());
    }
    let path = &request.paths[0];
    let mut written = false;
    let result = git::update_index(repo, snapshot, index, |alternate| {
        let (records, stamp) = stages(repo, path)?;
        if request.options.expected.as_deref() != Some(stamp.as_str()) {
            return Err("git_conflict_changed".into());
        }
        let bytes = git::working(repo, path)?;
        if bytes
            .as_ref()
            .is_some_and(|value| value.len() as u64 > git::BLOB_LIMIT)
            || bytes.as_deref().map(git::fingerprint).as_deref() != request.version.as_deref()
        {
            return Err("git_working_version_changed".into());
        }
        if records
            .iter()
            .flatten()
            .any(|entry| !matches!(entry.mode.as_str(), "100644" | "100755"))
        {
            return Err("git_conflict_special_type".into());
        }
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("git_cancelled".into());
        }
        if let Some(kind @ ("current" | "incoming")) = request.options.strategy.as_deref() {
            let side = if kind == "current" { 1 } else { 2 };
            let Some(entry) = &records[side] else {
                git::command(
                    &repo.root,
                    &["--literal-pathspecs", "rm", "--force", "--", path],
                    OUTPUT,
                    None,
                    Some(alternate),
                )?;
                written = true;
                return Ok(());
            };
            let flag = if side == 1 { "--ours" } else { "--theirs" };
            git::command(
                &repo.root,
                &["--literal-pathspecs", "checkout", flag, "--", path],
                OUTPUT,
                None,
                Some(alternate),
            )?;
            written = true;
            let file_mode = if entry.mode == "100755" {
                "--chmod=+x"
            } else {
                "--chmod=-x"
            };
            // Populate Git's worktree stat data so a subsequent merge abort can safely replace this file.
            git::command(
                &repo.root,
                &[
                    "--literal-pathspecs",
                    "-c",
                    "core.fsmonitor=false",
                    "add",
                    file_mode,
                    "--",
                    path,
                ],
                OUTPUT,
                None,
                Some(alternate),
            )?;
            // An asymmetric clean/smudge filter must not silently stage a different object.
            let actual = git::command(
                &repo.root,
                &[
                    "--literal-pathspecs",
                    "ls-files",
                    "--stage",
                    "-z",
                    "--",
                    path,
                ],
                OUTPUT,
                None,
                Some(alternate),
            )?;
            let expected = format!("{} {} 0\t{path}\0", entry.mode, entry.oid);
            if actual != expected.as_bytes() {
                return Err("git_conflict_changed".into());
            }
        } else if request.options.strategy.as_deref() == Some("manual") {
            let version = request
                .version
                .as_deref()
                .ok_or("git_conflict_text_required")?;
            let text = request
                .options
                .result
                .as_deref()
                .ok_or("git_conflict_text_required")?;
            if text.len() as u64 > git::BLOB_LIMIT
                || text.lines().any(|line| {
                    ["<<<<<<< ", "||||||| ", ">>>>>>> "]
                        .iter()
                        .any(|marker| line.starts_with(marker))
                })
                || git::side(
                    "工作区结果",
                    path.into(),
                    bytes,
                    request.options.encoding.as_deref(),
                )
                .kind
                    != "text"
            {
                return Err("git_conflict_text_required".into());
            }
            files::save(
                &repo.root,
                files::SaveInput {
                    name: path.to_owned(),
                    version: version.to_owned(),
                    text: text.replace("\r\n", "\n").replace('\r', "\n"),
                    read_encoding: request.options.encoding.clone(),
                    encoding: None,
                    eol: None,
                    bom: None,
                    new_file: None,
                },
            )?;
            written = true;
            git::command(
                &repo.root,
                &[
                    "--literal-pathspecs",
                    "-c",
                    "core.fsmonitor=false",
                    "add",
                    "--",
                    path,
                ],
                OUTPUT,
                None,
                Some(alternate),
            )?;
        } else {
            return Err("invalid_git_action".into());
        }
        Ok(())
    });
    result.map_err(|error| {
        if written {
            "git_resolution_written".into()
        } else {
            error
        }
    })
}

/// Generates Git's normalized patch without executing external diffs, textconv or clean filters.
fn patch(
    repo: &Repository,
    path: &str,
    mode: &str,
    index: Option<&Path>,
) -> Result<Vec<u8>, String> {
    scoped_path(repo, path)?;
    if mode == "working" {
        // An automatic preview never invokes a clean filter. Refuse staging a patch that would
        // bypass the repository's explicitly configured file conversion.
        let attributes = git::command(
            &repo.root,
            &[
                "--literal-pathspecs",
                "check-attr",
                "-z",
                "filter",
                "--",
                path,
            ],
            16 * 1024,
            None,
            None,
        )?;
        let mut fields = attributes.split(|byte| *byte == 0);
        if !matches!(fields.nth(2), Some(b"unspecified" | b"unset")) {
            return Err("git_hunk_filter".into());
        }
    }
    let config = local_tools::read_config(&repo.root)?;
    let mut args = vec!["--literal-pathspecs", "--no-lazy-fetch"];
    for entry in &config {
        args.extend(["-c", entry]);
    }
    args.extend([
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--full-index",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--unified=3",
        "--inter-hunk-context=0",
    ]);
    match mode {
        "index" => args.push("--cached"),
        "working" => (),
        _ => return Err("invalid_git_diff".into()),
    }
    args.extend(["--", path]);
    git::command(&repo.root, &args, PATCH_LIMIT, None, index)
}

/// Splits one file patch at real hunk headers; rejects mode changes and other structured patches.
fn patch_parts(bytes: &[u8]) -> Result<(&[u8], Vec<&[u8]>), String> {
    let mut points = Vec::new();
    let mut start = 0;
    for line in bytes.split_inclusive(|byte| *byte == b'\n') {
        if line.starts_with(b"@@ ") {
            points.push(start);
        }
        start += line.len();
    }
    let first = *points.first().ok_or("git_hunk_unavailable")?;
    if points.len() > 512 {
        return Err("git_hunk_unavailable".into());
    }
    let header = &bytes[..first];
    if !header.starts_with(b"diff --git ")
        || !header.split(|byte| *byte == b'\n').any(|line| {
            line.starts_with(b"index ")
                && (line.ends_with(b" 100644") || line.ends_with(b" 100755"))
        })
    {
        return Err("git_hunk_unavailable".into());
    }
    points.push(bytes.len());
    Ok((
        header,
        points
            .windows(2)
            .map(|pair| &bytes[pair[0]..pair[1]])
            .collect(),
    ))
}

/// Returns exact hunk identity plus bounded readable previews for the already selected file.
fn hunks(repo: &Repository, path: &str, mode: &str) -> Result<Hunks, String> {
    let bytes = patch(repo, path, mode, None)?;
    let (_, hunks) = patch_parts(&bytes)?;
    let rows = hunks
        .into_iter()
        .enumerate()
        .map(|(index, raw)| {
            let preview = encoding::decode_with(raw, None)
                .map(|document| document.text)
                .unwrap_or_else(|_| String::from_utf8_lossy(raw).into_owned());
            Hunk {
                number: index + 1,
                title: preview
                    .lines()
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(240)
                    .collect(),
                preview: preview.chars().take(4096).collect(),
            }
        })
        .collect();
    Ok(Hunks {
        stamp: git::fingerprint(&bytes),
        rows,
    })
}

/// Applies or reverses one reviewed chunk in a temporary index under the real index lock.
pub(crate) fn apply_hunk(
    repo: &Repository,
    snapshot: &Status,
    index: &[u8],
    request: &Action,
) -> Result<(), String> {
    if !request.confirmed || request.paths.len() != 1 || snapshot.operation.is_some() {
        return Err("git_confirmation_required".into());
    }
    let mode = request
        .options
        .strategy
        .as_deref()
        .ok_or("invalid_git_diff")?;
    let path = &request.paths[0];
    let number = request
        .options
        .number
        .and_then(|value| value.checked_sub(1))
        .ok_or("git_hunk_unavailable")?;
    git::update_index(repo, snapshot, index, |alternate| {
        let bytes = patch(repo, path, mode, Some(alternate))?;
        if request.options.expected.as_deref() != Some(git::fingerprint(&bytes).as_str()) {
            return Err("git_hunk_changed".into());
        }
        let (common, parts) = patch_parts(&bytes)?;
        let exact = parts.get(number).ok_or("git_hunk_changed")?;
        let mut file = tempfile::NamedTempFile::new().map_err(|_| "git_hunk_unavailable")?;
        file.write_all(common)
            .and_then(|_| file.write_all(exact))
            .map_err(|_| "git_hunk_unavailable")?;
        let input = file.into_temp_path();
        let name = input.to_str().ok_or("git_hunk_unavailable")?;
        let mut args = vec![
            "-c",
            "core.fsmonitor=false",
            "apply",
            "--cached",
            "--whitespace=nowarn",
        ];
        if mode == "index" {
            args.push("--reverse");
        }
        args.extend(["--", name]);
        git::command(&repo.root, &args, OUTPUT, None, Some(alternate)).map(|_| ())
    })
}
