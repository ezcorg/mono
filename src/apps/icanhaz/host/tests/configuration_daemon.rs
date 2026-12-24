// SPDX-License-Identifier: AGPL-3.0-only
//! Host review, item 2, against a real daemon process: `icanhazd` started
//! by the test (its own data directory, a free WebSocket port, consent
//! `auto`), reached over its loopback WebSocket as any local process would,
//! and the `icanhaz` command line run against it. Every refused path the
//! configuration gate promises, tried:
//!
//! - a local process with no grant reads and writes nothing;
//! - a read grant cannot write;
//! - a grant for `inference` cannot touch `annotate`;
//! - a revoked grant stops working;
//! - an application reads its own declaration and not another's;
//! - the command line configures through a grant it asks for, and reads
//!   back with the private values left out.
//!
//! And (second host review, C6) a page, a WebSocket whose handshake
//! carries `Origin` on a daemon that lets browsers in, and an iroh peer,
//! dialled at the locator the daemon gives, are refused read and write,
//! however they hold a grant.
//!
//! Needs the shipped capability components built
//! (`src/apps/icanhaz/scripts/build-wasm.sh`), as the daemon serves them.
#![allow(clippy::panic, clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use icanhaz_host::broker::{client as broker, CapabilityKind, ConfigurationRequest};
use icanhaz_host::configuration_serve::bindings::ezco::ezcap::forms::{
    ActualInput, InputSchema, InputType, UserInput,
};
use icanhaz_host::configuration_serve::bindings::icanhaz::nocap::configuration::Declared;
use icanhaz_host::configuration_serve::bindings::icanhaz::nocap::configuration_editor as editor;
use icanhaz_host::configuration_serve::client as configuration;
use icanhaz_host::ws_client::MuxClient;
use tokio::io::{AsyncBufReadExt as _, BufReader};

const DB_KEY: &str = "configuration-daemon-test-key";

struct Daemon {
    child: tokio::process::Child,
    url: String,
    /// `unix:<data dir>/icanhazd.sock`.
    unix: String,
    identity: ezcap::PublicKey,
}

/// Start `icanhazd` in `dir`, knowing `applications` by their keys.
async fn start(dir: &Path, applications: &[(&str, &ezcap::Keypair)]) -> Daemon {
    start_with(dir, applications, &[]).await
}

