// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz call` against a fixture application (`docs/call.md`, "What
//! tests must show"): `shapes`, registered in the test, serves
//! `fixtures/shapes/shapes.wit` through an embedded daemon with raw
//! handlers that echo each argument back, and three that misbehave. The
//! command's own function (`call::call`) is called over the daemon's Unix
//! socket, the operator's seat.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use futures::StreamExt as _;
use icanhaz_client::{FixedPin, MuxClient, ProvidedServer, Session};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

use crate::approve::PendingConsent;
use crate::broker::{Consent, GrantStore, Hosts, Pairings};
use crate::call::{self, Failure, Request};
use crate::daemon::{self, DaemonConfig, Ready, Services};
use crate::wit_value::{self, Ty};

const SHAPES_WIT: &str = include_str!("../fixtures/shapes/shapes.wit");
const ECHO: &str = "shapes:echo/echo@0.1.0";
const START: Duration = Duration::from_secs(120);

fn resolve() -> (wit_parser::Resolve, wit_parser::PackageId) {
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve
        .push_str("shapes.wit", SHAPES_WIT)
        .expect("shapes.wit parses");
    (resolve, pkg)
}

fn package() -> bytes::Bytes {
    let (resolve, pkg) = resolve();
    bytes::Bytes::from(wit_component::encode(&resolve, pkg).expect("shapes.wit encodes"))
}

/// Each function's parameter types after the call context.
fn params_of(function: &str) -> Vec<Ty> {
    let (resolve, _) = resolve();
    let sig = call::signature_in(&resolve, ECHO, function).expect("a served function");
    sig.params[1..].iter().map(|(_, t)| t.clone()).collect()
}

/// The fixture application's raw handlers: read the call context and the
/// arguments, then answer. `ok(args)` for the echoes (an argument's
/// encoding is its `result<T, _>` payload's, and two scalars in a row are
/// their tuple's), `err(why)` for `fail`, nothing for `stall`, 5 MiB for
/// `huge`.
async fn serve_shapes(srv: &ProvidedServer) {
    use wrpc_transport::Serve as _;
    for function in [
        "text", "ints", "bytes", "note", "shape", "maybe", "perms", "fail", "stall", "huge",
    ] {
        let tys = params_of(function);
        let invocations = srv
            .serve(ECHO, function, Arc::from([]))
            .await
            .expect("serve");
        tokio::spawn(async move {
            let mut invocations = std::pin::pin!(invocations);
            while let Some(Ok((_cx, mut tx, mut rx))) = invocations.next().await {
                let tys = tys.clone();
                tokio::spawn(async move {
                    // The context string, then the arguments, read until
                    // they decode (the daemon keeps its side open).
                    let mut buf = Vec::new();
                    let mut all: Vec<&Ty> = vec![&Ty::String];
                    all.extend(tys.iter());
                    let used = loop {
                        if let Ok(used) = wit_value::check_values(&all, &buf) {
                            break used;
                        }
                        let mut chunk = [0u8; 4096];
                        match rx.read(&mut chunk).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&chunk[..n]),
                        }
                    };
                    let (_, context_len) =
                        wit_value::decode_value(&Ty::String, &buf).expect("a context");
                    let args = &buf[context_len..used];
                    let answer = match function {
                        "fail" => [&[1u8][..], args].concat(),
                        "stall" => {
                            tokio::time::sleep(Duration::from_secs(3600)).await;
                            return;
                        }
                        "huge" => {
                            let mut out = vec![0u8];
                            wit_value::encode_value(
                                &Ty::List(Box::new(Ty::U8)),
                                &wit_value::Value::Bytes(vec![7u8; 5 << 20]),
                                &mut out,
                            );
                            out
                        }
                        _ => [&[0u8][..], args].concat(),
                    };
                    let _ = tx.write_all(&answer).await;
                    let _ = tx.shutdown().await;
                });
            }
        });
    }
}

struct Daemon {
    task: tokio::task::JoinHandle<anyhow::Result<()>>,
    ready: Ready,
    socket: std::path::PathBuf,
    /// The application's session, kept open.
    _provider: MuxClient,
}

impl Daemon {
    /// The operator's connection: the daemon's own socket, as this user.
    async fn operator(&self) -> MuxClient {
        MuxClient::connect(&format!("unix:{}", self.socket.display()))
            .await
            .expect("the operator's socket")
    }

