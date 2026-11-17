// SPDX-License-Identifier: AGPL-3.0-only
//! The capabilities icanhaz serves (`inference`, `annotator`), through the
//! proxy, in every mode with a daemon (`docs/agent-2026-11-13/inference.md`,
//! "Proof"; `annotate.md`, "Deadlines, and through witmproxy").
//!
//! A plugin (the test component) is called through the proxy; each request
//! names what it should do in a header (`x-witm-infer`, `x-witm-infer-stream`,
//! `x-witm-annotate`) and the plugin says how it went in a response header.
//! The test component does not ask for these capabilities in its manifest, so
//! every other test that installs it is unchanged: the tests here add them to
//! its proposal before consent, exactly as a manifest would have them.
//!
//! The daemon is configured as its operator would (over its Unix socket from
//! this uid) with
//! two backends: `echo` (returns the last user turn), and a stand-in
//! Anthropic backend on loopback that this test drives: `held` answers one
//! text delta and then waits until the test releases it (or the caller goes),
//! `billed` answers at once and bills 200 output tokens. No network beyond
//! loopback.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;

use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
    CapabilityKind as WireKind, ConfigurationRequest,
};
use icanhaz_client::bindings::configuration::icanhaz::nocap::configuration_editor;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::sync::{mpsc, watch};

use crate::plugins::capabilities::Capability as PluginCapability;
// What the tests wait on (a model call arriving, work ending) gets the
// shared generous deadline: ten seconds was seen to pass under load
// ("never came: a model call") while a debug `icanhazd` instantiated its
// annotate component.
use crate::test_utils::within;
use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability as WitCapability;

// ==============================================================================
// The stand-in backend
// ==============================================================================

/// An Anthropic Messages backend on loopback. Every request it receives is
/// reported on `arrivals` (by model) once its first text delta is out, and
/// every held one whose client went away (the daemon dropped the
/// provider's request: nothing more is generated, or paid for) on `gone`.
///
/// Models: `billed` answers at once and bills 200 output tokens; `chatty`
/// sends 200 deltas at once and then one every 10 ms until its client goes;
/// anything else (`held`) holds after one until released or its client goes.
struct StandIn {
    base_url: String,
    arrivals: mpsc::UnboundedReceiver<String>,
    gone: mpsc::UnboundedReceiver<String>,
    /// Set to `true`: every held answer finishes, now and from now on.
    release: watch::Sender<bool>,
}

async fn stand_in() -> StandIn {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    let (arrived, arrivals) = mpsc::unbounded_channel();
    let (left, gone) = mpsc::unbounded_channel();
    let (release, released) = watch::channel(false);
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let (arrived, left, released) = (arrived.clone(), left.clone(), released.clone());
            tokio::spawn(answer(socket, arrived, left, released));
        }
    });
    StandIn {
        base_url: format!("http://{addr}"),
        arrivals,
        gone,
        release,
    }
}

/// One request: read it, answer by its model.
async fn answer(
    mut socket: tokio::net::TcpStream,
    arrived: mpsc::UnboundedSender<String>,
    left: mpsc::UnboundedSender<String>,
    mut released: watch::Receiver<bool>,
) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        let n = socket.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_lowercase();
    let length: usize = head
        .lines()
        .find_map(|l| l.strip_prefix("content-length:"))
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(0);
    while buf.len() < head_end + length {
        let n = socket.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body: serde_json::Value =
        serde_json::from_slice(&buf[head_end..head_end + length]).unwrap_or_default();
    let model = body["model"].as_str().unwrap_or_default().to_string();
    let event = |data: &str| format!("data: {data}\n\n");
    let start =
        r#"{"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}"#;
    let delta = |text: &str| {
        format!(
            r#"{{"type":"content_block_delta","index":0,"delta":{{"type":"text_delta","text":"{text}"}}}}"#
        )
    };
    let end = |output: u64| {
        format!(
            "{}{}",
            event(&format!(
                r#"{{"type":"message_delta","delta":{{"stop_reason":"end_turn"}},"usage":{{"output_tokens":{output}}}}}"#
            )),
            event(r#"{"type":"message_stop"}"#)
        )
    };
    let header = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n";
    // `heldecho` holds like `held`, then answers the last user turn as is
    // (as `echo` does), so an annotate draft parses.
    let opening = if model == "heldecho" {
        "\\n"
    } else {
        "partial "
    };
    let mut first = format!("{header}{}{}", event(start), event(&delta(opening)));
    if model == "chatty" {
        for _ in 0..200 {
            first.push_str(&event(&delta("word ")));
        }
    }
    if socket.write_all(first.as_bytes()).await.is_err() || socket.flush().await.is_err() {
        return;
    }
    let _ = arrived.send(model.clone());
    match model.as_str() {
        "billed" => {
            let _ = socket.write_all(end(200).as_bytes()).await;
        }
        "chatty" => {
            // A model that keeps generating: a delta every 10 ms until the
            // daemon drops the request (a write fails), bounded so a client
            // that never goes ends the test.
            for _ in 0..3000 {
                tokio::time::sleep(Duration::from_millis(10)).await;
                if socket
                    .write_all(event(&delta("more ")).as_bytes())
                    .await
                    .is_err()
                    || socket.flush().await.is_err()
                {
                    let _ = left.send(model);
                    return;
                }
            }
        }
        _ => {
            // Held until the test releases it, or the client goes away
            // (a read of zero: the daemon dropped the provider's request).
            let (mut read, mut write) = socket.into_split();
            let mut rest = [0u8; 64];
            let go = tokio::select! {
                r = released.wait_for(|r| *r) => r.is_ok(),
                _ = read.read(&mut rest) => false,
            };
            if go {
                let last = body["messages"]
                    .as_array()
                    .and_then(|m| m.last())
                    .and_then(|m| m["content"].as_str())
                    .unwrap_or_default()
                    .to_string();
                let text = if model == "heldecho" {
                    let quoted = serde_json::to_string(&last).unwrap_or_default();
                    quoted.trim_matches('"').to_string()
                } else {
                    "done".to_string()
                };
                let finish = format!("{}{}", event(&delta(&text)), end(5));
                let _ = write.write_all(finish.as_bytes()).await;
            } else {
                let _ = left.send(model);
            }
        }
    }
}

// ==============================================================================
// The daemon's configuration, as its operator sets it
// ==============================================================================

/// Configure `echo` and the stand-in as inference backends, and the annotate
/// rubric: `rules` drafted, the model `echo`.
async fn configure(configure: &Configure, stand_in: &str, rules: &str) {
    configure_with(configure, stand_in, rules, "echo").await;
}

/// [`configure`], the rubric's model `model`.
async fn configure_with(configure: &Configure, stand_in: &str, rules: &str, model: &str) {
    use icanhaz_client::bindings::configuration::ezco::ezcap::forms::{ActualInput, UserInput};
    let str_ = |name: &str, v: &str| UserInput {
        name: name.to_string(),
        value: ActualInput::Str(v.to_string()),
    };
    let select = |name: &str, v: &str| UserInput {
        name: name.to_string(),
        value: ActualInput::Select(v.to_string()),
    };
    let secret = |name: &str, v: &str| UserInput {
        name: name.to_string(),
        value: ActualInput::Secret(v.to_string()),
    };
    let wanted: Vec<(&str, &str, Vec<UserInput>)> = vec![
        (
            "inference",
            "echo",
            vec![select("kind", "echo"), str_("models", "echo")],
        ),
        (
            "inference",
            "stand-in",
            vec![
                select("kind", "anthropic"),
                str_("base_url", stand_in),
                secret("api_key", "not a key"),
                str_("models", "held,billed,chatty,forbidden,heldecho"),
            ],
        ),
        (
            "annotate",
            "default",
            vec![str_("rules", rules), str_("model", model)],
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
                    EVENT_DEADLINE,
                    icanhaz_client::broker::request(operator, (), &want, "the test", None),
                )
                .await
                .expect("the operator reaches the daemon")
                .expect("a configuration grant")
                .token;
                let set = Client::call(
                    EVENT_DEADLINE,
                    configuration_editor::set(operator, (), &grant, instance, &inputs),
                )
                .await
                .expect("the operator reaches the daemon");
                assert!(set.is_ok(), "{capability}/{instance}: {set:?}");
            }
        }
    }
}