/// [`start`], with `extra` set in the daemon's environment last.
async fn start_with(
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
    // A provider configured in the shell running the tests is not theirs.
    for name in [
        "ICANHAZ_ANTHROPIC_API_KEY",
        "ICANHAZ_OPENAI_API_KEY",
        "ICANHAZ_OPENAI_BASE_URL",
    ] {
        cmd.env_remove(name);
    }
    cmd.env("ICANHAZ_DATA_DIR", dir)
        .env("ICANHAZ_WS_BIND", "127.0.0.1:0")
        .env("ICANHAZ_WT_BIND", "none")
        .env("ICANHAZ_IROH", "0")
        .env("ICANHAZ_BROWSERS", "0")
        .env("ICANHAZ_CONSENT", "auto")
        .env("ICANHAZ_DB_KEY", DB_KEY)
        .env("ICANHAZ_PAIRINGS", dir.join("pairings.json"))
        .env("ICANHAZ_HOSTS", dir.join("hosts.json"))
        .env("HOME", dir)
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
    // The TCP endpoint, last (a Unix socket in the data directory is listed
    // before it).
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

/// The operator's connection: the daemon's `0600` Unix socket, from the
/// daemon's own uid (access round 3: only there, and in-process, is an
/// anonymous caller the operator).
async fn operator(d: &Daemon) -> MuxClient {
    MuxClient::connect(&d.unix)
        .await
        .expect("connect to the socket")
}

async fn connect(d: &Daemon) -> MuxClient {
    MuxClient::connect(&d.url).await.expect("connect")
}

fn text(name: &str, v: &str) -> UserInput {
    UserInput {
        name: name.to_string(),
        value: ActualInput::Str(v.to_string()),
    }
}

async fn grant(client: &MuxClient, capability: &str, write: bool) -> String {
    let want = CapabilityKind::Configuration(ConfigurationRequest {
        capability: capability.to_string(),
        write,
    });
    broker::request(client, &want, "test", None)
        .await
        .expect("invoke")
        .expect("granted (consent auto)")
        .token
}

/// The model annotate is configured with, read through a fresh read grant.
async fn annotate_model(client: &MuxClient) -> Option<String> {
    let read = grant(client, "annotate", false).await;
    let snapshot = editor::get(client, &read).await.unwrap().expect("read");
    snapshot
        .instances
        .iter()
        .flat_map(|i| i.values.iter())
        .find(|u| u.name == "model")
        .map(|u| format!("{:?}", u.value))
}

/// The command line, over `ws://` (a local program's rights).
fn cli(d: &Daemon, args: &[&str]) -> std::process::Output {
    std::process::Command::new(env!("CARGO_BIN_EXE_icanhaz"))
        .args(args)
        .arg("--daemon")
        .arg(&d.url)
        .output()
        .expect("icanhaz runs")
}

/// The command line as the operator: over the daemon's socket.
fn operator_cli(d: &Daemon, args: &[&str]) -> std::process::Output {
    std::process::Command::new(env!("CARGO_BIN_EXE_icanhaz"))
        .args(args)
        .arg("--daemon")
        .arg(&d.unix)
        .output()
        .expect("icanhaz runs")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_real_daemon_answers_configuration_only_to_sessions_and_grants() {
    let dir = tempfile::tempdir().expect("tempdir");
    let alpha = ezcap::Keypair::generate().expect("key");
    let beta = ezcap::Keypair::generate().expect("key");
    let mut daemon = start(dir.path(), &[("alpha", &alpha), ("beta", &beta)]).await;

    // A local process with no grant: nothing of annotate's, read or write,
    // and the editor wants a grant.
    let local = connect(&daemon).await;
    let read = configuration::configured(&local, "annotate/")
        .await
        .unwrap();
    assert!(
        matches!(&read, Err(e) if e.starts_with("not-authorized")),
        "{read:?}"
    );
    let write = configuration::configure(&local, "annotate", "default", &[text("model", "big")])
        .await
        .unwrap();
    assert!(write.is_err(), "{write:?}");
    let removed = configuration::unconfigure(&local, "annotate", "default")
        .await
        .unwrap();
    assert!(removed.is_err());
    assert!(editor::get(&local, "no-such-grant").await.unwrap().is_err());

    // The command line asks for a write grant and configures; a read shows
    // the model and leaves the goals out.
    let out = cli(
        &daemon,
        &[
            "capability",
            "configure",
            "annotate",
            "default",
            "model=small",
            "goals=mine-alone-3f9a",
        ],
    );
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let out = cli(&daemon, &["capability", "settings", "annotate"]);
    let shown = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(shown.contains("small"), "{shown}");
    assert!(
        !shown.contains("mine-alone"),
        "the goals are private: {shown}"
    );

    // A read grant cannot write.
    let read = grant(&local, "annotate", false).await;
    let refused = editor::set(&local, &read, "default", &[text("model", "big")])
        .await
        .unwrap();
    assert!(
        matches!(&refused, Err(e) if e.starts_with("not-authorized")),
        "{refused:?}"
    );
    assert!(editor::remove(&local, &read, "default")
        .await
        .unwrap()
        .is_err());

    // A grant for inference does not reach annotate: whatever it writes is
    // inference's, and annotate's model is unchanged.
    let before = annotate_model(&local).await;
    let inference = grant(&local, "inference", true).await;
    let _ = editor::set(&local, &inference, "default", &[text("model", "big")])
        .await
        .unwrap();
    let _ = editor::remove(&local, &inference, "default").await.unwrap();
    assert_eq!(annotate_model(&local).await, before);
    assert!(before.is_some_and(|m| m.contains("small")));

    // A revoked grant stops working.
    let write = grant(&local, "annotate", true).await;
    assert!(
        editor::set(&local, &write, "default", &[text("model", "medium")])
            .await
            .unwrap()
            .is_ok()
    );
    broker::revoke(&local, &write).await.expect("revoke");
    let after = editor::set(&local, &write, "default", &[text("model", "big")])
        .await
        .unwrap();
    assert!(after.is_err(), "{after:?}");

    // An application reads its own declaration and not another's.
    let a = connect(&daemon).await;
    icanhaz_host::applications::session(
        &a,
        "alpha",
        &alpha,
        &daemon.identity,
        &a.channel().await.expect("the socket"),
    )
    .await
    .expect("alpha's session");
    let b = connect(&daemon).await;
    icanhaz_host::applications::session(
        &b,
        "beta",
        &beta,
        &daemon.identity,
        &b.channel().await.expect("the socket"),
    )
    .await
    .expect("beta's session");
    let declared = Declared {
        capability: "alpha:settings".to_string(),
        instance_noun: "configuration".to_string(),
        owner_prefix: "alpha/settings/".to_string(),
        single: true,
        fields: vec![InputSchema {
            name: "token".to_string(),
            input_type: InputType::Secret,
            optional: true,
            default: None,
            description: None,
        }],
        description: None,
    };
    configuration::declare(&a, &declared)
        .await
        .unwrap()
        .expect("alpha declares");
    // A local process cannot declare at all.
    assert!(configuration::declare(&local, &declared)
        .await
        .unwrap()
        .is_err());
    let secret = UserInput {
        name: "token".to_string(),
        value: ActualInput::Secret("alpha-secret".to_string()),
    };
    configuration::configure(&a, "alpha:settings", "", &[secret])
        .await
        .unwrap()
        .expect("alpha configures its own");
    let own = configuration::configured(&a, "alpha/settings/")
        .await
        .unwrap()
        .expect("its own");
    assert!(
        format!("{own:?}").contains("alpha-secret"),
        "the consumer reads its secret"
    );
    for who in [&b, &local] {
        assert!(configuration::configured(who, "alpha/settings/")
            .await
            .unwrap()
            .is_err());
        assert!(configuration::configure(who, "alpha:settings", "", &[])
            .await
            .unwrap()
            .is_err());
        assert!(configuration::undeclare(who, "alpha:settings")
            .await
            .unwrap()
            .is_err());
    }
    // Nor does an application session reach the daemon's own.
    assert!(configuration::configured(&a, "annotate/")
        .await
        .unwrap()
        .is_err());

    daemon.child.kill().await.expect("stop icanhazd");
}

/// Second host review, C6: a page (an `Origin` in the WebSocket handshake,
/// on a daemon that lets browsers in, so the gate and not the handshake
/// refuses it) and an iroh peer (dialled at the daemon's own locator) are
/// each refused read and write, on the daemon's own declarations and on an
/// application's. A configuration grant a page or a peer obtained (consent
/// `auto` hands them out) does not open the application interface either.
#[tokio::test(flavor = "multi_thread")]
async fn a_page_and_a_peer_are_refused_by_a_real_daemon() {
    let dir = tempfile::tempdir().expect("tempdir");
    let alpha = ezcap::Keypair::generate().expect("key");
    let mut daemon = start_with(
        dir.path(),
        &[("alpha", &alpha)],
        &[("ICANHAZ_BROWSERS", "1"), ("ICANHAZ_IROH", "1")],
    )
    .await;
    // An application's declaration, for the second half.
    let a = connect(&daemon).await;
    icanhaz_host::applications::session(
        &a,
        "alpha",
        &alpha,
        &daemon.identity,
        &a.channel().await.expect("the socket"),
    )
    .await
    .expect("alpha's session");
    let declared = Declared {
        capability: "alpha:settings".to_string(),
        instance_noun: "configuration".to_string(),
        owner_prefix: "alpha/settings/".to_string(),
        single: true,
        fields: vec![InputSchema {
            name: "css".to_string(),
            input_type: InputType::Str,
            optional: true,
            default: None,
            description: None,
        }],
        description: None,
    };
    configuration::declare(&a, &declared)
        .await
        .unwrap()
        .expect("alpha declares");

    // The page.
    let page = MuxClient::as_page(&daemon.url, "https://evil.example").expect("url");
    let read = configuration::configured(&page, "annotate/")
        .await
        .expect("the page is served");
    assert!(matches!(&read, Err(e) if e.contains("pages")), "{read:?}");
    for (capability, prefix) in [
        ("annotate", "annotate/"),
        ("alpha:settings", "alpha/settings/"),
    ] {
        assert!(configuration::configured(&page, prefix)
            .await
            .unwrap()
            .is_err());
        assert!(
            configuration::configure(&page, capability, "default", &[text("css", "x")])
                .await
                .unwrap()
                .is_err()
        );
        assert!(configuration::unconfigure(&page, capability, "default")
            .await
            .unwrap()
            .is_err());
    }
    assert!(configuration::declare(&page, &declared)
        .await
        .unwrap()
        .is_err());
    // A grant the page holds (consent `auto` hands it one) opens only the
    // editor it names, never the application interface.
    let _held = grant(&page, "annotate", true).await;
    assert!(
        configuration::configure(&page, "annotate", "default", &[text("model", "x")])
            .await
            .unwrap()
            .is_err()
    );

    // The peer, dialled where the daemon says it is.
    let locator = broker::locator(&connect(&daemon).await)
        .await
        .expect("locator");
    let addr = icanhaz_host::remote::parse_locator(&locator).expect("a locator");
    let ep = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .bind()
        .await
        .expect("bind a peer endpoint");
    let conn = tokio::time::timeout(
        Duration::from_secs(30),
        ep.connect(addr, icanhaz_host::iroh::IROH_ALPN),
    )
    .await
    .expect("dialled in time")
    .expect("the daemon accepts the peer");
    let peer = icanhaz_client::remote::OnConnection(conn);
    let read = configuration::configured(&peer, "annotate/")
        .await
        .expect("the peer is served");
    assert!(matches!(&read, Err(e) if e.contains("peers")), "{read:?}");
    for (capability, prefix) in [
        ("annotate", "annotate/"),
        ("alpha:settings", "alpha/settings/"),
    ] {
        assert!(configuration::configured(&peer, prefix)
            .await
            .unwrap()
            .is_err());
        assert!(
            configuration::configure(&peer, capability, "default", &[text("css", "x")])
                .await
                .unwrap()
                .is_err()
        );
        assert!(configuration::unconfigure(&peer, capability, "default")
            .await
            .unwrap()
            .is_err());
    }
    assert!(configuration::declare(&peer, &declared)
        .await
        .unwrap()
        .is_err());

    daemon.child.kill().await.expect("stop icanhazd");
}

/// This machine's address on its outbound interface, if it has one that
/// is not loopback: the source address the kernel would pick for a packet
/// to a private-range address. A UDP "connect" sends nothing.
fn non_loopback_address() -> Option<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("10.255.255.255:9").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// Host review C5 (the maintainer's rule): the anonymous principal (no
/// origin, no peer key, no application session) is local only on a Unix
/// socket or from a loopback peer address. A daemon bound to a
/// non-loopback address refuses a remote anonymous caller on every
/// interface; it may still start the application handshake, and an
/// application session it establishes is served.
///
/// The daemon is bound to this machine's own non-loopback interface
/// address, and the client dials it there, so the daemon sees a
/// non-loopback peer address: the real accept path, not a constructed
/// context.
#[tokio::test(flavor = "multi_thread")]
async fn a_remote_anonymous_caller_is_refused_on_every_interface() {
    let Some(ip) = non_loopback_address() else {
        panic!("this test needs a non-loopback interface address");
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let alpha = ezcap::Keypair::generate().expect("key");
    let bind = std::net::SocketAddr::new(ip, 0).to_string();
    let mut daemon = start_with(
        dir.path(),
        &[("alpha", &alpha)],
        &[("ICANHAZ_WS_BIND", &bind)],
    )
    .await;
    assert!(daemon.url.contains(&ip.to_string()), "{}", daemon.url);

    let stranger = connect(&daemon).await;
    let call = Duration::from_secs(10);
    let granted = tokio::time::timeout(call, broker::granted(&stranger))
        .await
        .expect("answered");
    assert!(
        granted.is_err(),
        "broker.granted served a remote anonymous caller: {granted:?}"
    );
    let want = CapabilityKind::Configuration(ConfigurationRequest {
        capability: "annotate".to_string(),
        write: false,
    });
    let asked = tokio::time::timeout(call, broker::request(&stranger, &want, "r", None))
        .await
        .expect("answered");
    assert!(asked.is_err(), "broker.request served: {asked:?}");
    let listed = tokio::time::timeout(call, icanhaz_host::components::client::all(&stranger))
        .await
        .expect("answered");
    assert!(listed.is_err(), "components.all served: {listed:?}");
    let removed = tokio::time::timeout(
        call,
        icanhaz_host::components::client::remove(&stranger, "sha256:00"),
    )
    .await
    .expect("answered");
    assert!(removed.is_err(), "components.remove served: {removed:?}");
    let read = tokio::time::timeout(call, configuration::configured(&stranger, "annotate/"))
        .await
        .expect("answered");
    assert!(read.is_err(), "configuration served: {read:?}");

    // The application handshake is open to it, and the session it
    // establishes is served like any application's.
    let app = connect(&daemon).await;
    icanhaz_host::applications::session(
        &app,
        "alpha",
        &alpha,
        &daemon.identity,
        &app.channel().await.expect("the socket"),
    )
    .await
    .expect("alpha's session over a remote socket");
    let held = tokio::time::timeout(call, broker::granted(&app))
        .await
        .expect("answered");
    assert!(held.is_ok(), "the session is refused: {held:?}");

    daemon.child.kill().await.expect("stop icanhazd");
}

/// Component visibility against a real `icanhazd`, with the `icanhaz`
/// command line as the operator: what `capability add --visibility`
/// installs as is what is stored; a page (an `Origin` in the handshake)
/// and an iroh peer neither list nor get a private component, and are told
/// what they would be told of a hash the store does not hold; shared, both
/// see it; `capability visibility` sets it back.
#[tokio::test(flavor = "multi_thread")]
async fn a_private_component_is_hidden_from_a_page_and_a_peer() {
    use icanhaz_host::components::client as components;
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start_with(
        dir.path(),
        &[],
        &[("ICANHAZ_BROWSERS", "1"), ("ICANHAZ_IROH", "1")],
    )
    .await;
    let fixture = |name: &str| {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("fixtures")
            .join(name)
            .display()
            .to_string()
    };
    // Installed by the command line: private unless it says otherwise.
    let added = |path: String, visibility: Option<&str>| {
        let mut args = vec!["capability".to_string(), "add".to_string(), path];
        if let Some(v) = visibility {
            args.extend(["--visibility".to_string(), v.to_string()]);
        }
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = operator_cli(&daemon, &args);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    let private = added(fixture("greeter.wasm"), None);
    let shared = added(fixture("oracle.wasm"), Some("shared"));
    let shown = |hash: &str| {
        let out = operator_cli(&daemon, &["capability", "visibility", hash]);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    assert_eq!(shown(&private), format!("{private}\tprivate"));
    assert_eq!(shown(&shared), format!("{shared}\tshared"));

    let absent = "sha256:0000000000000000000000000000000000000000000000000000000000000000";
    let page = MuxClient::as_page(&daemon.url, "https://notes.example.com").expect("url");
    let locator = broker::locator(&connect(&daemon).await)
        .await
        .expect("locator");
    let ep = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .bind()
        .await
        .expect("bind a peer endpoint");
    let conn = tokio::time::timeout(
        Duration::from_secs(30),
        ep.connect(
            icanhaz_host::remote::parse_locator(&locator).expect("a locator"),
            icanhaz_host::iroh::IROH_ALPN,
        ),
    )
    .await
    .expect("dialled in time")
    .expect("the daemon accepts the peer");
    let peer = icanhaz_client::remote::OnConnection(conn);

    macro_rules! sees {
        ($client:expr, $who:literal) => {{
            let all = components::all($client).await.expect("all");
            assert!(
                !all.iter().any(|c| c.hash == private),
                "{} lists the private one",
                $who
            );
            assert!(
                all.iter().any(|c| c.hash == shared),
                "{} misses the shared one",
                $who
            );
            assert!(
                components::get($client, &shared).await.unwrap().is_ok(),
                $who
            );
            let hidden = components::get($client, &private)
                .await
                .unwrap()
                .unwrap_err();
            let none = components::get($client, absent).await.unwrap().unwrap_err();
            assert_eq!(
                hidden.replace(&private, "H"),
                none.replace(absent, "H"),
                $who
            );
            assert!(
                components::get_visibility($client, &private)
                    .await
                    .unwrap()
                    .is_err(),
                $who
            );
        }};
    }
    sees!(&page, "the page");
    sees!(&peer, "the peer");

    // The operator makes the shared one private again: the next call sees it.
    let out = operator_cli(&daemon, &["capability", "visibility", &shared, "private"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let all = components::all(&page).await.expect("all");
    assert!(
        !all.iter().any(|c| c.hash == shared),
        "made private, still listed"
    );
    assert!(components::get(&peer, &shared).await.unwrap().is_err());

    daemon.child.kill().await.expect("stop icanhazd");
}

/// Access round 3, E3 with E8 (the operator's decision): operator rights
/// exist only in-process and on the daemon's Unix socket from its own uid.
/// An anonymous caller on loopback TCP (another account on the machine,
/// anything forwarded into loopback) gets no more than a page: only shared
/// components, no `remove`/`publish`/`unpublish`/`set-visibility`, and not
/// the operator's grants. The operator, on the socket, has all of it; the
/// `icanhaz` command line goes to the socket by default.
#[tokio::test(flavor = "multi_thread")]
async fn a_loopback_caller_is_not_the_operator() {
    use icanhaz_host::components::client as components;
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start(dir.path(), &[]).await;
    let greeter =
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/greeter.wasm"))
            .expect("greeter");
    let op = operator(&daemon).await;
    let hash = components::add(&op, &greeter.into(), None)
        .await
        .unwrap()
        .expect("the operator adds")
        .hash;
    // The operator holds a grant; the loopback caller must not see it.
    let mine = grant(&op, "annotate", false).await;

    let loopback = connect(&daemon).await;
    let all = components::all(&loopback).await.expect("all");
    assert!(
        !all.iter().any(|c| c.hash == hash),
        "a loopback caller lists a private component"
    );
    assert!(
        components::get(&loopback, &hash).await.unwrap().is_err(),
        "and downloads it"
    );
    assert!(
        components::remove(&loopback, &hash).await.unwrap().is_err(),
        "and removes it"
    );
    assert!(
        components::publish(&loopback, &hash, "x:1")
            .await
            .unwrap()
            .is_err(),
        "and publishes it"
    );
    assert!(
        components::unpublish(&loopback, "x:1")
            .await
            .unwrap()
            .is_err(),
        "and unpublishes"
    );
    let write = grant(&loopback, "components", true).await;
    let shared =
        components::set_visibility(&loopback, &write, &hash, components::Visibility::Shared)
            .await
            .unwrap();
    assert!(shared.is_err(), "a loopback caller sets visibility");
    let theirs = broker::granted(&loopback).await.expect("granted");
    assert!(
        !theirs.iter().any(|g| g.id == mine),
        "a loopback caller lists the operator's grants"
    );

    // The operator, on the socket, sees and does all of it.
    let all = components::all(&op).await.expect("all");
    assert!(all.iter().any(|c| c.hash == hash));
    assert!(broker::granted(&op)
        .await
        .expect("granted")
        .iter()
        .any(|g| g.id == mine));
    // The command line goes to the socket by default.
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_icanhaz"))
        .args(["capability", "list"])
        .env("ICANHAZ_DATA_DIR", dir.path())
        .env_remove("ICANHAZ_WS")
        .output()
        .expect("icanhaz runs");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        String::from_utf8_lossy(&out.stdout).contains(&hash),
        "the CLI is the operator by default"
    );
    // Over ws:// it has a loopback caller's rights, and says to use the socket.
    let out = cli(&daemon, &["capability", "visibility", &hash, "shared"]);
    assert!(!out.status.success());
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("socket"),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(components::remove(&op, &hash).await.unwrap().is_ok());

    daemon.child.kill().await.expect("stop icanhazd");
}

/// Access round 3, E8: the Unix socket's peer is checked. Another account
/// on the socket (possible only if the operator loosened its mode, which
/// this test does) is not the operator, and since mission 11 (E(a)) not
/// "a local program" either: a stranger, with the application handshake
/// and nothing else, so it lists no component at all, shared or private.
/// And the client checks whose socket it dials: by
/// default (the data directory's socket) one served by another uid is
/// refused before anything is sent; named explicitly, it is dialled.
///
/// Acting as another account needs root (`setpriv`); run as anyone else,
/// the test says so and checks only the operator's side.
#[tokio::test(flavor = "multi_thread")]
async fn the_sockets_peer_and_owner_are_checked() {
    use icanhaz_host::components::client as components;
    use std::os::unix::fs::PermissionsExt as _;
    // Under /tmp itself: the other account must reach the socket's
    // directory (a nix shell's own TMPDIR is 0700).
    let dir = tempfile::tempdir_in("/tmp").expect("tempdir");
    let mut daemon = start(dir.path(), &[]).await;
    let greeter =
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/greeter.wasm"))
            .expect("greeter");
    let op = operator(&daemon).await;
    let hash = components::add(&op, &greeter.into(), None)
        .await
        .unwrap()
        .expect("the operator adds")
        .hash;
    assert!(components::all(&op)
        .await
        .unwrap()
        .iter()
        .any(|c| c.hash == hash));
    let uid = std::process::Command::new("id")
        .arg("-u")
        .output()
        .expect("id runs");
    let root = String::from_utf8_lossy(&uid.stdout).trim() == "0";
    root_test("the_sockets_peer_and_owner_are_checked", root);
    if !root {
        eprintln!("not root: another account's side of the socket is not tried");
        daemon.child.kill().await.expect("stop icanhazd");
        return;
    }
    // The operator loosens the socket (and its directory) for everyone.
    let socket = daemon
        .unix
        .strip_prefix("unix:")
        .expect("unix:")
        .to_string();
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o666)).unwrap();
    let as_nobody = |args: &[&str], data_dir: bool| {
        let mut cmd = std::process::Command::new("setpriv");
        cmd.args([
            "--reuid=65534",
            "--regid=65534",
            "--clear-groups",
            env!("CARGO_BIN_EXE_icanhaz"),
        ])
        .args(args)
        .env_remove("ICANHAZ_WS")
        .env("HOME", "/");
        if data_dir {
            cmd.env("ICANHAZ_DATA_DIR", dir.path());
        }
        cmd.output().expect("setpriv runs")
    };
    // Named explicitly, the other account dials the socket and is
    // connected, but as a stranger: the component store answers it
    // nothing (the call is reset unanswered, as a remote anonymous
    // caller's is).
    let out = as_nobody(&["capability", "list", "--daemon", &daemon.unix], false);
    assert!(
        !out.status.success(),
        "another uid on the socket listed components: {}",
        String::from_utf8_lossy(&out.stdout)
    );
    assert!(
        !String::from_utf8_lossy(&out.stdout).contains(&hash),
        "another uid on the socket is the operator"
    );
    // Nor does it reach the operator interface (mission 7, item 3).
    let out = as_nobody(&["grants", "list", "--daemon", &daemon.unix], false);
    assert!(
        !out.status.success(),
        "another uid lists the operator's grants: {}",
        String::from_utf8_lossy(&out.stdout)
    );
    // The same account over the TCP port, with the same program: its
    // socket is not this user's, so it is the same stranger there (before
    // mission 11 it was "a local program" and listed shared components).
    // Where the kernel keeps a record of that, which is Linux.
    if cfg!(target_os = "linux") {
        let out = as_nobody(&["capability", "list", "--daemon", &daemon.url], false);
        assert!(
            !out.status.success(),
            "another uid on the TCP port listed components: {}",
            String::from_utf8_lossy(&out.stdout)
        );
    }
    // While this user's command line on that port still does.
    let mine = cli(&daemon, &["capability", "list"]);
    assert!(
        mine.status.success(),
        "{}",
        String::from_utf8_lossy(&mine.stderr)
    );
    // By default, a socket another uid serves is refused before anything
    // is sent.
    let out = as_nobody(&["capability", "list"], true);
    assert!(!out.status.success());
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("not this user"),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    daemon.child.kill().await.expect("stop icanhazd");
}

/// Access round 3, E5: off loopback, an `Origin` header alone is not
/// identity. A network client on a daemon bound to a non-loopback address
/// and serving browsers could claim an approved origin and get a page's
/// surface under its name. Such a handshake is refused outright.
#[tokio::test(flavor = "multi_thread")]
async fn an_origin_claimed_from_another_machine_is_refused() {
    let Some(ip) = non_loopback_address() else {
        panic!("this test needs a non-loopback interface address");
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let bind = std::net::SocketAddr::new(ip, 0).to_string();
    let mut daemon = start_with(
        dir.path(),
        &[],
        &[("ICANHAZ_WS_BIND", &bind), ("ICANHAZ_BROWSERS", "1")],
    )
    .await;
    let page = MuxClient::as_page(&daemon.url, "https://notes.example.com").expect("url");
    let call = Duration::from_secs(10);
    let granted = tokio::time::timeout(call, broker::granted(&page))
        .await
        .expect("answered");
    assert!(
        granted.is_err(),
        "an origin claimed from another machine was served: {granted:?}"
    );
    let want = CapabilityKind::Configuration(ConfigurationRequest {
        capability: "annotate".to_string(),
        write: false,
    });
    let asked = tokio::time::timeout(call, broker::request(&page, &want, "r", None))
        .await
        .expect("answered");
    assert!(asked.is_err(), "and could ask for grants: {asked:?}");
    daemon.child.kill().await.expect("stop icanhazd");
}

/// Access round 3, E11: a remote anonymous caller's refused invocations
/// cost the daemon a little each (an id remembered, an end frame queued),
/// so a socket that keeps sending them is closed after a few, rather than
/// growing both without bound. Driven with raw frames, as such a client
/// would send them.
#[tokio::test(flavor = "multi_thread")]
async fn a_socket_that_keeps_being_refused_is_closed() {
    use futures::{SinkExt as _, StreamExt as _};
    let Some(ip) = non_loopback_address() else {
        panic!("this test needs a non-loopback interface address");
    };
    let dir = tempfile::tempdir().expect("tempdir");
    let bind = std::net::SocketAddr::new(ip, 0).to_string();
    let mut daemon = start_with(dir.path(), &[], &[("ICANHAZ_WS_BIND", &bind)]).await;
    let addr = daemon.url.trim_start_matches("ws://").to_string();
    let tcp = tokio::net::TcpStream::connect(&addr).await.expect("dial");
    let (mut ws, _) = tokio_websockets::ClientBuilder::new()
        .uri(&daemon.url)
        .expect("uri")
        .connect_on(tcp)
        .await
        .expect("the upgrade");
    // `broker.granted`'s invocation header: version 0, then the instance
    // and function names, each length-prefixed.
    let mut header = vec![0u8];
    for name in ["icanhaz:nocap/broker@0.1.0", "granted"] {
        header.push(u8::try_from(name.len()).expect("short"));
        header.extend_from_slice(name.as_bytes());
    }
    let mut closed = false;
    for id in 1u32..=1000 {
        let mut frame = id.to_le_bytes().to_vec();
        frame.push(0); // data
        frame.extend_from_slice(&header);
        if ws
            .send(tokio_websockets::Message::binary(frame))
            .await
            .is_err()
        {
            closed = true;
            break;
        }
    }
    // Whatever was queued drains; then the daemon has closed the socket.
    if !closed {
        let ended = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(msg) = ws.next().await {
                match msg {
                    Ok(m) if m.is_close() => return true,
                    Ok(_) => continue,
                    Err(_) => return true,
                }
            }
            true
        })
        .await;
        closed = matches!(ended, Ok(true));
    }
    assert!(
        closed,
        "a thousand refused invocations and the socket is still open"
    );
    daemon.child.kill().await.expect("stop icanhazd");
}

/// B1's round trip, as the gate runs it (critique of B 7): a value of
/// three lines given with `@file:` reaches a real daemon and comes back
/// out of `settings --field` byte for byte, its last newline included.
#[tokio::test(flavor = "multi_thread")]
async fn a_multi_line_value_round_trips_through_the_command_line() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), &[]).await;
    let three = "clickbait: promises more\nnourishing: worth it\nrage: angers on purpose\n";
    let file = dir.path().join("labels.txt");
    std::fs::write(&file, three).expect("written");
    let given = format!("labels=@file:{}", file.display());
    // A policy over these three: the default one names `addictive`, and a
    // rubric that does not parse is refused at saving (U4).
    let policy = "policy=worth-it: nourishing >= 800";
    let out = cli(
        &daemon,
        &[
            "capability",
            "configure",
            "annotate",
            "default",
            &given,
            policy,
        ],
    );
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let out = cli(
        &daemon,
        &["capability", "settings", "annotate", "--field", "labels"],
    );
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(out.stdout, three.as_bytes());
}

