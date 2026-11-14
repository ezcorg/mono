// SPDX-License-Identifier: AGPL-3.0-only
//! Tests that need to see the payload JSON itself (the fixture tests in
//! `tests/fixtures.rs` only use the public surface).

use super::*;
use serde_json::Value;

fn fixture(name: &str) -> (&'static str, Vec<u8>) {
    let path = format!("{}/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    let body = std::fs::read(path).expect("fixture is present");
    let content_type = if name.ends_with(".html") {
        "text/html; charset=utf-8"
    } else {
        "application/json; charset=UTF-8"
    };
    (content_type, body)
}

fn parse(content_type: &str, body: &[u8]) -> Feed {
    Feed::parse(content_type, body)
        .expect("parses")
        .expect("has a payload")
}

fn payload(feed: &Feed) -> Value {
    serde_json::from_str(&feed.json).expect("the payload is JSON")
}

/// Every string leaf that differs between two JSON trees of the same
/// shape, with its path; `Err` when the shapes differ at all.
fn string_diffs(
    a: &Value,
    b: &Value,
    path: &mut Vec<String>,
    out: &mut Vec<(String, String, String)>,
) -> Result<(), String> {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            if x.len() != y.len() || x.keys().zip(y.keys()).any(|(p, q)| p != q) {
                return Err(format!("keys differ at {}", path.join(".")));
            }
            for (key, value) in x {
                path.push(key.clone());
                string_diffs(value, &y[key], path, out)?;
                path.pop();
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                return Err(format!("lengths differ at {}", path.join(".")));
            }
            for (i, (p, q)) in x.iter().zip(y).enumerate() {
                path.push(i.to_string());
                string_diffs(p, q, path, out)?;
                path.pop();
            }
        }
        (Value::String(x), Value::String(y)) if x != y => {
            out.push((path.join("."), x.clone(), y.clone()))
        }
        _ if a == b => {}
        _ => return Err(format!("values differ at {}", path.join("."))),
    }
    Ok(())
}

#[test]
fn mark_prefixes_the_title_everywhere_and_nothing_else() {
    const PREFIX: &str = "[clickbait] ";
    // Per renderer: the fixture, and where the title shows (from the
    // survey of every string holding a title in REPORT.md's renderers).
    let cases: &[(&str, &str, &[&str])] = &[
        (
            "desktop-search-rust.html",
            "videoRenderer",
            &[
                "title.runs.0.text",
                "title.accessibility.accessibilityData.label",
            ],
        ),
        (
            "desktop-watch.html",
            "lockupViewModel",
            &[
                "metadata.lockupMetadataViewModel.title.content",
                "rendererContext.accessibilityContext.label",
            ],
        ),
        (
            "desktop-search-knife.html",
            "shortsLockupViewModel",
            &["overlayMetadata.primaryText.content", "accessibilityText"],
        ),
        (
            "mobile-search-knife.html",
            "videoWithContextRenderer",
            &[
                "headline.runs.0.text",
                "headline.accessibility.accessibilityData.label",
                "accessibility.accessibilityData.label",
            ],
        ),
        (
            "mobile-search-knife.continuation.json",
            "shortsLockupViewModel",
            &["overlayMetadata.primaryText.content", "accessibilityText"],
        ),
        (
            "mobile-channel-videos.html",
            "compactVideoRenderer",
            &[
                "title.runs.0.text",
                "title.accessibility.accessibilityData.label",
                "accessibility.accessibilityData.label",
            ],
        ),
    ];
    for (name, renderer, places) in cases {
        let (content_type, body) = fixture(name);
        let original = parse(content_type, &body);
        let item = original
            .items()
            .iter()
            .find(|i| i.renderer == *renderer)
            .expect("the fixture has this renderer")
            .clone();
        let occurrences = original.items().iter().filter(|i| i.id == item.id).count();

        let mut marked = original.clone();
        assert!(marked.mark(&item.id, PREFIX));
        let out = marked.encode();
        let again = parse(content_type, &out);

        let mut diffs = Vec::new();
        string_diffs(
            &payload(&original),
            &payload(&again),
            &mut Vec::new(),
            &mut diffs,
        )
        .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(
            diffs.len(),
            places.len() * occurrences,
            "{name}: {diffs:#?}"
        );
        for (path, old, new) in &diffs {
            assert_eq!(*new, format!("{PREFIX}{old}"), "{name}: {path}");
            assert!(
                places
                    .iter()
                    .any(|p| path.ends_with(&format!(".{renderer}.{p}"))),
                "{name}: {path} is not a title place"
            );
        }

        // The listed items are the same but for the marked title.
        let want: Vec<Item> = original
            .items()
            .iter()
            .map(|i| Item {
                title: if i.id == item.id {
                    format!("{PREFIX}{}", i.title)
                } else {
                    i.title.clone()
                },
                ..i.clone()
            })
            .collect();
        assert_eq!(again.items(), want.as_slice(), "{name}");
    }
}

