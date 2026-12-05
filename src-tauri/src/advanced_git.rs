// Manage scoped Git operations, stash entries, tags and remote references.
use crate::{
    git::{self, Action, Repository, Status},
    history,
};
use serde::{Deserialize, Serialize};
use std::{sync::atomic::AtomicBool, time::UNIX_EPOCH};

const LIMIT: u64 = 1024 * 1024;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub(crate) source: Option<String>,
    pub(crate) expected: Option<String>,
    pub(crate) strategy: Option<String>,
    pub(crate) number: Option<usize>,
    pub(crate) include_untracked: bool,
    pub(crate) restore_index: bool,
    pub(crate) encoding: Option<String>,
    pub(crate) result: Option<String>,
    pub(crate) track: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    stash: Vec<Stash>,
    tags: Vec<Tag>,
    remotes: Vec<Remote>,
    last_fetch: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    selector: String,
    oid: String,
    parents: Vec<String>,
    date: String,
    message: String,
}

#[derive(Serialize)]
struct Tag {
    name: String,
    oid: String,
    annotated: bool,
}

#[derive(Serialize)]
struct Remote {
    name: String,
    fetch: String,
    push: String,
}

/// Reads stash, tag and remote metadata without network access. URLs are stripped of credentials.
pub fn overview(repo: &Repository) -> Result<Overview, String> {
    let stash = stashes(repo)?;
    let data = git::command(
        &repo.root,
        &[
            "for-each-ref",
            "--format=%(refname:strip=2)%00%(objectname)%00%(objecttype)",
            "refs/tags",
        ],
        LIMIT,
        None,
        None,
    )?;
    let mut tags = Vec::new();
    for entry in git::line(&data)?.lines() {
        let fields: Vec<_> = entry.split('\0').collect();
        let [name, oid, kind] = fields.as_slice() else {
            return Err("git_advanced_output".into());
        };
        if !git::object_id(oid) {
            return Err("git_advanced_output".into());
        }
        tags.push(Tag {
            name: (*name).into(),
            oid: (*oid).into(),
            annotated: *kind == "tag",
        });
    }
    let data = git::command(&repo.root, &["remote", "-v"], LIMIT, None, None)?;
    let mut remotes: Vec<Remote> = Vec::new();
    for line in git::line(&data)?.lines() {
        let (name, detail) = line.split_once('\t').ok_or("git_advanced_output")?;
        let (url, purpose) = detail.rsplit_once(' ').ok_or("git_advanced_output")?;
        let index = match remotes.iter().position(|item| item.name == name) {
            Some(index) => index,
            None => {
                remotes.push(Remote {
                    name: name.into(),
                    fetch: String::new(),
                    push: String::new(),
                });
                remotes.len() - 1
            }
        };
        let remote = &mut remotes[index];
        let value = sanitize_remote(url);
        if purpose == "(fetch)" && remote.fetch.is_empty() {
            remote.fetch = value;
        } else if purpose == "(push)" && remote.push.is_empty() {
            remote.push = value;
        }
    }
    Ok(Overview {
        stash,
        tags,
        remotes,
        last_fetch: last_fetch(repo),
    })
}

/// Returns the time of the most recent local FETCH_HEAD update. Does not contact a remote.
pub(crate) fn last_fetch(repo: &Repository) -> Option<u64> {
    repo.git_dir
        .join("FETCH_HEAD")
        .metadata()
        .ok()
        .and_then(|meta| {
            meta.modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()
                .map(|time| time.as_secs())
        })
}

/// Removes URL userinfo, query strings and fragments before displaying remote metadata.
fn sanitize_remote(url: &str) -> String {
    let value = url.split(['?', '#']).next().unwrap_or("");
    if let Some((scheme, rest)) = value.split_once("://") {
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, server)| server);
        if path.is_empty() {
            format!("{scheme}://{host}")
        } else {
            format!("{scheme}://{host}/{path}")
        }
    } else if let Some((_, destination)) = value.split_once('@')
        && destination.contains(':')
        && !std::path::Path::new(value).is_absolute()
    {
        destination.into()
    } else {
        value.into()
    }
}

