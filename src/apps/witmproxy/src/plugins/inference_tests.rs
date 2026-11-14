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
//! this uid, or the tray's in-process registry for an embedded daemon) with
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
use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability as WitCapability;

/// The consent an owned daemon runs with here: yes to everything. `auto`
/// (witmproxy's default) refuses `inference` and component grants, which a
/// human decides (`surface`); this stands in for the human saying yes, as
/// the `ws://` and `iroh:` daemons' own `auto` does.
const YES: &str = "test-yes";

// ==============================================================================
// The stand-in backend
// ==============================================================================

/// An Anthropic Messages backend on loopback. Every request it receives is
/// reported on `arrivals` (by model) once its first text delta is out.
struct StandIn {
    base_url: String,
    arrivals: mpsc::UnboundedReceiver<String>,
    /// Set to `true`: every `held` answer finishes, now and from now on.
    release: watch::Sender<bool>,
}

async fn stand_in() -> StandIn {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    let (arrived, arrivals) = mpsc::unbounded_channel();
    let (release, released) = watch::channel(false);
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let (arrived, released) = (arrived.clone(), released.clone());
            tokio::spawn(answer(socket, arrived, released));
        }
    });
    StandIn {
        base_url: format!("http://{addr}"),
        arrivals,
        release,
    }
}

/// One request: read it, answer by its model.
async fn answer(
    mut socket: tokio::net::TcpStream,
    arrived: mpsc::UnboundedSender<String>,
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
    let first = format!("{header}{}{}", event(start), event(&delta("partial ")));
    if socket.write_all(first.as_bytes()).await.is_err() || socket.flush().await.is_err() {
        return;
    }
    let _ = arrived.send(model.clone());
    match model.as_str() {
        "billed" => {
            let _ = socket.write_all(end(200).as_bytes()).await;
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
                let finish = format!("{}{}", event(&delta("done")), end(5));
                let _ = write.write_all(finish.as_bytes()).await;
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
                str_("models", "held,billed"),
            ],
        ),
        (
            "annotate",
            "default",
            vec![str_("rules", rules), str_("model", "echo")],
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
                            ActualInput::Secret(s) => Value::Secret(s),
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
            // What the daemon's configuration hook does after an edit.
            providers.reload().await;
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
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(icanhaz, db, &ca, config).await;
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
/// `unreachable` at the deadline rather than as the event's timeout. (An
/// embedded daemon stopped mid-stream is such a case: the tasks streaming
/// its replies outlive it, so the stream neither ends nor errs; see
/// SESSION.md.)
const TEST_INFERENCE_TIMEOUT: Duration = Duration::from_secs(5);

// ==============================================================================
// inference
// ==============================================================================

/// The budget the plugin's inference grant is asked with. A `held` or
/// `billed` call asks for 500 tokens of output and reserves 532 (its output
/// bound, its 8 bytes of role and prompt, 16 for the request and 8 for the
/// message): three in flight pass the clause together, a fourth would not.
const BUDGET: &str = "state.tokens < 2000";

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
    let unknown = said(&unknown, "x-witm-inference");
    assert!(
        unknown.starts_with("failed: ") || unknown.starts_with("denied: "),
        "{unknown}"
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
    assert_eq!(stand_in.arrivals.recv().await.as_deref(), Some("held"));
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
    assert_eq!(stand_in.arrivals.recv().await.as_deref(), Some("held"));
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
    inference_through_the_proxy(under_child_consenting(Some(YES)).await, "child").await;
}

#[tokio::test]
async fn inference_through_a_daemon_somebody_else_runs() {
    inference_through_the_proxy(under_remote().await, "ws://").await;
}

#[cfg(feature = "embedded")]
#[tokio::test]
async fn inference_through_an_embedded_daemon() {
    inference_through_the_proxy(under_embedded_consenting(Some(YES)).await, "embedded").await;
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
    let since = Instant::now();
    loop {
        let later = outcomes(
            &ask(
                &p.client,
                p.port,
                &[("x-witm-annotate", unseen), ("x-witm-wait-ms", "0")],
            )
            .await,
        );
        if later.iter().all(|o| o.starts_with("annotated,store,")) {
            break;
        }
        assert!(
            since.elapsed() < Duration::from_secs(10),
            "{mode}: never stored: {later:?}"
        );
    }

    // Two overlapping calls for the same unseen items start one piece of
    // work, and both are answered from it.
    let served = p.registry.served_for(&subject).expect("a daemon");
    let before = served.annotate_tasks_started();
    let overlapping = "https://example.com/c|You won't believe;https://example.com/d|Fine";
    let call = || {
        let client = p.client.clone();
        let port = p.port;
        async move {
            said(
                &ask(&client, port, &[("x-witm-annotate", overlapping)]).await,
                "x-witm-annotations",
            )
        }
    };
    let (a, b) = tokio::join!(call(), call());
    for o in [&a, &b] {
        assert!(
            o.split(';').all(|o| o.starts_with("annotated,")),
            "{mode}: {o}"
        );
    }
    assert_eq!(
        served.annotate_tasks_started() - before,
        1,
        "{mode}: one piece of work for both"
    );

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
    annotate_through_the_proxy(under_child_consenting(Some(YES)).await, "child").await;
}

#[tokio::test]
async fn annotate_through_a_daemon_somebody_else_runs() {
    annotate_through_the_proxy(under_remote().await, "ws://").await;
}

#[cfg(feature = "embedded")]
#[tokio::test]
async fn annotate_through_an_embedded_daemon() {
    annotate_through_the_proxy(under_embedded_consenting(Some(YES)).await, "embedded").await;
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
    let under = under_child_consenting(Some(YES)).await;
    // The rubric's model is the real one; no rules, so the model decides.
    #[allow(irrefutable_let_patterns)] // without `embedded`, `Wire` is all there is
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
