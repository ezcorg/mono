// SPDX-License-Identifier: AGPL-3.0-only
//! `provided.md` against a real daemon process: `icanhazd` started by the
//! test (its own data directory, a free WebSocket port, consent `auto`,
//! knowing the test application `kvapp` by its key), the application on an
//! authenticated session serving `fixtures/kvapp/kv.wit`, and a second
//! client, an anonymous local process, using it through the daemon:
//!
//! - a grant reads what the provider holds, for its pin;
//! - a clause on the arguments denies outside it;
//! - the provider killed mid-call fails the call at once.
//!
//! The rest of the proof runs against the embedded daemon
//! (`src/provided_tests.rs`). Needs the shipped capability components built
//! (`src/apps/icanhaz/scripts/build-wasm.sh`), as the daemon serves them.
#![allow(clippy::panic, clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::StreamExt as _;
use icanhaz_client::{
    applications as apps, broker, CallContext, CallError, Client, FixedPin, Forwarded, MuxClient,
    ProvidedServer, Session,
};
use icanhaz_host::broker::{CapabilityKind, ProvidedRequest};
use tokio::io::{AsyncBufReadExt as _, BufReader};

mod kv_provider {
    wit_bindgen_wrpc::generate!({ world: "provider", path: "fixtures/kvapp" });
}
mod kv_caller {
    wit_bindgen_wrpc::generate!({ world: "caller", path: "fixtures/kvapp" });
}
use kv_caller::kvapp::store::kv;

const KV: &str = "kvapp:store/kv@0.1.0";
const CALL: Duration = Duration::from_secs(20);

/// The application's store: one map per pin; `stall` waits for the daemon's
/// reset, counting how many are waiting.
#[derive(Clone, Default)]
struct Kv {
    data: Arc<Mutex<std::collections::HashMap<(String, String), String>>>,
    stalled: Arc<std::sync::atomic::AtomicUsize>,
}

fn pin_of(grant: &str) -> Result<String, String> {
    CallContext::parse(grant)
        .map_err(|e| format!("{e:#}"))?
        .pinned
        .ok_or_else(|| "no pin".to_string())
}

