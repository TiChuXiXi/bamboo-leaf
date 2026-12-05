// Resolve Git worktrees and parse bounded machine output for the selected workspace.
use crate::{encoding, files, local_tools, workspace};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, VecDeque},
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
};

impl Repository {
    /// Returns metadata directories already validated by Git for the selected worktree.
    pub fn metadata_paths(&self) -> Vec<PathBuf> {
        let mut paths = vec![self.git_dir.clone()];
        if self.common_dir != self.git_dir {
            paths.push(self.common_dir.clone());
        }
        paths
    }
}

const STATUS_LIMIT: u64 = 4 * 1024 * 1024;
const INDEX_LIMIT: u64 = 32 * 1024 * 1024;
pub(crate) const BLOB_LIMIT: u64 = 512 * 1024;

pub struct Repository {
    pub(crate) root: PathBuf,
    pub(crate) scope: PathBuf,
    pub(crate) git_dir: PathBuf,
    index: PathBuf,
    pub common_dir: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoOption {
    id: String,
    root: String,
    writable: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub path: String,
    pub original: Option<String>,
    pub index: char,
    pub worktree: char,
    pub conflict: bool,
    pub untracked: bool,
    pub ignored: bool,
    #[serde(skip)]
    pub(crate) head_oid: String,
    #[serde(skip)]
    pub(crate) index_oid: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub head: Option<String>,
    pub(crate) branch: Option<String>,
    upstream: Option<String>,
    ahead: Option<u32>,
    behind: Option<u32>,
    pub changes: Vec<Row>,
    pub stamp: String,
    pub operation: Option<&'static str>,
    pub limited: bool,
    writable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    name: String,
    oid: String,
    upstream: Option<String>,
    upstream_remote: Option<String>,
    upstream_ref: Option<String>,
    symbolic: Option<String>,
    remote: bool,
    checked_out: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Refs {
    branches: Vec<Branch>,
    remotes: Vec<String>,
    last_fetch: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSide {
    pub(crate) label: &'static str,
    pub(crate) path: String,
    pub(crate) kind: &'static str,
    pub(crate) encoding: Option<&'static str>,
    pub(crate) text: Option<String>,
    pub(crate) version: Option<String>,
}

#[derive(Serialize)]
pub struct Diff {
    pub(crate) left: DiffSide,
    pub(crate) right: DiffSide,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub(crate) kind: String,
    pub id: u32,
    stamp: Option<String>,
    #[serde(default)]
    pub(crate) paths: Vec<String>,
    pub(crate) message: Option<String>,
    pub(crate) target: Option<String>,
    renamed: Option<String>,
    pub(crate) remote: Option<String>,
    pub(crate) version: Option<String>,
    #[serde(default)]
    pub(crate) confirmed: bool,
    #[serde(default)]
    pub(crate) options: crate::advanced_git::Options,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    committed: Option<String>,
    pushed: bool,
    pub(crate) push_error: Option<String>,
}

/// Converts Git command failures to diagnostics without exposing remote URLs or credentials.
fn failure(args: &[&str], error: &[u8]) -> String {
    let text = String::from_utf8_lossy(error).to_ascii_lowercase();
    if text.contains("index.lock") || text.contains("cannot lock ref") {
        "git_locked"
    } else if text.contains("author identity") || text.contains("unable to auto-detect email") {
        "git_identity_required"
    } else if text.contains("authentication")
        || text.contains("permission denied (publickey)")
        || text.contains("could not read username")
    {
        "git_authentication_failed"
    } else if text.contains("stale info") {
        "git_remote_lease_changed"
    } else if text.contains("non-fast-forward")
        || text.contains("not possible to fast-forward")
        || text.contains("fetch first")
    {
        "git_non_fast_forward"
    } else if text.contains("would be overwritten")
        || text.contains("not uptodate")
        || text.contains("not up to date")
    {
        "git_dirty_worktree"
    } else if text.contains("not fully merged") {
        "git_branch_unmerged"
    } else if text.contains("already checked out") || text.contains("used by worktree") {
        "git_branch_in_use"
    } else if text.contains("unmerged") || text.contains("conflict") {
        "git_conflict"
    } else if args.contains(&"push") || args.contains(&"fetch") || args.contains(&"pull") {
        "git_remote_failed"
    } else {
        "git_command_failed"
    }
    .into()
}

/// Runs one native-constructed Git command and returns bounded stdout or a classified error.
pub(crate) fn command(
    repo: &Path,
    args: &[&str],
    limit: u64,
    cancel: Option<&AtomicBool>,
    index: Option<&Path>,
) -> Result<Vec<u8>, String> {
    let (ok, stdout, stderr) = local_tools::git(repo, args, limit, cancel, index)?;
    if ok {
        Ok(stdout)
    } else if args.contains(&"push")
        && String::from_utf8_lossy(&stdout).lines().any(|line| {
            line.starts_with("!\t")
                && (line.ends_with("[rejected] (non-fast-forward)")
                    || line.ends_with("[rejected] (fetch first)"))
        })
    {
        // Git push --porcelain places rejected ref status on stdout rather than stderr.
        Err("git_non_fast_forward".into())
    } else if args.contains(&"push") && String::from_utf8_lossy(&stdout).contains("(stale info)") {
        Err("git_remote_lease_changed".into())
    } else if args.iter().any(|arg| {
        matches!(
            *arg,
            "merge" | "rebase" | "cherry-pick" | "revert" | "stash"
        )
    }) && String::from_utf8_lossy(&stdout).contains("CONFLICT (")
    {
        Err("git_conflict".into())
    } else {
        Err(failure(args, &stderr))
    }
}

/// Reads a UTF-8 Git token, stripping only the command's output line ending.
pub(crate) fn line(output: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(output)
        .map(|s| s.trim_end_matches(['\r', '\n']))
        .map_err(|_| "invalid_git_output".into())
}

/// Canonicalizes a path output by Git, rejecting a relative locator.
fn absolute(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("invalid_git_path".into());
    }
    fs::canonicalize(path).map_err(|_| "git_path_unavailable".into())
}

/// Identifies the root and both Git directories for a requested scoped directory.
pub fn identify(workspace: &Path, id: &str) -> Result<Repository, String> {
    let scope = files::existing(workspace, id)?;
    if !scope.is_dir() {
        return Err("git_repository_required".into());
    }
    // One machine query resolves every path, including the native index of a linked worktree.
    let args = [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--absolute-git-dir",
        "--git-common-dir",
        "--git-path",
        "index",
    ];
    let (ok, data, error) = local_tools::git(&scope, &args, 64 * 1024, None, None)?;
    if !ok {
        let detail = String::from_utf8_lossy(&error);
        return Err(if detail.contains("not a git repository") {
            "git_repository_required".into()
        } else {
            failure(&args, &error)
        });
    }
    let paths: Vec<_> = line(&data)?.lines().collect();
    let [root, git_dir, common_dir, index] = paths.as_slice() else {
        return Err("invalid_git_path".into());
    };
    let root = absolute(root)?;
    if root != scope && (!id.is_empty() || !scope.starts_with(&root)) {
        return Err("git_repository_required".into());
    }
    let git_dir = absolute(git_dir)?;
    let common_dir = absolute(common_dir)?;
    let index = PathBuf::from(index);
    let parent = index.parent().ok_or("git_path_unavailable")?;
    if !index.is_absolute() || fs::canonicalize(parent).ok().as_deref() != Some(&git_dir) {
        return Err("git_index_unavailable".into());
    }
    Ok(Repository {
        root,
        scope,
        git_dir,
        index,
        common_dir,
    })
}

/// Discovers the current root and nearby explicit Git worktrees with a finite depth and directory budget.
pub fn discover(workspace: &Path) -> Result<Vec<RepoOption>, String> {
    let mut result = Vec::new();
    match identify(workspace, "") {
        Ok(repo) => result.push(option(String::new(), repo)),
        Err(error) if error == "tool_unavailable" => return Err(error),
        Err(_) => (),
    }
    let mut pending = VecDeque::from([(workspace.to_owned(), 0)]);
    let mut inspected = 0;
    while let Some((parent, depth)) = pending.pop_front() {
        if depth == 3 || result.len() >= 24 || inspected >= 512 {
            break;
        }
        let Ok(entries) = fs::read_dir(parent) else {
            continue;
        };
        for entry in entries.flatten() {
            inspected += 1;
            if inspected >= 512 || result.len() >= 24 {
                break;
            }
            let Ok(meta) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
            let name = entry.file_name();
            if [
                ".git",
                "node_modules",
                "target",
                "dist",
                "build",
                "runtime",
                ".gradle",
            ]
            .iter()
            .any(|skip| name.eq_ignore_ascii_case(skip))
            {
                continue;
            }
            let path = entry.path();
            if path.join(".git").exists() {
                if let Some(id) = path
                    .strip_prefix(workspace)
                    .ok()
                    .and_then(Path::to_str)
                    .map(|s| s.replace('\\', "/"))
                    && let Ok(repo) = identify(workspace, &id)
                {
                    result.push(option(id, repo));
                }
            }
            pending.push_back((path, depth + 1));
        }
    }
    result.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(result)
}

/// Converts a validated Git identity to the renderer's relative handle and display name.
fn option(id: String, repo: Repository) -> RepoOption {
    RepoOption {
        id,
        root: workspace::display_path(&repo.root),
        writable: repo.scope == repo.root,
    }
}

/// Returns whether s is a full Git SHA-1 or SHA-256 object ID.
pub(crate) fn object_id(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Parses a fixed-format porcelain path while retaining all embedded spaces and tabs.
fn row(record: &str, kind: u8, original: Option<&str>) -> Result<Row, String> {
    let count = match kind {
        b'1' => 9,
        b'2' => 10,
        b'u' => 11,
        _ => 2,
    };
    let parts: Vec<_> = record.splitn(count, ' ').collect();
    if parts.len() != count {
        return Err("invalid_git_status".into());
    }
    let path = if kind == b'!' {
        parts[count - 1].trim_end_matches('/')
    } else {
        parts[count - 1]
    }
    .to_owned();
    files::relative(&path)?;
    if let Some(path) = original {
        files::relative(path)?;
    }
    let (index, worktree, head_oid, index_oid) = if matches!(kind, b'1' | b'2' | b'u') {
        let xy = parts[1].as_bytes();
        if xy.len() != 2 || !xy.iter().all(|byte| b". MADRCUT".contains(byte)) {
            return Err("invalid_git_status".into());
        }
        let (head_oid, index_oid) = if kind == b'u' {
            ("", "")
        } else {
            (parts[6], parts[7])
        };
        if kind != b'u' && !(object_id(head_oid) && object_id(index_oid)) {
            return Err("invalid_git_status".into());
        }
        (
            char::from(xy[0]),
            char::from(xy[1]),
            head_oid.into(),
            index_oid.into(),
        )
    } else {
        ('.', '.', String::new(), String::new())
    };
    Ok(Row {
        path,
        original: original.map(str::to_owned),
        index,
        worktree,
        head_oid,
        index_oid,
        conflict: kind == b'u',
        untracked: kind == b'?',
        ignored: kind == b'!',
    })
}

/// Parses porcelain v2 NUL records and branch headers. Rename records consume two paths.
fn parse(bytes: &[u8]) -> Result<Status, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid_git_status")?;
    let mut records = text.split_terminator('\0');
    let mut model = Status::default();
    while let Some(record) = records.next() {
        if let Some(header) = record.strip_prefix("# ") {
            if let Some(value) = header.strip_prefix("branch.oid ") {
                if object_id(value) {
                    model.head = Some(value.into());
                }
            } else if let Some(value) = header.strip_prefix("branch.head ") {
                if value != "(detached)" {
                    model.branch = Some(value.into());
                }
            } else if let Some(value) = header.strip_prefix("branch.upstream ") {
                model.upstream = Some(value.into());
            } else if let Some(value) = header.strip_prefix("branch.ab ")
                && let Some((ahead, behind)) = value.split_once(' ')
            {
                model.ahead = ahead.strip_prefix('+').and_then(|x| x.parse().ok());
                model.behind = behind.strip_prefix('-').and_then(|x| x.parse().ok());
            }
            continue;
        }
        let kind = *record.as_bytes().first().ok_or("invalid_git_status")?;
        if !b"12u?!".contains(&kind) {
            return Err("invalid_git_status".into());
        }
        let original = if kind == b'2' {
            Some(records.next().ok_or("invalid_git_rename")?)
        } else {
            None
        };
        if model.changes.len() >= 4000 {
            model.limited = true;
            continue;
        }
        model.changes.push(row(record, kind, original)?);
    }
    Ok(model)
}

/// Reads a bounded Git index without changing its bytes. A missing index represents an unborn repo.
fn index_data(path: &Path) -> Result<Vec<u8>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("git_index_unavailable".into()),
    };
    let mut data = Vec::new();
    file.take(INDEX_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| "git_index_unavailable")?;
    if data.len() as u64 > INDEX_LIMIT {
        return Err("git_index_limit".into());
    }
    Ok(data)
}

