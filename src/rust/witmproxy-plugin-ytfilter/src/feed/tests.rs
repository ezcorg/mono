// SPDX-License-Identifier: AGPL-3.0-only
//! Tests that need to see the payload JSON itself (the fixture tests in
//! `tests/fixtures.rs` only use the public surface).

use super::*;
use crate::filter::Off;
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

/// Code critique 8: a title near the 1 KiB cap, marked, read back as
/// capped again; the item the plugin kept must be capped the same, or
/// the read-back check sends the original bytes and logs an `encode`
/// failure that is not one.
#[test]
fn a_long_title_marked_reads_back_as_kept() {
    let title = "é".repeat(MAX_TEXT_BYTES / 2 - 1);
    let body = format!(
        r#"{{"onResponseReceivedEndpoints":[{{"appendContinuationItemsAction":{{"continuationItems":[
        {{"videoWithContextRenderer":{{"videoId":"dQw4w9WgXcQ","headline":{{"runs":[{{"text":"{title}"}}]}}}}}}]}}}}]}}"#
    );
    let mut feed = parse("application/json", body.as_bytes());
    assert!(feed.mark("dQw4w9WgXcQ", "[clickbait 1000] "));
    assert!(feed.items()[0].title.len() <= MAX_TEXT_BYTES);
    let out = feed
        .encode_checked("application/json")
        .expect("the marked feed reads back as the plugin keeps it");
    let again = parse("application/json", &out);
    assert!(again.items()[0].title.starts_with("[clickbait 1000] é"));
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

/// Y1: on a channel's own grid a members-only video's lockup has no
/// views: its first row is the age alone, its second the "Members only"
/// badge (no text parts). The reader took the first of two rows for the
/// channel: `channel: "2mo ago"` (the corpus, `/@LinusTechTips/videos`).
/// A row that reads as an age or a view count is not a channel; a row of
/// badges holds no text; the age and the views are told by what they
/// say. Cut from the lead's capture (`fixtures/cut/`, scrubbed by
/// `scrub.py`).
#[test]
fn an_age_is_never_the_channel_on_a_channels_grid() {
    let (content_type, body) = fixture("cut/desktop-channel-videos-members.continuation.json");
    let feed = parse(content_type, &body);
    let items = feed.items();
    assert_eq!(items.len(), 2);
    let (ordinary, members) = (&items[0], &items[1]);
    // A continuation has no page around it: no channel at all.
    assert_eq!(ordinary.channel, None);
    assert_eq!(ordinary.views.as_deref(), Some("2.3M"));
    assert_eq!(ordinary.age.as_deref(), Some("2mo ago"));
    assert_eq!(members.channel, None, "{members:?}");
    assert_eq!(members.views, None, "{members:?}");
    assert_eq!(members.age.as_deref(), Some("2mo ago"), "{members:?}");
    assert!(
        members.badges.iter().any(|b| b == "Members only"),
        "{members:?}"
    );
}

/// A continuation holding one video lockup whose rows are `rows` (each a
/// list of parts, a part linking a channel when its second element is
/// true).
fn lockup_continuation(rows: &[&[(&str, bool)]]) -> Vec<u8> {
    let rows: Vec<Value> = rows
        .iter()
        .map(|parts| {
            let parts: Vec<Value> = parts
                .iter()
                .map(|(text, links)| {
                    let mut t = serde_json::json!({ "content": text });
                    if *links {
                        t["commandRuns"] = serde_json::json!([{
                            "onTap": {"innertubeCommand": {"browseEndpoint": {"browseId": "UCxxxxxxxxxxxxxxxxxxxxxx"}}}
                        }]);
                    }
                    serde_json::json!({ "text": t })
                })
                .collect();
            serde_json::json!({ "metadataParts": parts })
        })
        .collect();
    serde_json::to_vec(&serde_json::json!({
        "onResponseReceivedActions": [{"appendContinuationItemsAction": {"continuationItems": [
            {"richItemRenderer": {"content": {"lockupViewModel": {
                "contentId": "abcdefghijk",
                "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                "metadata": {"lockupMetadataViewModel": {
                    "title": {"content": "A video"},
                    "metadata": {"contentMetadataViewModel": {"metadataRows": rows}}
                }}
            }}}}
        ]}}]
    }))
    .expect("JSON")
}