/// Host B 9: `settings --field` names the instance by the last dot (an
/// instance name may hold dots), refuses a bare field among several
/// instances by naming them, and says a private value is private.
#[tokio::test(flavor = "multi_thread")]
async fn settings_field_names_instances_and_private_values() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), &[]).await;
    let ok = |out: std::process::Output| {
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        out
    };
    for instance in ["local", "box.lan"] {
        ok(cli(
            &daemon,
            &[
                "capability",
                "configure",
                "inference",
                instance,
                "kind=echo",
                "models=echo",
            ],
        ));
    }
    let out = ok(cli(
        &daemon,
        &[
            "capability",
            "settings",
            "inference",
            "--field",
            "box.lan.kind",
        ],
    ));
    assert_eq!(out.stdout, b"echo");
    let out = cli(
        &daemon,
        &["capability", "settings", "inference", "--field", "kind"],
    );
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(
        !out.status.success() && err.contains("several instances") && err.contains("box.lan"),
        "{err}"
    );
    ok(cli(
        &daemon,
        &[
            "capability",
            "configure",
            "annotate",
            "default",
            "goals=to read less",
        ],
    ));
    let out = cli(
        &daemon,
        &["capability", "settings", "annotate", "--field", "policy"],
    );
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(!out.status.success() && err.contains("private"), "{err}");
}

