// Bind native folder selection to a window and keep document commands inside that scope.
use crate::{
    appearance, files, git, git_resolution, history, local_tools, preview, review, search,
    settings, watch,
};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File},
    os::windows::{ffi::OsStringExt, io::AsRawHandle},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;
use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

const MAX_FILES: usize = 256;
const MAX_ENTRIES: usize = 1024;

// One pending request per window and functional history slot can be cancelled independently.
type HistoryJobs = HashMap<String, HashMap<String, (u32, Arc<AtomicBool>)>>;

pub struct Sessions {
    roots: Mutex<HashMap<String, PathBuf>>,
    next_window: AtomicU64,
    scans: Semaphore,
    scans_in_flight: Mutex<HashMap<String, ()>>,
    watchers: Mutex<HashMap<String, notify::RecommendedWatcher>>,
    searches: Mutex<HashMap<String, (u32, Arc<AtomicBool>)>>,
    writes: Mutex<()>,
    search_limit: Semaphore,
    startup_error: Mutex<Option<String>>,
    git_limit: Arc<Semaphore>,
    history_jobs: Mutex<HistoryJobs>,
    git_locks: Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>,
    git_actions: Mutex<HashMap<String, (u32, Arc<AtomicBool>)>>,
    git_watches: Mutex<HashMap<String, notify::RecommendedWatcher>>,
    git_watch_revision: Mutex<HashMap<String, u32>>,
    activity: Mutex<VecDeque<Activity>>,
}

impl Default for Sessions {
    /// Creates an empty session registry and sets the concurrent local I/O limit. Performs no I/O.
    fn default() -> Self {
        Self {
            roots: Mutex::default(),
            next_window: AtomicU64::new(1),
            scans: Semaphore::new(3),
            scans_in_flight: Mutex::default(),
            watchers: Mutex::default(),
            searches: Mutex::default(),
            writes: Mutex::default(),
            search_limit: Semaphore::new(3),
            startup_error: Mutex::default(),
            git_limit: Arc::new(Semaphore::new(4)),
            history_jobs: Mutex::default(),
            git_locks: Mutex::default(),
            git_actions: Mutex::default(),
            git_watches: Mutex::default(),
            git_watch_revision: Mutex::default(),
            activity: Mutex::default(),
        }
    }
}