/// m104 H2: a row whose first part links to a channel is the byline,
/// whatever its name reads like: a channel named "3M", "1975" or "A Long
/// Time Ago" is the channel, and the next row's views and age are read.
#[test]
fn a_linked_channel_is_the_byline_whatever_its_name_reads_like() {
    for name in ["3M", "1975", "A Long Time Ago", "Linus Tech Tips"] {
        let body = lockup_continuation(&[
            &[(name, true)],
            &[("1.2M views", false), ("3 days ago", false)],
        ]);
        let feed = parse("application/json", &body);
        let item = &feed.items()[0];
        assert_eq!(item.channel.as_deref(), Some(name), "{name}");
        assert_eq!(item.views.as_deref(), Some("1.2M views"), "{name}");
        assert_eq!(item.age.as_deref(), Some("3 days ago"), "{name}");
    }
    // A lone linked row is the byline too; with no byline, every row's
    // parts are the stats.
    let alone = parse(
        "application/json",
        &lockup_continuation(&[&[("1975", true)]]),
    );
    assert_eq!(alone.items()[0].channel.as_deref(), Some("1975"));
    let unlinked = parse(
        "application/json",
        &lockup_continuation(&[&[("2mo ago", false)], &[("1.2M views", false)]]),
    );
    let item = &unlinked.items()[0];
    assert_eq!(
        (
            item.channel.as_deref(),
            item.views.as_deref(),
            item.age.as_deref()
        ),
        (None, Some("1.2M views"), Some("2mo ago"))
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

/// Run `f` on another thread; `false` when it is not done within `secs`
/// (it is then left running: the test has failed). A bound far above the
/// fixed code's time and far below the quadratic one's, so neither a
/// loaded machine nor a fast one decides the outcome.
fn finishes_within<T: Send + 'static>(secs: u64, f: impl FnOnce() -> T + Send + 'static) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(std::time::Duration::from_secs(secs))
        .is_ok()
}

/// Fix round, finding 3: the script-tag scan restarted after every `<`
/// and searched to the end for each tag's `>`, so a page of `<script `
/// repeated and one `>` at the end was quadratic (hours at 8 MiB).
#[test]
fn locating_a_crafted_page_is_linear() {
    let mut page = b"<script ".repeat((MAX_BODY_BYTES - 1) / 8);
    page.push(b'>');
    assert!(page.len() <= MAX_BODY_BYTES);
    assert!(
        finishes_within(20, move || Feed::parse("text/html", &page)
            .map(|f| f.is_none())),
        "the scan is not linear"
    );
}

/// A shelf whose items each sit in an array of their own: one list per
/// item. Each list was compared with every list before it (finding 4).
fn shelf_of_lists(n: usize) -> String {
    let lists: Vec<String> = (0..n)
        .map(|i| {
            format!(
                r#"{{"x":[{{"shortsLockupViewModel":{{"onTap":{{"innertubeCommand":{{"reelWatchEndpoint":{{"videoId":"{i:011}"}}}}}},"overlayMetadata":{{"primaryText":{{"content":"t"}}}}}}}}]}}"#
            )
        })
        .collect();
    format!(
        r#"{{"contents":[{{"gridShelfViewModel":{{"contents":[{}]}}}}]}}"#,
        lists.join(",")
    )
}

#[test]
fn a_shelf_of_many_lists_is_read_in_linear_time() {
    let body = shelf_of_lists(40_000);
    assert!(
        finishes_within(5, move || Feed::parse("application/json", body.as_bytes())
            .map(|f| f.map(|f| f.items().len()))),
        "shelf lists are compared pairwise"
    );
    let mut feed = parse("application/json", shelf_of_lists(3).as_bytes());
    let all: HashSet<String> = feed.items().iter().map(|i| i.id.clone()).collect();
    assert_eq!(feed.remove(&all), 3);
    let out: Value = serde_json::from_slice(&feed.encode()).expect("JSON");
    assert_eq!(out["contents"].as_array().map(Vec::len), Some(0), "{out}");
}

