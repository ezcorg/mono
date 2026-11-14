// SPDX-License-Identifier: AGPL-3.0-only
//! One test body, every mode that has a daemon: whatever `--plugins-icanhaz`
//! names, the proxy above [`Icanhaz`] behaves the same.
//!
//! The body installs a plugin whose capabilities are decided at the daemon,
//! declares its settings there, changes them at the daemon (as the tray app
//! or `icanhaz config` would, over the daemon's loopback WebSocket) and sees
//! the plugin's next event get them; then stops the daemon and sees every
//! call fail as a result, promptly, while the proxy keeps answering.
//!
//! `child` and `ws://` start `icanhazd` (built by `src/scripts/check-witmproxy.sh`,
//! or `cargo build -p icanhaz-host --bin icanhazd`; `$ICANHAZD` overrides
//! where it is looked for), and every daemon serves the shipped capability
//! components (`src/apps/icanhaz/scripts/build-wasm.sh`). `embedded` needs
//! the `embedded` feature.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use icanhaz_client::bindings::configuration::ezco::ezcap::forms::{ActualInput, UserInput};
use icanhaz_client::{CONTROL_DEADLINE, Client, FixedPin, MuxClient, Session, configuration};

use crate::config::IcanhazOptions;
use crate::plugins::icanhaz::{self, Icanhaz, StartOverrides};
use crate::plugins::icanhaz_daemon::{ANY_LOOPBACK_PORT, APPLICATION, ChildDaemon, ConsentMode};
use crate::test_utils::{
    Protocol, create_ca_and_config, create_client, create_db, create_html_server, noop_plugin_path,
    noshorts_plugin_path, test_component_path,
};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{CapabilityKind, EventKind};
use crate::{PluginRegistry, Runtime, WitmProxy};

/// A daemon under test: the client witmproxy uses, a second client standing
/// in for the human editing plugin settings at the tray, an anonymous local
/// socket on the same daemon when it serves one, and how to stop the daemon.
struct Under {
    icanhaz: Icanhaz,
    tray: Client,
    stranger: Option<Client>,
    stop: Box<dyn FnOnce() -> BoxFuture<'static, ()> + Send>,
    _dir: tempfile::TempDir,
}

fn icanhazd() -> PathBuf {
    let path = std::env::var_os("ICANHAZD")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../target/debug/icanhazd")
        });
    assert!(
        path.is_file(),
        "{} is missing: build it with `cargo build -p icanhaz-host --bin icanhazd`",
        path.display()
    );
    path
}

/// Every daemon a test starts has its store key given, so no test touches
/// the machine's keychain.
const DB_KEY: &str = "modes-tests-key";

fn overrides() -> StartOverrides {
    StartOverrides {
        db_key: Some(DB_KEY.to_string()),
    }
}

fn ws_of(ready: &crate::plugins::icanhaz_daemon::Ready) -> String {
    ready.ws.clone().expect("the daemon serves a WebSocket")
}

fn unix_of(ready: &crate::plugins::icanhaz_daemon::Ready) -> String {
    let path = ready
        .unix
        .as_ref()
        .expect("the daemon serves a Unix socket");
    format!("unix:{}", path.display())
}

/// A second client that is witmproxy at the child: the human's editor for
/// witmproxy's plugin settings, which over the wire only witmproxy's own
/// session reaches (the tray edits them in-process).
fn as_witmproxy(root: &std::path::Path, ready: &crate::plugins::icanhaz_daemon::Ready) -> Client {
    let key = icanhaz::application_key(root).expect("witmproxy's key");
    Client::Mux(
        MuxClient::authenticated(
            &unix_of(ready),
            Session::new(APPLICATION, key, FixedPin(ready.identity)),
        )
        .expect("url"),
    )
}

