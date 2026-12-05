// Persist recent workspaces and lightweight window state in the application's user data folder.
use crate::files;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TabPosition {
    pub path: String,
    pub anchor: usize,
    pub head: usize,
    pub scroll: f64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub appearance: String,
    pub theme_id: Option<String>,
    pub bookmarks: Vec<String>,
    pub recent_files: Vec<String>,
    pub sidebar: f64,
    pub sidebar_hidden: bool,
    pub split_size: f64,
    pub git_repo: Option<String>,
    // Defaults let older version-one layouts load without changing their saved fields.
    pub history_open: bool,
    pub history_ratio: f64,
    pub history_full_width: bool,
    pub history_filters_shown: bool,
    pub professional_commit: bool,
    pub geometry: Option<Geometry>,
    pub second: Option<String>,
    pub active: Option<String>,
    pub tabs: Vec<TabPosition>,
    pub expanded: Vec<String>,
}

impl Default for Layout {
    /// Creates the first-use layout with no tabs. Performs no I/O.
    fn default() -> Self {
        Self {
            appearance: "light".into(),
            theme_id: None,
            bookmarks: Vec::new(),
            recent_files: Vec::new(),
            // These are first-open dimensions. Existing layouts restore their persisted sizes.
            sidebar: 350.0,
            sidebar_hidden: false,
            split_size: 0.5,
            git_repo: None,
            history_open: false,
            history_ratio: 0.40,
            history_full_width: true,
            history_filters_shown: false,
            professional_commit: false,
            geometry: None,
            second: None,
            active: None,
            tabs: Vec::new(),
            expanded: Vec::new(),
        }
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct RecentMetadata {
    pinned: bool,
    opened_at: Option<u64>,
    branch: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    root: String,
    #[serde(flatten)]
    details: RecentMetadata,
}

#[derive(Clone, Deserialize, Serialize)]
struct Data {
    version: u32,
    recent: Vec<String>,
    #[serde(default)]
    recent_metadata: BTreeMap<String, RecentMetadata>,
    layouts: BTreeMap<String, Layout>,
}

impl Default for Data {
    /// Creates an empty schema version 1 settings document. Performs no I/O.
    fn default() -> Self {
        Self {
            version: 1,
            recent: Vec::new(),
            recent_metadata: BTreeMap::new(),
            layouts: BTreeMap::new(),
        }
    }
}

#[derive(Default)]
pub struct Settings(Mutex<Option<Data>>);

/// Returns the application's data directory. Test launches can use a precreated absolute
/// profile passed only to the native process. No data is created or changed here.
pub(crate) fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let Some(override_path) = std::env::var_os("CODE_WORKSPACE_PROFILE") else {
        return app.path().app_data_dir().map_err(|error| error.to_string());
    };
    let folder = PathBuf::from(override_path);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("settings_profile_invalid".into());
    }
    fs::canonicalize(&folder).map_err(|error| error.to_string())
}

/// Reads up to one MiB of settings. Version 1 layouts deserialize missing additions with defaults.
/// Invalid documents are backed up; future schemas remain untouched.
fn read(path: &Path) -> Result<Data, String> {
    let bytes = match fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Data::default()),
        Ok(meta) if meta.len() <= 1024 * 1024 => fs::read(path).map_err(|e| e.to_string())?,
        Ok(_) => return Err("settings_size_limit".into()),
        Err(e) => return Err(e.to_string()),
    };
    match serde_json::from_slice::<Data>(&bytes) {
        Ok(data) if data.version == 1 => Ok(data),
        Ok(_) => Err("settings_unsupported_version".into()),
        Err(_) => {
            let parent = path.parent().ok_or("settings_folder_unavailable")?;
            let mut preserved = tempfile::Builder::new()
                .prefix("workspace-invalid-")
                .suffix(".json")
                .tempfile_in(parent)
                .map_err(|e| e.to_string())?;
            preserved
                .write_all(&bytes)
                .and_then(|_| preserved.as_file().sync_all())
                .map_err(|e| e.to_string())?;
            preserved.keep().map_err(|e| e.to_string())?;
            Ok(Data::default())
        }
    }
}

/// Runs a serialized settings operation. Writes through a same-directory temporary file only
/// when the operation requests persistence. Returns the supplied value.
fn access<T>(app: &AppHandle, action: impl FnOnce(&mut Data) -> (T, bool)) -> Result<T, String> {
    let folder = data_dir(app)?;
    let path = folder.join("workspace-v1.json");
    let settings = app.state::<Settings>();
    let mut cache = settings.0.lock().expect("settings mutex");
    if cache.is_none() {
        *cache = Some(read(&path)?);
    }
    let mut updated = cache.as_ref().expect("loaded settings").clone();
    let (result, save) = action(&mut updated);
    if save {
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec(&updated).map_err(|e| e.to_string())?;
        let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
        file.write_all(&bytes)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        file.persist(path).map_err(|e| e.to_string())?;
        *cache = Some(updated);
    }
    Ok(result)
}

