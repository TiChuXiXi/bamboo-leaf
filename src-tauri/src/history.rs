// Read Git history, commit trees and line attribution through bounded native commands.
use crate::git::{self, Diff, Repository};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    sync::atomic::{AtomicBool, Ordering},
};

const LIMIT: u64 = 4 * 1024 * 1024;
// Sort only IDs, timestamps and relationships before loading full metadata for a single page.
const CHRONOLOGY_LIMIT: u64 = 32 * 1024 * 1024;
const ORDER_FORMAT: &str = "--format=%x1e%H%x00%ct%x00%P";
const PAGE: usize = 128;
const LOG_FORMAT: &str = "--format=%x1e%H%x00%P%x00%an%x00%cI%x00%D%x00%s";

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Read {
    Log {
        reference: String,
        exclude: Option<String>,
        offset: usize,
        stamp: Option<String>,
        author: String,
        text: String,
        since: String,
        until: String,
        path: String,
        follow: bool,
    },
    Detail {
        oid: String,
        parent: Option<String>,
    },
    Compare {
        left: String,
        right: String,
        merge_base: bool,
    },
    Diff {
        left: Option<String>,
        right: String,
        old_path: Option<String>,
        path: Option<String>,
        encoding: Option<String>,
    },
    File {
        oid: String,
        path: String,
        encoding: Option<String>,
    },
    Blame {
        path: String,
        version: String,
        start: usize,
        size: usize,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ResultData {
    Log(Page),
    Detail(Detail),
    Compare(ChangeSet),
    Diff(Diff),
    File(git::DiffSide),
    Blame(Attribution),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    oid: String,
    parents: Vec<String>,
    author: String,
    date: String,
    refs: String,
    subject: String,
    file_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    rows: Vec<Commit>,
    references: Vec<Reference>,
    stamp: String,
    next: Option<usize>,
    graph: Vec<GraphLinks>,
    path_limited: bool,
}

// Edges are directed forward in display order. The commit details always keep the true parents.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct GraphLinks {
    following: Vec<String>,
    omitted_parent: bool,
}

struct ChronologyRow {
    oid: String,
    timestamp: i64,
    parents: Vec<String>,
    file_path: Option<String>,
}

#[derive(Serialize)]
pub struct Detail {
    commit: Commit,
    message: String,
    changes: ChangeSet,
}

#[derive(Serialize)]
pub struct ChangeSet {
    left: Option<String>,
    right: String,
    pub(crate) files: Vec<Change>,
}

#[derive(Serialize)]
pub struct Change {
    pub(crate) code: char,
    pub(crate) old_path: Option<String>,
    pub(crate) path: Option<String>,
}

#[derive(Serialize)]
pub struct Attribution {
    state: &'static str,
    lines: BTreeMap<usize, BlameLine>,
    total: usize,
}

#[derive(Default, Serialize)]
pub struct BlameLine {
    oid: Option<String>,
    path: Option<String>,
    author: String,
    time: i64,
    summary: String,
}

/// Executes the typed request against an already scoped worktree. Reads only local Git/file data.
pub fn read(repo: &Repository, request: &Read, cancel: &AtomicBool) -> Result<ResultData, String> {
    match request {
        Read::Log { .. } => log(repo, request, cancel).map(ResultData::Log),
        Read::Detail { oid, parent } => {
            detail(repo, oid, parent.as_deref(), cancel).map(ResultData::Detail)
        }
        Read::Compare {
            left,
            right,
            merge_base,
        } => {
            let left = resolve(repo, left, cancel)?;
            let right = resolve(repo, right, cancel)?;
            let base = if *merge_base {
                let data = run(repo, &["merge-base", &left, &right], cancel)?;
                let oid = git::line(&data)?;
                require_oid(oid)?;
                oid.to_owned()
            } else {
                left
            };
            change_set(repo, Some(&base), &right, cancel).map(ResultData::Compare)
        }
        Read::Diff {
            left,
            right,
            old_path,
            path,
            encoding,
        } => {
            let left = match (left.as_deref(), old_path.as_deref()) {
                (Some(oid), Some(path)) => {
                    snapshot(repo, "左侧提交", oid, path, encoding.as_deref(), cancel)?
                }
                _ => git::side("空树或无文件", String::new(), None, None),
            };
            let right = match path.as_deref() {
                Some(path) => snapshot(repo, "右侧提交", right, path, encoding.as_deref(), cancel)?,
                None => git::side("无文件", String::new(), None, None),
            };
            Ok(ResultData::Diff(Diff { left, right }))
        }
        Read::File {
            oid,
            path,
            encoding,
        } => {
            snapshot(repo, "历史文件", oid, path, encoding.as_deref(), cancel).map(ResultData::File)
        }
        Read::Blame {
            path,
            version,
            start,
            size,
        } => blame(repo, path, version, *start, *size, cancel).map(ResultData::Blame),
    }
}

/// Runs only native arguments, with literal paths and physical objects. Returns bounded stdout.
fn run(repo: &Repository, args: &[&str], cancel: &AtomicBool) -> Result<Vec<u8>, String> {
    run_bounded(repo, args, cancel, LIMIT)
}

/// Applies the normal read restrictions with the caller's bounded output allowance.
fn run_bounded(
    repo: &Repository,
    args: &[&str],
    cancel: &AtomicBool,
    limit: u64,
) -> Result<Vec<u8>, String> {
    let mut native = vec![
        "--literal-pathspecs",
        "--no-replace-objects",
        "--no-lazy-fetch",
    ];
    native.extend_from_slice(args);
    git::command(&repo.root, &native, limit, Some(cancel), None)
}

/// Checks a full SHA-1 or SHA-256 identifier before it is used as a revision.
fn require_oid(oid: &str) -> Result<(), String> {
    if git::object_id(oid) {
        Ok(())
    } else {
        Err("git_history_revision".into())
    }
}

/// Resolves an exact object or displayed ref to a full commit ID without invoking revision expressions from IPC.
pub(crate) fn resolve(
    repo: &Repository,
    value: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let named_ref = ["refs/heads/", "refs/remotes/", "refs/tags/"]
        .iter()
        .any(|prefix| value.starts_with(prefix));
    if !git::object_id(value)
        && !(named_ref
            && value.len() < 1024
            && !value.contains("..")
            && !value.contains("@{")
            && !value
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\{}%".contains(c)))
    {
        return Err("git_history_revision".into());
    }
    let revision = format!("{value}^{{commit}}");
    let data = run(
        repo,
        &["rev-parse", "--verify", "--end-of-options", &revision],
        cancel,
    )?;
    let oid = git::line(&data)?;
    require_oid(oid)?;
    Ok(oid.to_owned())
}

/// Restricts historical path queries to the selected workspace without requiring a file to still exist.
fn scoped_path(repo: &Repository, path: &str) -> Result<bool, String> {
    let relative = crate::files::relative(path)?;
    let prefix = repo
        .scope
        .strip_prefix(&repo.root)
        .map_err(|_| "path_outside_workspace")?;
    Ok(relative.starts_with(prefix))
}

#[derive(Serialize)]
struct Reference {
    name: String,
    oid: String,
    symbolic: Option<String>,
}

struct RefSnapshot {
    stamp: String,
    names: Vec<Reference>,
    head: Option<String>,
}

/// Returns one bounded native Git snapshot of current HEAD, branch/tag names and object IDs.
fn references(repo: &Repository, cancel: &AtomicBool) -> Result<RefSnapshot, String> {
    let raw = run(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
        cancel,
    )?;
    let head = git::head(repo)?;
    let mut names = Vec::new();
    for entry in git::line(&raw)?.lines() {
        let mut fields = entry.split('\0');
        let name = fields.next().ok_or("git_history_output")?;
        let object = fields.next().ok_or("git_history_output")?;
        let peeled = fields.next().ok_or("git_history_output")?;
        let symbolic = fields.next().ok_or("git_history_output")?;
        let oid = if peeled.is_empty() { object } else { peeled };
        require_oid(oid)?;
        names.push(Reference {
            name: name.to_owned(),
            oid: oid.to_owned(),
            symbolic: (!symbolic.is_empty()).then(|| symbolic.to_owned()),
        });
    }
    let mut identity = raw;
    if let Some(oid) = &head {
        identity.extend_from_slice(oid.as_bytes());
    }
    Ok(RefSnapshot {
        stamp: git::fingerprint(&identity),
        names,
        head,
    })
}

/// Finds bounded commit IDs for an exact hash or prefix; other input remains a literal message filter.
fn hashes(
    repo: &Repository,
    text: &str,
    start: Option<&str>,
    cancel: &AtomicBool,
) -> Result<Option<Vec<String>>, String> {
    if !(4..=64).contains(&text.len()) || !text.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Ok(None);
    }
    let candidates = if git::object_id(text) {
        text.to_ascii_lowercase()
    } else {
        let option = format!("--disambiguate={}", text.to_ascii_lowercase());
        let raw = run(repo, &["rev-parse", &option], cancel)?;
        git::line(&raw)?.to_owned()
    };
    let mut commits = Vec::new();
    let mut matched = git::object_id(text);
    for oid in candidates.lines().take(24) {
        let Ok(commit) = resolve(repo, oid, cancel) else {
            continue;
        };
        matched = true;
        if start.is_none_or(|tip| {
            run(repo, &["merge-base", "--is-ancestor", &commit, tip], cancel).is_ok()
        }) && !commits.contains(&commit)
        {
            commits.push(commit);
        }
    }
    Ok(matched.then_some(commits))
}

/// Validates an ISO local calendar day before building Git's inclusive day bounds.
fn calendar_day(value: &str) -> bool {
    let fields = value.split('-').collect::<Vec<_>>();
    let [year, month, day] = fields.as_slice() else {
        return false;
    };
    if year.len() != 4
        || month.len() != 2
        || day.len() != 2
        || !fields
            .iter()
            .all(|part| part.bytes().all(|b| b.is_ascii_digit()))
    {
        return false;
    }
    let year = year.parse::<u16>().unwrap_or(0);
    let month = month.parse::<u8>().unwrap_or(0);
    let day = day.parse::<u8>().unwrap_or(0);
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let length = match month {
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    year > 0 && day > 0 && day <= length
}

/// Validates filters and returns one chronological page whose references stayed stable.
fn log(repo: &Repository, request: &Read, cancel: &AtomicBool) -> Result<Page, String> {
    let Read::Log {
        reference,
        exclude,
        offset,
        stamp,
        author,
        text,
        since,
        until,
        path,
        follow,
    } = request
    else {
        return Err("git_history_request".into());
    };
    if *offset > 2_000_000
        || [author, text, since, until]
            .iter()
            .any(|value| value.len() > 256 || value.contains('\0'))
    {
        return Err("git_history_filter".into());
    }
    if [since, until]
        .iter()
        .any(|date| !date.is_empty() && !calendar_day(date))
        || !since.is_empty() && !until.is_empty() && since > until
    {
        return Err("git_history_date".into());
    }
    if !path.is_empty() && !scoped_path(repo, path)? {
        return Err("path_outside_workspace".into());
    }
    let initial = references(repo, cancel)?;
    if stamp
        .as_ref()
        .is_some_and(|expected| expected != &initial.stamp)
    {
        return Err("git_history_changed".into());
    }
    let start = match reference.as_str() {
        "all" => None,
        "HEAD" => initial.head.clone(),
        value => Some(resolve(repo, value, cancel)?),
    };
    if *follow {
        if path.is_empty() || reference == "all" || path.ends_with(['/', '\\']) {
            return Err("git_history_follow".into());
        }
        if let Some(oid) = &start {
            // A deleted file may have no entry at the tip. A known tree is never a single-file history.
            let name = format!("{oid}:{path}");
            if run(repo, &["cat-file", "-t", &name], cancel)
                .is_ok_and(|kind| kind.starts_with(b"tree"))
            {
                return Err("git_history_follow".into());
            }
        }
    }
    let excluded = exclude
        .as_deref()
        .map(|value| resolve(repo, value, cancel))
        .transpose()?;
    let mut matches = hashes(repo, text, start.as_deref(), cancel)?;
    if let (Some(commits), Some(oid)) = (&mut matches, &excluded) {
        commits.retain(|commit| {
            run(repo, &["merge-base", "--is-ancestor", commit, oid], cancel).is_err()
        });
    }
    let empty = matches.as_ref().is_some_and(Vec::is_empty)
        || (matches.is_none()
            && start.is_none()
            && (reference != "all" || initial.head.is_none() && initial.names.is_empty()));
    if empty {
        return Ok(Page {
            rows: Vec::new(),
            references: initial.names,
            stamp: initial.stamp,
            next: None,
            graph: Vec::new(),
            path_limited: !path.is_empty() || repo.scope != repo.root,
        });
    }
    let author_opt = format!("--author={author}");
    let grep_opt = format!("--grep={text}");
    let since_opt = format!("--since-as-filter={since}T00:00:00");
    let until_opt = format!("--until={until}T23:59:59");
    let mut args = vec![
        "log",
        "--topo-order",
        "--no-show-signature",
        "--no-notes",
        "--encoding=UTF-8",
        "--no-decorate",
        "--fixed-strings",
        "--regexp-ignore-case",
        ORDER_FORMAT,
        "-z",
    ];
    let follow = *follow && !path.is_empty();
    if follow {
        args.extend([
            "--follow",
            "-M",
            "--name-status",
            "--no-ext-diff",
            "--no-textconv",
        ]);
    } else {
        args.extend(["--full-history", "--no-patch"]);
    }
    if !author.is_empty() {
        args.push(&author_opt);
    }
    if !since.is_empty() {
        args.push(&since_opt);
    }
    if !until.is_empty() {
        args.push(&until_opt);
    }
    if let Some(ref matches) = matches {
        args.push("--no-walk");
        args.extend(matches.iter().map(String::as_str));
    } else if let Some(ref oid) = start {
        args.push(oid);
    } else {
        args.extend(["--branches", "--remotes", "--tags"]);
        if let Some(ref head) = initial.head {
            args.push(head);
        }
    }
    let excluded_revision;
    if matches.is_none()
        && let Some(excluded) = excluded.as_ref()
    {
        excluded_revision = format!("^{excluded}");
        args.push(&excluded_revision);
    }
    if matches.is_none() && !text.is_empty() {
        args.push(&grep_opt);
    }
    args.push("--");
    let scope = repo
        .scope
        .strip_prefix(&repo.root)
        .map_err(|_| "path_outside_workspace")?
        .to_str()
        .ok_or("git_history_output")?
        .replace('\\', "/");
    let path = if path.is_empty() { &scope } else { path };
    if !path.is_empty() {
        args.push(path);
    }
    let output = run_bounded(repo, &args, cancel, CHRONOLOGY_LIMIT).map_err(|error| {
        if error == "tool_output_limit" {
            "git_history_order_limit".into()
        } else {
            error
        }
    })?;
    let mut order = chronology(&output, follow, cancel)?;
    if !scope.is_empty() && follow {
        // Git may follow a rename outside the opened directory. Exclude those records before sorting or linking.
        order.retain(|row| {
            row.file_path
                .as_deref()
                .is_none_or(|name| scoped_path(repo, name).unwrap_or(false))
        });
    }
    // Keep Git's topological order only as a stable tie-break for identical commit timestamps.
    order.sort_by_key(|row| Reverse(row.timestamp));
    let (rows, graph, next) = chronological_page(repo, &order, *offset, cancel)?;
    if references(repo, cancel)?.stamp != initial.stamp {
        return Err("git_history_changed".into());
    }
    Ok(Page {
        rows,
        graph,
        next,
        references: initial.names,
        stamp: initial.stamp,
        path_limited: !path.is_empty(),
    })
}

/// Parses Git's compact ordering records and retains the path observed by Git's rename traversal.
fn chronology(
    output: &[u8],
    follow: bool,
    cancel: &AtomicBool,
) -> Result<Vec<ChronologyRow>, String> {
    let text = std::str::from_utf8(output).map_err(|_| "git_history_output")?;
    let mut fields = text.split('\0').peekable();
    let mut rows = Vec::new();
    while let Some(marker) = fields.next() {
        if marker.is_empty() {
            continue;
        }
        if rows.len().is_multiple_of(1024) && cancel.load(Ordering::Relaxed) {
            return Err("git_cancelled".into());
        }
        let oid = marker.strip_prefix('\x1e').ok_or("git_history_output")?;
        require_oid(oid)?;
        let timestamp = fields
            .next()
            .ok_or("git_history_output")?
            .parse()
            .map_err(|_| "git_history_output")?;
        let parents = parents(&mut fields)?;
        let mut file_path = None;
        if follow {
            while fields
                .peek()
                .is_some_and(|token| !token.starts_with('\x1e'))
            {
                let code = fields.next().unwrap_or("").trim_start_matches('\n');
                if code.is_empty() {
                    continue;
                }
                let first = fields.next().ok_or("git_history_output")?;
                let last = if code.starts_with(['R', 'C']) {
                    fields.next().ok_or("git_history_output")?
                } else {
                    first
                };
                file_path = Some(last.to_owned());
            }
        }
        rows.push(ChronologyRow {
            oid: oid.to_owned(),
            timestamp,
            parents,
            file_path,
        });
    }
    Ok(rows)
}

/// Loads only the requested sorted IDs. Returns their graph links and the next offset, without changing Git.
fn chronological_page(
    repo: &Repository,
    order: &[ChronologyRow],
    offset: usize,
    cancel: &AtomicBool,
) -> Result<(Vec<Commit>, Vec<GraphLinks>, Option<usize>), String> {
    let end = (offset + PAGE).min(order.len());
    let Some(selected) = order
        .get(offset..end)
        .filter(|selected| !selected.is_empty())
    else {
        return Ok((Vec::new(), Vec::new(), None));
    };
    let mut args = vec![
        "log",
        "--no-walk=unsorted",
        "--no-show-signature",
        "--no-notes",
        "--encoding=UTF-8",
        "--decorate=short",
        "--no-patch",
        LOG_FORMAT,
        "-z",
    ];
    args.extend(selected.iter().map(|row| row.oid.as_str()));
    args.push("--");
    let output = run(repo, &args, cancel)?;
    let text = std::str::from_utf8(&output).map_err(|_| "git_history_output")?;
    // Only empty record separators may be skipped. Empty author, decoration and subject fields are meaningful.
    let mut tokens = text.split('\0');
    let mut rows = Vec::with_capacity(selected.len());
    for indexed in selected {
        let marker = tokens
            .by_ref()
            .find(|field| !field.is_empty())
            .ok_or("git_history_output")?;
        let oid = marker.strip_prefix('\x1e').ok_or("git_history_output")?;
        if oid != indexed.oid {
            return Err("git_history_output".into());
        }
        let mut row = commit(oid, &mut tokens)?;
        row.file_path.clone_from(&indexed.file_path);
        rows.push(row);
    }
    if tokens.any(|field| !field.is_empty()) {
        return Err("git_history_output".into());
    }
    let graph = chronological_links(order, offset, end, cancel)?;
    Ok((rows, graph, (end < order.len()).then_some(end)))
}

/// Orients each real relationship toward the row drawn later, including parents with newer clock times.
fn chronological_links(
    order: &[ChronologyRow],
    offset: usize,
    end: usize,
    cancel: &AtomicBool,
) -> Result<Vec<GraphLinks>, String> {
    let positions: HashMap<_, _> = order
        .iter()
        .enumerate()
        .map(|(index, row)| (row.oid.as_str(), index))
        .collect();
    let mut links: Vec<_> = (offset..end).map(|_| GraphLinks::default()).collect();
    for (index, child) in order.iter().enumerate().skip(offset) {
        if index.is_multiple_of(1024) && cancel.load(Ordering::Relaxed) {
            return Err("git_cancelled".into());
        }
        for parent in &child.parents {
            match positions.get(parent.as_str()).copied() {
                Some(other) if (offset..end).contains(&other) && other < index => {
                    // With a newer parent, its row starts the edge toward this actual child.
                    links[other - offset].following.push(child.oid.clone());
                }
                Some(other) if index < end && other > index => {
                    links[index - offset].following.push(parent.clone());
                }
                None if index < end => links[index - offset].omitted_parent = true,
                _ => (),
            }
        }
    }
    Ok(links)
}

/// Reads and validates the complete parent IDs shared by both native log formats.
fn parents<'a>(fields: &mut impl Iterator<Item = &'a str>) -> Result<Vec<String>, String> {
    fields
        .next()
        .ok_or("git_history_output")?
        .split_ascii_whitespace()
        .map(|id| {
            require_oid(id)?;
            Ok(id.to_owned())
        })
        .collect()
}

/// Reads the six commit fields shared by log and detail; all parent IDs remain complete.
fn commit<'a>(oid: &str, fields: &mut impl Iterator<Item = &'a str>) -> Result<Commit, String> {
    require_oid(oid)?;
    let parents = parents(fields)?;
    let author = fields
        .next()
        .ok_or("git_history_output")?
        .chars()
        .take(256)
        .collect();
    let date = fields.next().ok_or("git_history_output")?.to_owned();
    let refs = fields
        .next()
        .ok_or("git_history_output")?
        .chars()
        .take(1024)
        .collect();
    let subject = fields
        .next()
        .ok_or("git_history_output")?
        .chars()
        .take(1024)
        .collect();
    Ok(Commit {
        oid: oid.to_owned(),
        parents,
        author,
        date,
        refs,
        subject,
        file_path: None,
    })
}

