// Decode bounded local raster images and render Markdown with an inert output allowlist.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use serde::Serialize;
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};

pub(crate) const IMAGE_LIMIT: u64 = 10 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePreview {
    pub url: String,
    pub width: u32,
    pub height: u32,
}

pub(crate) struct Raster {
    pub key: String,
    mime: &'static str,
    width: u32,
    height: u32,
}

/// Reads a regular file using an explicit limit and confirms the actual opened file identity.
pub(crate) fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    read_bounded(path, limit, None)
}

/// Reads a regular file within an expected identity when the caller already checked the project scope.
pub(crate) fn read_scoped(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    read_bounded(path, limit, Some(path))
}

/// Reads bytes only after validating the opened handle, and performs no writes.
fn read_bounded(path: &Path, limit: u64, checked: Option<&Path>) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "preview_file_unavailable")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > limit {
        return Err("preview_size_or_type".into());
    }
    let identity = fs::canonicalize(path).map_err(|_| "preview_file_unavailable")?;
    let file = fs::File::open(path).map_err(|_| "preview_file_unavailable")?;
    // Confirm both the path previously checked by the caller and the identity of the opened handle.
    if checked.is_some_and(|expected| expected != identity)
        || crate::workspace::final_path(&file)? != identity
        || !file
            .metadata()
            .map_err(|_| "preview_file_unavailable")?
            .is_file()
    {
        return Err("preview_file_unavailable".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "preview_file_unavailable")?;
    if bytes.len() as u64 > limit {
        return Err("preview_size_or_type".into());
    }
    Ok(bytes)
}

/// Rejects animated container variants before the WebView can decode multiple frames.
fn static_image(bytes: &[u8], format: ImageFormat) -> bool {
    match format {
        ImageFormat::WebP => {
            // WebP animation is announced by the animation bit of its mandatory VP8X header.
            !(bytes.get(12..16) == Some(b"VP8X") && bytes.get(20).is_some_and(|flag| flag & 2 != 0))
        }
        ImageFormat::Png => {
            let mut chunk = 8;
            while let Some(header) = bytes.get(chunk..chunk + 8) {
                let length =
                    u32::from_be_bytes(header[..4].try_into().expect("chunk header")) as usize;
                if &header[4..8] == b"acTL" {
                    return false;
                }
                if &header[4..8] == b"IEND" {
                    return true;
                }
                // Every PNG chunk includes length, type and trailing CRC in addition to its payload.
                let Some(next) = chunk
                    .checked_add(length)
                    .and_then(|end| end.checked_add(12))
                else {
                    return false;
                };
                if next > bytes.len() {
                    return false;
                }
                chunk = next;
            }
            false
        }
        _ => true,
    }
}

/// Verifies dimensions and decodability before bytes can enter managed assets or the renderer.
pub(crate) fn raster(bytes: &[u8]) -> Result<Raster, String> {
    if bytes.len() as u64 > IMAGE_LIMIT {
        return Err("preview_size_or_type".into());
    }
    let format = image::guess_format(bytes).map_err(|_| "preview_image_format")?;
    let (kind, mime) = match format {
        ImageFormat::Png => ("png", "image/png"),
        ImageFormat::Jpeg => ("jpg", "image/jpeg"),
        ImageFormat::WebP => ("webp", "image/webp"),
        _ => return Err("preview_image_format".into()),
    };
    if !static_image(bytes, format) {
        return Err("preview_image_format".into());
    }
    let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| "preview_image_format")?;
    if width == 0
        || height == 0
        || width > 4096
        || height > 4096
        || u64::from(width) * u64::from(height) > 8_500_000
    {
        return Err("preview_image_dimensions".into());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(|_| "preview_image_format")?;
    Ok(Raster {
        key: format!("{}.{kind}", crate::git::fingerprint(bytes)),
        mime,
        width,
        height,
    })
}

/// Returns a validated relative asset identity. Arbitrary paths never become asset references.
pub(crate) fn valid_key(key: &str) -> bool {
    key.split_once('.').is_some_and(|(hash, ext)| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
            && matches!(ext, "png" | "jpg" | "webp")
    })
}

/// Reads a verified asset from the managed folder, returning its bytes for package export.
pub(crate) fn asset_bytes(folder: &Path, key: &str) -> Result<Vec<u8>, String> {
    verified_asset(folder, key).map(|(bytes, _)| bytes)
}