/// A local stand-in for Anthropic's `GET /v1/models`: no key (an empty
/// `x-api-key`) and the key `refused-key` get a 401; `listed-key` gets one
/// page in the real answer's shape (2026-11-18: `display_name`,
/// `created_at`, `lifecycle`), one model deprecated. Its base URL.
async fn models_endpoint() -> String {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a free port");
    let base = format!("http://{}", listener.local_addr().expect("bound"));
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if socket.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
                let (status, body) = if head.contains("x-api-key: listed-key") {
                    (
                        200,
                        r#"{"data":[{"type":"model","id":"claude-opus-4-6","display_name":"Claude Opus 4.6","created_at":"2026-02-05T00:00:00Z","lifecycle":"active"},{"type":"model","id":"claude-sonnet-4-5-20250929","display_name":"Claude Sonnet 4.5","created_at":"2025-09-29T00:00:00Z","lifecycle":"deprecated"}],"has_more":false,"first_id":"claude-opus-4-6","last_id":"claude-sonnet-4-5-20250929"}"#,
                    )
                } else {
                    (
                        401,
                        r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#,
                    )
                };
                let response = format!(
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
            });
        }
    });
    base
}

/// U2 (m93 H10): `icanhaz capability models` says, from the daemon's own
/// error, why a backend lists nothing: no key stored, the key refused, no
/// such backend (one not saved yet). A listing prints ids alone, and with
/// `--long` a deprecated model's id, a tab and `deprecated`.
#[tokio::test(flavor = "multi_thread")]
async fn the_command_line_lists_models_and_says_why_it_cannot() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), &[]).await;
    let base = models_endpoint().await;
    for (name, key) in [
        ("keyless", None),
        ("refused", Some("refused-key")),
        ("listed", Some("listed-key")),
    ] {
        let base_url = format!("base_url={base}");
        let mut args = vec![
            "capability",
            "configure",
            "inference",
            name,
            "kind=anthropic",
            &base_url,
            "models=claude-opus-4-6",
        ];
        let api_key = key.map(|k| format!("api_key={k}"));
        if let Some(api_key) = &api_key {
            args.push(api_key);
        }
        let out = cli(&daemon, &args);
        assert!(
            out.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    let said = |backend: &str| {
        let out = operator_cli(&daemon, &["capability", "models", backend]);
        assert!(!out.status.success(), "{backend} listed models");
        String::from_utf8_lossy(&out.stderr).into_owned()
    };
    let keyless = said("keyless");
    assert!(keyless.contains("this backend has no API key"), "{keyless}");
    let refused = said("refused");
    assert!(
        refused.contains("the provider refused the key"),
        "{refused}"
    );
    let draft = said("draft");
    assert!(
        draft.contains("there is no inference backend `draft`: save the backend first"),
        "{draft}"
    );

    let out = operator_cli(&daemon, &["capability", "models", "listed"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "claude-opus-4-6\nclaude-sonnet-4-5-20250929\n"
    );
    let out = operator_cli(&daemon, &["capability", "models", "--long", "listed"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "claude-opus-4-6\nclaude-sonnet-4-5-20250929\tdeprecated\n"
    );
}

/// U4 (a): the command line shows the rubric parser's own line when a
/// save would store a rubric that does not parse, and nothing is stored:
/// three labels with the default policy, which names a fourth.
#[tokio::test(flavor = "multi_thread")]
async fn the_command_line_shows_why_a_rubric_is_refused() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = start(dir.path(), &[]).await;
    let three = "clickbait: promises more\nnourishing: worth it\nrage: angers on purpose\n";
    let file = dir.path().join("labels.txt");
    std::fs::write(&file, three).expect("written");
    let given = format!("labels=@file:{}", file.display());
    let out = cli(
        &daemon,
        &["capability", "configure", "annotate", "default", &given],
    );
    assert!(!out.status.success(), "a rubric that does not parse saved");
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(
        said.contains("policy, line 2: the label is not one of the declared labels"),
        "{said}"
    );
    let out = cli(
        &daemon,
        &["capability", "settings", "annotate", "--field", "labels"],
    );
    let shown = String::from_utf8_lossy(&out.stdout);
    assert!(
        !shown.contains("rage"),
        "the refused labels were stored: {shown}"
    );
}

// ==============================================================================
// Another account on the loopback listener (mission 11, item E(a))
// ==============================================================================
//
// The daemon's TCP port is open to every account on the machine. These
// tests ask, as another account would, for the two things the review found
// it could have: an application's name, and an approved page's standing.

/// Record whether a test that acts as another account did. That needs
/// root, and without it the test asserts nothing about the other account:
/// a green run as an ordinary user must not read as fault (a)'s regression
/// tests passing. So each says `ran` or `skipped` on stderr and in the file
/// the gate names (`ICANHAZ_ROOT_TESTS_REPORT`), and
/// `src/scripts/check-icanhaz.sh` prints the two counts.
fn root_test(test: &str, ran: bool) {
    use std::io::Write as _;
    let word = if ran { "ran" } else { "skipped" };
    eprintln!("ROOT_TESTS {word}: {test}");
    let Ok(path) = std::env::var("ICANHAZ_ROOT_TESTS_REPORT") else {
        return;
    };
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path);
    if let Ok(mut file) = file {
        // One short line a write: whole even when tests append at once.
        let _ = writeln!(file, "{word} {test}");
    }
}

/// Run `work` as **a caller the kernel does not give to this user**: on a
/// thread of its own whose filesystem uid is another account's (65534) for
/// as long as it lives, with a runtime of its own, so every socket `work`
/// makes is created under that uid. The kernel records a socket's owner
/// from its creator's fsuid, so `/proc/net/tcp` names 65534 for these
/// sockets exactly as it does for a process of that account
/// (`docs/agent-2026-11-13/loopback.md`, "What is real"). Nothing else
/// about the thread changes, which is the point: the daemon must tell the
/// two apart by the socket alone.
///
/// Changing the fsuid needs root. Run as anyone else this returns `None`
/// and the caller says what it did not try; either way [`root_test`]
/// records which it was, under the test's name.
#[cfg(target_os = "linux")]
async fn as_another_account<T, F, Fut>(test: &str, work: F) -> Option<T>
where
    T: Send + 'static,
    F: FnOnce() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = T>,
{
    const NOBODY: libc::uid_t = 65534;
    // SAFETY: `geteuid` reads this process's credentials and cannot fail.
    let root = unsafe { libc::geteuid() } == 0;
    root_test(test, root);
    if !root {
        return None;
    }
    // A thread of its own, not one of the runtime's: it ends with `work`,
    // so nothing else ever runs under the other account's fsuid.
    let (done, result) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        // SAFETY: `setfsuid` changes only the calling thread's filesystem
        // uid; it touches no memory. It reports the previous value, so the
        // second call says whether the first took.
        let took = unsafe {
            libc::setfsuid(NOBODY);
            libc::setfsuid(NOBODY)
        };
        assert_eq!(
            u32::try_from(took).ok(),
            Some(NOBODY),
            "the fsuid did not change"
        );
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("a runtime for the other account's thread");
        // The receiver is only gone if the test already failed.
        let _ = done.send(runtime.block_on(work()));
    });
    // `None` here would be the thread panicking: let the test say so.
    Some(result.await.expect("the other account's thread ran"))
}