/// Loads exact commit metadata and parent-specific file changes, with root commits using their empty tree.
fn detail(
    repo: &Repository,
    oid: &str,
    parent: Option<&str>,
    cancel: &AtomicBool,
) -> Result<Detail, String> {
    require_oid(oid)?;
    let out = run(
        repo,
        &[
            "show",
            "--no-patch",
            "--no-notes",
            "--no-show-signature",
            "--decorate=short",
            "--encoding=UTF-8",
            "--format=%H%x00%P%x00%an%x00%cI%x00%D%x00%s%x00%B",
            oid,
            "--",
        ],
        cancel,
    )?;
    let mut fields = std::str::from_utf8(&out)
        .map_err(|_| "git_history_output")?
        .split('\0');
    let actual = fields.next().ok_or("git_history_output")?;
    if !actual.eq_ignore_ascii_case(oid) {
        return Err("git_history_output".into());
    }
    let commit = commit(actual, &mut fields)?;
    if parent.is_some_and(|id| !commit.parents.iter().any(|actual| actual == id)) {
        return Err("git_history_parent".into());
    }
    let left = parent.or(commit.parents.first().map(String::as_str));
    let changes = change_set(repo, left, actual, cancel)?;
    let message = fields
        .collect::<Vec<_>>()
        .join("\0")
        .trim_end_matches('\n')
        .to_owned();
    Ok(Detail {
        commit,
        message,
        changes,
    })
}