/// Finding 5: a crafted body costs memory per item. Past `MAX_ITEMS` the
/// response is not treated as a feed; each extracted string is capped.
#[test]
fn a_crafted_feed_is_bounded() {
    let item = |i: usize| {
        format!(
            r#"{{"videoWithContextRenderer":{{"videoId":"{i:011}","headline":{{"runs":[{{"text":"t"}}]}}}}}}"#
        )
    };
    let feed_of = |n: usize| {
        let items: Vec<String> = (0..n).map(item).collect();
        format!(r#"{{"contents":[{}]}}"#, items.join(","))
    };
    let at_cap = Feed::parse("application/json", feed_of(MAX_ITEMS).as_bytes())
        .expect("parses")
        .expect("a feed");
    assert_eq!(at_cap.items().len(), MAX_ITEMS);
    assert!(
        Feed::parse("application/json", feed_of(MAX_ITEMS + 1).as_bytes())
            .expect("parses")
            .is_none(),
        "past the cap: not a feed"
    );

    // A channel grid whose page names a 1 MiB channel, and a title as long:
    // each item's strings are cut (on a character boundary).
    let long = "é".repeat(512 * 1024);
    let body = format!(
        r#"{{"metadata":{{"channelMetadataRenderer":{{"title":"{long}"}}}},"contents":[{{"compactVideoRenderer":{{"videoId":"aaaaaaaaaaa","title":{{"runs":[{{"text":"{long}"}}]}}}}}},{{"compactVideoRenderer":{{"videoId":"bbbbbbbbbbb","title":{{"runs":[{{"text":"t"}}]}}}}}}]}}"#
    );
    let feed = parse("application/json", body.as_bytes());
    for item in feed.items() {
        let channel = item.channel.as_deref().expect("the page's channel");
        assert!(channel.len() <= MAX_TEXT_BYTES, "{}", channel.len());
        assert!(item.title.len() <= MAX_TEXT_BYTES, "{}", item.title.len());
        assert!(channel.starts_with('é'));
    }
}

/// Finding 10: where a key repeats, a browser's `JSON.parse` keeps the
/// last; so do the lookups, or the plugin would judge an id the page does
/// not show.
#[test]
fn a_repeated_key_reads_as_its_last() {
    let body = br#"{"contents":[{"videoWithContextRenderer":{"videoId":"aaaaaaaaaaa","videoId":"bbbbbbbbbbb","headline":{"runs":[{"text":"first"}]},"headline":{"runs":[{"text":"last"}]}}}]}"#;
    let feed = parse("application/json", body);
    assert_eq!(feed.items()[0].id, "bbbbbbbbbbb");
    assert_eq!(feed.items()[0].title, "last");
}

/// Host review m73, finding 7: shelves were not counted toward
/// `MAX_ITEMS`, and each kept its path, so a payload of shelf elements
/// under deep nesting held a long path per shelf without bound. Counted by
/// what the parse holds, not by memory.
#[test]
fn shelves_count_toward_the_item_cap() {
    let shelves = vec![r#"{"gridShelfViewModel":{}}"#; MAX_ITEMS + 1].join(",");
    let depth = 200;
    let body = format!(
        "{}[{shelves}]{}",
        r#"{"a":"#.repeat(depth),
        "}".repeat(depth)
    );
    let parsed = Feed::parse("application/json", body.as_bytes()).expect("parses");
    assert!(
        parsed.as_ref().is_none_or(|f| f.shelves.len() <= MAX_ITEMS),
        "held {} shelves",
        parsed.map(|f| f.shelves.len()).unwrap_or_default()
    );
    // At the cap, a page of shelves is still read.
    let at_cap = vec![r#"{"gridShelfViewModel":{}}"#; MAX_ITEMS].join(",");
    let body = format!(r#"{{"contents":[{at_cap}]}}"#);
    assert!(
        Feed::parse("application/json", body.as_bytes())
            .expect("parses")
            .is_some()
    );
}

// ==============================================================================
// The notice (mission 7)
// ==============================================================================

/// Every captured response the feed layer reads.
fn every_fixture() -> Vec<String> {
    let dir = format!("{}/fixtures", env!("CARGO_MANIFEST_DIR"));
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("the fixtures are present")
        .map(|e| {
            e.expect("an entry")
                .file_name()
                .into_string()
                .expect("UTF-8")
        })
        .filter(|n| (n.ends_with(".html") || n.ends_with(".json")) && n != "MANIFEST.json")
        .collect();
    names.sort();
    assert_eq!(names.len(), 20, "{names:?}");
    names
}

/// The bytes the notice for `sentence` adds to a response of `name`: the
/// entry and the comma after it (every list it heads holds items), escaped
/// as JSON, and then as mobile's `\x` string in a mobile page.
fn inserted(name: &str, sentence: &str) -> String {
    let mut entry = entry_for(name, sentence);
    entry.push(',');
    if name.starts_with("mobile-") && name.ends_with(".html") {
        let mut literal = String::new();
        js_string::encode(&entry, &mut literal);
        literal
    } else {
        entry
    }
}

/// The entry, as JSON, for a response of `name`: a `messageRenderer` in a
/// list of items, a `backgroundPromoRenderer` row in a rich grid (the only
/// shape `notice-probe.md` saw draw there, desktop and mobile: H6-2).
fn entry_for(name: &str, sentence: &str) -> String {
    let mut text = String::new();
    json::escape_into(sentence, &mut text);
    if name.contains("channel-videos") {
        format!(
            r#"{{"richSectionRenderer":{{"content":{{"backgroundPromoRenderer":{{"title":{{"runs":[{{"text":"{text}"}}]}}}}}}}}}}"#
        )
    } else {
        format!(r#"{{"messageRenderer":{{"text":{{"simpleText":"{text}"}}}}}}"#)
    }
}

/// The surfaces whose lists `notice-probe.md` saw draw an entry. The home
/// pages (logged out, no items) and the player response get none.
const NOTICED: &[&str] = &[
    "desktop-channel-videos.continuation.json",
    "desktop-channel-videos.html",
    "desktop-search-knife.continuation.json",
    "desktop-search-knife.html",
    "desktop-search-rust.continuation.json",
    "desktop-search-rust.html",
    "desktop-search-shocking.continuation.json",
    "desktop-search-shocking.html",
    "desktop-watch-next-live.continuation.json",
    "desktop-watch-next.continuation.json",
    "desktop-watch.html",
    "mobile-channel-videos.continuation.json",
    "mobile-channel-videos.html",
    "mobile-search-knife.continuation.json",
    "mobile-search-knife.html",
    "mobile-watch-next.continuation.json",
    "mobile-watch.html",
];

#[test]
fn a_notice_heads_the_list_and_nothing_else_changes() {
    const OFF: Off = Off::Unreachable;
    const SENTENCE: &str = "ytfilter is off: icanhaz is not reachable.";
    let mut noticed = Vec::new();
    for name in every_fixture() {
        let (content_type, body) = fixture(&name);
        let mut feed = parse(content_type, &body);
        let items = feed.items().to_vec();
        if !feed.insert_notice(OFF) {
            // No recognised list: nothing changes, nothing fails.
            assert!(feed.encode() == body, "{name}: untouched without a list");
            continue;
        }
        noticed.push(name.clone());
        let (list, _) = feed.notice_list.clone().expect("a list");
        let out = feed.encode_checked(content_type).expect("reads back");
        let again = parse(content_type, &out);
        assert_eq!(again.items(), &items[..], "{name}: the same items");
        // The entry is the list's first element, as the probe put it.
        let first = json::at(&again.root, &list)
            .and_then(|node| match &node.kind {
                Kind::Array(elements) => elements.first(),
                _ => None,
            })
            .map(|node| node.source(&again.json).to_string());
        assert_eq!(
            first.as_deref(),
            Some(entry_for(&name, SENTENCE).as_str()),
            "{name}"
        );
        // Byte for byte apart from the insertion.
        let text = String::from_utf8(out).expect("UTF-8");
        let entry = inserted(&name, SENTENCE);
        assert_eq!(text.matches(&entry).count(), 1, "{name}: once");
        assert!(
            text.replacen(&entry, "", 1).into_bytes() == body,
            "{name}: the rest byte for byte"
        );
    }
    assert_eq!(noticed, NOTICED);
}

#[test]
fn a_notice_is_never_put_in_twice() {
    const OFF: Off = Off::Unreachable;
    for name in NOTICED {
        let (content_type, body) = fixture(name);
        let mut feed = parse(content_type, &body);
        assert!(feed.insert_notice(OFF), "{name}");
        assert!(!feed.insert_notice(OFF), "{name}: not twice in one pass");
        let out = feed.encode_checked(content_type).expect("reads back");
        // The plugin run again on its own output (a chain re-run): the
        // same entry heads the list already, and the bytes stay.
        let mut again = parse(content_type, &out);
        assert!(!again.insert_notice(OFF), "{name}: no duplicate");
        assert!(again.encode() == out, "{name}");
    }
}

#[test]
fn a_shape_without_a_recognised_list_gets_no_notice() {
    // Items in a list keyed by a name the probe did not see draw a notice.
    let body = br#"{"contents":{"madeUpListRenderer":{"items":[
      {"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Never Gonna Give You Up"}]}}}]}}}"#;
    let mut feed = parse("application/json", body);
    assert_eq!(feed.items().len(), 1);
    assert!(!feed.insert_notice(Off::Unreachable));
    assert!(feed.encode() == body.to_vec());
    // Grid cells in a grid the probe never saw: none.
    let grid = br#"{"contents":{"madeUpGridRenderer":{"contents":[
      {"richItemRenderer":{"content":{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Never Gonna Give You Up"}]}}}}}]}}}"#;
    let mut feed = parse("application/json", grid);
    assert_eq!(feed.items().len(), 1);
    assert!(!feed.insert_notice(Off::Unreachable));
    // Only a Shorts shelf's list: none either (a notice is not a Short).
    let shelf = br#"{"onResponseReceivedCommands":[{"appendContinuationItemsAction":{"continuationItems":[
      {"reelShelfRenderer":{"items":[{"shortsLockupViewModel":{"onTap":{"innertubeCommand":{"reelWatchEndpoint":{"videoId":"dQw4w9WgXcQ"}}},
        "overlayMetadata":{"primaryText":{"content":"A Short"}}}}]}}]}}]}"#;
    let mut feed = parse("application/json", shelf);
    assert_eq!(feed.items().len(), 1, "the shelf's Short is read");
    assert!(!feed.insert_notice(Off::Unreachable));
}