/// Returns a lowercase SHA-256 version of the supplied bytes.
pub(crate) fn fingerprint(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut result = String::new();
    for byte in Sha256::digest(bytes) {
        write!(&mut result, "{byte:02x}").expect("writing into a String");
    }
    result
}

/// Returns the readable status and the exact index bytes that preceded it. A concurrent
/// modification of the index is reported as stale, allowing the caller to retry.
fn read_status(repo: &Repository, ignored: bool) -> Result<(Status, Vec<u8>), String> {
    let index = &repo.index;
    let before = index_data(index)?;
    let config = local_tools::read_config(&repo.scope)?;
    let mut args = Vec::new();
    for item in &config {
        args.extend(["-c", item]);
    }
    args.extend([
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
        "--ignore-submodules=all",
        "--renames",
    ]);
    if ignored {
        args.push("--ignored=matching");
    }
    args.extend(["--", "."]);
    let data = command(&repo.scope, &args, STATUS_LIMIT, None, None)?;
    if index_data(index)? != before {
        return Err("git_stale_snapshot".into());
    }
    let mut result = parse(&data)?;
    let mut version = data;
    version.extend_from_slice(&Sha256::digest(&before));
    result.operation = operation_state(repo);
    if let Some(operation) = result.operation {
        version.extend_from_slice(operation.as_bytes());
        // A replay can advance to another original commit while HEAD and porcelain stay the same.
        for marker in [
            "MERGE_HEAD",
            "REBASE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge/msgnum",
            "rebase-apply/next",
            "sequencer/todo",
        ] {
            if let Ok(file) = fs::File::open(repo.git_dir.join(marker)) {
                let mut bytes = Vec::new();
                if file.take(16 * 1024).read_to_end(&mut bytes).is_ok() {
                    version.extend_from_slice(&Sha256::digest(bytes));
                }
            }
        }
    }
    result.stamp = if ignored {
        read_status(repo, false)?.0.stamp
    } else {
        fingerprint(&version)
    };
    result.writable = repo.root == repo.scope && !result.limited;
    Ok((result, before))
}