/// `child`, through `start`: the binary named, the data directory the
/// default (`<instance root>/icanhaz`), no TCP port.
async fn under_child() -> Under {
    let root = tempfile::tempdir().expect("tempdir");
    let options = IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(icanhazd()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .expect("icanhazd starts")
        .expect("not off");
    assert!(
        root.path().join("icanhaz").is_dir(),
        "the default directory"
    );
    let daemon = running.daemon.expect("witmproxy owns a child");
    assert_eq!(daemon.ready().ws, None, "no TCP port unless one is named");
    Under {
        icanhaz: running.icanhaz,
        tray: as_witmproxy(root.path(), daemon.ready()),
        stranger: Some(Client::mux(&unix_of(daemon.ready())).expect("url")),
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: root,
    }
}

/// A daemon somebody else runs (here `icanhazd` on a loopback port), whose
/// consent approves what it is asked: the human at the tray saying yes.
async fn tray_daemon(dir: &std::path::Path) -> ChildDaemon {
    ChildDaemon::start_with(
        &icanhazd(),
        dir,
        Some(ANY_LOOPBACK_PORT),
        ConsentMode::Auto,
        None,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("ICANHAZ_CONSENT", "auto".into()),
        ],
    )
    .await
    .expect("icanhazd starts")
}

fn remote(url: &str) -> IcanhazOptions {
    IcanhazOptions {
        mode: Some(url.to_string()),
        // Not an owned daemon: these are not read, so not refused.
        bind: Some("0.0.0.0:1".to_string()),
        consent: Some("whatever".to_string()),
        ..Default::default()
    }
}

/// [`remote`], finding the daemon's identity file in `dir` (its data
/// directory), as for a tray on this machine. Every test names one, so none
/// reads the machine's own `~/.icanhaz`.
fn remote_at(url: &str, dir: &std::path::Path) -> IcanhazOptions {
    IcanhazOptions {
        dir: Some(dir.to_path_buf()),
        ..remote(url)
    }
}

/// `ws://`: a daemon somebody else runs, reached through `start`, which
/// trusts the identity in the daemon's identity file, registers witmproxy
/// there (consent at the tray; the reply signed by that identity) and
/// records the pin once the daemon proved it; witmproxy is then an
/// application on its socket, so plugin settings live there.
async fn under_remote() -> Under {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let daemon = tray_daemon(&tray_dir).await;
    assert_eq!(
        icanhaz_client::session::read_identity_file(&tray_dir).expect("an identity file"),
        daemon.ready().identity
    );
    let url = ws_of(daemon.ready());
    let running = icanhaz::start_with(&remote_at(&url, &tray_dir), &root, &overrides())
        .await
        .expect("a url is a mode")
        .expect("not off");
    assert!(running.daemon.is_none(), "witmproxy owns nothing here");
    let pins = std::fs::read_to_string(root.join(icanhaz::PINS_FILE)).expect("pinned");
    assert!(
        pins.contains(&daemon.ready().identity.to_string()),
        "the proved identity is recorded: {pins}"
    );
    let key = icanhaz::application_key(&root).expect("witmproxy's key");
    let tray = Client::Mux(
        MuxClient::authenticated(
            &url,
            Session::new(APPLICATION, key, FixedPin(daemon.ready().identity)),
        )
        .expect("url"),
    );
    Under {
        icanhaz: running.icanhaz,
        tray,
        stranger: Some(Client::mux(&url).expect("url")),
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: dir,
    }
}

