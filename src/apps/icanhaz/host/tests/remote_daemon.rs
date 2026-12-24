// SPDX-License-Identifier: AGPL-3.0-only
//! A remote daemon, over iroh (`docs/agent-2026-11-13/modes.md`, "A remote
//! daemon, over iroh"), between two real processes: `icanhazd` with iroh on
//! (its own data directory; no relays, so only the direct loopback address
//! is dialled), and the client in this test process. The design's "Proof":
//!
//! - the session binds and `held()` answers;
//! - a second peer with another key gets peer rights only, and its `prove`
//!   is refused;
//! - a proof captured on one connection does not bind another;
//! - a wrong node id is never connected to;
//! - an unapproved peer's `register` raises no prompt;
//! - the daemon stopped mid-call is `Unreachable`.
//!
//! Needs the shipped capability components built
//! (`src/apps/icanhaz/scripts/build-wasm.sh`), as the daemon serves them.
#![allow(clippy::panic, clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use bytes::Bytes;
use icanhaz_client::remote::{bind_endpoint, locator_identity, IrohClient};
use icanhaz_client::session::{Channel, PROVE_DOMAIN};
use icanhaz_client::{applications as apps, configuration, CallError, Client, FixedPin, Session};
use icanhaz_host::broker::client as broker;
use tokio::io::{AsyncBufReadExt as _, BufReader};

const DB_KEY: &str = "remote-daemon-test-key";
const DEADLINE: Duration = Duration::from_secs(10);

struct Daemon {
    child: tokio::process::Child,
    /// `iroh:<node id>?addr=127.0.0.1:<port>`.
    locator: String,
}

/// Start `icanhazd` in `dir` with iroh on, knowing `notes` by `key` (and
/// `others` by theirs), all allowed to bind over iroh, with consent
/// `consent`; read its locator over its Unix socket.
async fn start(dir: &Path, key: &ezcap::Keypair, consent: &str) -> Daemon {
    start_knowing(dir, key, &[], consent).await
}

async fn start_knowing(
    dir: &Path,
    key: &ezcap::Keypair,
    others: &[(&str, &ezcap::Keypair)],
    consent: &str,
) -> Daemon {
    start_with(dir, key, others, consent, false).await
}

/// [`start_knowing`]; with `with_parent`, the daemon exits when its stdin
/// closes (`ICANHAZ_EXIT_WITH_PARENT`), and the test holds its stdin.
async fn start_with(
    dir: &Path,
    key: &ezcap::Keypair,
    others: &[(&str, &ezcap::Keypair)],
    consent: &str,
    with_parent: bool,
) -> Daemon {
    let mut spec = format!("notes={},remote", key.public());
    for (name, key) in others {
        spec.push_str(&format!(",{name}={},remote", key.public()));
    }
    let mut cmd = tokio::process::Command::new(env!("CARGO_BIN_EXE_icanhazd"));
    // A provider configured in the shell running the tests is not theirs.
    for name in [
        "ICANHAZ_ANTHROPIC_API_KEY",
        "ICANHAZ_OPENAI_API_KEY",
        "ICANHAZ_OPENAI_BASE_URL",
    ] {
        cmd.env_remove(name);
    }
    cmd.env("ICANHAZ_DATA_DIR", dir)
        .env("ICANHAZ_WS_BIND", "none")
        .env("ICANHAZ_WT_BIND", "none")
        .env("ICANHAZ_IROH", "1")
        .env("ICANHAZ_BROWSERS", "0")
        .env("ICANHAZ_CONSENT", consent)
        .env("ICANHAZ_DB_KEY", DB_KEY)
        // Marked `remote`: an application may bind over iroh only when the
        // operator said so (host review of the iroh stream, item 2).
        .env("ICANHAZ_APPLICATION", spec)
        .env("HOME", dir)
        .env(
            "ICANHAZ_CAPABILITIES_DIR",
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../capabilities"),
        )
        .env(
            "ICANHAZ_EXIT_WITH_PARENT",
            if with_parent { "1" } else { "0" },
        )
        .stdin(if with_parent {
            Stdio::piped()
        } else {
            Stdio::null()
        })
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
    let unix = ready
        .split_whitespace()
        .find(|e| e.starts_with("unix:"))
        .expect("a unix: endpoint")
        .to_string();
    let operator = Client::mux(&unix).expect("url");
    let locator = Client::call(DEADLINE, broker::locator(&operator))
        .await
        .expect("the daemon's locator");
    // Its direct addresses, made loopback: the test dials 127.0.0.1 only
    // (no relays, no other interface).
    let (id, query) = locator.split_once('?').expect("direct addresses");
    let port = query
        .split('&')
        .filter_map(|kv| kv.strip_prefix("addr="))
        .filter_map(|a| a.parse::<std::net::SocketAddr>().ok())
        .find(std::net::SocketAddr::is_ipv4)
        .expect("an IPv4 address")
        .port();
    Daemon {
        child,
        locator: format!("{id}?addr=127.0.0.1:{port}"),
    }
}