/// Identifies native operation markers. Rebase markers take precedence over replayed commits.
fn operation_state(repo: &Repository) -> Option<&'static str> {
    let has = |path| repo.git_dir.join(path).exists();
    if has("rebase-apply/applying") {
        return Some("am");
    }
    for (marker, operation) in [
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ] {
        if has(marker) {
            return Some(operation);
        }
    }
    if has("sequencer/todo") {
        use std::io::BufRead as _;
        let todo = fs::File::open(repo.git_dir.join("sequencer/todo")).ok()?;
        let line = std::io::BufReader::new(todo.take(4096))
            .lines()
            .next()?
            .ok()?;
        return Some(if line.starts_with("revert ") {
            "revert"
        } else if line.starts_with("pick ") {
            "cherry-pick"
        } else {
            "sequencer"
        });
    }
    None
}

/// Returns a status snapshot for the selected worktree or its read-only subtree.
pub fn status(repo: &Repository, ignored: bool) -> Result<Status, String> {
    read_status(repo, ignored).map(|(status, _)| status)
}

/// Reads branch and upstream metadata using explicit NUL-separated Git ref fields.
pub fn refs(repo: &Repository) -> Result<Refs, String> {
    let stdout = command(
        &repo.root,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(worktreepath)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)",
            "refs/heads",
            "refs/remotes",
        ],
        STATUS_LIMIT,
        None,
        None,
    )?;
    let mut branches = Vec::new();
    for line in line(&stdout)?.lines() {
        let fields: Vec<_> = line.split('\0').collect();
        let [
            name,
            oid,
            upstream,
            path,
            symbolic,
            upstream_remote,
            upstream_ref,
        ] = fields.as_slice()
        else {
            return Err("invalid_git_refs".into());
        };
        let (name, remote) = if let Some(left) = name.strip_prefix("refs/heads/") {
            (left, false)
        } else if let Some(left) = name.strip_prefix("refs/remotes/") {
            (left, true)
        } else {
            continue;
        };
        if !object_id(oid) {
            return Err("invalid_git_refs".into());
        }
        branches.push(Branch {
            name: name.into(),
            oid: (*oid).into(),
            upstream: (!upstream.is_empty()).then(|| (*upstream).into()),
            upstream_remote: (!upstream_remote.is_empty()).then(|| (*upstream_remote).into()),
            upstream_ref: upstream_ref
                .starts_with("refs/heads/")
                .then(|| (*upstream_ref).into()),
            symbolic: (!symbolic.is_empty()).then(|| (*symbolic).into()),
            remote,
            checked_out: !path.is_empty(),
        });
    }
    let remotes = command(&repo.root, &["remote"], 64 * 1024, None, None)?;
    Ok(Refs {
        branches,
        remotes: line(&remotes)?.lines().map(str::to_owned).collect(),
        last_fetch: crate::advanced_git::last_fetch(repo),
    })
}

/// Decodes a bounded blob or working file. A missing side, binary blob or size limit is explicit.
pub(crate) fn side(
    label: &'static str,
    path: String,
    bytes: Option<Vec<u8>>,
    codec: Option<&str>,
) -> DiffSide {
    let Some(bytes) = bytes else {
        return DiffSide {
            label,
            path,
            kind: "absent",
            encoding: None,
            text: None,
            version: None,
        };
    };
    let version = Some(fingerprint(&bytes));
    if bytes.len() as u64 > BLOB_LIMIT {
        return DiffSide {
            label,
            path,
            kind: "large",
            encoding: None,
            text: None,
            version,
        };
    }
    match encoding::decode_with(&bytes, codec) {
        Ok(doc) => DiffSide {
            label,
            path,
            kind: "text",
            encoding: Some(doc.encoding),
            text: Some(doc.text),
            version,
        },
        Err(error) => DiffSide {
            label,
            path,
            kind: if error == "binary_document" {
                "binary"
            } else {
                "encoding"
            },
            encoding: None,
            text: None,
            version,
        },
    }
}

/// Reads one exact Git object and returns a decoded side, with a separate too-large status.
fn object(
    repo: &Repository,
    label: &'static str,
    path: &str,
    oid: &str,
    codec: Option<&str>,
) -> Result<DiffSide, String> {
    object_with_cancel(repo, label, path, oid, codec, None)
}

/// Returns the decoded object using a caller cancellation token during the native read.
pub(crate) fn object_with_cancel(
    repo: &Repository,
    label: &'static str,
    path: &str,
    oid: &str,
    codec: Option<&str>,
    cancel: Option<&AtomicBool>,
) -> Result<DiffSide, String> {
    if oid.is_empty() || oid.bytes().all(|byte| byte == b'0') {
        return Ok(side(label, path.into(), None, codec));
    }
    if !object_id(oid) {
        return Err("invalid_git_status".into());
    }
    // Closing a bounded output pipe caps large object reads without a separate size probe.
    let (ok, bytes, _) = match local_tools::git(
        &repo.root,
        &[
            "--no-replace-objects",
            "--no-lazy-fetch",
            "cat-file",
            "blob",
            oid,
        ],
        BLOB_LIMIT,
        cancel,
        None,
    ) {
        Err(error) if error == "tool_output_limit" => {
            return Ok(DiffSide {
                label,
                path: path.into(),
                kind: "large",
                encoding: None,
                text: None,
                version: None,
            });
        }
        other => other?,
    };
    if !ok {
        return Ok(DiffSide {
            label,
            path: path.into(),
            kind: "object",
            encoding: None,
            text: None,
            version: None,
        });
    }
    Ok(side(label, path.into(), Some(bytes), codec))
}

