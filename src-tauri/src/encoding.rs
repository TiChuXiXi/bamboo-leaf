// Decode bounded text documents while reporting the disk encoding and newline convention.
use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
use encoding_rs::{Encoding, GB18030, GBK, UTF_8, UTF_16BE, UTF_16LE};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub text: String,
    pub encoding: &'static str,
    pub bom: bool,
    pub eol: &'static str,
    pub guessed: bool,
}

/// Decodes bytes using BOM, the requested label, or detection in that order.
/// Returns text and disk metadata or an encoding error. Does not modify source bytes.
pub fn decode_with(bytes: &[u8], requested: Option<&str>) -> Result<Document, String> {
    let (encoding, bom_len, guessed) = if let Some((encoding, count)) = Encoding::for_bom(bytes) {
        (encoding, count, false)
    } else if let Some(label) = requested {
        (encoding_for(label)?, 0, false)
    } else if std::str::from_utf8(bytes).is_ok() {
        (UTF_8, 0, false)
    } else {
        let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
        detector.feed(bytes, true);
        // Restrict automatic legacy detection to the primary Chinese encodings. Other
        // encodings remain available through explicit reinterpretation.
        let encoding = detector.guess(Some(b"cn"), Utf8Detection::Deny);
        if encoding != GBK && encoding != GB18030 && encoding != encoding_rs::BIG5 {
            return Err("unsupported_encoding".into());
        }
        (encoding, 0, true)
    };

    if encoding != UTF_16LE && encoding != UTF_16BE && bytes[bom_len..].contains(&0) {
        return Err("binary_document".into());
    }
    let text = encoding
        .decode_without_bom_handling_and_without_replacement(&bytes[bom_len..])
        .ok_or("invalid_encoding")?;
    if text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t' | '\u{c}'))
    {
        return Err("binary_document".into());
    }

    let mut endings = [false; 3];
    let mut remaining = text.bytes().peekable();
    while let Some(byte) = remaining.next() {
        match byte {
            b'\r' if remaining.peek() == Some(&b'\n') => {
                remaining.next();
                endings[0] = true;
            }
            b'\n' => endings[1] = true,
            b'\r' => endings[2] = true,
            _ => {}
        }
    }
    let eol = match endings {
        [true, false, false] => "CRLF",
        [false, true, false] => "LF",
        [false, false, true] => "CR",
        [false, false, false] => "none",
        _ => "mixed",
    };
    Ok(Document {
        text: text.into_owned(),
        encoding: encoding.name(),
        bom: bom_len > 0,
        eol,
        guessed,
    })
}

/// Resolves a supported encoding label. Returns an error for unknown labels and performs no I/O.
fn encoding_for(label: &str) -> Result<&'static Encoding, String> {
    Encoding::for_label(label.as_bytes())
        .filter(|encoding| *encoding != encoding_rs::REPLACEMENT)
        .ok_or_else(|| "unsupported_encoding".into())
}

/// Strictly decodes bytes with the default detection rules. Does not modify the source bytes.
#[cfg(test)]
fn decode(bytes: &[u8]) -> Result<Document, String> {
    decode_with(bytes, None)
}

/// Encodes text using the selected disk format. Returns bytes and rejects any lossy conversion.
/// The caller applies newline policy before encoding. Does not access files.
pub fn encode(text: &str, label: &str, bom: bool) -> Result<Vec<u8>, String> {
    let encoding = encoding_for(label)?;
    let mut bytes = if bom {
        match encoding {
            value if value == UTF_8 => vec![0xef, 0xbb, 0xbf],
            value if value == UTF_16LE => vec![0xff, 0xfe],
            value if value == UTF_16BE => vec![0xfe, 0xff],
            _ => return Err("bom_not_supported".into()),
        }
    } else {
        Vec::new()
    };
    if encoding == UTF_16LE || encoding == UTF_16BE {
        // encoding_rs maps UTF-16 output to UTF-8. Write UTF-16 code units explicitly.
        for unit in text.encode_utf16() {
            let ordered = if encoding == UTF_16LE {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            };
            bytes.extend(ordered);
        }
    } else {
        let (encoded, _, errors) = encoding.encode(text);
        if errors {
            return Err("unrepresentable_characters".into());
        }
        bytes.extend_from_slice(&encoded);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Checks UTF-8 BOM/mixed newline preservation and an independently specified GBK byte sample.
    /// Takes no arguments, returns nothing and changes no files.
    #[test]
    fn preserves_utf8_and_gbk_bytes() {
        let utf8 = "\u{feff}中文\r\n工作台\n".as_bytes();
        let document = decode(utf8).unwrap();
        assert!(document.bom);
        assert_eq!(document.eol, "mixed");
        assert_eq!(["\u{feff}", &document.text].concat().as_bytes(), utf8);

        let gbk = b"\xd6\xd0\xce\xc4\xb1\xe0\xc2\xeb\xb2\xe2\xca\xd4\r\n";
        let document = decode(gbk).unwrap();
        assert_eq!(document.text, "中文编码测试\r\n");
        assert!(document.guessed);
        assert_eq!(document.eol, "CRLF");
        let (encoded, _, rejected) = GBK.encode(&document.text);
        assert!(!rejected);
        assert_eq!(encoded.as_ref(), gbk);
    }

    /// Ensures control-byte input is rejected. Takes no arguments, returns nothing and changes no files.
    #[test]
    fn rejects_binary_content() {
        assert_eq!(decode(b"header\0binary").unwrap_err(), "binary_document");
    }
}