/// Fault (a), without an `Origin`: another account dialled the port and
/// called `applications.register` with a free name and its own key. The
/// daemon asked the person (here consent is `auto`, standing in for a
/// person who approves a name they cannot check) and that account was the
/// application. It also asked for grants as "a local program". Neither may
/// reach consent: nothing is registered, nothing issued. What it keeps is
/// what a caller from another machine has: the handshake, for an
/// application the user already knows.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn another_account_on_loopback_tcp_registers_and_is_granted_nothing() {
    use icanhaz_host::operator::client as operator;
    let dir = tempfile::tempdir().expect("tempdir");
    let alpha = ezcap::Keypair::generate().expect("key");
    let mut daemon = start(dir.path(), &[("alpha", &alpha)]).await;
    let call = Duration::from_secs(30);

    let squatter = ezcap::Keypair::generate().expect("key");
    let squatter_key = squatter.public().to_string();
    // This user's own program on the port, first, and whoever runs the
    // test: "a local program", as it was. The fix refuses nobody it
    // should not, and the harness below is one that works.
    let local = connect(&daemon).await;
    let mine = icanhaz_client::applications::register(
        &local,
        "this-users",
        &squatter.public().to_string(),
        "sync notes",
        &bytes::Bytes::from_static(&[7; 32]),
    )
    .await
    .expect("invoke");
    assert!(mine.is_ok(), "this user's program registers: {mine:?}");

    let url = daemon.url.clone();
    let identity = daemon.identity;
    let known = alpha.clone();
    let tried = as_another_account(
        "another_account_on_loopback_tcp_registers_and_is_granted_nothing",
        move || async move {
            let client = MuxClient::connect(&url).await.expect("the port accepts");
            let registered = tokio::time::timeout(
                call,
                icanhaz_client::applications::register(
                    &client,
                    "notes",
                    &squatter_key,
                    "sync notes",
                    &bytes::Bytes::from_static(&[7; 32]),
                ),
            )
            .await
            .expect("answered");
            let want = CapabilityKind::Configuration(ConfigurationRequest {
                capability: "annotate".to_string(),
                write: false,
            });
            let asked = tokio::time::timeout(call, broker::request(&client, &want, "r", None))
                .await
                .expect("answered");
            // The handshake, on a fresh socket (the daemon may have closed the
            // first for what it refused): `alpha` is known to the daemon, and
            // whoever holds its key is `alpha` from anywhere.
            let client = MuxClient::connect(&url).await.expect("the port accepts");
            let channel = client.channel().await.expect("the socket");
            let session = tokio::time::timeout(
                call,
                icanhaz_host::applications::session(&client, "alpha", &known, &identity, &channel),
            )
            .await
            .expect("answered");
            // How each call ended: served, denied by a handler, or (what
            // a stranger's must be) reset unanswered at the socket. The
            // errors as `{:?}`: their text alone leaves the cause out.
            (
                format!("{registered:?}"),
                matches!(registered, Ok(Ok(_))),
                format!("{asked:?}"),
                matches!(asked, Ok(Ok(_))),
                session.map_err(|e| format!("{e:#}")),
                registered.as_ref().err().map(|e| format!("{e:?}")),
                asked.as_ref().err().map(|e| format!("{e:?}")),
            )
        },
    )
    .await;
    let Some((registered, was_registered, asked, was_granted, session, register_reset, ask_reset)) =
        tried
    else {
        eprintln!("not root: another account's side of the port is not tried");
        daemon.child.kill().await.expect("stop icanhazd");
        return;
    };
    assert!(
        !was_registered,
        "another account registered an application: {registered}"
    );
    assert!(!was_granted, "another account was granted: {asked}");
    // The refusal is the stranger's: each call reset at its first frame,
    // not denied by a handler that ran, and not some other failure.
    for (what, how) in [("register", &register_reset), ("request", &ask_reset)] {
        assert!(
            how.as_deref().is_some_and(|e| e.contains("reset")),
            "{what} was not reset unanswered: {how:?} ({registered}; {asked})"
        );
    }
    let op = operator(&daemon).await;
    let apps = operator::applications(&op)
        .await
        .expect("invoke")
        .expect("the operator lists");
    assert!(
        apps.iter().all(|a| a.name != "notes"),
        "the daemon holds the other account's registration: {:?}",
        apps.iter().map(|a| &a.name).collect::<Vec<_>>()
    );
    let grants = operator::grants(&op)
        .await
        .expect("invoke")
        .expect("the operator lists");
    assert!(grants.is_empty(), "something was issued: {}", grants.len());
    assert_eq!(
        session,
        Ok(()),
        "an application the user knows proves its key from anywhere"
    );

    daemon.child.kill().await.expect("stop icanhazd");
}

