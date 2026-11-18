// SPDX-License-Identifier: AGPL-3.0-only
//! `provided.md`'s proof, against the daemon: a test application (`kvapp`,
//! a key-value store in its own WIT namespace, `fixtures/kvapp/kv.wit`)
//! serves its interface through an embedded daemon, over the daemon's
//! WebSocket (an authenticated, proved session) and over the in-memory
//! transport, and a second client uses it through the daemon with grants of
//! the `provided` kind. Every "cannot" of the note's "Hostile parties" that
//! is the route's is tried here; the mux's own (a client opening a
//! daemon-range stream, a reset) are in `mux_tests.rs`, the decoder's in
//! `wit_value.rs`, `declare`'s refusals in the broker's tests.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::StreamExt as _;
use icanhaz_client::{
    applications as apps_client, broker as broker_client, local_pair, CallContext, Client,
    FixedPin, Forwarded, MuxClient, ProvidedServer, Session,
};

use crate::broker::bindings::ezco::ezcap::types::Scope as ScopeWire;
use crate::broker::{CapabilityKind, Consent, GrantStore, Hosts, Pairings, ProvidedRequest};
use crate::daemon::{self, DaemonConfig, LocalServe, Ready, Services};

pub(crate) mod kv_provider {
    wit_bindgen_wrpc::generate!({ world: "provider", path: "fixtures/kvapp" });
}
pub(crate) mod kv_caller {
    wit_bindgen_wrpc::generate!({ world: "caller", path: "fixtures/kvapp" });
}
use kv_caller::kvapp::store::kv;

pub(crate) const KV_WIT: &str = include_str!("../fixtures/kvapp/kv.wit");
pub(crate) const KV: &str = "kvapp:store/kv@0.1.0";
const START: Duration = Duration::from_secs(120);

// ==============================================================================
// The test application
// ==============================================================================

/// `kvapp`'s store: one map per pin, and what the daemon passed it.
#[derive(Clone, Default)]
pub(crate) struct Kv {
    data: Arc<Mutex<HashMap<(String, String), String>>>,
    /// Every call context received, as received.
    pub contexts: Arc<Mutex<Vec<String>>>,
    /// `stall` calls in progress.
    pub stalled: Arc<AtomicUsize>,
    /// `stall` calls the daemon reset.
    pub reset: Arc<AtomicUsize>,
}

impl Kv {
    fn pin(&self, grant: &str) -> Result<String, String> {
        self.contexts
            .lock()
            .expect("test lock")
            .push(grant.to_string());
        let cx = CallContext::parse(grant).map_err(|e| format!("{e:#}"))?;
        cx.pinned.ok_or_else(|| "no pin".to_string())
    }
}

impl kv_provider::exports::kvapp::store::kv::Handler<Forwarded> for Kv {
    async fn get(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
    ) -> anyhow::Result<Result<Option<String>, String>> {
        Ok(self.pin(&grant).map(|pin| {
            self.data
                .lock()
                .expect("test lock")
                .get(&(pin, key))
                .cloned()
        }))
    }

    async fn set(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
        value: String,
    ) -> anyhow::Result<Result<(), String>> {
        Ok(self.pin(&grant).map(|pin| {
            self.data
                .lock()
                .expect("test lock")
                .insert((pin, key), value);
        }))
    }

    async fn put(
        &self,
        _cx: Forwarded,
        grant: String,
        _key: String,
        body: bytes::Bytes,
    ) -> anyhow::Result<Result<u32, String>> {
        Ok(self
            .pin(&grant)
            .map(|_| u32::try_from(body.len()).expect("test bodies are small")))
    }

    async fn whoami(
        &self,
        _cx: Forwarded,
        grant: String,
    ) -> anyhow::Result<Result<String, String>> {
        Ok(Ok(grant))
    }

    async fn stall(&self, cx: Forwarded, _grant: String) -> anyhow::Result<Result<(), String>> {
        self.stalled.fetch_add(1, Ordering::SeqCst);
        cx.reset().await;
        self.stalled.fetch_sub(1, Ordering::SeqCst);
        self.reset.fetch_add(1, Ordering::SeqCst);
        Ok(Err("reset".to_string()))
    }
    async fn fetch(
        &self,
        _cx: Forwarded,
        _grant: String,
        headers: Vec<(String, String)>,
    ) -> anyhow::Result<Result<String, String>> {
        Ok(headers
            .into_iter()
            .find(|(k, _)| k == "host")
            .map(|(_, v)| v)
            .ok_or_else(|| "no host".to_string()))
    }
}

/// A [`ProvidedServer`] answering with `kv`, its invocations driven on a task.
pub(crate) async fn kv_server(kv: Kv) -> (Arc<ProvidedServer>, tokio::task::JoinHandle<()>) {
    let srv = Arc::new(ProvidedServer::default());
    let invocations = kv_provider::serve(srv.as_ref(), kv)
        .await
        .expect("serve the kv handlers");
    let task = tokio::spawn(async move {
        let mut all = futures::stream::select_all(invocations.into_iter().map(|(_, _, s)| {
            Box::pin(s) as std::pin::Pin<Box<dyn futures::Stream<Item = _> + Send>>
        }));
        while let Some(inv) = all.next().await {
            if let Ok(fut) = inv {
                tokio::spawn(async move {
                    let _ = fut.await;
                });
            }
        }
    });
    (srv, task)
}

