// SPDX-License-Identifier: AGPL-3.0-only
//! How fast a capability call through the daemon is, per transport.
//!
//!     cargo run --release -p icanhaz-host --example bench_calls
//!
//! The daemon is brought up as an application embeds it (`DaemonConfig::
//! embedded`), with the `greeter` fixture in its component store: a novel
//! capability served from the store, so each call goes the whole way a real
//! one does (the grant validated, the call admitted, the component run).
//! Three calls: `greet(grant, "world")` (small); the same under a grant
//! with a clause over the argument, `size(call.args.name) < 64` (clause);
//! and `greet` with a 64 KiB name, answered with a reply as large (the body). Each over the in-memory
//! transport and over the loopback WebSocket (the mux client), one call at a
//! time and 32 in flight; calls per second, p50 and p99 latency.
//!
//! Then the forwarded path (`provided.md`): an application serving the
//! test key-value interface (`fixtures/kvapp/kv.wit`) through the daemon,
//! called by a second client with a `provided` grant: a small `get`, and a
//! `put` of a 64 KiB `list<u8>` body. Over the in-memory transport (the
//! provider embedded, the caller in-process) and over the WebSocket (the
//! provider an authenticated session, the caller a local client), one at a
//! time and 32 in flight. Each such call is two wRPC invocations: the
//! caller's at the daemon, the daemon's at the provider.
//!
//! It needs the shipped capability components the daemon serves
//! (`src/apps/icanhaz/scripts/build-wasm.sh`).

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context as _;
use icanhaz_client::{local_pair, Client, MuxClient};
use icanhaz_host::broker::{
    anonymous_principal, CapabilityKind, ComponentRequest, Consent, GrantStore, Hosts, Pairings,
};
use icanhaz_host::daemon::{self, DaemonConfig, LocalServe, Services};
use wrpc_transport::InvokeExt as _;

mod kv_provider {
    wit_bindgen_wrpc::generate!({ world: "provider", path: "fixtures/kvapp" });
}

/// The same interface in the namespace `kvws`: the WebSocket provider is
/// another application than the embedded one, and an application serves
/// only its own namespace.
mod kvws_provider {
    wit_bindgen_wrpc::generate!({
        world: "provider",
        inline: r#"
            package kvws:store@0.1.0;
            interface kv {
              get: func(grant: string, key: string) -> result<option<string>, string>;
              set: func(grant: string, key: string, value: string) -> result<_, string>;
              put: func(grant: string, key: string, body: list<u8>) -> result<u32, string>;
              whoami: func(grant: string) -> result<string, string>;
              stall: func(grant: string) -> result<_, string>;
              fetch: func(grant: string, headers: list<tuple<string, string>>) -> result<string, string>;
            }
            world provider { export kv; }
        "#,
    });
}

/// `kvapp`'s store, as cheap as a handler gets: what is measured is the
/// route, not the store.
#[derive(Clone)]
struct Kv;

/// The handler, for either namespace's generated trait.
macro_rules! kv_handler {
    ($($m:ident)::+) => {
        impl $($m)::+::Handler<icanhaz_client::Forwarded> for Kv {
            async fn get(
                &self,
                _cx: icanhaz_client::Forwarded,
                _grant: String,
                key: String,
            ) -> anyhow::Result<Result<Option<String>, String>> {
                Ok(Ok(Some(key)))
            }
            async fn set(
                &self,
                _cx: icanhaz_client::Forwarded,
                _grant: String,
                _key: String,
                _value: String,
            ) -> anyhow::Result<Result<(), String>> {
                Ok(Ok(()))
            }
            async fn put(
                &self,
                _cx: icanhaz_client::Forwarded,
                _grant: String,
                _key: String,
                body: bytes::Bytes,
            ) -> anyhow::Result<Result<u32, String>> {
                Ok(Ok(u32::try_from(body.len()).unwrap_or(u32::MAX)))
            }
            async fn whoami(
                &self,
                _cx: icanhaz_client::Forwarded,
                grant: String,
            ) -> anyhow::Result<Result<String, String>> {
                Ok(Ok(grant))
            }
            async fn stall(
                &self,
                _cx: icanhaz_client::Forwarded,
                _grant: String,
            ) -> anyhow::Result<Result<(), String>> {
                Ok(Err("not in the benchmark".to_string()))
            }
            async fn fetch(
                &self,
                _cx: icanhaz_client::Forwarded,
                _grant: String,
                _headers: Vec<(String, String)>,
            ) -> anyhow::Result<Result<String, String>> {
                Ok(Err("not in the benchmark".to_string()))
            }
        }
    };
}
kv_handler!(kv_provider::exports::kvapp::store::kv);
kv_handler!(kvws_provider::exports::kvws::store::kv);