/// Lists the reflog indices and full identities of actual stash entries.
fn stashes(repo: &Repository) -> Result<Vec<Stash>, String> {
    let raw = git::command(
        &repo.root,
        &[
            "stash",
            "list",
            "--no-show-signature",
            "--format=%H%x00%P%x00%aI%x00%gs",
            "-z",
        ],
        LIMIT,
        None,
        None,
    )?;
    let mut fields = std::str::from_utf8(&raw)
        .map_err(|_| "git_advanced_output")?
        .split_terminator('\0');
    let mut found = Vec::new();
    while let Some(oid) = fields.next() {
        let parents = fields
            .next()
            .ok_or("git_advanced_output")?
            .split_ascii_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let date = fields.next().ok_or("git_advanced_output")?;
        let message = fields.next().ok_or("git_advanced_output")?;
        if !git::object_id(oid) || parents.iter().any(|parent| !git::object_id(parent)) {
            return Err("git_advanced_output".into());
        }
        found.push(Stash {
            selector: format!("stash@{{{}}}", found.len()),
            oid: oid.into(),
            parents,
            date: date.into(),
            message: message.chars().take(500).collect(),
        });
    }
    Ok(found)
}

/// Returns the selected stash slot only when the full object matches the renderer's reviewed entry.
fn stash_slot(repo: &Repository, request: &Action) -> Result<Stash, String> {
    let selector = request.target.as_deref().ok_or("git_stash_changed")?;
    let expected = request
        .options
        .expected
        .as_deref()
        .ok_or("git_stash_changed")?;
    stashes(repo)?
        .into_iter()
        .find(|entry| entry.selector == selector && entry.oid == expected)
        .ok_or_else(|| "git_stash_changed".into())
}

