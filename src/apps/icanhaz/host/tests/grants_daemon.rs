// SPDX-License-Identifier: AGPL-3.0-only
//! Mission 7, item 3, against a real daemon process: the operator's
//! grants and applications from the `icanhaz` command line, over the
//! daemon's Unix socket, with no tray.
//!
//! - `grants list` shows a store component's grant, an inference grant
//!   with what an `echo` completion spent (the figure the usage frame
//!   reported), and an application's `request-for` grants under their
//!   subject; `--json` carries the same, and no output carries a token;
//! - `grants narrow` denies the next out-of-scope call, keeps the spend,
//!   never widens (a clause of `true`, `|| true`, a comment), and with
//!   `--check` changes nothing;
//! - `grants revoke` refuses the next call, and the application's change
//!   feed hears of it;
//! - who may not: the same calls over loopback TCP, from an application
//!   session on the Unix socket, from an iroh peer and from a page (on
//!   loopback TCP and on the Unix socket) are refused;
//! - `applications remote <app> off` unbinds the application's live iroh
//!   sessions;
//! - `capability configure inference … kind=anthropic` types a bare value
//!   by the declaration, and `kind=nonsense` is refused naming the values.
//!
//! Needs the shipped capability components built
//! (`src/apps/icanhaz/scripts/build-wasm.sh`), as the daemon serves them.
#![allow(clippy::panic, clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use futures::StreamExt as _;
use icanhaz_client::inference::{self, CompletionRequest, Message, Session};
use icanhaz_host::broker::bindings::ezco::ezcap::types::Scope as ScopeWire;
use icanhaz_host::broker::{client as broker, CapabilityKind, ComponentRequest, InferenceRequest};
use icanhaz_host::operator::client as operator;
use icanhaz_host::ws_client::MuxClient;
use tokio::io::{AsyncBufReadExt as _, BufReader};

const DB_KEY: &str = "grants-daemon-test-key";

/// A plugin's subject, as witmproxy names one: `<id>@<publisher>`.
const NOSHORTS: &str = "@ezco/noshorts@0123456789abcdef0123456789abcdef";

/// The outer deadline for anything a busy machine may take a while to do.
const DEADLINE: Duration = Duration::from_secs(60);

struct Daemon {
    child: tokio::process::Child,
    url: String,
    /// `unix:<data dir>/icanhazd.sock`.
    unix: String,
    identity: ezcap::PublicKey,
}

