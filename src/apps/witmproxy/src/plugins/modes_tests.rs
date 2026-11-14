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
use icanhaz_client::{CONTROL_DEADLINE, Client, configuration};

use crate::config::IcanhazOptions;
use crate::plugins::icanhaz::{self, Icanhaz, StartOverrides};
use crate::plugins::icanhaz_daemon::{ANY_LOOPBACK_PORT, ChildDaemon, ConsentMode};
use crate::test_utils::{
    Protocol, create_ca_and_config, create_client, create_db, create_html_server, noop_plugin_path,
    noshorts_plugin_path, test_component_path,
};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{CapabilityKind, EventKind};
use crate::{PluginRegistry, Runtime, WitmProxy};

/// A daemon under test: the client witmproxy uses, a second client standing
/// in for the tray app, and how to stop the daemon.
struct Under {
    icanhaz: Icanhaz,
    tray: Client,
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

/// `child`, through `start`: the binary named, the data directory the
/// default (`<instance root>/icanhaz`), the bind the default (a free port).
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
    let url = ws_of(daemon.ready());
    Under {
        icanhaz: running.icanhaz,
        tray: Client::mux(&url).expect("url"),
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: root,
    }
}

/// `ws://`: a daemon somebody else runs (here `icanhazd` with its
/// configuration open, as the tray's is), reached through `start`.
async fn under_remote() -> Under {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = ChildDaemon::start_with(
        &icanhazd(),
        dir.path(),
        ANY_LOOPBACK_PORT,
        ConsentMode::Auto,
        &[
            ("ICANHAZ_DB_KEY", DB_KEY.into()),
            ("ICANHAZ_CONFIGURATION_APPLICATIONS_ONLY", "0".into()),
        ],
    )
    .await
    .expect("icanhazd starts");
    let url = ws_of(daemon.ready());
    let options = IcanhazOptions {
        mode: Some(url.clone()),
        // Not an owned daemon: these are not read, so not refused.
        bind: Some("0.0.0.0:1".to_string()),
        consent: Some("whatever".to_string()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, dir.path(), &overrides())
        .await
        .expect("a url is a mode")
        .expect("not off");
    assert!(running.daemon.is_none(), "witmproxy owns nothing here");
    Under {
        icanhaz: running.icanhaz,
        tray: Client::mux(&url).expect("url"),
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

    // Its settings are declared at the daemon, where they live there; a
    // child keeps them in witmproxy (its configuration is for applications,
    // and witmproxy is not one on its socket yet), and a local process on
    // its port reads nothing.
    let at_daemon = under.icanhaz.settings_at_daemon();
    let prefix = icanhaz::owner_prefix(&id);
    let declared = Client::call(
        CONTROL_DEADLINE,
        configuration::configured(&under.tray, (), &prefix),
    )
    .await
    .expect("the tray reaches the daemon");
    if at_daemon {
        assert!(declared.is_ok(), "declared: {declared:?}");
    } else {
        assert!(
            matches!(&declared, Err(e) if e.starts_with("not-authorized")),
            "a stranger reads nothing: {declared:?}"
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
    if !at_daemon {
        stop_and_see_calls_fail(under, &registry, &id, &client, port, true).await;
        target.shutdown().await;
        return;
    }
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

    stop_and_see_calls_fail(under, &registry, &id, &client, port, false).await;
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
    css: bool,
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
    assert_eq!(page(client, port).await.contains(CSS), css);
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
        ANY_LOOPBACK_PORT,
        ConsentMode::Auto,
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
        addr,
        ConsentMode::Auto,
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

/// A child that dies is not redialled: whoever takes its port next is not
/// the daemon witmproxy started. Calls fail at once.
#[tokio::test]
async fn a_dead_child_is_not_redialled() {
    let dir = tempfile::tempdir().expect("tempdir");
    let daemon = ChildDaemon::start_with(
        &icanhazd(),
        dir.path(),
        ANY_LOOPBACK_PORT,
        ConsentMode::Auto,
        &[("ICANHAZ_DB_KEY", DB_KEY.into())],
    )
    .await
    .expect("icanhazd starts");
    let client = daemon.client();
    let icanhaz = Icanhaz::new(Client::Mux(client.clone()));
    assert!(
        icanhaz.settings("@ezco/none").await.is_err(),
        "refused, but reached"
    );
    let opened = client.sockets_opened();
    let pid = daemon.pid().expect("a pid");
    let killed = std::process::Command::new("kill")
        .args(["-9", &pid.to_string()])
        .status()
        .expect("kill");
    assert!(killed.success());
    let closed = tokio::time::timeout(Duration::from_secs(10), async {
        while !client.is_closed() {
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert!(closed.is_ok(), "the watcher saw the child go");
    let t = Instant::now();
    assert!(icanhaz.settings("@ezco/none").await.is_err());
    assert!(t.elapsed() < Duration::from_secs(1));
    assert_eq!(client.sockets_opened(), opened, "nothing redialled");
    daemon.stop().await;
}

#[test]
fn the_binary_is_the_named_one_else_beside_witm_else_on_path() {
    use crate::plugins::icanhaz_daemon::daemon_binary;
    let named = PathBuf::from("/opt/icanhaz/icanhazd");
    assert_eq!(daemon_binary(Some(&named)), named);
    // The test binary has no `icanhazd` beside it.
    assert_eq!(daemon_binary(None), PathBuf::from("icanhazd"));
}

#[tokio::test]
async fn a_child_needs_a_listener_and_off_needs_nothing() {
    let root = tempfile::tempdir().expect("tempdir");
    let child = IcanhazOptions {
        mode: Some("child".to_string()),
        bind: Some("none".to_string()),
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