/// Fault (a), with an `Origin`: another account dialled the port, sent a
/// page's origin in the handshake and was that page (the client crate
/// ships the header as `MuxClient::as_page`). An origin's name said by a
/// socket this user does not own is not identity: the socket is closed
/// unanswered, as one from another machine is (E5). The same origin from
/// this user's browser is served as before.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn an_origin_claimed_by_another_account_is_refused() {
    use icanhaz_host::operator::client as operator;
    const ORIGIN: &str = "https://notes.example.com";
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start_with(dir.path(), &[], &[("ICANHAZ_BROWSERS", "1")]).await;
    let call = Duration::from_secs(30);
    let want = || {
        CapabilityKind::Configuration(ConfigurationRequest {
            capability: "annotate".to_string(),
            write: false,
        })
    };

    // The origin from this user's own socket, first, and whoever runs the
    // test: a page, as before, and granted (consent is `auto`).
    let page = MuxClient::as_page(&daemon.url, ORIGIN).expect("url");
    let mine = tokio::time::timeout(call, broker::request(&page, &want(), "r", None))
        .await
        .expect("answered")
        .expect("invoke");
    assert!(mine.is_ok(), "this user's page is served: {mine:?}");

    let url = daemon.url.clone();
    let tried = as_another_account(
        "an_origin_claimed_by_another_account_is_refused",
        move || async move {
            let page = MuxClient::as_page(&url, ORIGIN).expect("url");
            let asked = tokio::time::timeout(call, broker::request(&page, &want(), "r", None))
                .await
                .expect("answered");
            let listed = tokio::time::timeout(call, broker::granted(&page))
                .await
                .expect("answered");
            (
                format!("{asked:?}"),
                matches!(asked, Ok(Ok(_))),
                listed.is_ok(),
                // Not denied by a handler: nothing was served on the socket.
                asked.is_err() && listed.is_err(),
            )
        },
    )
    .await;
    let Some((asked, was_granted, was_served, closed)) = tried else {
        eprintln!("not root: another account's side of the port is not tried");
        daemon.child.kill().await.expect("stop icanhazd");
        return;
    };
    assert!(
        !was_granted,
        "another account was granted as the page: {asked}"
    );
    assert!(!was_served, "another account was served as the page");
    assert!(
        closed,
        "the socket was not closed unanswered (a handler ran and denied): {asked}"
    );
    let op = operator(&daemon).await;
    let grants = operator::grants(&op)
        .await
        .expect("invoke")
        .expect("the operator lists");
    assert_eq!(
        grants.len(),
        1,
        "more than this user's own page's grant is held under the page's name: {:?}",
        grants.iter().map(|g| &g.holder).collect::<Vec<_>>()
    );

    daemon.child.kill().await.expect("stop icanhazd");
}

