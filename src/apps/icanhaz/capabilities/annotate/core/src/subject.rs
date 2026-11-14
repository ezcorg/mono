// SPDX-License-Identifier: AGPL-3.0-only
//! Canonical subjects: every caller of the capability derives the same key
//! for the same thing, because the capability (not the caller) decides what
//! the key is. A plugin that passes `youtu.be/<id>` and a reader app that
//! passes `https://www.youtube.com/watch?v=<id>&utm_source=feed` hit the
//! same stored annotation.
//!
//! The rule lives here and nowhere else. Its version is part of the rubric
//! version (see [`crate::rubric::Rubric::version`]), so a change to it starts
//! a fresh store instead of silently splitting the old one.

use url::Url;

/// The canonicaliser's version: bump it whenever [`canonical_url`] would map
/// some input differently.
pub const CANONICALIZER_VERSION: &str = "c2";

/// Query parameters that say where a link was shared from, not what it is.
/// `utm_*` is matched by prefix.
const TRACKING: &[&str] = &["si", "fbclid", "gclid", "feature", "pp"];

fn is_tracking(name: &str) -> bool {
    name.starts_with("utm_") || TRACKING.contains(&name)
}

/// The canonical form of a URL, or `None` when `raw` is not an absolute URL.
///
/// Scheme and host are lowercased and a default port dropped (the `url`
/// crate does both while parsing); the fragment is dropped unless it is a
/// client-side route (`#!` or `#/`); the query is sorted with tracking
/// parameters removed. Then the site table maps the several addresses one
/// site gives a single thing to one of them.
pub fn canonical_url(raw: &str) -> Option<String> {
    let mut url = Url::parse(raw.trim()).ok()?;
    if url.cannot_be_a_base() {
        // `mailto:`, `data:` and the like: nothing to normalise beyond what
        // parsing did.
        return Some(url.to_string());
    }
    if let Some(site) = site_table(&url) {
        return Some(site);
    }
    let keep_fragment = url
        .fragment()
        .is_some_and(|f| f.starts_with('!') || f.starts_with('/'));
    if !keep_fragment {
        url.set_fragment(None);
    }
    let mut pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(name, _)| !is_tracking(name))
        .map(|(n, v)| (n.into_owned(), v.into_owned()))
        .collect();
    // Sorted by name, then value, so two orderings of one query are one key.
    pairs.sort();
    if pairs.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(pairs);
    }
    Some(url.to_string())
}

/// The canonical subject for what a caller named: a canonical URL, the
/// trimmed text when it is not a URL, or `None` for an empty subject (the
/// caller then uses the content digest; see [`crate::Prepared`]).
pub fn canonical_subject(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(canonical_url(trimmed).unwrap_or_else(|| trimmed.to_string()))
}

// ==============================================================================
// The site table
// ==============================================================================

// One entry per site that gives one thing several addresses. Each maps to
// the address a person would recognise, over https. It grows by site; every
// change to it bumps `CANONICALIZER_VERSION`.

fn site_table(url: &Url) -> Option<String> {
    youtube(url)
}

/// `youtu.be/<id>`, `m.youtube.com/watch?v=<id>`, `/shorts/<id>`,
/// `/embed/<id>`, `/live/<id>` (and `youtube-nocookie.com/embed/<id>`) are
/// all `https://www.youtube.com/watch?v=<id>`. Everything else about the
/// address (a start time, a playlist, a share id) is dropped: it is the same
/// video.
fn youtube(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    let mut segments = url.path_segments()?.filter(|s| !s.is_empty());
    let id = match host {
        "youtu.be" => segments.next().map(str::to_string),
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" => {
            match segments.next() {
                // The first `v` that is a video id, not merely the first `v`:
                // the general rule sorts the query, so an address whose first
                // `v` is junk would otherwise canonicalise to one whose first
                // `v` is the id, and canonicalising twice would differ from
                // once.
                Some("watch") => url
                    .query_pairs()
                    .filter(|(name, _)| name == "v")
                    .map(|(_, v)| v.into_owned())
                    .find(|v| plausible_id(v)),
                Some("shorts" | "embed" | "live" | "v") => segments.next().map(str::to_string),
                _ => None,
            }
        }
        "youtube-nocookie.com" | "www.youtube-nocookie.com" => match segments.next() {
            Some("embed") => segments.next().map(str::to_string),
            _ => None,
        },
        _ => None,
    }?;
    plausible_id(&id).then(|| format!("https://www.youtube.com/watch?v={id}"))
}