async fn client(locator: &str, key: &ezcap::Keypair, session: Option<&str>) -> IrohClient {
    let endpoint = bind_endpoint(key, None).await.expect("an endpoint");
    let pin = locator_identity(locator).expect("a locator");
    IrohClient::new(
        endpoint,
        locator,
        session.map(|name| Session::new(name, key.clone(), FixedPin(pin))),
    )
    .expect("a client")
}

async fn held(client: &IrohClient) -> bool {
    matches!(Client::call(DEADLINE, apps::held(client)).await, Ok(Ok(_)))
}

#[tokio::test]
async fn a_remote_application_binds_over_iroh_and_a_peer_without_a_session_gains_nothing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("a key");
    // A second application, `other`, under its own key: the stranger below
    // has a name of its own, so a `hello` gets it a pending handshake.
    let other = ezcap::Keypair::generate().expect("a key");
    // Consent `deny`: anything that reached a prompt would be `user-rejected`.
    let daemon = start_knowing(dir.path(), &key, &[("other", &other)], "deny").await;

    // The session binds, and `held()` answers.
    let notes = client(&daemon.locator, &key, Some("notes")).await;
    Client::call(DEADLINE, notes.establish())
        .await
        .expect("the session binds over iroh");
    assert!(held(&notes).await, "an application there");

    // A second peer, another key: a peer's rights only.
    let stranger = client(&daemon.locator, &other, None).await;
    assert!(!held(&stranger).await, "no session, no holdings");
    let declared = Client::call(
        DEADLINE,
        configuration::declare(
            &stranger,
            &configuration::Declared {
                capability: "notes:x".to_string(),
                instance_noun: "configuration".to_string(),
                owner_prefix: "notes/x/".to_string(),
                single: true,
                fields: Vec::new(),
                description: None,
            },
        ),
    )
    .await
    .expect("reachable");
    assert!(
        declared.is_err(),
        "configuration refuses a peer: {declared:?}"
    );
    let pin = locator_identity(&daemon.locator).expect("a locator");
    let own = other.public();
    // Host review of the iroh stream, item 8: each new check, on its own.
    //
    // The peer is not the key it signs with. As first written the stranger
    // signed with its own key (refused at the signature, whatever the
    // peer); here it signs with the application's own key, on its own
    // connection, over its own channel: only "the peer must be the
    // application's key" can refuse it, and since item 6 that is checked
    // at `hello` (a peer is answered only for the application it is), with
    // `prove` checking it again.
    let nonce_a = [6u8; 32];
    let asked = Client::call(
        DEADLINE,
        apps::hello(&stranger, "notes", &Bytes::copy_from_slice(&nonce_a)),
    )
    .await
    .expect("reachable");
    assert!(
        matches!(asked, Err(icanhaz_client::broker::Denied::NotAuthorized)),
        "not `notes`'s key: refused at `hello`: {asked:?}"
    );
    assert!(!held(&stranger).await);
    // A proof made for another connection's channel. As first written the
    // replay went to a connection whose pending `hello` was used up (it
    // failed as `revoked`); here the stranger holds a pending `hello` of
    // its own (as `other`, its own name and key) and presents a proof right
    // in every respect but the channel: `iroh:<notes>><daemon>`, not its
    // own. Only the channel binding can refuse it.
    let hello = Client::call(
        DEADLINE,
        apps::hello(&stranger, "other", &Bytes::copy_from_slice(&nonce_a)),
    )
    .await
    .expect("reachable")
    .expect("answered: its own name, its own key");
    let elsewhere = other.sign_message(
        PROVE_DOMAIN,
        &[
            b"other",
            hello.nonce.as_ref(),
            &nonce_a,
            Channel::iroh(&key.public(), &pin).as_bytes(),
        ],
    );
    let replayed = Client::call(
        DEADLINE,
        apps::prove(&stranger, &Bytes::copy_from_slice(&elsewhere)),
    )
    .await
    .expect("reachable");
    assert!(
        replayed.is_err(),
        "another channel's proof binds nobody: {replayed:?}"
    );
    assert!(!held(&stranger).await);
    // The same, over its own channel, binds: it was the channel.
    icanhaz_client::session::session(&stranger, "other", &other, &pin, &Channel::iroh(&own, &pin))
        .await
        .expect("its own session binds");
    assert!(held(&stranger).await);

    // An unapproved peer's `register` raises no prompt (consent `deny`
    // would have answered `user-rejected`): it is refused before consent.
    let registered = Client::call(
        DEADLINE,
        apps::register(
            &stranger,
            "stranger",
            &other.public().to_string(),
            "let me in",
            &Bytes::from_static(&[1; 32]),
        ),
    )
    .await
    .expect("reachable");
    assert!(
        matches!(
            registered,
            Err(icanhaz_client::broker::Denied::NotAuthorized)
        ),
        "refused before any prompt: {registered:?}"
    );

    // A wrong node id at the daemon's address is never connected to: QUIC
    // proves the remote holds the key dialled.
    let elsewhere = ezcap::Keypair::generate().expect("a key").public();
    let (_, query) = daemon.locator.split_once('?').expect("direct addresses");
    let wrong = client(&format!("iroh:{elsewhere}?{query}"), &key, Some("notes")).await;
    let err = Client::call(DEADLINE, wrong.establish())
        .await
        .expect_err("not the daemon");
    assert!(matches!(err, CallError::Unreachable(_)), "{err}");
    assert_eq!(wrong.connections_opened(), 0, "no connection was made");

    // The application still holds its session.
    assert!(held(&notes).await);

    // The daemon stops mid-call: an `Unreachable` result within the
    // deadline (a long-poll is in flight).
    let mut child = daemon.child;
    let poll = tokio::spawn({
        let notes = notes.clone();
        async move { Client::call(DEADLINE, apps::changes(&notes, None, 5_000)).await }
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    child.kill().await.expect("kill");
    let t = std::time::Instant::now();
    let after = Client::call(Duration::from_secs(8), apps::held(&notes)).await;
    assert!(
        matches!(after, Err(CallError::Unreachable(_))),
        "unreachable, not a deadline: {after:?}"
    );
    assert!(t.elapsed() < Duration::from_secs(8));
    let _ = poll.await;
}

/// Host review of the iroh stream, item 5. A daemon (or what holds its
/// address) that completes QUIC and then refuses the session: the client
/// counts no connection (the mirror reconciles on that count), and does not
/// re-dial on the very next call; and a daemon cannot open streams towards
/// the client. As found, `opened` moved before the session bound, a refused
/// session was re-dialled by every call, and the client admitted 200
/// daemon-opened streams it never accepts.
#[tokio::test]
async fn a_refused_session_is_neither_counted_nor_redialled() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("a key");
    let daemon = start(dir.path(), &key, "deny").await;
    // Another key under the name: QUIC connects, `prove` is refused.
    let wrong = ezcap::Keypair::generate().expect("a key");
    let refused = client(&daemon.locator, &wrong, Some("notes")).await;
    let first = Client::call(DEADLINE, refused.establish())
        .await
        .expect_err("refused");
    assert!(matches!(first, CallError::Unreachable(_)), "{first}");
    assert_eq!(
        refused.connections_opened(),
        0,
        "no session, no connection counted"
    );
    let again = Client::call(DEADLINE, refused.establish())
        .await
        .expect_err("still refused");
    assert!(
        format!("{again}").contains("not dialled again"),
        "the next call fails without dialling: {again}"
    );
}

