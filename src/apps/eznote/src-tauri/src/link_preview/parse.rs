// SPDX-License-Identifier: AGPL-3.0-only
//! A page's preview, read from its HTML: the Open Graph tags (ogp.me), the
//! Twitter card's where Open Graph says nothing, and the page's own
//! `<title>` and `<meta name="description">` last.
//!
//! A port of the editor's scanner
//! (`src/typescript/markdown-editor/src/lib/editor/link-preview/parse.ts`),
//! tested against the same fixtures (`fixtures/`, copied from its
//! `__fixtures__/` with their `expected.json`). Like it, a scanner rather
//! than an HTML parser: a preview needs a handful of tags from the head,
//! which a scan finds without a tree. It skips what could hide a fake tag
//! (comments, `<script>`, `<style>`, `<template>`) and stops at the body.

use serde::Serialize;
use std::collections::HashMap;
use url::Url;

/// What a card shows for a link; the editor's `LinkPreviewData`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// An absolute `http(s)` URL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_name: Option<String>,
}

const MAX_TITLE: usize = 300;
const MAX_DESCRIPTION: usize = 600;

// =============================================================================
// Decoding the bytes
// =============================================================================

/// The page's text from its bytes: the charset of the `Content-Type`
/// header, else a byte-order mark's, else a `<meta charset>` (or its
/// `http-equiv` form) in the first 1024 bytes, else UTF-8.
pub fn decode_html(bytes: &[u8], content_type: Option<&str>) -> String {
    let label = content_type
        .and_then(charset_of)
        .or_else(|| bom_charset(bytes).map(str::to_owned))
        .or_else(|| meta_charset(bytes))
        .unwrap_or_else(|| "utf-8".to_owned());
    let encoding = encoding_rs::Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::UTF_8);
    let (text, _, _) = encoding.decode(bytes);
    text.into_owned()
}

fn charset_of(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    let at = lower.find("charset")?;
    let rest = lower[at + "charset".len()..].trim_start();
    let rest = rest.strip_prefix('=')?.trim_start();
    let rest = rest.trim_start_matches(['"', '\'']);
    let label: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
        .collect();
    (!label.is_empty()).then_some(label)
}

fn bom_charset(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        Some("utf-8")
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        Some("utf-16be")
    } else if bytes.starts_with(&[0xff, 0xfe]) {
        Some("utf-16le")
    } else {
        None
    }
}

fn meta_charset(bytes: &[u8]) -> Option<String> {
    // The prescan reads ASCII; latin1 sees a meta tag as written.
    let head: String = bytes.iter().take(1024).map(|&b| b as char).collect();
    for tag in scan_tags(&head) {
        if tag.name != "meta" {
            continue;
        }
        if let Some(charset) = tag.attrs.get("charset") {
            return Some(charset.trim().to_ascii_lowercase());
        }
        let equiv = tag.attrs.get("http-equiv").map(|v| v.to_ascii_lowercase());
        if equiv.as_deref() == Some("content-type") {
            if let Some(cs) = tag.attrs.get("content").and_then(|c| charset_of(c)) {
                return Some(cs);
            }
        }
    }
    None
}

// =============================================================================
// Scanning the head
// =============================================================================

struct Tag {
    name: String,
    attrs: HashMap<String, String>,
    /// For `<title>`: its text.
    text: Option<String>,
}

/// Elements whose content is not markup.
const RAW_TEXT: [&str; 5] = ["script", "style", "template", "noscript", "textarea"];

/// Where `needle` (ASCII, lower case) next starts in `hay` at or after
/// `from`, regardless of case.
fn find_ci(hay: &str, needle: &str, from: usize) -> Option<usize> {
    let h = hay.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || from > h.len() {
        return None;
    }
    (from..=h.len().saturating_sub(n.len())).find(|&i| h[i..i + n.len()].eq_ignore_ascii_case(n))
}

/// Whether `hay` has `prefix` (ASCII) at `at`, regardless of case.
fn starts_with_ci(hay: &[u8], at: usize, prefix: &[u8]) -> bool {
    hay.get(at..at + prefix.len())
        .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
}

fn is_space(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | b'\x0c')
}