/// E(a) on the WebTransport port: the same rule as on the WebSocket's. A
/// session from a socket this user made is served as before (a page with
/// an `Origin`, a local program without); one from another account's
/// socket is refused whatever it says, since there is no application
/// handshake here to leave it. The daemon learns whose the session is from
/// the UDP socket bound to the peer's port (`/proc/net/udp`).
///
/// The client is the `wtransport` crate's, pinning the daemon's
/// certificate by its hash as a page does; a browser's QUIC stack is not
/// driven here.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn webtransport_serves_this_users_socket_and_not_another_accounts() {
    const ORIGIN: &str = "https://notes.example.com";
    /// Open a session (as a page at `origin`, or with none) and ask what
    /// the caller holds: the count, or why there was no answer. `connected`:
    /// from a UDP socket connected to the daemon, as a browser's QUIC
    /// socket is (seen in `/proc/net/udp` for Chromium 153); else from the
    /// client's own socket, bound and not connected.
    async fn ask(
        port: u16,
        hash: wtransport::tls::Sha256Digest,
        origin: Option<&str>,
        connected: bool,
    ) -> Result<usize, String> {
        let wait = Duration::from_secs(30);
        let config = wtransport::ClientConfig::builder();
        let config = if connected {
            let socket = std::net::UdpSocket::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
            socket
                .connect(("127.0.0.1", port))
                .map_err(|e| e.to_string())?;
            socket.set_nonblocking(true).map_err(|e| e.to_string())?;
            config.with_bind_socket(socket)
        } else {
            config.with_bind_default()
        };
        let config = config.with_server_certificate_hashes([hash]).build();
        let endpoint = wtransport::Endpoint::client(config).map_err(|e| format!("{e:#}"))?;
        let mut options =
            wtransport::endpoint::ConnectOptions::builder(format!("https://127.0.0.1:{port}"));
        if let Some(origin) = origin {
            options = options.add_header("origin", origin);
        }
        // A refusal is the answer to the CONNECT itself (host review 25,
        // finding 4): the session never opens, which is what makes a page
        // fall back to the WebSocket. One that opened and then went dead
        // says `call:` below instead.
        let session = tokio::time::timeout(wait, endpoint.connect(options.build()))
            .await
            .map_err(|_| "the session was not answered".to_string())?
            .map_err(|e| format!("connect: {e:#}"))?;
        // One bidirectional stream per call, as a page opens them.
        // The session outlives the dial: dropping it closes the connection.
        let session = std::sync::Arc::new(session);
        let dialling = std::sync::Arc::clone(&session);
        let call = icanhaz_client::dial::dialled(async move {
            let (tx, rx) = dialling.open_bi().await?.await?;
            Ok((
                Box::new(tx) as icanhaz_client::BoxTx,
                Box::new(rx) as icanhaz_client::BoxRx,
            ))
        });
        let held = tokio::time::timeout(wait, broker::granted(call))
            .await
            .map_err(|_| "the call was not answered".to_string())?
            .map_err(|e| format!("call: {e:#}"))?;
        Ok(held.len())
    }

    let dir = tempfile::tempdir().expect("tempdir");
    // The certificate a page would pin by its hash.
    let identity =
        wtransport::Identity::self_signed(["localhost", "127.0.0.1"]).expect("an identity");
    let leaf = &identity.certificate_chain().as_slice()[0];
    let cert = dir.path().join("wt-cert.pem");
    let key = dir.path().join("wt-key.pem");
    std::fs::write(&cert, leaf.to_pem()).expect("write the certificate");
    std::fs::write(&key, identity.private_key().to_secret_pem()).expect("write the key");
    let hash = leaf.hash();
    // A UDP port that was free a moment ago.
    let port = std::net::UdpSocket::bind("127.0.0.1:0")
        .expect("bind")
        .local_addr()
        .expect("addr")
        .port();
    let mut daemon = start_with(
        dir.path(),
        &[],
        &[
            ("ICANHAZ_WT_BIND", &format!("127.0.0.1:{port}")),
            ("ICANHAZ_CERT", cert.to_str().expect("utf-8")),
            ("ICANHAZ_KEY", key.to_str().expect("utf-8")),
            ("ICANHAZ_BROWSERS", "1"),
        ],
    )
    .await;

    // This user's socket, connected to the daemon: served, with an origin
    // and without.
    assert_eq!(
        ask(port, hash.clone(), Some(ORIGIN), true).await,
        Ok(0),
        "a page"
    );
    assert_eq!(
        ask(port, hash.clone(), None, true).await,
        Ok(0),
        "a local program"
    );
    // This user's socket, bound and not connected: a row like that cannot
    // be told from a port another account just left (mission 11, E fix 1),
    // so it is a stranger here. A page then falls back to the WebSocket.
    let loose = ask(port, hash.clone(), Some(ORIGIN), false).await;
    assert!(
        loose.is_err(),
        "an unconnected socket was given standing: {loose:?}"
    );
    let refused_at_connect =
        |answer: &Result<usize, String>| matches!(answer, Err(why) if why.starts_with("connect:"));
    assert!(
        refused_at_connect(&loose),
        "refused only after the session opened (a page would not fall back): {loose:?}"
    );

    // Another account's, connected or not.
    let theirs = hash.clone();
    let tried = as_another_account(
        "webtransport_serves_this_users_socket_and_not_another_accounts",
        move || async move {
            (
                ask(port, theirs.clone(), Some(ORIGIN), true).await,
                ask(port, theirs.clone(), None, true).await,
                ask(port, theirs, Some(ORIGIN), false).await,
            )
        },
    )
    .await;
    let Some((as_page, bare, loose)) = tried else {
        eprintln!("not root: another account's side of the port is not tried");
        daemon.child.kill().await.expect("stop icanhazd");
        return;
    };
    assert!(
        as_page.is_err(),
        "another account was served as the page: {as_page:?}"
    );
    assert!(bare.is_err(), "another account was served: {bare:?}");
    assert!(loose.is_err(), "another account was served: {loose:?}");
    for answer in [&as_page, &bare, &loose] {
        assert!(
            refused_at_connect(answer),
            "refused only after the session opened: {answer:?}"
        );
    }
    daemon.child.kill().await.expect("stop icanhazd");
}