/// Compares two exact commit trees, or one root tree, returning rename paths from Git's raw records.
pub(crate) fn change_set(
    repo: &Repository,
    left: Option<&str>,
    right: &str,
    cancel: &AtomicBool,
) -> Result<ChangeSet, String> {
    require_oid(right)?;
    let mut args = vec![
        "diff-tree",
        "--no-commit-id",
        "--no-ext-diff",
        "--no-textconv",
        "--raw",
        "-r",
        "-M",
        "-z",
    ];
    if let Some(left) = left {
        require_oid(left)?;
        args.push(left);
    } else {
        args.push("--root");
    }
    args.extend([right, "--"]);
    let bytes = run(repo, &args, cancel)?;
    let out = std::str::from_utf8(&bytes).map_err(|_| "git_history_output")?;
    let mut tokens = out.split('\0');
    let mut files = Vec::new();
    while let Some(header) = tokens.next().filter(|record| !record.is_empty()) {
        let code = header
            .strip_prefix(':')
            .and_then(|s| s.split_ascii_whitespace().nth(4))
            .and_then(|s| s.chars().next())
            .ok_or("git_history_output")?;
        let old = tokens.next().ok_or("git_history_output")?;
        let new = if matches!(code, 'R' | 'C') {
            tokens.next().ok_or("git_history_output")?
        } else {
            old
        };
        // A rename through the workspace boundary is represented with only its authorized side.
        let old_path =
            (code != 'A' && scoped_path(repo, old).unwrap_or(false)).then(|| old.to_owned());
        let path = (code != 'D' && scoped_path(repo, new).unwrap_or(false)).then(|| new.to_owned());
        if old_path.is_some() || path.is_some() {
            files.push(Change {
                code,
                old_path,
                path,
            });
        }
    }
    Ok(ChangeSet {
        left: left.map(str::to_owned),
        right: right.to_owned(),
        files,
    })
}