#[test]
fn a_notice_and_removals_together_keep_the_rest() {
    const OFF: Off = Off::Refused;
    const SENTENCE: &str = "ytfilter is off: its grant at icanhaz was refused or revoked.";
    for name in NOTICED {
        let (content_type, body) = fixture(name);
        let mut feed = parse(content_type, &body);
        // Every item of the noticed list goes, and the notice stays alone
        // at its head (`[entry]`, no comma).
        let ids: HashSet<String> = feed.items().iter().map(|i| i.id.clone()).collect();
        feed.remove(&ids);
        assert!(feed.insert_notice(OFF), "{name}");
        let out = feed.encode_checked(content_type).expect("reads back");
        let again = parse(content_type, &out);
        assert!(again.items().is_empty(), "{name}");
        let text = String::from_utf8(out).expect("UTF-8");
        let mut alone = String::new();
        json::escape_into(SENTENCE, &mut alone);
        assert_eq!(text.matches(alone.as_str()).count(), 1, "{name}");
    }
}

#[test]
fn removing_the_inserted_entry_gives_the_original_bytes_back() {
    // For any reason and any fixture with a list.
    fn prop(which: usize, reason: usize) -> bool {
        let name = NOTICED[which % NOTICED.len()];
        let off = Off::ALL[reason % Off::ALL.len()];
        let sentence = off.sentence();
        let (content_type, body) = fixture(name);
        let mut feed = parse(content_type, &body);
        if !feed.insert_notice(off) {
            return false;
        }
        let Some(out) = feed.encode_checked(content_type) else {
            return false;
        };
        let text = String::from_utf8(out).expect("UTF-8");
        text.replacen(&inserted(name, sentence), "", 1).into_bytes() == body
    }
    quickcheck::QuickCheck::new()
        .tests(60)
        .quickcheck(prop as fn(usize, usize) -> bool);
}