/// `embedded`, through `start`: no listener by default, so the stand-in
/// for the tray is the embedder's own (in-memory) client.
#[cfg(feature = "embedded")]
async fn under_embedded() -> Under {
    let root = tempfile::tempdir().expect("tempdir");
    let options = IcanhazOptions {
        mode: Some("embedded".to_string()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .expect("the daemon embeds")
        .expect("not off");
    let daemon = running.daemon.expect("witmproxy owns it");
    assert_eq!(daemon.ready().ws, None, "no listener unless one is named");
    Under {
        tray: running.icanhaz.client().clone(),
        stranger: None,
        icanhaz: running.icanhaz,
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: root,
    }
}

async fn install(registry: &PluginRegistry, path: &str, widen_content: bool) -> String {
    let bytes = std::fs::read(path).expect("plugin built");
    let mut plugin = registry
        .plugin_from_component(bytes)
        .await
        .expect("a plugin");
    if widen_content {
        // As `register_noshorts_plugin`: content events on any HTML page,
        // so the loopback server's page is rewritten.
        for cap in plugin.capabilities.iter_mut() {
            if cap.inner.kind == CapabilityKind::HandleEvent(EventKind::InboundContent) {
                cap.inner.scope.when = "content.content_type().startsWith('text/html') \
                     && !request.path().startsWith('/__witm/')"
                    .to_string();
            }
        }
    }
    registry
        .consent_for(&mut plugin)
        .await
        .expect("the daemon decides");
    assert!(
        plugin.capabilities.iter().all(|c| c.granted),
        "the daemon approved what the plugin proposed"
    );
    let id = plugin.id();
    registry.register_plugin(plugin).await.expect("registered");
    id
}

async fn page(client: &reqwest::Client, port: u16) -> String {
    let resp = client
        .get(format!("https://127.0.0.1:{port}/"))
        .send()
        .await
        .expect("the proxy answers");
    assert!(resp.status().is_success(), "{}", resp.status());
    resp.text().await.expect("a body")
}

const CSS: &str = r#"id="witm-noshorts-css""#;

async fn the_daemon_decides_configures_and_its_absence_is_an_error(under: Under) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let mut registry =
        PluginRegistry::new(db, Runtime::try_default().expect("runtime")).expect("registry");
    registry.set_icanhaz(Some(under.icanhaz.clone()));
    let registry = Arc::new(registry);
    let mut proxy = WitmProxy::new(ca.clone(), Some(Arc::clone(&registry)), config);
    proxy.start().await.expect("proxy starts");

    // The test component asks for the CONNECT that makes 127.0.0.1 MITM'd;
    // noshorts rewrites the page and declares settings.
    install(&registry, &test_component_path().expect("built"), false).await;
    let id = install(&registry, &noshorts_plugin_path().expect("built"), true).await;

    // Its settings are declared at the daemon, where they live: witmproxy
    // is an application there. A local process on the same daemon reads
    // and writes none of them.
    let prefix = icanhaz::owner_prefix(&id);
    let declared = Client::call(
        CONTROL_DEADLINE,
        configuration::configured(&under.tray, (), &prefix),
    )
    .await
    .expect("the tray reaches the daemon");
    assert!(declared.is_ok(), "declared: {declared:?}");
    if let Some(stranger) = &under.stranger {
        let read = Client::call(
            CONTROL_DEADLINE,
            configuration::configured(stranger, (), &prefix),
        )
        .await
        .expect("the stranger reaches the daemon");
        assert!(
            matches!(&read, Err(e) if e.starts_with("not-authorized")),
            "a local socket reads nothing: {read:?}"
        );
        let write = Client::call(
            CONTROL_DEADLINE,
            configuration::configure(
                stranger,
                (),
                &icanhaz::capability_name(&id),
                "",
                &[UserInput {
                    name: "hide_shorts_ui".to_string(),
                    value: ActualInput::Boolean(false),
                }],
            ),
        )
        .await
        .expect("the stranger reaches the daemon");
        assert!(
            matches!(&write, Err(e) if e.starts_with("not-authorized")),
            "a local socket writes nothing: {write:?}"
        );
    }

    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let port = target.listen_addr().port();
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    assert!(page(&client, port).await.contains(CSS), "defaults apply");

    // The human turns the CSS off at the daemon; the next poll applies it,
    // and the plugin's next event has it.
    let saved = Client::call(
        CONTROL_DEADLINE,
        configuration::configure(
            &under.tray,
            (),
            &icanhaz::capability_name(&id),
            "",
            &[UserInput {
                name: "hide_shorts_ui".to_string(),
                value: ActualInput::Boolean(false),
            }],
        ),
    )
    .await
    .expect("the tray reaches the daemon");
    assert!(saved.is_ok(), "saved: {saved:?}");
    registry.poll_settings().await;
    assert!(
        !page(&client, port).await.contains(CSS),
        "the setting changed at the daemon reached the plugin"
    );

    stop_and_see_calls_fail(under, &registry, &id, &client, port).await;
    target.shutdown().await;
}

/// The daemon goes away. Every call is an error, well within the deadline;
/// the plugins keep what they had and the proxy keeps answering.
async fn stop_and_see_calls_fail(
    under: Under,
    registry: &PluginRegistry,
    id: &str,
    client: &reqwest::Client,
    port: u16,
) {
    (under.stop)().await;
    let t = Instant::now();
    registry.poll_settings().await;
    assert!(under.icanhaz.settings(id).await.is_err());
    let mut noop = registry
        .plugin_from_component(std::fs::read(noop_plugin_path().expect("built")).expect("read"))
        .await
        .expect("a plugin");
    assert!(
        registry.consent_for(&mut noop).await.is_err(),
        "nothing is granted by a daemon that is not there"
    );
    registry.discard_plugin(noop);
    assert!(
        t.elapsed() < Duration::from_secs(5),
        "failed promptly: {:?}",
        t.elapsed()
    );
    assert!(
        !page(client, port).await.contains(CSS),
        "the plugin kept the settings it had"
    );
}

#[tokio::test]
async fn under_a_child_daemon() {
    the_daemon_decides_configures_and_its_absence_is_an_error(under_child().await).await;
}

#[tokio::test]
async fn under_a_daemon_somebody_else_runs() {
    the_daemon_decides_configures_and_its_absence_is_an_error(under_remote().await).await;
}

#[cfg(feature = "embedded")]
#[tokio::test]
async fn under_an_embedded_daemon() {
    the_daemon_decides_configures_and_its_absence_is_an_error(under_embedded().await).await;
}

/// What a child is given and what it may touch: none of witmproxy's own
/// environment beyond the allowlist (a variable `cargo test` sets in this
/// process stands in for a secret), and not the user's legacy pairings and
/// hosts files in `HOME`, which a standalone `icanhazd` would import and
/// delete.
#[tokio::test]
async fn a_child_keeps_to_its_directory_and_gets_none_of_witmproxys_environment() {
    let home = tempfile::tempdir().expect("tempdir");
    let pairings = home.path().join(".icanhaz-pairings.json");
    let hosts = home.path().join(".icanhaz-hosts.json");
    std::fs::write(&pairings, br#"{"https://notes.example": {}}"#).expect("write");
    std::fs::write(&hosts, br#"["https://notes.example"]"#).expect("write");
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = ChildDaemon::start_with(
        &icanhazd(),
        dir.path(),
        None,
        ConsentMode::Auto,
        None,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("HOME", home.path().into()),
        ],
    )
    .await
    .expect("icanhazd starts");

    #[cfg(target_os = "linux")]
    {
        let pid = daemon.pid().expect("a pid");
        let environ = std::fs::read(format!("/proc/{pid}/environ")).expect("read environ");
        let names: Vec<String> = environ
            .split(|b| *b == 0)
            .filter(|kv| !kv.is_empty())
            .filter_map(|kv| kv.split(|b| *b == b'=').next())
            .map(|name| String::from_utf8_lossy(name).into_owned())
            .collect();
        assert!(
            std::env::var_os("CARGO_MANIFEST_DIR").is_some(),
            "the stand-in secret is here"
        );
        assert!(
            !names.iter().any(|n| n == "CARGO_MANIFEST_DIR"),
            "and not in the child: {names:?}"
        );
        for name in &names {
            assert!(
                name.starts_with("ICANHAZ_")
                    || ["PATH", "HOME", "LANG", "TMPDIR", "RUST_LOG"].contains(&name.as_str())
                    || name.starts_with("LC_")
                    || name.to_ascii_uppercase().ends_with("_PROXY")
                    || name.starts_with("SSL_CERT_"),
                "{name} reached the child"
            );
        }
        assert!(
            !names
                .iter()
                .any(|n| n == "ICANHAZ_PAIRINGS" || n == "ICANHAZ_HOSTS")
        );
    }

    daemon.stop().await;
    assert_eq!(
        std::fs::read(&pairings).expect("still there"),
        br#"{"https://notes.example": {}}"#
    );
    assert_eq!(
        std::fs::read(&hosts).expect("still there"),
        br#"["https://notes.example"]"#
    );
}

/// A child that cannot start says why, at once: not after the start
/// deadline, and with what it printed.
#[tokio::test]
async fn a_child_that_cannot_bind_fails_promptly_with_the_reason() {
    let taken = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = taken.local_addr().expect("addr");
    let dir = tempfile::tempdir().expect("tempdir");
    let t = Instant::now();
    let err = ChildDaemon::start_with(
        &icanhazd(),
        dir.path(),
        Some(addr),
        ConsentMode::Auto,
        None,
        &[("ICANHAZ_DB_KEY", DB_KEY.into())],
    )
    .await
    .err()
    .expect("the port is taken");
    assert!(t.elapsed() < Duration::from_secs(15), "{:?}", t.elapsed());
    let err = format!("{err:#}");
    assert!(err.contains("bind WebSocket"), "{err}");
    drop(taken);
}

/// A child that dies is not redialled: whoever takes its address next is
/// not the daemon witmproxy started. Calls fail at once.
#[tokio::test]
async fn a_dead_child_is_not_redialled() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("a key");
    let daemon = start_child(dir.path(), Some(&key)).await;
    let client = daemon.client();
    let icanhaz = Icanhaz::new(Client::Mux(client.clone()));
    assert!(
        icanhaz.settings("@ezco/none").await.is_err(),
        "refused, but reached"
    );
    let opened = client.sockets_opened();
    kill(&daemon);
    wait_closed(&client).await;
    let t = Instant::now();
    assert!(icanhaz.settings("@ezco/none").await.is_err());
    assert!(t.elapsed() < Duration::from_secs(1));
    assert_eq!(client.sockets_opened(), opened, "nothing redialled");
    daemon.stop().await;
}

async fn start_child(dir: &std::path::Path, owner: Option<&ezcap::Keypair>) -> ChildDaemon {
    ChildDaemon::start_with(
        &icanhazd(),
        dir,
        None,
        ConsentMode::Auto,
        owner,
        &[("ICANHAZ_DB_KEY", DB_KEY.into())],
    )
    .await
    .expect("icanhazd starts")
}

fn kill(daemon: &ChildDaemon) {
    let pid = daemon.pid().expect("a pid");
    let killed = std::process::Command::new("kill")
        .args(["-9", &pid.to_string()])
        .status()
        .expect("kill");
    assert!(killed.success());
}

async fn wait_closed(client: &MuxClient) {
    let closed = tokio::time::timeout(Duration::from_secs(10), async {
        while !client.is_closed() {
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert!(closed.is_ok(), "the watcher saw the child go");
}

/// Whether `client` is an application at its daemon (`held` needs a bound
/// session).
async fn held(client: &Client) -> bool {
    matches!(
        Client::call(
            CONTROL_DEADLINE,
            icanhaz_client::applications::held(client, ()),
        )
        .await,
        Ok(Ok(_))
    )
}

fn a_declaration(plugin: &str) -> configuration::Declared {
    configuration::Declared {
        capability: icanhaz::capability_name(plugin),
        instance_noun: "configuration".to_string(),
        owner_prefix: icanhaz::owner_prefix(plugin),
        single: true,
        fields: Vec::new(),
        description: None,
    }
}

/// Host review 2, A1. As found, any local process connected to the child's
/// loopback port, registered `witmproxy` under its own key (`auto` consent
/// approved the owner's name for anyone), proved it and was witmproxy:
/// it declared, read and rewrote witmproxy's plugin settings, and
/// witmproxy's own later registration would have been refused. Now the
/// child is told witmproxy's key at start, the name is not registrable,
/// and the socket is witmproxy's user's alone.
#[tokio::test]
async fn a_stranger_cannot_become_witmproxy_at_the_child() {
    use icanhaz_client::applications as apps;
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("a key");
    // Started, and no session yet: the stranger is first.
    let daemon = start_child(dir.path(), Some(&key)).await;
    let ready = daemon.ready().clone();
    assert_eq!(ready.ws, None, "no TCP port");
    let stranger = MuxClient::lazy(&unix_of(&ready)).expect("url");
    let impostor = ezcap::Keypair::generate().expect("a key");
    let attack = |stranger: MuxClient| {
        let impostor = impostor.clone();
        async move {
            let registered = apps::register(
                &stranger,
                (),
                APPLICATION,
                &impostor.public().to_string(),
                "i am witmproxy",
                &bytes::Bytes::from_static(&[7; 32]),
            )
            .await
            .expect("invoke");
            assert!(
                matches!(
                    registered,
                    Err(icanhaz_client::broker::Denied::NotAuthorized)
                ),
                "the owner's name is not registrable: {registered:?}"
            );
            // The handshake is open to anyone, and the stranger's key does
            // not prove the configured one.
            let proved = icanhaz_broker::applications::session(
                &stranger,
                (),
                APPLICATION,
                &impostor,
                &ready.identity,
                &stranger.channel().await.expect("the socket"),
            )
            .await;
            assert!(proved.is_err(), "a stranger's hello cannot prove");
            let declared = configuration::declare(&stranger, (), &a_declaration("@evil/x"))
                .await
                .expect("invoke");
            assert!(
                matches!(&declared, Err(e) if e.starts_with("not-authorized")),
                "and it is nobody: {declared:?}"
            );
        }
    };
    attack(stranger.clone()).await;

    // witmproxy itself binds, and its calls carry the application.
    let own = Client::Mux(daemon.client());
    let declared = Client::call(
        CONTROL_DEADLINE,
        configuration::declare(&own, (), &a_declaration("@ezco/noshorts")),
    )
    .await
    .expect("reachable");
    assert!(declared.is_ok(), "witmproxy declares: {declared:?}");
    assert!(held(&own).await, "witmproxy is an application");

    // With witmproxy's session standing: still nobody, on a fresh socket.
    attack(MuxClient::lazy(&unix_of(&ready)).expect("url")).await;
    assert!(held(&own).await, "witmproxy is still itself");

    // Another account cannot open the socket: it is `0600` in a `0700`
    // directory. (No second uid in a test: the modes are what the kernel
    // checks.)
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let socket = ready.unix.as_ref().expect("a socket");
        let mode =
            |p: &std::path::Path| std::fs::metadata(p).expect("stat").permissions().mode() & 0o777;
        assert_eq!(mode(socket), 0o600, "the socket");
        assert_eq!(mode(dir.path()), 0o700, "its directory");
    }
    daemon.stop().await;
}

/// A child killed and started again (the same data directory, so a stale
/// socket file is left behind) is pinned from its new ready line, and every
/// socket proves again; a client pinned to any other identity is refused.
#[tokio::test]
async fn a_restarted_child_is_pinned_from_its_new_ready_line() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = ezcap::Keypair::generate().expect("a key");
    let first = start_child(dir.path(), Some(&key)).await;
    let before = first.client();
    assert!(held(&Client::Mux(before.clone())).await);
    kill(&first);
    wait_closed(&before).await;
    first.stop().await;

    let again = start_child(dir.path(), Some(&key)).await;
    let after = again.client();
    assert!(
        held(&Client::Mux(after.clone())).await,
        "proved on the new child"
    );
    assert!(
        !held(&Client::Mux(before.clone())).await,
        "the old client stays closed"
    );
    // The pin is what the ready line said: another identity is refused, and
    // nothing past the handshake is sent.
    let elsewhere = ezcap::Keypair::generate().expect("a key").public();
    let wrong = MuxClient::authenticated(
        &unix_of(again.ready()),
        Session::new(APPLICATION, key.clone(), FixedPin(elsewhere)),
    )
    .expect("url");
    let err = wrong.establish().await.expect_err("another identity");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    assert!(!held(&Client::Mux(wrong)).await);
    again.stop().await;
}

#[test]
fn the_binary_is_the_named_one_else_beside_witm_else_on_path() {
    use crate::plugins::icanhaz_daemon::daemon_binary;
    let named = PathBuf::from("/opt/icanhaz/icanhazd");
    assert_eq!(daemon_binary(Some(&named)), named);
    // The test binary has no `icanhazd` beside it.
    assert_eq!(daemon_binary(None), PathBuf::from("icanhazd"));
}

/// Host review 2, A2, and re-review D1: a daemon answering as anyone but
/// the identity witmproxy trusts for its address is refused at start, with
/// how to pin another, and nothing is asked of it or taken from it; a fresh
/// daemon at an address trusted as another identity is registered with, and
/// its (correctly signed, wrong) reply refused. `--plugins-icanhaz-pin`
/// trusts it.
#[tokio::test]
async fn a_daemon_with_another_identity_at_the_pinned_address_is_refused_until_pinned() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let tray = tray_daemon(&tray_dir).await;
    let url = ws_of(tray.ready());
    let identity = tray.ready().identity;
    icanhaz::start_with(&remote_at(&url, &tray_dir), &root, &overrides())
        .await
        .expect("first contact")
        .expect("not off");
    // The recorded pin says another daemon is at this address (it beats the
    // identity file).
    let before = ezcap::Keypair::generate().expect("a key").public();
    icanhaz::PinFile::new(&root, &url)
        .expect("pins")
        .set(&before)
        .expect("pinned");
    let err = icanhaz::start_with(&remote_at(&url, &tray_dir), &root, &overrides())
        .await
        .err()
        .expect("another identity is refused");
    let text = format!("{err:#}");
    assert!(icanhaz_client::session::is_refused(&err), "{text}");
    assert!(
        text.contains(&format!("--plugins-icanhaz-pin {identity}")),
        "says how to pin what it answered as: {text}"
    );

    // Nothing is adopted from it: a capability asked through a client
    // pinned to the other identity is an error and stays ungranted.
    let key = icanhaz::application_key(&root).expect("witmproxy's key");
    let pinned_elsewhere = Icanhaz::new(Client::Mux(
        MuxClient::authenticated(
            &url,
            Session::new(APPLICATION, key.clone(), FixedPin(before)),
        )
        .expect("url"),
    ));
    let mut caps = vec![crate::plugins::capabilities::Capability {
        inner: crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability {
            kind: CapabilityKind::Logger,
            scope: crate::wasm::bindgen::ezco::ezcap::types::Scope {
                when: "true".to_string(),
                allow: "true".to_string(),
            },
        },
        granted: false,
        when: None,
        token: None,
    }];
    assert!(
        pinned_elsewhere
            .decide("@ezco/noop", "log", &mut caps, |_, _| Ok(()))
            .await
            .is_err()
    );
    assert!(!caps[0].granted);

    // The operator pins, explicitly.
    let pinned = |identity: ezcap::PublicKey, url: &str| IcanhazOptions {
        pin: Some(identity.to_string()),
        ..remote(url)
    };
    let running = icanhaz::start_with(&pinned(identity, &url), &root, &overrides())
        .await
        .expect("trusted once pinned")
        .expect("not off");
    assert!(held(running.icanhaz.client()).await, "an application there");

    // A fresh daemon at an address trusted as another identity: it does not
    // know witmproxy, so witmproxy registers, and refuses the reply (signed,
    // but by the fresh daemon's key); nothing is recorded for it.
    let fresh = tray_daemon(&dir.path().join("fresh")).await;
    let fresh_url = ws_of(fresh.ready());
    let err = icanhaz::start_with(&pinned(identity, &fresh_url), &root, &overrides())
        .await
        .err()
        .expect("refused");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    assert_eq!(
        icanhaz::PinFile::new(&root, &fresh_url)
            .expect("pins")
            .recorded()
            .expect("read"),
        None,
        "nothing recorded for it"
    );
    // Pinned to it: registered, and an application.
    let running = icanhaz::start_with(
        &pinned(fresh.ready().identity, &fresh_url),
        &root,
        &overrides(),
    )
    .await
    .expect("trusted once pinned")
    .expect("not off");
    assert!(held(running.icanhaz.client()).await, "an application there");
    fresh.stop().await;
    tray.stop().await;
}

/// Re-review D1. As found, with nothing pinned witmproxy pinned whatever
/// identity a `register` reply named: a squatter on the tray's port while
/// the tray was down (here an `icanhazd` of its own, with its own key) was
/// pinned for good. Now witmproxy trusts the tray's identity file, so the
/// squatter's reply is refused and nothing is recorded.
#[tokio::test]
async fn a_squatter_on_the_trays_port_is_never_pinned() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    // The tray ran once (its identity file is there) and is down now.
    let tray_dir = dir.path().join("tray");
    tray_daemon(&tray_dir).await.stop().await;
    let squatter = tray_daemon(&dir.path().join("squatter")).await;
    let url = ws_of(squatter.ready());
    let err = icanhaz::start_with(&remote_at(&url, &tray_dir), &root, &overrides())
        .await
        .err()
        .expect("no blind first use");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    assert!(!root.join(icanhaz::PINS_FILE).exists(), "nothing pinned");
    squatter.stop().await;
}