/// A daemon that stops (its parent gone: stdin closed) closes its iroh
/// endpoint on the way out, so a remote application learns at once, not at
/// its idle timeout (3 s).
#[tokio::test]
async fn a_daemon_that_stops_closes_its_iroh_connections_at_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("a key");
    let mut daemon = start_with(dir.path(), &key, &[], "deny", true).await;
    let notes = client(&daemon.locator, &key, Some("notes")).await;
    assert!(held(&notes).await, "bound");
    // A long-poll from the current cursor: it waits.
    let cursor = Client::call(DEADLINE, apps::changes(&notes, None, 0))
        .await
        .expect("reachable")
        .expect("a cursor")
        .cursor;
    let poll = tokio::spawn({
        let notes = notes.clone();
        async move { Client::call(DEADLINE, apps::changes(&notes, Some(cursor), 5_000)).await }
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    let t = std::time::Instant::now();
    drop(daemon.child.stdin.take());
    let ended = poll.await.expect("the poll's task");
    assert!(
        matches!(ended, Err(CallError::Unreachable(_))),
        "the poll ends unreachable: {ended:?}"
    );
    assert!(
        t.elapsed() < Duration::from_millis(1_500),
        "at once, not at the idle timeout: {:?}",
        t.elapsed()
    );
    let _ = daemon.child.wait().await;
}