/// Resolves the exact path inside a commit tree and reuses M2's bounded text decoding.
pub(crate) fn snapshot(
    repo: &Repository,
    label: &'static str,
    oid: &str,
    path: &str,
    codec: Option<&str>,
    cancel: &AtomicBool,
) -> Result<git::DiffSide, String> {
    require_oid(oid)?;
    if !scoped_path(repo, path)? {
        return Err("path_outside_workspace".into());
    }
    let data = run(
        repo,
        &["ls-tree", "-z", "--full-tree", oid, "--", path],
        cancel,
    )?;
    if data.is_empty() {
        return Ok(git::side(label, path.into(), None, codec));
    }
    let record = std::str::from_utf8(&data).map_err(|_| "git_history_output")?;
    let (meta, name) = record
        .trim_end_matches('\0')
        .split_once('\t')
        .ok_or("git_history_output")?;
    let mut fields = meta.split_ascii_whitespace();
    let mode = fields.next().ok_or("git_history_output")?;
    let kind = fields.next().ok_or("git_history_output")?;
    let blob = fields.next().ok_or("git_history_output")?;
    if name != path {
        return Err("git_history_output".into());
    }
    if kind != "blob" || mode == "120000" {
        return Ok(git::DiffSide {
            label,
            path: path.into(),
            kind: "object",
            encoding: None,
            text: None,
            version: None,
        });
    }
    git::object_with_cancel(repo, label, path, blob, codec, Some(cancel))
}