impl Sessions {
    /// Removes the mapping for a closed label and releases its owned path. Returns no value.
    pub fn remove(&self, label: &str) {
        self.roots.lock().expect("sessions mutex").remove(label);
        self.watchers.lock().expect("watch mutex").remove(label);
        self.git_watch_revision
            .lock()
            .expect("git watch revision")
            .remove(label);
        self.git_watches
            .lock()
            .expect("git watch mutex")
            .remove(label);
        if let Some(jobs) = self
            .history_jobs
            .lock()
            .expect("history mutex")
            .remove(label)
        {
            for (_, cancel) in jobs.into_values() {
                cancel.store(true, Ordering::Relaxed);
            }
        }
        if let Some((_, cancel)) = self
            .git_actions
            .lock()
            .expect("git actions mutex")
            .remove(label)
        {
            cancel.store(true, Ordering::Relaxed);
        }
        if let Some((_, cancel)) = self.searches.lock().expect("search mutex").remove(label) {
            cancel.store(true, Ordering::Relaxed);
        }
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
pub fn display_path(path: &Path) -> String {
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
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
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
        bind_root(&app, &window, &path)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Registers a selected or previously opened root with the caller. Returns true when this
/// window gains the root. An existing project is focused and a distinct root gets a new window.
fn bind_root(app: &AppHandle, window: &WebviewWindow, path: &Path) -> Result<bool, String> {
    let root = canonical_folder(path)?;
    let label = window.label();
    let sessions = app.state::<Sessions>();
    let mut roots = sessions.roots.lock().expect("sessions mutex");
    // The native caption identifies the project, including drive roots without a leaf name.
    let title = root.file_name().map_or_else(
        || display_path(&root),
        |name| name.to_string_lossy().into_owned(),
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
        let _ = settings::remember(app, display_path(&root), false);
        return Ok(false);
    }
    if label == "main" && !roots.contains_key(label) {
        roots.insert(label.to_owned(), root.clone());
        drop(roots);
        let _ = settings::remember(app, display_path(&root), false);
        let _ = window.set_title(&title);
        restore_geometry(app, window, &root);
        return Ok(true);
    }

    let number = sessions.next_window.fetch_add(1, Ordering::Relaxed);
    let project_label = format!("project-{number}");
    // Register before creating the WebView so its first IPC request sees its own root.
    roots.insert(project_label.clone(), root.clone());
    drop(roots);
    let _ = settings::remember(app, display_path(&root), false);
    match WebviewWindowBuilder::new(app, &project_label, WebviewUrl::App("index.html".into()))
        .title(title)
        // Match the launcher before creating this HWND to avoid a second caption.
        .decorations(crate::window_frame::uses_native_caption())
        .visible(false)
        .inner_size(1120.0, 740.0)
        .min_inner_size(650.0, 480.0)
        .build()
    {
        Ok(window) => {
            // New project windows share the same Windows product icon as the welcome window.
            crate::branding::set_product_icon(&window);
            restore_geometry(app, &window, &root);
            // Subclassing must run on the HWND's owning thread, not this blocking IPC worker.
            let framed = window.clone();
            window
                .run_on_main_thread(move || {
                    crate::window_frame::install(&framed);
                    let _ = framed.show();
                })
                .map_err(|error| error.to_string())?;
            Ok(false)
        }
        Err(error) => {
            sessions.remove(&project_label);
            Err(error.to_string())
        }
    }
}

/// Applies the saved Windows bounds when they intersect a connected monitor. Maximization
/// is restored independently, so a removed monitor never hides the entire window.
fn restore_geometry(app: &AppHandle, window: &WebviewWindow, root: &Path) {
    let Ok(layout) = settings::load_layout(app, &display_path(root)) else {
        return;
    };
    let Some(bounds) = layout.geometry else {
        return;
    };
    if let Ok(monitors) = window.available_monitors() {
        for monitor in monitors {
            let pos = monitor.position();
            let size = monitor.size();
            let x = i64::from(bounds.x);
            let y = i64::from(bounds.y);
            if x >= i64::from(pos.x)
                && x + 96 < i64::from(pos.x) + i64::from(size.width)
                && y >= i64::from(pos.y)
                && y + 48 < i64::from(pos.y) + i64::from(size.height)
            {
                let _ = window.set_size(tauri::PhysicalSize::new(
                    bounds.width.clamp(650, size.width.max(650)),
                    bounds.height.clamp(480, size.height.max(480)),
                ));
                let _ = window.set_position(tauri::PhysicalPosition::new(bounds.x, bounds.y));
                break;
            }
        }
    }
    if bounds.maximized {
        let _ = window.maximize();
    }
}

/// Binds the optional native startup path to the launcher. Reports failures in the launcher
/// while leaving the folder picker available for recovery.
pub fn open_startup(app: &AppHandle, path: &Path) {
    if let Some(window) = app.get_webview_window("main")
        && let Err(error) = bind_root(app, &window, path)
    {
        *app.state::<Sessions>()
            .startup_error
            .lock()
            .expect("startup error mutex") = Some(error);
    }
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

/// Returns the caller's project or null for the launcher. Metadata requests avoid filesystem and
/// Git scans. Full snapshots perform bounded I/O off the UI thread and serialize per window.
#[tauri::command]
pub async fn workspace_snapshot(
    window: WebviewWindow,
    app: AppHandle,
    metadata_only: Option<bool>,
) -> Result<Option<Snapshot>, String> {
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = app.state::<Sessions>();
        let Some(root) = sessions.root(&label) else {
            if label == "main"
                && let Some(error) = sessions
                    .startup_error
                    .lock()
                    .expect("startup error mutex")
                    .take()
            {
                return Err(error);
            }
            return Ok(None);
        };
        if metadata_only == Some(true) {
            return Ok(Some(Snapshot {
                root: display_path(&root),
                files: Vec::new(),
                listing_limited: false,
                git: local_tools::GitStatus::Pending,
                ripgrep: None,
            }));
        }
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
pub fn final_path(file: &File) -> Result<PathBuf, String> {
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

/// Runs bounded project I/O for a live window. Returns the operation result and releases
/// its permit before returning to the renderer.
async fn scoped<T: Send + 'static>(
    window: WebviewWindow,
    app: AppHandle,
    task: impl FnOnce(&Path, &Sessions) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = app.state::<Sessions>();
        let root = sessions.root(&label).ok_or("workspace_required")?;
        let _permit = sessions.scans.try_acquire().map_err(|_| "local_io_busy")?;
        task(&root, &sessions)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Returns a directory page under the caller's project. Does not modify files.
#[tauri::command]
pub async fn list_directory(
    window: WebviewWindow,
    app: AppHandle,
    name: String,
    offset: usize,
    show_generated: bool,
) -> Result<files::TreePage, String> {
    scoped(window, app, move |root, _| {
        files::list(root, &name, offset, show_generated)
    })
    .await
}

/// Returns one relative document and disk version for the calling window.
#[tauri::command]
pub async fn read_document(
    window: WebviewWindow,
    app: AppHandle,
    name: String,
    encoding: Option<String>,
) -> Result<files::OpenDocument, String> {
    scoped(window, app, move |root, _| {
        files::read(root, &name, encoding.as_deref())
    })
    .await
}

/// Saves one versioned document and returns the format and version that actually reached disk.
#[tauri::command]
pub async fn save_document(
    window: WebviewWindow,
    app: AppHandle,
    input: files::SaveInput,
) -> Result<files::OpenDocument, String> {
    scoped(window, app, move |root, sessions| {
        let _write = sessions.writes.lock().expect("file writes mutex");
        files::save(root, input)
    })
    .await
}

/// Applies a scoped filesystem mutation. Returns no payload after OS success.
#[tauri::command]
pub async fn change_entry(
    window: WebviewWindow,
    app: AppHandle,
    action: String,
    name: String,
    target: Option<String>,
) -> Result<(), String> {
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
    scoped(window, app, move |root, sessions| {
        let _write = sessions.writes.lock().expect("file writes mutex");
        files::change(root, &action, &name, target.as_deref(), owner)
    })
    .await
}

/// Starts the current window's watcher once. Releases it with the window session.
#[tauri::command]
pub async fn watch_workspace(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    let label = window.label().to_owned();
    let events = app.clone();
    scoped(window, app, move |root, sessions| {
        let mut watchers = sessions.watchers.lock().expect("watch mutex");
        if !watchers.contains_key(&label) {
            let watcher = watch::start(root.to_owned(), label.clone(), events)?;
            if sessions.root(&label).is_none() {
                return Err("window_closed".into());
            }
            watchers.insert(label, watcher);
        }
        Ok(())
    })
    .await
}

/// Starts and streams the caller's scoped search and returns a result-limit indicator.
/// A newer search in this window cancels the preexisting search.
#[tauri::command]
pub async fn search_workspace(
    window: WebviewWindow,
    app: AppHandle,
    query: search::Query,
    results: tauri::ipc::Channel<search::Hit>,
) -> Result<bool, String> {
    let label = window.label().to_owned();
    let id = query.id;
    let cancel = Arc::new(AtomicBool::new(false));
    let sessions = app.state::<Sessions>();
    if sessions.root(&label).is_none() {
        return Err("workspace_required".into());
    }
    {
        let mut requests = sessions.searches.lock().expect("search mutex");
        if requests
            .get(&label)
            .is_some_and(|(current, _)| *current >= id)
        {
            return Err("search_cancelled".into());
        }
        if let Some((_, old)) = requests.insert(label.clone(), (id, Arc::clone(&cancel))) {
            old.store(true, Ordering::Relaxed);
        }
    }
    let worker = app.clone();
    let worker_label = label.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let sessions = worker.state::<Sessions>();
        let root = sessions.root(&worker_label).ok_or("workspace_required")?;
        let _permit = sessions
            .search_limit
            .try_acquire()
            .map_err(|_| "local_io_busy")?;
        search::run(&root, &query, &cancel, &results)
    })
    .await;
    let mut requests = sessions.searches.lock().expect("search mutex");
    if requests
        .get(&label)
        .is_some_and(|(current, _)| *current == id)
    {
        requests.remove(&label);
    }
    result.map_err(|e| e.to_string())?
}

/// Cancels only a search matching this window and request id. Returns no payload.
#[tauri::command]
pub fn cancel_search(window: WebviewWindow, app: AppHandle, id: u32) {
    let sessions = app.state::<Sessions>();
    let requests = sessions.searches.lock().expect("search mutex");
    if let Some((current, cancel)) = requests.get(window.label())
        && *current == id
    {
        cancel.store(true, Ordering::Relaxed);
    }
}

/// Returns the remembered workspace paths for the launcher. Reads application settings.
#[tauri::command]
pub async fn recent_workspaces(app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || settings::recent(&app))
        .await
        .map_err(|e| e.to_string())?
}

/// Returns the welcome list's persisted metadata without probing arbitrary project paths.
#[tauri::command]
pub async fn recent_project_info(app: AppHandle) -> Result<Vec<settings::RecentProject>, String> {
    tauri::async_runtime::spawn_blocking(move || settings::recent_projects(&app))
        .await
        .map_err(|error| error.to_string())?
}

/// Changes a welcome list pin for an exact recorded root. Does not modify that directory.
#[tauri::command]
pub async fn set_recent_pin(app: AppHandle, root: String, pinned: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || settings::pin_recent(&app, &root, pinned))
        .await
        .map_err(|error| error.to_string())?
}

/// Uses a native folder selection to replace a recorded path. Returns whether this window gained the root.
#[tauri::command]
pub async fn relocate_recent(
    window: WebviewWindow,
    app: AppHandle,
    root: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !settings::recent(&app)?.contains(&root) {
            return Err("recent_workspace_missing".into());
        }
        let Some(selected) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("重新定位项目文件夹")
            .blocking_pick_folder()
        else {
            return Ok(false);
        };
        let selection = selected.into_path().map_err(|error| error.to_string())?;
        let replacement = canonical_folder(&selection)?;
        let opened = bind_root(&app, &window, &replacement)?;
        if root != display_path(&replacement) {
            settings::remember(&app, root, true)?;
        }
        Ok(opened)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Opens or removes one previously selected, recorded workspace. Arbitrary paths are rejected.
#[tauri::command]
pub async fn use_recent(
    window: WebviewWindow,
    app: AppHandle,
    root: String,
    remove: bool,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !settings::recent(&app)?.contains(&root) {
            return Err("recent_workspace_missing".into());
        }
        if remove {
            settings::remember(&app, root, true)?;
            return Ok(false);
        }
        bind_root(&app, &window, Path::new(&root))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Loads the current workbench layout from application settings.
#[tauri::command]
pub async fn workspace_layout(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<settings::Layout, String> {
    let data = app.clone();
    scoped(window, app, move |root, _| {
        settings::load_layout(&data, &display_path(root))
    })
    .await
}

/// Persists the layout for this window's root. Updates application data only.
#[tauri::command]
pub async fn save_layout(
    window: WebviewWindow,
    app: AppHandle,
    mut layout: settings::Layout,
) -> Result<(), String> {
    let data = app.clone();
    let source = window.clone();
    scoped(window, app, move |root, _| {
        let root = display_path(root);
        let maximized = source.is_maximized().unwrap_or(false);
        layout.geometry = if maximized {
            settings::load_layout(&data, &root)?
                .geometry
                .map(|mut previous| {
                    previous.maximized = true;
                    previous
                })
                .or(Some(settings::Geometry {
                    x: 0,
                    y: 0,
                    width: 1120,
                    height: 740,
                    maximized: true,
                }))
        } else {
            source
                .outer_position()
                .ok()
                .zip(source.inner_size().ok())
                .map(|(position, size)| settings::Geometry {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                    maximized,
                })
        };
        settings::write_layout(&data, root, layout)
    })
    .await
}

/// Destroys only the invoking window after its renderer confirms document handling.
#[tauri::command]
pub fn close_workspace(window: WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|error| error.to_string())
}

/// Retrieves bounded recovery buffers for the invoking workspace.
#[tauri::command]
pub async fn recover_drafts(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<crate::drafts::Draft>, String> {
    let data = app.clone();
    scoped(window, app, move |root, _| {
        crate::drafts::load(&data, &display_path(root))
    })
    .await
}

/// Updates the invoking workspace's application-owned crash recovery file.
#[tauri::command]
pub async fn save_drafts(
    window: WebviewWindow,
    app: AppHandle,
    drafts: Vec<crate::drafts::Draft>,
) -> Result<(), String> {
    let data = app.clone();
    scoped(window, app, move |root, _| {
        crate::drafts::store(&data, &display_path(root), drafts)
    })
    .await
}

/// Resolves the caller root and runs one bounded Git task with a shared worktree/common-dir lock.
async fn git_task<T: Send + 'static>(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    task: impl FnOnce(&git::Repository) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let label = window.label().to_owned();
    // A mutation can emit watcher events before the follow-up status and conflict reads start.
    // Queue these scoped requests without occupying a blocking thread or exceeding the Git budget.
    let permit = app
        .state::<Sessions>()
        .git_limit
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| "local_io_busy")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let sessions = app.state::<Sessions>();
        let root = sessions.root(&label).ok_or("workspace_required")?;
        let repository = git::identify(&root, &repo)?;
        let lock = {
            let mut locks = sessions.git_locks.lock().expect("git lock registry");
            locks.retain(|_, entry| entry.strong_count() > 0);
            if let Some(lock) = locks.get(&repository.common_dir).and_then(Weak::upgrade) {
                lock
            } else {
                let lock = Arc::new(Mutex::new(()));
                locks.insert(repository.common_dir.clone(), Arc::downgrade(&lock));
                lock
            }
        };
        let _guard = lock.lock().expect("git repository lock");
        if sessions.root(&label).as_ref() != Some(&root) {
            return Err("window_closed".into());
        }
        task(&repository)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Lists nearby Git repo identities for this workspace. Reads directory and Git metadata.
#[tauri::command]
pub async fn git_repositories(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<git::RepoOption>, String> {
    scoped(window, app, |root, _| git::discover(root)).await
}

/// Returns the selected repository's versioned porcelain rows.
#[tauri::command]
pub async fn git_snapshot(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    ignored: bool,
) -> Result<git::Status, String> {
    let project = app.state::<Sessions>().root(window.label());
    let recent_app = app.clone();
    git_task(window, app, repo, move |repository| {
        let status = git::status(repository, ignored)?;
        if let Some(project) = project {
            let _ = settings::update_recent_branch(
                &recent_app,
                &display_path(&project),
                status.branch.clone(),
            );
        }
        Ok(status)
    })
    .await
}

/// Returns local, remote and upstream branch information for a selected repository.
#[tauri::command]
pub async fn git_refs(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
) -> Result<git::Refs, String> {
    git_task(window, app, repo, git::refs).await
}

/// Returns read-only document bytes and identity for the requested current Git comparison.
#[tauri::command]
pub async fn git_diff(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    path: String,
    mode: String,
    encoding: Option<String>,
) -> Result<git::Diff, String> {
    git_task(window, app, repo, move |repository| {
        git::diff(repository, &path, &mode, encoding.as_deref())
    })
    .await
}

/// Previews the exact selected Git tree in this window's worktree without publishing to its index.
#[tauri::command]
pub async fn git_selection_preview(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    stamp: String,
    paths: Vec<String>,
) -> Result<String, String> {
    git_task(window, app, repo, move |repository| {
        git::preview_selection(repository, &stamp, &paths)
    })
    .await
}

/// Reads advanced repository data with the existing window scope and shared Git task budget.
#[tauri::command]
pub async fn git_advanced_read(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    request: git_resolution::Read,
) -> Result<git_resolution::ResultData, String> {
    git_task(window, app, repo, move |repository| {
        git_resolution::read(repository, &request)
    })
    .await
}

/// Runs a scoped history read with one cancellable job per window/slot. Returns native result data.
#[tauri::command]
pub async fn git_history(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    slot: String,
    id: u32,
    request: history::Read,
) -> Result<history::ResultData, String> {
    if !matches!(
        slot.as_str(),
        "log" | "detail" | "diff" | "compare" | "blame" | "file" | "hover" | "blamePage"
    ) {
        return Err("git_history_request".into());
    }
    let label = window.label().to_owned();
    let sessions = app.state::<Sessions>();
    let root = sessions.root(&label).ok_or("workspace_required")?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = sessions.history_jobs.lock().expect("history mutex");
        let slots = jobs.entry(label.clone()).or_default();
        if let Some((old_id, old)) = slots.get(&slot) {
            if *old_id >= id {
                return Err("git_cancelled".into());
            }
            old.store(true, Ordering::Relaxed);
        }
        slots.insert(slot.clone(), (id, cancel.clone()));
    }
    let permit = sessions
        .git_limit
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| "local_io_busy")?;
    let token = cancel.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        if token.load(Ordering::Relaxed) {
            return Err("git_cancelled".into());
        }
        let repository = git::identify(&root, &repo)?;
        history::read(&repository, &request, &token)
    })
    .await;
    let mut jobs = sessions.history_jobs.lock().expect("history mutex");
    if let Some(slots) = jobs.get_mut(&label)
        && slots.get(&slot).is_some_and(|(active, _)| *active == id)
    {
        slots.remove(&slot);
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("git_cancelled".into());
    }
    result.map_err(|_| "git_history_request".to_owned())?
}

/// Cancels a specific observed history request without changing repository state.
#[tauri::command]
pub fn git_history_cancel(window: WebviewWindow, app: AppHandle, slot: String, id: u32) {
    let sessions = app.state::<Sessions>();
    let jobs = sessions.history_jobs.lock().expect("history mutex");
    if let Some((active, cancel)) = jobs.get(window.label()).and_then(|slots| slots.get(&slot))
        && *active == id
    {
        cancel.store(true, Ordering::Relaxed);
    }
}

/// Performs one confirmed mutation for this window. A remote failure after a successful
/// commit is returned as a partial result rather than a failed commit.
#[tauri::command]
pub async fn git_action(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    request: git::Action,
) -> Result<git::Outcome, String> {
    let label = window.label().to_owned();
    let id = request.id;
    let kind = activity_label(&request.kind);
    let started = std::time::Instant::now();
    let started_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let sessions = app.state::<Sessions>();
        let mut actions = sessions.git_actions.lock().expect("git actions mutex");
        if actions.contains_key(&label) {
            return Err("git_action_running".into());
        }
        actions.insert(label.clone(), (id, Arc::clone(&cancel)));
    }
    let result = git_task(window, app.clone(), repo, move |repository| {
        git::mutate(repository, &request, &cancel, owner)
    })
    .await;
    let sessions = app.state::<Sessions>();
    let mut actions = sessions.git_actions.lock().expect("git actions mutex");
    if actions
        .get(&label)
        .is_some_and(|(current, _)| *current == id)
    {
        actions.remove(&label);
    }
    drop(actions);
    let status = match &result {
        Ok(outcome) => outcome
            .push_error
            .as_deref()
            .map(activity_label)
            .unwrap_or_else(|| "ok".into()),
        Err(error) => activity_label(error),
    };
    let mut activity = sessions.activity.lock().expect("activity mutex");
    if activity.len() == 100 {
        activity.pop_front();
    }
    activity.push_back(Activity {
        window: label,
        operation: kind,
        started_at,
        duration_ms: started.elapsed().as_millis() as u64,
        result: status,
    });
    result
}

