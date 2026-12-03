// Provide bounded, workspace-scoped Windows file reads, listings, and writes.
use crate::encoding::{self, Document};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, MoveFileW, ReplaceFileW,
};

pub const MAX_DOCUMENT: usize = 5 * 1024 * 1024;
const PREVIEW: usize = 256 * 1024;
const MAX_TREE_ENTRIES: usize = 20_000;
const PAGE: usize = 256;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    kind: &'static str,
}

#[derive(Serialize)]
pub struct TreePage {
    entries: Vec<Entry>,
    more: bool,
    limited: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenDocument {
    #[serde(flatten)]
    pub document: Document,
    pub version: String,
    pub read_only: bool,
    pub preview: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveInput {
    pub name: String,
    pub version: String,
    pub text: String,
    pub read_encoding: Option<String>,
    pub encoding: Option<String>,
    pub eol: Option<String>,
    pub bom: Option<bool>,
    pub new_file: Option<String>,
}

/// Validates a renderer path and returns its Windows-relative representation. Rejects
/// aliases, alternate data streams and Git metadata without accessing disk.
pub fn relative(name: &str) -> Result<PathBuf, String> {
    if name.len() > 4096 || name.is_empty() {
        return Err("invalid_relative_path".into());
    }
    let mut result = PathBuf::new();
    for part in name.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.eq_ignore_ascii_case(".git")
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
        {
            return Err("invalid_relative_path".into());
        }
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        }) {
            return Err("invalid_relative_path".into());
        }
        result.push(part);
    }
    Ok(result)
}

/// Resolves an existing relative path (empty for the root). Checks each segment for
/// reparse points and confirms the final canonical path remains in the selected project.
pub fn existing(root: &Path, name: &str) -> Result<PathBuf, String> {
    if fs::canonicalize(root).ok().as_deref() != Some(root) {
        return Err("folder_identity_changed".into());
    }
    let mut path = root.to_owned();
    if name.is_empty() {
        return Ok(path);
    }
    for part in relative(name)?.components() {
        path.push(part.as_os_str());
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("file_unavailable: {e}"))?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("linked_path".into());
        }
    }
    let real = fs::canonicalize(path).map_err(|e| format!("file_unavailable: {e}"))?;
    if real == root || !real.starts_with(root) {
        return Err("path_outside_workspace".into());
    }
    Ok(real)
}

/// Returns the checked destination under an existing parent. Does not create the destination.
fn destination(root: &Path, name: &str) -> Result<PathBuf, String> {
    relative(name)?;
    let (parent, leaf) = name.rsplit_once('/').unwrap_or(("", name));
    Ok(existing(root, parent)?.join(leaf))
}

/// Lists a sorted page of one directory. Hides generated folders by default and never follows links.
pub fn list(
    root: &Path,
    name: &str,
    offset: usize,
    show_generated: bool,
) -> Result<TreePage, String> {
    let path = existing(root, name)?;
    let mut entries = Vec::new();
    let mut limited = false;
    for (index, item) in fs::read_dir(path)
        .map_err(|e| format!("folder_read_failed: {e}"))?
        .enumerate()
    {
        if index >= MAX_TREE_ENTRIES {
            limited = true;
            break;
        }
        let item = item.map_err(|e| format!("folder_read_failed: {e}"))?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if relative(&name).is_err() {
            continue;
        }
        let kind = item
            .file_type()
            .map_err(|e| format!("file_unavailable: {e}"))?;
        if kind.is_dir()
            && !show_generated
            && [
                "node_modules",
                "target",
                "dist",
                "build",
                ".gradle",
                ".pnpm",
            ]
            .iter()
            .any(|folder| name.eq_ignore_ascii_case(folder))
        {
            continue;
        }
        let kind = if kind.is_symlink() {
            "link"
        } else if kind.is_dir() {
            "directory"
        } else {
            "file"
        };
        entries.push(Entry { name, kind });
    }
    entries.sort_by_cached_key(|item| {
        (
            item.kind != "directory",
            item.name.to_lowercase(),
            item.name.clone(),
        )
    });
    let more = offset.saturating_add(PAGE) < entries.len();
    Ok(TreePage {
        entries: entries.into_iter().skip(offset).take(PAGE).collect(),
        more,
        limited,
    })
}