/// Reads blame from physical commit objects and maps only Git-confirmed unchanged working lines.
fn blame(
    repo: &Repository,
    path: &str,
    version: &str,
    start: usize,
    size: usize,
    cancel: &AtomicBool,
) -> Result<Attribution, String> {
    if !scoped_path(repo, path)? {
        return Err("path_outside_workspace".into());
    }
    if start == 0 || !(1..=2048).contains(&size) {
        return Err("git_history_filter".into());
    }
    let data = git::working(repo, path)?.ok_or("git_history_changed")?;
    let empty = |state| Attribution {
        state,
        lines: BTreeMap::new(),
        total: 0,
    };
    if data.len() as u64 > git::BLOB_LIMIT {
        return Ok(empty("unsupported"));
    }
    if git::fingerprint(&data) != version {
        return Err("git_history_changed".into());
    }
    if !line_encoding(&data) {
        return Ok(empty("unsupported"));
    }
    let lines = byte_lines(&data);
    let end = start.saturating_add(size - 1).min(lines.len());
    if start > end {
        return Ok(Attribution {
            state: "ready",
            lines: BTreeMap::new(),
            total: lines.len(),
        });
    }

    let head = git::head(repo)?;
    let Some(oid) = head.as_deref() else {
        return uncommitted(repo, path, cancel);
    };
    let revision = format!("{oid}:{path}");
    let (ok, baseline, _) = match crate::local_tools::git(
        &repo.root,
        &[
            "--no-lazy-fetch",
            "--no-replace-objects",
            "cat-file",
            "blob",
            &revision,
        ],
        git::BLOB_LIMIT,
        Some(cancel),
        None,
    ) {
        Err(error) if error == "tool_output_limit" => return Ok(empty("unsupported")),
        result => result?,
    };
    if !ok {
        return uncommitted(repo, path, cancel);
    }
    if !line_encoding(&baseline) {
        return Ok(empty("unsupported"));
    }
    let base = byte_lines(&baseline);
    let mapping = surviving_lines(&baseline, &data, &base, &lines, start..=end, cancel)?;
    let mut records: BTreeMap<usize, BlameLine> = (start..=end)
        .map(|number| (number, BlameLine::default()))
        .collect();
    if !mapping.is_empty() {
        // Providing a commit ID keeps Git on immutable blobs. Working-tree blame would run clean filters.
        let mut options = vec![
            "-c",
            "core.quotePath=false",
            "blame",
            "--line-porcelain",
            "--no-textconv",
            "--encoding=UTF-8",
        ];
        let ranges = blame_ranges(mapping.keys().copied());
        for range in &ranges {
            options.extend(["-L", range]);
        }
        options.extend([oid, "--", path]);
        let stdout = run(repo, &options, cancel)?;
        for (number, record) in blame_records(repo, &stdout, &base, &mapping)? {
            records.insert(number, record);
        }
    }
    if git::working(repo, path)?.as_deref() != Some(data.as_slice()) || git::head(repo)? != head {
        return Err("git_history_changed".into());
    }
    Ok(Attribution {
        state: "ready",
        lines: records,
        total: lines.len(),
    })
}