/// Returns the raw working bytes after validating the opened Windows path. Absent files are distinct.
pub(crate) fn working(repo: &Repository, path: &str) -> Result<Option<Vec<u8>>, String> {
    let relative = files::relative(path)?;
    let candidate = repo.root.join(relative);
    match fs::symlink_metadata(&candidate) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("file_unavailable".into()),
        _ => (),
    };
    let checked = files::existing(&repo.root, path)?;
    if !checked.starts_with(&repo.scope) {
        return Err("path_outside_workspace".into());
    }
    let file = fs::File::open(&checked).map_err(|_| "file_unavailable")?;
    if workspace::final_path(&file)? != checked
        || !file.metadata().map_err(|_| "file_unavailable")?.is_file()
    {
        return Err("regular_file_required".into());
    }
    let mut bytes = Vec::new();
    file.take(BLOB_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "file_read_failed")?;
    Ok(Some(bytes))
}

/// Builds a comparison from current porcelain object IDs and the real working bytes.
pub fn diff(
    repo: &Repository,
    path: &str,
    mode: &str,
    codec: Option<&str>,
) -> Result<Diff, String> {
    let snapshot = status(repo, false)?;
    let row = snapshot
        .changes
        .iter()
        .find(|row| row.path == path)
        .ok_or("git_stale_snapshot")?;
    let origin = row.original.as_deref().unwrap_or(path);
    if row.conflict {
        return Err("git_conflict".into());
    }
    let (left, right) = match mode {
        "index" if row.index != '.' => (
            object(repo, "HEAD", origin, &row.head_oid, codec)?,
            object(repo, "Index", path, &row.index_oid, codec)?,
        ),
        "working" | "total" => {
            let (label, id) = if mode == "total" {
                ("HEAD", &row.head_oid)
            } else {
                ("Index", &row.index_oid)
            };
            let base_path = if mode == "total" || row.index == '.' {
                origin
            } else {
                path
            };
            (
                object(repo, label, base_path, id, codec)?,
                side("Working Tree", path.into(), working(repo, path)?, codec),
            )
        }
        _ => return Err("invalid_git_diff".into()),
    };
    Ok(Diff { left, right })
}

// Keep Git's actual index lock until a reviewed alternate-index commit has settled.
struct IndexLock {
    path: PathBuf,
    handle: Option<fs::File>,
    published: bool,
}

impl IndexLock {
    /// Reserves a lock for this commit, respecting a lock already held by Git or another program.
    fn acquire(index: &Path) -> Result<Self, String> {
        let path = index.with_extension("lock");
        let handle = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| {
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    "git_locked"
                } else {
                    "git_index_unavailable"
                }
            })?;
        Ok(Self {
            path,
            handle: Some(handle),
            published: false,
        })
    }

    /// Writes a hook-updated reviewed index into the existing lock and publishes it atomically.
    fn publish(&mut self, path: &Path, bytes: &[u8]) -> Result<(), String> {
        let mut file = self.handle.take().ok_or("git_index_update_failed")?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "git_index_update_failed")?;
        drop(file);
        let result = unsafe {
            MoveFileExW(
                files::wide(&self.path).as_ptr(),
                files::wide(path).as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if result == 0 {
            return Err("git_index_update_failed".into());
        }
        self.published = true;
        Ok(())
    }
}

