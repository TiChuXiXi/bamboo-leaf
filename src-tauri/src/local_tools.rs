// Run fixed Git/ripgrep probes with bounded output and translate Git machine status.
use serde::Serialize;
use std::{
    io::{ErrorKind, Read},
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};

const OUTPUT_LIMIT: u64 = 256 * 1024;
const TOOL_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GitStatus {
    // Workspace metadata can render while the full native tool probe is in progress.
    Pending,
    Unavailable,
    OrdinaryDirectory,
    Failed {
        reason: String,
    },
    Repository {
        root: String,
        staged: usize,
        unstaged: usize,
        untracked: usize,
    },
}

/// Returns an unnamed Windows job with kill-on-close semantics. Owns the job handle and
/// lets Windows stop remaining tool processes when the last handle closes.
fn new_tool_job() -> Result<OwnedHandle, String> {
    // Windows returns null on failure. A successful call transfers one owned handle.
    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if raw.is_null() {
        return Err("tool_job_unavailable".into());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let applied = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if applied == 0 {
        return Err("tool_job_unavailable".into());
    }
    Ok(job)
}

/// Resolves a fixed tool name from installer assets or absolute PATH entries, without running it.
fn tool_path(tool: &str) -> Option<PathBuf> {
    if tool == "rg"
        && let Ok(app) = std::env::current_exe()
        && let Some(folder) = app.parent()
    {
        let bundled = folder.join("tools").join("ripgrep").join("rg.exe");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    let name = format!("{tool}.exe");
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(&name))
        .find(|candidate| candidate.is_file())
}

/// Starts a fixed program in a checked working directory and returns its process and cleanup job.
fn spawn_tool(
    tool: &str,
    root: &Path,
    args: &[&str],
    index: Option<&Path>,
) -> Result<(std::process::Child, OwnedHandle), String> {
    // The inherited Git locator variables can redirect a scoped command outside its workspace.
    // Resolve a real executable before assigning the working directory. Relative PATH entries
    // must never turn a repository file into a tool candidate.
    let executable = tool_path(tool).ok_or("tool_unavailable")?;
    let mut command = Command::new(executable);
    command
        .current_dir(root)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x08000000);
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
            && !key.eq_ignore_ascii_case("GIT_OPTIONAL_LOCKS")
        {
            command.env_remove(key);
        }
    }
    if tool == "git" && args.contains(&"--no-index") {
        // A raw comparison of app-owned temporary files needs no repository, config or attributes.
        command
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "NUL")
            .env("GIT_ATTR_NOSYSTEM", "1");
        if let Some(parent) = root.parent() {
            command.env("GIT_CEILING_DIRECTORIES", parent);
        }
    }
    // Only the native reviewed-commit path may provide a private index.
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    let job = new_tool_job()?;
    let mut child = command.spawn().map_err(|error| match error.kind() {
        ErrorKind::NotFound => "tool_unavailable".to_owned(),
        _ => format!("tool_start_failed: {error}"),
    })?;
    // Git for Windows can launch a helper. Closing the job also releases any inherited pipes.
    let assigned = unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) };
    if assigned == 0 && !matches!(child.try_wait(), Ok(Some(_))) {
        let _ = child.kill();
        let _ = child.wait();
        return Err("tool_job_assignment_failed".into());
    }
    Ok((child, job))
}

/// Runs a fixed probe and returns bounded stdout and stderr. Reaps the process and reader threads.
fn run(tool: &str, root: &Path, args: &[&str]) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    process_output(
        tool,
        root,
        args,
        RunOptions {
            index: None,
            cancelled: None,
            limit: OUTPUT_LIMIT,
            timeout: TOOL_TIMEOUT,
        },
    )
}

struct RunOptions<'a> {
    index: Option<&'a Path>,
    cancelled: Option<&'a AtomicBool>,
    limit: u64,
    timeout: Duration,
}

/// Returns the bounded output of a fixed command and terminates its Windows job on cancellation.
fn process_output(
    tool: &str,
    root: &Path,
    args: &[&str],
    options: RunOptions<'_>,
) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    let (mut child, job) = spawn_tool(tool, root, args, options.index)?;
    let limit = options.limit;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let output = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let diagnostics = thread::spawn(move || {
        let mut bytes = Vec::new();
        stderr
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });

    let deadline = Instant::now() + options.timeout;
    let status = loop {
        if options
            .cancelled
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
        {
            let _ = child.kill();
            let _ = child.wait();
            break Err("git_cancelled".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(15)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(match result {
                    Err(error) => format!("tool_wait_failed: {error}"),
                    _ => "tool_timeout".into(),
                });
            }
        }
    };
    drop(job);
    let stdout = output.join().map_err(|_| "tool_reader_failed")?;
    let stderr = diagnostics.join().map_err(|_| "tool_reader_failed")?;
    let status = status?;
    let stdout = stdout.map_err(|error| format!("tool_read_failed: {error}"))?;
    let stderr = stderr.map_err(|error| format!("tool_read_failed: {error}"))?;
    if stdout.len() as u64 > limit || stderr.len() as u64 > limit {
        return Err("tool_output_limit".into());
    }
    Ok((status.success(), stdout, stderr))
}

