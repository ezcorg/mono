// SPDX-License-Identifier: AGPL-3.0-only
//! The `feed` layer against the captured fixtures (`fixtures/`, see its
//! README): what it lists must be what the reference reader that wrote
//! `MANIFEST.json` lists, and what it writes back must be what the page
//! can read.
// Test helpers outside `#[test]` functions: a fixture that does not load
// should stop the test where it fails (as `witmproxy`'s test files do).
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use std::collections::HashSet;

use quickcheck::{QuickCheck, TestResult};
use serde_json::Value;
use witmproxy_plugin_ytfilter::feed::{Feed, Item, ItemKind};

// ==============================================================================
// Fixture loading
// ==============================================================================

struct Fixture {
    name: String,
    content_type: String,
    body: Vec<u8>,
    manifest: Value,
}

impl Fixture {
    fn is_html(&self) -> bool {
        self.name.ends_with(".html")
    }

    fn is_mobile(&self) -> bool {
        self.name.starts_with("mobile-")
    }

    fn parse(&self) -> Feed {
        Feed::parse(&self.content_type, &self.body)
            .unwrap_or_else(|e| panic!("{}: {e}", self.name))
            .unwrap_or_else(|| panic!("{}: no payload found", self.name))
    }
}

fn fixtures() -> Vec<Fixture> {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures");
    let manifest: Value = serde_json::from_slice(
        &std::fs::read(format!("{dir}/MANIFEST.json")).expect("MANIFEST.json is present"),
    )
    .expect("MANIFEST.json is JSON");
    let entries = manifest.as_array().expect("the manifest is a list");
    assert_eq!(entries.len(), 20, "the capture kept 20 fixtures");
    entries
        .iter()
        .map(|entry| {
            let name = entry["file"]
                .as_str()
                .expect("each entry names its file")
                .to_owned();
            Fixture {
                body: std::fs::read(format!("{dir}/{name}"))
                    .expect("each listed fixture is present"),
                content_type: entry["content_type"]
                    .as_str()
                    .expect("each entry has a content type")
                    .to_owned(),
                manifest: entry.clone(),
                name,
            }
        })
        .collect()
}

// ==============================================================================
// What the manifest says each fixture holds
// ==============================================================================

/// `H:MM:SS` / `M:SS` to seconds, as `feed.py`'s `seconds_of` does.
fn seconds_of(text: &str) -> Option<u32> {
    let parts: Vec<&str> = text.split(':').collect();
    if !(2..=3).contains(&parts.len()) || parts[1..].iter().any(|p| p.len() != 2) {
        return None;
    }
    parts
        .iter()
        .try_fold(0u32, |acc, p| Some(acc * 60 + p.parse::<u32>().ok()?))
}

/// Why a manifest item is legitimately not one of ours, if it is not.
///
/// The reference reader lists every item-bearing renderer; `feed` skips
/// playlists, courses, mixes and channels by name (they are collections,
/// not videos to judge: TODO in `extract.rs`). A lockup is a collection
/// when its `content_id` (the playlist id) is not its `video_id` (the
/// first video): video lockups have the two equal.
fn skipped_because(entry: &Value) -> Option<&'static str> {
    match entry["type"].as_str()? {
        "channelRenderer" => Some("a channel"),
        "compactPlaylistRenderer" => Some("a playlist"),
        "lockupViewModel" if entry.get("content_id") != entry.get("video_id") => {
            Some("a playlist or course lockup")
        }
        _ => None,
    }
}

/// The page-level channel name of a channel's own grid, which `feed` fills
/// in where the manifest (per item, like the renderers) has none.
fn page_channel(fixture: &Fixture) -> Option<&'static str> {
    (fixture.name.ends_with("channel-videos.html")).then_some("Veritasium")
}