/// Drive a generated `serve`'s invocation streams on a task.
fn drive<S, F>(invocations: Vec<(&'static str, &'static str, S)>)
where
    S: futures::Stream<Item = anyhow::Result<F>> + Send + 'static,
    F: std::future::Future + Send + 'static,
{
    use futures::StreamExt as _;
    tokio::spawn(async move {
        let mut all =
            futures::stream::select_all(invocations.into_iter().map(|(_, _, s)| Box::pin(s)));
        while let Some(inv) = all.next().await {
            if let Ok(fut) = inv {
                tokio::spawn(async move {
                    let _ = fut.await;
                });
            }
        }
    });
}

/// A provided server answering with [`Kv`] in the namespace `app`.
async fn kv_server(app: &str) -> anyhow::Result<Arc<icanhaz_client::ProvidedServer>> {
    let srv = Arc::new(icanhaz_client::ProvidedServer::default());
    if app == "kvws" {
        drive(
            kvws_provider::serve(srv.as_ref(), Kv)
                .await
                .context("serve the kv handlers")?,
        );
    } else {
        drive(
            kv_provider::serve(srv.as_ref(), Kv)
                .await
                .context("serve the kv handlers")?,
        );
    }
    Ok(srv)
}

/// `kv.wit` under the namespace `app`, as the binary package `declare` takes.
fn kv_package(app: &str) -> anyhow::Result<bytes::Bytes> {
    let text =
        include_str!("../fixtures/kvapp/kv.wit").replace("kvapp:store", &format!("{app}:store"));
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve.push_str("kv.wit", &text).context("parse kv.wit")?;
    Ok(bytes::Bytes::from(
        wit_component::encode(&resolve, pkg).context("encode kv.wit")?,
    ))
}

/// `app` declares it serves its kv interface on `client`'s session.
async fn declare_kv(client: &Client, app: &str) -> anyhow::Result<String> {
    use icanhaz_client::applications as apps;
    apps::declare(
        client,
        (),
        &apps::Declaration {
            wit: kv_package(app).context("encode the kv WIT")?,
            kinds: vec![],
            opaque: vec![],
            serve: vec![apps::Served {
                interface: format!("{app}:store/kv@0.1.0"),
                pin_required: false,
            }],
        },
    )
    .await
    .context("invoke declare")?
    .map_err(|d| anyhow::anyhow!("declare refused: {d:?}"))
}

const IFACE: &str = "example:greeter/greeter@0.1.0";

/// Calls per measured run, split across the workers.
const CALLS: usize = 4000;

