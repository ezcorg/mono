// SPDX-License-Identifier: AGPL-3.0-only
//! The ytfilter plugin (`src/rust/witmproxy-plugin-ytfilter`) end to end:
//! the recorded YouTube responses (its `fixtures/`), served by a stand-in for
//! YouTube on loopback, through a real witmproxy with the signed plugin
//! installed, deciding with the annotator of a real `icanhazd` (`child`)
//! (`docs/agent-2026-11-13/youtube.md`, "Proof").
//!
//! Why here and not beside noshorts' tests in the plugin's crate: the
//! daemon and the operator's hand on its rubric are this crate's test
//! scaffolding (`modes_tests`), private to it. The child runs its default
//! `auto` consent: it approves the plugin's annotator (m70), and the
//! operator's `configuration` grants on its own socket that set the rubric
//! (m70, b).
//!
//! The rubric is rules only, under the `echo` model (no network, no model):
//! the phrases below, found in the fixtures' titles, draft `clickbait` at
//! 1000, and the policy calls that not worth it. Every other title is
//! `undecided` and stays.
//!
//! The manifest scopes the plugin to YouTube's hosts; here its host clause
//! (one string, `filter::HOSTS_CLAUSE`) is swapped for the stand-in's
//! address, and nothing else about the plugin is changed.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;

use http_body_util::BodyExt as _;
use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
    CapabilityKind as WireKind, ConfigurationRequest,
};
use icanhaz_client::bindings::configuration::icanhaz::nocap::configuration_editor;
use tokio_rustls::TlsAcceptor;
use witmproxy_plugin_ytfilter::feed::Feed;
use witmproxy_plugin_ytfilter::filter::{HOSTS_CLAUSE, USER_CLAUSE, content_scope, distinct_items};

use crate::test_utils::ytfilter_plugin_path;

/// Phrases from the search fixtures' titles. "hip hop" picks a title with
/// an `&` in it, which the review page must escape. "tankers" (one Short,
/// jspbcB27zKc) drafts `low-effort`, which [`POLICY`] does not act on and
/// [`LOW_EFFORT`] does.
const RULES: &str = "clickbait: caught on camera, disturbing, hip hop, dull\nlow-effort: tankers";
const PHRASES: &[&str] = &["caught on camera", "disturbing", "hip hop", "dull"];
const POLICY: &str = "not-worth-it: clickbait >= 700";
/// The policy edited at the tray: what was removed comes back, what was
/// kept goes, with no model call (finding 1).
const LOW_EFFORT: &str = "not-worth-it: low-effort >= 700";
const TANKERS: &str = "jspbcB27zKc";

const HTML: &str = "text/html; charset=utf-8";
const JSON: &str = "application/json; charset=UTF-8";

/// A continuation no capture has: a title with markup and control
/// characters (none of the fixtures' titles has either) that a rule
/// matches once they are cleaned away, beside a plain one.
const HOSTILE: &str = r#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{"targetId":"watch-next-feed","continuationItems":[{"videoWithContextRenderer":{"videoId":"hostile0001","headline":{"runs":[{"text":"<script>alert(1)</script>\u0007 Dull \u202eknives"}]},"shortBylineText":{"runs":[{"text":"<b>Bait</b>"}]}}},{"videoWithContextRenderer":{"videoId":"keptitem001","headline":{"runs":[{"text":"A calm lecture on soil"}]},"shortBylineText":{"runs":[{"text":"Calm"}]}}},{"continuationItemRenderer":{"trigger":"CONTINUATION_TRIGGER_ON_ITEM_SHOWN"}}]}}]}"#;

/// One plain item no other response has, for the first call of all.
const WARM_UP: &str = r#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{"targetId":"watch-next-feed","continuationItems":[{"videoWithContextRenderer":{"videoId":"warmupitem1","headline":{"runs":[{"text":"Warming up"}]}}}]}}]}"#;

/// A feed of 70 items, more than one annotate call carries: the first and
/// the last match a rule; only the first is asked about (finding 6).
fn many() -> Vec<u8> {
    let items: Vec<String> = (0..70)
        .map(|n| {
            let title = if n == 0 || n == 69 { "Dull knives" } else { "Plain" };
            format!(
                r#"{{"videoWithContextRenderer":{{"videoId":"many{n:07}","headline":{{"runs":[{{"text":"{title} {n}"}}]}}}}}}"#
            )
        })
        .collect();
    format!(
        r#"{{"onResponseReceivedEndpoints":[{{"appendContinuationItemsAction":{{"targetId":"watch-next-feed","continuationItems":[{}]}}}}]}}"#,
        items.join(",")
    )
    .into_bytes()
}

/// A page over the feed layer's 8 MiB: passed through unread.
fn big() -> Vec<u8> {
    let mut page = fixture(DESKTOP_HTML);
    page.resize(9 * 1024 * 1024, b' ');
    page
}

/// How long a `slow:` body takes to arrive: past the plugin's 5 s cutoff
/// for buffering, within witmproxy's ten seconds an event. (A body slower
/// than that is relayed too: witmproxy bounds the relay by the body's
/// progress, not by the event's timeout; `adversarial_tests.rs`,
/// `a_body_arriving_past_the_timeout_is_relayed_whole`.)
const DRIBBLE: Duration = Duration::from_millis(7_000);
const DRIBBLE_CHUNKS: u32 = 14;

/// `body` in [`DRIBBLE_CHUNKS`] pieces, one every `DRIBBLE / DRIBBLE_CHUNKS`.
fn dribble(body: Vec<u8>) -> http_body_util::combinators::BoxBody<bytes::Bytes, hyper::Error> {
    use futures::StreamExt as _;
    let size = body.len().div_ceil(DRIBBLE_CHUNKS as usize).max(1);
    let pieces: Vec<bytes::Bytes> = body
        .chunks(size)
        .map(bytes::Bytes::copy_from_slice)
        .collect();
    let stream = futures::stream::iter(pieces).then(|piece| async move {
        tokio::time::sleep(DRIBBLE / DRIBBLE_CHUNKS).await;
        Ok::<_, hyper::Error>(hyper::body::Frame::data(piece))
    });
    http_body_util::BodyExt::boxed(http_body_util::StreamBody::new(stream))
}

/// Five items whose titles a rule matches, for the cap on fresh asks.
fn capped() -> Vec<u8> {
    let items: Vec<String> = (0..5)
        .map(|n| {
            format!(
                r#"{{"videoWithContextRenderer":{{"videoId":"capped{n:05}","headline":{{"runs":[{{"text":"Dull {n}"}}]}}}}}}"#
            )
        })
        .collect();
    format!(
        r#"{{"onResponseReceivedEndpoints":[{{"appendContinuationItemsAction":{{"targetId":"watch-next-feed","continuationItems":[{}]}}}}]}}"#,
        items.join(",")
    )
    .into_bytes()
}