#[test]
fn marking_twice_prefixes_twice_and_marking_nothing_is_untouched() {
    let (content_type, body) = fixture("desktop-watch-next.continuation.json");
    let mut feed = parse(content_type, &body);
    let id = feed.items()[3].id.clone();
    assert!(feed.mark(&id, "B "));
    assert!(feed.mark(&id, "A "));
    assert!(feed.items()[3].title.starts_with("A B "));
    let again = parse(content_type, &feed.encode());
    assert!(again.items()[3].title.starts_with("A B "));

    let mut feed = parse(content_type, &body);
    assert!(feed.mark(&id, ""), "found, even with nothing to add");
    assert!(feed.encode() == body);
}

#[test]
fn the_page_supplies_the_channel_on_its_own_grid() {
    for name in ["desktop-channel-videos.html", "mobile-channel-videos.html"] {
        let (content_type, body) = fixture(name);
        let feed = parse(content_type, &body);
        assert!(
            feed.items()
                .iter()
                .all(|i| i.channel.as_deref() == Some("Veritasium")),
            "{name}"
        );
    }
    // The continuation has no page around it.
    let (content_type, body) = fixture("desktop-channel-videos.continuation.json");
    assert!(
        parse(content_type, &body)
            .items()
            .iter()
            .all(|i| i.channel.is_none())
    );
}

#[test]
fn the_player_response_is_never_read() {
    // On the desktop watch page `ytInitialPlayerResponse` comes first and
    // its script continues after the JSON; the payload must be the
    // `ytInitialData` one, read to the end of its value only.
    let (content_type, body) = fixture("desktop-watch.html");
    let feed = parse(content_type, &body);
    let Source::Html { span, form, .. } = &feed.source else {
        panic!("a page");
    };
    assert_eq!(*form, Form::Object);
    let text = std::str::from_utf8(&body).expect("UTF-8");
    let player = text
        .find("var ytInitialPlayerResponse = ")
        .expect("the watch page has one");
    let data = text
        .find("var ytInitialData = ")
        .expect("and ytInitialData");
    assert!(player < data && span.start == data + "var ytInitialData = ".len());
    assert!(text[span.end..].starts_with(";</script>"));
    assert!(payload(&feed).get("contents").is_some());
}

#[test]
fn locates_every_spelling_of_the_assignment() {
    for page in [
        "<script>var ytInitialData = {\"a\":1};</script>",
        "<SCRIPT nonce=\"x\">\n  window[\"ytInitialData\"] = {\"a\":1};</SCRIPT>",
        "<script >window['ytInitialData']={\"a\":1};</script>",
        "<script>var ytInitialData = '\\x7b\\x22a\\x22:1\\x7d';</script>",
        "<script>var ytInitialData = null;</script><script>var ytInitialData = {\"a\":1};</script>",
    ] {
        let feed = parse("text/html", page.as_bytes());
        assert_eq!(payload(&feed), serde_json::json!({"a": 1}), "{page}");
    }
    for not_ours in [
        "<script>var ytInitialDataX = {\"a\":1};</script>",
        "<scripts>var ytInitialData = {\"a\":1};</scripts>",
        "<script>window['ytInitialData'] = JSON.parse(window['ytInitialData']);</script>",
        "<script>var ytInitialPlayerResponse = {\"a\":1};</script>",
    ] {
        assert!(
            Feed::parse("text/html", not_ours.as_bytes())
                .expect("not an error")
                .is_none(),
            "{not_ours}"
        );
    }
}