/// For the 64 KiB call: fewer, it moves 128 KiB a call.
const BODY_CALLS: usize = 1000;
const WARMUP: usize = 100;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // A process with no tracing subscriber pays for every span's fields:
    // `tracing`'s `log` feature (on in this build) then records them for the
    // `log` crate, checking only the compile-time level, and wRPC's frame
    // writer has a span whose field is its buffer in hex. A 64 KiB argument
    // was formatted on every write: ~40% of the time of such a call. Every
    // real embedder (`icanhazd`, the tray, an application) installs a
    // subscriber, so this does what they do (`BENCH_NO_SUBSCRIBER=1` shows
    // the difference).
    let subscriber = std::env::var_os("BENCH_NO_SUBSCRIBER").is_none();
    if std::env::var_os("BENCH_LOG").is_some() {
        // What went wrong, when a row fails: the daemon's log on stderr.
        tracing_subscriber::fmt()
            .with_env_filter(tracing_subscriber::EnvFilter::from_env("BENCH_LOG"))
            .with_writer(std::io::stderr)
            .init();
    } else if subscriber {
        tracing::subscriber::set_global_default(tracing::subscriber::NoSubscriber::default())
            .context("install the tracing subscriber")?;
    }
    let dir = tempfile::tempdir().context("create a data directory")?;
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let greeter = std::fs::read(manifest.join("fixtures/greeter.wasm"))
        .context("read the greeter fixture")?;

    // The daemon's store holds the greeter before the daemon starts, so it
    // serves the greeter's interface from the first call.
    let source = ezdb::KeySource::File(dir.path().join("bench.key"));
    let services = Services::open_in(dir.path(), Some(&source))
        .await
        .context("open the store")?;
    let info = services
        .components
        .add(&greeter, None)
        .await
        .context("add the greeter")?;

    let grants = GrantStore::shared();
    let (local, listener) = local_pair();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let mut config = DaemonConfig::embedded(dir.path(), Some(manifest.join("../capabilities")));
    config.ws_bind = Some("127.0.0.1:0".to_string());
    config.local.push(LocalServe {
        app: "kvapp".to_string(),
        listener,
    });
    // The WebSocket provider, known by its key as a configured application.
    let kvws_key = ezcap::Keypair::generate().context("generate a key")?;
    config
        .applications
        .push(("kvws".to_string(), kvws_key.public()));
    config.ready = Some(ready_tx);
    let daemon = tokio::spawn(daemon::run(
        config,
        Arc::clone(&grants),
        Pairings::shared(),
        Hosts::shared(),
        Consent::AutoApprove,
        services,
    ));
    let ready = ready_rx
        .await
        .context("the daemon stopped before it was ready")?;
    let ws = format!("ws://{}", ready.ws.context("a WebSocket was bound")?);

    // A grant for the greeter, issued directly: consent is not what is
    // measured.
    let token = grants
        .lock()
        .map_err(|e| anyhow::anyhow!("grant store poisoned: {e}"))
        .context("issue the greeter grant")?
        .issue(
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: Vec::new(),
                source: None,
            }),
            "greeter (bench)".to_string(),
            Duration::from_secs(3600),
            anonymous_principal(),
        );

    // The same grant with a clause the call is admitted through: a CEL
    // program over the call's own argument, evaluated per call.
    let scoped = grants
        .lock()
        .map_err(|e| anyhow::anyhow!("grant store poisoned: {e}"))
        .context("issue the scoped greeter grant")?
        .issue_scoped(
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: Vec::new(),
                source: None,
            }),
            ezcap::Scope::allow("size(call.args.name) < 64"),
            "greeter, short names (bench)".to_string(),
            Duration::from_secs(3600),
            anonymous_principal(),
        )
        .map_err(|e| anyhow::anyhow!("the clause did not compile: {e:?}"))
        .context("issue the scoped greeter grant")?;

    let mux = Client::from(
        MuxClient::connect(&ws)
            .await
            .context("connect to the daemon")?,
    );
    let local = Client::from(local);
    let small = "world".to_string();
    let body = "x".repeat(64 * 1024);

    println!(
        "{}",
        if subscriber {
            "(runs with a no-op tracing subscriber installed, as every embedder has one)"
        } else {
            "(runs with no tracing subscriber: BENCH_NO_SUBSCRIBER)"
        }
    );
    println!(
        "{:<10} {:<8} {:>9} {:>12} {:>10} {:>10}",
        "transport", "call", "in flight", "calls/s", "p50", "p99"
    );
    let rows = [
        ("small", &small, CALLS, &token),
        ("clause", &small, CALLS, &scoped),
        ("64 KiB", &body, BODY_CALLS, &token),
    ];
    // `BENCH_FORWARDED_ONLY=1`: only the forwarded rows below.
    let store_rows = std::env::var_os("BENCH_FORWARDED_ONLY").is_none();
    for (transport, client) in [("local", &local), ("websocket", &mux)] {
        if !store_rows {
            break;
        }
        for (call, name, calls, grant) in rows {
            for inflight in [1usize, 32] {
                let r = run(client, grant, name, calls, inflight)
                    .await
                    .context("run a store row")?;
                println!(
                    "{:<10} {:<8} {:>9} {:>12.0} {:>10} {:>10}",
                    transport,
                    call,
                    inflight,
                    r.per_sec,
                    fmt(r.p50),
                    fmt(r.p99)
                );
            }
        }
    }

    // The forwarded path: the same key-value interface served by an
    // embedded application (`kvapp`, in-memory) and by an application on a
    // proved WebSocket session (`kvws`).
    let srv = kv_server("kvapp").await.context("serve kvapp")?;
    let _serving = match &local {
        Client::Local(l) => l.serve(Arc::clone(&srv)).context("serve in memory")?,
        _ => unreachable!("the local client is in-memory"),
    };
    let kvapp_digest = declare_kv(&local, "kvapp").await.context("declare kvapp")?;
    let provider = Client::from(
        MuxClient::authenticated(
            &ws,
            icanhaz_client::Session::new(
                "kvws",
                kvws_key,
                icanhaz_client::FixedPin(ready.identity),
            ),
        )
        .context("set up the kvws provider")?
        .serving(kv_server("kvws").await.context("serve kvws")?),
    );
    let kvws_digest = declare_kv(&provider, "kvws")
        .await
        .context("declare kvws")?;
    // Issued directly, as above, so naming the declaration as the daemon
    // would (`request-scoped` fills it in).
    let provided = |app: &str, digest: &str| -> anyhow::Result<String> {
        grants
            .lock()
            .map_err(|e| anyhow::anyhow!("grant store poisoned: {e}"))
            .context("issue a provided grant")?
            .issue_scoped(
                CapabilityKind::Provided(icanhaz_host::broker::ProvidedRequest {
                    kind: format!("{app}:store/kv@0.1.0"),
                    app: app.to_string(),
                    pinned: None,
                    declaration: Some(digest.to_string()),
                }),
                ezcap::Scope::unrestricted(),
                "kv (bench)".to_string(),
                Duration::from_secs(3600),
                anonymous_principal(),
            )
            .map_err(|e| anyhow::anyhow!("no grant: {e:?}"))
    };
    let body = bytes::Bytes::from(vec![7u8; 64 * 1024]);
    for (transport, client, app, digest) in [
        ("local", &local, "kvapp", &kvapp_digest),
        ("websocket", &mux, "kvws", &kvws_digest),
    ] {
        // The daemon forwards at most 16 calls of one grant at once (host
        // review of provided, 9), so the 32 workers hold a grant per eight:
        // what is measured is the route, not that cap refusing calls.
        let tokens: Vec<String> = (0..4)
            .map(|_| provided(app, digest))
            .collect::<anyhow::Result<_>>()
            .context("issue the forwarded rows' grants")?;
        let iface = format!("{app}:store/kv@0.1.0");
        for (call, calls) in [("fwd small", CALLS), ("fwd 64 KiB", BODY_CALLS)] {
            for inflight in [1usize, 32] {
                let r = run_with(calls, inflight, {
                    let client = client.clone();
                    let tokens = tokens.clone();
                    let iface = iface.clone();
                    let body = body.clone();
                    move |worker: usize| {
                        let client = client.clone();
                        let token = tokens[worker / 8 % tokens.len()].clone();
                        let iface = iface.clone();
                        let body = body.clone();
                        async move { forwarded(&client, &iface, &token, call, body).await }
                    }
                })
                .await
                .context("run a forwarded row")?;
                println!(
                    "{:<10} {:<10} {:>7} {:>12.0} {:>10} {:>10}",
                    transport,
                    call,
                    inflight,
                    r.per_sec,
                    fmt(r.p50),
                    fmt(r.p99)
                );
            }
        }
    }
    daemon.abort();
    Ok(())
}