/// Cancels the exact active Git action in the calling window.
#[tauri::command]
pub fn git_cancel(window: WebviewWindow, app: AppHandle, id: u32) {
    let sessions = app.state::<Sessions>();
    let actions = sessions.git_actions.lock().expect("git actions mutex");
    if let Some((current, flag)) = actions.get(window.label())
        && *current == id
    {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Watches the Git metadata locations obtained from the selected worktree. Switching
/// repositories releases the previous registration for this window.
#[tauri::command]
pub async fn git_track(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    generation: u32,
) -> Result<(), String> {
    let label = window.label().to_owned();
    {
        let sessions = app.state::<Sessions>();
        let mut revisions = sessions
            .git_watch_revision
            .lock()
            .expect("git watch revision");
        if revisions
            .get(&label)
            .is_some_and(|revision| *revision >= generation)
        {
            return Ok(());
        }
        revisions.insert(label.clone(), generation);
    }
    let data = app.clone();
    git_task(window, app, repo, move |repository| {
        let locations = repository.metadata_paths();
        let owned = watch::start_git(locations, label.clone(), data.clone())?;
        let sessions = data.state::<Sessions>();
        let revisions = sessions
            .git_watch_revision
            .lock()
            .expect("git watch revision");
        if revisions.get(&label) != Some(&generation) {
            return Ok(());
        }
        let mut watches = sessions.git_watches.lock().expect("git watch mutex");
        if sessions.root(&label).is_none() {
            return Err("window_closed".into());
        }
        watches.insert(label, owned);
        Ok(())
    })
    .await
}

/// Returns the global theme library revision without exposing its filesystem location.
#[tauri::command]
pub async fn appearance_state(app: AppHandle) -> Result<appearance::View, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = settings::data_dir(&app).map_err(|_| "theme_storage_failed")?;
        let store = app.state::<appearance::AppearanceStore>();
        let _guard = store.0.lock().map_err(|_| "theme_storage_failed")?;
        appearance::read(&folder)
    })
    .await
    .map_err(|_| "theme_storage_failed".to_owned())?
}

