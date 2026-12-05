// Store bounded crash-recovery buffers separately from normal layout and diagnostic data.
use crate::{files, settings};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::PathBuf};
use tauri::AppHandle;

// Allow a full editable document even when JSON has to escape each source byte.
const MAX_DRAFT_BYTES: usize = 32 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
pub struct Draft {
    pub path: String,
    pub version: String,
    pub text: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: String,
}

/// Returns the application-owned recovery filename for the canonical root. Does not write data.
fn location(app: &AppHandle, root: &str) -> Result<PathBuf, String> {
    use std::fmt::Write as _;
    let mut key = String::with_capacity(64);
    for byte in Sha256::digest(root.as_bytes()) {
        write!(&mut key, "{byte:02x}").expect("writing into a String is infallible");
    }
    Ok(settings::data_dir(app)?
        .join("recovery-v1")
        .join(key + ".json"))
}

/// Returns previously recorded recovery buffers for root. Never edits application or project data.
pub fn load(app: &AppHandle, root: &str) -> Result<Vec<Draft>, String> {
    let path = location(app, root)?;
    let metadata = match fs::metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        other => other.map_err(|e| e.to_string())?,
    };
    if metadata.len() > MAX_DRAFT_BYTES as u64 {
        return Err("recovery_size_limit".into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DRAFT_BYTES {
        return Err("recovery_size_limit".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "recovery_unreadable".into())
}

/// Writes the latest versioned buffers to application-owned recovery data. Empty input
/// removes the previous recovery file. The selected project is never modified.
pub fn store(app: &AppHandle, root: &str, drafts: Vec<Draft>) -> Result<(), String> {
    let path = location(app, root)?;
    if drafts.is_empty() {
        return match fs::remove_file(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other.map_err(|e| e.to_string()),
        };
    }
    if drafts.len() > 24
        || drafts.iter().any(|draft| {
            files::relative(&draft.path).is_err()
                || draft.version.len() != 64
                || !draft.version.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    {
        return Err("invalid_recovery_buffer".into());
    }
    let bytes = serde_json::to_vec(&drafts).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DRAFT_BYTES {
        return Err("recovery_size_limit".into());
    }
    let dir = path.parent().ok_or("recovery_folder_unavailable")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