impl kv_provider::exports::kvapp::store::kv::Handler<Forwarded> for Kv {
    async fn get(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
    ) -> anyhow::Result<Result<Option<String>, String>> {
        Ok(pin_of(&grant).map(|pin| self.data.lock().unwrap().get(&(pin, key)).cloned()))
    }
    async fn set(
        &self,
        _cx: Forwarded,
        grant: String,
        key: String,
        value: String,
    ) -> anyhow::Result<Result<(), String>> {
        Ok(pin_of(&grant).map(|pin| {
            self.data.lock().unwrap().insert((pin, key), value);
        }))
    }
    async fn put(
        &self,
        _cx: Forwarded,
        _grant: String,
        _key: String,
        body: bytes::Bytes,
    ) -> anyhow::Result<Result<u32, String>> {
        Ok(Ok(u32::try_from(body.len()).unwrap()))
    }
    async fn whoami(
        &self,
        _cx: Forwarded,
        grant: String,
    ) -> anyhow::Result<Result<String, String>> {
        Ok(Ok(grant))
    }
    async fn stall(&self, cx: Forwarded, _grant: String) -> anyhow::Result<Result<(), String>> {
        self.stalled
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        cx.reset().await;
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

struct Daemon {
    _child: tokio::process::Child,
    url: String,
    identity: ezcap::PublicKey,
}

/// Start `icanhazd` in `dir`, knowing `kvapp` by `key`.
async fn start(dir: &Path, key: &ezcap::Keypair) -> Daemon {
    let mut cmd = tokio::process::Command::new(env!("CARGO_BIN_EXE_icanhazd"));
    cmd.env("ICANHAZ_DATA_DIR", dir)
        .env("ICANHAZ_WS_BIND", "127.0.0.1:0")
        .env("ICANHAZ_WT_BIND", "none")
        .env("ICANHAZ_IROH", "0")
        .env("ICANHAZ_BROWSERS", "0")
        .env("ICANHAZ_CONSENT", "auto")
        .env("ICANHAZ_DB_KEY", "provided-daemon-test-key")
        .env("ICANHAZ_PAIRINGS", dir.join("pairings.json"))
        .env("ICANHAZ_HOSTS", dir.join("hosts.json"))
        .env("ICANHAZ_APPLICATION", format!("kvapp={}", key.public()))
        .env("HOME", dir)
        .env(
            "ICANHAZ_CAPABILITIES_DIR",
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn().expect("icanhazd starts");
    let stdout = child.stdout.take().expect("piped");
    let mut lines = BufReader::new(stdout).lines();
    let ready = tokio::time::timeout(Duration::from_secs(120), async {
        while let Some(line) = lines.next_line().await.expect("read stdout") {
            if let Some(rest) = line.strip_prefix("ICANHAZ_READY ") {
                return rest.to_string();
            }
        }
        panic!("icanhazd exited before it was ready");
    })
    .await
    .expect("icanhazd ready within two minutes");
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    let (endpoints, identity) = ready.split_once(" identity=").expect("ready line");
    let url = endpoints
        .split_whitespace()
        .rfind(|e| e.starts_with("ws://"))
        .expect("a ws:// endpoint");
    Daemon {
        _child: child,
        url: url.to_string(),
        identity: identity.parse().expect("identity"),
    }
}

/// `kvapp` on an authenticated session serving `kv`, its interface declared.
async fn provider(d: &Daemon, key: &ezcap::Keypair, state: Kv) -> MuxClient {
    let srv = Arc::new(ProvidedServer::default());
    let invocations = kv_provider::serve(srv.as_ref(), state)
        .await
        .expect("serve");
    tokio::spawn(async move {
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
    let mux = MuxClient::authenticated(
        &d.url,
        Session::new("kvapp", key.clone(), FixedPin(d.identity)),
    )
    .expect("url")
    .serving(srv);
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve
        .push_str("kv.wit", include_str!("../fixtures/kvapp/kv.wit"))
        .expect("parses");
    apps::declare(
        &mux,
        (),
        &apps::Declaration {
            wit: bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("encodes")),
            kinds: vec![],
            opaque: vec![],
            serve: vec![apps::Served {
                interface: KV.to_string(),
                pin_required: true,
            }],
        },
    )
    .await
    .expect("invoke declare")
    .expect("declared");
    mux
}

async fn grant(client: &Client, kind: &str, pinned: &str, allow: &str) -> String {
    let want = CapabilityKind::Provided(ProvidedRequest {
        kind: kind.to_string(),
        app: "kvapp".to_string(),
        pinned: Some(pinned.to_string()),
        declaration: None,
    });
    let scope = icanhaz_host::broker::bindings::ezco::ezcap::types::Scope {
        when: "true".to_string(),
        allow: allow.to_string(),
    };
    broker::request_scoped(client, (), &want, &scope, "test", None)
        .await
        .expect("invoke")
        .expect("granted (consent auto)")
        .token
}

#[tokio::test]
async fn a_second_process_uses_what_an_application_serves_through_icanhazd() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("key");
    let d = start(dir.path(), &key).await;
    let state = Kv::default();
    let kvapp = provider(&d, &key, state.clone()).await;
    let caller = Client::from(MuxClient::connect(&d.url).await.expect("connect"));

    let writer = grant(&caller, KV, "plugin-a", "true").await;
    Client::call(CALL, kv::set(&caller, (), &writer, "seen/a", "1"))
        .await
        .expect("forwarded")
        .expect("set");
    let got = Client::call(CALL, kv::get(&caller, (), &writer, "seen/a"))
        .await
        .expect("forwarded")
        .expect("get");
    assert_eq!(got.as_deref(), Some("1"));

    let reader = grant(
        &caller,
        &format!("{KV}.get"),
        "plugin-a",
        r#"call.args.key.startsWith("seen/")"#,
    )
    .await;
    assert_eq!(
        Client::call(CALL, kv::get(&caller, (), &reader, "seen/a"))
            .await
            .expect("forwarded")
            .expect("get")
            .as_deref(),
        Some("1")
    );
    let outside = Client::call(CALL, kv::get(&caller, (), &reader, "elsewhere")).await;
    assert!(
        matches!(outside, Err(CallError::Unreachable(_))),
        "{outside:?}"
    );

    // The provider killed mid-call.
    let pending = tokio::spawn({
        let caller = caller.clone();
        let writer = writer.clone();
        async move {
            let started = Instant::now();
            (
                Client::call(CALL, kv::stall(&caller, (), &writer)).await,
                started.elapsed(),
            )
        }
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        while state.stalled.load(std::sync::atomic::Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the call reached the provider");
    kvapp.close().await;
    let (r, took) = pending.await.expect("task");
    assert!(matches!(r, Err(CallError::Unreachable(_))), "{r:?}");
    assert!(
        took < Duration::from_secs(5),
        "failed when the provider went: {took:?}"
    );
}