/// One forwarded call: `get` (small) or `put` of `body`.
async fn forwarded(
    client: &Client,
    iface: &str,
    token: &str,
    call: &str,
    body: bytes::Bytes,
) -> anyhow::Result<()> {
    let no_paths: [&[Option<usize>]; 0] = [];
    if call == "fwd small" {
        let (reply,) = client
            .invoke_values_blocking::<_, (String, String), (Result<Option<String>, String>,)>(
                (),
                iface,
                "get",
                (token.to_string(), "key".to_string()),
                no_paths,
            )
            .await
            .context("call get")?;
        reply
            .map_err(|e| anyhow::anyhow!("the provider refused: {e}"))
            .context("call get")?;
    } else {
        let (reply,) = client
            .invoke_values_blocking::<_, (String, String, bytes::Bytes), (Result<u32, String>,)>(
                (),
                iface,
                "put",
                (token.to_string(), "key".to_string(), body),
                no_paths,
            )
            .await
            .context("call put")?;
        reply
            .map_err(|e| anyhow::anyhow!("the provider refused: {e}"))
            .context("call put")?;
    }
    Ok(())
}

/// `calls` calls of `call`, `inflight` at a time, after a warm-up; `call`
/// is told which worker (`0..inflight`) makes it.
async fn run_with<F, Fut>(calls: usize, inflight: usize, call: F) -> anyhow::Result<Run>
where
    F: Fn(usize) -> Fut + Clone + Send + 'static,
    Fut: std::future::Future<Output = anyhow::Result<()>> + Send,
{
    for _ in 0..WARMUP {
        call(0).await.context("warm up")?;
    }
    let started = Instant::now();
    let workers = (0..inflight).map(|worker| {
        let call = call.clone();
        let n = calls / inflight;
        tokio::spawn(async move {
            let mut latencies = Vec::with_capacity(n);
            for _ in 0..n {
                let t = Instant::now();
                call(worker).await.context("make a measured call")?;
                latencies.push(t.elapsed());
            }
            anyhow::Ok(latencies)
        })
    });
    let mut latencies = Vec::with_capacity(calls);
    for worker in futures::future::join_all(workers).await {
        latencies.extend(
            worker
                .context("a worker panicked")?
                .context("a worker's calls")?,
        );
    }
    let elapsed = started.elapsed();
    latencies.sort();
    let at = |q: f64| latencies[((latencies.len() as f64 * q) as usize).min(latencies.len() - 1)];
    Ok(Run {
        per_sec: latencies.len() as f64 / elapsed.as_secs_f64(),
        p50: at(0.50),
        p99: at(0.99),
    })
}

