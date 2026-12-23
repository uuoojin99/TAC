//! Character sets other than UTF-8, for servers and devices that still use
//! one (EUC-KR on older Korean systems, for example). The view always gets
//! UTF-8; what the user types is turned back into the session's encoding.

use encoding_rs::{Decoder, EncoderResult, Encoding, UTF_8};

/// Encodings a session may use, by the name the frontend sends.
pub const NAMES: [&str; 6] = [
    "utf-8",
    "euc-kr",
    "shift_jis",
    "gb18030",
    "big5",
    "windows-1252",
];

/// Looks up an allowed encoding name. Anything else is refused.
pub fn by_name(name: &str) -> Option<&'static Encoding> {
    if !NAMES.contains(&name) {
        return None;
    }
    Encoding::for_label(name.as_bytes())
}

/// Converts one session's output and input. UTF-8 passes through untouched.
pub struct Codec {
    encoding: &'static Encoding,
    decoder: Option<Decoder>,
}

impl Codec {
    pub fn new(encoding: &'static Encoding) -> Self {
        let decoder = (encoding != UTF_8).then(|| encoding.new_decoder_without_bom_handling());
        Self { encoding, decoder }
    }

    pub fn encoding(&self) -> &'static Encoding {
        self.encoding
    }

    /// Output from the server, as UTF-8. A character split across two reads
    /// is held back until the rest arrives.
    pub fn decode(&mut self, bytes: Vec<u8>) -> Vec<u8> {
        let Some(decoder) = self.decoder.as_mut() else {
            return bytes;
        };
        let mut out = String::with_capacity(
            decoder
                .max_utf8_buffer_length(bytes.len())
                .unwrap_or(bytes.len() * 3),
        );
        let (_, _, _) = decoder.decode_to_string(&bytes, &mut out, false);
        out.into_bytes()
    }

    /// Input from the view (UTF-8), in the session's encoding. A character
    /// the encoding cannot hold is sent as `?`.
    pub fn encode(&self, bytes: Vec<u8>) -> Vec<u8> {
        if self.decoder.is_none() {
            return bytes;
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut encoder = self.encoding.new_encoder();
        let mut out = Vec::with_capacity(text.len() + 8);
        let mut rest: &str = &text;
        loop {
            out.reserve(
                encoder
                    .max_buffer_length_from_utf8_without_replacement(rest.len())
                    .unwrap_or(rest.len() * 4)
                    + 1,
            );
            let (result, read) =
                encoder.encode_from_utf8_to_vec_without_replacement(rest, &mut out, true);
            rest = &rest[read..];
            match result {
                EncoderResult::InputEmpty => break,
                EncoderResult::Unmappable(_) => out.push(b'?'),
                EncoderResult::OutputFull => {}
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_names() {
        assert_eq!(by_name("euc-kr").unwrap().name(), "EUC-KR");
        assert_eq!(by_name("utf-8"), Some(UTF_8));
        assert!(by_name("utf-16le").is_none());
        assert!(by_name("EUC-KR").is_none());
    }

    #[test]
    fn euc_kr_both_ways_across_split_reads() {
        let mut c = Codec::new(by_name("euc-kr").unwrap());
        // In EUC-KR 한 is C7 D1 and 글 is B1 DB; the first read ends mid-character.
        let mut out = c.decode(vec![b'a', 0xC7]);
        out.extend(c.decode(vec![0xD1, 0xB1, 0xDB, b'\n']));
        assert_eq!(String::from_utf8(out).unwrap(), "a한글\n");
        assert_eq!(
            c.encode("한글 ok".as_bytes().to_vec()),
            b"\xC7\xD1\xB1\xDB ok"
        );
        // Not in EUC-KR: sent as "?".
        assert_eq!(c.encode("x😀y".as_bytes().to_vec()), b"x?y");
    }

    #[test]
    fn utf8_passes_through() {
        let mut c = Codec::new(UTF_8);
        assert_eq!(c.decode(vec![0xED, 0x95]), vec![0xED, 0x95]);
        assert_eq!(c.encode(vec![0xFF]), vec![0xFF]);
    }
}
