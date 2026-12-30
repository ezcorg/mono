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
//! components (`src/apps/icanhaz/scripts/build-wasm.sh`).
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
    EVENT_DEADLINE, Protocol, create_ca_and_config, create_client, create_db, create_html_server,
    noop_plugin_path, noshorts_plugin_path, test_component_path,
};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{CapabilityKind, EventKind};
use crate::{PluginRegistry, Runtime, WitmProxy};

/// A daemon under test: the client witmproxy uses, a second client standing
/// in for the human editing plugin settings at the tray, an anonymous local
/// socket on the same daemon when it serves one, and how to stop the daemon.
pub(super) struct Under {
    pub(super) icanhaz: Icanhaz,
    pub(super) tray: Client,
    /// How the tray narrows and revokes grants at this daemon.
    pub(super) grants: TrayGrants,
    pub(super) stranger: Option<Client>,
    /// Where a daemon somebody else runs listens (`ws://`), so a test can
    /// put another one there.
    pub(super) ws: Option<std::net::SocketAddr>,
    pub(super) stop: Box<dyn FnOnce() -> BoxFuture<'static, ()> + Send>,
    /// How the operator configures this daemon (its inference backends,
    /// the annotate rubric), as the tray or `icanhaz config` would.
    pub(super) configure: Configure,
    /// The daemon's process, when witmproxy started it (`child`): what a
    /// test stalls with `SIGSTOP`.
    pub(super) pid: Option<u32>,
    pub(super) _dir: tempfile::TempDir,
}

/// The operator's hand on a daemon's own configuration: over the daemon's
/// Unix socket from this uid (what `icanhaz config` does: a `configuration`
/// grant, then `configuration-editor.set`).
#[derive(Clone)]
pub(crate) enum Configure {
    Wire(Client),
}

/// The tray's narrow and revoke, at the daemon. The daemon is another
/// process (a child, or one somebody else runs): the stand-in is a second
/// session of witmproxy's (`applications.restrict`) and the bearer's
/// `broker.revoke`, both acting at the daemon, whose feed then tells the
/// witmproxy under test as it would tell it of the tray's.
#[derive(Clone)]
pub(super) enum TrayGrants {
    Wire(Client),
}

impl TrayGrants {
    pub(super) async fn narrow(&self, token: &str, extra: ezcap::Narrowing) {
        match self {
            TrayGrants::Wire(client) => {
                let scope = icanhaz_client::bindings::broker::ezco::ezcap::types::Scope {
                    when: extra.when.unwrap_or_else(|| "true".to_string()),
                    allow: extra.allow.unwrap_or_else(|| "true".to_string()),
                };
                let narrowed = Client::call(
                    EVENT_DEADLINE,
                    icanhaz_client::applications::restrict(client, token, &scope),
                )
                .await
                .expect("the tray reaches the daemon");
                assert!(narrowed.is_ok(), "narrowed: {narrowed:?}");
            }
        }
    }

    pub(super) async fn revoke(&self, token: &str) {
        match self {
            TrayGrants::Wire(client) => Client::call(
                EVENT_DEADLINE,
                icanhaz_client::broker::revoke(client, token),
            )
            .await
            .expect("the tray reaches the daemon"),
        }
    }
}

pub(super) fn icanhazd() -> PathBuf {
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

pub(super) fn overrides() -> StartOverrides {
    StartOverrides {
        db_key: Some(DB_KEY.to_string()),
        child_env: Vec::new(),
        home: None,
        path: None,
        // A debug `icanhazd` beside a loaded machine took over the shipped
        // 30 s to say it was ready (item 8's run 1).
        start_deadline: Some(EVENT_DEADLINE),
        db: None,
        application_keys: None,
    }
}

pub(super) fn ws_of(ready: &crate::plugins::icanhaz_daemon::Ready) -> String {
    ready.ws.clone().expect("the daemon serves a WebSocket")
}

pub(super) fn unix_of(ready: &crate::plugins::icanhaz_daemon::Ready) -> String {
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
    under_child_consenting(None).await
}

/// [`under_child`], its consent `consent` (`--plugins-icanhaz-consent`).
pub(super) async fn under_child_consenting(consent: Option<&str>) -> Under {
    under_child_with(consent, &[]).await
}

/// [`under_child_consenting`], the child also given `env` (as if witmproxy
/// ran with it: a provider's variables).
pub(super) async fn under_child_with(consent: Option<&str>, env: &[(&str, &str)]) -> Under {
    let root = tempfile::tempdir().expect("tempdir");
    let options = IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(icanhazd()),
        consent: consent.map(str::to_string),
        ..Default::default()
    };
    let overrides = StartOverrides {
        child_env: env
            .iter()
            .map(|(n, v)| (n.to_string(), v.to_string()))
            .collect(),
        ..overrides()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides)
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
        grants: TrayGrants::Wire(as_witmproxy(root.path(), daemon.ready())),
        stranger: Some(Client::mux(&unix_of(daemon.ready())).expect("url")),
        ws: None,
        configure: Configure::Wire(Client::mux(&unix_of(daemon.ready())).expect("url")),
        pid: match &daemon {
            crate::plugins::icanhaz_daemon::Daemon::Child(child) => child.pid(),
            #[allow(unreachable_patterns)]
            _ => None,
        },
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: root,
    }
}

/// A daemon somebody else runs (here `icanhazd` on a loopback port), whose
/// consent approves what it is asked: the human at the tray saying yes.
pub(super) async fn tray_daemon(dir: &std::path::Path) -> ChildDaemon {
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
        EVENT_DEADLINE,
    )
    .await
    .expect("icanhazd starts")
}