/// Opens a regular scoped file and checks the opened handle against the expected final path.
/// When lock_writes is true an external writer cannot open a concurrent write handle.
fn open(root: &Path, name: &str, lock_writes: bool) -> Result<(PathBuf, File), String> {
    relative(name)?;
    let path = existing(root, name)?;
    let mut options = OpenOptions::new();
    options.read(true);
    if lock_writes {
        options.share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE);
    }
    let file = options
        .open(&path)
        .map_err(|e| format!("file_open_failed: {e}"))?;
    if crate::workspace::final_path(&file)? != path
        || !file.metadata().map_err(|e| e.to_string())?.is_file()
    {
        return Err("regular_file_required".into());
    }
    Ok((path, file))
}

/// Reads up to limit plus one byte from file and returns the bounded buffer, advancing its cursor.
fn bytes(file: &File, limit: usize) -> Result<Vec<u8>, String> {
    let mut result = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut result)
        .map_err(|e| format!("file_read_failed: {e}"))?;
    Ok(result)
}

/// Returns a content fingerprint for the disk version. Performs no I/O.
fn version(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(&mut hex, "{byte:02x}").expect("writing into a String is infallible");
    }
    hex
}

/// Opens a scoped document with optional reinterpretation. Oversize files return a read-only
/// prefix trimmed to a valid character boundary. Reads disk without mutating it.
pub fn read(root: &Path, name: &str, requested: Option<&str>) -> Result<OpenDocument, String> {
    let (_, file) = open(root, name, false)?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    let mut data = bytes(
        &file,
        if meta.len() > MAX_DOCUMENT as u64 {
            PREVIEW
        } else {
            MAX_DOCUMENT
        },
    )?;
    let preview = data.len() > MAX_DOCUMENT || meta.len() > MAX_DOCUMENT as u64;
    let is_read_only = preview || meta.permissions().readonly();
    let document = if preview {
        data.truncate(PREVIEW);
        // A byte-limited preview may stop in a multibyte character or UTF-16 surrogate pair.
        (0..=4)
            .find_map(|trim| {
                encoding::decode_with(&data[..data.len().saturating_sub(trim)], requested).ok()
            })
            .ok_or("unsupported_preview")?
    } else {
        encoding::decode_with(&data, requested)?
    };
    Ok(OpenDocument {
        document,
        version: version(&data),
        read_only: is_read_only,
        preview,
    })
}

/// Converts a checked native path to a NUL-terminated UTF-16 buffer for Windows APIs.
pub fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

/// Applies a requested newline convention, or preserves the convention of the original
/// document. Returns an error if edited mixed lines require an explicit choice.
fn edited_text(text: &str, eol: &str) -> Result<String, String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    match eol {
        "CRLF" => Ok(normalized.replace('\n', "\r\n")),
        "CR" => Ok(normalized.replace('\n', "\r")),
        "LF" | "none" => Ok(normalized),
        "mixed" => Err("mixed_eol_requires_choice".into()),
        _ => Err("invalid_eol".into()),
    }
}

/// Stages validated bytes on the target volume. Returns the flushed temporary file.
fn staged(path: &Path, data: &[u8]) -> Result<tempfile::NamedTempFile, String> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("invalid_relative_path")?)
        .map_err(|e| format!("write_failed: {e}"))?;
    file.write_all(data)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| format!("write_failed: {e}"))?;
    if crate::workspace::final_path(file.as_file())?.parent() != path.parent() {
        return Err("path_outside_workspace".into());
    }
    Ok(file)
}