/// The critique's walk against the lookup itself, with the kernel's real
/// table: another account binds another loopback address on the daemon's
/// own UDP port number, sends its datagram and closes its socket. What is
/// left on that port number is the daemon's own socket. The peer is not
/// this user's while the other socket is there, and not after it is gone.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn a_udp_port_another_account_just_left_is_not_this_users() {
    use icanhaz_host::peer_owner::{peer_owner, PeerOwner, Protocol};
    let daemon = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind");
    let local = daemon.local_addr().expect("addr");
    let peer = std::net::SocketAddr::from(([127, 0, 0, 2], local.port()));
    let tried = as_another_account(
        "a_udp_port_another_account_just_left_is_not_this_users",
        move || async move {
            let theirs = std::net::UdpSocket::bind(peer).expect("bind the same port number");
            theirs.send_to(b"CONNECT", local).expect("send");
            let while_bound = peer_owner(Protocol::Udp, peer, local);
            drop(theirs);
            while_bound
        },
    )
    .await;
    let Some(while_bound) = tried else {
        eprintln!("not root: another account's side of the port is not tried");
        return;
    };
    let mut datagram = [0u8; 16];
    daemon
        .set_read_timeout(Some(Duration::from_secs(30)))
        .expect("timeout");
    let (_, from) = daemon.recv_from(&mut datagram).expect("the datagram");
    assert_eq!(from, peer, "the daemon heard the other account from there");
    assert_eq!(while_bound, PeerOwner::NotThisUser);
    assert_eq!(
        peer_owner(Protocol::Udp, peer, local),
        PeerOwner::NotThisUser,
        "a vacated port: the daemon's own socket vouched for the peer"
    );
}

/// E fix 2: the page of `ICANHAZ_CONSENT=surface` is a loopback listener
/// of its own, and it answered anyone: another account could fetch the
/// page (which carries the nonce that gates a decision), list what is
/// pending, and post an approval of this user's prompts. It asks the same
/// question as the daemon's ports now: whose socket is this? Another
/// account's is closed unanswered.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn the_consent_page_answers_this_user_only() {
    use icanhaz_broker::approve::{serve_approval, PendingConsent};
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    const NONCE: &str = "the-nonce-that-gates-a-decision";
    /// What a plain HTTP client is sent for `GET path`, whole.
    async fn get(addr: std::net::SocketAddr, path: &str) -> String {
        let mut socket = tokio::net::TcpStream::connect(addr).await.expect("dial");
        let request = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
        // A refused socket may be closed under the write: that is an answer.
        let _ = socket.write_all(request.as_bytes()).await;
        let mut answer = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(30), socket.read_to_end(&mut answer))
            .await
            .expect("answered or closed");
        String::from_utf8_lossy(&answer).into_owned()
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    let pending = PendingConsent::new(format!("http://{addr}"));
    let server = tokio::spawn(serve_approval(listener, pending, NONCE.to_string()));

    // This user's browser: the page, with the nonce in it, and the list.
    let page = get(addr, "/").await;
    assert!(page.starts_with("HTTP/1.1 200"), "{page}");
    assert!(page.contains(NONCE), "the page carries the nonce");
    assert!(get(addr, "/pending").await.starts_with("HTTP/1.1 200"));

    let tried = as_another_account(
        "the_consent_page_answers_this_user_only",
        move || async move { (get(addr, "/").await, get(addr, "/pending").await) },
    )
    .await;
    server.abort();
    let Some((page, list)) = tried else {
        eprintln!("not root: another account's side of the page is not tried");
        return;
    };
    assert!(
        !page.contains(NONCE),
        "another account was sent the nonce that gates a decision"
    );
    assert_eq!(page, "", "another account was answered");
    assert_eq!(list, "", "another account was shown what is pending");
}

/// E host 1: an origin on a loopback port belongs to whoever holds that
/// port. The user approves `http://localhost:<port>` (a development
/// server) and ticks "remember"; the server stops; another account binds
/// the port and serves its own script into the user's tab. That script is
/// the same origin: it has the page's stored key and can sign. So a
/// request from a loopback origin rides or makes a remembered approval
/// only while every listener on the origin's port is this user's. With
/// another account's listener there, or none, no proof is taken and
/// nothing is remembered: the request is asked as any unremembered page's.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn a_loopback_origin_is_remembered_only_while_this_user_holds_its_port() {
    use icanhaz_host::broker::pairing_proof;
    let dir = tempfile::tempdir().expect("tempdir");
    let mut daemon = start_with(dir.path(), &[], &[("ICANHAZ_BROWSERS", "1")]).await;

    // The page's own server: this user's listener on the origin's port.
    let server = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = server.local_addr().expect("addr").port();
    let origin = format!("http://localhost:{port}");
    let page = MuxClient::as_page(&daemon.url, &origin).expect("url");
    let key = ezcap::Keypair::generate().expect("key");
    // Ask for `capability` with a fresh proof by the page's key; the daemon
    // approves everything and "remembers" (consent `auto`). What the reply
    // says was remembered. A capability of its own each time, so nothing
    // rides an earlier approval.
    let ask = |capability: &'static str, nonce: u8| {
        let (page, key, origin, identity) = (&page, &key, &origin, daemon.identity);
        async move {
            let proof = pairing_proof(
                key,
                &identity,
                origin,
                std::time::SystemTime::now(),
                [nonce; 16],
            );
            let want = CapabilityKind::Configuration(ConfigurationRequest {
                capability: capability.to_string(),
                write: false,
            });
            broker::request(page, &want, "r", Some(&proof))
                .await
                .expect("invoke")
                .expect("approved (consent auto)")
                .pairing
        }
    };

    assert_eq!(
        ask("annotate", 1).await.as_deref(),
        Some("paired"),
        "this user serves the origin's port: remembered for the page's key"
    );

    // The server stops: nobody holds the port.
    drop(server);
    assert_eq!(
        ask("inference", 2).await,
        None,
        "nobody serves the origin's port, and its approval was remembered"
    );

    // Another account binds it.
    let (bound, is_bound) = tokio::sync::oneshot::channel::<()>();
    let (release, released) = tokio::sync::oneshot::channel::<()>();
    let squatter = tokio::spawn(as_another_account(
        "a_loopback_origin_is_remembered_only_while_this_user_holds_its_port",
        move || async move {
            let theirs = std::net::TcpListener::bind(("127.0.0.1", port)).expect("bind the port");
            let _ = bound.send(());
            let _ = released.await;
            drop(theirs);
        },
    ));
    if is_bound.await.is_ok() {
        assert_eq!(
            ask("registry", 3).await,
            None,
            "another account serves the origin's port, and its approval was remembered"
        );
        let _ = release.send(());
    } else {
        eprintln!("not root: another account holding the port is not tried");
    }
    squatter.await.expect("the other account's thread");

    // This user's server is back: remembered again.
    let _server = std::net::TcpListener::bind(("127.0.0.1", port)).expect("bind again");
    assert_eq!(ask("registries", 4).await.as_deref(), Some("paired"));
    daemon.child.kill().await.expect("stop icanhazd");
}