    async fn live_grants(&self) -> usize {
        let op = self.operator().await;
        crate::operator::client::grants(&op, ())
            .await
            .expect("invoke grants")
            .expect("the operator's")
            .len()
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A daemon in `dir` deciding by `consent`, with `shapes` registered,
/// serving and declared.
async fn start(dir: &Path, consent: Consent) -> Daemon {
    let key = ezcap::Keypair::generate().expect("key");
    let mut config = DaemonConfig::embedded(dir, None);
    let socket = dir.join("icanhazd.sock");
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    config.ws_bind = Some("127.0.0.1:0".to_string());
    config.ws_unix = Some(socket.clone());
    config
        .applications
        .push(("shapes".to_string(), key.public()));
    config.ready = Some(ready_tx);
    let source = ezdb::KeySource::File(dir.join("test.key"));
    let services = Services::open_in(dir, Some(&source))
        .await
        .expect("open the data directory");
    let task = tokio::spawn(daemon::run(
        config,
        GrantStore::shared(),
        Pairings::shared(),
        Hosts::shared(),
        consent,
        services,
    ));
    let ready = tokio::time::timeout(START, ready_rx)
        .await
        .expect("ready in time")
        .expect("the daemon runs");
    let srv = Arc::new(ProvidedServer::default());
    serve_shapes(&srv).await;
    let ws = format!("ws://{}", ready.ws.expect("a WebSocket"));
    let provider =
        MuxClient::authenticated(&ws, Session::new("shapes", key, FixedPin(ready.identity)))
            .expect("url")
            .serving(srv)
            .declaring(icanhaz_client::applications::Declaration {
                wit: package(),
                kinds: vec![],
                opaque: vec![],
                serve: vec![icanhaz_client::applications::Served {
                    interface: ECHO.to_string(),
                    pin_required: false,
                }],
            });
    provider.establish().await.expect("a session, declared");
    Daemon {
        task,
        ready,
        socket,
        _provider: provider,
    }
}

fn request(function: &str, args: &[&str]) -> Request {
    Request {
        application: "shapes".to_string(),
        interface: "shapes:echo/echo".to_string(),
        function: function.to_string(),
        args: args.iter().map(|a| a.to_string()).collect(),
        pin: None,
        timeout: Duration::from_secs(30),
        consent_timeout: Duration::from_secs(30),
    }
}

async fn run(d: &Daemon, request: &Request) -> Result<Vec<String>, Failure> {
    let op = d.operator().await;
    call::call(&op, request).await
}

/// Every shape round-trips through the command as WAVE, a `result` in
/// both arms; the version left out is found; the grant is gone after.
#[tokio::test(flavor = "multi_thread")]
async fn every_shape_round_trips_and_the_grant_is_given_back() {
    let dir = tempfile::tempdir().expect("tempdir");
    let d = start(dir.path(), Consent::AutoApprove).await;
    let cases: &[(&str, &[&str], &str)] = &[
        (
            "text",
            &[r#""a\nb \u{1b}[31m""#],
            r#"ok("a\nb \u{1b}[31m")"#,
        ),
        (
            "ints",
            &["18446744073709551615", "-128"],
            "ok((18446744073709551615, -128))",
        ),
        ("bytes", &["[0, 255, 7]"], "ok([0, 255, 7])"),
        (
            "note",
            &[r#"{title: "Shopping", tags: ["home"], body: some("milk")}"#],
            r#"ok({title: "Shopping", tags: ["home"], body: some("milk")})"#,
        ),
        ("shape", &["circle(1.5)"], "ok(circle(1.5))"),
        ("shape", &["nothing"], "ok(nothing)"),
        ("maybe", &["some(none)"], "ok(some(none))"),
        (
            "maybe",
            &["some(some(4294967295))"],
            "ok(some(some(4294967295)))",
        ),
        ("perms", &["{read, exec}"], "ok({read, exec})"),
        ("fail", &[r#""no""#], r#"err("no")"#),
    ];
    for (function, args, want) in cases {
        let got = run(&d, &request(function, args)).await;
        assert_eq!(got, Ok(vec![want.to_string()]), "{function} {args:?}");
    }
    assert_eq!(d.live_grants().await, 0, "every grant was given back");
}

/// Wrong count, wrong type, unknown function, an application or
/// interface not served: refused by the command, each with its sentence,
/// before any grant is asked for.
#[tokio::test(flavor = "multi_thread")]
async fn refusals_name_what_is_wrong_before_anything_is_asked() {
    let dir = tempfile::tempdir().expect("tempdir");
    let d = start(dir.path(), Consent::AutoApprove).await;
    let said = |r: Result<Vec<String>, Failure>| r.expect_err("refused");
    let count = said(run(&d, &request("ints", &["1"])).await);
    assert!(
        count.message.contains("takes 2 arguments") && count.message.contains("a: u64"),
        "{count}"
    );
    let ty = said(run(&d, &request("ints", &["1", "128"])).await);
    assert!(ty.message.contains("argument `b` (s8)"), "{ty}");
    let unknown = said(run(&d, &request("nope", &[])).await);
    assert!(
        unknown.message.contains("no function `nope`") && unknown.message.contains("text"),
        "{unknown}"
    );
    let mut other = request("text", &[r#""x""#]);
    other.application = "nobody".to_string();
    let not_served = said(run(&d, &other).await);
    assert!(
        not_served.message.contains("does not serve"),
        "{not_served}"
    );
    for failure in [count, ty, unknown, not_served] {
        assert_eq!(failure.code, 1);
    }
    assert_eq!(d.live_grants().await, 0);
}

/// A function the value-only reader refuses (a resource, a stream) is
/// refused with which part and why, from the WIT alone: no application
/// can declare one to serve, so this is the command's own check.
#[test]
fn resources_and_streams_are_refused_with_their_sentence() {
    let wit = r#"
        package shapes:held@0.1.0;
        interface held {
            resource cursor;
            open: func(grant: string) -> cursor;
            feed: func(grant: string, s: stream<u8>) -> result<_, string>;
        }
    "#;
    let mut resolve = wit_parser::Resolve::default();
    resolve.push_str("held.wit", wit).expect("parses");
    for (function, part) in [
        ("open", "result of `open`"),
        ("feed", "parameter `s` of `feed`"),
    ] {
        let failure =
            call::signature_in(&resolve, "shapes:held/held@0.1.0", function).expect_err("refused");
        assert!(
            failure.message.contains(part) && failure.message.contains("value-only"),
            "{failure}"
        );
    }
}

/// Consent refused exits 2; consent never answered exits 3; both hold no
/// grant after.
#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_exits_two_and_no_answer_exits_three() {
    let dir = tempfile::tempdir().expect("tempdir");
    let d = start(dir.path(), Consent::AutoDeny).await;
    let refused = run(&d, &request("text", &[r#""x""#]))
        .await
        .expect_err("refused");
    assert_eq!(refused.code, 2, "{refused}");
    assert_eq!(d.live_grants().await, 0);
    drop(d);

    let dir = tempfile::tempdir().expect("tempdir");
    let pending = PendingConsent::new("http://127.0.0.1:9");
    let d = start(dir.path(), Consent::Surface(pending)).await;
    let mut asked = request("text", &[r#""x""#]);
    asked.consent_timeout = Duration::from_secs(1);
    let waited = run(&d, &asked).await.expect_err("no decision");
    assert_eq!(waited.code, 3, "{waited}");
    assert_eq!(d.live_grants().await, 0);
}

/// A provider that never answers hits `--timeout` (exit 3); a 5 MiB
/// result is abandoned; the grant is given back after both.
#[tokio::test(flavor = "multi_thread")]
async fn a_stall_hits_the_timeout_and_a_huge_result_is_abandoned() {
    let dir = tempfile::tempdir().expect("tempdir");
    let d = start(dir.path(), Consent::AutoApprove).await;
    let mut stall = request("stall", &[]);
    stall.timeout = Duration::from_secs(1);
    let stalled = run(&d, &stall).await.expect_err("no answer");
    assert_eq!(stalled.code, 3, "{stalled}");
    let huge = run(&d, &request("huge", &[])).await.expect_err("abandoned");
    assert_eq!(huge.code, 1, "{huge}");
    assert_eq!(d.live_grants().await, 0);
}

/// `declared-wit` is the operator's: a loopback TCP caller (a local
/// program's rights) is refused, and learns nothing of the declaration.
#[tokio::test(flavor = "multi_thread")]
async fn declared_wit_is_refused_off_the_operators_socket() {
    let dir = tempfile::tempdir().expect("tempdir");
    let d = start(dir.path(), Consent::AutoApprove).await;
    let ws = format!("ws://{}", d.ready.ws.expect("a WebSocket"));
    let local = MuxClient::connect_any_owner(&ws)
        .await
        .expect("a loopback connection");
    let answer = crate::operator::client::declared_wit(&local, (), "shapes", ECHO)
        .await
        .expect("answered");
    let refused = answer.expect_err("not the operator");
    assert!(refused.contains("the operator's"), "{refused}");
    assert!(!refused.contains("record"), "{refused}");
    let failure = call::call(&local, &request("text", &[r#""x""#]))
        .await
        .expect_err("refused");
    assert!(failure.message.contains("the operator's"), "{failure}");
}
