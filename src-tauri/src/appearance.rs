// Persist validated appearance and preferences in app data and transfer inert theme packages.
use crate::preview;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Cursor, Read, Write},
    path::Path,
    sync::Mutex,
};

const MAX_BOOK: u64 = 512 * 1024;
const MAX_THEME: u64 = 64 * 1024;
const MAX_PACKAGE: u64 = 22 * 1024 * 1024;
const BUILTINS: &[&str] = &[
    "system",
    "light",
    "dark",
    "warm",
    "nord",
    "catppuccin",
    "midnight",
];
const COLORS: &[&str] = &[
    "background",
    "panel",
    "editor",
    "text",
    "muted",
    "border",
    "accent",
    "accentHover",
    "selected",
    "warning",
    "success",
    "diffAdded",
    "diffRemoved",
    "diffInlineAdded",
    "diffInlineRemoved",
];
const REGIONS: &[&str] = &[
    "title", "tools", "files", "editor", "tabs", "git", "history", "details", "status", "divider",
    "overlay",
];
const SYNTAX: &[&str] = &[
    "keyword",
    "comment",
    "string",
    "number",
    "type",
    "function",
    "gutter",
    "line",
    "selection",
    "caret",
    "search",
    "blame",
    "indent",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Theme {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub base: String,
    pub tokens: BTreeMap<String, String>,
    pub regions: BTreeMap<String, Region>,
    pub wallpaper: Option<Wallpaper>,
    pub editor_wallpaper: Option<Wallpaper>,
    pub editor: Editor,
    pub density: String,
    pub ui_scale: f64,
    pub font_family: String,
}

impl Default for Theme {
    /// Returns defaults for a new theme draft, without allocating an asset or writing a file.
    fn default() -> Self {
        Self {
            schema_version: 1,
            id: String::new(),
            name: String::new(),
            base: "light".into(),
            tokens: BTreeMap::new(),
            regions: BTreeMap::new(),
            wallpaper: None,
            editor_wallpaper: None,
            editor: Editor::default(),
            density: "compact".into(),
            ui_scale: 1.0,
            font_family: String::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Region {
    pub background: Option<String>,
    pub opacity: Option<f64>,
    pub text: Option<String>,
    pub muted: Option<String>,
    pub border: Option<String>,
    pub accent: Option<String>,
    pub selected: Option<String>,
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub height: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Editor {
    pub font_family: String,
    pub font_size: f64,
    pub line_height: f64,
    pub scheme: String,
    pub colors: BTreeMap<String, String>,
}

impl Default for Editor {
    /// Returns inherited editor settings with dimensions for the standard editor.
    fn default() -> Self {
        Self {
            font_family: String::new(),
            font_size: 13.0,
            line_height: 1.45,
            scheme: "inherit".into(),
            colors: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Wallpaper {
    pub asset: String,
    pub enabled: bool,
    pub opacity: f64,
    pub size: String,
    pub position: String,
    pub brightness: f64,
    pub tint: String,
    pub tint_opacity: f64,
}

impl Default for Wallpaper {
    /// Returns neutral wallpaper positioning and opacity for a chosen image.
    fn default() -> Self {
        Self {
            asset: String::new(),
            enabled: true,
            opacity: 0.35,
            size: "cover".into(),
            position: "center".into(),
            brightness: 1.0,
            tint: "#000000".into(),
            tint_opacity: 0.0,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Behavior {
    pub default_theme: Option<String>,
    pub restore_tabs: bool,
    pub default_encoding: Option<String>,
    pub show_generated: bool,
    pub preview_images: bool,
    pub review_shortcut: bool,
    pub search_glob: String,
}

impl Default for Behavior {
    /// Keeps previously installed workbench behavior unless the user chooses a new preference.
    fn default() -> Self {
        Self {
            default_theme: None,
            restore_tabs: true,
            default_encoding: None,
            show_generated: false,
            preview_images: true,
            review_shortcut: true,
            search_glob: String::new(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Book {
    version: u32,
    themes: Vec<Theme>,
    pub behavior: Behavior,
}
impl Default for Book {
    /// Returns an empty user theme library and inherited preferences.
    fn default() -> Self {
        Self {
            version: 1,
            themes: Vec::new(),
            behavior: Behavior::default(),
        }
    }
}

#[derive(Serialize)]
pub struct View {
    book: Book,
    revision: String,
    warning: Option<&'static str>,
}

#[derive(Default)]
pub struct AppearanceStore(pub Mutex<()>);

/// Accepts a stable theme selector that is safe for project settings and lookups.
pub(crate) fn selector(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-_".contains(&byte))
}

/// Validates one CSS color as a literal RGB token.
fn color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Accepts normal font family names without CSS delimiters or arbitrary declarations.
fn font(value: &str) -> bool {
    value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || " ,-_".contains(c))
}

/// Compares bounded numeric values, including rejection of non-finite input.
fn bounded(value: f64, min: f64, max: f64) -> bool {
    (min..=max).contains(&value)
}

/// Collects the deduplicated immutable assets used by both wallpaper slots.
fn asset_keys(theme: &Theme) -> BTreeSet<&str> {
    [&theme.wallpaper, &theme.editor_wallpaper]
        .into_iter()
        .flatten()
        .map(|value| value.asset.as_str())
        .collect()
}

/// Checks all theme fields including schema, CSS allowlists, image identities and dimensions.
pub(crate) fn validate(theme: &Theme) -> Result<(), String> {
    if theme.schema_version != 1
        || !selector(&theme.id)
        || BUILTINS.contains(&theme.id.as_str())
        || theme.name.trim().is_empty()
        || theme.name.chars().count() > 64
        || theme.name.chars().any(char::is_control)
        || !BUILTINS.contains(&theme.base.as_str())
        || !matches!(theme.density.as_str(), "compact" | "normal" | "comfortable")
        || !bounded(theme.ui_scale, 0.85, 1.4)
        || !font(&theme.font_family)
        || theme
            .tokens
            .iter()
            .any(|(name, value)| !COLORS.contains(&name.as_str()) || !color(value))
    {
        return Err("theme_schema_invalid".into());
    }
    for (name, area) in &theme.regions {
        if !REGIONS.contains(&name.as_str())
            || [
                &area.background,
                &area.text,
                &area.muted,
                &area.border,
                &area.accent,
                &area.selected,
            ]
            .into_iter()
            .flatten()
            .any(|value| !color(value))
            || area.opacity.is_some_and(|n| !bounded(n, 0.0, 1.0))
            || area
                .font_family
                .as_deref()
                .is_some_and(|value| !font(value))
            || area.font_size.is_some_and(|n| !bounded(n, 9.0, 26.0))
            || area.height.is_some_and(|n| !bounded(n, 18.0, 64.0))
        {
            return Err("theme_schema_invalid".into());
        }
    }
    let editor = &theme.editor;
    if !font(&editor.font_family)
        || !bounded(editor.font_size, 9.0, 30.0)
        || !bounded(editor.line_height, 1.1, 2.4)
        || !matches!(
            editor.scheme.as_str(),
            "inherit" | "light" | "dark" | "warm" | "nord"
        )
        || editor
            .colors
            .iter()
            .any(|(name, value)| !SYNTAX.contains(&name.as_str()) || !color(value))
    {
        return Err("theme_schema_invalid".into());
    }
    for image in [&theme.wallpaper, &theme.editor_wallpaper]
        .into_iter()
        .flatten()
    {
        if !preview::valid_key(&image.asset)
            || !bounded(image.opacity, 0.0, 1.0)
            || !bounded(image.brightness, 0.35, 1.5)
            || !color(&image.tint)
            || !bounded(image.tint_opacity, 0.0, 1.0)
            || !matches!(
                image.size.as_str(),
                "cover" | "contain" | "stretch" | "tile"
            )
            || !matches!(
                image.position.as_str(),
                "center" | "top" | "bottom" | "left" | "right"
            )
        {
            return Err("theme_invalid_asset".into());
        }
    }
    Ok(())
}

/// Checks library limits and validates global preferences before an atomic write.
fn check_book(book: &Book) -> Result<(), String> {
    if book.version != 1
        || book.themes.len() > 24
        || book.behavior.search_glob.len() > 240
        || book.behavior.search_glob.chars().any(char::is_control)
        || book
            .behavior
            .default_encoding
            .as_deref()
            .is_some_and(|value| {
                ![
                    "UTF-8",
                    "GBK",
                    "GB18030",
                    "Big5",
                    "UTF-16LE",
                    "UTF-16BE",
                    "windows-1252",
                ]
                .contains(&value)
            })
    {
        return Err("theme_schema_invalid".into());
    }
    let mut ids = BTreeSet::new();
    for theme in &book.themes {
        validate(theme)?;
        if !ids.insert(theme.id.as_str()) {
            return Err("theme_schema_invalid".into());
        }
    }
    if book
        .behavior
        .default_theme
        .as_deref()
        .is_some_and(|value| !BUILTINS.contains(&value) && !ids.contains(value))
    {
        return Err("theme_schema_invalid".into());
    }
    Ok(())
}

/// Returns the bookmarked appearance data with a digest for concurrent savings and safe fallbacks.
pub fn read(folder: &Path) -> Result<View, String> {
    let path = folder.join("appearance-v1.json");
    if !path.exists() {
        return Ok(View {
            book: Book::default(),
            revision: crate::git::fingerprint(&[]),
            warning: None,
        });
    }
    let bytes = preview::read_limited(&path, MAX_BOOK)?;
    let revision = crate::git::fingerprint(&bytes);
    let parsed: Result<Book, _> = serde_json::from_slice(&bytes);
    match parsed {
        Ok(book) if check_book(&book).is_ok() => Ok(View {
            book,
            revision,
            warning: None,
        }),
        _ => Ok(View {
            book: Book::default(),
            revision,
            warning: Some("theme_preferences_invalid"),
        }),
    }
}

/// Persists one reviewed preference revision; malformed previous data is preserved before replacing it.
pub fn save(folder: &Path, expected: &str, book: Book) -> Result<View, String> {
    check_book(&book)?;
    let previous = read(folder)?;
    if previous.revision != expected {
        return Err("theme_settings_changed".into());
    }
    let folder = ensure_folder(folder)?;
    let path = folder.join("appearance-v1.json");
    if previous.warning.is_some() {
        let bytes = preview::read_limited(&path, MAX_BOOK)?;
        let mut copy = tempfile::Builder::new()
            .prefix("appearance-invalid-")
            .suffix(".json")
            .tempfile_in(&folder)
            .map_err(|_| "theme_storage_failed")?;
        copy.write_all(&bytes).map_err(|_| "theme_storage_failed")?;
        copy.keep().map_err(|_| "theme_storage_failed")?;
    }
    let bytes = serde_json::to_vec_pretty(&book).map_err(|_| "theme_storage_failed")?;
    atomic_file(&path, |file| {
        file.write_all(&bytes)
            .map_err(|_| "theme_storage_failed".to_owned())
    })?;
    Ok(View {
        book,
        revision: crate::git::fingerprint(&bytes),
        warning: None,
    })
}

/// Creates the application's user-data folder and returns its canonical path.
pub(crate) fn ensure_folder(folder: &Path) -> Result<std::path::PathBuf, String> {
    fs::create_dir_all(folder).map_err(|_| "theme_storage_failed")?;
    fs::canonicalize(folder).map_err(|_| "theme_storage_failed".into())
}

/// Atomically publishes one explicitly selected or application-owned file using the same directory.
pub(crate) fn atomic_file(
    path: &Path,
    write: impl FnOnce(&mut fs::File) -> Result<(), String>,
) -> Result<(), String> {
    let folder = path.parent().ok_or("theme_storage_failed")?;
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file() || meta.file_type().is_symlink())
    {
        return Err("theme_storage_failed".into());
    }
    let mut stage = tempfile::NamedTempFile::new_in(folder).map_err(|_| "theme_storage_failed")?;
    write(stage.as_file_mut())?;
    stage
        .as_file()
        .sync_all()
        .map_err(|_| "theme_storage_failed")?;
    stage.persist(path).map_err(|_| "theme_storage_failed")?;
    Ok(())
}

/// Exports a validated JSON theme or an archive with exactly the referenced managed raster assets.
pub fn export(folder: &Path, path: &Path, theme: &Theme) -> Result<(), String> {
    validate(theme)?;
    let manifest = serde_json::to_vec_pretty(theme).map_err(|_| "theme_storage_failed")?;
    match path
        .extension()
        .and_then(|v| v.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("json") => atomic_file(path, |file| {
            file.write_all(&manifest)
                .map_err(|_| "theme_storage_failed".to_owned())
        }),
        Some("codetheme") => {
            let assets = asset_keys(theme)
                .into_iter()
                .map(|key| preview::asset_bytes(folder, key).map(|bytes| (key, bytes)))
                .collect::<Result<Vec<_>, _>>()?;
            atomic_file(path, |file| {
                let mut zip = zip::ZipWriter::new(file);
                let opt = zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored);
                zip.start_file("theme.json", opt)
                    .map_err(|_| "theme_zip_invalid")?;
                zip.write_all(&manifest)
                    .map_err(|_| "theme_storage_failed")?;
                for (key, bytes) in &assets {
                    zip.start_file(format!("assets/{key}"), opt)
                        .map_err(|_| "theme_zip_invalid")?;
                    zip.write_all(bytes).map_err(|_| "theme_storage_failed")?;
                }
                zip.finish().map_err(|_| "theme_zip_invalid")?;
                Ok(())
            })
        }
        _ => Err("theme_zip_invalid".into()),
    }
}

/// Imports a bounded JSON or ZIP theme via an explicitly selected or authorized workspace file.
pub fn import(folder: &Path, path: &Path) -> Result<Theme, String> {
    match path
        .extension()
        .and_then(|v| v.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("json") => {
            let manifest = preview::read_limited(path, MAX_THEME)?;
            let theme: Theme =
                serde_json::from_slice(&manifest).map_err(|_| "theme_schema_invalid")?;
            validate(&theme)?;
            Ok(theme)
        }
        Some("codetheme") => import_zip(folder, &preview::read_limited(path, MAX_PACKAGE)?),
        _ => Err("theme_zip_invalid".into()),
    }
}

/// Accepts only the manifest and its referenced hash-named files; validates everything before copying.
fn import_zip(folder: &Path, bytes: &[u8]) -> Result<Theme, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "theme_zip_invalid")?;
    if !(1..=3).contains(&zip.len()) {
        return Err("theme_zip_invalid".into());
    }
    let mut manifest = None;
    let mut assets = Vec::new();
    let mut names = BTreeSet::new();
    for index in 0..zip.len() {
        let entry = zip.by_index(index).map_err(|_| "theme_zip_invalid")?;
        let name = entry.name().to_owned();
        if entry.enclosed_name().is_none()
            || !entry.is_file()
            || entry
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
            || !names.insert(name.clone())
        {
            return Err("theme_zip_invalid".into());
        }
        let limit = if name == "theme.json" {
            MAX_THEME
        } else if name.strip_prefix("assets/").is_some_and(preview::valid_key) {
            preview::IMAGE_LIMIT
        } else {
            return Err("theme_zip_invalid".into());
        };
        if entry.size() > limit {
            return Err("theme_zip_invalid".into());
        }
        let mut extracted = Vec::new();
        entry
            .take(limit + 1)
            .read_to_end(&mut extracted)
            .map_err(|_| "theme_zip_invalid")?;
        if extracted.len() as u64 > limit {
            return Err("theme_zip_invalid".into());
        }
        if name == "theme.json" {
            manifest = Some(extracted);
        } else {
            let expected = name.strip_prefix("assets/").ok_or("theme_zip_invalid")?;
            if preview::raster(&extracted)?.key != expected {
                return Err("theme_invalid_asset".into());
            }
            assets.push((expected.to_owned(), extracted));
        }
    }
    let theme: Theme = serde_json::from_slice(&manifest.ok_or("theme_zip_invalid")?)
        .map_err(|_| "theme_schema_invalid")?;
    validate(&theme)?;
    let actual = assets
        .iter()
        .map(|(name, _)| name.as_str())
        .collect::<BTreeSet<_>>();
    if actual != asset_keys(&theme) {
        return Err("theme_invalid_asset".into());
    }
    for (_, bytes) in assets {
        preview::keep_asset(folder, &bytes)?;
    }
    Ok(theme)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Proves a package round trip and rejection of an archive with an escaping entry.
    #[test]
    fn validates_theme_package_names_and_round_trip() {
        let folder = tempfile::tempdir().unwrap();
        let imported = tempfile::tempdir().unwrap();
        let mut image = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(3, 2)
            .write_to(&mut image, image::ImageFormat::Png)
            .unwrap();
        let bytes = image.into_inner();
        let asset = preview::keep_asset(folder.path(), &bytes).unwrap();
        let theme = Theme {
            id: "m5-theme".into(),
            wallpaper: Some(Wallpaper {
                asset: asset.clone(),
                ..Wallpaper::default()
            }),
            name: "本地主题".into(),
            ..Theme::default()
        };
        let package = folder.path().join("theme.codetheme");
        export(folder.path(), &package, &theme).unwrap();
        assert_eq!(import(imported.path(), &package).unwrap(), theme);
        assert_eq!(
            preview::asset_bytes(imported.path(), &asset).unwrap(),
            bytes
        );
        let json = folder.path().join("theme.json");
        export(folder.path(), &json, &theme).unwrap();
        assert_eq!(import(imported.path(), &json).unwrap(), theme);
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        archive
            .start_file("../outside", zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(b"blocked").unwrap();
        assert!(import_zip(folder.path(), &archive.finish().unwrap().into_inner()).is_err());
    }
}