/// Runs one bounded Git request with native options and returns success, stdout and stderr.
/// A supplied cancellation flag also controls long-running remote commands.
pub fn git(
    root: &Path,
    args: &[&str],
    limit: u64,
    cancelled: Option<&AtomicBool>,
    index: Option<&Path>,
) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    let timeout = if cancelled.is_some() {
        Duration::from_secs(180)
    } else {
        Duration::from_secs(10)
    };
    process_output(
        "git",
        root,
        args,
        RunOptions {
            index,
            cancelled,
            limit,
            timeout,
        },
    )
}

/// Returns invocation-only config overrides for passive status reads, without running clean filters.
pub fn read_config(root: &Path) -> Result<Vec<String>, String> {
    let (_, keys, config_errors) = run(
        "git",
        root,
        &[
            "config",
            "--null",
            "--name-only",
            "--get-regexp",
            r"^filter\..*\.(clean|process|required)$",
        ],
    )?;
    if !config_errors.is_empty() {
        return Err("git_filter_configuration_unavailable".into());
    }
    let keys = std::str::from_utf8(&keys).map_err(|_| "git_filter_configuration_unavailable")?;
    let mut overrides = std::collections::BTreeSet::new();
    for key in keys.split_terminator('\0') {
        if key.starts_with("filter.")
            && key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        {
            let value = if key.ends_with(".required") {
                "false"
            } else {
                ""
            };
            overrides.insert(format!("{key}={value}"));
        } else {
            return Err("git_filter_configuration_unavailable".into());
        }
    }
    // Git can use clean filters while checking a modified indexed file. Clear the
    // configured commands and required flags in this read-only invocation.
    let mut args = vec!["core.fsmonitor=false".to_owned()];
    args.extend(overrides);
    Ok(args)
}

/// Streams ripgrep JSON lines in root to the consumer. Returns true when the consumer limit
/// or byte budget is reached. Cancels and reaps the job when the request closes or times out.
pub fn stream_rg(
    root: &Path,
    args: &[&str],
    cancelled: &AtomicBool,
    mut consume: impl FnMut(&[u8]) -> bool,
) -> Result<bool, String> {
    use std::io::{BufRead, BufReader};
    use std::sync::mpsc::{RecvTimeoutError, sync_channel};
    let (mut child, job) = spawn_tool("rg", root, args, None)?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let (send, receive) = sync_channel(16);
    let reader = thread::spawn(move || -> Result<bool, String> {
        let mut input = BufReader::new(stdout.take(16 * 1024 * 1024 + 1));
        let mut total = 0;
        loop {
            let mut line = Vec::new();
            let read = input
                .read_until(b'\n', &mut line)
                .map_err(|e| e.to_string())?;
            if read == 0 {
                return Ok(false);
            }
            total += read;
            if total > 16 * 1024 * 1024 {
                return Ok(true);
            }
            if send.send(line).is_err() {
                return Ok(false);
            }
        }
    });
    let diagnostics = thread::spawn(move || {
        let mut data = Vec::new();
        let _ = stderr.take(8192).read_to_end(&mut data);
        data
    });
    let deadline = Instant::now() + Duration::from_secs(30);
    let result = loop {
        if cancelled.load(Ordering::Relaxed) {
            break Err("search_cancelled".into());
        }
        if Instant::now() >= deadline {
            break Err("search_timeout".into());
        }
        match receive.recv_timeout(Duration::from_millis(40)) {
            Ok(line) if !consume(&line) => break Ok(true),
            Ok(_) | Err(RecvTimeoutError::Timeout) => (),
            Err(RecvTimeoutError::Disconnected) => {
                match child.try_wait() {
                    Ok(Some(status)) if matches!(status.code(), Some(0 | 1)) => break Ok(false),
                    Ok(Some(_)) => break Err("ripgrep_failed".into()),
                    Ok(None) => {
                        // stdout can close before ripgrep exits; keep cancellation and deadline active.
                        thread::sleep(Duration::from_millis(15));
                    }
                    Err(e) => break Err(format!("tool_wait_failed: {e}")),
                }
            }
        }
    };
    if child.try_wait().ok().flatten().is_none() {
        let _ = child.kill();
    }
    let _ = child.wait();
    drop(receive);
    drop(job);
    let capped = reader.join().map_err(|_| "tool_reader_failed")??;
    let stderr = diagnostics.join().map_err(|_| "tool_reader_failed")?;
    match result {
        _ if capped => Ok(true),
        Err(error) if error == "ripgrep_failed" => Err(format!(
            "ripgrep_failed: {}",
            String::from_utf8_lossy(&stderr).trim()
        )),
        other => other,
    }
}