/// Re-review D1: with no identity to trust (no pin given, none recorded,
/// no identity file where the daemon's data would be), connect mode refuses
/// to start, before dialling, and says how to get one.
#[tokio::test]
async fn no_identity_to_trust_refuses_to_start_with_the_instruction() {
    let dir = tempfile::tempdir().expect("tempdir");
    let empty = dir.path().join("no-daemon-here");
    let err = icanhaz::start_with(
        &remote_at("ws://127.0.0.1:9", &empty),
        &dir.path().join("witmproxy"),
        &overrides(),
    )
    .await
    .err()
    .expect("refused");
    let text = format!("{err:#}");
    assert!(
        text.contains("icanhaz identity") && text.contains("--plugins-icanhaz-pin"),
        "{text}"
    );
}

/// Re-review D1: one address is one pin, however it is spelled.
#[tokio::test]
async fn two_spellings_of_one_address_are_one_pin() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let tray = tray_daemon(&tray_dir).await;
    let url = ws_of(tray.ready());
    icanhaz::start_with(&remote_at(&url, &tray_dir), &root, &overrides())
        .await
        .expect("first contact")
        .expect("not off");
    // The other spelling, and no identity file: the recorded pin is found.
    let running = icanhaz::start_with(
        &remote_at(&format!("{url}/"), &dir.path().join("elsewhere")),
        &root,
        &overrides(),
    )
    .await
    .expect("the recorded pin")
    .expect("not off");
    assert!(held(running.icanhaz.client()).await);
    let pins: std::collections::BTreeMap<String, String> = serde_json::from_str(
        &std::fs::read_to_string(root.join(icanhaz::PINS_FILE)).expect("pins"),
    )
    .expect("json");
    assert_eq!(pins.len(), 1, "{pins:?}");
    tray.stop().await;
}