/// The bytes the stand-in serves for `name`, if it serves it.
fn served(name: &str) -> Option<Vec<u8>> {
    match name {
        "hostile.json" => Some(HOSTILE.as_bytes().to_vec()),
        "warm-up.json" => Some(WARM_UP.as_bytes().to_vec()),
        "many.json" => Some(many()),
        "big.html" => Some(big()),
        "capped.json" => Some(capped()),
        // `plain-<n>.json`: one plain item no other response has, which no
        // rule matches (so it costs one short call and no confirmation).
        n if n.starts_with("plain-") && n.ends_with(".json") => {
            let n = n.trim_start_matches("plain-").trim_end_matches(".json");
            Some(
                format!(
                    r#"{{"onResponseReceivedEndpoints":[{{"appendContinuationItemsAction":{{"targetId":"watch-next-feed","continuationItems":[{{"videoWithContextRenderer":{{"videoId":"plainitem{n:0>2}","headline":{{"runs":[{{"text":"A plain video {n}"}}]}}}}}}]}}}}]}}"#
                )
                .into_bytes(),
            )
        }
        _ => {
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../rust/witmproxy-plugin-ytfilter/fixtures")
                .join(name);
            std::fs::read(path).ok()
        }
    }
}

fn fixture(name: &str) -> Vec<u8> {
    served(name).unwrap_or_else(|| panic!("no fixture {name}"))
}

fn content_type_of(name: &str) -> &'static str {
    if name.ends_with(".html") { HTML } else { JSON }
}

// ==============================================================================
// The stand-in for YouTube
// ==============================================================================

/// A TLS server on 127.0.0.1 answering every request with the fixture its
/// `x-fixture` header names (the proxy passes request headers on), with the
/// content type YouTube sent it with.
async fn stand_in_youtube(ca: &crate::CertificateAuthority) -> crate::test_utils::ServerHandle {
    let cert = ca
        .get_certificate_for_domain("127.0.0.1")
        .await
        .expect("a certificate");
    let chain = vec![
        cert.cert_der.clone(),
        ca.get_root_certificate_der().expect("the root").into(),
    ];
    let mut tls = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(chain, cert.key_der)
        .expect("server cert");
    tls.alpn_protocols = vec![b"h2".to_vec()];
    let acceptor = TlsAcceptor::from(Arc::new(tls));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let listen_addr = listener.local_addr().expect("addr");
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        loop {
            let accepted = tokio::select! {
                _ = &mut shutdown_rx => break,
                accepted = listener.accept() => accepted,
            };
            let Ok((socket, _)) = accepted else { continue };
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(tls) = acceptor.accept(socket).await else {
                    return;
                };
                let service = hyper::service::service_fn(|req: hyper::Request<_>| async move {
                    let name = req
                        .headers()
                        .get("x-fixture")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("missing")
                        .to_string();
                    // A name it does not serve (a request the plugin let
                    // through, such as the review page fetched by a
                    // script) is YouTube's 404.
                    // A HEAD gets no body: witmproxy resets the stream of a
                    // HEAD whose upstream answer carries one (SESSION.md).
                    let head = req.method() == hyper::Method::HEAD;
                    // `slow:<name>`: the fixture dribbled out over
                    // `DRIBBLE` (m73, finding 2).
                    let (slow, name) = match name.strip_prefix("slow:") {
                        Some(rest) => (true, rest.to_string()),
                        None => (false, name),
                    };
                    let response = match served(&name).filter(|_| !head) {
                        Some(body) if slow => hyper::Response::builder()
                            .header("content-type", content_type_of(&name))
                            .body(dribble(body)),
                        Some(body) => hyper::Response::builder()
                            .header("content-type", content_type_of(&name))
                            .body(
                                http_body_util::Full::new(bytes::Bytes::from(body))
                                    .map_err(|never| match never {})
                                    .boxed(),
                            ),
                        None => hyper::Response::builder().status(404).body(
                            http_body_util::Full::new(bytes::Bytes::from(if head {
                                ""
                            } else {
                                "not found"
                            }))
                            .map_err(|never| match never {})
                            .boxed(),
                        ),
                    };
                    Ok::<_, hyper::Error>(response.expect("a response"))
                });
                let _ =
                    hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                        .serve_connection(hyper_util::rt::TokioIo::new(tls), service)
                        .await;
            });
        }
    });
    crate::test_utils::ServerHandle::new(listen_addr, shutdown_tx, task)
}

// ==============================================================================
// The daemon's rubric, and the plugin's settings there
// ==============================================================================

/// The operator configures `echo` as an inference backend and the annotate
/// rubric: [`RULES`], `policy`, the model `echo`.
async fn configure_rubric(configure: &Configure, policy: &str) {
    let text = |name: &str, v: &str| UserInput {
        name: name.to_string(),
        value: ActualInput::Str(v.to_string()),
    };
    let wanted: Vec<(&str, &str, Vec<UserInput>)> = vec![
        (
            "inference",
            "echo",
            vec![
                UserInput {
                    name: "kind".to_string(),
                    value: ActualInput::Select("echo".to_string()),
                },
                text("models", "echo"),
            ],
        ),
        (
            "annotate",
            "default",
            vec![
                text("rules", RULES),
                text("policy", policy),
                text("model", "echo"),
            ],
        ),
    ];
    match configure {
        Configure::Wire(operator) => {
            for (capability, instance, inputs) in wanted {
                let want = WireKind::Configuration(ConfigurationRequest {
                    capability: capability.to_string(),
                    write: true,
                });
                let grant = Client::call(
                    CONTROL_DEADLINE,
                    icanhaz_client::broker::request(operator, (), &want, "the test", None),
                )
                .await
                .expect("the operator reaches the daemon")
                .expect("a configuration grant")
                .token;
                let set = Client::call(
                    CONTROL_DEADLINE,
                    configuration_editor::set(operator, (), &grant, instance, &inputs),
                )
                .await
                .expect("the operator reaches the daemon");
                assert!(set.is_ok(), "{capability}/{instance}: {set:?}");
            }
        }
    }
}

/// The human sets the plugin's `mode` and `deadline-ms` at the tray; the
/// next settings poll hands them to the plugin's next event. The cap on
/// fresh asks goes to its most: the proof asks about more than its default
/// of 256 fresh videos, often within one minute, and a capped response
/// says `AsksCap` where a test expects another reason ([`set_cap`] sets it
/// for the tests about it).
async fn set_plugin(under: &Under, registry: &PluginRegistry, subject: &str, mode: &str, ms: f64) {
    let saved = Client::call(
        CONTROL_DEADLINE,
        configuration::configure(
            &under.tray,
            (),
            &icanhaz::capability_name(subject),
            "",
            &[
                UserInput {
                    name: "mode".to_string(),
                    value: ActualInput::Select(mode.to_string()),
                },
                UserInput {
                    name: "deadline-ms".to_string(),
                    value: ActualInput::Number(ms),
                },
                UserInput {
                    name: "fresh-asks-per-minute".to_string(),
                    value: ActualInput::Number(10_000.0),
                },
            ],
        ),
    )
    .await
    .expect("the tray reaches the daemon");
    assert!(saved.is_ok(), "saved: {saved:?}");
    registry.poll_settings().await;
}