/// The start tags of `html`, in order, up to the body.
fn scan_tags(html: &str) -> Vec<Tag> {
    let b = html.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < b.len() {
        let Some(lt) = html[at..].find('<').map(|i| i + at) else {
            break;
        };
        if html[lt..].starts_with("<!--") {
            match html[lt + 4..].find("-->") {
                Some(end) => {
                    at = lt + 4 + end + 3;
                    continue;
                }
                None => break,
            }
        }
        let next = b.get(lt + 1).copied();
        if matches!(next, Some(b'!') | Some(b'?') | Some(b'/')) {
            // The end of the head, compared where it stands (a search from
            // here for every end tag made the scan quadratic), and not
            // `</header`.
            if starts_with_ci(b, lt, b"</head")
                && !b
                    .get(lt + 6)
                    .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
            {
                break;
            }
            match html[lt + 1..].find('>') {
                Some(end) => {
                    at = lt + 1 + end + 1;
                    continue;
                }
                None => break,
            }
        }
        // The tag's name: a letter, then letters, digits and dashes.
        let mut end = lt + 1;
        if !b.get(end).is_some_and(|c| c.is_ascii_alphabetic()) {
            at = lt + 1;
            continue;
        }
        while b
            .get(end)
            .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'-')
        {
            end += 1;
        }
        let name = html[lt + 1..end].to_ascii_lowercase();
        if name == "body" {
            break;
        }
        // A tag cut off (at the size cap) before its `>` is dropped, not
        // taken with what was read of it.
        let Some((attrs, after)) = read_attributes(html, end) else {
            break;
        };
        at = after;
        if RAW_TEXT.contains(&name.as_str()) || name == "title" {
            let close = find_ci(html, &format!("</{name}"), at);
            let text = &html[at..close.unwrap_or(b.len())];
            if name == "title" {
                out.push(Tag {
                    name,
                    attrs,
                    text: Some(decode_entities(text)),
                });
            }
            match close {
                Some(c) => {
                    at = c;
                    continue;
                }
                None => break,
            }
        }
        out.push(Tag {
            name,
            attrs,
            text: None,
        });
    }
    out
}

/// The attributes after a tag's name, from `from` to the tag's `>`, and
/// where the tag ends; `None` when the text ends before the `>`.
fn read_attributes(html: &str, from: usize) -> Option<(HashMap<String, String>, usize)> {
    let b = html.as_bytes();
    let mut attrs = HashMap::new();
    let mut i = from;
    let separator = |c: u8| is_space(c) || c == b'/';
    while i < b.len() {
        while i < b.len() && separator(b[i]) {
            i += 1;
        }
        if i >= b.len() {
            break;
        }
        if b[i] == b'>' {
            return Some((attrs, i + 1));
        }
        let start = i;
        while i < b.len() && !separator(b[i]) && b[i] != b'=' && b[i] != b'>' {
            i += 1;
        }
        let name = html[start..i].to_ascii_lowercase();
        while i < b.len() && is_space(b[i]) {
            i += 1;
        }
        let mut value = String::new();
        if b.get(i) == Some(&b'=') {
            i += 1;
            while i < b.len() && is_space(b[i]) {
                i += 1;
            }
            match b.get(i) {
                Some(&q) if q == b'"' || q == b'\'' => {
                    let stop = html[i + 1..]
                        .find(q as char)
                        .map(|s| s + i + 1)
                        .unwrap_or(b.len());
                    value = html[i + 1..stop].to_owned();
                    i = (stop + 1).min(b.len());
                }
                _ => {
                    let s = i;
                    while i < b.len() && !is_space(b[i]) && b[i] != b'>' {
                        i += 1;
                    }
                    value = html[s..i].to_owned();
                }
            }
        }
        // The first of a repeated attribute counts, as in HTML.
        if !name.is_empty() {
            attrs.entry(name).or_insert_with(|| decode_entities(&value));
        }
    }
    None
}

fn named_entity(name: &str) -> Option<char> {
    Some(match name.to_ascii_lowercase().as_str() {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{a0}',
        "ndash" => '\u{2013}',
        "mdash" => '\u{2014}',
        "hellip" => '\u{2026}',
        "middot" => '\u{b7}',
        "bull" => '\u{2022}',
        "lsquo" => '\u{2018}',
        "rsquo" => '\u{2019}',
        "ldquo" => '\u{201c}',
        "rdquo" => '\u{201d}',
        "copy" => '\u{a9}',
        "reg" => '\u{ae}',
        "trade" => '\u{2122}',
        _ => return None,
    })
}