/// Review finding A8: a shelf used to count as empty when none of its
/// *extracted* items remained, so a shelf holding one Short beside things
/// the walk does not extract (a playlist, a post) went whole with that one
/// Short. It goes only when its item array has no elements left.
#[test]
fn a_shelf_goes_only_when_its_array_is_empty() {
    let short = |id: &str| {
        format!(
            r#"{{"shortsLockupViewModel":{{"onTap":{{"innertubeCommand":{{"reelWatchEndpoint":{{"videoId":"{id}"}}}}}},"overlayMetadata":{{"primaryText":{{"content":"Short {id}"}}}}}}}}"#
        )
    };
    let playlist =
        r#"{"lockupViewModel":{"contentType":"LOCKUP_CONTENT_TYPE_PLAYLIST","contentId":"PLx"}}"#;
    let post = r#"{"backstagePostThreadRenderer":{"post":{}}}"#;
    let page = |shelf_contents: &[String]| {
        format!(
            r#"{{"contents":[{{"itemSectionRenderer":{{"contents":[{{"gridShelfViewModel":{{"contents":[{}]}}}},{{"continuationItemRenderer":{{}}}}]}}}}]}}"#,
            shelf_contents.join(",")
        )
    };
    let gone = HashSet::from(["aaaaaaaaaaa".to_owned()]);

    // One Short beside a playlist and a post: the Short goes, the shelf
    // and its other members stay.
    let mixed = page(&[short("aaaaaaaaaaa"), playlist.to_owned(), post.to_owned()]);
    let mut feed = parse("application/json", mixed.as_bytes());
    assert_eq!(feed.items().len(), 1, "only the Short is an item");
    assert_eq!(feed.remove(&gone), 1);
    let out: Value = serde_json::from_slice(&feed.encode()).expect("JSON");
    let section = &out["contents"][0]["itemSectionRenderer"]["contents"];
    let shelf = &section[0]["gridShelfViewModel"]["contents"];
    assert_eq!(
        shelf.as_array().map(Vec::len),
        Some(2),
        "the shelf stays with its playlist and post: {out}"
    );
    assert!(section[1].get("continuationItemRenderer").is_some());

    // The same shelf with the Short alone: it goes with it.
    let alone = page(&[short("aaaaaaaaaaa")]);
    let mut feed = parse("application/json", alone.as_bytes());
    assert_eq!(feed.remove(&gone), 1);
    let out: Value = serde_json::from_slice(&feed.encode()).expect("JSON");
    let section = &out["contents"][0]["itemSectionRenderer"]["contents"];
    assert_eq!(section.as_array().map(Vec::len), Some(1), "{out}");
    assert!(section[0].get("continuationItemRenderer").is_some());

    // Two Shorts, one removed: the shelf stays; then the other: it goes.
    let two = page(&[short("aaaaaaaaaaa"), short("bbbbbbbbbbb")]);
    let mut feed = parse("application/json", two.as_bytes());
    assert_eq!(feed.remove(&gone), 1);
    assert_eq!(feed.remove(&HashSet::from(["bbbbbbbbbbb".to_owned()])), 1);
    let out: Value = serde_json::from_slice(&feed.encode()).expect("JSON");
    let section = &out["contents"][0]["itemSectionRenderer"]["contents"];
    assert_eq!(section.as_array().map(Vec::len), Some(1), "{out}");
}