/// The human sets `fresh-asks-per-minute` at the tray, `deadline-ms` at
/// 6000.
async fn set_cap(under: &Under, registry: &PluginRegistry, subject: &str, n: f64) {
    let number = |name: &str, n: f64| UserInput {
        name: name.to_string(),
        value: ActualInput::Number(n),
    };
    let saved = Client::call(
        CONTROL_DEADLINE,
        configuration::configure(
            &under.tray,
            (),
            &icanhaz::capability_name(subject),
            "",
            &[
                number("fresh-asks-per-minute", n),
                number("deadline-ms", 6000.0),
            ],
        ),
    )
    .await
    .expect("the tray reaches the daemon");
    assert!(saved.is_ok(), "saved: {saved:?}");
    registry.poll_settings().await;
}

/// The stand-in's host, as `request.host()` reads it (with its port).
const LOOPBACK: &str = "request.host().startsWith('127.0.0.1:')";

/// Install the shipped plugin, its host clause swapped for the stand-in's;
/// every capability it asks for must be granted. Its subject.
async fn install_ytfilter(
    registry: &PluginRegistry,
    max_keys: Option<u64>,
    widened: bool,
) -> String {
    let bytes = std::fs::read(ytfilter_plugin_path().expect("built")).expect("plugin built");
    let mut plugin = registry
        .plugin_from_component(bytes)
        .await
        .expect("a plugin");
    for cap in plugin.capabilities.iter_mut() {
        let when = &mut cap.inner.scope.when;
        match cap.inner.kind {
            CapabilityKind::HandleEvent(EventKind::Connect) => {
                *when = "connect.host() == '127.0.0.1'".to_string();
            }
            // The registry keeps the scopes in its own normal form, so the
            // swap is made on the plugin's own strings, then checked to be
            // the scope the manifest declared but for the host clause.
            CapabilityKind::HandleEvent(EventKind::InboundContent) => {
                assert!(when.contains("www.youtube.com"), "{when}");
                *when = content_scope().replace(HOSTS_CLAUSE, LOOPBACK);
                // A scope widened at the tray past who asked: the guest's
                // own check is then what stands.
                if widened {
                    *when = when.replace(&format!("{USER_CLAUSE} && "), "");
                    assert!(!when.contains("sec-fetch"), "{when}");
                }
            }
            // The review page's scope names witmproxy's reserved host, not
            // YouTube's: kept as the manifest declares it.
            CapabilityKind::HandleEvent(EventKind::Request) => {
                assert!(when.contains("pages.witm.invalid"), "{when}");
                assert!(!when.contains("youtube"), "{when}");
            }
            _ => {}
        }
    }
    plugin.limits.max_local_storage_keys = max_keys;
    registry
        .consent_for(&mut plugin)
        .await
        .expect("the daemon decides");
    let refused: Vec<String> = plugin
        .capabilities
        .iter()
        .filter(|c| !c.granted)
        .map(|c| c.inner.kind.to_string())
        .collect();
    assert!(refused.is_empty(), "not granted: {refused:?}");
    let subject = plugin.subject();
    registry.register_plugin(plugin).await.expect("registered");
    subject
}

// ==============================================================================
// Reading what came back
// ==============================================================================

/// What the user's own YouTube page sends for a continuation.
const SAME_ORIGIN: &[(&str, &str)] = &[
    ("sec-fetch-site", "same-origin"),
    ("sec-fetch-mode", "cors"),
    ("sec-fetch-dest", "empty"),
];
/// Another site's `<img src="https://www.youtube.com/results?…">`.
const CROSS_SITE_IMAGE: &[(&str, &str)] = &[
    ("sec-fetch-site", "cross-site"),
    ("sec-fetch-mode", "no-cors"),
    ("sec-fetch-dest", "image"),
];
/// YouTube's embedded player in another site's iframe, asking for its
/// `/next` (H6-1, the headers as `live/embed-probe.mjs` saw them sent).
const EMBEDDED_PLAYER: &[(&str, &str)] = &[
    ("sec-fetch-site", "same-origin"),
    ("sec-fetch-mode", "same-origin"),
    ("sec-fetch-dest", "empty"),
    ("referer", "https://www.youtube.com/embed/dQw4w9WgXcQ"),
    ("x-youtube-client-name", "56"),
];
/// A link the user followed from another site.
const CROSS_SITE_NAVIGATION: &[(&str, &str)] = &[
    ("sec-fetch-site", "cross-site"),
    ("sec-fetch-mode", "navigate"),
    ("sec-fetch-dest", "document"),
];

/// Each request names its fixture; the path is the one YouTube serves it
/// at, so the plugin's scope and its idea of the surface see the real one.
/// It says who asks as a browser would: a page is a navigation the user
/// made, a continuation the YouTube page's own request.
async fn fetch(client: &reqwest::Client, port: u16, name: &str) -> Vec<u8> {
    let who = if name.ends_with(".html") {
        NAVIGATION
    } else {
        SAME_ORIGIN
    };
    fetch_as(client, port, name, who).await
}

/// [`fetch`], saying `who` asks.
async fn fetch_as(
    client: &reqwest::Client,
    port: u16,
    name: &str,
    who: &[(&str, &str)],
) -> Vec<u8> {
    let base = format!("https://127.0.0.1:{port}");
    let plain = name.strip_prefix("slow:").unwrap_or(name);
    let request = match plain {
        n if n.ends_with(".html") => client.get(format!("{base}/results?search_query=x")),
        n if n.contains("watch-next")
            || n == "hostile.json"
            || n == "warm-up.json"
            || n == "capped.json" =>
        {
            client
                .post(format!("{base}/youtubei/v1/next?prettyPrint=false"))
                .body("{}")
        }
        _ => client
            .post(format!("{base}/youtubei/v1/search?prettyPrint=false"))
            .body("{}"),
    };
    let mut request = request.header("x-fixture", name);
    for (header, value) in who {
        request = request.header(*header, *value);
    }
    let resp = request.send().await.expect("the proxy answers");
    assert!(resp.status().is_success(), "{name}: {}", resp.status());
    resp.bytes().await.expect("a body").to_vec()
}

/// The item ids in a response, in order, as the plugin's reader lists them;
/// the response must still be a feed.
fn ids(name: &str, body: &[u8]) -> Vec<String> {
    Feed::parse(content_type_of(name), body)
        .unwrap_or_else(|e| panic!("{name}: the response does not parse: {e}"))
        .unwrap_or_else(|| panic!("{name}: the response holds no feed"))
        .items()
        .iter()
        .map(|i| i.id.clone())
        .collect()
}

/// The ids whose titles a rule matches, once each, in feed order: what the
/// plugin must remove.
fn matching(name: &str) -> Vec<String> {
    let feed = Feed::parse(content_type_of(name), &fixture(name))
        .expect("a fixture parses")
        .expect("a fixture is a feed");
    let mut out: Vec<String> = Vec::new();
    for item in feed.items() {
        let title = item.title.to_lowercase();
        if PHRASES.iter().any(|p| title.contains(p)) && !out.contains(&item.id) {
            out.push(item.id.clone());
        }
    }
    out
}