// ==============================================================================
// Through the proxy
// ==============================================================================

/// A plugin capability the test component's manifest does not ask for,
/// added to its proposal.
fn wanted_capability(kind: CapabilityKind, allow: &str) -> PluginCapability {
    PluginCapability {
        inner: WitCapability {
            kind,
            scope: ScopeWire {
                when: "true".to_string(),
                allow: allow.to_string(),
            },
        },
        granted: false,
        when: None,
        token: None,
    }
}

/// Install the test component, asking also for `extra`; every capability
/// must be granted.
async fn install_asking(registry: &PluginRegistry, extra: Vec<PluginCapability>) -> String {
    let bytes = std::fs::read(test_component_path().expect("built")).expect("plugin built");
    let mut plugin = registry
        .plugin_from_component(bytes)
        .await
        .expect("a plugin");
    plugin.capabilities.extend(extra);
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

/// One request through the proxy carrying `headers`; the response's headers.
async fn ask(
    client: &reqwest::Client,
    port: u16,
    headers: &[(&str, &str)],
) -> reqwest::header::HeaderMap {
    let mut req = client.get(format!("https://127.0.0.1:{port}/"));
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let resp = req.send().await.expect("the proxy answers");
    assert!(resp.status().is_success(), "{}", resp.status());
    resp.headers().clone()
}

fn said(headers: &reqwest::header::HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
        .unwrap_or_else(|| panic!("the plugin did not say {name}: {headers:?}"))
}

/// What a test drives: the proxy in front of a registry over the daemon,
/// the loopback page it is asked for, and its client.
struct Proxied {
    registry: Arc<PluginRegistry>,
    mirror: Arc<crate::plugins::mirror::Mirror>,
    _proxy: WitmProxy,
    _feed: tokio::task::JoinHandle<()>,
    _target: crate::test_utils::ServerHandle,
    client: reqwest::Client,
    port: u16,
    _db_dir: tempfile::TempDir,
}

async fn proxied(icanhaz: &Icanhaz) -> Proxied {
    proxied_limited(icanhaz, None).await
}

/// [`proxied`], the plugins under `limits` when given.
async fn proxied_limited(
    icanhaz: &Icanhaz,
    limits: Option<crate::plugins::limits::ResolvedLimits>,
) -> Proxied {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, db_dir) = create_db().await;
    let (registry, mut proxy, feed) =
        super::witmproxy_over_limited(icanhaz, db, &ca, config, limits).await;
    let _ = &mut proxy;
    let mirror = Arc::clone(registry.mirror().expect("a mirror"));
    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let port = target.listen_addr().port();
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    Proxied {
        registry,
        mirror,
        _proxy: proxy,
        _feed: feed,
        _target: target,
        client,
        port,
        _db_dir: db_dir,
    }
}

/// The deadline the tests run calls on the daemon's capabilities under:
/// long enough for a loaded machine, and shorter than the plugin's own event
/// timeout (ten seconds), so a call whose transport stalls is seen to end as
/// `unreachable` at the deadline rather than as the event's timeout.
const TEST_INFERENCE_TIMEOUT: Duration = Duration::from_secs(5);

/// The deadline for the annotate tests that hold work at the model on
/// purpose (`held`): a held task must outlast everything the test does
/// while it is held, which on a loaded machine was more than
/// [`TEST_INFERENCE_TIMEOUT`] (a task that ends at its deadline frees its
/// slot, and a cap counted then counts the machine). The synchronous part
/// of an annotate call is bounded by its wait and `STORED_ALLOWANCE`, not by
/// this, so it still ends before the plugin's event timeout.
const HELD_WORK_DEADLINE: Duration = Duration::from_secs(30);

/// How many times, in all, a test asks again a call whose stored lookup
/// came back `unreachable`. A loaded daemon holding work of the same grant
/// at the model misses the lookup's allowance now and then (SESSION.md);
/// missing it more often than this is the lookup slowing as a rule, which
/// is a regression of its own and fails the test.
const LOOKUP_RETRIES: usize = 5;

/// `ask` for an annotation, again (at most `retries` times, a growing
/// pause between tries: nothing on the served side says when a lookup
/// would be answered) while the call comes back `unreachable`. Each
/// `unreachable` call must have started no task: `served`'s count is the
/// same after it as before, which holds because the caller makes no other
/// call of that plugin meanwhile. The reply, and how many were asked again.
async fn annotations_answered(
    client: &reqwest::Client,
    port: u16,
    headers: &[(&str, &str)],
    served: &crate::wasm::Served,
    retries: usize,
) -> (String, usize) {
    let mut last = String::new();
    for again in 0..=retries {
        let before = served.annotate_tasks_started();
        last = said(&ask(client, port, headers).await, "x-witm-annotations");
        if !last.starts_with("unreachable: ") {
            return (last, again);
        }
        assert_eq!(
            served.annotate_tasks_started(),
            before,
            "an `unreachable` call started a task: {last}"
        );
        let pause = 100 * u64::try_from(again + 1).expect("a handful");
        tokio::time::sleep(Duration::from_millis(pause)).await;
    }
    panic!(
        "still `unreachable` after {} tries; the last reply: {last}",
        retries + 1
    );
}

// ==============================================================================
// inference
// ==============================================================================

/// The budget the plugin's inference grant is asked with. A `held` or
/// `billed` call asks for 500 tokens of output and reserves 532 (its output
/// bound, its 8 bytes of role and prompt, 16 for the request and 8 for the
/// message): three in flight pass the clause together, a fourth would not.
/// It also keeps the plugin off one model the daemon serves, `forbidden`.
const BUDGET: &str = r#"state.tokens < 2000 && call.args.request.model != "forbidden""#;

