// Review real Git changes using scoped content identities and durable local markers.
use crate::{
    appearance, encoding, files,
    git::{self, Diff, Repository, Row, Status},
    history, local_tools, preview,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Mutex, atomic::AtomicBool},
};

const MAX_ROWS: usize = 256;
const MARK_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Range {
    Working {
        #[serde(default)]
        paths: Vec<String>,
    },
    Revisions {
        left: String,
        right: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    List {
        range: Range,
    },
    Compare {
        range: Range,
        path: String,
        mode: Option<String>,
    },
    Mark {
        range: Range,
        path: String,
        fingerprint: String,
        reviewed: bool,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Response {
    List(ReviewList),
    Compare(ReviewDiff),
    Mark(bool),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewList {
    rows: Vec<Entry>,
    stamp: Option<String>,
    baseline: Option<String>,
    target: Option<String>,
    limited: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    path: String,
    original: Option<String>,
    code: char,
    index: char,
    working: char,
    fingerprint: Option<String>,
    stageable: bool,
    conflict: bool,
    state: &'static str,
    added: Option<u32>,
    removed: Option<u32>,
}

#[derive(Serialize)]
pub struct ReviewDiff {
    diff: Diff,
    fingerprint: Option<String>,
}

type Entries = BTreeMap<String, String>;
type Stats = BTreeMap<String, (Option<u32>, Option<u32>)>;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Marks {
    version: usize,
    scopes: BTreeMap<String, Entries>,
}

#[derive(Default)]
pub struct ReviewStore(pub Mutex<()>);

/// Reads a bounded marker store, leaving malformed data in place until a save needs to recover it.
fn read_marks(folder: &Path) -> Result<(Marks, bool), String> {
    let path = folder.join("review-v1.json");
    if !path.exists() {
        return Ok((
            Marks {
                version: 1,
                ..Marks::default()
            },
            false,
        ));
    }
    let raw = preview::read_limited(&path, MARK_LIMIT)?;
    match serde_json::from_slice::<Marks>(&raw) {
        Ok(data)
            if data.version == 1
                && data.scopes.len() <= 36
                && data.scopes.values().all(|items| items.len() <= 256) =>
        {
            Ok((data, false))
        }
        _ => Ok((
            Marks {
                version: 1,
                ..Marks::default()
            },
            true,
        )),
    }
}

/// Saves the updated marker store in app data, never in the reviewed repository.
fn write_marks(folder: &Path, marks: &Marks, recover: bool) -> Result<(), String> {
    let folder = appearance::ensure_folder(folder)?;
    let path = folder.join("review-v1.json");
    if recover {
        let bytes = preview::read_limited(&path, MARK_LIMIT)?;
        let name = format!(
            "review-invalid-{}.json",
            &crate::git::fingerprint(&bytes)[..14]
        );
        let backup = folder.join(name);
        if !backup.exists() {
            appearance::atomic_file(&backup, |file| {
                use std::io::Write as _;
                file.write_all(&bytes)
                    .map_err(|_| "review_storage_failed".into())
            })?;
        }
    }
    let encoded = serde_json::to_vec(marks).map_err(|_| "review_storage_failed")?;
    if encoded.len() as u64 > MARK_LIMIT {
        return Err("review_storage_failed".into());
    }
    appearance::atomic_file(&path, |file| {
        use std::io::Write as _;
        file.write_all(&encoded)
            .map_err(|_| "review_storage_failed".into())
    })
}

/// Checks selected paths and resolves historical revisions to immutable, full commit IDs.
fn normalize(repo: &Repository, range: Range) -> Result<Range, String> {
    match range {
        Range::Working { mut paths } => {
            if paths.len() > MAX_ROWS {
                return Err("review_range_invalid".into());
            }
            for path in &paths {
                files::relative(path)?;
            }
            paths.sort_unstable();
            paths.dedup();
            Ok(Range::Working { paths })
        }
        Range::Revisions { left, right } => {
            if !git::object_id(&left) || !git::object_id(&right) {
                return Err("review_range_invalid".into());
            }
            let cancel = AtomicBool::new(false);
            Ok(Range::Revisions {
                left: history::resolve(repo, &left, &cancel)?,
                right: history::resolve(repo, &right, &cancel)?,
            })
        }
    }
}

/// Produces a local marker key without storing the absolute repository location in the marker file.
fn key(repo: &Repository, range: &Range) -> Result<String, String> {
    let input = serde_json::to_vec(&(&repo.root, &repo.scope, range))
        .map_err(|_| "review_range_invalid")?;
    Ok(git::fingerprint(&input))
}

/// Reads exact worktree bytes without following links beyond the caller's visible directory.
fn work_bytes(repo: &Repository, row: &Row) -> Result<Option<Vec<u8>>, String> {
    let bytes = git::working(repo, &row.path)?;
    if bytes
        .as_ref()
        .is_some_and(|data| data.len() as u64 > git::BLOB_LIMIT)
        || (bytes.is_none() && row.worktree != 'D' && row.index != 'D')
    {
        return Err("review_content_unavailable".into());
    }
    Ok(bytes)
}

/// Builds a version from actual worktree bytes, HEAD and index objects, path and change semantics.
fn working_version(repo: &Repository, row: &Row) -> Option<(String, Option<u32>)> {
    if row.conflict || row.ignored {
        return None;
    }
    let bytes = work_bytes(repo, row).ok()?;
    let lines = if row.untracked {
        bytes
            .as_deref()
            .and_then(|value| encoding::decode_with(value, None).ok())
            .map(|text| text.text.lines().count() as u32)
    } else {
        None
    };
    let disk = bytes.as_deref().map(git::fingerprint);
    let raw = serde_json::to_vec(&(
        &row.path,
        &row.original,
        &row.head_oid,
        &row.index_oid,
        row.index,
        row.worktree,
        disk,
    ))
    .ok()?;
    Some((git::fingerprint(&raw), lines))
}

/// Produces a stable version identifier for two immutable commit trees and their scoped change record.
fn historical_version(left: &str, right: &str, change: &history::Change) -> String {
    let identity = serde_json::to_vec(&(left, right, &change.path, &change.old_path, change.code))
        .expect("history change serializes");
    git::fingerprint(&identity)
}

/// Reads native line counts without invoking text converters, external diff programs or clean filters.
fn statistics(repo: &Repository, left: Option<&str>, right: Option<&str>) -> Result<Stats, String> {
    let overrides = local_tools::read_config(&repo.root)?;
    let mut args = vec!["--literal-pathspecs", "--no-lazy-fetch"];
    for item in &overrides {
        args.extend(["-c", item]);
    }
    args.extend([
        "diff",
        "--numstat",
        "-z",
        "--no-ext-diff",
        "--no-textconv",
        "-M",
    ]);
    if let Some(left) = left {
        args.push(left);
    } else {
        args.push("--cached");
    }
    if let Some(right) = right {
        args.push(right);
    }
    let scope = repo
        .scope
        .strip_prefix(&repo.root)
        .map_err(|_| "path_outside_workspace")?
        .to_str()
        .ok_or("review_range_invalid")?
        .replace('\\', "/");
    args.push("--");
    if !scope.is_empty() {
        args.push(&scope);
    }
    let raw = git::command(&repo.root, &args, 2 * 1024 * 1024, None, None)?;
    let output = std::str::from_utf8(&raw).map_err(|_| "review_range_invalid")?;
    let mut records = output.split_terminator('\0');
    let mut values = BTreeMap::new();
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, '\t');
        let add = fields.next().and_then(|value| value.parse().ok());
        let remove = fields.next().and_then(|value| value.parse().ok());
        let path = fields.next().ok_or("review_range_invalid")?;
        let target = if path.is_empty() {
            records.next().ok_or("review_range_invalid")?;
            records.next().ok_or("review_range_invalid")?
        } else {
            path
        };
        values.insert(target.to_owned(), (add, remove));
    }
    Ok(values)
}

/// Determines whether a fresh fingerprint matches a previous marker for this review scope.
fn state(markers: Option<&Entries>, path: &str, digest: Option<&str>) -> &'static str {
    match markers.and_then(|values| values.get(path)) {
        Some(saved) if Some(saved.as_str()) == digest => "reviewed",
        Some(_) => "changed",
        None => "unreviewed",
    }
}

/// Finds a workspace entry in the requested scope and returns its exact snapshot and row.
fn working_row(repo: &Repository, paths: &[String], path: &str) -> Result<(Status, Row), String> {
    files::relative(path)?;
    if !paths.is_empty() && !paths.iter().any(|allowed| allowed == path) {
        return Err("review_range_invalid".into());
    }
    let snap = git::status(repo, false)?;
    let mut matches = snap
        .changes
        .iter()
        .filter(|row| row.path == path && !row.ignored);
    let row = matches.next().ok_or("review_changed")?.clone();
    // Git can report a staged deletion and a recreated untracked file under one path.
    if matches.next().is_some() {
        return Err("review_ambiguous_path".into());
    }
    Ok((snap, row))
}

/// Reads repository rows and their persisted markers. A limited list expressly shows its boundary.
fn list(repo: &Repository, range: &Range, markers: Option<&Entries>) -> Result<ReviewList, String> {
    match range {
        Range::Working { paths } => {
            let snapshot = git::status(repo, false)?;
            let stats = statistics(repo, snapshot.head.as_deref(), None).unwrap_or_default();
            let targets = paths.iter().collect::<BTreeSet<_>>();
            let selected = snapshot
                .changes
                .iter()
                .filter(|row| !row.ignored && (targets.is_empty() || targets.contains(&row.path)));
            let limited =
                snapshot.limited || selected.clone().take(MAX_ROWS + 1).count() > MAX_ROWS;
            let mut occurrences = BTreeMap::new();
            for row in selected.clone() {
                *occurrences.entry(&row.path).or_insert(0) += 1;
            }
            let mut seen = BTreeSet::new();
            let rows = selected
                .filter(|row| seen.insert(&row.path))
                .take(MAX_ROWS)
                .map(|row| {
                    let ambiguous = occurrences.get(&row.path).is_some_and(|count| *count > 1);
                    let version = if ambiguous {
                        None
                    } else {
                        working_version(repo, row)
                    };
                    let (added, removed) = stats.get(&row.path).copied().unwrap_or_else(|| {
                        (
                            version.as_ref().and_then(|item| item.1),
                            row.untracked.then_some(0),
                        )
                    });
                    let fingerprint = version.map(|item| item.0);
                    let code = if row.original.is_some() {
                        'R'
                    } else if row.untracked || row.index == 'A' {
                        'A'
                    } else if row.worktree == 'D' || row.index == 'D' {
                        'D'
                    } else {
                        'M'
                    };
                    Entry {
                        path: row.path.clone(),
                        original: row.original.clone(),
                        code,
                        index: row.index,
                        working: row.worktree,
                        state: state(markers, &row.path, fingerprint.as_deref()),
                        fingerprint,
                        conflict: row.conflict || ambiguous,
                        stageable: !row.conflict
                            && !ambiguous
                            && (row.untracked || row.worktree != '.'),
                        added,
                        removed,
                    }
                })
                .collect();
            Ok(ReviewList {
                rows,
                stamp: Some(snapshot.stamp),
                baseline: snapshot.head,
                target: None,
                limited,
            })
        }
        Range::Revisions { left, right } => {
            let changed = history::change_set(repo, Some(left), right, &AtomicBool::new(false))?;
            let stats = statistics(repo, Some(left), Some(right)).unwrap_or_default();
            let limited = changed.files.len() > MAX_ROWS;
            let rows = changed
                .files
                .into_iter()
                .take(MAX_ROWS)
                .filter_map(|row| {
                    let path = row.path.as_ref().or(row.old_path.as_ref())?.clone();
                    let fingerprint = historical_version(left, right, &row);
                    let (added, removed) = stats.get(&path).copied().unwrap_or_default();
                    Some(Entry {
                        state: state(markers, &path, Some(&fingerprint)),
                        path,
                        original: row
                            .old_path
                            .filter(|original| row.path.as_ref() != Some(original)),
                        code: row.code,
                        index: '.',
                        working: '.',
                        fingerprint: Some(fingerprint),
                        stageable: false,
                        conflict: false,
                        added,
                        removed,
                    })
                })
                .collect();
            Ok(ReviewList {
                rows,
                stamp: None,
                baseline: Some(left.clone()),
                target: Some(right.clone()),
                limited,
            })
        }
    }
}

/// Finds the historical change by its displayed path within two real scoped commit trees.
fn historical_row(
    repo: &Repository,
    left: &str,
    right: &str,
    path: &str,
) -> Result<history::Change, String> {
    files::relative(path)?;
    let changes = history::change_set(repo, Some(left), right, &AtomicBool::new(false))?;
    changes
        .files
        .into_iter()
        .find(|row| row.path.as_deref().or(row.old_path.as_deref()) == Some(path))
        .ok_or_else(|| "review_changed".into())
}

/// Compares the exact reviewed versions. Worktree contents must remain stable while Git reads them.
fn compare(
    repo: &Repository,
    range: &Range,
    path: &str,
    mode: Option<&str>,
) -> Result<ReviewDiff, String> {
    match range {
        Range::Working { paths } => {
            let (_, row) = working_row(repo, paths, path)?;
            let before = working_version(repo, &row).map(|value| value.0);
            let mode = mode.unwrap_or(if row.worktree == '.' && !row.untracked {
                "index"
            } else {
                "working"
            });
            if !matches!(mode, "index" | "working")
                || (mode == "working" && row.worktree == '.' && !row.untracked)
            {
                return Err("invalid_git_diff".into());
            }
            let diff = git::diff(repo, path, mode, None)?;
            let (_, latest) = working_row(repo, paths, path)?;
            let after = working_version(repo, &latest).map(|value| value.0);
            if before != after {
                return Err("review_changed".into());
            }
            // A transient change could otherwise leave equal before/after versions around different rendered bytes.
            if after.is_some() && mode == "working" {
                let expected = work_bytes(repo, &latest)?.as_deref().map(git::fingerprint);
                if diff.right.version != expected {
                    return Err("review_changed".into());
                }
            }
            Ok(ReviewDiff {
                diff,
                fingerprint: after,
            })
        }
        Range::Revisions { left, right } => {
            let row = historical_row(repo, left, right, path)?;
            let cancel = AtomicBool::new(false);
            let old = match row.old_path.as_deref() {
                Some(path) => history::snapshot(repo, "左侧提交", left, path, None, &cancel)?,
                None => git::side("无文件", String::new(), None, None),
            };
            let new = match row.path.as_deref() {
                Some(path) => history::snapshot(repo, "右侧提交", right, path, None, &cancel)?,
                None => git::side("无文件", String::new(), None, None),
            };
            Ok(ReviewDiff {
                diff: Diff {
                    left: old,
                    right: new,
                },
                fingerprint: Some(historical_version(left, right, &row)),
            })
        }
    }
}

/// Handles scoped read and mark requests; a marker can cover only the version supplied by Diff.
pub fn run(
    repo: &Repository,
    folder: &Path,
    store: &ReviewStore,
    request: Request,
) -> Result<Response, String> {
    match request {
        Request::List { range } => {
            let range = normalize(repo, range)?;
            let identity = key(repo, &range)?;
            let markers = {
                let _guard = store.0.lock().map_err(|_| "review_storage_failed")?;
                read_marks(folder)?.0.scopes.remove(&identity)
            };
            list(repo, &range, markers.as_ref()).map(Response::List)
        }
        Request::Compare { range, path, mode } => {
            compare(repo, &normalize(repo, range)?, &path, mode.as_deref()).map(Response::Compare)
        }
        Request::Mark {
            range,
            path,
            fingerprint,
            reviewed,
        } => {
            let range = normalize(repo, range)?;
            let identity = key(repo, &range)?;
            let fresh = match &range {
                Range::Working { paths } => {
                    let (_, row) = working_row(repo, paths, &path)?;
                    working_version(repo, &row).map(|entry| entry.0)
                }
                Range::Revisions { left, right } => Some(historical_version(
                    left,
                    right,
                    &historical_row(repo, left, right, &path)?,
                )),
            };
            if fresh.as_deref() != Some(fingerprint.as_str()) {
                return Err("review_changed".into());
            }
            let _guard = store.0.lock().map_err(|_| "review_storage_failed")?;
            let (mut marks, recover) = read_marks(folder)?;
            if !marks.scopes.contains_key(&identity) && marks.scopes.len() >= 36 {
                return Err("review_storage_failed".into());
            }
            let items = marks.scopes.entry(identity).or_default();
            if reviewed {
                if !items.contains_key(&path) && items.len() >= MAX_ROWS {
                    return Err("review_storage_failed".into());
                }
                items.insert(path, fingerprint);
            } else {
                items.remove(&path);
            }
            marks.scopes.retain(|_, items| !items.is_empty());
            write_marks(folder, &marks, recover)?;
            Ok(Response::Mark(true))
        }
    }
}