/// The matching ids among those the plugin asks about (the first
/// `filter::MAX_ASK` distinct ones): what one pass removes once answered.
fn to_go(name: &str) -> Vec<String> {
    let feed = Feed::parse(content_type_of(name), &fixture(name))
        .expect("a fixture parses")
        .expect("a fixture is a feed");
    let asked: Vec<&str> = distinct_items(feed.items())
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    matching(name)
        .into_iter()
        .filter(|id| asked.contains(&id.as_str()))
        .collect()
}

/// `before` without `gone`, every occurrence.
fn without(before: &[String], gone: &[String]) -> Vec<String> {
    before
        .iter()
        .filter(|id| !gone.contains(id))
        .cloned()
        .collect()
}

/// Assert `name` came back filtered: exactly the matching ids gone, the
/// rest in order, the continuation kept, and no notice (mission 7: a
/// filtered response says nothing).
fn assert_filtered(name: &str, body: &[u8], expected: &[&str]) {
    let gone = matching(name);
    assert_eq!(gone, expected, "{name}: the ids the rules match");
    let original = ids(name, &fixture(name));
    assert_eq!(ids(name, body), without(&original, &gone), "{name}");
    assert!(
        String::from_utf8_lossy(body).contains("continuationItemRenderer"),
        "{name}: the continuation stays"
    );
    assert_no_notice(name, body);
    println!("{name}: removed {gone:?}");
}

// The notices (mission 7), as the design's table words them: written out
// here rather than taken from `filter::Off`, so the test checks the table.
const UNREACHABLE: &str = "ytfilter is off: icanhaz is not reachable.";
const REFUSED: &str = "ytfilter is off: its grant at icanhaz was refused or revoked.";
const ASKS_CAP: &str = "ytfilter: some new videos here were not checked (too many this minute).";

