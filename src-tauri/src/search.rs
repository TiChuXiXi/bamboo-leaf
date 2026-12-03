// Search within the selected workspace and stream relative file/line results to its caller.
use crate::{files, local_tools};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::VecDeque,
    fs,
    os::windows::fs::MetadataExt,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const LIMIT: usize = 400;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub id: u32,
    text: String,
    mode: String,
    directory: String,
    encoding: Option<String>,
    regex: bool,
    case_sensitive: bool,
    word: bool,
    include_ignored: bool,
    glob: String,
}

#[derive(Serialize)]
pub struct Hit {
    path: String,
    line: Option<usize>,
    column: Option<usize>,
    end: Option<usize>,
    snippet: String,
}

/// Converts a ripgrep match to a scoped normalized path and UTF-16 offsets. Performs no I/O.
fn parse_hit(line: &[u8], prefix: &str) -> Option<Hit> {
    let json: Value = serde_json::from_slice(line).ok()?;
    if json["type"] != "match" {
        return None;
    }
    let data = &json["data"];
    let filename = data["path"]["text"].as_str()?.replace('\\', "/");
    let filename = filename.trim_start_matches("./");
    let path = if prefix.is_empty() {
        filename.to_owned()
    } else {
        format!("{prefix}/{filename}")
    };
    files::relative(&path).ok()?;
    let line = data["line_number"].as_u64()? as usize;
    let text = data["lines"]["text"].as_str()?;
    let matches = data["submatches"].as_array()?.first()?;
    let start = matches["start"].as_u64()? as usize;
    let end = matches["end"].as_u64()? as usize;
    let column = text.get(..start)?.encode_utf16().count();
    let end = text.get(..end)?.encode_utf16().count();
    let snippet = text
        .trim_end_matches(['\r', '\n'])
        .chars()
        .take(320)
        .collect();
    Some(Hit {
        path,
        line: Some(line),
        column: Some(column),
        end: Some(end),
        snippet,
    })
}

/// Consumes a string as a character subsequence, returning whether all wanted characters occur.
fn fuzzy(path: &str, wanted: &str) -> bool {
    let mut rest = path.chars();
    wanted
        .chars()
        .all(|expected| rest.any(|current| current == expected))
}

/// Enumerates a bounded set of directories and sends fuzzy filename matches. Reparse points
/// and common generated folders are skipped unless the user enables generated content.
fn search_names(
    root: &Path,
    query: &Query,
    cancel: &AtomicBool,
    channel: &Channel<Hit>,
) -> Result<bool, String> {
    let mut pending = VecDeque::from([query.directory.clone()]);
    let wanted = query.text.to_lowercase();
    let mut inspected = 0;
    let mut sent = 0;
    let deadline = Instant::now() + Duration::from_secs(15);
    while let Some(folder) = pending.pop_front() {
        let real = files::existing(root, &folder)?;
        for item in fs::read_dir(real).map_err(|e| format!("folder_read_failed: {e}"))? {
            if cancel.load(Ordering::Relaxed) {
                return Err("search_cancelled".into());
            }
            inspected += 1;
            if inspected > 25_000 || Instant::now() >= deadline {
                return Ok(true);
            }
            let Ok(item) = item else { continue };
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            let path = if folder.is_empty() {
                name.clone()
            } else {
                format!("{folder}/{name}")
            };
            if files::relative(&path).is_err() {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(item.path()) else {
                continue;
            };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
            if meta.is_dir() {
                if query.include_ignored
                    || !["dist", "target", "build", "node_modules", ".gradle"]
                        .iter()
                        .any(|skip| name.eq_ignore_ascii_case(skip))
                {
                    pending.push_back(path);
                }
            } else if meta.is_file() && fuzzy(&path.to_lowercase(), &wanted) {
                if sent >= LIMIT {
                    return Ok(true);
                }
                channel
                    .send(Hit {
                        path,
                        line: None,
                        column: None,
                        end: None,
                        snippet: String::new(),
                    })
                    .map_err(|_| "search_cancelled")?;
                sent += 1;
            }
        }
    }
    Ok(false)
}

/// Streams a scoped filename or text query to channel. Returns whether a limit interrupted it.
/// Uses fixed ripgrep switches and shell-free arguments.
pub fn run(
    root: &Path,
    query: &Query,
    cancel: &AtomicBool,
    channel: &Channel<Hit>,
) -> Result<bool, String> {
    if query.text.is_empty()
        || query.text.len() > 512
        || query.text.contains('\0')
        || query.glob.len() > 256
        || query.glob.contains('\0')
    {
        return Err("invalid_search".into());
    }
    if query.mode == "name" {
        return search_names(root, query, cancel, channel);
    }
    if query.mode != "text" {
        return Err("invalid_search".into());
    }
    let directory = files::existing(root, &query.directory)?;
    let mut args = vec![
        "--no-config",
        "--json",
        "--no-follow",
        "--no-require-git",
        "--glob",
        "!.git",
        "--max-columns",
        "8192",
    ];
    if !query.regex {
        args.push("--fixed-strings");
    }
    if query.case_sensitive {
        args.push("--case-sensitive");
    } else {
        args.push("--ignore-case");
    }
    if query.word {
        args.push("--word-regexp");
    }
    if query.include_ignored {
        args.extend(["--no-ignore", "--hidden"]);
    }
    if let Some(encoding) = query.encoding.as_deref() {
        if encoding_rs::Encoding::for_label(encoding.as_bytes()).is_none() {
            return Err("unsupported_encoding".into());
        }
        args.extend(["--encoding", encoding]);
    }
    if !query.glob.is_empty() {
        args.extend(["--glob", &query.glob]);
    }
    args.extend(["-e", &query.text, "--", "."]);
    let mut count = 0;
    local_tools::stream_rg(&directory, &args, cancel, |line| {
        if let Some(hit) = parse_hit(line, &query.directory) {
            if count >= LIMIT || channel.send(hit).is_err() {
                return false;
            }
            count += 1;
        }
        true
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Verifies UTF-16 offsets for a Chinese match after an astral character and a path prefix.
    #[test]
    fn maps_search_positions() {
        let json = r#"{"type":"match","data":{"path":{"text":".\\文件.txt"},"line_number":2,"lines":{"text":"😀中文\r\n"},"submatches":[{"start":4,"end":10}]}}"#;
        let hit = parse_hit(json.as_bytes(), "目录").unwrap();
        assert_eq!(hit.path, "目录/文件.txt");
        assert_eq!((hit.line, hit.column, hit.end), (Some(2), Some(2), Some(4)));
    }
}