/// Start `icanhazd` in `dir` with the echo model, knowing `applications`
/// by their keys, `extra` set in its environment last. The provider key a
/// developer's shell may hold is never passed on.
async fn start(
    dir: &Path,
    applications: &[(&str, &ezcap::Keypair)],
    extra: &[(&str, &str)],
) -> Daemon {
    let spec = applications
        .iter()
        .map(|(name, key)| format!("{name}={}", key.public()))
        .collect::<Vec<_>>()
        .join(",");
    let mut cmd = tokio::process::Command::new(env!("CARGO_BIN_EXE_icanhazd"));
    cmd.env("ICANHAZ_DATA_DIR", dir)
        .env("ICANHAZ_WS_BIND", "127.0.0.1:0")
        .env("ICANHAZ_WT_BIND", "none")
        .env("ICANHAZ_IROH", "0")
        .env("ICANHAZ_BROWSERS", "0")
        .env("ICANHAZ_CONSENT", "auto")
        .env("ICANHAZ_ECHO", "1")
        .env("ICANHAZ_DB_KEY", DB_KEY)
        .env("ICANHAZ_PAIRINGS", dir.join("pairings.json"))
        .env("ICANHAZ_HOSTS", dir.join("hosts.json"))
        .env("HOME", dir)
        .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
        .env_remove("ICANHAZ_OPENAI_BASE_URL")
        .env(
            "ICANHAZ_CAPABILITIES_DIR",
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if !spec.is_empty() {
        cmd.env("ICANHAZ_APPLICATION", spec);
    }
    for (name, value) in extra {
        cmd.env(name, value);
    }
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
    // Keep draining stdout so the daemon never blocks on a full pipe.
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    let (endpoints, identity) = ready.split_once(" identity=").expect("ready line");
    let url = endpoints
        .split_whitespace()
        .rfind(|e| e.starts_with("ws://"))
        .expect("a ws:// endpoint");
    let unix = endpoints
        .split_whitespace()
        .find(|e| e.starts_with("unix:"))
        .expect("a unix: endpoint in the data directory")
        .to_string();
    Daemon {
        child,
        url: url.to_string(),
        unix,
        identity: identity.parse().expect("identity"),
    }
}

/// The operator's connection: the daemon's `0600` socket, from its uid.
async fn operator_client(d: &Daemon) -> MuxClient {
    MuxClient::connect(&d.unix)
        .await
        .expect("connect to the socket")
}

/// What the command line printed, both streams.
struct Ran {
    ok: bool,
    stdout: String,
    stderr: String,
}

/// The command line against `daemon` (an address), every output kept in
/// `seen` for the no-token check.
fn icanhaz(daemon: &str, args: &[&str], seen: &mut String) -> Ran {
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_icanhaz"))
        .args(args)
        .arg("--daemon")
        .arg(daemon)
        .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
        .output()
        .expect("icanhaz runs");
    let ran = Ran {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    };
    seen.push_str(&ran.stdout);
    seen.push_str(&ran.stderr);
    ran
}

fn scope(allow: &str) -> ScopeWire {
    ScopeWire {
        when: "true".to_string(),
        allow: allow.to_string(),
    }
}

/// One `echo` completion on `grant` asking for `max_tokens`: `Ok` with the
/// tokens its usage frame reported (input plus output), or the refusal.
async fn complete(client: &MuxClient, grant: &str, max_tokens: u32) -> Result<i64, String> {
    let opened = inference::open(client, (), grant)
        .await
        .expect("invoke open")?;
    let request = CompletionRequest {
        model: "echo".to_string(),
        messages: vec![Message {
            role: "user".to_string(),
            content: "label this video".to_string(),
            tool_calls: vec![],
            tool_call_id: None,
        }],
        tools: vec![],
        max_tokens,
        temperature: None,
        system: None,
    };
    let (res, io) = Session::complete(client, (), &opened.as_borrow(), &request)
        .await
        .expect("invoke complete");
    if let Some(io) = io {
        tokio::spawn(async move {
            let _ = io.await;
        });
    }
    let stream = res?;
    let frames: Vec<u8> = tokio::time::timeout(DEADLINE, stream.collect::<Vec<_>>())
        .await
        .expect("the completion ended in time")
        .concat();
    // `[kind u8][len u32 BE][payload]`; kind 1 is the usage figure.
    let mut tokens = 0;
    let mut i = 0;
    while i + 5 <= frames.len() {
        let len = u32::from_be_bytes([frames[i + 1], frames[i + 2], frames[i + 3], frames[i + 4]])
            as usize;
        if frames[i] == 1 {
            let usage: serde_json::Value =
                serde_json::from_slice(&frames[i + 5..i + 5 + len]).expect("usage is JSON");
            tokens += usage["input_tokens"].as_i64().unwrap_or(0)
                + usage["output_tokens"].as_i64().unwrap_or(0);
        }
        i += 5 + len;
    }
    assert!(tokens > 0, "the echo completion reported its usage");
    Ok(tokens)
}

/// `grants list --json`, one object a line.
fn listed(d: &Daemon, seen: &mut String) -> Vec<serde_json::Value> {
    let ran = icanhaz(&d.unix, &["grants", "list", "--json"], seen);
    assert!(ran.ok, "{}", ran.stderr);
    ran.stdout
        .lines()
        .map(|l| serde_json::from_str(l).expect("a JSON line"))
        .collect()
}

/// The listed grant whose kind and holder (or application) match.
fn find(
    list: &[serde_json::Value],
    pick: impl Fn(&serde_json::Value) -> bool,
) -> &serde_json::Value {
    let found: Vec<_> = list.iter().filter(|g| pick(g)).collect();
    assert_eq!(found.len(), 1, "{list:#?}");
    found[0]
}

/// The canonical scope a listed grant has.
fn scope_of(g: &serde_json::Value) -> ezcap::types::Scope {
    ezcap::types::Scope {
        when: g["scope"]["when"].as_str().expect("when").to_string(),
        allow: g["scope"]["allow"].as_str().expect("allow").to_string(),
    }
}

/// Poll `grants list` until the grant `handle` shows `tokens` spent: the
/// daemon settles a completion after its stream ends.
async fn spent_settles(d: &Daemon, handle: &str, tokens: i64, seen: &mut String) {
    let deadline = tokio::time::Instant::now() + DEADLINE;
    loop {
        let list = listed(d, seen);
        let g = find(&list, |g| g["handle"] == handle);
        if g["spent"]["tokens"].as_i64() == Some(tokens) {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the spend never settled at {tokens}: {g:#}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_operator_lists_narrows_and_revokes_from_the_command_line() {
    let dir = tempfile::tempdir().expect("tempdir");
    let alpha = ezcap::Keypair::generate().expect("key");
    let mut daemon = start(dir.path(), &[("alpha", &alpha)], &[]).await;
    let mut seen = String::new();
    let op = operator_client(&daemon).await;

    // The operator's inference grant, and a store component's grant (the
    // shipped annotate capability, lent the inference grant).
    let inference_grant = broker::request_scoped(
        &op,
        (),
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        &scope("state.tokens < 100000"),
        "label content",
        None,
    )
    .await
    .expect("invoke")
    .expect("granted (consent auto)")
    .token;
    let annotate_grant = broker::request_scoped(
        &op,
        (),
        &CapabilityKind::Component(ComponentRequest {
            provides: icanhaz_client::ANNOTATE_INTERFACE.to_string(),
            provider: None,
            delegated: vec![inference_grant.clone()],
            source: None,
        }),
        &scope("true"),
        "label content",
        None,
    )
    .await
    .expect("invoke")
    .expect("granted (consent auto)")
    .token;
    let spent = complete(&op, &inference_grant, 64)
        .await
        .expect("the first completion is admitted");

    // An application's grants for one of its plugins.
    let app = MuxClient::connect(&daemon.url).await.expect("connect");
    icanhaz_host::applications::session(
        &app,
        (),
        "alpha",
        &alpha,
        &daemon.identity,
        &app.channel().await.expect("the socket"),
    )
    .await
    .expect("alpha's session");
    let held = icanhaz_host::applications::client::request_for(
        &app,
        (),
        NOSHORTS,
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        &scope("state.day_tokens < 50000"),
        "label shorts",
    )
    .await
    .expect("invoke")
    .expect("granted (consent auto)");
    let plugin_grant = held.token.clone();
    let tokens = [&inference_grant, &annotate_grant, &plugin_grant];

    // The listing, as JSON: each grant by its handle, with its spend.
    let list = listed(&daemon, &mut seen);
    let inf = find(&list, |g| {
        g["kind"] == "inference" && g["app"].is_null() && g["parent"].is_null()
    });
    let handle = inf["handle"].as_str().expect("a handle").to_string();
    assert_eq!(handle.len(), 16, "{inf:#}");
    assert_eq!(inf["scope"]["allow"], "state.tokens < 100000");
    assert!(inf["issued"].as_str().is_some_and(|t| t.ends_with("UTC")));
    spent_settles(&daemon, &handle, spent, &mut seen).await;
    let list = listed(&daemon, &mut seen);
    let inf = find(&list, |g| g["handle"] == handle.as_str());
    // A fresh daemon: the provider's day is this grant's spend.
    assert_eq!(inf["spent"]["day_tokens"].as_i64(), Some(spent), "{inf:#}");
    assert!(inf["day"].as_str().is_some(), "{inf:#}");
    let component = find(&list, |g| {
        g["kind"] == icanhaz_client::ANNOTATE_INTERFACE && g["app"].is_null()
    });
    assert!(component["what"].as_str().is_some());
    let plugin = find(&list, |g| g["app"] == "alpha");
    assert_eq!(plugin["subject"], NOSHORTS);
    assert_eq!(plugin["forever"], true);
    let plugin_handle = plugin["handle"].as_str().expect("handle").to_string();

    // The text listing groups the plugin's grant under alpha, then its
    // subject, and shows the spend with its day.
    let ran = icanhaz(&daemon.unix, &["grants", "list"], &mut seen);
    assert!(ran.ok, "{}", ran.stderr);
    let text = ran.stdout;
    let at = |needle: &str| {
        text.find(needle)
            .unwrap_or_else(|| panic!("`{needle}` not in:\n{text}"))
    };
    assert!(at("alpha (application)") < at(NOSHORTS));
    assert!(at(NOSHORTS) < at(&plugin_handle));
    assert!(text.contains(&format!("tokens {spent}")), "{text}");
    assert!(text.contains("day_tokens"), "{text}");
    // Filters.
    let ran = icanhaz(
        &daemon.unix,
        &["grants", "list", "--holder", "alpha", "--json"],
        &mut seen,
    );
    assert_eq!(ran.stdout.lines().count(), 1, "{}", ran.stdout);
    let ran = icanhaz(
        &daemon.unix,
        &["grants", "list", "--subject", NOSHORTS],
        &mut seen,
    );
    assert!(ran.stdout.contains(&plugin_handle) && !ran.stdout.contains(&handle));
    // `show` by a prefix; an unknown handle and a short one are refused.
    let ran = icanhaz(&daemon.unix, &["grants", "show", &handle[..8]], &mut seen);
    assert!(ran.ok && ran.stdout.contains(&handle), "{}", ran.stderr);
    let ran = icanhaz(
        &daemon.unix,
        &["grants", "revoke", "ffffffffffffffff"],
        &mut seen,
    );
    assert!(
        !ran.ok && ran.stderr.contains("no live grant"),
        "{}",
        ran.stderr
    );
    let ran = icanhaz(&daemon.unix, &["grants", "revoke", "ab"], &mut seen);
    assert!(
        !ran.ok && ran.stderr.contains("not a grant handle"),
        "{}",
        ran.stderr
    );

    // `--check` says what the scope would become and changes nothing.
    let before = scope_of(inf);
    let ran = icanhaz(
        &daemon.unix,
        &[
            "grants",
            "narrow",
            &handle,
            "call.args.request.max_tokens <= 32",
            "--check",
        ],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    assert!(
        ran.stdout.contains("call.args.request.max_tokens <= 32"),
        "{}",
        ran.stdout
    );
    let list = listed(&daemon, &mut seen);
    assert_eq!(
        scope_of(find(&list, |g| g["handle"] == handle.as_str())),
        before
    );
    let spent = spent
        + complete(&op, &inference_grant, 64)
            .await
            .expect("--check narrowed nothing");
    spent_settles(&daemon, &handle, spent, &mut seen).await;

    // Narrow: the next call outside the clause is denied, one inside is
    // admitted, and the spend carries on from where it was.
    let ran = icanhaz(
        &daemon.unix,
        &[
            "grants",
            "narrow",
            &handle,
            "call.args.request.max_tokens <= 32",
        ],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let refused = complete(&op, &inference_grant, 64).await;
    assert!(refused.is_err(), "out of scope, admitted: {refused:?}");
    let spent = spent + complete(&op, &inference_grant, 16).await.expect("in scope");
    spent_settles(&daemon, &handle, spent, &mut seen).await;
    let list = listed(&daemon, &mut seen);
    let narrowed = scope_of(find(&list, |g| g["handle"] == handle.as_str()));
    assert!(
        before.contains(&narrowed) && narrowed != before,
        "{narrowed:?}"
    );

    // Clauses that would widen leave it no wider: refused, or conjoined.
    for widening in [
        "true",
        "call.args.request.max_tokens > 0 || true",
        "true // ) || (true",
        "true) || (true",
    ] {
        let ran = icanhaz(
            &daemon.unix,
            &["grants", "narrow", &handle, widening],
            &mut seen,
        );
        let list = listed(&daemon, &mut seen);
        let after = scope_of(find(&list, |g| g["handle"] == handle.as_str()));
        assert!(
            narrowed.contains(&after),
            "`{widening}` ({}) widened {narrowed:?} to {after:?}",
            ran.stderr
        );
    }
    assert!(complete(&op, &inference_grant, 64).await.is_err());
    // A clause that names nothing in the grant's environment is refused,
    // with the daemon's sentence.
    let ran = icanhaz(
        &daemon.unix,
        &["grants", "narrow", &handle, "nonexistent_variable == 1"],
        &mut seen,
    );
    assert!(!ran.ok, "{}", ran.stdout);
    let ran = icanhaz(
        &daemon.unix,
        &["grants", "narrow", &handle, "call.args.request.model =="],
        &mut seen,
    );
    assert!(!ran.ok, "{}", ran.stdout);

    // Revoke the plugin's grant: alpha's feed hears it, and the grant is
    // refused from then on.
    let cursor = icanhaz_host::applications::client::changes(&app, (), None, 0)
        .await
        .expect("invoke")
        .expect("changes")
        .cursor;
    let ran = icanhaz(
        &daemon.unix,
        &["grants", "revoke", &plugin_handle],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let heard = tokio::time::timeout(DEADLINE, async {
        let mut after = cursor;
        loop {
            let batch = icanhaz_host::applications::client::changes(&app, (), Some(after), 5000)
                .await
                .expect("invoke")
                .expect("changes");
            after = batch.cursor;
            if batch.changes.iter().any(|c| {
                c.token == plugin_grant
                    && matches!(c.state, icanhaz_host::applications::client::State::Revoked)
            }) {
                return;
            }
        }
    })
    .await;
    assert!(heard.is_ok(), "alpha's feed never heard the revocation");
    assert!(complete(&app, &plugin_grant, 16).await.is_err());
    // And the operator's inference grant, through the same command.
    let ran = icanhaz(&daemon.unix, &["grants", "revoke", &handle], &mut seen);
    assert!(ran.ok, "{}", ran.stderr);
    assert!(complete(&op, &inference_grant, 16).await.is_err());

    // Applications: alpha, connected, this machine only; then remote on.
    let ran = icanhaz(&daemon.unix, &["applications", "list", "--json"], &mut seen);
    assert!(ran.ok, "{}", ran.stderr);
    let alpha_row: serde_json::Value =
        serde_json::from_str(ran.stdout.lines().next().expect("a line")).expect("JSON");
    assert_eq!(alpha_row["name"], "alpha");
    assert_eq!(alpha_row["connected"], true);
    assert_eq!(alpha_row["remote"], false);
    assert_eq!(alpha_row["configured"], true);
    assert_eq!(
        alpha_row["fingerprint"],
        icanhaz_client::session::fingerprint(&alpha.public())
    );
    // A configured application's switch is its configuration's.
    let ran = icanhaz(
        &daemon.unix,
        &["applications", "remote", "alpha", "on"],
        &mut seen,
    );
    assert!(
        !ran.ok && ran.stderr.contains("configuration"),
        "{}",
        ran.stderr
    );

    // No output carried a token.
    for token in tokens {
        assert!(!seen.contains(token.as_str()), "a token was printed");
    }
    daemon.child.kill().await.expect("stop icanhazd");
}

/// Every operator function, called by whoever is not the operator: a
/// loopback TCP caller (the command line pointed at `ws://`, and the stubs
/// directly), an application session, an iroh peer dialled at the
/// daemon's locator, and a page (an `Origin` on a daemon that lets
/// browsers in). Each is refused, and nothing changed.
#[tokio::test(flavor = "multi_thread")]
async fn only_the_operator_reaches_the_operator_interface() {
    let dir = tempfile::tempdir().expect("tempdir");
    let alpha = ezcap::Keypair::generate().expect("key");
    let mut daemon = start(
        dir.path(),
        &[("alpha", &alpha)],
        &[("ICANHAZ_IROH", "1"), ("ICANHAZ_BROWSERS", "1")],
    )
    .await;
    let mut seen = String::new();
    let op = operator_client(&daemon).await;
    let token = broker::request_scoped(
        &op,
        (),
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        &scope("state.tokens < 100000"),
        "label content",
        None,
    )
    .await
    .expect("invoke")
    .expect("granted")
    .token;
    let mine = operator::grants(&op, ())
        .await
        .expect("invoke")
        .expect("the operator lists");
    assert_eq!(mine.len(), 1);
    let handle = mine[0].handle.clone();
    let before = (
        mine[0].scope.scope.when.clone(),
        mine[0].scope.scope.allow.clone(),
    );

    // The command line over loopback TCP: a local program, told to use
    // the socket.
    for args in [
        vec!["grants", "list"],
        vec![
            "grants",
            "narrow",
            handle.as_str(),
            "call.args.request.max_tokens <= 1",
        ],
        vec!["grants", "revoke", handle.as_str()],
        vec!["applications", "list"],
    ] {
        let ran = icanhaz(&daemon.url, &args, &mut seen);
        assert!(!ran.ok, "{args:?} over ws://: {}", ran.stdout);
        assert!(ran.stderr.contains("socket"), "{args:?}: {}", ran.stderr);
    }

    // An application session on the daemon's Unix socket, from this uid:
    // witmproxy's real position, where an anonymous caller *is* the
    // operator, so only the session makes it someone else (B9: as first
    // written the session was on loopback TCP, where every caller is
    // refused already, and the check could not fail). Then an iroh peer.
    let app = MuxClient::connect(&daemon.unix).await.expect("connect");
    icanhaz_host::applications::session(
        &app,
        (),
        "alpha",
        &alpha,
        &daemon.identity,
        &app.channel().await.expect("the socket"),
    )
    .await
    .expect("alpha's session");
    let loopback = MuxClient::connect(&daemon.url).await.expect("connect");
    let locator = broker::locator(&loopback, ()).await.expect("locator");
    let ep = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .bind()
        .await
        .expect("bind a peer endpoint");
    let conn = tokio::time::timeout(
        DEADLINE,
        ep.connect(
            icanhaz_host::remote::parse_locator(&locator).expect("a locator"),
            icanhaz_host::iroh::IROH_ALPN,
        ),
    )
    .await
    .expect("dialled in time")
    .expect("the daemon accepts the peer");
    let peer = wrpc_transport_iroh::Client::from(conn);

    macro_rules! refused {
        ($client:expr, $who:literal) => {{
            let c = $client;
            let listed = operator::grants(c, ()).await.expect("invoke");
            assert!(listed.is_err(), "{} lists grants", $who);
            let checked = operator::check_narrowing(c, (), &handle, "true")
                .await
                .expect("invoke");
            assert!(checked.is_err(), "{} checks a narrowing", $who);
            let narrowed = operator::narrow(c, (), &handle, "call.args.request.max_tokens <= 1")
                .await
                .expect("invoke");
            assert!(narrowed.is_err(), "{} narrows", $who);
            let revoked = operator::revoke(c, (), &handle).await.expect("invoke");
            assert!(revoked.is_err(), "{} revokes", $who);
            let apps = operator::applications(c, ()).await.expect("invoke");
            assert!(apps.is_err(), "{} lists applications", $who);
            let remote = operator::set_application_remote(c, (), "alpha", true)
                .await
                .expect("invoke");
            assert!(remote.is_err(), "{} flips the remote switch", $who);
        }};
    }
    refused!(&loopback, "a loopback caller");
    refused!(&app, "an application session");
    refused!(&peer, "an iroh peer");
    let page = MuxClient::as_page(&daemon.url, "https://notes.example.com").expect("url");
    refused!(&page, "a page");
    // A caller presenting an `Origin` on the operator's own socket.
    let page = MuxClient::as_page(&daemon.unix, "https://notes.example.com").expect("url");
    refused!(&page, "a page on the Unix socket");

    // Nothing changed: the grant is live, its scope as it was, alpha
    // still local-only.
    let after = operator::grants(&op, ())
        .await
        .expect("invoke")
        .expect("the operator lists");
    assert_eq!(after.len(), 1);
    assert_eq!(
        (
            after[0].scope.scope.when.clone(),
            after[0].scope.scope.allow.clone()
        ),
        before
    );
    complete(&op, &token, 16).await.expect("still live");
    let apps = operator::applications(&op, ())
        .await
        .expect("invoke")
        .expect("the operator lists");
    assert!(apps.iter().all(|a| !a.remote));
    assert!(!seen.contains(&token), "a token was printed");
    daemon.child.kill().await.expect("stop icanhazd");
}

/// `capability configure … kind=anthropic` failed
/// ("not a valid value for `kind`") because a bare value was sent as text
/// to a select field. Against the real declared `inference` configuration.
#[tokio::test(flavor = "multi_thread")]
async fn a_bare_value_takes_its_declared_type() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start(dir.path(), &[], &[]).await;
    let mut seen = String::new();
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind=anthropic",
            "base_url=http://127.0.0.1:9",
            "api_key=sk-test-not-a-key",
            "models=claude-haiku-5-5",
        ],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let ran = icanhaz(
        &daemon.unix,
        &["capability", "settings", "inference"],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    assert!(
        ran.stdout
            .lines()
            .any(|l| l.starts_with("spare\tkind") && l.contains("anthropic")),
        "{}",
        ran.stdout
    );
    assert!(!ran.stdout.contains("sk-test"), "a secret was shown");
    // A value the select does not admit: refused, naming what it admits.
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind=nonsense",
        ],
        &mut seen,
    );
    assert!(!ran.ok);
    for value in ["openai", "anthropic", "echo"] {
        assert!(ran.stderr.contains(value), "{}", ran.stderr);
    }
    // The explicit form still works, and is checked by the daemon, which
    // names the values too.
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind:select=openai",
            "models=local-model",
        ],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let ran = icanhaz(
        &daemon.unix,
        &[
            "capability",
            "configure",
            "inference",
            "spare",
            "kind:select=nonsense",
        ],
        &mut seen,
    );
    assert!(
        !ran.ok && ran.stderr.contains("anthropic"),
        "{}",
        ran.stderr
    );
    daemon.child.kill().await.expect("stop icanhazd");
}

/// Whether `client`'s session answers `held()`: the application is there.
async fn holds(client: &impl wrpc_transport::Invoke<Context = ()>) -> bool {
    matches!(
        tokio::time::timeout(
            DEADLINE,
            icanhaz_host::applications::client::held(client, ())
        )
        .await,
        Ok(Ok(Ok(_)))
    )
}

/// B4: `applications remote <app> off` unbinds that application's live
/// iroh sessions at once; as first built the switch was read only at the
/// handshake, so a session bound over iroh kept acting as the application
/// until it reconnected. Its session on this machine stays bound.
#[tokio::test(flavor = "multi_thread")]
async fn turning_remote_off_unbinds_a_live_iroh_session() {
    use icanhaz_client::remote::{bind_endpoint, locator_identity, IrohClient};
    let dir = tempfile::tempdir().expect("tempdir");
    let beta = ezcap::Keypair::generate().expect("key");
    let mut daemon = start(dir.path(), &[], &[("ICANHAZ_IROH", "1")]).await;
    let mut seen = String::new();

    // `beta` registers on this machine (consent auto), and binds there.
    let local = MuxClient::connect(&daemon.url).await.expect("connect");
    let registered = icanhaz_client::applications::register(
        &local,
        (),
        "beta",
        &beta.public().to_string(),
        "sync notes",
        &bytes::Bytes::from_static(&[7; 32]),
    )
    .await
    .expect("invoke");
    assert!(registered.is_ok(), "{registered:?}");
    icanhaz_host::applications::session(
        &local,
        (),
        "beta",
        &beta,
        &daemon.identity,
        &local.channel().await.expect("the socket"),
    )
    .await
    .expect("beta's local session");
    assert!(holds(&local).await);

    // The operator lets it bind from another machine; it binds over iroh.
    let ran = icanhaz(
        &daemon.unix,
        &["applications", "remote", "beta", "on"],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let locator = broker::locator(&local, ()).await.expect("locator");
    let (id, query) = locator.split_once('?').expect("direct addresses");
    let port = query
        .split('&')
        .filter_map(|kv| kv.strip_prefix("addr="))
        .filter_map(|a| a.parse::<std::net::SocketAddr>().ok())
        .find(std::net::SocketAddr::is_ipv4)
        .expect("an IPv4 address")
        .port();
    let locator = format!("{id}?addr=127.0.0.1:{port}");
    let endpoint = bind_endpoint(&beta, None).await.expect("an endpoint");
    let remote = IrohClient::new(
        endpoint,
        &locator,
        Some(icanhaz_client::Session::new(
            "beta",
            beta.clone(),
            icanhaz_client::FixedPin(locator_identity(&locator).expect("a locator")),
        )),
    )
    .expect("a client");
    tokio::time::timeout(DEADLINE, remote.establish())
        .await
        .expect("in time")
        .expect("the session binds over iroh");
    assert!(holds(&remote).await, "beta, over iroh");

    // Off: the iroh session is no one from the next call (and a new
    // handshake over iroh is refused); the local one is still beta.
    let ran = icanhaz(
        &daemon.unix,
        &["applications", "remote", "beta", "off"],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    assert!(!holds(&remote).await, "still beta over iroh after `off`");
    assert!(holds(&local).await, "the local session is untouched");
    daemon.child.kill().await.expect("stop icanhazd");
}

/// B7: any value of `capability configure` may be `name=@env:VAR` (from
/// the command's environment) or `name=-` (one line from stdin), so a
/// secret need not be on the command line, where the shell's history and
/// the process list keep it. Shown here with two plain fields, whose
/// values `capability settings` prints back, and a secret, which it never
/// prints; an unset variable is refused before the daemon is asked.
#[tokio::test(flavor = "multi_thread")]
async fn a_value_comes_from_the_environment_or_stdin() {
    use std::io::Write as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start(dir.path(), &[], &[]).await;
    let configure = |args: &[&str], env: &[(&str, &str)], stdin: &str| {
        let mut cmd = std::process::Command::new(env!("CARGO_BIN_EXE_icanhaz"));
        cmd.args(["capability", "configure", "inference", "spare"])
            .args(args)
            .arg("--daemon")
            .arg(&daemon.unix)
            .env_remove("ICANHAZ_ANTHROPIC_API_KEY")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().expect("icanhaz runs");
        child
            .stdin
            .take()
            .expect("piped")
            .write_all(stdin.as_bytes())
            .expect("write stdin");
        let out = child.wait_with_output().expect("icanhaz ends");
        (
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).to_string()
                + &String::from_utf8_lossy(&out.stderr),
        )
    };
    let (ok, said) = configure(
        &[
            "kind=openai",
            "models=@env:TEST_MODELS",
            "base_url=-",
            "api_key=@env:TEST_SECRET",
        ],
        &[
            ("TEST_MODELS", "model-from-the-environment"),
            ("TEST_SECRET", "sk-test-from-the-environment"),
        ],
        "http://127.0.0.1:7/from-stdin\r\n",
    );
    assert!(ok, "{said}");
    let mut seen = String::new();
    let ran = icanhaz(
        &daemon.unix,
        &["capability", "settings", "inference"],
        &mut seen,
    );
    assert!(ran.ok, "{}", ran.stderr);
    let spare: Vec<&str> = ran
        .stdout
        .lines()
        .filter(|l| l.starts_with("spare\t"))
        .collect();
    assert!(
        spare
            .iter()
            .any(|l| l.starts_with("spare\tmodels") && l.contains("model-from-the-environment")),
        "{}",
        ran.stdout
    );
    assert!(
        spare.iter().any(|l| l.starts_with("spare\tbase_url")
            && l.contains("http://127.0.0.1:7/from-stdin")
            && !l.contains('\r')),
        "{}",
        ran.stdout
    );
    assert!(!seen.contains("sk-test") && !said.contains("sk-test"));

    // Unset, or stdin already ended: refused, naming why, nothing set.
    let (ok, said) = configure(&["models=@env:TEST_UNSET"], &[], "");
    assert!(!ok && said.contains("TEST_UNSET"), "{said}");
    let (ok, said) = configure(&["models=-"], &[], "");
    assert!(!ok && said.contains("stdin"), "{said}");
    let ran = icanhaz(
        &daemon.unix,
        &["capability", "settings", "inference"],
        &mut seen,
    );
    assert!(
        ran.stdout.contains("model-from-the-environment"),
        "{}",
        ran.stdout
    );
    daemon.child.kill().await.expect("stop icanhazd");
}