/// `kv.wit` as the binary WIT package `declare` takes.
pub(crate) fn kv_package() -> bytes::Bytes {
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve.push_str("kv.wit", KV_WIT).expect("kv.wit parses");
    bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("kv.wit encodes"))
}

/// That `kvapp` serves [`KV`], pin required.
pub(crate) fn kv_declaration() -> apps_client::Declaration {
    apps_client::Declaration {
        wit: kv_package(),
        kinds: vec![],
        opaque: vec![],
        serve: vec![apps_client::Served {
            interface: KV.to_string(),
            pin_required: true,
        }],
    }
}

/// Declare [`kv_declaration`] on `client`'s session.
pub(crate) async fn declare_kv<C: wrpc_transport::Invoke<Context = ()>>(client: &C) -> String {
    apps_client::declare(client, (), &kv_declaration())
        .await
        .expect("invoke declare")
        .expect("declared")
}

// ==============================================================================
// The daemon
// ==============================================================================

struct Daemon {
    task: tokio::task::JoinHandle<anyhow::Result<()>>,
    ready: Ready,
    /// The in-memory client of the embedded application `kvapp`.
    local: icanhaz_client::LocalClient,
    /// The daemon's applications, once it runs.
    apps: Arc<std::sync::OnceLock<icanhaz_broker::applications::Applications>>,
}

impl Daemon {
    fn ws_url(&self) -> String {
        format!("ws://{}", self.ready.ws.expect("a WebSocket was bound"))
    }

    async fn stop(self) {
        self.task.abort();
        let _ = self.task.await;
    }
}

/// An embedded daemon in `dir` that knows `kvapp` by `key` (for a WebSocket
/// session) and embeds `local_app` on its in-memory transport, consent auto.
async fn start(dir: &Path, key: &ezcap::Keypair, local_app: &str) -> Daemon {
    start_at(dir, key, local_app, "127.0.0.1:0").await
}

/// [`start`] on the WebSocket address `bind`.
async fn start_at(dir: &Path, key: &ezcap::Keypair, local_app: &str, bind: &str) -> Daemon {
    start_with(dir, key, local_app, bind, &[]).await
}

/// [`start_at`], with `components` in the store before the daemon starts.
async fn start_with(
    dir: &Path,
    key: &ezcap::Keypair,
    local_app: &str,
    bind: &str,
    components: &[&[u8]],
) -> Daemon {
    let capabilities = Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities");
    let mut config = DaemonConfig::embedded(dir, Some(capabilities));
    let (local, listener) = local_pair();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    config.ws_bind = Some(bind.to_string());
    config.local.push(LocalServe {
        app: local_app.to_string(),
        listener,
    });
    config
        .applications
        .push(("kvapp".to_string(), key.public()));
    config.ready = Some(ready_tx);
    let source = ezdb::KeySource::File(dir.join("test.key"));
    let services = Services::open_in(dir, Some(&source))
        .await
        .expect("open the data directory");
    for bytes in components {
        services
            .components
            .add(bytes, None)
            .await
            .expect("add a component");
    }
    let apps = Arc::clone(&services.applications);
    let task = tokio::spawn(daemon::run(
        config,
        GrantStore::shared(),
        Pairings::shared(),
        Hosts::shared(),
        Consent::AutoApprove,
        services,
    ));
    let ready = match tokio::time::timeout(START, ready_rx).await {
        Ok(Ok(ready)) => ready,
        Ok(Err(_)) => panic!("the daemon stopped: {:?}", task.await.expect("daemon task")),
        Err(_) => panic!("the daemon was not ready within {START:?}"),
    };
    Daemon {
        task,
        ready,
        local,
        apps,
    }
}

/// `kvapp` on the daemon's WebSocket: an authenticated session that serves
/// `kv`, its interface declared.
async fn ws_provider(
    d: &Daemon,
    key: &ezcap::Keypair,
    kv: Kv,
) -> (MuxClient, tokio::task::JoinHandle<()>) {
    let (srv, task) = kv_server(kv).await;
    let mux = MuxClient::authenticated(
        &d.ws_url(),
        Session::new("kvapp", key.clone(), FixedPin(d.ready.identity)),
    )
    .expect("url")
    .serving(srv)
    // Declared on every socket it opens, so a reconnect keeps the route.
    .declaring(kv_declaration());
    mux.establish().await.expect("a session, declared");
    (mux, task)
}

fn scope(allow: &str) -> ScopeWire {
    ScopeWire {
        when: "true".to_string(),
        allow: allow.to_string(),
    }
}

fn provided(app: &str, kind: &str, pinned: Option<&str>) -> CapabilityKind {
    CapabilityKind::Provided(ProvidedRequest {
        kind: kind.to_string(),
        app: app.to_string(),
        pinned: pinned.map(str::to_string),
        declaration: None,
    })
}

/// A grant of `kind` for an anonymous local caller on `client`.
async fn grant(client: &Client, kind: CapabilityKind, allow: &str) -> String {
    broker_client::request_scoped(client, (), &kind, &scope(allow), "test", None)
        .await
        .expect("invoke request-scoped")
        .expect("granted (consent auto)")
        .token
}

const CALL: Duration = Duration::from_secs(20);

// ==============================================================================
// The proof
// ==============================================================================