/// Reads porcelain v1 -z bytes and counts independent index/worktree/untracked entries.
/// Returns an error on a malformed record and performs no I/O.
fn count_status(output: &[u8]) -> Result<(usize, usize, usize), String> {
    let Some(body) = output.strip_suffix(&[0]) else {
        return if output.is_empty() {
            Ok((0, 0, 0))
        } else {
            Err("invalid_git_status".into())
        };
    };
    let mut records = body.split(|byte| *byte == 0);
    let mut counts = (0, 0, 0);
    while let Some(record) = records.next() {
        match record {
            [b'?', b'?', b' ', path @ ..] if !path.is_empty() => counts.2 += 1,
            [index, worktree, b' ', path @ ..]
                if !path.is_empty()
                    && b" MTADRCU".contains(index)
                    && b" MTADRCU".contains(worktree) =>
            {
                counts.0 += usize::from(*index != b' ');
                counts.1 += usize::from(*worktree != b' ');
                // Renames and copies have a second NUL-terminated pathname without a status prefix.
                if (matches!(*index, b'R' | b'C') || matches!(*worktree, b'R' | b'C'))
                    && !records.next().is_some_and(|path| !path.is_empty())
                {
                    return Err("invalid_git_status".into());
                }
            }
            _ => return Err("invalid_git_status".into()),
        }
    }
    Ok(counts)
}

/// Returns the nearest worktree and its actual status counts, or a distinct diagnostic.
/// Reads through Git only and leaves the repository unchanged.
pub fn git_status(root: &Path) -> GitStatus {
    let result = (|| {
        let (success, output, errors) = match run("git", root, &["rev-parse", "--show-toplevel"]) {
            Err(error) if error == "tool_unavailable" => return Ok(GitStatus::Unavailable),
            result => result?,
        };
        if !success {
            let message = String::from_utf8_lossy(&errors);
            if message.contains("not a git repository") {
                return Ok(GitStatus::OrdinaryDirectory);
            }
            return Err(message
                .lines()
                .next()
                .unwrap_or("git_discovery_failed")
                .to_owned());
        }
        let path = String::from_utf8(output).map_err(|_| "invalid_git_path")?;
        let repository = PathBuf::from(path.trim_end_matches(['\r', '\n']));
        // A repository can be an ancestor of the chosen directory. M0 never scans a wider
        // scope than the selected root: use a Git pathspec to constrain the summary.
        let config = read_config(root)?;
        let mut args = Vec::new();
        for item in &config {
            args.extend(["-c", item.as_str()]);
        }
        args.extend([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=all",
            "--",
            ".",
        ]);
        let (success, output, errors) = run("git", root, &args)?;
        if !success {
            return Err(String::from_utf8_lossy(&errors)
                .lines()
                .next()
                .unwrap_or("git_status_failed")
                .to_owned());
        }
        let (staged, unstaged, untracked) = count_status(&output)?;
        Ok(GitStatus::Repository {
            root: repository.display().to_string(),
            staged,
            unstaged,
            untracked,
        })
    })();
    result.unwrap_or_else(|reason| GitStatus::Failed { reason })
}

/// Returns the system Git version from the workbench's real executable discovery.
pub fn git_version(root: &Path) -> Option<String> {
    let (success, output, _) = run("git", root, &["--version"]).ok()?;
    if !success {
        return None;
    }
    std::str::from_utf8(&output)
        .ok()?
        .lines()
        .next()
        .map(str::to_owned)
}

/// Returns the first line of ripgrep's actual version output for root, or None on failure.
/// Starts a bounded process and leaves the project files unchanged.
pub fn ripgrep_version(root: &Path) -> Option<String> {
    let (success, output, _) = run("rg", root, &["--version"]).ok()?;
    if !success {
        return None;
    }
    String::from_utf8(output)
        .ok()?
        .lines()
        .next()
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Checks staged, unstaged and untracked counts including a rename with a status-like old name.
    /// Takes no arguments, returns no value and performs no I/O.
    #[test]
    fn counts_porcelain_records() {
        assert_eq!(
            count_status("R  新 名.txt\0?? old.txt\0MM a.txt\0?? b.txt\0".as_bytes()).unwrap(),
            (2, 1, 1)
        );
        assert!(count_status(b"R  missing-source\0").is_err());
    }

    /// Creates a temporary ordinary directory and repository. Checks Git detection and status
    /// against staged, modified and untracked Chinese filenames. The fixture is removed on drop.
    #[test]
    fn reads_real_git_porcelain() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("普通目录");
        std::fs::create_dir(&root).unwrap();
        assert!(matches!(git_status(&root), GitStatus::OrdinaryDirectory));
        assert!(
            run("git", &root, &["init", "--quiet", "--template="])
                .unwrap()
                .0
        );
        let staged = root.join("中文 路径.txt");
        std::fs::write(&staged, b"first\n").unwrap();
        assert!(
            run(
                "git",
                &root,
                &["-c", "core.autocrlf=false", "add", "--", "中文 路径.txt"]
            )
            .unwrap()
            .0
        );
        std::fs::write(staged, b"changed\n").unwrap();
        std::fs::write(root.join("未跟踪.txt"), b"new\n").unwrap();
        let snapshot = git_status(&root);
        assert!(
            matches!(&snapshot, GitStatus::Repository { root, staged: 1, unstaged: 1, untracked: 1 } if root.ends_with("普通目录")),
            "{snapshot:?}"
        );
    }
}