struct Run {
    per_sec: f64,
    p50: Duration,
    p99: Duration,
}

fn fmt(d: Duration) -> String {
    if d < Duration::from_millis(1) {
        format!("{} µs", d.as_micros())
    } else {
        format!("{:.2} ms", d.as_secs_f64() * 1000.0)
    }
}

async fn greet(client: &Client, token: &str, name: &str) -> anyhow::Result<()> {
    let no_paths: [&[Option<usize>]; 0] = [];
    let (reply,) = client
        .invoke_values_blocking::<_, (String, String), (Result<String, String>,)>(
            (),
            IFACE,
            "greet",
            (token.to_string(), name.to_string()),
            no_paths,
        )
        .await
        .context("call greet")?;
    reply
        .map_err(|e| anyhow::anyhow!("the greeter refused: {e}"))
        .context("call greet")?;
    Ok(())
}

/// `calls` calls, `inflight` at a time; every call's latency recorded.
async fn run(
    client: &Client,
    token: &str,
    name: &str,
    calls: usize,
    inflight: usize,
) -> anyhow::Result<Run> {
    for _ in 0..WARMUP {
        greet(client, token, name).await.context("warm up")?;
    }
    let started = Instant::now();
    let workers = (0..inflight).map(|_| {
        let client = client.clone();
        let token = token.to_string();
        let name = name.to_string();
        let n = calls / inflight;
        tokio::spawn(async move {
            let mut latencies = Vec::with_capacity(n);
            for _ in 0..n {
                let t = Instant::now();
                greet(&client, &token, &name)
                    .await
                    .context("make a measured call")?;
                latencies.push(t.elapsed());
            }
            anyhow::Ok(latencies)
        })
    });
    let mut latencies = Vec::with_capacity(calls);
    for worker in futures::future::join_all(workers).await {
        latencies.extend(
            worker
                .context("a worker panicked")?
                .context("a worker's calls")?,
        );
    }
    let elapsed = started.elapsed();
    latencies.sort();
    let at = |q: f64| latencies[((latencies.len() as f64 * q) as usize).min(latencies.len() - 1)];
    Ok(Run {
        per_sec: latencies.len() as f64 / elapsed.as_secs_f64(),
        p50: at(0.50),
        p99: at(0.99),
    })
}