/// A grant reads what the provider holds, for its pin and no other; a
/// clause on the arguments holds; the provider sees a call context, never
/// the token.
#[tokio::test]
async fn a_grant_reads_what_the_provider_holds_and_its_clause_holds() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let kv_state = Kv::default();
    let (_provider, _task) = ws_provider(&d, &key, kv_state.clone()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");

    let writer = grant(&caller, provided("kvapp", KV, Some("plugin-a")), "true").await;
    for (k, v) in [("seen/a", "1"), ("other", "2")] {
        Client::call(CALL, kv::set(&caller, (), &writer, k, v))
            .await
            .expect("forwarded")
            .expect("set");
    }
    let got = Client::call(CALL, kv::get(&caller, (), &writer, "seen/a"))
        .await
        .expect("forwarded")
        .expect("get");
    assert_eq!(
        got.as_deref(),
        Some("1"),
        "the grant reads what the provider holds"
    );

    // Another pin, another store: a caller cannot name the plugin.
    let other_pin = grant(&caller, provided("kvapp", KV, Some("plugin-b")), "true").await;
    let got = Client::call(CALL, kv::get(&caller, (), &other_pin, "seen/a"))
        .await
        .expect("forwarded")
        .expect("get");
    assert_eq!(got, None, "plugin-b's store is not plugin-a's");

    // One function, under a clause on its arguments.
    let reader = grant(
        &caller,
        provided("kvapp", &format!("{KV}.get"), Some("plugin-a")),
        r#"call.args.key.startsWith("seen/")"#,
    )
    .await;
    let got = Client::call(CALL, kv::get(&caller, (), &reader, "seen/a"))
        .await
        .expect("forwarded")
        .expect("get");
    assert_eq!(got.as_deref(), Some("1"));
    let outside = Client::call(CALL, kv::get(&caller, (), &reader, "other")).await;
    assert!(
        matches!(outside, Err(icanhaz_client::CallError::Unreachable(_))),
        "the clause denies outside it: {outside:?}"
    );
    let other_function = Client::call(CALL, kv::set(&caller, (), &reader, "seen/b", "x")).await;
    assert!(
        matches!(
            other_function,
            Err(icanhaz_client::CallError::Unreachable(_))
        ),
        "a grant for `get` does not cover `set`: {other_function:?}"
    );

    // What the provider was told: the pin, the holder, a digest; never a token.
    let context = Client::call(CALL, kv::whoami(&caller, (), &writer))
        .await
        .expect("forwarded")
        .expect("whoami");
    let cx = CallContext::parse(&context).expect("a call context");
    assert_eq!(cx.pinned.as_deref(), Some("plugin-a"));
    assert_eq!(
        (cx.holder.kind.as_str(), cx.holder.id.as_str()),
        // An anonymous caller over loopback TCP: a local program.
        ("peer", "loopback")
    );
    assert_eq!(cx.grant, CallContext::grant_digest(&writer));
    for seen in kv_state.contexts.lock().expect("test lock").iter() {
        for token in [&writer, &other_pin, &reader] {
            assert!(
                !seen.contains(token.as_str()),
                "a token reached the provider"
            );
        }
    }
    d.stop().await;
}

/// Grants the gate must refuse: no pin where one is required, another
/// application's interface, a version-less kind, a revoked grant, a token
/// that is not one.
#[tokio::test]
async fn grants_the_route_cannot_forward_are_refused() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "otherapp").await;
    let (_provider, _task) = ws_provider(&d, &key, Kv::default()).await;
    // `otherapp`, embedded, serves the same shape in its own namespace.
    let other_wit = KV_WIT.replace("kvapp:store", "otherapp:store");
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve.push_str("kv.wit", &other_wit).expect("parses");
    let local = Client::from(d.local.clone());
    apps_client::declare(
        &local,
        (),
        &apps_client::Declaration {
            wit: bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("encodes")),
            kinds: vec![],
            opaque: vec![],
            serve: vec![apps_client::Served {
                interface: "otherapp:store/kv@0.1.0".to_string(),
                pin_required: false,
            }],
        },
    )
    .await
    .expect("invoke")
    .expect("otherapp declares its own namespace");
    let caller = Client::mux(&d.ws_url()).expect("url");

    // Refused before any prompt: no pin, no version.
    for want in [
        provided("kvapp", KV, None),
        provided("kvapp", "kvapp:store/kv", Some("p")),
    ] {
        let refused = broker_client::request_scoped(&caller, (), &want, &scope("true"), "t", None)
            .await
            .expect("invoke");
        assert!(refused.is_err(), "{want:?} is refused: {refused:?}");
    }
    // Another application's interface: granted for `otherapp`, useless on
    // `kvapp`'s.
    let others = grant(
        &caller,
        provided("otherapp", "otherapp:store/kv@0.1.0", None),
        "true",
    )
    .await;
    let call = Client::call(CALL, kv::get(&caller, (), &others, "k")).await;
    assert!(
        matches!(call, Err(icanhaz_client::CallError::Unreachable(_))),
        "another application's grant is refused: {call:?}"
    );
    // Not a token at all, and an over-long one.
    for token in ["nope".to_string(), "x".repeat(4096)] {
        let call = Client::call(CALL, kv::get(&caller, (), &token, "k")).await;
        assert!(
            matches!(call, Err(icanhaz_client::CallError::Unreachable(_))),
            "{call:?}"
        );
    }
    // Revoked.
    let good = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    Client::call(CALL, kv::get(&caller, (), &good, "k"))
        .await
        .expect("forwarded")
        .expect("get");
    broker_client::revoke(&caller, (), &good)
        .await
        .expect("invoke revoke");
    let call = Client::call(CALL, kv::get(&caller, (), &good, "k")).await;
    assert!(call.is_err(), "a revoked grant is refused: {call:?}");
    d.stop().await;
}