/// Persists one reviewed library revision and invalidates the other application windows.
#[tauri::command]
pub async fn appearance_update(
    app: AppHandle,
    revision: String,
    book: appearance::Book,
) -> Result<appearance::View, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = settings::data_dir(&app).map_err(|_| "theme_storage_failed")?;
        let store = app.state::<appearance::AppearanceStore>();
        let _guard = store.0.lock().map_err(|_| "theme_storage_failed")?;
        let result = appearance::save(&folder, &revision, book)?;
        let _ = app.emit("workbench-appearance-changed", ());
        Ok(result)
    })
    .await
    .map_err(|_| "theme_storage_failed".to_owned())?
}

/// Accepts a native picker result or a file under the calling workspace. Writes a managed asset.
#[tauri::command]
pub async fn appearance_pick_image(
    window: WebviewWindow,
    app: AppHandle,
    project_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = if let Some(name) = project_path.as_deref() {
            let root = app
                .state::<Sessions>()
                .root(window.label())
                .ok_or("workspace_required")?;
            files::existing(&root, name)?
        } else {
            let Some(picked) = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择背景图片")
                .add_filter("静态图片", &["png", "jpg", "jpeg", "webp"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            picked.into_path().map_err(|_| "theme_invalid_asset")?
        };
        let folder = settings::data_dir(&app).map_err(|_| "theme_storage_failed")?;
        let data = if project_path.is_some() {
            preview::read_scoped(&path, preview::IMAGE_LIMIT)?
        } else {
            preview::read_limited(&path, preview::IMAGE_LIMIT)?
        };
        let store = app.state::<appearance::AppearanceStore>();
        let _guard = store.0.lock().map_err(|_| "theme_storage_failed")?;
        preview::keep_asset(&folder, &data).map(Some)
    })
    .await
    .map_err(|_| "theme_storage_failed".to_owned())?
}

