// SPDX-License-Identifier: AGPL-3.0-only
//! What came from YouTube is hostile text. The feed layer hands titles and
//! channel names over *decoded*, control characters included (a JSON
//! `\u0007` or `\u202e` is a real character by then), so before such a
//! string goes anywhere but back into the page it passes through one of
//! these, chosen by where it is going:
//!
//! | destination | function | why |
//! |---|---|---|
//! | the annotate call, storage values | [`clean`] | the model and the review page should see the text, not terminal or bidi tricks |
//! | a log line | [`for_log`] | a reader of the log should see that something was there, escaped, and nothing can forge a second line |
//! | the review page | [`html`] (after [`clean`]) | markup is text there |
//!
//! Storage *keys* never contain any of it: they are built from validated
//! video ids and rubric versions only (`store`).

/// Whether `c` must not reach a log, a page or a prompt as itself: C0 and
/// C1 controls, DEL, and the Unicode format characters that reorder or hide
/// text (the bidi embeddings, overrides and isolates, the marks, and the
/// zero-width joiners and the BOM, which can hide a phrase from a reader
/// while a model still reads it).
pub fn is_unsafe(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{061C}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{2069}'
                | '\u{FEFF}'
        )
}

/// `s` without what [`is_unsafe`] names, each run of whitespace-like
/// controls (tab, newline, carriage return) a single space, trimmed, and at
/// most `max` characters (an ellipsis marks a cut).
pub fn clean(s: &str, max: usize) -> String {
    let mut chars: Vec<char> = Vec::with_capacity(s.len().min(max + 1));
    for c in s.chars() {
        if c.is_whitespace() {
            // Tab, newline and every other space: one plain space, and
            // none at the start or twice in a row.
            if chars.last().is_some_and(|&last| last != ' ') {
                chars.push(' ');
            }
        } else if !is_unsafe(c) {
            chars.push(c);
        }
        if chars.len() > max {
            break;
        }
    }
    if chars.len() > max {
        chars.truncate(max.saturating_sub(1));
        while chars.last() == Some(&' ') {
            chars.pop();
        }
        chars.push('…');
    }
    while chars.last() == Some(&' ') {
        chars.pop();
    }
    chars.into_iter().collect()
}

/// `s` cut to at most `max` bytes, on a character boundary.
pub fn cut_bytes(mut s: String, max: usize) -> String {
    if s.len() > max {
        let mut end = max;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
    }
    s
}

/// `s` for a log line: printable characters as they are, everything
/// [`is_unsafe`] names as `\u{…}`, and quotes and backslashes escaped so the
/// value can be quoted. At most `max` characters of `s` are shown.
pub fn for_log(s: &str, max: usize) -> String {
    let mut out = String::with_capacity(s.len().min(max * 2) + 2);
    for (i, c) in s.chars().enumerate() {
        if i == max {
            out.push('…');
            break;
        }
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if is_unsafe(c) => out.push_str(&format!("\\u{{{:x}}}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// `s` as HTML text or a double-quoted attribute value.
pub fn html(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_drops_controls_and_bidi_and_folds_whitespace() {
        assert_eq!(clean("a\u{7}b\u{202e}c\u{2066}d", 100), "abcd");
        assert_eq!(clean("  two\n\tlines\r\n ", 100), "two lines");
        assert_eq!(clean("zero\u{200b}width", 100), "zerowidth");
        assert_eq!(clean("\u{1b}[31mred", 100), "[31mred");
        assert_eq!(clean("Café 🔥", 100), "Café 🔥");
    }

    #[test]
    fn clean_cuts_at_max_characters() {
        assert_eq!(clean("abcdef", 4), "abc…");
        assert_eq!(clean("abcd", 4), "abcd");
        assert_eq!(clean("ab cdef", 4), "ab…");
        assert!(clean(&"é".repeat(500), 200).chars().count() <= 200);
    }

    #[test]
    fn a_log_line_shows_what_was_hidden_and_cannot_be_split() {
        assert_eq!(for_log("a\nb", 100), "a\\u{a}b");
        assert_eq!(for_log("say \"hi\"\\", 100), "say \\\"hi\\\"\\\\");
        assert_eq!(for_log("\u{202e}evil", 100), "\\u{202e}evil");
        assert_eq!(for_log("abcdef", 3), "abc…");
    }

    #[test]
    fn html_escapes_markup_and_quotes() {
        assert_eq!(
            html(r#"<script>alert('x')</script> & "q""#),
            "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;q&quot;"
        );
    }

    quickcheck::quickcheck! {
        fn nothing_unsafe_survives_clean(s: String) -> bool {
            !clean(&s, 300).chars().any(is_unsafe)
        }

        fn nothing_unsafe_survives_for_log(s: String) -> bool {
            !for_log(&s, 300).chars().any(is_unsafe)
        }

        fn html_leaves_no_markup(s: String) -> bool {
            !html(&s).chars().any(|c| matches!(c, '<' | '>' | '"' | '\''))
        }
    }
}