/// The embedder serves over the in-memory transport the same way.
#[tokio::test]
async fn an_embedded_application_serves_over_the_in_memory_transport() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    // The embedded application is `kvapp` itself here.
    let d = start(dir.path(), &key, "kvapp").await;
    let (srv, _task) = kv_server(Kv::default()).await;
    let _serving = d.local.serve(srv).expect("serve");
    declare_kv(&Client::from(d.local.clone())).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    Client::call(CALL, kv::set(&caller, (), &token, "a", "b"))
        .await
        .expect("forwarded")
        .expect("set");
    let got = Client::call(CALL, kv::get(&caller, (), &token, "a"))
        .await
        .expect("forwarded")
        .expect("get");
    assert_eq!(got.as_deref(), Some("b"));
    // The embedder's own calls go on working beside it (the transport is
    // the same pair).
    let body = bytes::Bytes::from(vec![7u8; 64 * 1024]);
    let n = Client::call(CALL, kv::put(&caller, (), &token, "big", &body))
        .await
        .expect("forwarded")
        .expect("put");
    assert_eq!(n, 64 * 1024);
    d.stop().await;
}

/// The provider killed mid-call: an error at the caller at once, not at the
/// deadline. A provider that never answers: an error at the deadline, and
/// the provider is told (its stream reset).
#[tokio::test]
async fn a_provider_that_dies_or_stalls_fails_the_call_within_the_deadline() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let kv_state = Kv::default();
    let (provider, _task) = ws_provider(&d, &key, kv_state.clone()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;

    // Stalls until the daemon gives up: the deadline, and the provider hears.
    let started = Instant::now();
    let call = Client::call(CALL, kv::stall(&caller, (), &token)).await;
    let took = started.elapsed();
    assert!(
        matches!(call, Err(icanhaz_client::CallError::Unreachable(_))),
        "{call:?}"
    );
    assert!(
        took >= crate::provided_serve::DEADLINE - Duration::from_millis(500)
            && took < crate::provided_serve::DEADLINE + Duration::from_secs(5),
        "failed at the deadline: {took:?}"
    );
    tokio::time::timeout(Duration::from_secs(5), async {
        while kv_state.reset.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the daemon reset the provider's stream when it gave up");

    // Killed mid-call: the caller fails as soon as the socket goes.
    let pending = tokio::spawn({
        let caller = caller.clone();
        let token = token.clone();
        async move {
            let started = Instant::now();
            let r = Client::call(CALL, kv::stall(&caller, (), &token)).await;
            (r, started.elapsed())
        }
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        while kv_state.stalled.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the call reached the provider");
    provider.close().await;
    let (r, took) = pending.await.expect("caller task");
    assert!(
        matches!(r, Err(icanhaz_client::CallError::Unreachable(_))),
        "{r:?}"
    );
    assert!(
        took < Duration::from_secs(5),
        "failed when the provider went: {took:?}"
    );
    // And with nobody connected, a call fails at once.
    let started = Instant::now();
    let r = Client::call(CALL, kv::get(&caller, (), &token, "k")).await;
    assert!(
        r.is_err() && started.elapsed() < Duration::from_secs(5),
        "{r:?}"
    );
    d.stop().await;
}

/// The 65th concurrent call fails at once, while the provider's own
/// `changes` long-poll on the same socket still answers.
#[tokio::test]
async fn the_sixty_fifth_call_fails_at_once_and_the_feed_still_answers() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let kv_state = Kv::default();
    let (provider, _task) = ws_provider(&d, &key, kv_state.clone()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    let max = crate::provided_serve::MAX_IN_FLIGHT;
    let mut stalls = Vec::new();
    // Over four sockets: one anonymous socket has a share of streams below
    // the provider's cap (host review, item 2), and the 65th call must be
    // refused by the cap, not by its socket.
    let callers: Vec<Client> = (0..4)
        .map(|_| Client::from(MuxClient::lazy(&d.ws_url()).expect("url")))
        .collect();
    // Over grants too: one grant has a share of the provider's slots
    // (item 9).
    let mut tokens = Vec::new();
    for g in 0..max.div_ceil(crate::provided_serve::MAX_IN_FLIGHT_PER_GRANT) {
        tokens.push(
            grant(
                &caller,
                provided("kvapp", KV, Some(&format!("s{g}"))),
                "true",
            )
            .await,
        );
    }
    for i in 0..max {
        let caller = callers[i % callers.len()].clone();
        let token = tokens[i % tokens.len()].clone();
        stalls.push(tokio::spawn(async move {
            Client::call(CALL, kv::stall(&caller, (), &token)).await
        }));
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        while kv_state.stalled.load(Ordering::SeqCst) < max {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("every call reached the provider");
    let started = Instant::now();
    let r = Client::call(CALL, kv::get(&caller, (), &token, "k")).await;
    assert!(r.is_err(), "the 65th call is refused: {r:?}");
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "at once: {:?}",
        started.elapsed()
    );
    // The provider's own call on its socket, past 64 forwarded ones.
    let started = Instant::now();
    let feed = Client::call(
        Duration::from_secs(5),
        apps_client::changes(&provider, (), None, 0),
    )
    .await
    .expect("the feed answers")
    .expect("changes");
    assert!(!feed.lost);
    assert!(started.elapsed() < Duration::from_secs(2));
    provider.close().await;
    for s in stalls {
        let _ = s.await;
    }
    d.stop().await;
}

/// A caller that sends a header and stops ties up one task until the
/// deadline, not the function: another caller is served meanwhile. And a
/// socket that serves but proved nothing is never sent a forwarded call.
#[tokio::test]
async fn a_stalled_caller_delays_nobody_and_an_unproved_socket_is_never_called() {
    use futures::SinkExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let (provider, _task) = ws_provider(&d, &key, Kv::default()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;

    // A raw socket: the header of `get`, the start of a token, and silence.
    let addr = d.ready.ws.expect("ws");
    let tcp = tokio::net::TcpStream::connect(addr).await.expect("dial");
    let (mut ws, _) = tokio_websockets::ClientBuilder::new()
        .uri(&d.ws_url())
        .expect("uri")
        .connect_on(tcp)
        .await
        .expect("upgrade");
    for id in 1..=8u32 {
        let mut frame = id.to_le_bytes().to_vec();
        frame.push(0);
        frame.push(0);
        for name in [KV, "get"] {
            frame.push(u8::try_from(name.len()).expect("short"));
            frame.extend_from_slice(name.as_bytes());
        }
        // A root frame of one byte: a token length of 100, and no token.
        frame.extend_from_slice(&[0, 1, 100]);
        ws.send(tokio_websockets::Message::binary(bytes::Bytes::from(frame)))
            .await
            .expect("send");
    }
    let started = Instant::now();
    Client::call(CALL, kv::get(&caller, (), &token, "k"))
        .await
        .expect("served meanwhile")
        .expect("get");
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "not delayed: {:?}",
        started.elapsed()
    );

    // The provider goes; an anonymous socket offering to serve is not it.
    provider.close().await;
    let stranger_state = Kv::default();
    let (srv, _t) = kv_server(stranger_state.clone()).await;
    let stranger = MuxClient::lazy(&d.ws_url()).expect("url").serving(srv);
    stranger.establish().await.expect("connect");
    let r = Client::call(CALL, kv::get(&caller, (), &token, "k")).await;
    assert!(r.is_err(), "nobody serves: {r:?}");
    assert!(
        stranger_state
            .contexts
            .lock()
            .expect("test lock")
            .is_empty(),
        "the unproved socket was never sent the call"
    );
    drop(ws);
    d.stop().await;
}

/// A hostile provider's garbage and an oversized reply never reach the
/// caller as an answer, and a hostile caller's bytes that do not decode
/// never reach the provider.
#[tokio::test]
async fn bytes_that_do_not_decode_are_refused_either_way() {
    use tokio::io::AsyncWriteExt as _;
    use wrpc_transport::{InvokeExt as _, Serve as _};
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    // A provider with raw handlers: `get` answers a discriminant no result
    // has, `put` five megabytes, `set` counts what reaches it.
    let srv = Arc::new(ProvidedServer::default());
    let reached = Arc::new(AtomicUsize::new(0));
    for (func, answer) in [
        ("get", vec![7u8]),
        ("put", vec![0u8; 5 << 20]),
        ("set", vec![0u8]),
    ] {
        let invocations = srv.serve(KV, func, Arc::from([])).await.expect("serve");
        let reached = Arc::clone(&reached);
        tokio::spawn(async move {
            let mut invocations = std::pin::pin!(invocations);
            while let Some(Ok((_cx, mut tx, _rx))) = invocations.next().await {
                if func == "set" {
                    reached.fetch_add(1, Ordering::SeqCst);
                }
                let answer = answer.clone();
                tokio::spawn(async move {
                    let _ = tx.write_all(&answer).await;
                });
            }
        });
    }
    let provider = MuxClient::authenticated(
        &d.ws_url(),
        Session::new("kvapp", key.clone(), FixedPin(d.ready.identity)),
    )
    .expect("url")
    .serving(srv);
    declare_kv(&provider).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;

    let garbage = Client::call(CALL, kv::get(&caller, (), &token, "k")).await;
    assert!(
        matches!(garbage, Err(icanhaz_client::CallError::Unreachable(_))),
        "a reply that does not decode is not relayed: {garbage:?}"
    );
    let big = Client::call(
        CALL,
        kv::put(&caller, (), &token, "k", &bytes::Bytes::new()),
    )
    .await;
    assert!(
        matches!(big, Err(icanhaz_client::CallError::Unreachable(_))),
        "a reply past the cap is not relayed: {big:?}"
    );
    // `set(grant, key, value)` with a key that is not UTF-8.
    let paths: [&[Option<usize>]; 0] = [];
    let junk = Client::call(
        CALL,
        caller.invoke_values_blocking::<_, (String, bytes::Bytes, String), (Result<(), String>,)>(
            (),
            KV,
            "set",
            (
                token.clone(),
                bytes::Bytes::from_static(&[0xff, 0xfe]),
                "v".into(),
            ),
            paths,
        ),
    )
    .await;
    assert!(
        junk.is_err(),
        "parameters that do not decode are refused: {junk:?}"
    );
    // Trailing bytes after well-formed parameters, likewise.
    let trailing = Client::call(
        CALL,
        caller.invoke_values_blocking::<_, (String, String, String, u8), (Result<(), String>,)>(
            (),
            KV,
            "set",
            (token.clone(), "k".into(), "v".into(), 1),
            paths,
        ),
    )
    .await;
    assert!(
        trailing.is_err(),
        "trailing bytes are refused: {trailing:?}"
    );
    assert_eq!(
        reached.load(Ordering::SeqCst),
        0,
        "the provider never saw either"
    );
    d.stop().await;
}

/// A serving application that reconnects declares again on its new socket
/// (`MuxClient::declaring`), so the daemon's route follows it: here across
/// a restart of the daemon, after which nothing is served until someone
/// declares (routes are not persisted).
#[tokio::test]
async fn a_reconnected_provider_is_served_again_without_declaring_by_hand() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    // One address for both runs: the provider redials the one it knows.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .expect("a free port")
        .local_addr()
        .expect("addr")
        .port();
    let bind = format!("127.0.0.1:{port}");
    let d = start_at(dir.path(), &key, "embedded", &bind).await;
    let identity = d.ready.identity;
    let (provider, _task) = ws_provider(&d, &key, Kv::default()).await;
    let opened = provider.sockets_opened();
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    Client::call(CALL, kv::get(&caller, (), &token, "k"))
        .await
        .expect("forwarded")
        .expect("get");
    d.stop().await;

    let d = start_at(dir.path(), &key, "embedded", &bind).await;
    assert_eq!(d.ready.identity, identity, "the same daemon, restarted");
    // The provider's socket died with the daemon; its next call (here an
    // explicit establish, as proxy's feed would) opens a new one, and
    // the client declares on it before anything else.
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if provider.establish().await.is_ok() && provider.sockets_opened() > opened {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the provider reconnected");
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    let got = Client::call(CALL, kv::get(&caller, (), &token, "k"))
        .await
        .expect("forwarded to the reconnected provider")
        .expect("get");
    assert_eq!(got, None);
    d.stop().await;
}

/// W2 (provided.md, "Mission 8"): an application with two worlds, as
/// witmproxy has (its plugin world and the world it serves), declared on
/// every socket in that order. A grant on the served world's interface is
/// forwarded before and after the other world is declared with other bytes
/// (a plugin WIT bump): before W2, the second declare made its digest the
/// application's one current declaration, and the gate refused the grant.
#[tokio::test]
async fn a_held_grant_is_forwarded_across_a_change_of_another_world() {
    let plugin_world = |extra: &str| {
        let text = format!(
            "package kvapp:declaration@0.1.0;\n\
             interface capabilities {{\n  resource kv-client {{\n    \
             get: func(key: string) -> option<string>;\n    {extra}\n  }}\n}}\n\
             world declaration {{\n  import capabilities;\n}}\n"
        );
        let mut resolve = wit_parser::Resolve::default();
        let pkg = resolve.push_str("plugin.wit", &text).expect("parses");
        apps_client::Declaration {
            wit: bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("encodes")),
            kinds: vec!["kvapp:declaration/capabilities.kv-client".to_string()],
            opaque: vec![],
            serve: vec![],
        }
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let (srv, _task) = kv_server(Kv::default()).await;
    let provider = MuxClient::authenticated(
        &d.ws_url(),
        Session::new("kvapp", key.clone(), FixedPin(d.ready.identity)),
    )
    .expect("url")
    .serving(srv)
    .declaring(plugin_world(""))
    .declaring(kv_declaration());
    provider
        .establish()
        .await
        .expect("a session, both declared");
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    Client::call(CALL, kv::set(&caller, (), &token, "k", "v"))
        .await
        .expect("forwarded")
        .expect("set");

    // The plugin world moves (other bytes, the same world): the grant on
    // the served world reads on.
    let moved = apps_client::declare(&provider, (), &plugin_world("set: func(key: string);"))
        .await
        .expect("invoke declare")
        .expect("declared");
    let got = Client::call(CALL, kv::get(&caller, (), &token, "k"))
        .await
        .expect("still forwarded after the other world moved")
        .expect("get");
    assert_eq!(got.as_deref(), Some("v"));
    // What serves it is the served world's declaration, not the one moved.
    let apps = d.apps.get().expect("the daemon runs");
    assert!(apps.provider(KV).is_some_and(|s| s.digest != moved));
    d.stop().await;
}

/// Critique A5 1: the gate's equality is what refuses a grant checked
/// against another declaration of the same interface, even when that
/// declaration's signatures are the same and the grant's own scope would
/// admit the call. `kvapp` declares its world again with other bytes (one
/// more interface beside `kv`, `kv` untouched): the grant asked under the
/// first is not forwarded, with the gate's sentence; one asked now is.
#[tokio::test]
async fn a_grant_on_other_bytes_of_the_same_signatures_is_refused_by_the_gate() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let (provider, _task) = ws_provider(&d, &key, Kv::default()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let before = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    Client::call(CALL, kv::set(&caller, (), &before, "k", "v"))
        .await
        .expect("forwarded")
        .expect("set");

    let text = format!("{KV_WIT}\ninterface unrelated {{ ping: func(); }}\n");
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve.push_str("kv.wit", &text).expect("parses");
    let moved = apps_client::declare(
        &provider,
        (),
        &apps_client::Declaration {
            wit: bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("encodes")),
            ..kv_declaration()
        },
    )
    .await
    .expect("invoke declare")
    .expect("declared");
    let apps = d.apps.get().expect("the daemon runs");
    assert_eq!(apps.provider(KV).expect("served").digest, moved);

    let call = Client::call(CALL, kv::get(&caller, (), &before, "k")).await;
    assert!(
        matches!(call, Err(icanhaz_client::CallError::Unreachable(_))),
        "a grant on the first bytes is refused: {call:?}"
    );
    let sentence = format!("the grant was checked against another declaration of {KV}");
    let deadline = Instant::now() + START;
    while !crate::provided_serve::FAILURES
        .lock()
        .expect("test lock")
        .iter()
        .any(|f| f.contains(&sentence))
    {
        assert!(
            Instant::now() < deadline,
            "the gate's sentence was not logged"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let after = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    let got = Client::call(CALL, kv::get(&caller, (), &after, "k"))
        .await
        .expect("a grant asked now is forwarded")
        .expect("get");
    assert_eq!(
        got.as_deref(),
        Some("v"),
        "the same provider, its data kept"
    );
    d.stop().await;
}

/// Host review of provided, item 4: a map (`list<tuple<string, T>>`) took
/// the last of duplicate keys when bound for the clause, while the provider
/// is handed every entry: `[host=evil, host=api.example.com]` passed
/// `call.args.headers["host"] == "api.example.com"`, and this provider, which
/// reads the first match, acted on `evil`. A duplicate key is refused.
#[tokio::test]
async fn a_duplicate_map_key_is_refused_before_the_clause() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let (_provider, _task) = ws_provider(&d, &key, Kv::default()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(
        &caller,
        provided("kvapp", &format!("{KV}.fetch"), Some("p")),
        r#"call.args.headers["host"] == "api.example.com""#,
    )
    .await;
    let one = [("host", "api.example.com")];
    assert_eq!(
        Client::call(CALL, kv::fetch(&caller, (), &token, &one))
            .await
            .expect("forwarded")
            .expect("fetch"),
        "api.example.com"
    );
    let twice = [("host", "evil"), ("host", "api.example.com")];
    let r = Client::call(CALL, kv::fetch(&caller, (), &token, &twice)).await;
    assert!(
        matches!(r, Err(icanhaz_client::CallError::Unreachable(_))),
        "a duplicate key is refused, not resolved to its last value: {r:?}"
    );
    d.stop().await;
}

/// Host review of provided, item 12: the daemon moves the route to a
/// session as its `declare` runs, before the reply, and the client accepted
/// the daemon's streams only once it had read the reply, so a call
/// forwarded in between was reset. The socket is now taken as proved as
/// soon as its session is established. The window is held open here: a
/// served-hook that waits until a call went through during a second
/// session's declare.
#[tokio::test]
async fn a_call_forwarded_while_the_provider_declares_is_served() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let (_first, _task) = ws_provider(&d, &key, Kv::default()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    // From now on, every declare waits for this.
    let release = Arc::new(tokio::sync::Notify::new());
    let entered = Arc::new(tokio::sync::Notify::new());
    d.apps.get().expect("running").on_served({
        let (release, entered) = (Arc::clone(&release), Arc::clone(&entered));
        Arc::new(move |_served| {
            let (release, entered) = (Arc::clone(&release), Arc::clone(&entered));
            Box::pin(async move {
                entered.notify_one();
                release.notified().await;
                Ok(())
            })
        })
    });
    // A second session of the same application declares: the route is
    // its socket while that declare waits.
    let second = tokio::spawn({
        let url = d.ws_url();
        let identity = d.ready.identity;
        let key = key.clone();
        async move {
            let (srv, _t) = kv_server(Kv::default()).await;
            let mux =
                MuxClient::authenticated(&url, Session::new("kvapp", key, FixedPin(identity)))
                    .expect("url")
                    .serving(srv)
                    .declaring(kv_declaration());
            mux.establish().await.map(|()| mux)
        }
    });
    tokio::time::timeout(Duration::from_secs(20), entered.notified())
        .await
        .expect("the second session is declaring");
    let r = Client::call(CALL, kv::get(&caller, (), &token, "k")).await;
    release.notify_one();
    let _second = second.await.expect("task").expect("established");
    assert!(
        matches!(r, Ok(Ok(None))),
        "the call forwarded to the declaring session is served: {r:?}"
    );
    d.stop().await;
}

/// Host review of provided, item 10: a dispatcher that could not be
/// registered (the function is already served on the transport: here a
/// store component's interface, in the namespace of an application of the
/// same name) was only logged, and `declare` succeeded. It now fails.
#[tokio::test]
async fn a_declare_whose_functions_cannot_be_served_fails() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let greeter = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/fixtures/greeter.wasm"
    ))
    .expect("the greeter fixture");
    let d = start_with(dir.path(), &key, "example", "127.0.0.1:0", &[&greeter]).await;
    let wit = "package example:greeter@0.1.0;\ninterface greeter {\n  \
               greet: func(grant: string, name: string) -> result<string, string>;\n}\n";
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve.push_str("g.wit", wit).expect("parses");
    let local = Client::from(d.local.clone());
    let r = apps_client::declare(
        &local,
        (),
        &apps_client::Declaration {
            wit: bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("encodes")),
            kinds: vec![],
            opaque: vec![],
            serve: vec![apps_client::Served {
                interface: "example:greeter/greeter@0.1.0".to_string(),
                pin_required: false,
            }],
        },
    )
    .await
    .expect("invoke");
    assert!(r.is_err(), "a declare the daemon cannot serve fails: {r:?}");
    d.stop().await;
}

/// Host review of provided, item 7: a call's parameters (up to 1 MiB) were
/// read and decoded before it took a slot among the provider's 64, so the
/// calls past the cap cost their memory first. With the provider full, a
/// call whose parameters never come is refused at once, not when its
/// parameters' deadline passes.
#[tokio::test]
async fn past_the_provider_cap_no_parameters_are_read() {
    use futures::SinkExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let kv_state = Kv::default();
    let (provider, _task) = ws_provider(&d, &key, kv_state.clone()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let token = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    let max = crate::provided_serve::MAX_IN_FLIGHT;
    let callers: Vec<Client> = (0..4)
        .map(|_| Client::from(MuxClient::lazy(&d.ws_url()).expect("url")))
        .collect();
    let mut stalls = Vec::new();
    // Over grants too: one grant has a share of the provider's slots
    // (item 9).
    let mut tokens = Vec::new();
    for g in 0..max.div_ceil(crate::provided_serve::MAX_IN_FLIGHT_PER_GRANT) {
        tokens.push(
            grant(
                &caller,
                provided("kvapp", KV, Some(&format!("s{g}"))),
                "true",
            )
            .await,
        );
    }
    for i in 0..max {
        let caller = callers[i % callers.len()].clone();
        let token = tokens[i % tokens.len()].clone();
        stalls.push(tokio::spawn(async move {
            Client::call(CALL, kv::stall(&caller, (), &token)).await
        }));
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        while kv_state.stalled.load(Ordering::SeqCst) < max {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("every call reached the provider");
    // `set(grant, …)`: the header and the token, then silence.
    let addr = d.ready.ws.expect("ws");
    let tcp = tokio::net::TcpStream::connect(addr).await.expect("dial");
    let (mut ws, _) = tokio_websockets::ClientBuilder::new()
        .uri(&d.ws_url())
        .expect("uri")
        .connect_on(tcp)
        .await
        .expect("upgrade");
    let mut frame = 1u32.to_le_bytes().to_vec();
    frame.extend_from_slice(&[0, 0]);
    for name in [KV, "set"] {
        frame.push(u8::try_from(name.len()).expect("short"));
        frame.extend_from_slice(name.as_bytes());
    }
    let mut params = vec![u8::try_from(token.len()).expect("a short token")];
    params.extend_from_slice(token.as_bytes());
    // One root frame: path 0, its length, the token (and no key or value).
    frame.push(0);
    frame.push(u8::try_from(params.len()).expect("short"));
    frame.extend_from_slice(&params);
    ws.send(tokio_websockets::Message::binary(bytes::Bytes::from(frame)))
        .await
        .expect("send");
    let started = Instant::now();
    let ended = tokio::time::timeout(Duration::from_secs(8), async {
        while let Some(Ok(msg)) = futures::StreamExt::next(&mut ws).await {
            let p = msg.into_payload();
            if p.len() >= 5 && p[..4] == 1u32.to_le_bytes() && (p[4] == 1 || p[4] == 2) {
                return;
            }
        }
    })
    .await;
    assert!(
        ended.is_ok(),
        "refused at once, not after the parameters' deadline ({:?})",
        started.elapsed()
    );
    provider.close().await;
    for s in stalls {
        let _ = s.await;
    }
    d.stop().await;
}

/// Host review of provided, item 9: one holder could take all of the
/// provider's 64 slots. Each grant has a share of them: past it that
/// grant's next call fails at once while another grant's goes through.
#[tokio::test]
async fn one_grant_cannot_take_every_slot() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key, "embedded").await;
    let kv_state = Kv::default();
    let (provider, _task) = ws_provider(&d, &key, kv_state.clone()).await;
    let caller = Client::mux(&d.ws_url()).expect("url");
    let hog = grant(&caller, provided("kvapp", KV, Some("p")), "true").await;
    let other = grant(&caller, provided("kvapp", KV, Some("q")), "true").await;
    let share = crate::provided_serve::MAX_IN_FLIGHT_PER_GRANT;
    let callers: Vec<Client> = (0..2)
        .map(|_| Client::from(MuxClient::lazy(&d.ws_url()).expect("url")))
        .collect();
    let mut stalls = Vec::new();
    for i in 0..share {
        let caller = callers[i % callers.len()].clone();
        let hog = hog.clone();
        stalls.push(tokio::spawn(async move {
            Client::call(CALL, kv::stall(&caller, (), &hog)).await
        }));
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        while kv_state.stalled.load(Ordering::SeqCst) < share {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the grant's share reached the provider");
    let started = Instant::now();
    let r = Client::call(CALL, kv::get(&caller, (), &hog, "k")).await;
    assert!(r.is_err(), "past its share the grant is refused: {r:?}");
    assert!(started.elapsed() < Duration::from_secs(2), "at once");
    let r = Client::call(CALL, kv::get(&caller, (), &other, "k")).await;
    assert!(matches!(r, Ok(Ok(None))), "another grant is served: {r:?}");
    provider.close().await;
    for s in stalls {
        let _ = s.await;
    }
    d.stop().await;
}