/// Saves a versioned buffer, or writes it to a new path without replacing a destination.
/// Invalid encodings and version conflicts leave the original bytes untouched.
pub fn save(root: &Path, input: SaveInput) -> Result<OpenDocument, String> {
    if input.text.len() > MAX_DOCUMENT {
        return Err("document_size_limit".into());
    }
    if let Some(name) = input.new_file.as_deref() {
        let label = input
            .encoding
            .as_deref()
            .or(input.read_encoding.as_deref())
            .unwrap_or("UTF-8");
        let text = edited_text(&input.text, input.eol.as_deref().unwrap_or("LF"))?;
        let data = encoding::encode(&text, label, input.bom.unwrap_or(false))?;
        if data.len() > MAX_DOCUMENT {
            return Err("document_size_limit".into());
        }
        let document = encoding::decode_with(&data, Some(label))?;
        let target = destination(root, name)?;
        let temporary = staged(&target, &data)?;
        temporary
            .persist_noclobber(target)
            .map_err(|e| format!("write_failed: {e}"))?;
        return Ok(OpenDocument {
            document,
            version: version(&data),
            read_only: false,
            preview: false,
        });
    }
    let (path, file) = open(root, &input.name, true)?;
    let original = bytes(&file, MAX_DOCUMENT)?;
    if original.len() > MAX_DOCUMENT {
        return Err("document_size_limit".into());
    }
    if version(&original) != input.version {
        return Err("version_conflict".into());
    }
    let base = encoding::decode_with(&original, input.read_encoding.as_deref())?;
    let eol = input.eol.as_deref().unwrap_or(base.eol);
    let label = input.encoding.as_deref().unwrap_or(base.encoding);
    let bom = input.bom.unwrap_or(base.bom);
    let same_text = base.text.replace("\r\n", "\n").replace('\r', "\n") == input.text;
    let encoded =
        if same_text && input.encoding.is_none() && input.bom.is_none() && input.eol.is_none() {
            original
        } else {
            encoding::encode(&edited_text(&input.text, eol)?, label, bom)?
        };
    if encoded.len() > MAX_DOCUMENT {
        return Err("document_size_limit".into());
    }
    // Validate the exact bytes before attempting a replacement.
    let document = encoding::decode_with(&encoded, Some(label))?;
    let version = version(&encoded);
    let read_only = file
        .metadata()
        .map_err(|e| e.to_string())?
        .permissions()
        .readonly();
    if version != input.version {
        if read_only {
            return Err("read_only_document".into());
        }
        let temporary = staged(&path, &encoded)?;
        // Reopen the pathname after staging to detect replacement or rename of the original handle.
        let (_, current) = open(root, &input.name, true)?;
        if crate::workspace::final_path(&file)? != path
            || self::version(&bytes(&current, MAX_DOCUMENT)?) != input.version
        {
            return Err("version_conflict".into());
        }
        if crate::workspace::final_path(temporary.as_file())?.parent() != path.parent() {
            return Err("path_outside_workspace".into());
        }
        let backup = tempfile::NamedTempFile::new_in(path.parent().ok_or("invalid_relative_path")?)
            .map_err(|e| format!("write_failed: {e}"))?;
        let backup_path = backup.path().to_owned();
        backup.close().map_err(|e| format!("write_failed: {e}"))?;
        let temporary = temporary.into_temp_path();
        let replaced = unsafe {
            ReplaceFileW(
                wide(&path).as_ptr(),
                wide(&temporary).as_ptr(),
                wide(&backup_path).as_ptr(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        };
        if replaced == 0 {
            let error = std::io::Error::last_os_error();
            if backup_path.exists()
                && unsafe { MoveFileW(wide(&backup_path).as_ptr(), wide(&path).as_ptr()) } == 0
            {
                // Keep the backup if Windows moved the old file but restoration failed.
                return Err(format!("write_failed_backup: {}", backup_path.display()));
            }
            return Err(format!("write_failed: {error}"));
        }
        let _ = fs::remove_file(backup_path);
    }
    Ok(OpenDocument {
        document,
        version,
        read_only,
        preview: false,
    })
}

/// Requests a Windows recycle operation for one scoped path. The Shell shows an additional
/// confirmation if this volume cannot recycle it. Returns an error on cancellation.
fn recycle(root: &Path, name: &str, owner: usize) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::{
        FO_DELETE, FOF_ALLOWUNDO, FOF_WANTNUKEWARNING, SHFILEOPSTRUCTW, SHFileOperationW,
    };
    relative(name)?;
    let source = existing(root, name)?;
    let scope = crate::workspace::display_path(&source);
    if scope.starts_with(r"\\") || scope.encode_utf16().count() > 258 {
        return Err("recycle_path_not_supported".into());
    }
    let mut source = wide(Path::new(&scope));
    // The Shell expects a list of absolute names terminated by two NUL code units.
    source.push(0);
    let mut operation = SHFILEOPSTRUCTW {
        hwnd: owner as _,
        wFunc: FO_DELETE,
        pFrom: source.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_WANTNUKEWARNING) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    let result = unsafe { SHFileOperationW(&mut operation) };
    if operation.fAnyOperationsAborted != 0 {
        return Err("file_operation_cancelled".into());
    }
    if result != 0 {
        return Err(format!("recycle_failed: {result}"));
    }
    Ok(())
}

/// Applies a named filesystem operation under root and returns success only after the OS confirms it.
/// Create, move and copy never overwrite a destination. Copy is limited to regular files.
pub fn change(
    root: &Path,
    action: &str,
    name: &str,
    target: Option<&str>,
    owner: usize,
) -> Result<(), String> {
    match action {
        "delete" => return recycle(root, name, owner),
        "file" => OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination(root, name)?)
            .map(|_| ()),
        "directory" => fs::create_dir(destination(root, name)?),
        "move" => {
            relative(name)?;
            let source = existing(root, name)?;
            let target = destination(root, target.ok_or("destination_required")?)?;
            if unsafe { MoveFileW(wide(&source).as_ptr(), wide(&target).as_ptr()) } != 0 {
                Ok(())
            } else {
                Err(std::io::Error::last_os_error())
            }
        }
        "copy" => {
            let (_, mut file) = open(root, name, false)?;
            let target = destination(root, target.ok_or("destination_required")?)?;
            let mut temporary =
                tempfile::NamedTempFile::new_in(target.parent().ok_or("invalid_relative_path")?)
                    .map_err(|e| format!("write_failed: {e}"))?;
            std::io::copy(&mut file, &mut temporary).map_err(|e| format!("write_failed: {e}"))?;
            temporary
                .persist_noclobber(target)
                .map(|_| ())
                .map_err(|e| e.error)
        }
        _ => return Err("invalid_file_operation".into()),
    }
    .map_err(|e| format!("file_operation_failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Verifies paged listings and create/copy/move behavior using a fresh Unicode directory.
    #[test]
    fn pages_and_changes_only_scoped_paths() {
        let folder = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(folder.path()).unwrap();
        change(&root, "directory", "项目", None, 0).unwrap();
        change(&root, "file", "项目/示例.txt", None, 0).unwrap();
        assert!(change(&root, "file", "项目/示例.txt", None, 0).is_err());
        change(&root, "copy", "项目/示例.txt", Some("项目/副本.txt"), 0).unwrap();
        change(&root, "move", "项目/副本.txt", Some("移动.txt"), 0).unwrap();
        assert!(read(&root, "移动.txt", None).is_ok());
        assert!(change(&root, "move", "移动.txt", Some("项目/示例.txt"), 0).is_err());
        for index in 0..270 {
            fs::write(root.join(format!("项目/{index:04}.txt")), []).unwrap();
        }
        let first = list(&root, "项目", 0, false).unwrap();
        let second = list(&root, "项目", first.entries.len(), false).unwrap();
        assert!(first.more);
        assert_eq!(first.entries.len() + second.entries.len(), 271);
        assert!(list(&root, "..", 0, false).is_err());
    }

    /// Checks scoped GBK saves, unchanged bytes, version conflicts and strict UTF-16 output.
    /// Creates temporary fixtures and leaves user directories untouched.
    #[test]
    fn saves_only_the_read_version_and_keeps_encoding() {
        let folder = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(folder.path()).unwrap();
        let original = encoding::encode("中文\r\n", "GBK", false).unwrap();
        fs::create_dir(root.join("目录")).unwrap();
        let path = root.join("目录/正文.txt");
        fs::write(&path, &original).unwrap();
        let read = read(&root, "目录/正文.txt", Some("GBK")).unwrap();
        let input = |text: &str, version: &str| SaveInput {
            name: "目录/正文.txt".into(),
            version: version.into(),
            text: text.into(),
            read_encoding: Some("GBK".into()),
            encoding: None,
            eol: None,
            bom: None,
            new_file: None,
        };
        save(&root, input("中文\n", &read.version)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);
        save(&root, input("中文内容\n", &read.version)).unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            encoding::encode("中文内容\r\n", "GBK", false).unwrap()
        );
        assert_eq!(
            save(&root, input("不可覆盖", &read.version)).err().unwrap(),
            "version_conflict"
        );
        assert!(relative("../escape").is_err() && relative("dir/a.txt:stream").is_err());
        let utf16 = encoding::encode("中文😃\r\n", "UTF-16BE", true).unwrap();
        assert_eq!(
            encoding::decode_with(&utf16, None).unwrap().text,
            "中文😃\r\n"
        );
    }
}
