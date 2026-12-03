// Bind native folder selection to a window and keep document commands inside that scope.
use crate::{encoding, local_tools};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    os::windows::{ffi::OsStringExt, io::AsRawHandle},
    path::{Component, Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;
use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

const MAX_FILES: usize = 256;
const MAX_ENTRIES: usize = 1024;
const MAX_DOCUMENT: u64 = 256 * 1024;

pub struct Sessions {
    roots: Mutex<HashMap<String, PathBuf>>,
    next_window: AtomicU64,
    scans: Semaphore,
    scans_in_flight: Mutex<HashMap<String, ()>>,
}

impl Default for Sessions {
    /// Creates an empty session registry and sets the concurrent local I/O limit. Performs no I/O.
    fn default() -> Self {
        Self {
            roots: Mutex::default(),
            next_window: AtomicU64::new(1),
            scans: Semaphore::new(3),
            scans_in_flight: Mutex::default(),
        }
    }
}

impl Sessions {
    /// Removes the mapping for a closed label and releases its owned path. Returns no value.
    pub fn remove(&self, label: &str) {
        self.roots.lock().expect("sessions mutex").remove(label);
    }

    /// Returns a snapshot of the canonical root bound to label. Reads only in-memory metadata.
    fn root(&self, label: &str) -> Option<PathBuf> {
        self.roots
            .lock()
            .expect("sessions mutex")
            .get(label)
            .cloned()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    root: String,
    files: Vec<String>,
    listing_limited: bool,
    git: local_tools::GitStatus,
    ripgrep: Option<String>,
}

/// Returns a user-facing Windows path without the verbatim prefix. Performs no I/O.
fn display_path(path: &Path) -> String {
    let display = path.to_string_lossy();
    if let Some(unc) = display.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    display.strip_prefix(r"\\?\").unwrap_or(&display).to_owned()
}

/// Returns the normalized actual directory for a native picker result. Reads disk metadata.
fn canonical_folder(path: &Path) -> Result<PathBuf, String> {
    let canonical =
        fs::canonicalize(path).map_err(|error| format!("folder_unavailable: {error}"))?;
    if !canonical.is_dir() {
        return Err("folder_required".into());
    }
    Ok(canonical)
}

/// Opens the OS picker owned by window and either binds its launcher, focuses an existing
/// project, or opens a new project window. Returns true when the caller acquires a root.
#[tauri::command]
pub async fn pick_workspace(window: WebviewWindow, app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("打开项目文件夹")
            .blocking_pick_folder();
        let Some(selected) = selected else {
            return Ok(false);
        };
        let path = selected.into_path().map_err(|error| error.to_string())?;
        let root = canonical_folder(&path)?;
        let label = window.label();
        let sessions = app.state::<Sessions>();
        let mut roots = sessions.roots.lock().expect("sessions mutex");
        let title = format!(
            "代码工作台 · {}",
            root.file_name().map_or_else(
                || display_path(&root),
                |name| name.to_string_lossy().into_owned(),
            )
        );

        if app.get_webview_window(label).is_none() {
            return Err("window_closed".into());
        }
        if let Some((existing, _)) = roots.iter().find(|(_, existing)| **existing == root) {
            let existing = existing.clone();
            drop(roots);
            let existing = app.get_webview_window(&existing).ok_or("window_opening")?;
            let _ = existing.unminimize();
            existing.set_focus().map_err(|error| error.to_string())?;
            return Ok(false);
        }
        if label == "main" && !roots.contains_key(label) {
            roots.insert(label.to_owned(), root);
            drop(roots);
            let _ = window.set_title(&title);
            return Ok(true);
        }

        let number = sessions.next_window.fetch_add(1, Ordering::Relaxed);
        let project_label = format!("project-{number}");
        // Register before creating the WebView so its first IPC request sees its own root.
        roots.insert(project_label.clone(), root);
        drop(roots);
        match WebviewWindowBuilder::new(&app, &project_label, WebviewUrl::App("index.html".into()))
            .title(title)
            .inner_size(1120.0, 740.0)
            .min_inner_size(650.0, 480.0)
            .build()
        {
            Ok(_) => Ok(false),
            Err(error) => {
                sessions.remove(&project_label);
                Err(error.to_string())
            }
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Lists regular root-level files with explicit enumeration caps. Reads only the chosen root.
/// Fails if enumerating the directory fails, and returns both entries and the limit indicator.
fn list_files(root: &Path) -> Result<(Vec<String>, bool), String> {
    if !root_is_current(root) {
        return Err("folder_identity_changed".into());
    }
    let entries = fs::read_dir(root).map_err(|error| format!("folder_read_failed: {error}"))?;
    let mut files = Vec::new();
    let mut limited = false;
    for (index, entry) in entries.enumerate() {
        if index >= MAX_ENTRIES || files.len() >= MAX_FILES {
            limited = true;
            break;
        }
        let entry = entry.map_err(|error| format!("folder_read_failed: {error}"))?;
        if entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            if let Ok(name) = entry.file_name().into_string() {
                files.push(name);
            }
        }
    }
    files.sort_unstable_by_key(|name| name.to_lowercase());
    Ok((files, limited))
}

/// Confirms root still resolves to the originally selected path. Reads disk metadata.
fn root_is_current(root: &Path) -> bool {
    fs::canonicalize(root).is_ok_and(|actual| actual == root)
}

/// Returns the snapshot of the caller's project or null for an idle launcher. Performs bounded
/// directory and tool I/O off the UI thread, with at most one snapshot in flight per window.
#[tauri::command]
pub async fn workspace_snapshot(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<Snapshot>, String> {
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = app.state::<Sessions>();
        let Some(root) = sessions.root(&label) else {
            return Ok(None);
        };
        let _permit = sessions.scans.try_acquire().map_err(|_| "local_io_busy")?;
        let mut active = sessions.scans_in_flight.lock().expect("snapshot mutex");
        if active.contains_key(&label) {
            return Err("local_io_busy".into());
        }
        active.insert(label.clone(), ());
        drop(active);
        let result = list_files(&root).map(|(files, listing_limited)| Snapshot {
            root: display_path(&root),
            files,
            listing_limited,
            git: local_tools::git_status(&root),
            ripgrep: local_tools::ripgrep_version(&root),
        });
        sessions
            .scans_in_flight
            .lock()
            .expect("snapshot mutex")
            .remove(&label);
        result.map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Returns the normalized path of the opened file handle, preventing a swapped reparse point
/// from redirecting a read outside the registered root. Calls the Windows file API.
fn final_path(file: &File) -> Result<PathBuf, String> {
    let handle = file.as_raw_handle();
    // Call first with an empty buffer to get the exact required UTF-16 capacity.
    let length = unsafe { GetFinalPathNameByHandleW(handle, std::ptr::null_mut(), 0, 0) };
    if length == 0 || length > 32_768 {
        return Err("file_identity_unavailable".into());
    }
    let mut buffer = vec![0; length as usize];
    let written = unsafe { GetFinalPathNameByHandleW(handle, buffer.as_mut_ptr(), length, 0) };
    if written == 0 || written >= length {
        return Err("file_identity_unavailable".into());
    }
    Ok(PathBuf::from(std::ffi::OsString::from_wide(
        &buffer[..written as usize],
    )))
}

/// Reads and decodes one root-level regular file, enforcing the byte limit after opening.
/// Returns document metadata and text. Never writes to the selected directory.
fn read_scoped(root: &Path, name: &str) -> Result<encoding::Document, String> {
    let mut components = Path::new(name).components();
    if name.contains(['/', '\\', ':', '\0'])
        || !matches!(components.next(), Some(Component::Normal(_)))
        || components.next().is_some()
    {
        return Err("invalid_relative_path".into());
    }
    let path = root.join(name);
    let metadata =
        fs::symlink_metadata(&path).map_err(|error| format!("file_unavailable: {error}"))?;
    if !metadata.is_file() {
        return Err("regular_file_required".into());
    }
    let file = File::open(&path).map_err(|error| format!("file_open_failed: {error}"))?;
    if final_path(&file)?.parent() != Some(root) {
        return Err("path_outside_workspace".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_DOCUMENT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("file_read_failed: {error}"))?;
    if bytes.len() as u64 > MAX_DOCUMENT {
        return Err("document_size_limit".into());
    }
    encoding::decode(&bytes)
}

/// Reads name from the window's registered root and returns the decoded document.
/// The caller supplies no project ID or absolute path. Disk reads run off the UI thread.
#[tauri::command]
pub async fn read_document(
    window: WebviewWindow,
    app: AppHandle,
    name: String,
) -> Result<encoding::Document, String> {
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = app.state::<Sessions>();
        let root = sessions.root(&label).ok_or("workspace_required")?;
        let _permit = sessions.scans.try_acquire().map_err(|_| "local_io_busy")?;
        read_scoped(&root, &name)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Checks root-only reads, Windows alternate streams and the UTF-8 size cap in an isolated
    /// directory. Takes no parameters, returns no value and removes the fixtures on drop.
    #[test]
    fn reads_only_scoped_root_files() {
        let parent = tempfile::tempdir().unwrap();
        let project = parent.path().join("工作区");
        fs::create_dir(&project).unwrap();
        let root = canonical_folder(&project).unwrap();
        fs::write(parent.path().join("外部.txt"), "outside").unwrap();
        fs::write(project.join("正文.txt"), "中文内容").unwrap();
        assert_eq!(read_scoped(&root, "正文.txt").unwrap().text, "中文内容");
        assert_eq!(
            read_scoped(&root, "../外部.txt").unwrap_err(),
            "invalid_relative_path"
        );
        assert_eq!(
            read_scoped(&root, "正文.txt:hidden").unwrap_err(),
            "invalid_relative_path"
        );
        fs::write(
            project.join("大文件.txt"),
            vec![b'a'; MAX_DOCUMENT as usize + 1],
        )
        .unwrap();
        assert_eq!(
            read_scoped(&root, "大文件.txt").unwrap_err(),
            "document_size_limit"
        );
    }
}