async fn inference_through_the_proxy(under: Under, mode: &str) {
    let mut stand_in = stand_in().await;
    configure(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
    )
    .await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(TEST_INFERENCE_TIMEOUT);
    let p = proxied(&icanhaz).await;
    let subject = install_asking(
        &p.registry,
        vec![wanted_capability(CapabilityKind::Inference, BUDGET)],
    )
    .await;
    let inference = CapabilityKind::Inference;
    assert!(
        p.mirror.served_token(&subject, &inference).is_some(),
        "held at the daemon, its token in the mirror"
    );

    // A completion against `echo`, whole and streamed.
    // (A bound on the output: left to the daemon, a call reserves its
    // 4,096-token ceiling, past this budget on its own.)
    let done = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer", "hello through the proxy"),
            ("x-witm-max-tokens", "100"),
        ],
    )
    .await;
    let done = said(&done, "x-witm-inference");
    assert!(
        done.starts_with("ok ") && done.ends_with(": hello through the proxy"),
        "{mode}: {done}"
    );
    let streamed = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer-stream", "streamed words"),
            ("x-witm-max-tokens", "100"),
        ],
    )
    .await;
    assert_eq!(said(&streamed, "x-witm-stream-text"), "streamed words");
    assert!(
        said(&streamed, "x-witm-inference").starts_with("ok "),
        "{streamed:?}"
    );

    // A model the daemon serves and the scope rules out: the gate's
    // refusal, `capability(denied(sentence))`, exactly.
    let outside = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer", "x"),
            ("x-witm-model", "forbidden"),
            ("x-witm-max-tokens", "10"),
        ],
    )
    .await;
    let outside = said(&outside, "x-witm-inference");
    assert!(
        outside.starts_with("denied: ") && outside.contains("forbidden"),
        "{mode}: {outside}"
    );
    assert!(
        stand_in.arrivals.try_recv().is_err(),
        "nothing reached the model"
    );

    // A plugin that never reads its stream (fix round, item 3): the relay
    // waits for it no longer than the call's deadline, the future says so,
    // and the daemon's call is dropped, so the backend stops generating.
    let unread = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer-stream", "chatty"),
            ("x-witm-model", "chatty"),
            ("x-witm-max-tokens", "100"),
            ("x-witm-stream-read", "none"),
        ],
    )
    .await;
    let unread = said(&unread, "x-witm-inference");
    assert!(unread.starts_with("unreachable: "), "{mode}: {unread}");
    assert_eq!(
        within(stand_in.arrivals.recv(), "an arrival at the backend")
            .await
            .as_deref(),
        Some("chatty")
    );
    assert_eq!(
        within(stand_in.gone.recv(), "the backend's client going away")
            .await
            .as_deref(),
        Some("chatty"),
        "{mode}: the daemon dropped the backend's request"
    );
    // A plugin that drops its stream unread: the same, at once.
    let dropped = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer-stream", "chatty"),
            ("x-witm-model", "chatty"),
            ("x-witm-max-tokens", "100"),
            ("x-witm-stream-read", "drop"),
        ],
    )
    .await;
    assert!(
        said(&dropped, "x-witm-inference").starts_with("failed: "),
        "{dropped:?}"
    );
    assert_eq!(
        within(stand_in.arrivals.recv(), "an arrival at the backend")
            .await
            .as_deref(),
        Some("chatty")
    );
    assert_eq!(
        within(stand_in.gone.recv(), "the backend's client going away")
            .await
            .as_deref(),
        Some("chatty")
    );

    // Concurrent calls that would each pass alone: five held calls at once,
    // each reserving 532 under `state.tokens < 2000`. Three are admitted and
    // wait at the backend; the other two are refused with the gate's
    // sentence, at once.
    let held = [
        ("x-witm-infer", "held"),
        ("x-witm-model", "held"),
        ("x-witm-max-tokens", "500"),
    ];
    let mut calls: futures::stream::FuturesUnordered<_> = (0..5)
        .map(|_| {
            let client = p.client.clone();
            let port = p.port;
            tokio::spawn(async move { said(&ask(&client, port, &held).await, "x-witm-inference") })
        })
        .collect();
    let (mut admitted, mut refused) = (0, Vec::new());
    use futures::StreamExt as _;
    while admitted + refused.len() < 5 {
        tokio::select! {
            Some(_) = stand_in.arrivals.recv() => admitted += 1,
            Some(done) = calls.next() => refused.push(done.expect("the call ran")),
        }
    }
    assert_eq!(
        admitted, 3,
        "{mode}: three in flight fit the budget: {refused:?}"
    );
    for r in &refused {
        assert!(r.starts_with("denied: "), "{mode}: refused as denied: {r}");
    }
    stand_in.release.send_replace(true);
    while let Some(done) = calls.next().await {
        let done = done.expect("the call ran");
        assert!(
            done.starts_with("ok ") && done.ends_with("partial done"),
            "{done}"
        );
    }

    // Spent past its limit: each `billed` call settles to 210 tokens; the
    // first passes alone, and some later one is refused.
    let billed = [
        ("x-witm-infer", "billed"),
        ("x-witm-model", "billed"),
        ("x-witm-max-tokens", "500"),
    ];
    let first = said(&ask(&p.client, p.port, &billed).await, "x-witm-inference");
    assert!(first.starts_with("ok "), "{first}");
    let mut denied = None;
    for _ in 0..20 {
        let r = said(&ask(&p.client, p.port, &billed).await, "x-witm-inference");
        if !r.starts_with("ok ") {
            denied = Some(r);
            break;
        }
    }
    let denied = denied.expect("the budget ran out");
    assert!(denied.starts_with("denied: "), "{mode}: {denied}");

    // A model the daemon does not serve is the provider's failure, not a
    // refusal; a clause on the model would have made it one.
    let unknown = ask(
        &p.client,
        p.port,
        &[("x-witm-infer", "x"), ("x-witm-model", "nonesuch")],
    )
    .await;
    assert_eq!(
        said(&unknown, "x-witm-inference"),
        "failed: inference: no configured provider serves `nonesuch`",
        "{mode}"
    );

    // Revoked at the daemon mid-stream: the stream ends where it was and
    // the future says `unavailable`; the provider then stops handing the
    // model out.
    stand_in.release.send_replace(false);
    // (The `billed` calls' arrivals, already answered.)
    while stand_in.arrivals.try_recv().is_ok() {}
    let token = p.mirror.served_token(&subject, &inference).expect("held");
    let streaming = {
        let client = p.client.clone();
        let port = p.port;
        tokio::spawn(async move {
            ask(
                &client,
                port,
                &[
                    ("x-witm-infer-stream", "held"),
                    ("x-witm-model", "held"),
                    ("x-witm-max-tokens", "50"),
                ],
            )
            .await
        })
    };
    assert_eq!(
        within(stand_in.arrivals.recv(), "an arrival at the backend")
            .await
            .as_deref(),
        Some("held")
    );
    under.grants.revoke(&token).await;
    let ended = streaming.await.expect("the call ran");
    // The stream ends where it was: the delta the backend sent before the
    // revocation reached the plugin, or was still in flight when the daemon
    // ended the stream (it ends it at once, not after what is buffered).
    let text = said(&ended, "x-witm-stream-text");
    assert!("partial ".starts_with(&text), "{mode}: {text:?}");
    assert_eq!(said(&ended, "x-witm-inference"), "unavailable", "{mode}");
    wait_for(&p.mirror, "the revocation", || {
        p.mirror.served_token(&subject, &inference).is_none()
    })
    .await;
    let gone = ask(&p.client, p.port, &[("x-witm-infer", "again")]).await;
    assert_eq!(said(&gone, "x-witm-inference"), "none");

    // Asked again (the same component installed again: the grant it held is
    // gone, so it is asked for), and then the daemon goes away mid-call: the
    // call is `unreachable`, and the next request through the proxy is
    // answered, the plugin told the same.
    install_asking(
        &p.registry,
        vec![wanted_capability(CapabilityKind::Inference, BUDGET)],
    )
    .await;
    let calling = {
        let client = p.client.clone();
        let port = p.port;
        tokio::spawn(async move {
            ask(
                &client,
                port,
                &[
                    ("x-witm-infer", "held"),
                    ("x-witm-model", "held"),
                    ("x-witm-max-tokens", "50"),
                ],
            )
            .await
        })
    };
    assert_eq!(
        within(stand_in.arrivals.recv(), "an arrival at the backend")
            .await
            .as_deref(),
        Some("held")
    );
    (under.stop)().await;
    let cut = said(&calling.await.expect("the call ran"), "x-witm-inference");
    assert!(cut.starts_with("unreachable: "), "{mode}: {cut}");
    let t = Instant::now();
    let after = said(
        &ask(&p.client, p.port, &[("x-witm-infer", "anyone?")]).await,
        "x-witm-inference",
    );
    assert!(after.starts_with("unreachable: "), "{mode}: {after}");
    println!(
        "{mode}: with the daemon gone, the next call through the proxy answered in {:?}",
        t.elapsed()
    );
}

#[tokio::test]
async fn inference_through_a_child_daemon() {
    inference_through_the_proxy(under_child().await, "child").await;
}

#[tokio::test]
async fn inference_through_a_daemon_somebody_else_runs() {
    inference_through_the_proxy(under_remote().await, "ws://").await;
}

#[cfg(feature = "remote")]
#[tokio::test]
async fn inference_through_a_daemon_over_iroh() {
    inference_through_the_proxy(under_iroh().await, "iroh").await;
}

// ==============================================================================
// annotate
// ==============================================================================

const CLICKBAIT: &str = "https://www.youtube.com/watch?v=aaaaaaaaaaa|You won't believe this trick";
const LECTURE: &str = "https://youtu.be/bbbbbbbbbbb|A calm lecture on soil";