/// Numeric character references and the named ones a title is likely to
/// hold; any other `&name;` stays as written.
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let end = after.find(';').filter(|&e| e > 0 && e <= 32);
        let decoded = end.and_then(|e| {
            let r = &after[..e];
            if let Some(num) = r.strip_prefix('#') {
                let code = match num.strip_prefix(['x', 'X']) {
                    Some(hex) if !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()) => {
                        u32::from_str_radix(hex, 16).ok()
                    }
                    None if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) => {
                        num.parse::<u32>().ok()
                    }
                    _ => return None,
                };
                Some(
                    code.and_then(|c| (c > 0).then_some(c))
                        .and_then(char::from_u32)
                        .unwrap_or('\u{fffd}'),
                )
            } else if r.chars().all(|c| c.is_ascii_alphabetic()) {
                named_entity(r)
            } else {
                None
            }
        });
        match (decoded, end) {
            (Some(c), Some(e)) => {
                out.push(c);
                rest = &after[e + 1..];
            }
            _ => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

// =============================================================================
// Choosing the fields
// =============================================================================

/// Runs of white space as one space, the ends trimmed, cut to `max`
/// characters (an ellipsis where it was cut).
fn clean(text: Option<&str>, max: usize) -> Option<String> {
    let out = text?.split_whitespace().collect::<Vec<_>>().join(" ");
    if out.is_empty() {
        return None;
    }
    if out.chars().count() > max {
        let cut: String = out.chars().take(max - 1).collect();
        return Some(format!("{}\u{2026}", cut.trim_end()));
    }
    Some(out)
}

/// `href` against `base`, when it is an `http(s)` URL then.
fn absolute(href: Option<&str>, base: &Url) -> Option<String> {
    let value = href?.trim();
    if value.is_empty() {
        return None;
    }
    let url = base.join(value).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| url.to_string())
}