/// Distinguishes a staged new file from an untracked path without reading arbitrary file content.
fn uncommitted(repo: &Repository, path: &str, cancel: &AtomicBool) -> Result<Attribution, String> {
    let tracked = run(repo, &["ls-files", "--full-name", "-z", "--", path], cancel)?;
    let state = if tracked.is_empty() {
        "untracked"
    } else {
        "uncommitted"
    };
    Ok(Attribution {
        state,
        lines: BTreeMap::new(),
        total: 0,
    })
}

/// Returns the requested working-to-HEAD line matches using exact text and Git's zero-context hunks.
fn surviving_lines(
    baseline: &[u8],
    working: &[u8],
    base: &[&[u8]],
    current: &[&[u8]],
    requested: std::ops::RangeInclusive<usize>,
    cancel: &AtomicBool,
) -> Result<BTreeMap<usize, usize>, String> {
    let (start, end) = (*requested.start(), *requested.end());
    let clean = base
        .iter()
        .map(|line| trim_cr(line))
        .eq(current.iter().map(|line| trim_cr(line)));
    if clean {
        return Ok((start..=end).map(|line| (line, line)).collect());
    }
    use std::io::Write as _;
    // Exact blobs are compared in temporary files outside the working repository.
    let area = tempfile::tempdir().map_err(|_| "git_history_output")?;
    let temporary = |bytes: &[u8]| -> Result<tempfile::NamedTempFile, String> {
        let mut file =
            tempfile::NamedTempFile::new_in(area.path()).map_err(|_| "git_history_output")?;
        file.write_all(bytes).map_err(|_| "git_history_output")?;
        Ok(file)
    };
    let old = temporary(baseline)?;
    let new = temporary(working)?;
    let from = old.path().to_str().ok_or("git_history_output")?;
    let to = new.path().to_str().ok_or("git_history_output")?;
    let (same, patch, stderr) = crate::local_tools::git(
        area.path(),
        &[
            "--no-lazy-fetch",
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--text",
            "--ignore-cr-at-eol",
            "--no-indent-heuristic",
            "--diff-algorithm=myers",
            "--unified=0",
            "--inter-hunk-context=0",
            "--",
            from,
            to,
        ],
        LIMIT,
        Some(cancel),
        None,
    )?;
    if !same && !stderr.is_empty() {
        return Err("git_history_output".into());
    }
    let mut hunks = Vec::new();
    for line in patch
        .split(|byte| *byte == b'\n')
        .filter(|line| line.starts_with(b"@@ "))
    {
        let header = std::str::from_utf8(line).map_err(|_| "git_history_output")?;
        let mut fields = header.split_ascii_whitespace();
        let old = fields
            .nth(1)
            .and_then(|field| field.strip_prefix('-'))
            .ok_or("git_history_output")?;
        let new = fields
            .next()
            .and_then(|field| field.strip_prefix('+'))
            .ok_or("git_history_output")?;
        hunks.push((hunk_range(old)?, hunk_range(new)?));
    }
    if hunks.is_empty() && !same {
        return Err("git_history_output".into());
    }
    let mut mapped = BTreeMap::new();
    let mut previous = 1;
    let mut delta: isize = 0;
    let mut unchanged = |from: usize, to: usize, offset: isize| -> Result<(), String> {
        for line in from.max(start)..to.min(end + 1) {
            let original = line
                .checked_add_signed(offset)
                .ok_or("git_history_output")?;
            let Some(base_line) = original.checked_sub(1).and_then(|index| base.get(index)) else {
                continue;
            };
            if current
                .get(line - 1)
                .is_some_and(|source| trim_cr(source) == trim_cr(base_line))
            {
                mapped.insert(original, line);
            }
        }
        Ok(())
    };
    for ((old_start, old_count), (new_start, new_count)) in hunks {
        unchanged(previous, new_start, delta)?;
        previous = new_start
            .checked_add(new_count)
            .ok_or("git_history_output")?;
        delta = (old_start + old_count) as isize - previous as isize;
    }
    unchanged(previous, current.len() + 1, delta)?;
    Ok(mapped)
}