/// The entry the plugin puts at the head of a list, and the comma after
/// it (every list it inserts into holds items).
fn notice_entry(sentence: &str) -> String {
    format!(r#"{{"messageRenderer":{{"text":{{"simpleText":"{sentence}"}}}}}},"#)
}

/// How many times `needle` is in `body`.
fn count(body: &[u8], needle: &str) -> usize {
    body.windows(needle.len())
        .filter(|w| *w == needle.as_bytes())
        .count()
}

/// No byte of any notice: every sentence starts with the plugin's name,
/// which no fixture holds.
fn assert_no_notice(name: &str, body: &[u8]) {
    assert_eq!(count(body, "ytfilter"), 0, "{name}: no notice");
}

/// Assert `name` came back unfiltered with `sentence` at the head of its
/// list: every item there, the sentence once, and (for a JSON body, where
/// the entry is written as is) the fixture byte for byte once the entry
/// is taken out.
fn assert_noticed(name: &str, body: &[u8], sentence: &str) {
    assert_eq!(
        ids(name, body),
        ids(name, &fixture(name)),
        "{name}: every item there"
    );
    assert_eq!(count(body, sentence), 1, "{name}: `{sentence}` once");
    assert_eq!(count(body, "ytfilter"), 1, "{name}: one notice");
    if name.ends_with(".json") {
        let entry = notice_entry(sentence);
        let text = String::from_utf8(body.to_vec()).expect("a JSON body is UTF-8");
        assert_eq!(count(body, &entry), 1, "{name}: the entry as designed");
        assert!(
            text.replacen(&entry, "", 1).into_bytes() == fixture(name),
            "{name}: the rest byte for byte"
        );
    }
}

// ==============================================================================
// The proof
// ==============================================================================

const DESKTOP_HTML: &str = "desktop-search-shocking.html";
const DESKTOP_JSON: &str = "desktop-search-shocking.continuation.json";
const MOBILE_HTML: &str = "mobile-search-knife.html";
const MOBILE_JSON: &str = "mobile-search-knife.continuation.json";
const WATCH_NEXT: &str = "desktop-watch-next.continuation.json";

/// The deadline on the daemon's calls: shorter than the plugin's event
/// timeout (ten seconds), so a daemon that never answers ends the call as
/// `unreachable`, and
/// the plugin passes the response through, before the event is lost; and
/// long enough for 45 items under rules in a debug `icanhazd` while the
/// whole suite runs (five seconds was not, one run in four).
const DAEMON_DEADLINE: Duration = Duration::from_secs(8);

/// What a test drives: the proxy over the daemon with the plugin
/// installed and warmed up, the stand-in for YouTube, its client.
struct Setup {
    registry: Arc<PluginRegistry>,
    _proxy: WitmProxy,
    _feed: tokio::task::JoinHandle<()>,
    _db_dir: tempfile::TempDir,
    youtube: crate::test_utils::ServerHandle,
    port: u16,
    client: reqwest::Client,
    subject: String,
    served: Arc<crate::wasm::Served>,
}

async fn set_up(under: &Under, max_keys: Option<u64>, widened: bool) -> Setup {
    let _ = rustls::crypto::ring::default_provider().install_default();
    configure_rubric(&under.configure, POLICY).await;
    let (ca, config) = create_ca_and_config().await;
    let (db, db_dir) = create_db().await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(DAEMON_DEADLINE);
    let (registry, proxy, feed) = witmproxy_over(&icanhaz, db, &ca, config).await;
    let youtube = stand_in_youtube(&ca).await;
    let port = youtube.listen_addr().port();
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    let subject = install_ytfilter(&registry, max_keys, widened).await;
    set_plugin(under, &registry, &subject, "remove", 6000.0).await;

    // The daemon's first annotate call instantiates its component and opens
    // the plugin's session: seconds on a loaded machine, which is not what
    // the passes are about. One unrelated item first, waited for.
    fetch(&client, port, "warm-up.json").await;
    let served = registry.served_for(&subject).expect("a daemon");
    within(served.idle(), "the warm-up's annotation").await;
    Setup {
        registry,
        _proxy: proxy,
        _feed: feed,
        _db_dir: db_dir,
        youtube,
        port,
        client,
        subject,
        served,
    }
}

/// Counts the passes that needed fresh annotations, and those of them that
/// fell back (finding 9): each is tolerated, all of them is a broken
/// deadline.
#[derive(Default)]
struct Fallbacks {
    passes: std::cell::Cell<usize>,
    fell_back: std::cell::Cell<usize>,
}

impl Fallbacks {
    /// A pass that needs fresh annotations within its deadline: the
    /// response, or, when the machine is too loaded for the daemon to
    /// answer them all in time, proof that it failed open (some or all of
    /// what should go still there, nothing else gone, no notice: `pending`
    /// is not a reason) and the next load once the background work is
    /// done. Some, not only all: since annotate confirms a batch's removals
    /// alone, a loaded daemon can answer part of a page within the wait.
    async fn filtered(&self, t: &Setup, mode: &str, name: &str) -> Vec<u8> {
        self.passes.set(self.passes.get() + 1);
        let body = fetch(&t.client, t.port, name).await;
        let left = ids(name, &body);
        let due = to_go(name);
        if !due.iter().any(|id| left.contains(id)) {
            return body;
        }
        let gone: Vec<String> = ids(name, &fixture(name))
            .into_iter()
            .filter(|id| !left.contains(id))
            .collect();
        assert!(
            gone.iter().all(|id| due.contains(id)),
            "{mode}: {name}: only what should go went: {gone:?}"
        );
        assert_no_notice(name, &body);
        self.fell_back.set(self.fell_back.get() + 1);
        println!(
            "{mode}: {name} was not all ready within its deadline; {} of {} went",
            gone.len(),
            due.len()
        );
        within(t.served.idle(), "the background annotation").await;
        fetch(&t.client, t.port, name).await
    }

    /// A fallback is a loaded machine; every pass of several falling back
    /// is a deadline that is not kept. (Allowing at most one failed under
    /// the whole suite on a busy machine: two of six fell back.)
    fn check(&self, mode: &str) {
        let (passes, fell_back) = (self.passes.get(), self.fell_back.get());
        assert!(
            !(passes > 1 && fell_back == passes),
            "{mode}: all {passes} passes fell back: the deadline is not kept"
        );
    }
}

/// A request for the review page's old address on YouTube's origin
/// (`/__witm/ytfilter/review`), with these headers; its status, headers
/// and body.
async fn old_review(
    t: &Setup,
    method: reqwest::Method,
    headers: &[(&str, &str)],
) -> (u16, reqwest::header::HeaderMap, String) {
    let method_name = method.to_string();
    let mut req = t.client.request(
        method,
        format!("https://127.0.0.1:{}/__witm/ytfilter/review", t.port),
    );
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let resp = req
        .send()
        .await
        .unwrap_or_else(|e| panic!("the proxy answers {method_name} {headers:?}: {e}"));
    let status = resp.status().as_u16();
    let headers = resp.headers().clone();
    (status, headers, resp.text().await.expect("a body"))
}

/// A log sink a test reads back.
struct Captured(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("the log").extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// What a browser sends for a navigation the user made.
const NAVIGATION: &[(&str, &str)] = &[
    ("sec-fetch-site", "none"),
    ("sec-fetch-mode", "navigate"),
    ("sec-fetch-dest", "document"),
];

async fn the_fixtures_through_the_proxy(under: Under, mode: &str) {
    // The plugin's own log lines, shown with a failure (this thread's
    // subscriber only: the test's runtime runs the plugin here).
    let _log = tracing::subscriber::set_default(
        tracing_subscriber::fmt()
            .with_env_filter("plugins::guest=debug")
            .with_test_writer()
            .finish(),
    );
    let t = set_up(&under, None, false).await;
    let (served, registry, subject) = (&t.served, &t.registry, &t.subject);
    let fallbacks = Fallbacks::default();

    // Desktop HTML, a deadline long enough for the rules: the matching ids
    // are gone, the rest and the continuation stay, the page still parses.
    let body = fallbacks.filtered(&t, mode, DESKTOP_HTML).await;
    assert_filtered(
        DESKTOP_HTML,
        &body,
        &[
            "qIO-yiSFkHs",
            "rBT6mAM3Y-Q",
            "7MLi9tH9YOI",
            "FPagvrUAdPU",
            "HL3aFl45HYY",
            "uZPXSEz2Q1I",
        ],
    );

    // Again: icanhaz is asked (it decides every response) and answers from
    // its store: no model call, the same page.
    let (calls, tasks) = (served.annotate_calls(), served.annotate_tasks_started());
    let again = fetch(&t.client, t.port, DESKTOP_HTML).await;
    assert_eq!(again, body, "the same page, filtered the same");
    assert_eq!(served.annotate_calls(), calls + 1, "asked");
    assert_eq!(served.annotate_tasks_started(), tasks, "no model call");

    // Who asks (m73, finding 1). Another site's `<img>` of the same search
    // page, and a client that does not say: YouTube as it is, nothing
    // asked. A link the user followed from another site: filtered.
    let calls = served.annotate_calls();
    let image = fetch_as(&t.client, t.port, DESKTOP_HTML, CROSS_SITE_IMAGE).await;
    assert!(
        image == fixture(DESKTOP_HTML),
        "a cross-site image: untouched"
    );
    let unsaid = fetch_as(&t.client, t.port, DESKTOP_HTML, &[]).await;
    assert!(
        unsaid == fixture(DESKTOP_HTML),
        "no sec-fetch-site: untouched"
    );
    // The embedded player in another site's frame (H6-1): the same.
    let embedded = fetch_as(&t.client, t.port, WATCH_NEXT, EMBEDDED_PLAYER).await;
    assert!(
        embedded == fixture(WATCH_NEXT),
        "the embedded player: untouched"
    );
    assert_eq!(served.annotate_calls(), calls, "none was asked about");
    let followed = fetch_as(&t.client, t.port, DESKTOP_HTML, CROSS_SITE_NAVIGATION).await;
    assert_eq!(followed, body, "a cross-site navigation: filtered");
    assert_eq!(served.annotate_calls(), calls + 1);

    // A JSON continuation: one Short of it was decided on the page.
    let body = fallbacks.filtered(&t, mode, DESKTOP_JSON).await;
    assert_filtered(
        DESKTOP_JSON,
        &body,
        &[
            "7MLi9tH9YOI",
            "JV01lwh8whc",
            "BJvOi5GshTA",
            "NtwIzDAvW_U",
            "3SnSzbb4jo8",
        ],
    );

    // No wait on unseen items: the response is the fixture, byte for byte
    // (fail open); the work goes on, and a later pass is filtered.
    set_plugin(&under, registry, subject, "remove", 0.0).await;
    let body = fetch(&t.client, t.port, MOBILE_JSON).await;
    assert!(body == fixture(MOBILE_JSON), "untouched within no wait");
    within(served.idle(), "the background annotation").await;
    let body = fetch(&t.client, t.port, MOBILE_JSON).await;
    assert_filtered(
        MOBILE_JSON,
        &body,
        &["KenhqQig9-o", "eHzjPGSrMiY", "84546w6UlP0"],
    );

    // Mobile HTML (the `\x` string form).
    set_plugin(&under, registry, subject, "remove", 6000.0).await;
    let body = fallbacks.filtered(&t, mode, MOBILE_HTML).await;
    assert_filtered(
        MOBILE_HTML,
        &body,
        &["h6faatE8b9Q", "Wk3scs5FqCY", "84546w6UlP0"],
    );

    // A hostile title: removed (a rule matches it once its control
    // characters are cleaned away), and below, on the review page, escaped.
    let body = fallbacks.filtered(&t, mode, "hostile.json").await;
    assert_eq!(ids("hostile.json", &body), vec!["keptitem001"]);

    // Seventy items: one call's worth (64) is asked about; the first
    // match goes, the one past the cap stays.
    let body = fallbacks.filtered(&t, mode, "many.json").await;
    let left = ids("many.json", &body);
    assert_eq!(left.len(), 69, "one removed");
    assert!(!left.contains(&"many0000000".to_string()));
    assert!(
        left.contains(&"many0000069".to_string()),
        "past the cap: kept"
    );

    // Over the feed layer's 8 MiB: relayed byte for byte, unread.
    let body = fetch(&t.client, t.port, "big.html").await;
    assert!(body == big(), "a body over 8 MiB passes through untouched");

    // The review page, on witmproxy's own origin (`witm plugin page
    // ezco/ytfilter review`), lists what went: escaped, cleaned, linked.
    // (The headers the host adds to it are `plugin_pages`' tests'.)
    let answer = crate::web::plugin_pages::serve(registry, "ezco/ytfilter", "/review", None).await;
    assert_eq!(answer.status, 200);
    assert_eq!(answer.content_type, "text/html; charset=utf-8");
    let page = String::from_utf8(answer.body.to_vec()).expect("UTF-8");
    for id in [
        "FPagvrUAdPU",
        "uZPXSEz2Q1I",
        "NtwIzDAvW_U",
        "h6faatE8b9Q",
        "hostile0001",
    ] {
        assert!(
            page.contains(&format!("https://www.youtube.com/watch?v={id}")),
            "{id} listed: {page}"
        );
    }
    assert!(page.contains("Love &amp; Hip Hop"), "an `&` escaped");
    assert!(page.contains("&lt;script&gt;alert(1)&lt;/script&gt; Dull knives"));
    assert!(page.contains("&lt;b&gt;Bait&lt;/b&gt;"));
    assert!(!page.contains("<script") && !page.contains("<b>"), "{page}");
    assert!(
        !page.contains(['\u{7}', '\u{202e}']),
        "no control or bidi character"
    );
    assert!(page.contains("clickbait=1000"));
    // Its other paths are no page of the plugin's.
    let answer = crate::web::plugin_pages::serve(registry, "ezco/ytfilter", "/other", None).await;
    assert_eq!(answer.status, 404);
    // Nothing is answered on YouTube's origin any more: the old address,
    // even as a navigation the user made, goes to YouTube (the stand-in's
    // 404), as if the plugin were not there.
    for (what, method, headers) in [
        ("a navigation", reqwest::Method::GET, NAVIGATION),
        ("a fetch", reqwest::Method::GET, &[][..]),
        ("a POST", reqwest::Method::POST, NAVIGATION),
    ] {
        let (status, _, page) = old_review(&t, method, headers).await;
        assert_eq!((status, page.as_str()), (404, "not found"), "{what}");
    }

    // The page's grant revoked at the daemon: the page is the fixed 404 at
    // the next request.
    let mirror = Arc::clone(registry.mirror().expect("a mirror"));
    let page_kind = CapabilityKind::HandleEvent(EventKind::Request);
    let (token, _) = mirror
        .held_for(subject, &page_kind)
        .expect("the page's grant held");
    under.grants.revoke(&token).await;
    let page_event = || -> Box<dyn crate::events::Event> {
        Box::new(crate::web::plugin_pages::page_request("/review", None).expect("in bounds"))
    };
    wait_for(&mirror, "the page grant's revocation", || {
        mirror.event_verdict(subject, &page_kind, &*page_event())
            != crate::plugins::ScopeVerdict::Match
    })
    .await;
    let answer = crate::web::plugin_pages::serve(registry, "ezco/ytfilter", "/review", None).await;
    assert_eq!(answer.status, 404);
    assert_eq!(
        answer.body,
        crate::web::plugin_pages::PAGE_NOT_FOUND.as_bytes()
    );

    // The policy is edited at the tray: icanhaz's verdict on the next load
    // replaces the plugin's, both ways (finding 1). The model is asked
    // once: the low-effort Short's record was judged in a batch, and a
    // stored batch record that starts to act is confirmed alone before it
    // is returned (m73, finding 3). Nothing else is asked again.
    let tasks = served.annotate_tasks_started();
    configure_rubric(&under.configure, LOW_EFFORT).await;
    let body = fetch(&t.client, t.port, DESKTOP_HTML).await;
    let original = ids(DESKTOP_HTML, &fixture(DESKTOP_HTML));
    assert_eq!(
        ids(DESKTOP_HTML, &body),
        without(&original, &[TANKERS.to_string()]),
        "the clickbait comes back, the low-effort Short goes"
    );
    assert_eq!(
        served.annotate_tasks_started(),
        tasks + 1,
        "one model call: the Short confirmed alone"
    );
    configure_rubric(&under.configure, POLICY).await;

    // `mark`: nothing removed, the titles of what would be prefixed.
    set_plugin(&under, registry, subject, "mark", 6000.0).await;
    let body = fetch(&t.client, t.port, DESKTOP_HTML).await;
    let marked = Feed::parse(HTML, &body).expect("parses").expect("a feed");
    let original = Feed::parse(HTML, &fixture(DESKTOP_HTML))
        .expect("parses")
        .expect("a feed");
    assert_eq!(
        marked.items().len(),
        original.items().len(),
        "nothing removed"
    );
    let gone = matching(DESKTOP_HTML);
    for (now, before) in marked.items().iter().zip(original.items()) {
        if gone.contains(&before.id) {
            assert_eq!(now.title, format!("[clickbait 1000] {}", before.title));
        } else {
            assert_eq!(now.title, before.title);
        }
    }
    assert_eq!(
        served.annotate_tasks_started(),
        tasks + 1,
        "no model call since the Short's"
    );

    // The daemon stops (mission 7, the opposite of mission 6's): a page
    // decided before is not filtered from the plugin's own store, and says
    // why; so does one never seen; another site's request says nothing;
    // the proxy answers promptly.
    set_plugin(&under, registry, subject, "remove", 6000.0).await;
    (under.stop)().await;
    let body = fetch(&t.client, t.port, DESKTOP_HTML).await;
    assert_noticed(DESKTOP_HTML, &body, UNREACHABLE);
    let image = fetch_as(&t.client, t.port, DESKTOP_HTML, CROSS_SITE_IMAGE).await;
    assert!(
        image == fixture(DESKTOP_HTML),
        "{mode}: another site's request, no notice"
    );
    let started = Instant::now();
    let body = fetch(&t.client, t.port, WATCH_NEXT).await;
    assert_noticed(WATCH_NEXT, &body, UNREACHABLE);
    // A child's socket closes with it, so the call fails at once; another
    // daemon's call may end only at the deadline.
    let bound = if mode == "child" {
        Duration::from_secs(2)
    } else {
        // Under the event's ten seconds, which would lose the response.
        Duration::from_secs(9)
    };
    assert!(
        started.elapsed() < bound,
        "{mode}: answered in {:?}",
        started.elapsed()
    );
    println!(
        "{mode}: without a daemon, answered in {:?}",
        started.elapsed()
    );
    fallbacks.check(mode);
    t.youtube.shutdown().await;
}

/// The annotator revoked at the daemon: the next response passes through
/// untouched, and what the plugin decided before is not used (finding 1).
///
/// Its storage is held to one key, so the decisions' writes are refused (a
/// quota): the response is still filtered, and the refusal logged.
async fn a_revoked_annotator_stops_the_filter(under: Under, mode: &str) {
    let log = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let sink = Arc::clone(&log);
    let _log = tracing::subscriber::set_default(
        tracing_subscriber::fmt()
            .with_env_filter("plugins::guest=debug")
            .with_ansi(false)
            .with_writer(move || Captured(Arc::clone(&sink)))
            .finish(),
    );
    let t = set_up(&under, Some(1), false).await;
    let fallbacks = Fallbacks::default();
    let body = fallbacks.filtered(&t, mode, DESKTOP_JSON).await;
    assert_filtered(
        DESKTOP_JSON,
        &body,
        &[
            "7MLi9tH9YOI",
            "JV01lwh8whc",
            "BJvOi5GshTA",
            "NtwIzDAvW_U",
            "3SnSzbb4jo8",
        ],
    );
    fallbacks.check(mode);
    let said = String::from_utf8_lossy(&log.lock().expect("the log")).into_owned();
    assert!(
        said.contains("storage: a write was refused"),
        "{mode}: the quota's refusal is logged: {said}"
    );

    let mirror = Arc::clone(t.registry.mirror().expect("a mirror"));
    let token = mirror
        .served_token(&t.subject, &CapabilityKind::Annotator)
        .expect("the annotator held");
    under.grants.revoke(&token).await;
    wait_for(&mirror, "the annotator's revocation", || {
        mirror
            .served_token(&t.subject, &CapabilityKind::Annotator)
            .is_none()
    })
    .await;
    // Revoked: every item there, and the page says the grant is gone.
    let body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    assert_noticed(DESKTOP_JSON, &body, REFUSED);
    (under.stop)().await;
    t.youtube.shutdown().await;
}

/// The annotator's budget spent: the inference grant lent to it narrowed
/// at the daemon to `state.day_tokens < 1` after the warm-up was annotated
/// (as the lead's live run did with `icanhaz grants narrow`; an install
/// with that budget was refused from its first call, since admission
/// charges the reservation before it reads the clause, and the test then
/// passed with nothing ever annotated: code critique 5). Inference says
/// `denied` with its sentence, as it does for any refusal: the WIT does not
/// say "budget", so the plugin says `Refused` (`filter::Off`).
async fn a_spent_budget_says_so(under: Under, mode: &str) {
    let t = set_up(&under, None, false).await;
    // The warm-up was let in and annotated: its seen mark is kept under
    // the rubric it was annotated with.
    let storage = storage_of(&t);
    let rubric = storage.get("s/rubric").await.expect("the warm-up's rubric");
    let rubric = String::from_utf8(rubric.to_vec()).expect("a version");
    assert!(
        storage
            .get(&format!("d2/{rubric}/warmupitem1"))
            .await
            .is_some(),
        "{mode}: the warm-up was annotated"
    );
    let mirror = t.registry.mirror().expect("a mirror");
    let (lent, _) = mirror
        .inference_held_for(&t.subject, false)
        .expect("the annotator's inference grant");
    under
        .grants
        .narrow(&lent, ezcap::Narrowing::allow("state.day_tokens < 1"))
        .await;
    // A loaded daemon may not reach the gate within the wait: the items
    // are then `pending` (no notice, nothing filtered), and the next load,
    // the background work done, asks again. Three loads at most.
    let calls = t.served.annotate_calls();
    let mut body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    for _ in 0..2 {
        if count(&body, REFUSED) == 1 {
            break;
        }
        assert!(body == fixture(DESKTOP_JSON), "{mode}: pending, untouched");
        println!("{mode}: the budget's denial was not ready within the wait");
        within(t.served.idle(), "the background annotation").await;
        body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    }
    assert_noticed(DESKTOP_JSON, &body, REFUSED);
    assert!(
        t.served.annotate_calls() > calls,
        "{mode}: the denied load was asked about"
    );
    println!("{mode}: the budget spent, the page says {REFUSED:?}");

    // The reload, with no wait at all (H6-3): a denial is not stored at
    // icanhaz, so the stored lookup alone says `pending`; the host
    // remembers how the last background task for these items ended, and
    // the page still says why.
    set_plugin(&under, &t.registry, &t.subject, "remove", 0.0).await;
    within(t.served.idle(), "the background annotation").await;
    let body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    assert_noticed(DESKTOP_JSON, &body, REFUSED);
    (under.stop)().await;
    t.youtube.shutdown().await;
}

/// Host review H6-3, the plugin's half: answers slower than the wait. With
/// `deadline-ms` at 1 no fresh item is ready in time; the first two
/// all-`pending` responses are cold pages and say nothing, the third says
/// answers are slow; a decided item ends the streak, so the next cold page
/// says nothing again.
async fn answers_that_do_not_come_say_so(under: Under, mode: &str) {
    const SLOW: &str = "ytfilter: videos here have not been checked yet (answers are slow).";
    let t = set_up(&under, None, false).await;
    set_plugin(&under, &t.registry, &t.subject, "remove", 1.0).await;
    // One-item pages, so the daemon is not left busy (a stored lookup
    // queued behind a big batch can outlast its two-second allowance and
    // read as `unreachable`: SESSION.md).
    for name in ["plain-1.json", "plain-2.json"] {
        let body = fetch(&t.client, t.port, name).await;
        assert!(body == fixture(name), "{mode}: {name}: pending, no notice");
    }
    let body = fetch(&t.client, t.port, "plain-3.json").await;
    assert_noticed("plain-3.json", &body, SLOW);
    // A decided item ends the streak: the warm-up, annotated and stored
    // in `set_up`, comes back decided from the stored lookup even at 1 ms.
    within(t.served.idle(), "the background annotation").await;
    let body = fetch(&t.client, t.port, "warm-up.json").await;
    assert!(
        body == fixture("warm-up.json"),
        "{mode}: decided, kept, no notice: {}",
        String::from_utf8_lossy(&body)
    );
    // So the next cold page is the first of a new streak: no notice.
    let body = fetch(&t.client, t.port, "plain-4.json").await;
    assert!(
        body == fixture("plain-4.json"),
        "{mode}: a cold page after the streak ended: no notice"
    );
    (under.stop)().await;
    t.youtube.shutdown().await
}

/// The plugin's local storage, as witmproxy keeps it (seeded or read by a
/// test, past the plugin's own scope).
fn storage_of(t: &Setup) -> crate::wasm::LocalStorageClient {
    let plugin = t
        .registry
        .plugins()
        .values()
        .find(|p| p.subject() == t.subject)
        .map(|p| (**p).clone())
        .expect("installed");
    t.registry.storage_for_test(&plugin)
}

/// Host review finding 7 (H7): a row the plugin kept before annotate
/// re-judged batch removals alone, `d/<rubric>/<id>` with a
/// `not-worth-it` verdict, is never read again, neither as a verdict nor
/// as "seen before". Seeded for a video no rule matches, under the rubric
/// in force: with the cap at its floor the video stays fresh (nothing is
/// asked, the page says some were not checked); the daemon working, it
/// stays; the daemon stopped, it stays and the page says why.
async fn an_old_decision_row_changes_nothing(under: Under, mode: &str) {
    let t = set_up(&under, None, false).await;
    let storage = storage_of(&t);
    let rubric = storage
        .get("s/rubric")
        .await
        .expect("the warm-up's rubric is kept");
    let rubric = String::from_utf8(rubric.to_vec()).expect("a version");
    let kept = ids(DESKTOP_JSON, &fixture(DESKTOP_JSON));
    let plain = kept
        .iter()
        .find(|id| !matching(DESKTOP_JSON).contains(id))
        .expect("an item no rule matches")
        .clone();
    let row = br#"{"verdict":"not-worth-it","labels":[{"name":"clickbait","score":1000}],"reason":"an old batch verdict"}"#;
    assert!(
        storage
            .set(format!("d/{rubric}/{plain}"), row.to_vec())
            .await,
        "seeded"
    );

    // The cap at its floor: the seeded video is fresh, so nothing is asked.
    set_cap(&under, &t.registry, &t.subject, 0.0).await;
    let calls = t.served.annotate_calls();
    let body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    assert_noticed(DESKTOP_JSON, &body, ASKS_CAP);
    assert_eq!(
        t.served.annotate_calls(),
        calls,
        "{mode}: the old row is not \"seen\""
    );

    // Asked as usual: only what the rules match goes.
    set_cap(&under, &t.registry, &t.subject, 256.0).await;
    let body = Fallbacks::default().filtered(&t, mode, DESKTOP_JSON).await;
    assert!(ids(DESKTOP_JSON, &body).contains(&plain), "{mode}: kept");
    // Decided under the new prefix, the old row is deleted (H6-5): it no
    // longer holds a slot of the plugin's key quota.
    assert!(
        storage.get(&format!("d2/{rubric}/{plain}")).await.is_some(),
        "{mode}: marked under d2/"
    );
    assert_eq!(
        storage.get(&format!("d/{rubric}/{plain}")).await,
        None,
        "{mode}: the old row is gone"
    );
    assert_filtered(
        DESKTOP_JSON,
        &body,
        &[
            "7MLi9tH9YOI",
            "JV01lwh8whc",
            "BJvOi5GshTA",
            "NtwIzDAvW_U",
            "3SnSzbb4jo8",
        ],
    );

    // icanhaz away: nothing is filtered, the old row least of all.
    (under.stop)().await;
    let body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    assert_noticed(DESKTOP_JSON, &body, UNREACHABLE);
    t.youtube.shutdown().await;
}

/// The rest of host review m73's findings 1 and 2, on a plugin whose
/// content scope was widened past who asks (so the guest's own check is
/// what stands): another site's request is still not asked about; at most
/// `fresh-asks-per-minute` fresh items a minute are, while seen ones still
/// are; a body still arriving after five seconds is relayed whole, unread.
async fn who_asks_the_cap_and_the_events_time(under: Under, mode: &str) {
    // The cap counts by the clock's minute: the steps below must fall in
    // one, so they start early in it.
    let into_minute = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("after 1970")
        .as_secs()
        % 60;
    if into_minute > 30 {
        tokio::time::sleep(Duration::from_secs(61 - into_minute)).await;
    }
    let t = set_up(&under, None, true).await;
    let served = &t.served;

    // A widened scope: the guest still refuses another site's request.
    let calls = served.annotate_calls();
    let image = fetch_as(&t.client, t.port, DESKTOP_JSON, CROSS_SITE_IMAGE).await;
    assert!(
        image == fixture(DESKTOP_JSON),
        "{mode}: a cross-site image: untouched"
    );
    // The embedded player (H6-1), the scope widened: the guest refuses.
    let embedded = fetch_as(&t.client, t.port, WATCH_NEXT, EMBEDDED_PLAYER).await;
    assert!(
        embedded == fixture(WATCH_NEXT),
        "{mode}: the embedded player: untouched"
    );
    assert_eq!(served.annotate_calls(), calls, "{mode}: not asked about");

    // The cap at five a minute; the warm-up was one. Of five fresh items
    // four are asked about and go, the fifth is not and stays; again, the
    // four seen are asked (and answered from icanhaz's store) and the fifth
    // still is not.
    set_cap(&under, &t.registry, &t.subject, 5.0).await;
    let ids_of = |body: &[u8]| ids("capped.json", body);
    let first = fetch(&t.client, t.port, "capped.json").await;
    assert_eq!(
        ids_of(&first),
        vec!["capped00004"],
        "{mode}: the sixth fresh item not asked"
    );
    // Mission 7: the response says some were not checked.
    assert_eq!(count(&first, ASKS_CAP), 1, "{mode}: the cap's notice");
    let again = fetch(&t.client, t.port, "capped.json").await;
    assert_eq!(
        ids_of(&again),
        vec!["capped00004"],
        "{mode}: the seen ones still answered"
    );
    assert_eq!(count(&again, ASKS_CAP), 1, "{mode}: the cap's notice again");

    // The cap at its floor, 0: nothing fresh is asked, no call is made,
    // and the page says so.
    set_cap(&under, &t.registry, &t.subject, 0.0).await;
    let calls = served.annotate_calls();
    let body = fetch(&t.client, t.port, DESKTOP_JSON).await;
    assert_noticed(DESKTOP_JSON, &body, ASKS_CAP);
    assert_eq!(served.annotate_calls(), calls, "{mode}: nothing asked");

    // A body that takes 7 s to arrive, `deadline-ms` at 6000: the plugin
    // stops buffering at five and relays the rest unread, rather than
    // spend the event's last seconds parsing and waiting on annotate.
    let started = Instant::now();
    let slow = fetch(&t.client, t.port, &format!("slow:{DESKTOP_JSON}")).await;
    assert!(
        slow == fixture(DESKTOP_JSON),
        "{mode}: the whole page, untouched"
    );
    assert!(started.elapsed() >= DRIBBLE, "it did dribble");
    (under.stop)().await;
    t.youtube.shutdown().await;
}

/// `fut`, or a failure naming `what` after ten seconds.
async fn within<T>(fut: impl std::future::Future<Output = T>, what: &str) -> T {
    tokio::time::timeout(Duration::from_secs(10), fut)
        .await
        .unwrap_or_else(|_| panic!("never came: {what}"))
}

#[tokio::test]
async fn the_fixtures_through_the_proxy_under_a_child_daemon() {
    the_fixtures_through_the_proxy(under_child().await, "child").await;
}

#[tokio::test]
async fn who_asks_the_cap_and_the_events_time_under_a_child_daemon() {
    who_asks_the_cap_and_the_events_time(under_child().await, "child").await;
}

#[tokio::test]
async fn a_revoked_annotator_stops_the_filter_under_a_child_daemon() {
    a_revoked_annotator_stops_the_filter(under_child().await, "child").await;
}

#[tokio::test]
async fn a_spent_budget_says_so_under_a_child_daemon() {
    a_spent_budget_says_so(under_child().await, "child").await;
}

#[tokio::test]
async fn an_old_decision_row_changes_nothing_under_a_child_daemon() {
    an_old_decision_row_changes_nothing(under_child().await, "child").await;
}

#[tokio::test]
async fn answers_that_do_not_come_say_so_under_a_child_daemon() {
    answers_that_do_not_come_say_so(under_child().await, "child").await;
}

/// The plugin sizes its annotate calls to icanhaz's own limit (code
/// critique 8): the two constants must agree.
#[test]
fn the_plugin_knows_the_annotate_calls_limits() {
    assert_eq!(
        witmproxy_plugin_ytfilter::filter::MAX_CALL_BYTES,
        annotate_core::MAX_CALL_BYTES
    );
    assert_eq!(
        witmproxy_plugin_ytfilter::filter::MAX_ASK,
        annotate_core::MAX_ITEMS
    );
}