fn expected_item(fixture: &Fixture, entry: &Value) -> Item {
    let text = |k: &str| entry.get(k).and_then(Value::as_str).map(str::to_owned);
    let badges: Vec<String> = entry
        .get("badges")
        .and_then(Value::as_array)
        .map(|b| {
            b.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let renderer = entry["type"].as_str().expect("every item has a type");
    let kind = if renderer == "shortsLockupViewModel"
        || entry.get("is_short") == Some(&Value::Bool(true))
    {
        ItemKind::Short
    } else if badges.iter().any(|b| b == "LIVE") {
        ItemKind::Live
    } else {
        ItemKind::Video
    };
    Item {
        id: text("video_id").expect("every video has an id"),
        title: text("title").expect("every item has a title"),
        // The difference with the manifest, asserted: on a channel's own
        // grid the item has no channel and the page supplies it.
        channel: text("channel").or_else(|| page_channel(fixture).map(str::to_owned)),
        duration_seconds: text("duration").as_deref().and_then(seconds_of),
        // The manifest does not record snippets; checked separately below.
        snippet: None,
        kind,
        views: text("views"),
        age: text("published"),
        badges,
        // Compared by name below; `Item` holds a `'static` str.
        renderer: "",
    }
}

#[test]
fn every_fixture_lists_the_manifests_items() {
    let mut report = Vec::new();
    for fixture in fixtures() {
        let feed = fixture.parse();
        let entries = fixture.manifest["items"]
            .as_array()
            .expect("items is a list");
        assert_eq!(
            fixture.manifest["feed_items"].as_u64(),
            Some(entries.len() as u64),
            "{}: the manifest counts what it lists",
            fixture.name
        );

        let mut skipped = Vec::new();
        let mut expected = Vec::new();
        for entry in entries {
            match skipped_because(entry) {
                Some(why) => skipped.push(why),
                None => expected.push((
                    entry["type"].as_str().expect("typed"),
                    expected_item(&fixture, entry),
                )),
            }
        }

        let got = feed.items();
        assert_eq!(
            got.len(),
            expected.len(),
            "{}: {} items listed, manifest has {} of which {} skipped ({skipped:?})",
            fixture.name,
            got.len(),
            entries.len(),
            skipped.len()
        );
        for (i, (item, (renderer, want))) in got.iter().zip(&expected).enumerate() {
            assert_eq!(
                item.renderer, *renderer,
                "{} item {i}: renderer",
                fixture.name
            );
            let item = Item {
                snippet: None,
                renderer: "",
                ..item.clone()
            };
            assert_eq!(&item, want, "{} item {i}", fixture.name);
        }
        report.push(format!(
            "{}: {} listed, manifest {} ({} skipped)",
            fixture.name,
            got.len(),
            entries.len(),
            skipped.len()
        ));
    }
    // `cargo test -- --nocapture` shows the per-fixture counts.
    println!("{}", report.join("\n"));
}

#[test]
fn skipped_collections_are_the_ones_the_report_names() {
    let skipped: Vec<(String, usize)> = fixtures()
        .iter()
        .map(|f| {
            let n = f.manifest["items"]
                .as_array()
                .expect("a list")
                .iter()
                .filter(|e| skipped_because(e).is_some())
                .count();
            (f.name.clone(), n)
        })
        .filter(|(_, n)| *n > 0)
        .collect();
    // REPORT.md: 6 playlists/courses in the rust search, a channel and 3
    // more in its continuation, one playlist in mobile watch-next. And one
    // the report does not mention: the live watch-next continuation's 20
    // lockups are 19 videos and a playlist ("View full playlist").
    assert_eq!(
        skipped,
        [
            ("desktop-search-rust.html".to_owned(), 6),
            ("desktop-search-rust.continuation.json".to_owned(), 4),
            ("desktop-watch-next-live.continuation.json".to_owned(), 1),
            ("mobile-watch.html".to_owned(), 1),
        ]
    );
}

#[test]
fn search_items_carry_their_snippet() {
    let fixture = fixtures()
        .into_iter()
        .find(|f| f.name == "desktop-search-rust.html")
        .expect("present");
    let feed = fixture.parse();
    let with_snippet = feed
        .items()
        .iter()
        .filter(|i| {
            i.renderer == "videoRenderer" && i.snippet.as_deref().is_some_and(|s| !s.is_empty())
        })
        .count();
    assert!(with_snippet > 0, "desktop search has description snippets");
    assert!(
        feed.items()
            .iter()
            .filter(|i| i.renderer != "videoRenderer")
            .all(|i| i.snippet.is_none())
    );
}

// ==============================================================================
// Writing back
// ==============================================================================

#[test]
fn nothing_removed_is_the_original_bytes() {
    for fixture in fixtures() {
        let mut feed = fixture.parse();
        assert_eq!(feed.remove(&HashSet::new()), 0);
        assert!(!feed.mark("no-such-id", "[x] "), "{}", fixture.name);
        assert!(
            feed.encode() == fixture.body,
            "{}: bytes changed",
            fixture.name
        );
    }
}

/// Where the payload is in a fixture page: from just after
/// `var ytInitialData = ` (and its quote, on mobile) to the end of that
/// script. Computed here independently of `feed`'s own locator.
fn payload_region(fixture: &Fixture) -> (usize, usize) {
    let text = std::str::from_utf8(&fixture.body).expect("fixtures are UTF-8");
    let marker = "var ytInitialData = ";
    let start = text.find(marker).expect("pages assign ytInitialData") + marker.len();
    let end = start + text[start..].find("</script>").expect("the script closes");
    (start, end)
}

fn ids(feed: &Feed) -> Vec<String> {
    feed.items().iter().map(|i| i.id.clone()).collect()
}

/// The last element of every `continuationItems` list, and of every list
/// holding a `continuationItemRenderer` at all, must still be one.
fn continuation_is_last(json: &Value) -> bool {
    match json {
        Value::Array(elements) => {
            let has = elements
                .iter()
                .any(|e| e.get("continuationItemRenderer").is_some());
            let last = elements
                .last()
                .is_some_and(|e| e.get("continuationItemRenderer").is_some());
            (!has || last) && elements.iter().all(continuation_is_last)
        }
        Value::Object(members) => members.values().all(continuation_is_last),
        _ => true,
    }
}

fn count_continuations(text: &str) -> usize {
    // On mobile pages the key is `\x22continuationItemRenderer\x22`.
    text.matches("continuationItemRenderer").count()
}

#[test]
fn removing_an_item_round_trips() {
    for fixture in fixtures() {
        let feed = fixture.parse();
        let before = ids(&feed);
        // The middle item: never the first or last of a list in these
        // fixtures, so removal has a separator on each side.
        let Some(victim) = before.get(before.len() / 2).cloned() else {
            continue;
        };
        let mut feed = feed;
        let occurrences = before.iter().filter(|i| **i == victim).count();
        assert_eq!(feed.remove(&HashSet::from([victim.clone()])), occurrences);
        let out = feed.encode();
        assert!(out != fixture.body, "{}: something changed", fixture.name);

        let again = Feed::parse(&fixture.content_type, &out)
            .unwrap_or_else(|e| panic!("{}: output does not parse: {e}", fixture.name))
            .expect("still a payload");
        let want: Vec<String> = before.iter().filter(|i| **i != victim).cloned().collect();
        assert_eq!(
            ids(&again),
            want,
            "{}: the same items minus one",
            fixture.name
        );

        let out_text = std::str::from_utf8(&out).expect("output is UTF-8");
        let in_text = std::str::from_utf8(&fixture.body).expect("fixtures are UTF-8");
        assert_eq!(
            count_continuations(out_text),
            count_continuations(in_text),
            "{}: continuations stay",
            fixture.name
        );

        if fixture.is_html() {
            // Outside the payload, byte for byte: the bytes that differ
            // lie within the assignment's value.
            let (start, end) = payload_region(&fixture);
            let common_prefix = out
                .iter()
                .zip(&fixture.body)
                .take_while(|(a, b)| a == b)
                .count();
            let common_suffix = out
                .iter()
                .rev()
                .zip(fixture.body.iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            assert!(
                common_prefix >= start,
                "{}: changed before the payload",
                fixture.name
            );
            assert!(
                fixture.body.len() - common_suffix <= end,
                "{}: changed after the payload",
                fixture.name
            );
            if !fixture.is_mobile() {
                // The desktop payload stays an object literal followed by `;`.
                assert_eq!(out_text[start..].chars().next(), Some('{'));
                assert!(out_text[..out.len() - (fixture.body.len() - end)].ends_with("};"));
            }
        } else {
            let json: Value = serde_json::from_slice(&out).expect("a JSON body stays JSON");
            assert!(
                continuation_is_last(&json),
                "{}: continuation still last",
                fixture.name
            );
        }
    }
}

#[test]
fn desktop_output_keeps_script_breaking_characters_escaped() {
    // The knife search's titles contain `&` ("Cooking & Knives"); a mark
    // with `<>&` in it must come out escaped, so it cannot end the script.
    let fixture = fixtures()
        .into_iter()
        .find(|f| f.name == "desktop-search-knife.html")
        .expect("present");
    let mut feed = fixture.parse();
    let id = feed.items()[0].id.clone();
    assert!(feed.mark(&id, "</script><b>&amp; "));
    let out = feed.encode();
    let text = std::str::from_utf8(&out).expect("UTF-8");
    let (start, _) = payload_region(&fixture);
    let script = &text[start..start + text[start..].find("</script>").expect("closes")];
    assert!(script.contains("\\u003c/script\\u003e\\u003cb\\u003e\\u0026amp; "));
    let again = Feed::parse(&fixture.content_type, &out)
        .expect("parses")
        .expect("a payload");
    assert!(again.items()[0].title.starts_with("</script><b>&amp; "));
}

#[test]
fn mobile_output_is_still_a_string_literal() {
    for fixture in fixtures()
        .into_iter()
        .filter(|f| f.is_mobile() && f.is_html())
    {
        let mut feed = fixture.parse();
        let Some(first) = feed.items().first().map(|i| i.id.clone()) else {
            continue;
        };
        assert!(feed.mark(&first, "[bait] \"quoted\" {braces} 'apostrophe' / \\ "));
        feed.remove(&HashSet::from([feed
            .items()
            .last()
            .expect("has items")
            .id
            .clone()]));
        let out = feed.encode();
        let text = std::str::from_utf8(&out).expect("UTF-8");
        let (start, end) = payload_region(&fixture);
        let tail = fixture.body.len() - end;
        let literal = &text[start..text.len() - tail];
        // `'…';` with no raw quote, brace or bracket in between.
        assert!(
            literal.starts_with("'\\x7b") && literal.ends_with("\\x7d';"),
            "{}",
            fixture.name
        );
        let inner = &literal[1..literal.len() - 2];
        assert!(
            !inner.contains(['\'', '"', '{', '}', '[', ']', '<', '>']),
            "{}",
            fixture.name
        );
        let again = Feed::parse(&fixture.content_type, &out)
            .expect("parses")
            .expect("a payload");
        assert!(
            again.items()[0]
                .title
                .starts_with("[bait] \"quoted\" {braces} 'apostrophe' / \\ ")
        );
    }
}

// ==============================================================================
// What is never listed or touched
// ==============================================================================

/// A `/youtubei/v1/next` response as YouTube sends it on a scroll: related
/// videos, and comments in the same response under `comments-section`.
/// The comment side carries video renderers too (a hypothetical, but the
/// kind of thing a generic walk would trip over): they must be invisible.
const NEXT_WITH_COMMENTS: &str = r#"{"onResponseReceivedEndpoints":[
{"appendContinuationItemsAction":{"targetId":"watch-next-feed","continuationItems":[
 {"lockupViewModel":{"contentId":"Bnc9hDiMeP0","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"How Rust Ownership Works"}}}}},
 {"adSlotRenderer":{"fulfillmentContent":{"fulfilledLayout":{"inFeedAdLayoutRenderer":{"renderingContent":{"videoRenderer":{"videoId":"AdVideo0001","title":{"runs":[{"text":"Buy a knife"}]}}}}}}}},
 {"searchPyvRenderer":{"ads":[{"videoRenderer":{"videoId":"AdVideo0002","title":{"runs":[{"text":"Promoted"}]}}}]}},
 {"continuationItemRenderer":{"trigger":"CONTINUATION_TRIGGER_ON_ITEM_SHOWN"}}]}},
{"reloadContinuationItemsCommand":{"targetId":"comments-section","slot":"RELOAD_CONTINUATION_SLOT_BODY","continuationItems":[
 {"commentThreadRenderer":{"comment":{"commentRenderer":{"contentText":{"runs":[{"text":"great video"}]}}}}},
 {"videoRenderer":{"videoId":"Bnc9hDiMeP0","title":{"runs":[{"text":"How Rust Ownership Works"}]}}},
 {"videoWithContextRenderer":{"videoId":"CommentVid1","headline":{"runs":[{"text":"in a comment"}]}}}]}},
{"appendContinuationItemsAction":{"targetId":"comments-section","continuationItems":[
 {"lockupViewModel":{"contentId":"CommentVid2","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"also in comments"}}}}}]}}
]}"#;

#[test]
fn comments_and_ads_are_never_listed_or_touched() {
    let body = NEXT_WITH_COMMENTS.as_bytes();
    let mut feed = Feed::parse("application/json; charset=UTF-8", body)
        .expect("valid")
        .expect("a payload");
    assert_eq!(ids(&feed), ["Bnc9hDiMeP0"], "only the related video");

    // Removing that id (which also appears under comments) and every id
    // the comments and ads hold changes only the related list.
    let all = HashSet::from(
        [
            "Bnc9hDiMeP0",
            "AdVideo0001",
            "AdVideo0002",
            "CommentVid1",
            "CommentVid2",
        ]
        .map(str::to_owned),
    );
    assert_eq!(feed.remove(&all), 1);
    let out: Value = serde_json::from_slice(&feed.encode()).expect("JSON");
    let mut want: Value = serde_json::from_str(NEXT_WITH_COMMENTS).expect("JSON");
    want["onResponseReceivedEndpoints"][0]["appendContinuationItemsAction"]["continuationItems"]
        .as_array_mut()
        .expect("a list")
        .remove(0);
    assert_eq!(out, want);
}

#[test]
fn fixture_ads_are_not_listed() {
    // Desktop search and watch hold ads (`adSlotRenderer`, some under
    // `searchPyvRenderer`); the counts above already match the manifest,
    // which skips them; check the renderer names on top.
    for fixture in fixtures() {
        let text = String::from_utf8_lossy(&fixture.body);
        if !text.contains("adSlotRenderer") {
            continue;
        }
        let feed = fixture.parse();
        assert!(
            feed.items()
                .iter()
                .all(|i| !i.renderer.contains("ad") && !i.id.is_empty()),
            "{}",
            fixture.name
        );
    }
}

// ==============================================================================
// Shorts shelves
// ==============================================================================

#[test]
fn removing_every_short_in_a_shelf_removes_the_shelf() {
    for name in [
        "desktop-search-knife.html",
        "mobile-search-knife.html",
        "desktop-search-shocking.continuation.json",
    ] {
        let fixture = fixtures()
            .into_iter()
            .find(|f| f.name == name)
            .expect("present");
        let shelves_in = |body: &[u8]| {
            String::from_utf8_lossy(body)
                .matches("gridShelfViewModel")
                .count()
        };
        let before = shelves_in(&fixture.body);
        assert!(before >= 2, "{name}: has Shorts shelves");

        // One Short gone: its shelf stays.
        let mut feed = fixture.parse();
        let shorts: Vec<&Item> = feed
            .items()
            .iter()
            .filter(|i| i.renderer == "shortsLockupViewModel")
            .collect();
        let one = HashSet::from([shorts[0].id.clone()]);
        let all: HashSet<String> = shorts.iter().map(|i| i.id.clone()).collect();
        feed.remove(&one);
        assert_eq!(
            shelves_in(&feed.encode()),
            before,
            "{name}: one Short out, shelf stays"
        );

        // Every Short gone: every shelf goes, sections and the
        // continuation stay, and the Shorts posing as videos go too.
        let mut feed = fixture.parse();
        let videos_before = feed
            .items()
            .iter()
            .filter(|i| i.kind != ItemKind::Short)
            .count();
        feed.remove(&all);
        let out = feed.encode();
        assert_eq!(shelves_in(&out), 0, "{name}: no shelf left");
        let again = Feed::parse(&fixture.content_type, &out)
            .expect("parses")
            .expect("a payload");
        assert!(
            again
                .items()
                .iter()
                .all(|i| i.renderer != "shortsLockupViewModel")
        );
        assert!(
            again
                .items()
                .iter()
                .filter(|i| i.kind != ItemKind::Short)
                .count()
                <= videos_before
        );
        let text = String::from_utf8_lossy(&out);
        assert_eq!(
            count_continuations(&text),
            count_continuations(&String::from_utf8_lossy(&fixture.body))
        );
        assert_eq!(
            text.matches("itemSectionRenderer").count(),
            String::from_utf8_lossy(&fixture.body)
                .matches("itemSectionRenderer")
                .count(),
            "{name}: sections stay"
        );
    }
}

#[test]
fn an_emptied_section_stays() {
    // Remove everything from the mobile watch-next continuation: the list
    // is left holding only its continuation, which the page then fetches.
    let fixture = fixtures()
        .into_iter()
        .find(|f| f.name == "desktop-watch-next.continuation.json")
        .expect("present");
    let mut feed = fixture.parse();
    let all: HashSet<String> = ids(&feed).into_iter().collect();
    assert_eq!(feed.remove(&all), 20);
    let out: Value = serde_json::from_slice(&feed.encode()).expect("JSON");
    let actions = out["onResponseReceivedEndpoints"]
        .as_array()
        .expect("a list");
    let items = actions
        .iter()
        .find_map(|a| a["appendContinuationItemsAction"]["continuationItems"].as_array())
        .expect("the related list");
    assert_eq!(items.len(), 1);
    assert!(items[0].get("continuationItemRenderer").is_some());
}

// ==============================================================================
// Hostile and unexpected input
// ==============================================================================

#[test]
fn what_is_not_a_feed_is_none() {
    assert_eq!(
        Feed::parse("image/png", b"\x89PNG").map(|f| f.is_none()),
        Ok(true)
    );
    assert_eq!(
        Feed::parse("text/html", b"<html>no payload</html>").map(|f| f.is_none()),
        Ok(true)
    );
    assert_eq!(
        Feed::parse("application/json; charset=latin1", b"{}").map(|f| f.is_none()),
        Ok(true)
    );
    let huge = vec![b' '; witmproxy_plugin_ytfilter::feed::MAX_BODY_BYTES + 1];
    assert_eq!(
        Feed::parse("application/json", &huge).map(|f| f.is_none()),
        Ok(true)
    );
    // A title cannot fake the assignment: only one that opens a script
    // counts, and the real one comes later.
    let page = br#"<p>var ytInitialData = {"videoRenderer":1}</p><script nonce="n">var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"real0000001","title":{"simpleText":"Real"}}}]};</script>"#;
    let feed = Feed::parse("text/html; charset=utf-8", page)
        .expect("valid")
        .expect("found");
    assert_eq!(ids(&feed), ["real0000001"]);
}

#[test]
fn malformed_payloads_are_errors_not_panics() {
    for (content_type, body) in [
        ("application/json", &b"{\"a\":"[..]),
        ("application/json", b"\xff\xfe{}"),
        ("text/html", b"<script>var ytInitialData = {\"a\":[1,2"),
        ("text/html", b"<script>var ytInitialData = '\\x7b"),
        (
            "text/html",
            b"<script>var ytInitialData = '\\x7b\\x7d\n';</script>",
        ),
        (
            "text/html",
            b"<script>var ytInitialData = '\\x7b\\xzz\\x7d';</script>",
        ),
        (
            "text/html",
            b"<script>var ytInitialData = '\\x7b\\x22a\\x22:\\x7d';</script>",
        ),
        (
            "text/html",
            b"<script>var ytInitialData = {\"t\":\"\xff\"};</script>",
        ),
    ] {
        assert!(
            Feed::parse(content_type, body).is_err(),
            "accepted {:?}",
            String::from_utf8_lossy(body)
        );
    }
    let deep = format!(
        "<script>var ytInitialData = {{\"a\":{};</script>",
        "[".repeat(100_000)
    );
    assert!(Feed::parse("text/html", deep.as_bytes()).is_err());
}

#[test]
fn arbitrary_bytes_never_panic() {
    fn prop(body: Vec<u8>, which: u8) -> bool {
        // Bare bytes, and bytes behind each form of the assignment, so
        // the generator reaches the parsers and not only the locator.
        let prefixes: [&[u8]; 3] = [
            b"",
            b"<script>var ytInitialData = {",
            b"<script>var ytInitialData = '",
        ];
        let mut input = prefixes[which as usize % 3].to_vec();
        input.extend_from_slice(&body);
        for content_type in ["application/json", "text/html"] {
            if let Ok(Some(mut feed)) = Feed::parse(content_type, &input) {
                let first = feed.items().first().map(|i| i.id.clone());
                if let Some(id) = first {
                    feed.mark(&id, "[x] ");
                    feed.remove(&HashSet::from([id]));
                }
                let _ = feed.encode();
            }
        }
        true
    }
    QuickCheck::new()
        .tests(2000)
        .quickcheck(prop as fn(Vec<u8>, u8) -> bool);
}

/// Arbitrary JSON, shaped now and then like a feed so that the walk and
/// the extractors see their renderer names with the wrong things in them.
#[derive(Debug, Clone)]
struct ArbitraryJson(Value);

impl quickcheck::Arbitrary for ArbitraryJson {
    fn arbitrary(g: &mut quickcheck::Gen) -> Self {
        const KEYS: &[&str] = &[
            "videoRenderer",
            "lockupViewModel",
            "shortsLockupViewModel",
            "videoWithContextRenderer",
            "compactVideoRenderer",
            "richItemRenderer",
            "richSectionRenderer",
            "content",
            "gridShelfViewModel",
            "contents",
            "videoId",
            "contentId",
            "contentType",
            "title",
            "runs",
            "text",
            "simpleText",
            "headline",
            "label",
            "targetId",
            "metadata",
            "lengthText",
            "badges",
        ];
        fn value(g: &mut quickcheck::Gen, depth: usize) -> Value {
            let choice = u8::arbitrary(g) % if depth > 6 { 4 } else { 7 };
            match choice {
                0 => Value::Null,
                1 => Value::from(i32::arbitrary(g)),
                2 => Value::from(
                    *g.choose(&["LOCKUP_CONTENT_TYPE_VIDEO", "1:23", "comments-section", "x"])
                        .expect("non-empty"),
                ),
                3 => Value::String(String::arbitrary(g)),
                4 | 5 => Value::Array(
                    (0..u8::arbitrary(g) % 4)
                        .map(|_| value(g, depth + 1))
                        .collect(),
                ),
                _ => Value::Object(
                    (0..u8::arbitrary(g) % 4)
                        .map(|_| {
                            (
                                (*g.choose(KEYS).expect("non-empty")).to_owned(),
                                value(g, depth + 1),
                            )
                        })
                        .collect(),
                ),
            }
        }
        ArbitraryJson(value(g, 0))
    }
}

#[test]
fn arbitrary_json_never_panics_and_absent_ids_change_nothing() {
    fn prop(json: ArbitraryJson) -> TestResult {
        let text = serde_json::to_string(&json.0).expect("serialises");
        // As a body, and as a desktop page. (A mobile page would need the
        // `\x` encoder to build it, testing the encoder against itself; the
        // codec's own tests cover that form.)
        let page = format!("<script nonce=\"n\">var ytInitialData = {text};</script>");
        let inputs: [(&str, &[u8]); 2] = [
            ("application/json", text.as_bytes()),
            ("text/html", page.as_bytes()),
        ];
        for (content_type, body) in inputs {
            let feed = match Feed::parse(content_type, body) {
                Ok(Some(feed)) => feed,
                Ok(None) => {
                    if content_type == "text/html" && !text.starts_with('{') {
                        continue; // not an object literal: not ours
                    }
                    return TestResult::failed();
                }
                Err(_) => return TestResult::failed(),
            };
            let mut feed = feed;
            let absent = HashSet::from(["not-an-id-anywhere".to_owned()]);
            if feed.remove(&absent) != 0 || feed.mark("not-an-id-anywhere", "[x] ") {
                return TestResult::failed();
            }
            if feed.encode() != body {
                return TestResult::failed();
            }
            // And removing what is there still gives JSON that parses.
            let mut feed = Feed::parse(content_type, body)
                .expect("parsed once")
                .expect("parsed once");
            let present: HashSet<String> = feed.items().iter().map(|i| i.id.clone()).collect();
            feed.remove(&present);
            let out = feed.encode();
            match Feed::parse(content_type, &out) {
                Ok(Some(again)) if again.items().is_empty() => {}
                _ => return TestResult::failed(),
            }
        }
        TestResult::passed()
    }
    QuickCheck::new()
        .tests(1000)
        .quickcheck(prop as fn(ArbitraryJson) -> TestResult);
}