pub(super) fn remote(url: &str) -> IcanhazOptions {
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
pub(super) fn remote_at(url: &str, dir: &std::path::Path) -> IcanhazOptions {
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
pub(super) async fn under_remote() -> Under {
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
    let tray = || {
        Client::Mux(
            MuxClient::authenticated(
                &url,
                Session::new(APPLICATION, key.clone(), FixedPin(daemon.ready().identity)),
            )
            .expect("url"),
        )
    };
    Under {
        icanhaz: running.icanhaz,
        tray: tray(),
        grants: TrayGrants::Wire(tray()),
        stranger: Some(Client::mux(&url).expect("url")),
        ws: Some(
            url.trim_start_matches("ws://")
                .trim_end_matches('/')
                .parse()
                .expect("an address"),
        ),
        configure: Configure::Wire(Client::mux(&unix_of(daemon.ready())).expect("url")),
        pid: None,
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: dir,
    }
}

/// `iroh:` (the `remote` feature): a daemon on another machine, here an
/// `icanhazd` with iroh on, reached over loopback UDP at its direct address
/// (no relays). It is told witmproxy's key up front
/// (`ICANHAZ_APPLICATION`, marked `,remote`: remote binding is opt-in per
/// application), the design's no-prompt path; the locator's node
/// id is the pin. The tray's stand-in is a second session of witmproxy's
/// on the daemon's Unix socket.
#[cfg(feature = "remote")]
pub(super) async fn under_iroh() -> Under {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    std::fs::create_dir_all(&root).expect("mkdir");
    // Over iroh witmproxy is its Ed25519 key (its endpoint's).
    let key = icanhaz::ed25519_key(&root).expect("witmproxy's key");
    let daemon = ChildDaemon::start_with(
        &icanhazd(),
        &dir.path().join("tray"),
        None,
        ConsentMode::Auto,
        None,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("ICANHAZ_CONSENT", "auto".into()),
            ("ICANHAZ_IROH", "1".into()),
            (
                "ICANHAZ_APPLICATION",
                format!("{APPLICATION}={},remote", key.public()).into(),
            ),
        ],
        EVENT_DEADLINE,
    )
    .await
    .expect("icanhazd starts");
    let unix = unix_of(daemon.ready());
    let locator = Client::call(
        CONTROL_DEADLINE,
        icanhaz_client::broker::locator(&Client::mux(&unix).expect("url")),
    )
    .await
    .expect("the daemon's locator");
    // Its direct address on loopback: nothing but 127.0.0.1 is dialled.
    let (id, query) = locator.split_once('?').expect("direct addresses");
    let port = query
        .split('&')
        .filter_map(|kv| kv.strip_prefix("addr="))
        .filter_map(|a| a.parse::<std::net::SocketAddr>().ok())
        .find(std::net::SocketAddr::is_ipv4)
        .expect("an IPv4 address")
        .port();
    let locator = format!("{id}?addr=127.0.0.1:{port}");
    let options = IcanhazOptions {
        mode: Some(locator.clone()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, &root, &overrides())
        .await
        .expect("the locator is a mode")
        .expect("not off");
    assert!(running.daemon.is_none(), "witmproxy owns nothing here");
    let tray = || {
        Client::Mux(
            MuxClient::authenticated(
                &unix,
                Session::new(APPLICATION, key.clone(), FixedPin(daemon.ready().identity)),
            )
            .expect("url"),
        )
    };
    Under {
        icanhaz: running.icanhaz,
        tray: tray(),
        grants: TrayGrants::Wire(tray()),
        stranger: Some(Client::mux(&unix).expect("url")),
        ws: None,
        configure: Configure::Wire(Client::mux(&unix).expect("url")),
        pid: None,
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: dir,
    }
}

pub(super) async fn install(registry: &PluginRegistry, path: &str, widen_content: bool) -> String {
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
    crate::crypto::install_default();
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
    // Its settings are keyed by its subject (id and publisher key).
    let settings_key = registry.plugins().get(&id).expect("installed").subject();

    // Its settings are declared at the daemon, where they live: witmproxy
    // is an application there. A local process on the same daemon reads
    // and writes none of them.
    let prefix = icanhaz::owner_prefix(&settings_key);
    let declared = Client::call(
        EVENT_DEADLINE,
        configuration::configured(&under.tray, &prefix),
    )
    .await
    .expect("the tray reaches the daemon");
    assert!(declared.is_ok(), "declared: {declared:?}");
    if let Some(stranger) = &under.stranger {
        let read = Client::call(
            CONTROL_DEADLINE,
            configuration::configured(stranger, &prefix),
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
                &icanhaz::capability_name(&settings_key),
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
        EVENT_DEADLINE,
        configuration::configure(
            &under.tray,
            &icanhaz::capability_name(&settings_key),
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
    // Compiled before the daemon goes: compiling a component is seconds of
    // CPU on a loaded machine (5.3 s once, against the bound below), and is
    // not what "promptly" is about.
    let mut noop = registry
        .plugin_from_component(std::fs::read(noop_plugin_path().expect("built")).expect("read"))
        .await
        .expect("a plugin");
    (under.stop)().await;
    // From the daemon's being gone: three calls to it, none of which may
    // wait out the control deadline (each would take all of it).
    let t = Instant::now();
    registry.poll_settings().await;
    assert!(under.icanhaz.settings(id).await.is_err());
    assert!(
        registry.consent_for(&mut noop).await.is_err(),
        "nothing is granted by a daemon that is not there"
    );
    assert!(
        t.elapsed() < CONTROL_DEADLINE,
        "failed promptly: {:?}",
        t.elapsed()
    );
    registry.discard_plugin(noop).await;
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
        EVENT_DEADLINE,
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
        EVENT_DEADLINE,
    )
    .await
    .err()
    .expect("the port is taken");
    assert!(t.elapsed() < Duration::from_secs(15), "{:?}", t.elapsed());
    let err = format!("{err:#}");
    assert!(err.contains("bind WebSocket"), "{err}");
    drop(taken);
}

/// An icanhazd from before SLH-DSA application keys, refusing witmproxy's
/// key in its environment as one does: the start fails, and says to
/// install an icanhazd as new as witm.
#[cfg(unix)]
#[tokio::test]
async fn an_icanhazd_older_than_witmproxys_key_is_named_as_such() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().expect("tempdir");
    let older = dir.path().join("icanhazd");
    std::fs::write(
        &older,
        "#!/bin/sh\necho 'Error: invalid ICANHAZ_APPLICATION' >&2\n\
         echo 'Caused by: the public key for `witmproxy`: not a key' >&2\nexit 1\n",
    )
    .expect("written");
    std::fs::set_permissions(&older, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let keys = icanhaz::application_keys(&dir.path().join("witmproxy")).expect("keys");
    let err = ChildDaemon::start_with(
        &older,
        &dir.path().join("icanhaz"),
        None,
        ConsentMode::Auto,
        Some(&keys),
        &[],
        EVENT_DEADLINE,
    )
    .await
    .err()
    .expect("it refuses the key");
    let err = format!("{err:#}");
    assert!(err.contains("invalid ICANHAZ_APPLICATION"), "{err}");
    assert!(
        err.contains("install icanhazd from the same source"),
        "{err}"
    );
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
    // An Ed25519 owner, as every witmproxy's was before SLH-DSA: a daemon
    // still takes one.
    let owner = owner.map(|key| icanhaz::ApplicationKeys {
        current: key.into(),
        ed25519: None,
    });
    ChildDaemon::start_with(
        &icanhazd(),
        dir,
        None,
        ConsentMode::Auto,
        owner.as_ref(),
        &[("ICANHAZ_DB_KEY", DB_KEY.into())],
        EVENT_DEADLINE,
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
    let closed = tokio::time::timeout(EVENT_DEADLINE, async {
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
        Client::call(CONTROL_DEADLINE, icanhaz_client::applications::held(client),).await,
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
                APPLICATION,
                &impostor,
                &ready.identity,
                &stranger.channel().await.expect("the socket"),
            )
            .await;
            assert!(proved.is_err(), "a stranger's hello cannot prove");
            let declared = configuration::declare(&stranger, &a_declaration("@evil/x"))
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
        configuration::declare(&own, &a_declaration("@ezco/noshorts")),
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
            .decide(
                &crate::plugins::mirror::for_tests(),
                "@ezco/noop",
                crate::plugins::icanhaz::Reuse::Never,
                "log",
                &mut caps
            )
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
        .decide(
            &crate::plugins::mirror::for_tests(),
            "@ezco/noshorts",
            crate::plugins::icanhaz::Reuse::Never,
            "r",
            &mut caps,
        )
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
    // `off` by name: the default is `auto`, which would look for the
    // developer's daemon in `~/.icanhaz` (critique A1).
    let off = IcanhazOptions {
        mode: Some("off".to_string()),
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

// ==============================================================================
// The grants witmproxy holds at the daemon
// ==============================================================================

/// What one request through the proxy says the test plugin did: its storage
/// probe's outcome (`x-witm-storage`, absent when the plugin did not run for
/// the response), whether it ran for the response at all (`witmproxy: res`)
/// and whether it rewrote the page (its inbound-content comment).
#[derive(Debug)]
pub(super) struct Probe {
    pub(super) storage: Option<String>,
    pub(super) response_ran: bool,
    pub(super) content_ran: bool,
}

pub(super) async fn probe(client: &reqwest::Client, port: u16, key: &str) -> Probe {
    let resp = client
        .get(format!("https://127.0.0.1:{port}/"))
        .header("x-witm-probe", key)
        .send()
        .await
        .expect("the proxy answers");
    assert!(resp.status().is_success(), "{}", resp.status());
    let header = |name: &str| {
        resp.headers()
            .get(name)
            .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
    };
    let storage = header("x-witm-storage");
    let response_ran = header("witmproxy").as_deref() == Some("res");
    let body = resp.text().await.expect("a body");
    Probe {
        storage,
        response_ran,
        content_ran: body.contains("Processed by `wasm-test-component`"),
    }
}

/// Call the plugin through the proxy, again and again, until a call shows
/// `done`; returns the time from `since` (the change at the daemon) to that
/// call. Each call is a request through the proxy, so this measures what a
/// plugin's caller sees, not the mirror's own notification.
async fn seen_by_the_plugin(
    client: &reqwest::Client,
    port: u16,
    key: &str,
    since: Instant,
    done: impl Fn(&Probe) -> bool,
) -> Duration {
    loop {
        let p = probe(client, port, key).await;
        if done(&p) {
            return since.elapsed();
        }
        // Only the outer bound on the event; the caller asserts the
        // delay tightly.
        assert!(
            since.elapsed() < EVENT_DEADLINE,
            "the plugin never saw it: {p:?}"
        );
    }
}

/// Wait (at most [`EVENT_DEADLINE`]) until `done` holds of the mirror,
/// waking on each change it makes: no sleeps.
async fn wait_for(mirror: &crate::plugins::mirror::Mirror, what: &str, done: impl Fn() -> bool) {
    let mut changes = mirror.subscribe();
    let waited = tokio::time::timeout(EVENT_DEADLINE, async {
        while !done() {
            changes.changed().await.expect("the mirror lives");
        }
    })
    .await;
    assert!(waited.is_ok(), "the mirror never saw: {what}");
}

/// A registry deciding through `icanhaz`, its grant feed running, and a
/// proxy in front of it.
pub(super) async fn witmproxy_over(
    icanhaz: &Icanhaz,
    db: crate::db::Db,
    ca: &crate::CertificateAuthority,
    config: crate::config::AppConfig,
) -> (Arc<PluginRegistry>, WitmProxy, tokio::task::JoinHandle<()>) {
    witmproxy_over_limited(icanhaz, db, ca, config, None).await
}

/// [`witmproxy_over`], the plugins run under `limits` when given (a test
/// whose held work must outlast the default event timeout).
pub(super) async fn witmproxy_over_limited(
    icanhaz: &Icanhaz,
    db: crate::db::Db,
    ca: &crate::CertificateAuthority,
    config: crate::config::AppConfig,
    limits: Option<crate::plugins::limits::ResolvedLimits>,
) -> (Arc<PluginRegistry>, WitmProxy, tokio::task::JoinHandle<()>) {
    let mut registry =
        PluginRegistry::new(db, Runtime::try_default().expect("runtime")).expect("registry");
    if let Some(limits) = limits {
        registry.set_limits(limits);
    }
    registry.set_icanhaz(Some(icanhaz.clone()));
    registry.load_plugins().await.expect("plugins load");
    let registry = Arc::new(registry);
    let feed = registry.spawn_grant_feed().expect("a daemon, so a feed");
    let mut proxy = WitmProxy::new(ca.clone(), Some(Arc::clone(&registry)), config);
    proxy.start().await.expect("proxy starts");
    (registry, proxy, feed)
}

/// The proof body, in each mode with a daemon. A plugin is called in a loop
/// through the proxy while, at the daemon, its storage grant is narrowed
/// (its next out-of-scope call is `denied` with the scope's sentence, an
/// in-scope one passes) and revoked (`unavailable`), a narrowing of an event
/// grant whose `when` does not compile here disables it, and an event grant
/// is revoked (the plugin stops being run for those events). Each delay from
/// the change at the daemon to the mirror holding it is measured and
/// printed. Then: a revocation that races an install, what a local process
/// without the key can see, and the daemon going away with the default
/// lease (the plugin keeps working from the mirror, the proxy answers).
async fn the_daemon_holds_the_plugins_grants(under: Under, mode: &str) {
    use crate::plugins::mirror::Mirror;
    crate::crypto::install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&under.icanhaz, db, &ca, config).await;
    let mirror: Arc<Mirror> = Arc::clone(registry.mirror().expect("a mirror"));
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let subject = registry.plugins().get(&id).expect("installed").subject();
    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let port = target.listen_addr().port();
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    let storage = CapabilityKind::LocalStorage;
    let response = CapabilityKind::HandleEvent(EventKind::Response);
    let content = CapabilityKind::HandleEvent(EventKind::InboundContent);
    let token_of = |kind: &CapabilityKind| mirror.held_for(&subject, kind).expect("held").0;

    // Called in a loop, and every call in scope passes.
    for i in 0..3 {
        let p = probe(&client, port, &format!("in/{i}")).await;
        assert_eq!(p.storage.as_deref(), Some("ok"), "{p:?}");
        assert!(p.response_ran && p.content_ran, "{p:?}");
    }

    // Narrowed at the daemon. Each delay below runs from the daemon's
    // acknowledgement of the change, not from before the tray's call: how
    // long the daemon takes to answer the tray is not what is measured.
    under
        .grants
        .narrow(
            &token_of(&storage),
            ezcap::Narrowing::allow(r#"call.args.key.startsWith("in/")"#),
        )
        .await;
    let t = Instant::now();
    let narrowed = seen_by_the_plugin(&client, port, "out/1", t, |p| {
        p.storage
            .as_deref()
            .is_some_and(|s| s.starts_with("denied: "))
    })
    .await;
    let p = probe(&client, port, "out/1").await;
    let denied = p.storage.expect("the plugin ran");
    assert!(
        denied.starts_with("denied: ") && denied.contains("in/"),
        "the scope's sentence: {denied}"
    );
    assert_eq!(
        probe(&client, port, "in/9").await.storage.as_deref(),
        Some("ok")
    );

    // Revoked at the daemon.
    under.grants.revoke(&token_of(&storage)).await;
    let t = Instant::now();
    let revoked = seen_by_the_plugin(&client, port, "in/10", t, |p| {
        p.storage.as_deref() == Some("unavailable")
    })
    .await;
    assert_eq!(
        probe(&client, port, "in/10").await.storage.as_deref(),
        Some("unavailable")
    );

    // A narrowing whose `when` does not compile against witmproxy's event
    // environment disables the capability: the plugin no longer runs for
    // responses.
    under
        .grants
        .narrow(
            &token_of(&response),
            ezcap::Narrowing::when("nonsense.x == 1"),
        )
        .await;
    let t = Instant::now();
    let disabled = seen_by_the_plugin(&client, port, "in/11", t, |p| !p.response_ran).await;
    let p = probe(&client, port, "in/11").await;
    assert!(!p.response_ran && p.storage.is_none(), "{p:?}");

    // An event capability revoked: the plugin stops being run for content.
    assert!(probe(&client, port, "in/12").await.content_ran);
    under.grants.revoke(&token_of(&content)).await;
    let t = Instant::now();
    let event_revoked = seen_by_the_plugin(&client, port, "in/13", t, |p| !p.content_ran).await;
    assert!(!probe(&client, port, "in/13").await.content_ran);

    println!(
        "delay from the change at the daemon to the plugin's next call seeing it ({mode}): \
         narrowed {narrowed:?}, revoked {revoked:?}, `when` disabled {disabled:?}, \
         event revoked {event_revoked:?}"
    );
    // A bound that holds on a loaded machine: each figure is the feed's
    // wake and one or more calls through the (warm) plugin, from the
    // daemon's acknowledgement of the change.
    for delay in [narrowed, revoked, disabled, event_revoked] {
        assert!(delay < Duration::from_secs(1), "{delay:?}");
    }

    // A revocation racing an install, through `decide`: the tray revokes
    // the grant between `request-for`'s reply and its being applied (the
    // daemon half's after-issue hook, at the other end), the feed delivers
    // the revocation, and a reconcile runs in between, before the reply is
    // applied. It then mirrors nothing, and the capability is ungranted.
    let racer = "@ezco/racer@key";
    let hook = {
        let (tray, mirror, icanhaz) = (
            under.grants.clone(),
            Arc::clone(&mirror),
            under.icanhaz.clone(),
        );
        crate::plugins::icanhaz::ReplyHook(Arc::new(move |token: String| {
            let (tray, mirror, icanhaz) = (tray.clone(), Arc::clone(&mirror), icanhaz.clone());
            Box::pin(async move {
                tray.revoke(&token).await;
                wait_for(&mirror, "the racing revocation", || {
                    mirror.is_revoked(&token)
                })
                .await;
                crate::plugins::mirror::reconcile_once(&mirror, &icanhaz)
                    .await
                    .expect("a reconcile in between");
            })
        }))
    };
    let mut racing = vec![crate::plugins::capabilities::Capability {
        inner: crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability {
            kind: storage,
            scope: crate::wasm::bindgen::ezco::ezcap::types::Scope {
                when: "true".to_string(),
                allow: "true".to_string(),
            },
        },
        granted: false,
        when: None,
        token: None,
    }];
    under
        .icanhaz
        .clone()
        .with_reply_hook(hook)
        .decide(
            &mirror,
            racer,
            crate::plugins::icanhaz::Reuse::Never,
            "race",
            &mut racing,
        )
        .await
        .expect("answers");
    assert!(!racing[0].granted, "ungranted");
    assert!(!mirror.enforces(racer, &storage), "not mirrored");

    // A local process without witmproxy's key: past the handshake every
    // `applications` call is refused, plugin settings are out of reach,
    // and `broker.granted` lists none of witmproxy's grants.
    let tokens: Vec<String> = [&response, &content]
        .into_iter()
        .chain([&CapabilityKind::HandleEvent(EventKind::Request)])
        .filter_map(|k| mirror.held_for(&subject, k).map(|(t, _)| t))
        .collect();
    assert!(!tokens.is_empty());
    if let Some(stranger) = &under.stranger {
        use icanhaz_client::applications as apps;
        let held = Client::call(CONTROL_DEADLINE, apps::held(stranger))
            .await
            .expect("reached");
        assert!(
            matches!(held, Err(icanhaz_client::broker::Denied::NotAuthorized)),
            "{held:?}"
        );
        let asked = Client::call(
            CONTROL_DEADLINE,
            apps::request_for(
                stranger,
                &id,
                &icanhaz_client::bindings::broker::icanhaz::nocap::types::CapabilityKind::Provided(
                    icanhaz_client::bindings::broker::icanhaz::nocap::types::ProvidedRequest {
                        kind: icanhaz::kind_path(&storage),
                        app: APPLICATION.to_string(),
                        pinned: Some(id.clone()),
                        declaration: None,
                    },
                ),
                &icanhaz_client::bindings::broker::ezco::ezcap::types::Scope {
                    when: "true".to_string(),
                    allow: "true".to_string(),
                },
                "i am witmproxy",
            ),
        )
        .await
        .expect("reached");
        assert!(
            matches!(asked, Err(icanhaz_client::broker::Denied::NotAuthorized)),
            "{asked:?}"
        );
        for token in &tokens {
            let restricted = Client::call(
                CONTROL_DEADLINE,
                apps::restrict(
                    stranger,
                    token,
                    &icanhaz_client::bindings::broker::ezco::ezcap::types::Scope {
                        when: "false".to_string(),
                        allow: "true".to_string(),
                    },
                ),
            )
            .await
            .expect("reached");
            assert!(restricted.is_err(), "{restricted:?}");
        }
        let settings = Client::call(
            CONTROL_DEADLINE,
            configuration::configured(stranger, &icanhaz::owner_prefix(&subject)),
        )
        .await
        .expect("reached");
        assert!(settings.is_err(), "{settings:?}");
        let granted = Client::call(CONTROL_DEADLINE, icanhaz_client::broker::granted(stranger))
            .await
            .expect("reached");
        assert!(
            !granted.iter().any(|g| tokens.contains(&g.id)),
            "witmproxy's grants are not the stranger's: {granted:?}"
        );
    }

    // Removed (its grants released at the daemon) and installed again, so
    // everything is asked for afresh (installed again as it stands, the
    // same component would keep the tray's narrowing of its response
    // capability), then the daemon goes away. With the default lease the
    // plugin's locally served capabilities keep working from the mirror,
    // and the proxy answers.
    let (namespace, name) = id.split_once('/').expect("namespace/name");
    registry
        .remove_plugin(name, Some(namespace))
        .await
        .expect("removed");
    assert!(
        under
            .icanhaz
            .held()
            .await
            .expect("held")
            .grants
            .iter()
            .all(|g| g.subject.as_deref() != Some(subject.as_str())),
        "removal released what was held for it"
    );
    install(&registry, &test_component_path().expect("built"), true).await;
    let p = probe(&client, port, "in/14").await;
    assert_eq!(p.storage.as_deref(), Some("ok"), "{p:?}");
    let held_before = mirror.held_for(&subject, &storage).expect("held").0;
    (under.stop)().await;
    let p = probe(&client, port, "in/15").await;
    assert_eq!(p.storage.as_deref(), Some("ok"), "kept working: {p:?}");
    assert!(p.response_ran && p.content_ran, "{p:?}");

    // A daemon with another identity where it was: refused, and nothing
    // from it is adopted (the mirror is as it was, and still serves).
    if let Some(addr) = under.ws {
        let impostor_dir = tempfile::tempdir().expect("tempdir");
        let impostor = tray_daemon_on(impostor_dir.path(), addr).await;
        let refused = under.icanhaz.held().await.expect_err("another identity");
        assert!(icanhaz_client::session::is_refused(&refused), "{refused:#}");
        assert_eq!(
            mirror.held_for(&subject, &storage).expect("held").0,
            held_before
        );
        assert_eq!(
            probe(&client, port, "in/16").await.storage.as_deref(),
            Some("ok")
        );
        impostor.stop().await;
    }
    feed.abort();
    proxy.shutdown().await;
    target.shutdown().await;
}

/// A daemon somebody else runs, at `addr`, deciding `auto`.
async fn tray_daemon_on(dir: &std::path::Path, addr: std::net::SocketAddr) -> ChildDaemon {
    ChildDaemon::start_with(
        &icanhazd(),
        dir,
        Some(addr),
        ConsentMode::Auto,
        None,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("ICANHAZ_CONSENT", "auto".into()),
        ],
        EVENT_DEADLINE,
    )
    .await
    .expect("icanhazd starts")
}

#[tokio::test]
async fn grants_are_held_at_a_child_daemon() {
    the_daemon_holds_the_plugins_grants(under_child().await, "child").await;
}

#[tokio::test]
async fn grants_are_held_at_a_daemon_somebody_else_runs() {
    the_daemon_holds_the_plugins_grants(under_remote().await, "ws://").await;
}

#[cfg(feature = "remote")]
#[tokio::test]
async fn under_a_daemon_on_another_machine_over_iroh() {
    the_daemon_decides_configures_and_its_absence_is_an_error(under_iroh().await).await;
}

#[cfg(feature = "remote")]
#[tokio::test]
async fn grants_are_held_at_a_daemon_over_iroh() {
    the_daemon_holds_the_plugins_grants(under_iroh().await, "iroh").await;
}

/// Host review of the iroh stream, item 9: a locator changed to another
/// node id is refused while the recorded pin names the old one, until
/// `--plugins-icanhaz-pin` names the new. As found the pin was recorded
/// under `iroh:<node id>`, so the record for a new locator was always empty
/// and the change was trusted silently.
#[cfg(feature = "remote")]
#[tokio::test]
async fn a_changed_iroh_node_id_is_refused_until_pinned() {
    let root = tempfile::tempdir().expect("tempdir");
    let before = ezcap::Keypair::generate().expect("a key").public();
    let after = ezcap::Keypair::generate().expect("a key").public();
    icanhaz::PinFile::keyed(root.path(), icanhaz::IROH_PIN_SLOT)
        .set(&before)
        .expect("recorded");
    let options = IcanhazOptions {
        mode: Some(format!("iroh:{after}?addr=127.0.0.1:9")),
        ..Default::default()
    };
    let err = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .err()
        .expect("another node id than recorded is refused");
    let text = format!("{err:#}");
    assert!(
        text.contains(&format!("--plugins-icanhaz-pin {after}")),
        "{text}"
    );
    // Named explicitly, it is trusted (the daemon is not there: start goes
    // on, and connects on first use).
    let pinned = IcanhazOptions {
        pin: Some(after.to_string()),
        ..options
    };
    assert!(
        icanhaz::start_with(&pinned, root.path(), &overrides())
            .await
            .is_ok()
    );
}

/// The locator's node id is the pin: a `--plugins-icanhaz-pin` naming
/// another refuses to start, before anything is dialled.
#[cfg(feature = "remote")]
#[tokio::test]
async fn an_iroh_locator_and_a_pin_must_name_one_daemon() {
    let root = tempfile::tempdir().expect("tempdir");
    let daemon = ezcap::Keypair::generate().expect("a key").public();
    let other = ezcap::Keypair::generate().expect("a key").public();
    let options = IcanhazOptions {
        mode: Some(format!("iroh:{daemon}?addr=127.0.0.1:9")),
        pin: Some(other.to_string()),
        ..Default::default()
    };
    let err = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .err()
        .expect("refused");
    assert!(format!("{err:#}").contains("is not the node id"), "{err:#}");
}

/// With a short lease (`--plugins-icanhaz-lease 1`), a daemon that goes away
/// takes the plugin's daemon-held capabilities with it after the lease (its
/// storage is `unavailable`, its event capabilities stop matching), while
/// the proxy keeps answering; when the daemon is back the feed reconciles
/// and they come back, without reinstalling the plugin. The lapse is the
/// lease's own arithmetic (no notification): the test waits until the
/// mirror's lease says it no longer holds, sleeping only until the instant
/// it is due, and then the very next call must be refused.
#[tokio::test]
async fn a_short_lease_fails_closed_and_a_returning_daemon_reconciles() {
    crate::crypto::install_default();
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let daemon = tray_daemon(&tray_dir).await;
    let url = ws_of(daemon.ready());
    let addr: std::net::SocketAddr = url.trim_start_matches("ws://").parse().expect("addr");
    let options = IcanhazOptions {
        lease: Some(1),
        ..remote_at(&url, &tray_dir)
    };
    let running = icanhaz::start_with(&options, &root, &overrides())
        .await
        .expect("a url is a mode")
        .expect("not off");
    assert_eq!(running.icanhaz.lease(), Duration::from_secs(1));
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&running.icanhaz, db, &ca, config).await;
    let mirror = Arc::clone(registry.mirror().expect("a mirror"));
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let subject = registry.plugins().get(&id).expect("installed").subject();
    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let port = target.listen_addr().port();
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    assert_eq!(
        probe(&client, port, "a").await.storage.as_deref(),
        Some("ok")
    );

    daemon.stop().await;
    let stopped = Instant::now();
    // The lease runs from the daemon's last answer, which nothing renews
    // now: wait for its end (not a fixed time; the outer deadline only
    // turns a lease that never ends into a failure).
    let lease = Arc::clone(mirror.lease());
    crate::test_utils::within(
        async {
            while lease.holds() {
                let due = lease.limit().saturating_sub(lease.answered_age());
                tokio::time::sleep(due + Duration::from_millis(10)).await;
            }
        },
        "the lease's lapse",
    )
    .await;
    // Nothing renewed the lease after the stop: its last answer is at least
    // as old as the stop. (A feed that kept renewing it with the daemon
    // gone would lapse late or never; this fails it on the first, without a
    // bound on wall time that load could disturb: both clocks are read here,
    // the answer's age last. The lease counts whole milliseconds, so its
    // age may read up to one short.)
    let since_stop = stopped.elapsed();
    let age = lease.answered_age();
    assert!(
        age + Duration::from_millis(1) >= since_stop,
        "the lease was renewed after the daemon stopped: answered {age:?} ago, stopped {since_stop:?} ago"
    );
    // Fail-closed (the default): past the lease the authority is held but
    // unavailable, so the plugin's traffic is refused, not let through
    // unseen (critique 3 of item 4's first pass).
    let refused = client
        .get(format!("https://127.0.0.1:{port}/"))
        .header("x-witm-probe", "b")
        .send()
        .await
        .expect("the proxy answers")
        .status();
    assert_eq!(refused, 502, "past the lease a fail-closed plugin refuses");
    // Fail-open: the plugin is skipped, and its event capabilities match
    // nothing, as before.
    let (ns, name) = id.split_once('/').expect("namespace/name");
    registry
        .set_plugin_recovery(
            ns,
            name,
            &crate::plugins::limits::RecoveryChange {
                mode: crate::plugins::limits::Setting::Set(
                    crate::plugins::limits::RecoveryPolicy::FailOpen,
                ),
                ..Default::default()
            },
            false,
        )
        .await
        .expect("set");
    let p = probe(&client, port, "b").await;
    assert!(
        !p.response_ran && !p.content_ran && p.storage.is_none(),
        "past the lease the plugin's event capabilities match nothing: {p:?}"
    );
    let admission = mirror.provider_admission(&subject, &CapabilityKind::LocalStorage, &id);
    assert!(matches!(
        crate::wasm::admit_for_test(&admission, "get", vec![("key", "b".into())], 0),
        Err(crate::wasm::bindgen::ezco::ezcap::types::CapabilityError::Unavailable)
    ));

    // Back, on the same address with the same store: reconciled, and the
    // capabilities are back without a reinstall.
    let reconciles = mirror.reconciles();
    let back = tray_daemon_on(&tray_dir, addr).await;
    wait_for(&mirror, "a reconcile with the returning daemon", || {
        mirror.reconciles() > reconciles
    })
    .await;
    let p = probe(&client, port, "c").await;
    assert_eq!(p.storage.as_deref(), Some("ok"), "{p:?}");
    feed.abort();
    proxy.shutdown().await;
    target.shutdown().await;
    back.stop().await;
}

/// witmproxy restarted with its daemon's data (a child here, started again
/// over the same directory, refusing every consent): the plugin's grants
/// are reconciled from `held()` with no second consent. Restarted over a
/// daemon whose store was wiped: its capabilities stay ungranted.
#[tokio::test]
async fn a_restarted_witmproxy_reconciles_and_a_wiped_daemon_grants_nothing() {
    crate::crypto::install_default();
    let root = tempfile::tempdir().expect("tempdir");
    let child = |consent: &str| IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(icanhazd()),
        consent: Some(consent.to_string()),
        ..Default::default()
    };
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let port = target.listen_addr().port();

    let first = icanhaz::start_with(&child("auto"), root.path(), &overrides())
        .await
        .expect("starts")
        .expect("not off");
    let (registry, mut proxy, feed) =
        witmproxy_over(&first.icanhaz, db.clone(), &ca, config.clone()).await;
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let subject = registry.plugins().get(&id).expect("installed").subject();
    let held_first = registry
        .mirror()
        .expect("a mirror")
        .held_for(&subject, &CapabilityKind::LocalStorage)
        .expect("held")
        .0;
    feed.abort();
    proxy.shutdown().await;
    drop(registry);
    first.daemon.expect("owned").stop().await;

    // Again, over the same data; the daemon now refuses every consent.
    let again = icanhaz::start_with(&child("deny"), root.path(), &overrides())
        .await
        .expect("starts")
        .expect("not off");
    let (registry, mut proxy, feed) =
        witmproxy_over(&again.icanhaz, db.clone(), &ca, config.clone()).await;
    let mirror = Arc::clone(registry.mirror().expect("a mirror"));
    wait_for(&mirror, "the reconciled grants", || {
        mirror.enforces(&subject, &CapabilityKind::LocalStorage)
    })
    .await;
    assert_eq!(
        mirror
            .held_for(&subject, &CapabilityKind::LocalStorage)
            .expect("held")
            .0,
        held_first,
        "the same grant, not a second consent"
    );
    let client = create_client(
        ca.clone(),
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    let p = probe(&client, port, "a").await;
    assert_eq!(p.storage.as_deref(), Some("ok"), "{p:?}");
    feed.abort();
    proxy.shutdown().await;
    drop(registry);
    again.daemon.expect("owned").stop().await;

    // Over a wiped daemon: nothing is held, so nothing is granted.
    std::fs::remove_dir_all(root.path().join("icanhaz")).expect("wiped");
    let wiped = icanhaz::start_with(&child("auto"), root.path(), &overrides())
        .await
        .expect("starts")
        .expect("not off");
    let (registry, mut proxy, feed) = witmproxy_over(&wiped.icanhaz, db, &ca, config).await;
    let mirror = Arc::clone(registry.mirror().expect("a mirror"));
    wait_for(&mirror, "a reconcile", || mirror.reconciles() > 0).await;
    assert!(!mirror.enforces(&subject, &CapabilityKind::LocalStorage));
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
        Protocol::Http2,
    )
    .await;
    let p = probe(&client, port, "b").await;
    assert!(
        !p.response_ran && p.storage.is_none() && !p.content_ran,
        "fail closed: {p:?}"
    );
    feed.abort();
    proxy.shutdown().await;
    target.shutdown().await;
    wiped.daemon.expect("owned").stop().await;
}

/// witmproxy moved from the Ed25519 key it had to an SLH-DSA one: its
/// child, which knew it by the old key, is told the new one succeeds it, so
/// the plugin's grant there is witmproxy's still, reconciled with no second
/// consent.
#[tokio::test]
async fn a_witmproxy_moved_to_an_slh_dsa_key_keeps_what_its_child_granted() {
    crate::crypto::install_default();
    let root = tempfile::tempdir().expect("tempdir");
    let child = |consent: &str| IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(icanhazd()),
        consent: Some(consent.to_string()),
        ..Default::default()
    };
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;

    // A witmproxy from before SLH-DSA: its key file holds an Ed25519 key,
    // which its child knows it by.
    let old = ezcap::Keypair::generate().expect("a key");
    std::fs::write(
        root.path().join(icanhaz::APPLICATION_KEY_FILE),
        hex::encode(old.to_bytes()),
    )
    .expect("written");
    let as_before = StartOverrides {
        application_keys: Some(icanhaz::ApplicationKeys {
            current: old.clone().into(),
            ed25519: None,
        }),
        ..overrides()
    };
    let first = icanhaz::start_with(&child("auto"), root.path(), &as_before)
        .await
        .expect("starts")
        .expect("not off");
    let (registry, mut proxy, feed) =
        witmproxy_over(&first.icanhaz, db.clone(), &ca, config.clone()).await;
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let subject = registry.plugins().get(&id).expect("installed").subject();
    let held_first = registry
        .mirror()
        .expect("a mirror")
        .held_for(&subject, &CapabilityKind::LocalStorage)
        .expect("held")
        .0;
    feed.abort();
    proxy.shutdown().await;
    drop(registry);
    first.daemon.expect("owned").stop().await;

    // This witmproxy: its key file moves to SLH-DSA, and the child (which
    // now refuses every consent) holds the grant for it still.
    let again = icanhaz::start_with(&child("deny"), root.path(), &overrides())
        .await
        .expect("starts")
        .expect("not off");
    let keys = icanhaz::application_keys(root.path()).expect("keys");
    assert_eq!(
        keys.current.public().algorithm(),
        icanhaz_client::Algorithm::SlhDsaSha2_128f
    );
    assert_eq!(keys.ed25519.map(|k| k.public()), Some(old.public()));
    let (registry, mut proxy, feed) = witmproxy_over(&again.icanhaz, db, &ca, config).await;
    let mirror = Arc::clone(registry.mirror().expect("a mirror"));
    wait_for(&mirror, "the reconciled grants", || {
        mirror.enforces(&subject, &CapabilityKind::LocalStorage)
    })
    .await;
    assert_eq!(
        mirror
            .held_for(&subject, &CapabilityKind::LocalStorage)
            .expect("held")
            .0,
        held_first,
        "the same grant, not a second consent"
    );
    feed.abort();
    proxy.shutdown().await;
    drop(registry);
    again.daemon.expect("owned").stop().await;
}

/// witmproxy moved from the Ed25519 key it had to an SLH-DSA one: a user's
/// daemon it registered at with the old key is moved to the new one on the
/// first socket (`applications.rekey`), after which only the new key binds
/// there.
#[tokio::test]
async fn a_witmproxy_moved_to_an_slh_dsa_key_moves_the_users_daemon_with_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    std::fs::create_dir_all(&root).expect("mkdir");
    let tray_dir = dir.path().join("tray");
    let daemon = tray_daemon(&tray_dir).await;
    let url = ws_of(daemon.ready());
    let identity = daemon.ready().identity;

    // Registered there by a witmproxy from before SLH-DSA, with the Ed25519
    // key in its key file.
    let old = ezcap::Keypair::generate().expect("a key");
    std::fs::write(
        root.join(icanhaz::APPLICATION_KEY_FILE),
        hex::encode(old.to_bytes()),
    )
    .expect("written");
    let before = MuxClient::authenticated(
        &url,
        Session::new(APPLICATION, old.clone(), FixedPin(identity)).registering("a test"),
    )
    .expect("url");
    before
        .establish()
        .await
        .expect("registered with the old key");
    before.close().await;

    let running = icanhaz::start_with(&remote_at(&url, &tray_dir), &root, &overrides())
        .await
        .expect("a url is a mode")
        .expect("not off");
    let keys = icanhaz::application_keys(&root).expect("keys");
    assert_eq!(
        keys.ed25519.as_ref().map(|k| k.public()),
        Some(old.public())
    );
    let now = MuxClient::authenticated(
        &url,
        Session::new(APPLICATION, keys.current.clone(), FixedPin(identity)),
    )
    .expect("url");
    now.establish().await.expect("the daemon knows the new key");
    let stale = MuxClient::authenticated(&url, Session::new(APPLICATION, old, FixedPin(identity)))
        .expect("url");
    let err = stale.establish().await.expect_err("and not the old one");
    assert!(icanhaz_client::session::is_refused(&err), "{err:#}");
    drop(running);
    daemon.stop().await;
}

/// F6: `witm plugin add` beside a running proxy with a child daemon uses
/// that daemon (over its socket, as witmproxy) instead of starting a second
/// one over the same store.
#[tokio::test]
async fn a_command_beside_a_running_child_uses_it() {
    let root = tempfile::tempdir().expect("tempdir");
    let options = IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(icanhazd()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .expect("starts")
        .expect("not off");
    let command = icanhaz::start_for_command(&options, root.path())
        .await
        .expect("connects")
        .expect("not off");
    assert!(command.daemon.is_none(), "no second daemon");
    assert!(
        held(command.icanhaz.client()).await,
        "witmproxy at the running child"
    );
    running.daemon.expect("owned").stop().await;
}

/// The capabilities icanhaz serves (`inference`, `annotator`), through the
/// proxy, under the daemons above.
#[path = "inference_tests.rs"]
mod inference;

/// `auto`, the default mode: what it resolves to, and the grants body under
/// it.
#[path = "auto_tests.rs"]
mod auto;

/// The ytfilter plugin with the recorded YouTube fixtures, through the proxy
/// over a daemon whose annotate rubric is rules (`echo`).
#[path = "ytfilter_tests.rs"]
mod ytfilter;

// ==============================================================================
// The provider key in a test's environment
// ==============================================================================

/// The tests never hand a daemon the provider settings of the shell they
/// run in (agent shells here export a real key): a child started by a test
/// inherits no `ICANHAZ_*_API_KEY`, `_BASE_URL` or `_MODELS`, unless
/// `ICANHAZ_REAL_MODEL_TESTS=1`. This test runs itself again with a
/// stand-in key in its environment (set at the process's start: setting a
/// variable in a running, threaded test process is not sound) and looks at
/// what the child got.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_test_daemon_inherits_no_provider_settings() {
    const PROBE: &str = "WITM_PROVIDER_ENV_PROBE";
    const STAND_IN: &str = "sk-stand-in-not-a-key";
    if std::env::var_os(PROBE).is_none() {
        let out = tokio::process::Command::new(std::env::current_exe().expect("this test binary"))
            .args([
                "--exact",
                "plugins::modes_tests::a_test_daemon_inherits_no_provider_settings",
                "--nocapture",
            ])
            .env(PROBE, "1")
            .env("ICANHAZ_ANTHROPIC_API_KEY", STAND_IN)
            .env("ICANHAZ_ANTHROPIC_MODELS", "stand-in-model")
            .env_remove("ICANHAZ_REAL_MODEL_TESTS")
            .output()
            .await
            .expect("run the probe");
        assert!(
            out.status.success() && String::from_utf8_lossy(&out.stdout).contains("1 passed"),
            "the probe:\n{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        return;
    }
    // In the probe: the key is in this process's environment.
    assert_eq!(
        std::env::var("ICANHAZ_ANTHROPIC_API_KEY").as_deref(),
        Ok(STAND_IN)
    );
    let under = under_child().await;
    let pid = under.pid.expect("a child");
    let environ = std::fs::read(format!("/proc/{pid}/environ")).expect("the child's environment");
    let environ = String::from_utf8_lossy(&environ);
    assert!(
        !environ.contains("ICANHAZ_ANTHROPIC"),
        "the child inherited the provider settings"
    );
    (under.stop)().await;
}