impl Drop for IndexLock {
    /// Releases only the lock reserved by this object. A successfully published path was already renamed.
    fn drop(&mut self) {
        drop(self.handle.take());
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Returns the proven current HEAD, including None when this worktree is still unborn.
pub(crate) fn head(repo: &Repository) -> Result<Option<String>, String> {
    let (ok, data, _) = local_tools::git(
        &repo.root,
        &["rev-parse", "--verify", "HEAD"],
        4096,
        None,
        None,
    )?;
    if !ok {
        return Ok(None);
    }
    let oid = line(&data)?;
    if !object_id(oid) {
        return Err("invalid_git_head".into());
    }
    Ok(Some(oid.into()))
}

/// Applies a reviewed mutation to a private index and publishes atomically under Git's real lock.
pub(crate) fn update_index(
    repo: &Repository,
    approved: &Status,
    index: &[u8],
    task: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    if index.is_empty() {
        return Err("git_index_unavailable".into());
    }
    let path = &repo.index;
    let mut lock = IndexLock::acquire(path)?;
    let (latest, current) = read_status(repo, false)?;
    if latest.stamp != approved.stamp || current != index {
        return Err("git_stale_snapshot".into());
    }
    let mut alternate =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("git_index_unavailable")?)
            .map_err(|_| "git_index_unavailable")?;
    alternate
        .write_all(index)
        .and_then(|_| alternate.as_file().sync_all())
        .map_err(|_| "git_index_unavailable")?;
    let alternate = alternate.into_temp_path();
    task(&alternate)?;
    if head(repo)? != approved.head {
        return Err("git_stale_snapshot".into());
    }
    let final_index = index_data(&alternate)?;
    if final_index.is_empty() {
        return Err("git_index_update_failed".into());
    }
    if final_index != index {
        lock.publish(path, &final_index)?;
    }
    Ok(())
}

/// Performs a confirmed commit using an exact reviewed copy of the index. On success Git
/// supplies the new HEAD and hook changes in the alternate index are published to the real index.
fn reviewed_commit(
    repo: &Repository,
    approved: &Status,
    index: &[u8],
    selected: &BTreeSet<&str>,
    message: &str,
    amend: bool,
    cancel: &AtomicBool,
) -> Result<Outcome, String> {
    let staged: BTreeSet<_> = approved
        .changes
        .iter()
        .filter(|row| row.index != '.' && !row.conflict)
        .map(|row| row.path.as_str())
        .collect();
    if &staged != selected {
        return Err("git_confirm_entire_index".into());
    }
    if staged.is_empty() && !amend {
        return Err("git_no_staged_changes".into());
    }
    if message.trim().is_empty() || message.contains('\0') || message.len() > 8192 {
        return Err("git_message_required".into());
    }
    if index.is_empty() {
        return Err("git_no_staged_changes".into());
    }
    let mut lock = IndexLock::acquire(&repo.index)?;
    let (latest, now) = read_status(repo, false)?;
    if latest.stamp != approved.stamp || now != index {
        return Err("git_stale_snapshot".into());
    }
    let alternate = private_index(repo, index)?;
    commit_index(
        repo, approved, index, &alternate, &mut lock, message, amend, cancel,
    )
}

/// Seeds a sibling, automatically removed index from the reviewed bytes. An unborn repository has none.
fn private_index(repo: &Repository, index: &[u8]) -> Result<tempfile::TempPath, String> {
    let mut alternate =
        tempfile::NamedTempFile::new_in(repo.index.parent().ok_or("git_index_unavailable")?)
            .map_err(|_| "git_index_unavailable")?;
    alternate
        .write_all(index)
        .and_then(|_| alternate.as_file().sync_all())
        .map_err(|_| "git_index_unavailable")?;
    let path = alternate.into_temp_path();
    if index.is_empty() {
        // Git treats a missing index as empty but rejects a zero-length index file.
        fs::remove_file(&path).map_err(|_| "git_index_unavailable")?;
    }
    Ok(path)
}

/// Commits the supplied private index through native Git and publishes it under the caller's lock.
#[allow(clippy::too_many_arguments)]
fn commit_index(
    repo: &Repository,
    approved: &Status,
    index: &[u8],
    alternate: &Path,
    lock: &mut IndexLock,
    message: &str,
    amend: bool,
    cancel: &AtomicBool,
) -> Result<Outcome, String> {
    if message.trim().is_empty() || message.contains('\0') || message.len() > 8192 {
        return Err("git_message_required".into());
    }
    if head(repo)? != approved.head {
        return Err("git_stale_snapshot".into());
    }
    let mut args = vec!["-c", "core.fsmonitor=false", "commit", "-m", message];
    if amend {
        args.push("--amend");
    }
    let commit = command(&repo.root, &args, 256 * 1024, Some(cancel), Some(alternate));
    let new_head = head(repo)?;
    if let Err(error) = commit {
        // An unrelated writer may have moved HEAD during a cancelled or failed command.
        // A changed ref alone is not proof that this process made the commit.
        return Err(if new_head != approved.head {
            "git_result_uncertain".into()
        } else {
            error
        });
    }
    if new_head == approved.head {
        return Err("git_commit_head_unchanged".into());
    }
    let oid = new_head.ok_or("git_commit_head_unchanged")?;
    let mut result = Outcome {
        committed: Some(oid),
        pushed: false,
        push_error: None,
    };
    match index_data(alternate) {
        Ok(data) if data == index => (),
        Ok(data) if !data.is_empty() => {
            if let Err(error) = lock.publish(&repo.index, &data) {
                result.push_error = Some(error);
            }
        }
        _ => result.push_error = Some("git_index_update_failed".into()),
    }
    Ok(result)
}

/// Checks active index-mutating hooks before offering an exact file-selection commit.
fn selection_hooks(repo: &Repository) -> Result<(), String> {
    // These hooks receive Git's candidate index. The professional workflow deliberately honors it.
    for explicit in ["pre-commit", "prepare-commit-msg", "commit-msg"] {
        let argument = format!("hooks/{explicit}");
        let output = command(
            &repo.root,
            &["rev-parse", "--git-path", &argument],
            4096,
            None,
            None,
        )?;
        let path = repo.root.join(line(&output)?);
        match path.try_exists() {
            Ok(false) => (),
            Ok(true) => return Err("git_selection_hooks".into()),
            Err(_) => return Err("git_index_unavailable".into()),
        }
    }
    Ok(())
}

/// Builds a prospective tree from a scoped selection. The real index and worktree remain untouched.
fn selection_tree(
    repo: &Repository,
    snapshot: &Status,
    index: &[u8],
    requested: &[String],
    cancel: Option<&AtomicBool>,
) -> Result<(tempfile::TempPath, String), String> {
    if !snapshot.writable {
        return Err("git_read_only_scope".into());
    }
    if snapshot.operation.is_some() || snapshot.changes.iter().any(|row| row.conflict) {
        return Err("git_conflict".into());
    }
    let picked = requested
        .iter()
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    if picked.is_empty() || picked.len() > 128 || picked.len() != requested.len() {
        return Err("git_select_changes".into());
    }
    for row in snapshot.changes.iter().filter(|row| row.index != '.') {
        if !picked.contains(row.path.as_str()) || row.worktree != '.' {
            return Err("git_selection_index".into());
        }
    }
    selection_hooks(repo)?;
    let rows = snapshot
        .changes
        .iter()
        .filter(|row| picked.contains(row.path.as_str()) && !row.ignored)
        .collect::<Vec<_>>();
    if rows.len() != picked.len() {
        return Err("git_stale_snapshot".into());
    }
    let allowed = literal_paths(repo, rows.iter().copied())?;
    let working = literal_paths(
        repo,
        rows.iter()
            .copied()
            .filter(|row| row.worktree != '.' || row.untracked),
    )?;
    let alternate = private_index(repo, index)?;
    if !working.is_empty() {
        let mut args = vec![
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "add",
            "--all",
            "--",
        ];
        args.extend(working.iter().map(String::as_str));
        command(&repo.root, &args, 256 * 1024, cancel, Some(&alternate))?;
    }
    let changed = command(
        &repo.root,
        &[
            "diff",
            "--cached",
            "--name-only",
            "--no-renames",
            "--no-ext-diff",
            "-z",
        ],
        STATUS_LIMIT,
        cancel,
        Some(&alternate),
    )?;
    let changed: BTreeSet<_> = std::str::from_utf8(&changed)
        .map_err(|_| "invalid_git_status")?
        .split('\0')
        .filter(|path| !path.is_empty())
        .collect();
    if changed.is_empty()
        || changed
            .iter()
            .any(|path| !allowed.iter().any(|item| item == path))
    {
        return Err("git_selection_changed".into());
    }
    let output = command(&repo.root, &["write-tree"], 4096, cancel, Some(&alternate))?;
    let tree = line(&output)?;
    if !object_id(tree) {
        return Err("git_selection_changed".into());
    }
    Ok((alternate, tree.into()))
}

/// Returns the exact prospective tree ID for the supplied status stamp and selected files.
pub(crate) fn preview_selection(
    repo: &Repository,
    stamp: &str,
    paths: &[String],
) -> Result<String, String> {
    let (snapshot, index) = read_status(repo, false)?;
    if snapshot.stamp != stamp {
        return Err("git_stale_snapshot".into());
    }
    let (_, oid) = selection_tree(repo, &snapshot, &index, paths, None)?;
    if read_status(repo, false)?.0.stamp != stamp {
        return Err("git_stale_snapshot".into());
    }
    Ok(oid)
}

/// Expands selected status paths into literal pathspecs, retaining both halves of a rename.
fn selected_paths(
    repo: &Repository,
    snapshot: &Status,
    requested: &[String],
    staged: bool,
) -> Result<Vec<String>, String> {
    if requested.is_empty() || requested.len() > 128 {
        return Err("git_select_changes".into());
    }
    let rows = requested
        .iter()
        .map(|path| {
            let row = snapshot
                .changes
                .iter()
                .find(|row| &row.path == path)
                .ok_or("git_stale_snapshot")?;
            if row.ignored
                || row.conflict
                || (staged && row.index == '.')
                || (!staged && !row.untracked && row.worktree == '.')
            {
                return Err("git_stale_snapshot".into());
            }
            Ok(row)
        })
        .collect::<Result<Vec<_>, String>>()?;
    literal_paths(repo, rows.into_iter())
}

/// Validates and deduplicates literal file paths. Checks rename endpoints within the worktree.
fn literal_paths<'a>(
    repo: &Repository,
    rows: impl Iterator<Item = &'a Row>,
) -> Result<Vec<String>, String> {
    let mut paths = BTreeSet::new();
    for row in rows {
        for path in std::iter::once(row.path.as_str()).chain(row.original.as_deref()) {
            let local = repo.root.join(files::relative(path)?);
            match fs::symlink_metadata(&local) {
                Ok(_) => {
                    files::existing(&repo.root, path)?;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(_) => return Err("file_unavailable".into()),
            }
            paths.insert(path.to_owned());
        }
    }
    Ok(paths.into_iter().collect())
}

/// Checks a local branch name with Git. Rejects option-like and checkout shorthand values.
pub(crate) fn branch_name(repo: &Repository, name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || name.contains('\0')
        || name.starts_with('@')
        || name.len() > 256
    {
        return Err("git_invalid_branch".into());
    }
    command(
        &repo.root,
        &["check-ref-format", "--branch", name],
        4096,
        None,
        None,
    )
    .map(|_| ())
    .map_err(|_| "git_invalid_branch".into())
}

/// Returns the current local branch's configured upstream remote and full remote ref, if present.
pub(crate) fn upstream(
    repo: &Repository,
    branch: &str,
) -> Result<Option<(String, String)>, String> {
    let name = format!("refs/heads/{branch}");
    let output = command(
        &repo.root,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)",
            &name,
        ],
        64 * 1024,
        None,
        None,
    )?;
    for record in line(&output)?.lines() {
        let fields: Vec<_> = record.split('\0').collect();
        if let [local, remote, target] = fields.as_slice()
            && *local == name
            && !remote.is_empty()
            && target.starts_with("refs/heads/")
            && !remote.starts_with('-')
        {
            return Ok(Some(((*remote).into(), (*target).into())));
        }
    }
    Ok(None)
}