/// The annotator alone: its inference grant is asked for on the plugin's
/// behalf with the annotator's `allow` as its budget, held, and lent to the
/// component grant, never handed to the plugin.
async fn annotate_through_the_proxy(under: Under, mode: &str) {
    let mut stand_in = stand_in().await;
    configure(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
    )
    .await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(HELD_WORK_DEADLINE);
    let p = proxied(&icanhaz).await;
    let subject = install_asking(
        &p.registry,
        vec![wanted_capability(
            CapabilityKind::Annotator,
            "state.tokens < 1000000",
        )],
    )
    .await;
    // The lent inference grant is held for the plugin, and not its to use.
    let (lent, _) = p
        .mirror
        .held_for(&subject, &CapabilityKind::Inference)
        .expect("an inference grant held for the annotator");
    assert!(
        p.mirror
            .served_token(&subject, &CapabilityKind::Inference)
            .is_none()
    );
    let annotator = p
        .mirror
        .served_token(&subject, &CapabilityKind::Annotator)
        .expect("the annotator held");
    assert_eq!(p.mirror.delegated_of(&annotator), Some(vec![lent]));
    let model = ask(&p.client, p.port, &[("x-witm-infer", "mine?")]).await;
    assert_eq!(said(&model, "x-witm-inference"), "none");

    let both = format!("{CLICKBAIT};{LECTURE}");
    let outcomes = |h: &reqwest::header::HeaderMap| -> Vec<String> {
        said(h, "x-witm-annotations")
            .split(';')
            .map(str::to_string)
            .collect()
    };

    // Under the rules: the rule's label, the policy's verdict.
    let first = outcomes(&ask(&p.client, p.port, &[("x-witm-annotate", &both)]).await);
    assert_eq!(
        first,
        vec![
            "annotated,model,not-worth-it,clickbait=1000".to_string(),
            "annotated,model,undecided,".to_string()
        ],
        "{mode}"
    );
    // Asked again: all of it from the store.
    let again = outcomes(&ask(&p.client, p.port, &[("x-witm-annotate", &both)]).await);
    assert_eq!(
        again,
        vec![
            "annotated,store,not-worth-it,clickbait=1000".to_string(),
            "annotated,store,undecided,".to_string()
        ],
        "{mode}"
    );

    // One address, two contents (fix round, item 2): the store keys an
    // answer by subject and content digest, and so does the work in
    // flight, so neither item is taken for the other.
    let same_url = "https://example.com/same|You won't believe it;https://example.com/same|Plain";
    let two = outcomes(&ask(&p.client, p.port, &[("x-witm-annotate", same_url)]).await);
    assert_eq!(
        two,
        vec![
            "annotated,model,not-worth-it,clickbait=1000".to_string(),
            "annotated,model,undecided,".to_string()
        ],
        "{mode}: each content its own answer"
    );

    // Unseen items with no wait: all pending; the work goes on, and a later
    // call finds them stored.
    let unseen = "https://example.com/a|You won't believe it;https://example.com/b|Plain";
    let now = outcomes(
        &ask(
            &p.client,
            p.port,
            &[("x-witm-annotate", unseen), ("x-witm-wait-ms", "0")],
        )
        .await,
    );
    assert!(
        now.iter().all(|o| o.starts_with("pending,")),
        "{mode}: {now:?}"
    );
    // (Waited for: the plugin's work in flight finishing, not a poll.)
    let served = p.registry.served_for(&subject).expect("a daemon");
    served.idle().await;
    let later = outcomes(
        &ask(
            &p.client,
            p.port,
            &[("x-witm-annotate", unseen), ("x-witm-wait-ms", "0")],
        )
        .await,
    );
    assert!(
        later.iter().all(|o| o.starts_with("annotated,store,")),
        "{mode}: stored: {later:?}"
    );

    // The same item twice in one call: one piece of work, one answer for both.
    let twice = "https://example.com/twice|Twice;https://example.com/twice|Twice";
    let before = served.annotate_tasks_started();
    let dup = outcomes(&ask(&p.client, p.port, &[("x-witm-annotate", twice)]).await);
    assert_eq!(dup.len(), 2);
    assert!(dup[0].starts_with("annotated,model,"), "{mode}: {dup:?}");
    assert_eq!(dup[0], dup[1], "{mode}");
    assert_eq!(served.annotate_tasks_started() - before, 1, "{mode}");

    // From here the rubric asks the stand-in's `held` model, so work stays
    // in flight until the test releases it (a fresh rubric: a fresh store).
    configure_with(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
        "held",
    )
    .await;

    // Two overlapping calls for the same unseen items: the first starts the
    // work and waits on it, the second finds it in flight and waits on the
    // same; only then is the model let go. One piece of work, one model
    // call, the same answer for both.
    let before = served.annotate_tasks_started();
    let overlapping = "https://example.com/c|Fine;https://example.com/d|Also fine";
    let call = || {
        let client = p.client.clone();
        let port = p.port;
        tokio::spawn(async move {
            said(
                &ask(&client, port, &[("x-witm-annotate", overlapping)]).await,
                "x-witm-annotations",
            )
        })
    };
    let a = call();
    assert_eq!(
        within(stand_in.arrivals.recv(), "the first call's model call")
            .await
            .as_deref(),
        Some("held")
    );
    let b = call();
    within(
        served.waiting_at_least(2),
        "both calls waiting on the one task",
    )
    .await;
    stand_in.release.send_replace(true);
    let (a, b) = (a.await.expect("ran"), b.await.expect("ran"));
    assert_eq!(a, b, "{mode}: both answered from the one task");
    assert_eq!(
        served.annotate_tasks_started() - before,
        1,
        "{mode}: one piece of work for both"
    );
    assert!(
        stand_in.arrivals.try_recv().is_err(),
        "{mode}: one model call"
    );

    // At most four tasks per plugin: five calls at once for five unseen
    // items, none waiting; four start work, the fifth leaves its item
    // `pending` and starts nothing. At once, so every stored lookup is made
    // before the work is held at the model. A call whose lookup the daemon
    // was too slow to answer (`unreachable`, SESSION.md) must start
    // nothing; it is asked again, one at a time, so all five are answered
    // and the count is the cap's (it used to accept `min(answered, 4)`,
    // which proved nothing on a run where four or fewer were answered).
    //
    // The phase must end before any held task's deadline: a task ending
    // frees its slot, and a fifth task would then read as a cap regression.
    // Each task's deadline runs from its start, after the phase's, so the
    // phase is bounded a margin below `HELD_WORK_DEADLINE`; past it the run
    // is inconclusive and fails as that, not as the cap.
    stand_in.release.send_replace(false);
    let before = served.annotate_tasks_started();
    let phase = HELD_WORK_DEADLINE - Duration::from_secs(5);
    let again = tokio::time::timeout(phase, async {
        let calls: Vec<_> = (0..5)
            .map(|n| {
                let (client, port) = (p.client.clone(), p.port);
                tokio::spawn(async move {
                    let item = format!("https://example.com/cap/{n}|Item {n}");
                    let headers = [("x-witm-annotate", item.as_str()), ("x-witm-wait-ms", "0")];
                    let now = said(&ask(&client, port, &headers).await, "x-witm-annotations");
                    (item, now)
                })
            })
            .collect();
        let mut unanswered = Vec::new();
        let mut answered = 0;
        for call in calls {
            let (item, now) = call.await.expect("ran");
            if now.starts_with("unreachable: ") {
                unanswered.push(item);
            } else {
                assert_eq!(now, "pending,-,-,", "{mode}");
                answered += 1;
            }
        }
        // A task needs an answered call: more tasks than answered calls is
        // an `unreachable` call that started one.
        let started = served.annotate_tasks_started() - before;
        assert!(
            started <= answered,
            "{mode}: {started} tasks for {answered} answered calls"
        );
        // Every ask after an item's first counts against the tolerance.
        let mut again = 0;
        for item in unanswered {
            assert!(
                again < LOOKUP_RETRIES,
                "{mode}: more than {LOOKUP_RETRIES} lookups to ask again"
            );
            let headers = [("x-witm-annotate", item.as_str()), ("x-witm-wait-ms", "0")];
            let (now, retried) = annotations_answered(
                &p.client,
                p.port,
                &headers,
                &served,
                LOOKUP_RETRIES - again - 1,
            )
            .await;
            assert_eq!(now, "pending,-,-,", "{mode}");
            again += retried + 1;
        }
        again
    })
    .await
    .unwrap_or_else(|_| {
        panic!("{mode}: the cap phase outlasted {phase:?}, so the held work may have ended: inconclusive")
    });
    let started = served.annotate_tasks_started() - before;
    assert_eq!(
        started,
        crate::wasm::served::MAX_ANNOTATE_TASKS as u64,
        "{mode}: five answered, the cap is {}",
        crate::wasm::served::MAX_ANNOTATE_TASKS
    );
    println!("{mode}: the cap: {started} tasks of five calls, {again} lookups asked again");
    stand_in.release.send_replace(true);
    within(served.idle(), "the four tasks ending").await;
    let mut model_calls = 0;
    while stand_in.arrivals.try_recv().is_ok() {
        model_calls += 1;
    }
    assert!(model_calls <= 4, "{mode}: {model_calls} model calls");

    // Revoked at the daemon: the provider stops handing the annotator out.
    under.grants.revoke(&annotator).await;
    wait_for(&p.mirror, "the annotator's revocation", || {
        p.mirror
            .served_token(&subject, &CapabilityKind::Annotator)
            .is_none()
    })
    .await;
    let gone = ask(&p.client, p.port, &[("x-witm-annotate", &both)]).await;
    assert_eq!(said(&gone, "x-witm-annotations"), "none");
    (under.stop)().await;
}

