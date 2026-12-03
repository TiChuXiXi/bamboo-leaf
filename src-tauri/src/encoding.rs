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

/// Decodes bytes into a text document and metadata. Returns an error for unsupported binary
/// content or invalid Unicode. Does not mutate the original bytes.
pub fn decode(bytes: &[u8]) -> Result<Document, String> {
    let (encoding, bom_len, guessed) = if let Some((encoding, count)) = Encoding::for_bom(bytes) {
        (encoding, count, false)
    } else if std::str::from_utf8(bytes).is_ok() {
        (UTF_8, 0, false)
    } else {
        let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
        detector.feed(bytes, true);
        // M0 only guesses the legacy Chinese encodings. Unknown encodings require an explicit
        // choice in M1 instead of treating arbitrary bytes as editable text.
        let encoding = detector.guess(Some(b"cn"), Utf8Detection::Deny);
        if encoding != GBK && encoding != GB18030 {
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