/// Verifies a selected remote name against Git's actual remotes, without reading its URL.
pub(crate) fn remote_name(repo: &Repository, name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || !refs(repo)?.remotes.iter().any(|remote| remote == name)
    {
        return Err("git_choose_remote".into());
    }
    Ok(())
}

/// Pushes the current branch to the expressly selected destination or its reviewed association.
fn push(
    repo: &Repository,
    snapshot: &Status,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let name = snapshot.branch.as_deref().ok_or("git_detached")?;
    let current = upstream(repo, name)?;
    let (remote, target, track) = if let Some(target) = request.target.as_deref() {
        if !request.confirmed {
            return Err("git_confirmation_required".into());
        }
        let remote = request.remote.as_deref().ok_or("git_choose_remote")?;
        branch_name(repo, target)?;
        (
            remote.to_owned(),
            format!("refs/heads/{target}"),
            request.options.track,
        )
    } else {
        match (request.remote.as_deref(), current) {
            (None, Some((remote, target))) => (remote, target, false),
            (Some(chosen), Some((remote, target))) if chosen == remote => (remote, target, false),
            (Some(chosen), _) => (chosen.to_owned(), format!("refs/heads/{name}"), true),
            _ => return Err("git_choose_remote".into()),
        }
    };
    remote_name(repo, &remote)?;
    let source = format!("refs/heads/{name}:{target}");
    let mut args = vec!["push", "--porcelain", "--no-recurse-submodules"];
    if track {
        args.push("--set-upstream");
    }
    args.extend(["--", &remote, &source]);
    command(&repo.root, &args, 256 * 1024, Some(cancel), None).map(|_| ())
}

/// Resolves a real non-symbolic tracking branch from an explicitly configured remote.
pub(crate) fn tracking_branch(
    repo: &Repository,
    remote: &str,
    target: &str,
) -> Result<String, String> {
    branch_name(repo, target)?;
    let advertised = refs(repo)?;
    if !advertised.remotes.iter().any(|name| name == remote) {
        return Err("git_choose_remote".into());
    }
    let short = format!("{remote}/{target}");
    advertised
        .branches
        .into_iter()
        .find(|item| item.remote && item.symbolic.is_none() && item.name == short)
        .map(|item| item.oid)
        .ok_or_else(|| "git_tracking_missing".into())
}