#[tokio::test]
async fn annotate_through_a_child_daemon() {
    annotate_through_the_proxy(under_child().await, "child").await;
}

#[tokio::test]
async fn annotate_through_a_daemon_somebody_else_runs() {
    annotate_through_the_proxy(under_remote().await, "ws://").await;
}

#[cfg(feature = "remote")]
#[tokio::test]
async fn annotate_through_a_daemon_over_iroh() {
    annotate_through_the_proxy(under_iroh().await, "iroh").await;
}

// ==============================================================================
// off
// ==============================================================================

/// Without a daemon neither capability exists: not granted, and a plugin
/// asking the provider for one gets `none`.
#[tokio::test]
async fn off_has_neither() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let registry = Arc::new(
        PluginRegistry::new(db, Runtime::try_default().expect("runtime")).expect("registry"),
    );
    let mut proxy = WitmProxy::new(ca.clone(), Some(Arc::clone(&registry)), config);
    proxy.start().await.expect("proxy starts");
    let bytes = std::fs::read(test_component_path().expect("built")).expect("plugin built");
    let mut plugin = registry
        .plugin_from_component(bytes)
        .await
        .expect("a plugin");
    plugin.capabilities.extend([
        wanted_capability(CapabilityKind::Inference, "true"),
        wanted_capability(CapabilityKind::Annotator, "true"),
    ]);
    registry.consent_for(&mut plugin).await.expect("decided");
    for cap in &plugin.capabilities {
        let served = crate::plugins::grants::served_by_daemon(&cap.inner.kind);
        assert_eq!(cap.granted, !served, "{}", cap.inner.kind);
    }
    registry.register_plugin(plugin).await.expect("registered");
    assert!(registry.served_for("anyone").is_none());
    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    let port = target.listen_addr().port();
    let h = ask(
        &client,
        port,
        &[("x-witm-infer", "x"), ("x-witm-annotate", CLICKBAIT)],
    )
    .await;
    assert_eq!(said(&h, "x-witm-inference"), "none");
    assert_eq!(said(&h, "x-witm-annotations"), "none");
}

// ==============================================================================
// A real model (opt-in)
// ==============================================================================

/// One short completion and three made-up items annotated with
/// `claude-haiku-5-5`, through a child daemon whose Anthropic backend is
/// configured from this process's environment (`ICANHAZ_ANTHROPIC_API_KEY`,
/// which the child inherits by name; this test never reads it). Spends
/// tokens, so it does nothing unless `ICANHAZ_REAL_MODEL_TESTS=1`. The
/// inference grant is scoped `state.day_tokens < 200000 && state.tokens <
/// 30000`. Prints the usage.
#[tokio::test]
async fn a_real_model_through_the_proxy() {
    if std::env::var("ICANHAZ_REAL_MODEL_TESTS").as_deref() != Ok("1") {
        eprintln!("skipped: set ICANHAZ_REAL_MODEL_TESTS=1 to run (spends tokens)");
        return;
    }
    const MODEL: &str = "claude-haiku-5-5";
    const REAL_BUDGET: &str = "state.day_tokens < 200000 && state.tokens < 30000";
    let under = under_child().await;
    // The rubric's model is the real one; no rules, so the model decides.
    #[allow(irrefutable_let_patterns)] // `Wire` is all there is since `embedded` went
    if let Configure::Wire(operator) = &under.configure {
        use icanhaz_client::bindings::configuration::ezco::ezcap::forms::{ActualInput, UserInput};
        let want = WireKind::Configuration(ConfigurationRequest {
            capability: "annotate".to_string(),
            write: true,
        });
        let grant = Client::call(
            CONTROL_DEADLINE,
            icanhaz_client::broker::request(operator, (), &want, "the test", None),
        )
        .await
        .expect("reached")
        .expect("granted")
        .token;
        let set = Client::call(
            CONTROL_DEADLINE,
            configuration_editor::set(
                operator,
                (),
                &grant,
                "default",
                &[UserInput {
                    name: "model".to_string(),
                    value: ActualInput::Str(MODEL.to_string()),
                }],
            ),
        )
        .await
        .expect("reached");
        assert!(set.is_ok(), "{set:?}");
    }
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(Duration::from_secs(60));
    let p = proxied(&icanhaz).await;
    install_asking(
        &p.registry,
        vec![
            wanted_capability(CapabilityKind::Inference, REAL_BUDGET),
            // Lent the plugin's own inference grant: its budget is that one.
            wanted_capability(CapabilityKind::Annotator, "true"),
        ],
    )
    .await;
    let done = ask(
        &p.client,
        p.port,
        &[
            (
                "x-witm-infer",
                "Reply with one word: the colour of a clear daytime sky.",
            ),
            ("x-witm-model", MODEL),
            ("x-witm-max-tokens", "512"),
        ],
    )
    .await;
    let done = said(&done, "x-witm-inference");
    println!("real completion (usage in/out before the text): {done}");
    assert!(done.starts_with("ok "), "{done}");
    let items = "https://example.com/v/1|You WON'T BELIEVE what this cat did next (gone wrong);\
                 https://example.com/v/2|Lecture 4: Thermodynamics of open systems (MIT, full);\
                 https://example.com/v/3|Top 10 celebrity secrets they don't want you to know";
    let annotated = ask(
        &p.client,
        p.port,
        &[("x-witm-annotate", items), ("x-witm-wait-ms", "50000")],
    )
    .await;
    let annotated = said(&annotated, "x-witm-annotations");
    println!("real annotations: {annotated}");
    assert!(
        annotated.split(';').all(|o| o.starts_with("annotated,")),
        "{annotated}"
    );
    (under.stop)().await;
}

// ==============================================================================
// A stalled daemon (fix round, item 4)
// ==============================================================================

/// A daemon that stops answering (`SIGSTOP`): every call a plugin makes
/// is bounded by one deadline, the wait for the session's lock and its
/// opening included, however many calls queue behind each other; and an
/// annotate call with a short `wait-ms` answers within it and a small
/// control allowance, not two deadlines later.
/// What served.rs allows the stored lookup past `wait-ms` (two seconds).
const STORED_ALLOWANCE: Duration = Duration::from_secs(2);