/// The preview of the page at `page_url` whose HTML is `html`, or `None`
/// when it says nothing a card could show (no title and no description).
/// Each field is the first of: the Open Graph tag, the Twitter card's, the
/// page's own.
pub fn parse_link_preview(html: &str, page_url: &Url) -> Option<LinkPreview> {
    let mut meta: HashMap<String, String> = HashMap::new();
    let mut title: Option<String> = None;
    let mut base = page_url.clone();
    let mut base_seen = false;
    for tag in scan_tags(html) {
        match tag.name.as_str() {
            "title" if title.is_none() => title = tag.text,
            // The first `<base href>` is the document's base, as in HTML.
            "base" if !base_seen => {
                if let Some(href) = tag.attrs.get("href") {
                    base_seen = true;
                    if let Some(url) =
                        absolute(Some(href), page_url).and_then(|u| Url::parse(&u).ok())
                    {
                        base = url;
                    }
                }
            }
            "meta" => {
                let key = tag
                    .attrs
                    .get("property")
                    .or_else(|| tag.attrs.get("name"))
                    .map(|k| k.trim().to_ascii_lowercase())
                    .unwrap_or_default();
                if let (false, Some(content)) = (key.is_empty(), tag.attrs.get("content")) {
                    meta.entry(key).or_insert_with(|| content.clone());
                }
            }
            _ => {}
        }
    }
    let first = |keys: &[&str]| -> Option<String> {
        keys.iter()
            .filter_map(|k| meta.get(*k))
            .find(|v| !v.trim().is_empty())
            .cloned()
    };
    let preview = LinkPreview {
        title: clean(
            first(&["og:title", "twitter:title"]).or(title).as_deref(),
            MAX_TITLE,
        ),
        description: clean(
            first(&["og:description", "twitter:description", "description"]).as_deref(),
            MAX_DESCRIPTION,
        ),
        image: absolute(
            first(&[
                "og:image",
                "og:image:url",
                "og:image:secure_url",
                "twitter:image",
                "twitter:image:src",
            ])
            .as_deref(),
            &base,
        ),
        site_name: clean(first(&["og:site_name"]).as_deref(), MAX_TITLE),
    };
    (preview.title.is_some() || preview.description.is_some()).then_some(preview)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// The fixtures the editor's `parse.test.ts` reads, with its expectations.
    #[test]
    fn parses_the_shared_fixtures() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/link_preview/fixtures");
        let expected: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("expected.json"))
                .expect("the fixtures hold expected.json"),
        )
        .expect("expected.json is JSON");
        let cases = expected.as_object().expect("expected.json is an object");
        let mut files: Vec<String> = std::fs::read_dir(&dir)
            .expect("the fixtures folder exists")
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| n.ends_with(".htm"))
            .collect();
        files.sort();
        let mut names: Vec<String> = cases.keys().cloned().collect();
        names.sort();
        assert_eq!(files, names, "every fixture has an expectation");
        for (name, case) in cases {
            let bytes = std::fs::read(dir.join(name)).expect("the fixture exists");
            let url = Url::parse(case["url"].as_str().expect("a case names its url"))
                .expect("the case's url parses");
            let got = parse_link_preview(&decode_html(&bytes, None), &url);
            let got = serde_json::to_value(got).expect("a preview serializes");
            assert_eq!(got, case["preview"], "{name}");
        }
    }

    /// A page of end tags up to the size cap is scanned in linear time (a
    /// search for `</head` from every `</` once took minutes).
    #[test]
    fn scans_a_capped_page_of_end_tags_quickly() {
        let mut html = String::from("<html><head><title>Fast</title>");
        while html.len() < 512 * 1024 {
            html.push_str("</a>");
        }
        let url = Url::parse("https://example.com/").expect("a literal URL parses");
        let started = std::time::Instant::now();
        let preview = parse_link_preview(&html, &url).expect("the title is read");
        assert_eq!(preview.title.as_deref(), Some("Fast"));
        assert!(
            started.elapsed() < std::time::Duration::from_secs(1),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn header_is_not_the_end_of_the_head() {
        let url = Url::parse("https://example.com/").expect("a literal URL parses");
        let preview =
            parse_link_preview("<head><header></header><title>After</title></head>", &url);
        assert_eq!(preview.and_then(|p| p.title).as_deref(), Some("After"));
    }

    #[test]
    fn the_first_base_wins() {
        let url = Url::parse("https://example.com/").expect("a literal URL parses");
        let html = r#"<base href="https://one.example/a/"><base href="https://two.example/"><meta property="og:title" content="T"><meta property="og:image" content="i.png">"#;
        let image = parse_link_preview(html, &url).and_then(|p| p.image);
        assert_eq!(image.as_deref(), Some("https://one.example/a/i.png"));
    }

    #[test]
    fn a_tag_cut_off_is_dropped() {
        let url = Url::parse("https://example.com/").expect("a literal URL parses");
        let html = r#"<title>T</title><meta property="og:description" content="cut off her"#;
        assert_eq!(
            parse_link_preview(html, &url).and_then(|p| p.description),
            None
        );
        let unquoted = r#"<title>T</title><meta property=og:description content=cut"#;
        assert_eq!(
            parse_link_preview(unquoted, &url).and_then(|p| p.description),
            None
        );
    }

    #[test]
    fn takes_the_headers_charset_over_the_pages() {
        let mut bytes = b"<meta charset=\"utf-8\">".to_vec();
        bytes.extend_from_slice(&[0x43, 0x61, 0x66, 0xe9]);
        assert!(decode_html(&bytes, Some("text/html; charset=ISO-8859-1")).ends_with("Café"));
    }

    #[test]
    fn reads_an_unknown_label_as_utf8() {
        assert_eq!(
            decode_html(
                "Crème".as_bytes(),
                Some("text/html; charset=x-no-such-thing")
            ),
            "Crème"
        );
    }

    #[test]
    fn cuts_a_long_description() {
        let html = format!(
            "<title>T</title><meta name=\"description\" content=\"{}\">",
            "word ".repeat(400)
        );
        let url = Url::parse("https://example.com/").expect("a literal URL parses");
        let d = parse_link_preview(&html, &url)
            .and_then(|p| p.description)
            .expect("a description");
        assert_eq!(d.chars().count(), 600);
        assert!(d.ends_with('\u{2026}'));
    }
}
