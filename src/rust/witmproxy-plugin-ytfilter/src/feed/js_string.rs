// SPDX-License-Identifier: AGPL-3.0-only
//! The single-quoted JavaScript string `m.youtube.com` wraps its payload in.
//!
//! Mobile pages do not write `ytInitialData` as an object literal but as
//!
//! ```text
//! var ytInitialData = '\x7b\x22responseContext\x22:\x7b…\x7d';
//! ```
//!
//! which a later script hands to `JSON.parse`. In it `" { } [ ] = '` (and
//! `< > &`, should they occur) are written `\xHH`, `/` is `\/`, a backslash
//! of the JSON text is `\\`, and everything else, non-ASCII included, is
//! literal. [`encode`] writes exactly that, so `encode(decode(literal))`
//! gives back YouTube's bytes (tested on every mobile fixture below), and an
//! edited payload goes back in the form the page's own script expects.

/// Where the literal that starts right after an opening `'` at `start`
/// ends: the offset of its closing quote. `None` when it never closes on
/// the same line (JavaScript strings cannot span raw line breaks), so a
/// malformed page cannot make us read the rest of the document as payload.
pub(crate) fn find_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    loop {
        match bytes.get(i)? {
            b'\'' => return Some(i),
            // Skip whatever is escaped, a quote included.
            b'\\' => i += 2,
            b'\n' | b'\r' => return None,
            _ => i += 1,
        }
    }
}

/// Decode the inside of a single-quoted JavaScript string literal. `Err`
/// carries the byte offset of an escape that is malformed or that would
/// produce a lone UTF-16 surrogate (Rust strings cannot hold one; a page
/// that has one is passed through untouched).
pub(crate) fn decode(literal: &str) -> Result<String, usize> {
    let bytes = literal.as_bytes();
    let mut out = String::with_capacity(literal.len());
    let mut i = 0;
    while let Some(rel) = bytes
        .get(i..)
        .and_then(|rest| rest.iter().position(|&b| b == b'\\'))
    {
        // Everything up to the backslash is literal text.
        out.push_str(literal.get(i..i + rel).ok_or(i)?);
        let at = i + rel;
        let Some(&escape) = bytes.get(at + 1) else {
            return Err(at);
        };
        i = at + 2;
        match escape {
            b'x' => {
                let code = hex(bytes, i, 2).ok_or(at)?;
                out.push(char::from_u32(code).ok_or(at)?);
                i += 2;
            }
            b'u' => {
                let unit = hex(bytes, i, 4).ok_or(at)?;
                i += 4;
                let code = if (0xD800..0xDC00).contains(&unit) {
                    // A high surrogate: only meaningful with its low half.
                    if bytes.get(i..i + 2) != Some(b"\\u") {
                        return Err(at);
                    }
                    let low = hex(bytes, i + 2, 4).ok_or(at)?;
                    if !(0xDC00..0xE000).contains(&low) {
                        return Err(at);
                    }
                    i += 6;
                    0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)
                } else {
                    unit
                };
                out.push(char::from_u32(code).ok_or(at)?);
            }
            b'n' => out.push('\n'),
            b'r' => out.push('\r'),
            b't' => out.push('\t'),
            b'b' => out.push('\u{8}'),
            b'f' => out.push('\u{c}'),
            b'v' => out.push('\u{b}'),
            b'0' => out.push('\0'),
            // An escaped line break is a line continuation: it stands for
            // nothing. (`find_end` already refused raw ones, so this is
            // only reachable through hostile input; it is still JS.)
            b'\n' => {}
            // `\'`, `\"`, `\\`, `\/` and any other character stand for
            // themselves; a multi-byte character after the backslash is
            // copied whole.
            _ => {
                let c = literal
                    .get(at + 1..)
                    .and_then(|s| s.chars().next())
                    .ok_or(at)?;
                out.push(c);
                i = at + 1 + c.len_utf8();
            }
        }
    }
    out.push_str(literal.get(i..).ok_or(i)?);
    Ok(out)
}

fn hex(bytes: &[u8], at: usize, len: usize) -> Option<u32> {
    let digits = bytes.get(at..at + len)?;
    digits
        .iter()
        .try_fold(0, |acc, &b| Some(acc * 16 + (b as char).to_digit(16)?))
}

/// Write JSON text as the inside of the single-quoted literal, the way
/// `m.youtube.com` does.
pub(crate) fn encode(json: &str, out: &mut String) {
    for c in json.chars() {
        match c {
            '"' | '{' | '}' | '[' | ']' | '=' | '\'' | '<' | '>' | '&' => {
                out.push_str(&format!("\\x{:02x}", c as u32));
            }
            '/' => out.push_str("\\/"),
            '\\' => out.push_str("\\\\"),
            // JSON text never holds raw line breaks (they are escaped
            // inside strings), but keep the literal valid if one shows up.
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            c => out.push(c),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quickcheck::QuickCheck;

    /// The literal of each mobile fixture's `ytInitialData`.
    fn mobile_literals() -> Vec<(String, String)> {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures");
        let mut found = Vec::new();
        for name in [
            "mobile-home.html",
            "mobile-search-knife.html",
            "mobile-watch.html",
            "mobile-channel-videos.html",
        ] {
            let html =
                std::fs::read_to_string(format!("{dir}/{name}")).expect("fixture is present");
            let marker = "var ytInitialData = '";
            let start = html
                .find(marker)
                .expect("mobile fixtures use the string form")
                + marker.len();
            let end = find_end(html.as_bytes(), start).expect("the literal closes");
            found.push((name.to_owned(), html[start..end].to_owned()));
        }
        found
    }

    #[test]
    fn round_trips_every_mobile_payload_exactly() {
        for (name, literal) in mobile_literals() {
            let json = decode(&literal).expect("YouTube's literal decodes");
            assert!(json.starts_with('{'), "{name}: decodes to a JSON object");
            let mut again = String::new();
            encode(&json, &mut again);
            assert!(again == literal, "{name}: re-encoding differs");
        }
    }

    #[test]
    fn decodes_the_escapes_javascript_has() {
        assert_eq!(decode(r"\x7b\x22a\x22:1\x7d").as_deref(), Ok("{\"a\":1}"));
        assert_eq!(decode(r"\/\\\'é😀\n").as_deref(), Ok("/\\'é😀\n"));
        assert_eq!(decode("é\\é").as_deref(), Ok("éé"));
        for bad in [r"\x", r"\x4", r"\xzz", r"\u12", r"\ud800", r"\ud800A", "\\"] {
            assert!(decode(bad).is_err(), "accepted {bad:?}");
        }
    }

    #[test]
    fn finds_the_closing_quote_only_on_its_line() {
        assert_eq!(find_end(br"ab\'c';x", 0), Some(5));
        assert_eq!(find_end(b"ab\ncd'", 0), None);
        assert_eq!(find_end(br"ab\", 0), None);
    }

    #[test]
    fn encoding_then_decoding_is_the_identity() {
        fn prop(text: String) -> bool {
            let mut literal = String::new();
            encode(&text, &mut literal);
            find_end(literal.as_bytes(), 0).is_none_or(|end| end == literal.len())
                && !literal.contains('\'')
                && decode(&literal).as_deref() == Ok(text.as_str())
        }
        QuickCheck::new()
            .tests(1000)
            .quickcheck(prop as fn(String) -> bool);
    }
}