#[tokio::test]
async fn a_stalled_daemon_costs_each_call_one_deadline_at_most() {
    const DEADLINE: Duration = Duration::from_secs(3);
    let under = under_child().await;
    let stand_in = stand_in().await;
    configure(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
    )
    .await;
    let icanhaz = under.icanhaz.clone().with_inference_timeout(DEADLINE);
    let p = proxied(&icanhaz).await;
    install_asking(
        &p.registry,
        vec![
            wanted_capability(CapabilityKind::Inference, "true"),
            wanted_capability(CapabilityKind::Annotator, "true"),
        ],
    )
    .await;
    // The annotate session is open; the inference one is not.
    let first = ask(&p.client, p.port, &[("x-witm-annotate", CLICKBAIT)]).await;
    assert!(said(&first, "x-witm-annotations").starts_with("annotated,"));
    /// The child stopped while it lives, continued when this goes (also
    /// when an assertion fails, so no stopped daemon outlives the test).
    struct Stopped(String);
    impl Stopped {
        fn new(pid: u32) -> Self {
            let pid = pid.to_string();
            let status = std::process::Command::new("kill")
                .args(["-STOP", &pid])
                .status()
                .expect("kill runs");
            assert!(status.success(), "kill -STOP");
            Stopped(pid)
        }
    }
    impl Drop for Stopped {
        fn drop(&mut self) {
            let _ = std::process::Command::new("kill")
                .args(["-CONT", &self.0])
                .status();
        }
    }
    let stopped = Stopped::new(under.pid.expect("a child"));

    // Three calls at once, each waiting for the session's lock: each is
    // `unreachable` within about one deadline.
    let t = Instant::now();
    let call = || {
        let client = p.client.clone();
        let port = p.port;
        async move {
            let h = ask(
                &client,
                port,
                &[("x-witm-infer", "x"), ("x-witm-max-tokens", "10")],
            )
            .await;
            (said(&h, "x-witm-inference"), t.elapsed())
        }
    };
    let (a, b, c) = tokio::join!(call(), call(), call());
    for (said, took) in [&a, &b, &c] {
        assert!(said.starts_with("unreachable: "), "{said}");
        assert!(
            *took < DEADLINE + Duration::from_millis(1500),
            "one deadline at most, not one per call queued ahead: {took:?}"
        );
    }

    // `wait-ms` 200: the stored lookup is bounded by it and the allowance.
    let t = Instant::now();
    let h = ask(
        &p.client,
        p.port,
        &[("x-witm-annotate", LECTURE), ("x-witm-wait-ms", "200")],
    )
    .await;
    let took = t.elapsed();
    assert!(
        said(&h, "x-witm-annotations").starts_with("unreachable: "),
        "{h:?}"
    );
    assert!(
        took < Duration::from_millis(200) + STORED_ALLOWANCE + Duration::from_millis(700),
        "{took:?}"
    );
    drop(stopped);
    (under.stop)().await;
}

// ==============================================================================
// Removal, consent, scope and isolation (fix round)
// ==============================================================================

/// A plugin removed while an annotate task of its is in flight (item 6):
/// the task ends at once (its daemon call dropped), nothing opens another
/// session for it, and its session is released at the daemon (once the
/// daemon's own call on it has ended).
#[tokio::test]
async fn removal_while_annotating_ends_the_work_and_releases_the_sessions() {
    let under = under_child().await;
    let mut stand_in = stand_in().await;
    configure_with(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
        "held",
    )
    .await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(TEST_INFERENCE_TIMEOUT);
    let p = proxied(&icanhaz).await;
    let subject = install_asking(
        &p.registry,
        vec![wanted_capability(
            CapabilityKind::Annotator,
            "state.tokens < 1000000",
        )],
    )
    .await;
    let served = p.registry.served_for(&subject).expect("a daemon");
    let now = said(
        &ask(
            &p.client,
            p.port,
            &[("x-witm-annotate", LECTURE), ("x-witm-wait-ms", "0")],
        )
        .await,
        "x-witm-annotations",
    );
    assert!(now.starts_with("pending,"), "{now}");
    assert_eq!(
        within(stand_in.arrivals.recv(), "the task's model call")
            .await
            .as_deref(),
        Some("held")
    );
    p.registry
        .remove_plugin("wasm-test-component", Some("ezco"))
        .await
        .expect("removed");
    within(served.idle(), "the task ending with its plugin").await;
    // The daemon holds no session of the plugin's: released by witmproxy,
    // or with the grant (`release-subject` drops the chain and its
    // handles). Nothing reopens one: the plugin's side is closed.
    within(served.released_at_least(1), "the daemon holding no session").await;
    // And the model call the work was making is dropped at the daemon:
    // nothing more is generated, or paid for.
    assert_eq!(
        within(stand_in.gone.recv(), "the daemon dropping the model call")
            .await
            .as_deref(),
        Some("held")
    );
    assert!(
        p.registry
            .served_for(&subject)
            .is_some_and(|s| !Arc::ptr_eq(&s, &served)),
        "a later install starts afresh"
    );
    (under.stop)().await;
}

/// The maintainer's decision (m70): in a daemon witmproxy owns, the install
/// is the consent. Under the default `auto` consent a plugin that asks for
/// `inference` and the annotator gets both, and calls them. The child is
/// configured by its operator on its own socket (m70, b).
async fn an_owned_daemon_grants_both(under: Under, mode: &str) {
    let stand_in = stand_in().await;
    configure(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
    )
    .await;
    let p = proxied(&under.icanhaz).await;
    install_asking(
        &p.registry,
        vec![
            wanted_capability(CapabilityKind::Inference, "state.tokens < 30000"),
            wanted_capability(CapabilityKind::Annotator, "true"),
        ],
    )
    .await;
    let h = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer", "hello owned"),
            ("x-witm-max-tokens", "100"),
            ("x-witm-annotate", CLICKBAIT),
        ],
    )
    .await;
    let model = said(&h, "x-witm-inference");
    assert!(model.ends_with(": hello owned"), "{mode}: {model}");
    assert_eq!(
        said(&h, "x-witm-annotations"),
        "annotated,model,not-worth-it,clickbait=1000",
        "{mode}"
    );
    (under.stop)().await;
}

#[tokio::test]
async fn an_owned_child_grants_a_plugins_model_and_annotator() {
    an_owned_daemon_grants_both(under_child().await, "child").await;
}

/// No key, no model (m70, 2): spending stays gated by the operator
/// configuring a provider. An owned daemon with none grants the plugin its
/// model and annotator, and every call fails at once as a result: a
/// `service-error`, no hang.
#[tokio::test]
async fn an_owned_daemon_with_no_provider_spends_nothing() {
    let under = under_child_with(None, &[]).await;
    let p = proxied(&under.icanhaz).await;
    install_asking(
        &p.registry,
        vec![
            wanted_capability(CapabilityKind::Inference, "state.tokens < 30000"),
            wanted_capability(CapabilityKind::Annotator, "true"),
        ],
    )
    .await;
    let t = Instant::now();
    let h = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer", "x"),
            ("x-witm-max-tokens", "10"),
            ("x-witm-annotate", CLICKBAIT),
        ],
    )
    .await;
    assert_eq!(
        said(&h, "x-witm-inference"),
        "failed: inference: no configured provider serves `echo`"
    );
    let labels = said(&h, "x-witm-annotations");
    assert!(labels.starts_with("failed,"), "{labels}");
    assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
    (under.stop)().await;
}

/// Two plugins (the test component and its twin, another id, the same
/// publisher) annotating the same items: neither waits on the other's work
/// in flight, nor is answered from it.
#[tokio::test]
async fn two_plugins_do_not_share_work_in_flight() {
    let under = under_child().await;
    let mut stand_in = stand_in().await;
    configure_with(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
        "held",
    )
    .await;
    // The first plugin's work must still be in flight when the twin asks.
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(HELD_WORK_DEADLINE);
    let p = proxied(&icanhaz).await;
    let annotator = || {
        vec![wanted_capability(
            CapabilityKind::Annotator,
            "state.tokens < 1000000",
        )]
    };
    let one = install_asking(&p.registry, annotator()).await;
    let bytes =
        std::fs::read(crate::test_utils::twin_component_path().expect("built")).expect("read");
    let mut twin = p
        .registry
        .plugin_from_component(bytes)
        .await
        .expect("the twin");
    twin.capabilities.extend(annotator());
    p.registry.consent_for(&mut twin).await.expect("decided");
    assert!(twin.capabilities.iter().all(|c| c.granted));
    let other = twin.subject();
    assert_ne!(one, other);
    p.registry.register_plugin(twin).await.expect("registered");
    let (a, b) = (
        p.registry.served_for(&one).expect("a daemon"),
        p.registry.served_for(&other).expect("a daemon"),
    );
    // Each plugin annotates the same item (no wait), one after the other;
    // the second's stored lookup is made while the first's work is held at
    // the model, which the daemon can be slow to answer (SESSION.md), so
    // its wait (and with it the lookup's bound) is longer, and a lookup not
    // answered in time (it starts nothing) is asked again.
    //
    // Only the twin's ask is asked again: the first plugin's is made before
    // any work is held, so an `unreachable` there is a failure.
    let first = said(
        &ask(
            &p.client,
            p.port,
            &[
                ("x-witm-only", ONE),
                ("x-witm-annotate", LECTURE),
                ("x-witm-wait-ms", "0"),
            ],
        )
        .await,
        "x-witm-annotations",
    );
    assert!(first.starts_with("pending,"), "{ONE}: {first:?}");
    // Each started its own work, each its own model call.
    within(stand_in.arrivals.recv(), "the first plugin's model call").await;
    let (twin_said, _) = annotations_answered(
        &p.client,
        p.port,
        &[
            ("x-witm-only", TWIN),
            ("x-witm-annotate", LECTURE),
            ("x-witm-wait-ms", "3000"),
        ],
        &b,
        LOOKUP_RETRIES,
    )
    .await;
    assert!(twin_said.starts_with("pending,"), "{TWIN}: {twin_said:?}");
    within(stand_in.arrivals.recv(), "the twin's model call").await;
    assert_eq!(a.annotate_tasks_started(), 1);
    assert_eq!(b.annotate_tasks_started(), 1);
    stand_in.release.send_replace(true);
    within(a.idle(), "the first plugin's work").await;
    within(b.idle(), "the twin's work").await;
    (under.stop)().await;
}