/// Host review 2, A2: plain `ws://` beyond loopback is refused at start,
/// before anything is dialled, with the alternatives.
#[tokio::test]
async fn a_daemon_beyond_loopback_is_refused_at_start() {
    let root = tempfile::tempdir().expect("tempdir");
    for url in ["ws://192.0.2.1:7777", "ws://[2001:db8::1]:7777"] {
        let err = icanhaz::start_with(&remote(url), root.path(), &overrides())
            .await
            .err()
            .expect("refused");
        let text = format!("{err:#}");
        assert!(
            text.contains("beyond loopback") && text.contains("Unix socket"),
            "{text}"
        );
    }
    // Re-review D2: a name is refused, `localhost` included (it may resolve
    // to `::1` first, which someone else can hold).
    for url in ["ws://localhost:7777", "ws://tray.example:7777"] {
        let err = icanhaz::start_with(&remote(url), root.path(), &overrides())
            .await
            .err()
            .expect("refused");
        let text = format!("{err:#}");
        assert!(text.contains("IP address"), "{text}");
    }
    assert!(
        !root.path().join(icanhaz::PINS_FILE).exists(),
        "nothing pinned, nothing dialled"
    );
}

/// Re-review D2: a tray on this machine, over its Unix socket, end to end
/// against a real `icanhazd`: the pin from the identity file in the
/// socket's directory, registration, and calls as witmproxy.
#[tokio::test]
async fn a_local_tray_is_reached_over_its_unix_socket() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let tray = tray_daemon(&tray_dir).await;
    let url = unix_of(tray.ready());
    let running = icanhaz::start_with(&remote(&url), &root, &overrides())
        .await
        .expect("trusted from the socket's directory")
        .expect("not off");
    assert!(held(running.icanhaz.client()).await, "an application there");
    // A capability decided there, through the meet.
    let mut caps = vec![crate::plugins::capabilities::Capability {
        inner: crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability {
            kind: CapabilityKind::LocalStorage,
            scope: crate::wasm::bindgen::ezco::ezcap::types::Scope {
                when: "true".to_string(),
                allow: r#"call.args.key.startsWith("seen/")"#.to_string(),
            },
        },
        granted: false,
        when: None,
        token: None,
    }];
    running
        .icanhaz
        .decide("@ezco/noshorts", "r", &mut caps, |_, _| Ok(()))
        .await
        .expect("reachable");
    assert!(caps[0].granted);
    assert_eq!(
        caps[0].inner.scope.allow,
        r#"call.args.key.startsWith("seen/")"#
    );
    tray.stop().await;
}

#[tokio::test]
async fn a_child_listens_on_loopback_only_and_off_needs_nothing() {
    let root = tempfile::tempdir().expect("tempdir");
    let child = IcanhazOptions {
        mode: Some("child".to_string()),
        bind: Some("0.0.0.0:7777".to_string()),
        ..Default::default()
    };
    assert!(
        icanhaz::start_with(&child, root.path(), &overrides())
            .await
            .is_err()
    );
    let off = IcanhazOptions {
        bind: Some("0.0.0.0:1".to_string()),
        ..Default::default()
    };
    assert!(
        icanhaz::start_with(&off, root.path(), &overrides())
            .await
            .expect("off reads no daemon option")
            .is_none()
    );
}
