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
    // real embedder (`icanhazd`, the tray, witmproxy) installs a
    // subscriber, so this does what they do (`BENCH_NO_SUBSCRIBER=1` shows
    // the difference).
    let subscriber = std::env::var_os("BENCH_NO_SUBSCRIBER").is_none();
    if subscriber {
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
    let mut config = DaemonConfig::embedded(dir.path(), manifest.join("../capabilities"));
    config.ws_bind = Some("127.0.0.1:0".to_string());
    config.local.push(LocalServe {
        app: "bench".to_string(),
        listener,
    });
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
        .map_err(|e| anyhow::anyhow!("grant store poisoned: {e}"))?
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
        .map_err(|e| anyhow::anyhow!("grant store poisoned: {e}"))?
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
        .map_err(|e| anyhow::anyhow!("the clause did not compile: {e:?}"))?;

    let mux = Client::from(MuxClient::connect(&ws).await?);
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
    for (transport, client) in [("local", &local), ("websocket", &mux)] {
        for (call, name, calls, grant) in rows {
            for inflight in [1usize, 32] {
                let r = run(client, grant, name, calls, inflight).await?;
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
    daemon.abort();
    Ok(())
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
    reply.map_err(|e| anyhow::anyhow!("the greeter refused: {e}"))?;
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
        greet(client, token, name).await?;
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
                greet(&client, &token, &name).await?;
                latencies.push(t.elapsed());
            }
            anyhow::Ok(latencies)
        })
    });
    let mut latencies = Vec::with_capacity(calls);
    for worker in futures::future::join_all(workers).await {
        latencies.extend(worker.context("a worker panicked")??);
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