// ==============================================================================
// The host's review of the plugin's side
// ==============================================================================

/// Install the twin of the test component (another id, the same key),
/// asking also for `extra`; its subject.
async fn install_twin(registry: &PluginRegistry, extra: Vec<PluginCapability>) -> String {
    let bytes =
        std::fs::read(crate::test_utils::twin_component_path().expect("built")).expect("read");
    let mut twin = registry
        .plugin_from_component(bytes)
        .await
        .expect("the twin");
    twin.capabilities.extend(extra);
    registry.consent_for(&mut twin).await.expect("decided");
    assert!(
        twin.capabilities.iter().all(|c| c.granted),
        "the twin granted"
    );
    let subject = twin.subject();
    registry.register_plugin(twin).await.expect("registered");
    subject
}

const ONE: &str = "wasm-test-component";
const TWIN: &str = "wasm-test-twinplugn";

/// Host review, 1: a plugin flooding the daemon with calls gets its share
/// (`MAX_CALLS` at once) and the rest are refused at once, not queued; the
/// other plugin's call is answered meanwhile, and a revocation still
/// reaches the mirror.
#[tokio::test]
async fn a_plugin_flooding_gets_its_share_and_starves_nobody() {
    let under = under_child().await;
    let mut stand_in = stand_in().await;
    configure(&under.configure, &stand_in.base_url, "").await;
    // The flood is held at the model for the whole test and must end `ok`
    // when released: under `TEST_INFERENCE_TIMEOUT` (5 s) a loaded run's
    // steps in between outlasted it and the held calls ended at their
    // deadline. So the held calls' deadline, and the plugin's event timeout
    // above it, are long here; what is timed is measured from its event.
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(HELD_WORK_DEADLINE);
    let p = proxied_limited(
        &icanhaz,
        Some(crate::plugins::limits::ResolvedLimits {
            timeout_ms: u64::try_from(EVENT_DEADLINE.as_millis()).expect("a minute fits"),
            ..crate::plugins::limits::ResolvedLimits::DEFAULTS
        }),
    )
    .await;
    install_asking(
        &p.registry,
        vec![wanted_capability(CapabilityKind::Inference, "true")],
    )
    .await;
    let twin = install_twin(
        &p.registry,
        vec![wanted_capability(CapabilityKind::Inference, "true")],
    )
    .await;
    // The twin warmed up (its first event instantiates it, and its first
    // call opens its session): the bound below is on being answered beside
    // a flood, not on a cold start.
    let warm = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-only", TWIN),
            ("x-witm-infer", "warm"),
            ("x-witm-max-tokens", "10"),
        ],
    )
    .await;
    assert!(
        said(&warm, "x-witm-inference").ends_with(": warm"),
        "{warm:?}"
    );
    // Twelve held calls from the one plugin at once.
    let flood = [
        ("x-witm-only", ONE),
        ("x-witm-infer", "held"),
        ("x-witm-model", "held"),
        ("x-witm-max-tokens", "10"),
    ];
    let mut calls: futures::stream::FuturesUnordered<_> = (0..12)
        .map(|_| {
            let (client, port) = (p.client.clone(), p.port);
            tokio::spawn(async move { said(&ask(&client, port, &flood).await, "x-witm-inference") })
        })
        .collect();
    use futures::StreamExt as _;
    let (mut admitted, mut refused) = (0, Vec::new());
    while admitted + refused.len() < 12 {
        tokio::select! {
            Some(_) = stand_in.arrivals.recv() => admitted += 1,
            Some(done) = calls.next() => refused.push(done.expect("ran")),
        }
    }
    assert_eq!(
        admitted,
        crate::wasm::served::MAX_CALLS,
        "its share at once: {refused:?}"
    );
    for r in &refused {
        assert!(
            r.starts_with("failed: busy"),
            "refused at once, not queued: {r}"
        );
    }
    // The other plugin is answered meanwhile.
    let t = Instant::now();
    let other = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-only", TWIN),
            ("x-witm-infer", "still here"),
            ("x-witm-max-tokens", "10"),
        ],
    )
    .await;
    assert!(
        said(&other, "x-witm-inference").ends_with(": still here"),
        "{other:?}"
    );
    assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
    // And a revocation reaches the mirror.
    let token = p
        .mirror
        .served_token(&twin, &CapabilityKind::Inference)
        .expect("held");
    // From the daemon's acknowledgement of the revoke, not from before the
    // tray's call.
    under.grants.revoke(&token).await;
    let t = Instant::now();
    wait_for(&p.mirror, "the revocation", || {
        p.mirror
            .served_token(&twin, &CapabilityKind::Inference)
            .is_none()
    })
    .await;
    assert!(t.elapsed() < Duration::from_secs(1), "{:?}", t.elapsed());
    stand_in.release.send_replace(true);
    while let Some(done) = calls.next().await {
        assert!(done.expect("ran").starts_with("ok "));
    }
    (under.stop)().await;
}

/// Host review, 2: the annotate grant revoked at the daemon during a live
/// session: a call on it (from a resource built before the revocation) is
/// `capability(unavailable)`, not `unreachable`; and revoking only the
/// inference grant lent to the annotator stops the provider handing the
/// annotator out.
#[tokio::test]
async fn an_annotator_revoked_reads_as_unavailable_and_its_lent_budget_with_it() {
    let under = under_child().await;
    let stand_in = stand_in().await;
    configure(
        &under.configure,
        &stand_in.base_url,
        "clickbait: you won't believe",
    )
    .await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(TEST_INFERENCE_TIMEOUT);
    let p = proxied(&icanhaz).await;
    let subject = install_asking(
        &p.registry,
        vec![wanted_capability(
            CapabilityKind::Annotator,
            "state.tokens < 1000000",
        )],
    )
    .await;
    // A live session.
    let first = ask(&p.client, p.port, &[("x-witm-annotate", CLICKBAIT)]).await;
    assert!(said(&first, "x-witm-annotations").starts_with("annotated,"));
    let served = p.registry.served_for(&subject).expect("a daemon");
    let token = p
        .mirror
        .served_token(&subject, &CapabilityKind::Annotator)
        .expect("held");
    let resource = crate::wasm::AnnotatorClient::new(Arc::clone(&served), token.clone());
    under.grants.revoke(&token).await;
    let item = crate::wasm::bindgen::witmproxy::plugin::capabilities::AnnotationItem {
        subject: "https://example.com/after|After".to_string(),
        medium: "video".to_string(),
        metadata: vec![],
        context: vec![],
        parts: vec![],
    };
    let after = resource.annotate_for_test(vec![item], 0).await;
    assert!(
        matches!(
            after,
            Err(
                crate::wasm::bindgen::witmproxy::plugin::capabilities::ServiceError::Capability(
                    crate::wasm::bindgen::ezco::ezcap::types::CapabilityError::Unavailable
                )
            )
        ),
        "{after:?}"
    );

    // Installed again (the grant it held is gone: asked again), then only
    // the lent inference grant revoked.
    install_asking(
        &p.registry,
        vec![wanted_capability(
            CapabilityKind::Annotator,
            "state.tokens < 1000000",
        )],
    )
    .await;
    assert!(
        p.mirror
            .served_token(&subject, &CapabilityKind::Annotator)
            .is_some()
    );
    let (lent, _) = p.mirror.inference_held_for(&subject, false).expect("lent");
    under.grants.revoke(&lent).await;
    wait_for(&p.mirror, "the annotator no longer handed out", || {
        p.mirror
            .served_token(&subject, &CapabilityKind::Annotator)
            .is_none()
    })
    .await;
    let gone = ask(&p.client, p.port, &[("x-witm-annotate", CLICKBAIT)]).await;
    assert_eq!(said(&gone, "x-witm-annotations"), "none");
    (under.stop)().await;
}