/// Parses a zero-context patch range. A zero-length range starts after the indicated line.
fn hunk_range(value: &str) -> Result<(usize, usize), String> {
    let (start, count) = value.split_once(',').unwrap_or((value, "1"));
    let start = start.parse::<usize>().map_err(|_| "git_history_output")?;
    let count = count.parse::<usize>().map_err(|_| "git_history_output")?;
    Ok((
        start
            .checked_add(usize::from(count == 0))
            .ok_or("git_history_output")?,
        count,
    ))
}

/// Combines successive HEAD lines into compact native blame ranges.
fn blame_ranges(numbers: impl IntoIterator<Item = usize>) -> Vec<String> {
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for line in numbers {
        match ranges.last_mut() {
            Some((_, end)) if *end + 1 == line => *end = line,
            _ => ranges.push((line, line)),
        }
    }
    ranges
        .into_iter()
        .map(|(start, end)| format!("{start},{end}"))
        .collect()
}

/// Reads exact committed provenance and verifies every reported source line against the HEAD blob.
fn blame_records(
    repo: &Repository,
    result: &[u8],
    lines: &[&[u8]],
    mapping: &BTreeMap<usize, usize>,
) -> Result<BTreeMap<usize, BlameLine>, String> {
    let mut records = BTreeMap::new();
    let mut number: usize = 0;
    let mut attribution = BlameLine::default();
    for line in result.split(|byte| *byte == b'\n') {
        if let Some(source) = line.strip_prefix(b"\t") {
            let expected = lines
                .get(number.saturating_sub(1))
                .ok_or("git_history_output")?;
            let output = mapping.get(&number).ok_or("git_history_output")?;
            if trim_cr(source) != trim_cr(expected) {
                return Err("git_history_output".into());
            }
            records.insert(*output, std::mem::take(&mut attribution));
            number = 0;
            continue;
        }
        let field = String::from_utf8_lossy(line);
        if number == 0 {
            let mut parts = field.split_ascii_whitespace();
            let Some(oid) = parts.next() else {
                continue;
            };
            require_oid(oid)?;
            number = parts
                .nth(1)
                .and_then(|n| n.parse::<usize>().ok())
                .ok_or("git_history_output")?;
            attribution.oid = Some(oid.to_owned());
        } else if let Some(name) = field.strip_prefix("author ") {
            attribution.author = name.to_owned();
        } else if let Some(time) = field.strip_prefix("author-time ") {
            attribution.time = time.parse().unwrap_or(0);
        } else if let Some(summary) = field.strip_prefix("summary ") {
            // The Git command already caps its total output. Keep the full subject for the one-line editor label.
            attribution.summary = summary.to_owned();
        } else if let Some(filename) = field.strip_prefix("filename ") {
            let source_path = filename
                .strip_prefix('"')
                .and_then(|path| path.strip_suffix('"'))
                .unwrap_or(filename);
            // Old paths are included only when they are inside the worktree scope and need no C escapes.
            if scoped_path(repo, source_path).unwrap_or(false) {
                attribution.path = Some(source_path.to_owned());
            }
        }
    }
    if records.len() != mapping.len() {
        return Err("git_history_output".into());
    }
    Ok(records)
}

/// Accepts LF/CRLF line-addressable bytes and rejects content with ambiguous editor line mappings.
fn line_encoding(bytes: &[u8]) -> bool {
    !bytes.contains(&0)
        && bytes
            .split(|b| *b == b'\r')
            .skip(1)
            .all(|part| part.starts_with(b"\n"))
}

/// Splits a Git byte stream on LF without inventing a final line after a trailing terminator.
fn byte_lines(bytes: &[u8]) -> Vec<&[u8]> {
    if bytes.is_empty() {
        return Vec::new();
    }
    bytes
        .strip_suffix(b"\n")
        .unwrap_or(bytes)
        .split(|byte| *byte == b'\n')
        .collect()
}

/// Removes the CR of a CRLF line when verifying bytes used for attribution.
fn trim_cr(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\r").unwrap_or(line)
}