/// Returns image data for the verified asset and uses the dimensions from that validation pass.
pub(crate) fn asset_preview(folder: &Path, key: &str) -> Result<ImagePreview, String> {
    let (bytes, model) = verified_asset(folder, key)?;
    Ok(encode_image(&bytes, model))
}

/// Reads a scoped asset, ensuring the actual decoded content matches the requested identity.
fn verified_asset(folder: &Path, key: &str) -> Result<(Vec<u8>, Raster), String> {
    if !valid_key(key) {
        return Err("theme_invalid_asset".into());
    }
    let folder = checked_assets(folder, false)?;
    let bytes = read_scoped(&folder.join(key), IMAGE_LIMIT)?;
    let model = raster(&bytes)?;
    if model.key != key {
        return Err("theme_invalid_asset".into());
    }
    Ok((bytes, model))
}

/// Returns the managed asset directory only if its real location is under app data.
fn checked_assets(folder: &Path, create: bool) -> Result<PathBuf, String> {
    let target = folder.join("theme-assets-v1");
    if create {
        fs::create_dir_all(&target).map_err(|_| "theme_asset_unavailable")?;
    }
    let base = fs::canonicalize(folder).map_err(|_| "theme_asset_unavailable")?;
    let actual = fs::canonicalize(&target).map_err(|_| "theme_asset_unavailable")?;
    if actual != base.join("theme-assets-v1") {
        return Err("theme_invalid_asset".into());
    }
    Ok(actual)
}

/// Stores validated bytes under their hash without replacing a different existing file.
pub(crate) fn keep_asset(folder: &Path, bytes: &[u8]) -> Result<String, String> {
    let model = raster(bytes)?;
    let rooted = checked_assets(folder, true)?;
    let target = rooted.join(&model.key);
    if target.exists() {
        asset_bytes(folder, &model.key)?;
        return Ok(model.key);
    }
    let mut temp =
        tempfile::NamedTempFile::new_in(rooted).map_err(|_| "theme_asset_unavailable")?;
    temp.write_all(bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "theme_asset_unavailable")?;
    if temp.persist_noclobber(target).is_err() {
        asset_bytes(folder, &model.key)?;
    }
    Ok(model.key)
}

/// Converts already bounded bytes to a local data image, without a file or network URL.
pub(crate) fn image_preview(bytes: &[u8]) -> Result<ImagePreview, String> {
    Ok(encode_image(bytes, raster(bytes)?))
}

/// Encodes validated bytes for the renderer without opening a file or making a request.
fn encode_image(bytes: &[u8], model: Raster) -> ImagePreview {
    ImagePreview {
        url: format!("data:{};base64,{}", model.mime, STANDARD.encode(bytes)),
        width: model.width,
        height: model.height,
    }
}

/// Renders native Markdown structure while leaving raw HTML, images and link targets inactive.
pub fn markdown(source: &str) -> Result<String, String> {
    if source.len() > 512 * 1024 {
        return Err("preview_size_or_type".into());
    }
    let parser = Parser::new_ext(
        source,
        Options::ENABLE_TABLES
            | Options::ENABLE_STRIKETHROUGH
            | Options::ENABLE_TASKLISTS
            | Options::ENABLE_FOOTNOTES,
    );
    let safe = parser.map(|event| match event {
        Event::Html(text) | Event::InlineHtml(text) => Event::Text(text),
        // A document may display a label, but its destination cannot make the WebView fetch or navigate.
        Event::Start(Tag::Link { .. } | Tag::Image { .. }) => Event::Start(Tag::Emphasis),
        Event::End(TagEnd::Link | TagEnd::Image) => Event::End(TagEnd::Emphasis),
        event => event,
    });
    let mut output = String::new();
    pulldown_cmark::html::push_html(&mut output, safe);
    if output.len() > 3 * 1024 * 1024 {
        return Err("preview_size_or_type".into());
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ensures Markdown remains structural while textual scripts and destinations cannot activate.
    #[test]
    fn markdown_keeps_local_preview_inert() {
        let html = markdown("# 本地\n\n[run](javascript:alert%281%29)\n\n![pixel](https://example.invalid/pixel.png)\n\n<script>alert(1)</script>\n").unwrap();
        assert!(html.contains("<h1>本地</h1>"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(!html.contains("href="));
        assert!(!html.contains("<img"));
        assert!(!html.contains("<script>"));
    }
}
