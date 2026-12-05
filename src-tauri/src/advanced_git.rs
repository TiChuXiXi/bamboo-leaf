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

/// Reads the real stash and tag data for their dedicated dialogs. Performs no network requests.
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
    Ok(Overview { stash, tags })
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConfig {
    name: String,
    fetch_urls: Vec<String>,
    push_urls: Vec<String>,
    editable: bool,
    writable: bool,
    masked: bool,
    branches: Vec<String>,
    stamp: String,
}

/// Reads relevant Git config as NUL records. Excluded local includes cannot be edited by this window.
fn config_records(
    repo: &Repository,
    local: bool,
) -> Result<std::collections::BTreeMap<String, Vec<String>>, String> {
    let mut args = vec!["config", "--null"];
    args.push(if local { "--local" } else { "--includes" });
    args.extend([
        "--get-regexp",
        r"^(remote\..*\.(url|pushurl|fetch)|branch\..*\.remote)$",
    ]);
    let (ok, raw, error) = crate::local_tools::git(&repo.root, &args, LIMIT, None, None)?;
    if !ok && (!raw.is_empty() || !error.is_empty()) {
        return Err("git_advanced_output".into());
    }
    let mut values = std::collections::BTreeMap::<String, Vec<String>>::new();
    for record in std::str::from_utf8(&raw)
        .map_err(|_| "git_advanced_output")?
        .split_terminator('\0')
    {
        let (key, value) = record.split_once('\n').ok_or("git_advanced_output")?;
        values.entry(key.into()).or_default().push(value.into());
    }
    Ok(values)
}

/// Reads effective and local address sets independently. Values with credentials stay inside Rust.
pub(crate) fn remote_configs(repo: &Repository) -> Result<Vec<RemoteConfig>, String> {
    let names = git::command(&repo.root, &["remote"], 64 * 1024, None, None)?;
    let effective = config_records(repo, false)?;
    let local = config_records(repo, true)?;
    let names = git::line(&names)?;
    names
        .lines()
        .map(|name| {
            let urls = format!("remote.{name}.url");
            let pushes = format!("remote.{name}.pushurl");
            let fetch = format!("remote.{name}.fetch");
            let empty = Vec::new();
            let addresses = effective.get(&urls).unwrap_or(&empty);
            let push_addresses = effective.get(&pushes).unwrap_or(&empty);
            let fetch_specs = effective.get(&fetch).unwrap_or(&empty);
            let local_addresses = local.get(&urls).unwrap_or(&empty);
            let local_push = local.get(&pushes).unwrap_or(&empty);
            let local_fetch = local.get(&fetch).unwrap_or(&empty);
            let branches = effective
                .iter()
                .filter_map(|(key, values)| {
                    (values.last().is_some_and(|remote| remote == name))
                        .then(|| {
                            key.strip_prefix("branch.")?
                                .strip_suffix(".remote")
                                .map(str::to_owned)
                        })
                        .flatten()
                })
                .collect::<Vec<_>>();
            let identity = serde_json::to_vec(&(
                name,
                addresses,
                push_addresses,
                fetch_specs,
                local_addresses,
                local_push,
                local_fetch,
                &branches,
            ))
            .map_err(|_| "git_advanced_output")?;
            let fetch_urls: Vec<_> = addresses.iter().map(|url| sanitize_remote(url)).collect();
            let push_urls: Vec<_> = push_addresses
                .iter()
                .map(|url| sanitize_remote(url))
                .collect();
            let masked = addresses != &fetch_urls || push_addresses != &push_urls;
            let writable =
                (!local_addresses.is_empty() || !local_push.is_empty() || !local_fetch.is_empty())
                    && addresses == local_addresses
                    && push_addresses == local_push
                    && fetch_specs == local_fetch;
            let editable = writable
                && local_addresses.len() == 1
                && push_addresses.is_empty()
                && !masked
                && safe_remote(&local_addresses[0]);
            Ok(RemoteConfig {
                name: name.into(),
                fetch_urls,
                push_urls,
                editable,
                writable,
                masked,
                branches,
                stamp: git::fingerprint(&identity),
            })
        })
        .collect()
}

/// Removes secret userinfo, query strings and fragments before displaying remote metadata.
fn sanitize_remote(url: &str) -> String {
    let plain: String = url
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    let value = plain.split(['?', '#']).next().unwrap_or("");
    if let Some((scheme, rest)) = value.split_once("://") {
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(user, server)| {
                if scheme == "ssh" && !user.contains(':') {
                    authority
                } else {
                    server
                }
            });
        if path.is_empty() {
            format!("{scheme}://{host}")
        } else {
            format!("{scheme}://{host}/{path}")
        }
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
        "remote_add" | "remote_edit" | "remote_remove" | "remote_rename" => {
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
    if kind != "remote_add" {
        let item = remote_configs(repo)?
            .into_iter()
            .find(|item| item.name == name)
            .ok_or("git_choose_remote")?;
        if !item.writable || kind == "remote_edit" && !item.editable {
            return Err("git_remote_config_read_only".into());
        }
        if request
            .options
            .expected
            .as_deref()
            .is_some_and(|expected| expected != item.stamp)
        {
            return Err("git_remote_config_changed".into());
        }
        if kind == "remote_remove" {
            return run(repo, &["remote", "remove", "--", name], cancel);
        }
        if kind == "remote_rename" {
            let renamed = request.options.source.as_deref().ok_or("git_ref_invalid")?;
            reference_name(repo, "refs/remotes/", renamed)?;
            return run(repo, &["remote", "rename", "--", name, renamed], cancel);
        }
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
