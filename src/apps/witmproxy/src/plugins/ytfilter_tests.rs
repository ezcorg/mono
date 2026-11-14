// SPDX-License-Identifier: AGPL-3.0-only
//! The ytfilter plugin (`src/rust/witmproxy-plugin-ytfilter`) end to end:
//! the recorded YouTube responses (its `fixtures/`), served by a stand-in for
//! YouTube on loopback, through a real witmproxy with the signed plugin
//! installed, deciding with the annotator of a real `icanhazd` (`child`)
//! (`docs/agent-2026-11-13/youtube.md`, "Proof").
//!
//! Why here and not beside noshorts' tests in the plugin's crate: the
//! daemon, its consent that approves an annotator grant (`test-yes`, a
//! human saying yes; `auto` refuses it by design) and the operator's hand on
//! its rubric are this crate's test scaffolding (`modes_tests`), private to
//! it.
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

use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
    CapabilityKind as WireKind, ConfigurationRequest,
};
use icanhaz_client::bindings::configuration::icanhaz::nocap::configuration_editor;
use tokio_rustls::TlsAcceptor;
use witmproxy_plugin_ytfilter::feed::Feed;
use witmproxy_plugin_ytfilter::filter::{HOSTS_CLAUSE, content_scope, request_scope};

use crate::test_utils::ytfilter_plugin_path;

/// The consent the child daemon runs with: yes to everything (see
/// `inference_tests.rs`).
const YES: &str = "test-yes";

/// Phrases from the search fixtures' titles. "hip hop" picks a title with
/// an `&` in it, which the review page must escape.
const RULES: &str = "clickbait: caught on camera, disturbing, hip hop, dull";
const PHRASES: &[&str] = &["caught on camera", "disturbing", "hip hop", "dull"];
const POLICY: &str = "not-worth-it: clickbait >= 700";

const HTML: &str = "text/html; charset=utf-8";
const JSON: &str = "application/json; charset=UTF-8";

/// A continuation no capture has: a title with markup and control
/// characters (none of the fixtures' titles has either) that a rule
/// matches once they are cleaned away, beside a plain one.
const HOSTILE: &str = r#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{"targetId":"watch-next-feed","continuationItems":[{"videoWithContextRenderer":{"videoId":"hostile0001","headline":{"runs":[{"text":"<script>alert(1)</script>\u0007 Dull \u202eknives"}]},"shortBylineText":{"runs":[{"text":"<b>Bait</b>"}]}}},{"videoWithContextRenderer":{"videoId":"keptitem001","headline":{"runs":[{"text":"A calm lecture on soil"}]},"shortBylineText":{"runs":[{"text":"Calm"}]}}},{"continuationItemRenderer":{"trigger":"CONTINUATION_TRIGGER_ON_ITEM_SHOWN"}}]}}]}"#;

/// One plain item no other response has, for the first call of all.
const WARM_UP: &str = r#"{"onResponseReceivedEndpoints":[{"appendContinuationItemsAction":{"targetId":"watch-next-feed","continuationItems":[{"videoWithContextRenderer":{"videoId":"warmupitem1","headline":{"runs":[{"text":"Warming up"}]}}}]}}]}"#;

fn fixture(name: &str) -> Vec<u8> {
    match name {
        "hostile.json" => return HOSTILE.as_bytes().to_vec(),
        "warm-up.json" => return WARM_UP.as_bytes().to_vec(),
        _ => {}
    }
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../rust/witmproxy-plugin-ytfilter/fixtures")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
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
                    Ok::<_, hyper::Error>(
                        hyper::Response::builder()
                            .header("content-type", content_type_of(&name))
                            .body(http_body_util::Full::new(bytes::Bytes::from(fixture(
                                &name,
                            ))))
                            .expect("a response"),
                    )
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
/// rubric: [`RULES`], [`POLICY`], the model `echo`.
async fn configure_rubric(configure: &Configure) {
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
                text("policy", POLICY),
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
        #[cfg(feature = "embedded")]
        Configure::InProcess(registry, providers) => {
            use icanhaz_host::configuration::{UserInput as HostInput, Value};
            for (capability, instance, inputs) in wanted {
                let inputs: Vec<HostInput> = inputs
                    .into_iter()
                    .map(|u| HostInput {
                        name: u.name,
                        value: match u.value {
                            ActualInput::Select(s) => Value::Select(s),
                            ActualInput::Str(s) => Value::Str(s),
                            other => panic!("not used here: {other:?}"),
                        },
                    })
                    .collect();
                registry
                    .configure(capability, instance, &inputs)
                    .await
                    .expect("configured");
            }
            providers.reload().await;
        }
    }
}