/// Runs an allowed mutation after acquiring the repo lock in the IPC layer and checking fresh
/// status. Commit-and-push returns the committed revision even if the remote stage fails.
pub fn mutate(
    repo: &Repository,
    request: &Action,
    cancel: &AtomicBool,
    owner: usize,
) -> Result<Outcome, String> {
    let (snapshot, index) = read_status(repo, false)?;
    if !snapshot.writable {
        return Err("git_read_only_scope".into());
    }
    if request.stamp.as_deref() != Some(snapshot.stamp.as_str()) {
        return Err("git_stale_snapshot".into());
    }
    if cancel.load(std::sync::atomic::Ordering::Relaxed) {
        return Err("git_cancelled".into());
    }
    let kind = request.kind.as_str();
    if snapshot.operation.is_some()
        && !matches!(
            kind,
            "fetch" | "advanced_continue" | "advanced_abort" | "advanced_skip" | "resolve_conflict"
        )
    {
        return Err("git_operation_in_progress".into());
    }
    let mut outcome = Outcome {
        committed: None,
        pushed: false,
        push_error: None,
    };
    let clean = snapshot.changes.is_empty();
    match request.kind.as_str() {
        "stage" | "unstage" => {
            let staged = request.kind == "unstage";
            let paths = selected_paths(repo, &snapshot, &request.paths, staged)?;
            let mut args = vec!["--literal-pathspecs", "-c", "core.fsmonitor=false"];
            if !staged {
                args.extend(["add", "-A"]);
            } else if snapshot.head.is_some() {
                args.extend(["restore", "--staged"]);
            } else {
                args.extend(["rm", "--cached", "-f", "--ignore-unmatch"]);
            }
            args.push("--");
            args.extend(paths.iter().map(String::as_str));
            command(&repo.root, &args, 256 * 1024, Some(cancel), None)?;
        }
        "commit" | "amend" | "commit_push" => {
            if !request.confirmed {
                return Err("git_confirmation_required".into());
            }
            if snapshot.changes.iter().any(|row| row.conflict) {
                return Err("git_conflict".into());
            }
            let selected = request.paths.iter().map(String::as_str).collect();
            outcome = reviewed_commit(
                repo,
                &snapshot,
                &index,
                &selected,
                request.message.as_deref().unwrap_or_default(),
                request.kind == "amend",
                cancel,
            )?;
            if request.kind == "commit_push" && outcome.push_error.is_none() {
                match push(repo, &snapshot, request, cancel) {
                    Ok(()) => outcome.pushed = true,
                    Err(error) => outcome.push_error = Some(error),
                }
            }
        }
        "commit_selected" | "amend_selected" | "commit_selected_push" => {
            if !request.confirmed {
                return Err("git_confirmation_required".into());
            }
            let mut lock = IndexLock::acquire(&repo.index)?;
            let (latest, bytes) = read_status(repo, false)?;
            if latest.stamp != snapshot.stamp || bytes != index {
                return Err("git_stale_snapshot".into());
            }
            let (alternate, oid) =
                selection_tree(repo, &snapshot, &index, &request.paths, Some(cancel))?;
            if request.version.as_deref() != Some(oid.as_str()) {
                return Err("git_selection_changed".into());
            }
            if read_status(repo, false)?.0.stamp != snapshot.stamp {
                return Err("git_stale_snapshot".into());
            }
            outcome = commit_index(
                repo,
                &snapshot,
                &index,
                &alternate,
                &mut lock,
                request.message.as_deref().unwrap_or_default(),
                kind == "amend_selected",
                cancel,
            )?;
            if kind == "commit_selected_push" && outcome.push_error.is_none() {
                match push(repo, &snapshot, request, cancel) {
                    Ok(()) => outcome.pushed = true,
                    Err(error) => outcome.push_error = Some(error),
                }
            }
        }
        "discard" | "remove_untracked" => {
            if !request.confirmed || request.paths.len() != 1 {
                return Err("git_confirmation_required".into());
            }
            let path = &request.paths[0];
            let row = snapshot
                .changes
                .iter()
                .find(|row| row.path == *path)
                .ok_or("git_stale_snapshot")?;
            let bytes = working(repo, path)?;
            if bytes
                .as_ref()
                .is_some_and(|bytes| bytes.len() as u64 > BLOB_LIMIT)
                || bytes.as_deref().map(fingerprint).as_deref() != request.version.as_deref()
            {
                return Err("git_working_version_changed".into());
            }
            if request.kind == "remove_untracked" && row.untracked {
                files::change(&repo.root, "delete", path, None, owner)?;
            } else if request.kind == "discard"
                && !row.untracked
                && !row.ignored
                && !row.conflict
                && matches!(row.worktree, 'M' | 'D' | 'T')
            {
                command(
                    &repo.root,
                    &[
                        "--literal-pathspecs",
                        "-c",
                        "core.fsmonitor=false",
                        "restore",
                        "--worktree",
                        "--",
                        path,
                    ],
                    256 * 1024,
                    Some(cancel),
                    None,
                )?;
            } else {
                return Err("git_stale_snapshot".into());
            }
        }
        "branch_create" | "branch_switch" | "branch_delete" | "branch_rename" => {
            let target = request.target.as_deref().ok_or("git_invalid_branch")?;
            branch_name(repo, target)?;
            if let Some(expected) = request.options.expected.as_deref() {
                let full_ref = format!("refs/heads/{target}");
                if crate::history::resolve(repo, &full_ref, cancel).as_deref() != Ok(expected) {
                    return Err("git_stale_snapshot".into());
                }
            }
            let mut args = match request.kind.as_str() {
                "branch_create" => vec!["branch", "--", target],
                "branch_switch" if clean => vec![
                    "switch",
                    "--no-guess",
                    "--no-overwrite-ignore",
                    "--",
                    target,
                ],
                "branch_switch" => return Err("git_dirty_worktree".into()),
                "branch_delete" if request.confirmed => vec!["branch", "-d", "--", target],
                "branch_delete" => return Err("git_confirmation_required".into()),
                _ => {
                    let renamed = request.renamed.as_deref().ok_or("git_invalid_branch")?;
                    branch_name(repo, renamed)?;
                    vec!["branch", "-m", "--", target, renamed]
                }
            };
            args.splice(0..0, ["-c", "core.fsmonitor=false"]);
            command(&repo.root, &args, 256 * 1024, Some(cancel), None)?;
        }
        "branch_upstream" => {
            if !request.confirmed {
                return Err("git_confirmation_required".into());
            }
            let local = snapshot.branch.as_deref().ok_or("git_detached")?;
            let remote = request.remote.as_deref().ok_or("git_choose_remote")?;
            let target = request.target.as_deref().ok_or("git_invalid_branch")?;
            let oid = tracking_branch(repo, remote, target)?;
            if request.options.expected.as_deref() != Some(oid.as_str()) {
                return Err("git_stale_snapshot".into());
            }
            let option = format!("--set-upstream-to=refs/remotes/{remote}/{target}");
            command(
                &repo.root,
                &["branch", &option, "--", local],
                256 * 1024,
                Some(cancel),
                None,
            )?;
        }
        "fetch" => {
            let name = request.remote.as_deref().ok_or("git_choose_remote")?;
            remote_name(repo, name)?;
            command(
                &repo.root,
                &["fetch", "--no-recurse-submodules", "--", name],
                256 * 1024,
                Some(cancel),
                None,
            )?;
        }
        "pull" => {
            if !clean {
                return Err("git_dirty_worktree".into());
            }
            let branch = snapshot.branch.as_deref().ok_or("git_detached")?;
            let (remote, target) = upstream(repo, branch)?.ok_or("git_upstream_required")?;
            remote_name(repo, &remote)?;
            command(
                &repo.root,
                &[
                    "-c",
                    "core.fsmonitor=false",
                    "pull",
                    "--ff-only",
                    "--no-rebase",
                    "--no-recurse-submodules",
                    "--",
                    &remote,
                    &target,
                ],
                256 * 1024,
                Some(cancel),
                None,
            )?;
        }
        "push" => {
            push(repo, &snapshot, request, cancel)?;
            outcome.pushed = true;
        }
        "hunk" => crate::git_resolution::apply_hunk(repo, &snapshot, &index, request)?,
        "resolve_conflict" => {
            crate::git_resolution::resolve(repo, &snapshot, &index, request, cancel)?
        }
        _ => outcome.pushed = crate::advanced_git::mutate(repo, &snapshot, request, cancel)?,
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs Git in the isolated fixture and makes unexpected failures test failures.
    fn fixture(root: &Path, args: &[&str]) -> Vec<u8> {
        let (ok, out, err) = local_tools::git(root, args, STATUS_LIMIT, None, None).unwrap();
        assert!(ok, "{args:?}: {}", String::from_utf8_lossy(&err));
        out
    }

    /// Uses the production mutation entry point for a freshly reviewed fixture snapshot.
    fn apply(
        repo: &Repository,
        kind: &str,
        paths: &[&str],
        target: Option<&str>,
        remote: Option<&str>,
    ) -> Result<Outcome, String> {
        let request = Action {
            kind: kind.into(),
            id: 1,
            stamp: Some(status(repo, false).unwrap().stamp),
            paths: paths.iter().map(|s| s.to_string()).collect(),
            message: Some("fixture commit".into()),
            target: target.map(str::to_owned),
            renamed: None,
            remote: remote.map(str::to_owned),
            version: None,
            confirmed: true,
            options: Default::default(),
        };
        mutate(repo, &request, &AtomicBool::new(false), 0)
    }

    /// Proves index protection, layered comparison, remote push to bare and branch switching
    /// using freshly created Git repositories and files with Chinese names and spaces.
    #[test]
    fn real_git_review_commit_and_remote() {
        let temp = tempfile::tempdir().unwrap();
        let parent = fs::canonicalize(temp.path()).unwrap();
        let root = parent.join("源 仓库");
        let bare = parent.join("远程.git");
        let second = parent.join("第二副本");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&bare).unwrap();
        fixture(&root, &["init", "--quiet", "--template=", "-b", "main"]);
        fixture(
            &bare,
            &["init", "--quiet", "--bare", "--template=", "-b", "main"],
        );
        fixture(&root, &["config", "user.name", "Workspace Fixture"]);
        fixture(&root, &["config", "user.email", "fixture@example.invalid"]);
        fixture(&root, &["config", "commit.gpgSign", "false"]);
        fixture(&root, &["config", "core.autocrlf", "false"]);
        let local_remote = workspace::display_path(&bare);
        fixture(&root, &["remote", "add", "origin", &local_remote]);

        let repo = identify(&root, "").unwrap();
        assert!(status(&repo, false).unwrap().head.is_none());
        fs::write(root.join("中文 A.txt"), b"first\n").unwrap();
        fs::write(root.join("B.txt"), b"second\n").unwrap();
        apply(&repo, "stage", &["中文 A.txt", "B.txt"], None, None).unwrap();
        apply(&repo, "unstage", &["B.txt"], None, None).unwrap();
        assert!(
            status(&repo, false)
                .unwrap()
                .changes
                .iter()
                .any(|row| row.path == "B.txt" && row.untracked)
        );
        apply(&repo, "stage", &["B.txt"], None, None).unwrap();
        let before = index_data(&repo.index).unwrap();
        assert!(
            matches!(apply(&repo, "commit", &["B.txt"], None, None), Err(e) if e == "git_confirm_entire_index")
        );
        assert_eq!(index_data(&repo.index).unwrap(), before);
        let partial = apply(&repo, "commit_push", &["中文 A.txt", "B.txt"], None, None).unwrap();
        assert!(
            partial.committed.is_some()
                && partial.push_error.as_deref() == Some("git_choose_remote")
        );
        assert!(
            apply(&repo, "push", &[], None, Some("origin"))
                .unwrap()
                .pushed
        );
        fixture(
            &parent,
            &[
                "-c",
                "core.autocrlf=false",
                "clone",
                "--quiet",
                &local_remote,
                &workspace::display_path(&second),
            ],
        );
        assert_eq!(fs::read(second.join("中文 A.txt")).unwrap(), b"first\n");
        fixture(&second, &["config", "user.name", "Workspace Fixture"]);
        fixture(
            &second,
            &["config", "user.email", "fixture@example.invalid"],
        );
        fixture(&second, &["config", "commit.gpgSign", "false"]);
        fs::write(second.join("来自远程.txt"), b"from remote\n").unwrap();
        fixture(&second, &["add", "--", "来自远程.txt"]);
        fixture(&second, &["commit", "-m", "remote fixture"]);
        fixture(&second, &["push", "--", "origin", "main"]);
        apply(&repo, "fetch", &[], None, Some("origin")).unwrap();
        assert_eq!(status(&repo, false).unwrap().behind, Some(1));
        apply(&repo, "pull", &[], None, None).unwrap();
        assert_eq!(
            fs::read(root.join("来自远程.txt")).unwrap(),
            b"from remote\n"
        );

        fs::write(root.join("中文 A.txt"), b"staged\n").unwrap();
        apply(&repo, "stage", &["中文 A.txt"], None, None).unwrap();
        fs::write(root.join("中文 A.txt"), b"working\n").unwrap();
        let index = diff(&repo, "中文 A.txt", "index", None).unwrap();
        let work = diff(&repo, "中文 A.txt", "working", None).unwrap();
        assert_eq!(index.left.text.as_deref(), Some("first\n"));
        assert_eq!(index.right.text.as_deref(), Some("staged\n"));
        assert_eq!(work.left.text.as_deref(), Some("staged\n"));
        assert_eq!(work.right.text.as_deref(), Some("working\n"));
        assert!(
            matches!(apply(&repo, "branch_switch", &[], Some("main"), None), Err(e) if e == "git_dirty_worktree")
        );
        let discard = Action {
            kind: "discard".into(),
            id: 2,
            stamp: Some(status(&repo, false).unwrap().stamp),
            paths: vec!["中文 A.txt".into()],
            message: None,
            target: None,
            renamed: None,
            remote: None,
            version: work.right.version,
            confirmed: true,
            options: Default::default(),
        };
        fs::write(root.join("中文 A.txt"), b"new external data\n").unwrap();
        assert!(
            matches!(mutate(&repo, &discard, &AtomicBool::new(false), 0), Err(ref error) if error == "git_working_version_changed")
        );
        fs::write(root.join("中文 A.txt"), b"working\n").unwrap();
        mutate(&repo, &discard, &AtomicBool::new(false), 0).unwrap();
        assert_eq!(fs::read(root.join("中文 A.txt")).unwrap(), b"staged\n");
        apply(&repo, "amend", &["中文 A.txt"], None, None).unwrap();
        apply(&repo, "branch_create", &[], Some("feature/test"), None).unwrap();
        apply(&repo, "branch_switch", &[], Some("feature/test"), None).unwrap();
        assert_eq!(
            status(&repo, false).unwrap().branch.as_deref(),
            Some("feature/test")
        );
        apply(&repo, "branch_switch", &[], Some("main"), None).unwrap();
        apply(&repo, "branch_delete", &[], Some("feature/test"), None).unwrap();

        let linked = parent.join("链接工作树");
        fixture(
            &root,
            &[
                "worktree",
                "add",
                "--detach",
                &workspace::display_path(&linked),
                "HEAD",
            ],
        );
        let linked_repo = identify(&linked, "").unwrap();
        assert_eq!(linked_repo.common_dir, repo.common_dir);
        assert_ne!(linked_repo.git_dir, repo.git_dir);
        assert!(status(&linked_repo, false).unwrap().branch.is_none());
        let choices = discover(&parent).unwrap();
        assert!(choices.iter().any(|choice| choice.id == "源 仓库"));
        assert!(choices.iter().any(|choice| choice.id == "链接工作树"));

        let missing = workspace::display_path(&parent.join("失效的远程.git"));
        fixture(&root, &["remote", "add", "offline", &missing]);
        fs::write(root.join("断线样本.txt"), b"test\n").unwrap();
        apply(&repo, "stage", &["断线样本.txt"], None, None).unwrap();
        let lost = apply(
            &repo,
            "commit_push",
            &["断线样本.txt"],
            None,
            Some("offline"),
        )
        .unwrap();
        assert_eq!(lost.push_error.as_deref(), Some("git_remote_failed"));
        assert_eq!(head(&repo).unwrap(), lost.committed);

        let sub = root.join("子目录");
        fs::create_dir(&sub).unwrap();
        assert!(
            !status(&identify(&sub, "").unwrap(), false)
                .unwrap()
                .writable
        );
        let lock = repo.index.with_extension("lock");
        let external = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
            .unwrap();
        fs::write(root.join("extra.txt"), b"x").unwrap();
        assert!(
            matches!(apply(&repo, "stage", &["extra.txt"], None, None), Err(e) if e == "git_locked")
        );
        assert!(lock.exists());
        drop(external);
    }

    /// Parses a rename with spaces, unresolved paths and an unborn branch.
    #[test]
    fn parses_porcelain_with_two_rename_paths() {
        let hash = "1234567890123456789012345678901234567890";
        let git = format!(
            "# branch.oid (initial)\0# branch.head main\0\
            2 R. N... 100644 100644 100644 {hash} {hash} R100 新 文件.txt\0旧 文件.txt\0\
            u UU N... 100644 100644 100644 100644 {hash} {hash} {hash} 冲突.txt\0! ignored/\0"
        );
        let output = parse(git.as_bytes()).unwrap();
        assert_eq!(output.branch.as_deref(), Some("main"));
        assert_eq!(output.changes[0].original.as_deref(), Some("旧 文件.txt"));
        assert!(output.changes[1].conflict && output.changes[2].ignored);
    }
}
