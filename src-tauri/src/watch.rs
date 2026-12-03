// Aggregate Windows filesystem notifications and deliver bounded, window-local batches.
use crate::files;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{RecvTimeoutError, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Serialize)]
pub struct Batch {
    paths: Vec<String>,
    rescan: bool,
}

/// Coalesces one event into the current path set or requests a bounded reconciliation.
fn absorb(
    root: &Path,
    event: notify::Result<Event>,
    paths: &mut BTreeSet<String>,
    rescan: &mut bool,
) {
    let Ok(event) = event else {
        *rescan = true;
        return;
    };
    if event.need_rescan() {
        *rescan = true;
    }
    if matches!(event.kind, EventKind::Access(_)) {
        return;
    }
    for path in event.paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let Some(relative) = relative.to_str() else {
            continue;
        };
        let relative = relative.replace('\\', "/");
        if relative.is_empty() {
            *rescan = true;
            continue;
        }
        if files::relative(&relative).is_err()
            || relative.split('/').any(|part| {
                ["node_modules", "target", "dist", ".gradle"]
                    .iter()
                    .any(|skip| part.eq_ignore_ascii_case(skip))
            })
        {
            continue;
        }
        if paths.len() >= 2048 {
            *rescan = true;
            return;
        }
        paths.insert(relative);
    }
}

/// Begins a root watch for label and returns its owned registration. When dropped, the
/// notification sender closes and the aggregation thread releases its receiver.
pub fn start(root: PathBuf, label: String, app: AppHandle) -> Result<RecommendedWatcher, String> {
    let (sender, receiver) = sync_channel(4096);
    let overflow = Arc::new(AtomicBool::new(false));
    let producer_overflow = Arc::clone(&overflow);
    let mut watcher = notify::recommended_watcher(move |event| {
        if sender.try_send(event).is_err() {
            producer_overflow.store(true, Ordering::Relaxed);
        }
    })
    .map_err(|e| format!("watch_unavailable: {e}"))?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| format!("watch_unavailable: {e}"))?;
    thread::spawn(move || {
        while let Ok(first) = receiver.recv() {
            let deadline = Instant::now() + Duration::from_millis(800);
            let mut paths = BTreeSet::new();
            let mut rescan = false;
            absorb(&root, first, &mut paths, &mut rescan);
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match receiver.recv_timeout(remaining.min(Duration::from_millis(250))) {
                    Ok(event) => absorb(&root, event, &mut paths, &mut rescan),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            rescan |= overflow.swap(false, Ordering::Relaxed);
            if rescan || !paths.is_empty() {
                let _ = app.emit_to(
                    label.as_str(),
                    "workspace-files-changed",
                    Batch {
                        paths: paths.into_iter().collect(),
                        rescan,
                    },
                );
            }
        }
    });
    Ok(watcher)
}

/// Watches validated Git metadata directories and emits a coalesced invalidation for
/// index, HEAD and refs changes. Dropping the returned registration shuts down the worker.
pub fn start_git(
    locations: Vec<PathBuf>,
    label: String,
    app: AppHandle,
) -> Result<RecommendedWatcher, String> {
    let (send, receive) = sync_channel(1);
    let roots = locations.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        let relevant = match event {
            Err(_) => true,
            Ok(event) if event.need_rescan() => true,
            Ok(event) if matches!(event.kind, EventKind::Access(_)) => false,
            Ok(event) => event.paths.iter().any(|path| {
                roots.iter().any(|root| {
                    let Ok(relative) = path.strip_prefix(root) else {
                        return false;
                    };
                    if relative.as_os_str().is_empty() {
                        return true;
                    }
                    let first = relative
                        .components()
                        .next()
                        .and_then(|part| part.as_os_str().to_str());
                    matches!(
                        first,
                        Some(
                            "HEAD"
                                | "index"
                                | "packed-refs"
                                | "config"
                                | "FETCH_HEAD"
                                | "MERGE_HEAD"
                                | "CHERRY_PICK_HEAD"
                                | "REVERT_HEAD"
                                | "REBASE_HEAD"
                                | "rebase-merge"
                                | "rebase-apply"
                                | "sequencer"
                                | "refs"
                        )
                    )
                })
            }),
        };
        if relevant {
            let _ = send.try_send(());
        }
    })
    .map_err(|_| "git_watch_unavailable")?;
    for folder in &locations {
        watcher
            .watch(folder, RecursiveMode::NonRecursive)
            .map_err(|_| "git_watch_unavailable")?;
        let refs = folder.join("refs");
        if refs.is_dir() {
            watcher
                .watch(&refs, RecursiveMode::Recursive)
                .map_err(|_| "git_watch_unavailable")?;
        }
    }
    thread::spawn(move || {
        while receive.recv().is_ok() {
            thread::sleep(Duration::from_millis(325));
            if let Err(std::sync::mpsc::TryRecvError::Disconnected) = receive.try_recv() {
                break;
            }
            let _ = app.emit_to(label.as_str(), "workspace-git-changed", ());
        }
    });
    Ok(watcher)
}