/// A video id is a short run of URL-safe base64; anything else is not an
/// address of a video, and is left to the general rule.
fn plausible_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use quickcheck::{Arbitrary, Gen, QuickCheck};

    const WATCH: &str = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

    #[test]
    fn the_youtube_forms_are_one_subject() {
        for form in [
            "https://youtu.be/dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?si=abcdef&t=42",
            "http://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
            "https://www.youtube.com/watch?feature=youtu.be&v=dQw4w9WgXcQ&pp=ygU",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1",
            "https://youtube.com/live/dQw4w9WgXcQ",
            "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
            "HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ#t=10",
            WATCH,
        ] {
            assert_eq!(canonical_url(form).as_deref(), Some(WATCH), "{form}");
        }
    }

    #[test]
    fn a_youtube_page_that_is_not_a_video_keeps_the_general_rule() {
        assert_eq!(
            canonical_url("https://www.youtube.com/@somechannel/videos?utm_source=x").as_deref(),
            Some("https://www.youtube.com/@somechannel/videos")
        );
        // An id with characters no video id has is not mapped.
        assert_eq!(
            canonical_url("https://youtu.be/not%20an%20id").as_deref(),
            Some("https://youtu.be/not%20an%20id")
        );
    }

    #[test]
    fn tracking_parameters_go_and_the_query_is_sorted() {
        assert_eq!(
            canonical_url(
                "https://Example.ORG:443/articles/42?utm_source=feed&b=2&fbclid=x&a=1&gclid=y&utm_medium=social"
            )
            .as_deref(),
            Some("https://example.org/articles/42?a=1&b=2")
        );
        assert_eq!(
            canonical_url("https://example.org/a?utm_campaign=spring").as_deref(),
            Some("https://example.org/a")
        );
        // A non-default port stays.
        assert_eq!(
            canonical_url("http://example.org:8080/").as_deref(),
            Some("http://example.org:8080/")
        );
    }

    #[test]
    fn fragments_go_unless_they_are_routes() {
        assert_eq!(
            canonical_url("https://example.org/post#comments").as_deref(),
            Some("https://example.org/post")
        );
        assert_eq!(
            canonical_url("https://app.example.org/#/inbox/7").as_deref(),
            Some("https://app.example.org/#/inbox/7")
        );
        assert_eq!(
            canonical_url("https://example.org/#!/story/12").as_deref(),
            Some("https://example.org/#!/story/12")
        );
    }

    #[test]
    fn a_subject_that_is_not_a_url_is_kept_and_an_empty_one_is_none() {
        assert_eq!(canonical_subject("  "), None);
        assert_eq!(
            canonical_subject(" isbn:978-0262510875 ").as_deref(),
            Some("isbn:978-0262510875")
        );
        assert_eq!(
            canonical_subject("a note title").as_deref(),
            Some("a note title")
        );
    }

    /// A URL assembled from plausible pieces, tracking parameters and
    /// fragments included, so the property exercises every rule.
    #[derive(Clone, Debug)]
    struct SomeUrl(String);

    impl Arbitrary for SomeUrl {
        fn arbitrary(g: &mut Gen) -> Self {
            let word = |g: &mut Gen| {
                let len = usize::arbitrary(g) % 8 + 1;
                (0..len)
                    .map(|_| *g.choose(b"abcXYZ019-_.%~").expect("non-empty") as char)
                    .collect::<String>()
            };
            let scheme = *g.choose(&["http", "https", "HTTP"]).expect("non-empty");
            let host = *g
                .choose(&[
                    "example.org",
                    "Example.ORG",
                    "youtu.be",
                    "www.youtube.com",
                    "m.youtube.com",
                    "news.example.com:443",
                    "localhost:8080",
                ])
                .expect("non-empty");
            let mut url = format!("{scheme}://{host}");
            let segments = usize::arbitrary(g) % 4;
            for _ in 0..segments {
                let seg = if bool::arbitrary(g) {
                    (*g.choose(&["watch", "shorts", "embed", "live"])
                        .expect("non-empty"))
                    .to_string()
                } else {
                    word(g)
                };
                url.push('/');
                url.push_str(&seg);
            }
            let params = usize::arbitrary(g) % 5;
            for n in 0..params {
                url.push(if n == 0 { '?' } else { '&' });
                let name = if bool::arbitrary(g) {
                    (*g.choose(&["utm_source", "v", "si", "a", "b", "feature", "t"])
                        .expect("non-empty"))
                    .to_string()
                } else {
                    word(g)
                };
                url.push_str(&format!("{name}={}", word(g)));
            }
            match u8::arbitrary(g) % 4 {
                0 => url.push_str(&format!("#{}", word(g))),
                1 => url.push_str(&format!("#/{}", word(g))),
                2 => url.push_str(&format!("#!{}", word(g))),
                _ => {}
            }
            SomeUrl(url)
        }
    }

    /// Found by the property below: a junk first `v` and an id after it.
    #[test]
    fn a_junk_v_before_the_id_is_the_video() {
        let raw = "https://m.youtube.com/watch/shorts?v=Z%9.b9&v=Xc-bb";
        let once = canonical_url(raw).expect("a url");
        assert_eq!(once, "https://www.youtube.com/watch?v=Xc-bb");
        assert_eq!(canonical_url(&once).as_deref(), Some(once.as_str()));
    }

    #[test]
    fn canonicalising_twice_is_canonicalising_once() {
        fn prop(url: SomeUrl) -> bool {
            match canonical_url(&url.0) {
                Some(once) => canonical_url(&once).as_deref() == Some(once.as_str()),
                None => true,
            }
        }
        QuickCheck::new()
            .tests(2000)
            .quickcheck(prop as fn(SomeUrl) -> bool);
    }

    #[test]
    fn canonical_subjects_are_idempotent_on_any_text() {
        fn prop(text: String) -> bool {
            match canonical_subject(&text) {
                Some(once) => canonical_subject(&once).as_deref() == Some(once.as_str()),
                None => true,
            }
        }
        QuickCheck::new()
            .tests(2000)
            .quickcheck(prop as fn(String) -> bool);
    }
}