/// Reads a verified managed image without granting the renderer access to the local filesystem.
#[tauri::command]
pub async fn appearance_image(
    app: AppHandle,
    key: String,
) -> Result<preview::ImagePreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = settings::data_dir(&app).map_err(|_| "theme_storage_failed")?;
        preview::asset_preview(&folder, &key)
    })
    .await
    .map_err(|_| "theme_invalid_asset".to_owned())?
}

/// Validates an explicitly selected bundle and copies only verified assets into app data.
#[tauri::command]
pub async fn appearance_import(
    window: WebviewWindow,
    app: AppHandle,
    project_path: Option<String>,
) -> Result<Option<appearance::Theme>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = if let Some(name) = project_path {
            let root = app
                .state::<Sessions>()
                .root(window.label())
                .ok_or("workspace_required")?;
            files::existing(&root, &name)?
        } else {
            let Some(chosen) = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("导入主题")
                .add_filter("主题文件", &["codetheme", "json"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            chosen.into_path().map_err(|_| "theme_zip_invalid")?
        };
        let folder = settings::data_dir(&app).map_err(|_| "theme_storage_failed")?;
        let store = app.state::<appearance::AppearanceStore>();
        let _guard = store.0.lock().map_err(|_| "theme_storage_failed")?;
        appearance::import(&folder, &path).map(Some)
    })
    .await
    .map_err(|_| "theme_storage_failed".to_owned())?
}