/// The human sets the plugin's `mode` and `deadline-ms` at the tray; the
/// next settings poll hands them to the plugin's next event.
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
async fn install_ytfilter(registry: &PluginRegistry) -> String {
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
            }
            CapabilityKind::HandleEvent(EventKind::Request) => {
                assert!(when.contains("/__witm/ytfilter/review"), "{when}");
                *when = request_scope().replace(HOSTS_CLAUSE, LOOPBACK);
            }
            _ => {}
        }
    }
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

/// Each request names its fixture; the path is the one YouTube serves it
/// at, so the plugin's scope and its idea of the surface see the real one.
async fn fetch(client: &reqwest::Client, port: u16, name: &str) -> Vec<u8> {
    let base = format!("https://127.0.0.1:{port}");
    let request = match name {
        n if n.ends_with(".html") => client.get(format!("{base}/results?search_query=x")),
        n if n.contains("watch-next") || n == "hostile.json" || n == "warm-up.json" => client
            .post(format!("{base}/youtubei/v1/next?prettyPrint=false"))
            .body("{}"),
        _ => client
            .post(format!("{base}/youtubei/v1/search?prettyPrint=false"))
            .body("{}"),
    };
    let resp = request
        .header("x-fixture", name)
        .send()
        .await
        .expect("the proxy answers");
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

/// `before` without `gone`, every occurrence.
fn without(before: &[String], gone: &[String]) -> Vec<String> {
    before
        .iter()
        .filter(|id| !gone.contains(id))
        .cloned()
        .collect()
}

/// Assert `name` came back filtered: exactly the matching ids gone, the
/// rest in order, the continuation kept.
fn assert_filtered(name: &str, body: &[u8], expected: &[&str]) {
    let gone = matching(name);
    assert_eq!(gone, expected, "{name}: the ids the rules match");
    let original = ids(name, &fixture(name));
    assert_eq!(ids(name, body), without(&original, &gone), "{name}");
    assert!(
        String::from_utf8_lossy(body).contains("continuationItemRenderer"),
        "{name}: the continuation stays"
    );
    println!("{name}: removed {gone:?}");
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
/// timeout (ten seconds), so a daemon that never answers (an embedded one
/// stopped, whose streams outlive it) ends the call as `unreachable`, and
/// the plugin passes the response through, before the event is lost; and
/// long enough for 45 items under rules in a debug `icanhazd` while the
/// whole suite runs (five seconds was not, one run in four).
const DAEMON_DEADLINE: Duration = Duration::from_secs(8);

async fn the_fixtures_through_the_proxy(under: Under, mode: &str) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    // The plugin's own log lines, shown with a failure (this thread's
    // subscriber only: the test's runtime runs the plugin here).
    let _log = tracing::subscriber::set_default(
        tracing_subscriber::fmt()
            .with_env_filter("plugins::guest=debug")
            .with_test_writer()
            .finish(),
    );
    configure_rubric(&under.configure).await;
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(DAEMON_DEADLINE);
    let (registry, proxy, _feed) = witmproxy_over(&icanhaz, db, &ca, config).await;
    let youtube = stand_in_youtube(&ca).await;
    let port = youtube.listen_addr().port();
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    let subject = install_ytfilter(&registry).await;
    set_plugin(&under, &registry, &subject, "remove", 6000.0).await;

    // The daemon's first annotate call instantiates its component and opens
    // the plugin's session: seconds on a loaded machine, which is not what
    // the passes below are about. One unrelated item first, waited for.
    fetch(&client, port, "warm-up.json").await;
    let served = registry.served_for(&subject).expect("a daemon");
    within(served.idle(), "the warm-up's annotation").await;

    // Each pass that needs fresh annotations within its deadline: the
    // response, or, when the machine is too loaded for the daemon to answer
    // in time, proof that it failed open (the fixture untouched) and the
    // next load once the background work is done. On an idle machine the
    // first answer is the filtered one; the test prints when it was not.
    let filtered = |name: &'static str| {
        let (client, served) = (client.clone(), Arc::clone(&served));
        async move {
            let body = fetch(&client, port, name).await;
            if body != fixture(name) {
                return body;
            }
            println!(
                "{mode}: {name} was not ready within its deadline; it passed through untouched"
            );
            within(served.idle(), "the background annotation").await;
            fetch(&client, port, name).await
        }
    };

    // Desktop HTML, a deadline long enough for the rules: the matching ids
    // are gone, the rest and the continuation stay, the page still parses.
    let body = filtered(DESKTOP_HTML).await;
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
    let calls = served.annotate_calls();

    // Again: every decision is the plugin's own; no annotate call at all.
    let again = fetch(&client, port, DESKTOP_HTML).await;
    assert_eq!(again, body, "the same page, filtered the same");
    assert_eq!(
        served.annotate_calls(),
        calls,
        "the second pass asks nothing"
    );

    // A JSON continuation: one Short of it was decided on the page.
    let body = filtered(DESKTOP_JSON).await;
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
    set_plugin(&under, &registry, &subject, "remove", 0.0).await;
    let body = fetch(&client, port, MOBILE_JSON).await;
    assert!(body == fixture(MOBILE_JSON), "untouched within no wait");
    within(served.idle(), "the background annotation").await;
    let body = fetch(&client, port, MOBILE_JSON).await;
    assert_filtered(
        MOBILE_JSON,
        &body,
        &["KenhqQig9-o", "eHzjPGSrMiY", "84546w6UlP0"],
    );

    // Mobile HTML (the `\x` string form).
    set_plugin(&under, &registry, &subject, "remove", 6000.0).await;
    let body = filtered(MOBILE_HTML).await;
    assert_filtered(
        MOBILE_HTML,
        &body,
        &["h6faatE8b9Q", "Wk3scs5FqCY", "84546w6UlP0"],
    );

    // A hostile title: removed (a rule matches it once its control
    // characters are cleaned away), and below, on the review page, escaped.
    let body = filtered("hostile.json").await;
    assert_eq!(ids("hostile.json", &body), vec!["keptitem001"]);

    // The review page lists what went: escaped, cleaned, linked.
    let resp = client
        .get(format!("https://127.0.0.1:{port}/__witm/ytfilter/review"))
        .send()
        .await
        .expect("the proxy answers");
    assert_eq!(resp.status(), 200);
    let csp = resp
        .headers()
        .get("content-security-policy")
        .map(|v| v.to_str().unwrap_or_default().to_string())
        .unwrap_or_default();
    assert!(csp.starts_with("default-src 'none'"), "{csp}");
    let page = resp.text().await.expect("a page");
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

    // `mark`: nothing removed, the titles of what would be prefixed.
    set_plugin(&under, &registry, &subject, "mark", 6000.0).await;
    let body = fetch(&client, port, DESKTOP_HTML).await;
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

    // The daemon stops: unseen items pass through untouched, and the proxy
    // answers promptly. (Decided ones would still go: the plugin's
    // decisions are its own.)
    set_plugin(&under, &registry, &subject, "remove", 6000.0).await;
    (under.stop)().await;
    let started = Instant::now();
    let body = fetch(&client, port, WATCH_NEXT).await;
    assert!(
        body == fixture(WATCH_NEXT),
        "{mode}: untouched without a daemon"
    );
    // A child's socket closes with it, so the call fails at once; an
    // embedded daemon's call may end only at the deadline.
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
    youtube.shutdown().await;
}

/// `fut`, or a failure naming `what` after ten seconds.
async fn within<T>(fut: impl std::future::Future<Output = T>, what: &str) -> T {
    tokio::time::timeout(Duration::from_secs(10), fut)
        .await
        .unwrap_or_else(|_| panic!("never came: {what}"))
}

#[tokio::test]
async fn the_fixtures_through_the_proxy_under_a_child_daemon() {
    the_fixtures_through_the_proxy(under_child_consenting(Some(YES)).await, "child").await;
}

// One mode only (the body takes any `Under`): under `embedded` as well it
// added enough load to the suite's other daemon tests that their control
// deadlines failed on a busy machine (SESSION.md). It passed there too
// (embedded: the daemon stopped, answered in 45 ms).