/// Returns at most twelve previously opened workspace paths. Does not inspect their files.
pub fn recent(app: &AppHandle) -> Result<Vec<String>, String> {
    access(app, |state| {
        (state.recent.iter().take(12).cloned().collect(), false)
    })
}

/// Reads recorded project metadata in pin and recency order, without touching project disks.
pub fn recent_projects(app: &AppHandle) -> Result<Vec<RecentProject>, String> {
    access(app, |state| {
        let mut entries: Vec<_> = state
            .recent
            .iter()
            .take(12)
            .map(|root| RecentProject {
                root: root.clone(),
                details: state.recent_metadata.get(root).cloned().unwrap_or_default(),
            })
            .collect();
        entries.sort_by_key(|entry| !entry.details.pinned);
        (entries, false)
    })
}

/// Pins a recorded root, keeping room for at least one unpinned project. Writes app settings.
pub fn pin_recent(app: &AppHandle, root: &str, pinned: bool) -> Result<(), String> {
    access(app, |state| {
        if !state.recent.iter().any(|entry| entry == root) {
            return (Err("recent_workspace_missing".into()), false);
        }
        let was_pinned = state
            .recent_metadata
            .get(root)
            .is_some_and(|value| value.pinned);
        if pinned
            && !was_pinned
            && state
                .recent_metadata
                .values()
                .filter(|value| value.pinned)
                .count()
                >= 11
        {
            return (Err("recent_pins_full".into()), false);
        }
        state
            .recent_metadata
            .entry(root.to_owned())
            .or_default()
            .pinned = pinned;
        (Ok(()), pinned != was_pinned)
    })?
}

/// Records a branch observed by Git for this project's root, writing only when the value changes.
pub fn update_recent_branch(
    app: &AppHandle,
    root: &str,
    branch: Option<String>,
) -> Result<(), String> {
    access(app, |state| {
        if !state.recent.iter().any(|entry| entry == root) {
            return ((), false);
        }
        let metadata = state.recent_metadata.entry(root.to_owned()).or_default();
        let changed = metadata.branch != branch;
        metadata.branch = branch;
        ((), changed)
    })
}

/// Records a newly selected canonical root and optionally removes an old recent entry.
pub fn remember(app: &AppHandle, root: String, remove: bool) -> Result<(), String> {
    access(app, |state| {
        state.recent.retain(|current| current != &root);
        if remove {
            state.layouts.remove(&root);
            state.recent_metadata.remove(&root);
        } else {
            let opened_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|time| time.as_secs());
            state
                .recent_metadata
                .entry(root.clone())
                .or_default()
                .opened_at = opened_at;
            state.recent.insert(0, root);
        }
        while state.recent.len() > 12 {
            // Prefer retaining pins and the project just opened. Only app metadata is removed.
            let index = state
                .recent
                .iter()
                .enumerate()
                .rev()
                .find(|(index, value)| {
                    *index != 0
                        && !state
                            .recent_metadata
                            .get(*value)
                            .is_some_and(|item| item.pinned)
                })
                .map_or(state.recent.len() - 1, |(index, _)| index);
            let expired = state.recent.remove(index);
            state.layouts.remove(&expired);
            state.recent_metadata.remove(&expired);
        }
        ((), true)
    })
}

/// Returns the saved layout for a canonical workspace root, or default layout on first use.
pub fn load_layout(app: &AppHandle, root: &str) -> Result<Layout, String> {
    access(app, |state| {
        (state.layouts.get(root).cloned().unwrap_or_default(), false)
    })
}

/// Validates paths and bounded UI fields, then saves this window's workspace layout.
pub fn write_layout(app: &AppHandle, root: String, mut layout: Layout) -> Result<(), String> {
    if !matches!(layout.appearance.as_str(), "light" | "dark" | "warm") {
        return Err("invalid_appearance".into());
    }
    if layout
        .theme_id
        .as_deref()
        .is_some_and(|value| !crate::appearance::selector(value))
    {
        return Err("invalid_appearance".into());
    }
    layout.bookmarks.truncate(60);
    layout.recent_files.truncate(32);
    layout
        .bookmarks
        .retain(|path| files::relative(path).is_ok());
    layout
        .recent_files
        .retain(|path| files::relative(path).is_ok());
    layout.sidebar = layout.sidebar.clamp(160.0, 460.0);
    layout.split_size = layout.split_size.clamp(0.2, 0.8);
    layout.history_ratio = layout.history_ratio.clamp(0.22, 0.65);
    if layout
        .git_repo
        .as_ref()
        .is_some_and(|id| !id.is_empty() && files::relative(id).is_err())
    {
        return Err("invalid_relative_path".into());
    }
    layout.tabs.truncate(24);
    layout.expanded.truncate(128);
    layout.tabs.retain(|tab| files::relative(&tab.path).is_ok());
    layout.expanded.retain(|path| files::relative(path).is_ok());
    access(app, |state| {
        if !state.recent.contains(&root) {
            return ((), false);
        }
        state.layouts.insert(root, layout);
        ((), true)
    })
}