/// Opens a native save dialog before exporting the current theme with or without local assets.
#[tauri::command]
pub async fn appearance_export(
    window: WebviewWindow,
    app: AppHandle,
    theme: appearance::Theme,
    package: bool,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        appearance::validate(&theme)?;
        let ext = if package { "codetheme" } else { "json" };
        let Some(selected) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("导出主题")
            .set_file_name(format!("{}.{ext}", theme.id))
            .add_filter("主题文件", &[ext])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let mut path = selected.into_path().map_err(|_| "theme_zip_invalid")?;
        if path.extension().is_none() {
            path.set_extension(ext);
        }
        let folder = settings::data_dir(&app).map_err(|_| "theme_storage_failed")?;
        appearance::export(&folder, &path, &theme)?;
        Ok(true)
    })
    .await
    .map_err(|_| "theme_storage_failed".to_owned())?
}

/// Reads one bounded raster image from the calling workspace and returns inert image data.
#[tauri::command]
pub async fn preview_raster(
    window: WebviewWindow,
    app: AppHandle,
    name: String,
) -> Result<preview::ImagePreview, String> {
    scoped(window, app, move |root, _| {
        let path = files::existing(root, &name)?;
        preview::image_preview(&preview::read_scoped(&path, preview::IMAGE_LIMIT)?)
    })
    .await
}