/// Runs the selected action against a reviewed worktree. Returns true for completed remote pushes.
pub(crate) fn mutate(
    repo: &Repository,
    snapshot: &Status,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<bool, String> {
    let kind = request.kind.as_str();
    if !request.confirmed {
        return Err("git_confirmation_required".into());
    }
    if snapshot.operation.is_some()
        && !matches!(
            kind,
            "advanced_continue" | "advanced_abort" | "advanced_skip" | "resolve_conflict"
        )
    {
        return Err("git_operation_in_progress".into());
    }
    let target = request.target.as_deref().unwrap_or("");
    let message = request.message.as_deref().unwrap_or("");
    if message.len() > 8192 || message.contains('\0') {
        return Err("git_message_required".into());
    }

    match kind {
        "advanced_continue" | "advanced_abort" | "advanced_skip" => {
            operation(repo, snapshot, kind, request, cancel)?
        }
        "merge" | "rebase" | "cherry_pick" | "revert" => {
            require_clean(snapshot)?;
            let oid = history::resolve(repo, target, cancel)?;
            integrate(repo, kind, &oid, request.options.number, cancel)?;
        }
        "stash_save" => {
            if snapshot.changes.iter().any(|row| row.conflict) {
                return Err("git_conflict".into());
            }
            if !snapshot
                .changes
                .iter()
                .any(|row| !row.untracked || request.options.include_untracked)
            {
                return Err("git_stash_empty".into());
            }
            let mut args = vec!["stash", "push"];
            if request.options.include_untracked {
                args.push("--include-untracked");
            }
            if !message.trim().is_empty() {
                args.extend(["--message", message]);
            }
            run(repo, &args, cancel)?;
        }
        "stash_apply" | "stash_pop" | "stash_drop" => {
            let entry = stash_slot(repo, request)?;
            if kind == "stash_drop" {
                run(repo, &["stash", "drop", "--", &entry.selector], cancel)?;
            } else {
                require_clean(snapshot)?;
                let (verb, locator) = if kind == "stash_apply" {
                    ("apply", &entry.oid)
                } else {
                    ("pop", &entry.selector)
                };
                let mut args = vec!["stash", verb];
                if request.options.restore_index {
                    args.push("--index");
                }
                args.extend(["--", locator]);
                run(repo, &args, cancel)?;
            }
        }
        "tag_create" | "tag_checkout" | "tag_delete" | "tag_push" | "tag_delete_remote" => {
            return tag(repo, snapshot, kind, target, request, cancel);
        }
        "branch_at" | "branch_track" | "branch_delete_force" => {
            git::branch_name(repo, target)?;
            if kind == "branch_delete_force" {
                let reference = format!("refs/heads/{target}");
                let oid = history::resolve(repo, &reference, cancel)?;
                if request.options.expected.as_deref() != Some(oid.as_str()) {
                    return Err("git_stale_snapshot".into());
                }
                // Git still refuses to delete a branch checked out in any worktree.
                run(
                    repo,
                    &["branch", "--delete", "--force", "--", target],
                    cancel,
                )?;
            } else {
                let source = request
                    .options
                    .source
                    .as_deref()
                    .ok_or("git_history_revision")?;
                let oid = history::resolve(repo, source, cancel)?;
                if request
                    .options
                    .expected
                    .as_deref()
                    .is_some_and(|expected| expected != oid)
                {
                    return Err("git_stale_snapshot".into());
                }
                if kind == "branch_at" {
                    run(repo, &["branch", "--", target, &oid], cancel)?;
                } else {
                    require_clean(snapshot)?;
                    if !source.starts_with("refs/remotes/") || source.ends_with("/HEAD") {
                        return Err("git_history_revision".into());
                    }
                    run(
                        repo,
                        &[
                            "switch",
                            "--no-overwrite-ignore",
                            "--track",
                            "-c",
                            target,
                            "--",
                            source,
                        ],
                        cancel,
                    )?;
                }
            }
        }
        "remote_add" | "remote_edit" | "remote_remove" => {
            remote_config(repo, kind, request, cancel)?
        }
        "branch_delete_remote" | "push_lease" => {
            return protected_remote(repo, snapshot, kind, request, cancel);
        }
        "pull_strategy" => pull(repo, snapshot, request, cancel)?,
        _ => return Err("invalid_git_action".into()),
    }
    Ok(false)
}

/// Rejects tracked changes, untracked collisions and unresolved files before overwriting checkout state.
fn require_clean(snapshot: &Status) -> Result<(), String> {
    if snapshot.changes.is_empty() {
        Ok(())
    } else {
        Err("git_dirty_worktree".into())
    }
}

/// Runs an explicit Git operation with automatic stash and artificial editors disabled.
fn run(repo: &Repository, args: &[&str], cancel: &AtomicBool) -> Result<(), String> {
    let mut command = vec![
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.editor=true",
        "-c",
        "merge.autostash=false",
        "-c",
        "rebase.autostash=false",
        "-c",
        "rebase.updateRefs=false",
        "-c",
        "submodule.recurse=false",
    ];
    command.extend_from_slice(args);
    git::command(&repo.root, &command, LIMIT, Some(cancel), None).map(|_| ())
}

/// Invokes Git's native integration command. Merge commit replay requires a checked parent number.
fn integrate(
    repo: &Repository,
    kind: &str,
    oid: &str,
    mainline: Option<usize>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    if kind == "merge" {
        return run(
            repo,
            &[
                "merge",
                "--no-edit",
                "--no-autostash",
                "--no-overwrite-ignore",
                "--",
                oid,
            ],
            cancel,
        );
    }
    if kind == "rebase" {
        return run(
            repo,
            &["rebase", "--no-autostash", "--no-update-refs", "--", oid],
            cancel,
        );
    }
    let raw = git::command(
        &repo.root,
        &[
            "show",
            "-s",
            "--no-show-signature",
            "--format=%P",
            oid,
            "--",
        ],
        LIMIT,
        None,
        None,
    )?;
    let parents = git::line(&raw)?.split_ascii_whitespace().count();
    let tool = if kind == "cherry_pick" {
        "cherry-pick"
    } else {
        "revert"
    };
    if parents > 1 {
        let selected = mainline
            .filter(|n| (1..=parents).contains(n))
            .ok_or("git_mainline_required")?
            .to_string();
        run(
            repo,
            &[tool, "--no-edit", "--mainline", &selected, "--", oid],
            cancel,
        )
    } else {
        run(repo, &[tool, "--no-edit", "--", oid], cancel)
    }
}

/// Continues, skips or aborts exactly the live operation shown in the reviewed worktree.
fn operation(
    repo: &Repository,
    snapshot: &Status,
    action: &str,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let tool = snapshot.operation.ok_or("git_operation_required")?;
    if request.options.expected.as_deref() != Some(tool) {
        return Err("git_stale_snapshot".into());
    }
    if !matches!(tool, "merge" | "rebase" | "cherry-pick" | "revert") {
        return Err("git_operation_unsupported".into());
    }
    let step = match action {
        "advanced_abort" => "--abort",
        "advanced_skip" if tool != "merge" => "--skip",
        "advanced_skip" => return Err("git_operation_unsupported".into()),
        _ => {
            if snapshot.changes.iter().any(|row| row.conflict) {
                return Err("git_conflict".into());
            }
            "--continue"
        }
    };
    run(repo, &[tool, step], cancel)
}

/// Validates one literal name with Git as a full ref, rejecting option-like shorthand.
fn reference_name(repo: &Repository, prefix: &str, name: &str) -> Result<String, String> {
    if name.is_empty() || name.starts_with('-') || name.len() > 256 || name.contains('\0') {
        return Err("git_ref_invalid".into());
    }
    let qualified = format!("{prefix}{name}");
    git::command(
        &repo.root,
        &["check-ref-format", &qualified],
        4096,
        None,
        None,
    )
    .map_err(|_| "git_ref_invalid")?;
    Ok(qualified)
}

/// Creates, views or removes exactly the chosen tag/ref, using an explicit remote when necessary.
fn tag(
    repo: &Repository,
    snapshot: &Status,
    kind: &str,
    name: &str,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<bool, String> {
    let target = reference_name(repo, "refs/tags/", name)?;
    let source = request.options.source.as_deref();
    let message = request.message.as_deref().unwrap_or("");
    match kind {
        "tag_create" => {
            let oid = match source {
                Some(id) if !id.is_empty() => history::resolve(repo, id, cancel)?,
                _ => snapshot.head.clone().ok_or("git_history_revision")?,
            };
            if message.trim().is_empty() {
                run(repo, &["tag", "--", name, &oid], cancel)?;
            } else {
                run(
                    repo,
                    &["tag", "--annotate", "-m", message, "--", name, &oid],
                    cancel,
                )?;
            }
        }
        "tag_checkout" => {
            require_clean(snapshot)?;
            let oid = history::resolve(repo, &target, cancel)?;
            run(
                repo,
                &["switch", "--no-overwrite-ignore", "--detach", &oid],
                cancel,
            )?;
        }
        "tag_delete" => {
            let expected = request
                .options
                .expected
                .as_deref()
                .filter(|oid| git::object_id(oid))
                .ok_or("git_stale_snapshot")?;
            // update-ref checks the reviewed object under Git's ref lock.
            run(repo, &["update-ref", "-d", &target, expected], cancel)?;
        }
        _ => {
            let remote = request.remote.as_deref().ok_or("git_choose_remote")?;
            git::remote_name(repo, remote)?;
            let spec = if kind == "tag_push" {
                let expected = request
                    .options
                    .expected
                    .as_deref()
                    .filter(|oid| git::object_id(oid))
                    .ok_or("git_stale_snapshot")?;
                let observed = git::command(
                    &repo.root,
                    &["show-ref", "--verify", "--hash", &target],
                    4096,
                    None,
                    None,
                )?;
                if git::line(&observed)? != expected {
                    return Err("git_stale_snapshot".into());
                }
                format!("{expected}:{target}")
            } else {
                format!(":{target}")
            };
            run(
                repo,
                &[
                    "push",
                    "--porcelain",
                    "--no-recurse-submodules",
                    "--",
                    remote,
                    &spec,
                ],
                cancel,
            )?;
            return Ok(true);
        }
    }
    Ok(false)
}

/// Adds, edits or removes a configured remote. URL arguments are bounded and use normal Git transports.
fn remote_config(
    repo: &Repository,
    kind: &str,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let name = request.remote.as_deref().ok_or("git_choose_remote")?;
    reference_name(repo, "refs/remotes/", name)?;
    if kind == "remote_remove" {
        git::remote_name(repo, name)?;
        return run(repo, &["remote", "remove", "--", name], cancel);
    }
    let url = request
        .options
        .source
        .as_deref()
        .filter(|url| safe_remote(url))
        .ok_or("git_remote_url_invalid")?;
    if kind == "remote_add" {
        run(repo, &["remote", "add", "--", name, url], cancel)
    } else {
        git::remote_name(repo, name)?;
        run(repo, &["remote", "set-url", "--", name, url], cancel)
    }
}

/// Accepts standard transports and absolute local paths; excludes helper syntax and inline secrets.
fn safe_remote(url: &str) -> bool {
    if url.is_empty()
        || url.len() > 2048
        || url.starts_with('-')
        || url.chars().any(char::is_control)
        || url.contains("::")
        || url.contains(['?', '#'])
    {
        return false;
    }
    if let Some((scheme, rest)) = url.split_once("://") {
        let authority = rest.split('/').next().unwrap_or("");
        let credentials = authority.rsplit_once('@').map(|(user, _)| user);
        return matches!(scheme, "https" | "http" | "ssh" | "git" | "file")
            && !rest.is_empty()
            && credentials.is_none_or(|user| scheme == "ssh" && !user.contains(':'));
    }
    std::path::Path::new(url).is_absolute()
        || url.split_once(':').is_some_and(|(host, path)| {
            !host.is_empty()
                && !path.is_empty()
                && !host.chars().any(|c| c.is_whitespace() || "\\/".contains(c))
        })
}

/// Pushes an explicit lease using the exact fetched tracking object, or deletes its reviewed remote branch.
fn protected_remote(
    repo: &Repository,
    snapshot: &Status,
    kind: &str,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<bool, String> {
    let remote = request.remote.as_deref().ok_or("git_choose_remote")?;
    git::remote_name(repo, remote)?;
    let target = request.target.as_deref().ok_or("git_invalid_branch")?;
    git::branch_name(repo, target)?;
    let expected = request
        .options
        .expected
        .as_deref()
        .filter(|oid| git::object_id(oid))
        .ok_or("git_remote_lease_required")?;
    let current =
        git::tracking_branch(repo, remote, target).map_err(|_| "git_remote_lease_required")?;
    if current != expected {
        return Err("git_remote_lease_required".into());
    }
    let remote_ref = format!("refs/heads/{target}");
    let lease = format!("--force-with-lease={remote_ref}:{expected}");
    let spec = if kind == "branch_delete_remote" {
        format!(":{remote_ref}")
    } else {
        let branch = snapshot.branch.as_deref().ok_or("git_detached")?;
        format!("refs/heads/{branch}:{remote_ref}")
    };
    run(
        repo,
        &[
            "push",
            "--porcelain",
            "--no-recurse-submodules",
            &lease,
            "--",
            remote,
            &spec,
        ],
        cancel,
    )?;
    Ok(kind == "push_lease")
}

/// Pulls from the configured upstream with the explicitly selected merge/rebase/fast-forward behavior.
fn pull(
    repo: &Repository,
    snapshot: &Status,
    request: &Action,
    cancel: &AtomicBool,
) -> Result<(), String> {
    require_clean(snapshot)?;
    let name = snapshot.branch.as_deref().ok_or("git_detached")?;
    let (remote, target) = git::upstream(repo, name)?.ok_or("git_upstream_required")?;
    if request
        .remote
        .as_ref()
        .is_some_and(|choice| choice != &remote)
        || request
            .target
            .as_ref()
            .is_some_and(|choice| target.strip_prefix("refs/heads/") != Some(choice))
    {
        return Err("git_stale_snapshot".into());
    }
    git::remote_name(repo, &remote)?;
    let mode: &[&str] = match request.options.strategy.as_deref() {
        Some("configured") => &[],
        Some("merge") => &["--no-rebase", "--no-edit", "--ff"],
        Some("rebase") => &["--rebase"],
        Some("ff") => &["--ff-only", "--no-rebase"],
        _ => return Err("git_invalid_action".into()),
    };
    let mut args = vec!["pull", "--no-recurse-submodules", "--no-autostash"];
    args.extend_from_slice(mode);
    args.extend(["--", &remote, &target]);
    run(repo, &args, cancel)
}