/// Host review, 3: one of a plugin's calls on its annotate session runs past
/// its deadline while another on the same session is in flight; the second
/// completes (a deadline is not a dead session, so it is not released under
/// the call still using it).
#[tokio::test]
async fn a_call_past_its_deadline_leaves_the_session_to_the_others() {
    const DEADLINE: Duration = Duration::from_secs(3);
    let under = under_child().await;
    let mut stand_in = stand_in().await;
    configure_with(&under.configure, &stand_in.base_url, "", "heldecho").await;
    let icanhaz = under.icanhaz.clone().with_inference_timeout(DEADLINE);
    let p = proxied(&icanhaz).await;
    let subject = install_asking(
        &p.registry,
        vec![wanted_capability(
            CapabilityKind::Annotator,
            "state.tokens < 1000000",
        )],
    )
    .await;
    let served = p.registry.served_for(&subject).expect("a daemon");
    // The first: work started in the background, held at the model.
    let first = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-annotate", "https://example.com/first|First"),
            ("x-witm-wait-ms", "0"),
        ],
    )
    .await;
    assert!(said(&first, "x-witm-annotations").starts_with("pending,"));
    within(stand_in.arrivals.recv(), "the first model call").await;
    // Half a deadline later (the point: the two calls' deadlines differ),
    // the second, which waits for its own work.
    tokio::time::sleep(DEADLINE / 2).await;
    let second = {
        let (client, port) = (p.client.clone(), p.port);
        tokio::spawn(async move {
            said(
                &ask(
                    &client,
                    port,
                    &[
                        ("x-witm-annotate", "https://example.com/second|Second"),
                        ("x-witm-wait-ms", "4000"),
                    ],
                )
                .await,
                "x-witm-annotations",
            )
        })
    };
    within(stand_in.arrivals.recv(), "the second model call").await;
    // The first runs past its deadline; then the model answers.
    within(served.tasks_at_most(1), "the first call past its deadline").await;
    stand_in.release.send_replace(true);
    let second = second.await.expect("ran");
    assert!(
        second.starts_with("annotated,model,"),
        "the second completes: {second}"
    );
    // And the session both used is still the one: nothing released under
    // the second, nothing opened anew.
    let third = ask(
        &p.client,
        p.port,
        &[("x-witm-annotate", "https://example.com/second|Second")],
    )
    .await;
    assert!(said(&third, "x-witm-annotations").starts_with("annotated,store,"));
    assert_eq!(
        served.sessions_opened(),
        1,
        "one annotate session throughout"
    );
    (under.stop)().await;
}

/// Host review, 7: two plugins' budgets are their own. Each holds its own
/// inference grant under `state.tokens < 1000`; the one plugin spends its
/// budget out and is refused, the other is not. (The daemon's counters,
/// which said which grant each call was charged to, were read in-process
/// while `embedded` existed; a child's are in another process, so the
/// charge shows as when each plugin is refused.)
#[tokio::test(flavor = "multi_thread")]
async fn two_plugins_spend_two_budgets() {
    let under = under_child().await;
    let stand_in = stand_in().await;
    configure(&under.configure, &stand_in.base_url, "").await;
    let icanhaz = under
        .icanhaz
        .clone()
        .with_inference_timeout(TEST_INFERENCE_TIMEOUT);
    let p = proxied(&icanhaz).await;
    let budget = || {
        vec![wanted_capability(
            CapabilityKind::Inference,
            "state.tokens < 1000",
        )]
    };
    let one = install_asking(&p.registry, budget()).await;
    let twin = install_twin(&p.registry, budget()).await;
    let token_of = |subject: &str| {
        p.mirror
            .served_token(subject, &CapabilityKind::Inference)
            .expect("held")
    };
    let (a, b) = (token_of(&one), token_of(&twin));
    assert_ne!(a, b, "two grants");
    let billed = |who: &'static str| {
        let (client, port) = (p.client.clone(), p.port);
        async move {
            said(
                &ask(
                    &client,
                    port,
                    &[
                        ("x-witm-only", who),
                        ("x-witm-infer", "billed"),
                        ("x-witm-model", "billed"),
                        ("x-witm-max-tokens", "100"),
                    ],
                )
                .await,
                "x-witm-inference",
            )
        }
    };
    // The one plugin spends until refused (210 tokens a call).
    let mut calls = 0;
    let refused = loop {
        let r = billed(ONE).await;
        if !r.starts_with("ok ") {
            break r;
        }
        calls += 1;
        assert!(calls < 10, "the budget never ran out");
    };
    assert!(refused.starts_with("denied: "), "{refused}");
    // 210 tokens a call under `state.tokens < 1000`: the sixth is refused.
    assert_eq!(calls, 5, "every call charged to the one plugin's grant");
    // The twin spends as many before its own budget runs out: nothing of
    // the first plugin's was charged to it, and nothing of its own to the
    // first's (which stays refused).
    for n in 0..calls {
        let r = billed(TWIN).await;
        assert!(r.starts_with("ok "), "the twin's call {n}: {r}");
    }
    let r = billed(TWIN).await;
    assert!(r.starts_with("denied: "), "the twin's budget ran out: {r}");
    let r = billed(ONE).await;
    assert!(r.starts_with("denied: "), "the first stays refused: {r}");
    (under.stop)().await;
}

/// The operator's decision (m70, b), end to end under `child` with the
/// default consent: the operator configures the owned daemon with the
/// `icanhaz` command line on the child's own socket (`<dir>/icanhazd.sock`),
/// a backend (so a key can be given this way too, kept in the daemon's
/// store) and the rubric, and the next annotate verdict follows the policy
/// set.
#[tokio::test]
async fn the_operator_configures_an_owned_child_with_the_command_line() {
    let under = under_child_with(None, &[]).await;
    let socket = under
        ._dir
        .path()
        .join("icanhaz")
        .join(crate::plugins::icanhaz_daemon::CHILD_SOCKET);
    let cli = icanhazd().with_file_name("icanhaz");
    let configure = |args: &[&str]| {
        let out = std::process::Command::new(&cli)
            .arg("capability")
            .arg("configure")
            .args(args)
            .arg("--daemon")
            .arg(format!("unix:{}", socket.display()))
            // Never a provider of this shell's.
            .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
            .env_remove("ICANHAZ_WS")
            .output()
            .expect("icanhaz runs");
        assert!(
            out.status.success(),
            "icanhaz capability configure {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    configure(&["inference", "local", "kind:select=echo", "models=echo"]);
    configure(&[
        "annotate",
        "default",
        "model=echo",
        "rules=clickbait: you won't believe",
        "policy=worth-it: clickbait >= 700",
    ]);
    let p = proxied(&under.icanhaz).await;
    install_asking(
        &p.registry,
        vec![
            wanted_capability(CapabilityKind::Inference, "state.tokens < 30000"),
            wanted_capability(CapabilityKind::Annotator, "true"),
        ],
    )
    .await;
    let h = ask(
        &p.client,
        p.port,
        &[
            ("x-witm-infer", "configured"),
            ("x-witm-max-tokens", "100"),
            ("x-witm-annotate", CLICKBAIT),
        ],
    )
    .await;
    assert!(
        said(&h, "x-witm-inference").ends_with(": configured"),
        "{h:?}"
    );
    // The operator's policy, not the default (which calls clickbait not
    // worth it).
    assert_eq!(
        said(&h, "x-witm-annotations"),
        "annotated,model,worth-it,clickbait=1000"
    );
    (under.stop)().await;
}