/// Parses Markdown provided by the editor or a workspace file. No network or filesystem write is made.
#[tauri::command]
pub async fn preview_markdown(
    window: WebviewWindow,
    app: AppHandle,
    name: String,
    source: Option<String>,
) -> Result<String, String> {
    scoped(window, app, move |root, _| {
        files::relative(&name)?;
        match source {
            Some(source) => preview::markdown(&source),
            None => {
                let document = files::read(root, &name, None)?;
                preview::markdown(&document.document.text)
            }
        }
    })
    .await
}

/// Reads or marks a review scope after resolving the caller's actual repository boundary.
#[tauri::command]
pub async fn git_review(
    window: WebviewWindow,
    app: AppHandle,
    repo: String,
    request: review::Request,
) -> Result<review::Response, String> {
    let owner = app.clone();
    git_task(window, app, repo, move |repository| {
        let folder = settings::data_dir(&owner).map_err(|_| "review_storage_failed")?;
        review::run(
            repository,
            &folder,
            &owner.state::<review::ReviewStore>(),
            request,
        )
    })
    .await
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Activity {
    window: String,
    operation: String,
    started_at: u64,
    duration_ms: u64,
    result: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    version: String,
    git: Option<String>,
    ripgrep: Option<String>,
    native_private_bytes: Option<usize>,
    native_working_set_bytes: Option<usize>,
    projects: usize,
    git_tasks: usize,
    search_tasks: usize,
    history_tasks: usize,
    file_watch: bool,
    git_watch: bool,
    operations: Vec<Activity>,
}

/// Samples Windows memory for the native application process, without spawning a diagnostic tool.
fn process_memory() -> (Option<usize>, Option<usize>) {
    use windows_sys::Win32::System::{
        ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
        },
        Threading::GetCurrentProcess,
    };
    // Windows accepts the extended structure through the base counter pointer and its byte size.
    let mut counters: PROCESS_MEMORY_COUNTERS_EX = unsafe { std::mem::zeroed() };
    counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
    let ok = unsafe {
        K32GetProcessMemoryInfo(
            GetCurrentProcess(),
            (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>(),
            counters.cb,
        )
    };
    if ok == 0 {
        (None, None)
    } else {
        (Some(counters.PrivateUsage), Some(counters.WorkingSetSize))
    }
}

/// Reports the caller's actual local tools, watchers, tasks and bounded sanitized Git activity.
#[tauri::command]
pub async fn workbench_diagnostics(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Diagnostics, String> {
    let label = window.label().to_owned();
    let version = app.package_info().version.to_string();
    scoped(window, app, move |root, state| {
        let (native_private_bytes, native_working_set_bytes) = process_memory();
        Ok(Diagnostics {
            version,
            git: local_tools::git_version(root),
            ripgrep: local_tools::ripgrep_version(root),
            native_private_bytes,
            native_working_set_bytes,
            projects: state.roots.lock().expect("sessions mutex").len(),
            git_tasks: usize::from(
                state
                    .git_actions
                    .lock()
                    .expect("git actions mutex")
                    .contains_key(&label),
            ),
            search_tasks: usize::from(
                state
                    .searches
                    .lock()
                    .expect("search mutex")
                    .contains_key(&label),
            ),
            history_tasks: state
                .history_jobs
                .lock()
                .expect("history mutex")
                .get(&label)
                .map_or(0, HashMap::len),
            file_watch: state
                .watchers
                .lock()
                .expect("watch mutex")
                .contains_key(&label),
            git_watch: state
                .git_watches
                .lock()
                .expect("git watch mutex")
                .contains_key(&label),
            operations: state
                .activity
                .lock()
                .expect("activity mutex")
                .iter()
                .rev()
                .filter(|entry| entry.window == label)
                .cloned()
                .collect(),
        })
    })
    .await
}

/// Cancels only the requested task class owned by this project window.
#[tauri::command]
pub fn workbench_cancel(window: WebviewWindow, app: AppHandle, kind: String) {
    let state = app.state::<Sessions>();
    let label = window.label();
    match kind.as_str() {
        "git" => {
            if let Some((_, flag)) = state
                .git_actions
                .lock()
                .expect("git actions mutex")
                .get(label)
            {
                flag.store(true, Ordering::Relaxed);
            }
        }
        "search" => {
            if let Some((_, flag)) = state.searches.lock().expect("search mutex").get(label) {
                flag.store(true, Ordering::Relaxed);
            }
        }
        "history" => {
            if let Some(slots) = state.history_jobs.lock().expect("history mutex").get(label) {
                for (_, flag) in slots.values() {
                    flag.store(true, Ordering::Relaxed);
                }
            }
        }
        _ => (),
    }
}

/// Returns a bounded activity label. Raw paths, messages and Git diagnostics stay out of the log.
fn activity_label(input: &str) -> String {
    if !input.is_empty()
        && input.len() <= 64
        && input
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c == b'_' || c == b'-')
    {
        input.to_owned()
    } else {
        "git_command_failed".into()
    }
}
