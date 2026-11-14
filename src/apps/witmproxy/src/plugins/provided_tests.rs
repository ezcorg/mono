// SPDX-License-Identifier: AGPL-3.0-only
//! `provided.md`'s proof, witmproxy's side: witmproxy serves
//! `witmproxy:host` (one plugin's storage, the installed plugins) through a
//! real daemon in every mode with one, and a second client that is not
//! witmproxy (an anonymous local program on the daemon's socket) uses it
//! with grants of the `provided` kind.
//!
//! The daemon is `icanhazd` (a child of witmproxy's, or one somebody else
//! runs) or, with the `embedded` feature, the daemon in this process;
//! witmproxy is this process, its registry and proxy as `witm run` builds
//! them. The plugin writing the storage is `wasm-test-component`'s storage
//! probe (`x-witm-probe: <key>` writes `<key>` = `1`), called through the
//! proxy. Every "cannot" of the brief is tried here: another plugin's pin,
//! no argument naming a plugin, no pin, a clause, a revoked grant, the
//! provider gone mid-call.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use icanhaz_client::bindings::broker::ezco::ezcap::types::Scope;
use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
    CapabilityKind as WireKind, ProvidedRequest,
};
use icanhaz_client::{CONTROL_DEADLINE, CallContext, CallError, Client, Holder};

use super::modes_tests::{
    Under, install, overrides, probe, under_child_consenting, under_remote, witmproxy_over,
};
use crate::plugins::icanhaz;
use crate::plugins::icanhaz_daemon::APPLICATION;
use crate::plugins::provided::{PLUGIN_STORAGE, PLUGINS};
use crate::test_utils::{
    Protocol, create_ca_and_config, create_client, create_db, create_html_server, noop_plugin_path,
    test_component_path,
};

mod caller {
    wit_bindgen_wrpc::generate!({ world: "caller", path: "wit/host" });
}
use caller::witmproxy::host::{plugin_storage, plugins};

/// Past the daemon's own deadline for a forwarded call (10 s): what the
/// caller waits for at most.
const CALL: Duration = Duration::from_secs(15);

/// A grant of `kind` at witmproxy, pinned to `pinned`, under `allow`, for
/// the second client: consent at the daemon (which says yes, as the human
/// would).
async fn grant(
    stranger: &Client,
    kind: &str,
    pinned: Option<&str>,
    allow: &str,
) -> Result<String, String> {
    let want = WireKind::Provided(ProvidedRequest {
        kind: kind.to_string(),
        app: APPLICATION.to_string(),
        pinned: pinned.map(str::to_string),
        declaration: None,
    });
    let scope = Scope {
        when: "true".to_string(),
        allow: allow.to_string(),
    };
    Client::call(
        CONTROL_DEADLINE,
        icanhaz_client::broker::request_scoped(stranger, (), &want, &scope, "a test", None),
    )
    .await
    .expect("the second client reaches the daemon")
    .map(|g| g.token)
    .map_err(|d| format!("{d:?}"))
}

fn refused<T: std::fmt::Debug>(call: Result<T, CallError>, what: &str) {
    assert!(
        matches!(call, Err(CallError::Unreachable(_))),
        "{what}: refused at the daemon, nothing forwarded: {call:?}"
    );
}

/// The proof body, in each mode with a daemon that forwards (not iroh).
/// Returns what the restart test needs: the registry's database.
async fn witmproxy_serves_through_the_daemon(under: Under) -> crate::db::Db {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&under.icanhaz, db.clone(), &ca, config).await;
    under.icanhaz.serve(&registry);
    let stranger = under
        .stranger
        .clone()
        .expect("a socket a local program can use");

    // The plugin writes `seen/a` through its own storage, as it runs.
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
        probe(&client, port, "seen/a").await.storage.as_deref(),
        Some("ok")
    );

    // The second client, granted that plugin's storage, reads it back
    // through the daemon, and lists it.
    let storage = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("granted");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &storage, "seen/a"))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(got.as_deref(), Some(&b"1"[..]), "what the plugin wrote");
    let keys = Client::call(CALL, plugin_storage::keys(&stranger, (), &storage, "seen/"))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(keys, ["seen/a"]);
    // Written from outside, read by the plugin's storage itself; removed.
    let value = bytes::Bytes::from_static(b"from outside");
    Client::call(
        CALL,
        plugin_storage::set(&stranger, (), &storage, "seen/b", &value),
    )
    .await
    .expect("forwarded")
    .expect("written");
    let plugin = registry.plugins().get(&id).expect("installed").clone();
    assert_eq!(
        registry.storage_for_test(&plugin).get("seen/b").await,
        Some(value.clone()),
        "the plugin's own storage, not a copy"
    );
    for was in [true, false] {
        let deleted = Client::call(
            CALL,
            plugin_storage::delete(&stranger, (), &storage, "seen/b"),
        )
        .await
        .expect("forwarded")
        .expect("served");
        assert_eq!(deleted, was);
    }

    // A grant pinned to another plugin reads that plugin's storage, empty
    // here, never this one's.
    let noop = install(&registry, &noop_plugin_path().expect("built"), false).await;
    let noop_subject = registry.plugins().get(&noop).expect("installed").subject();
    let other = grant(&stranger, PLUGIN_STORAGE, Some(&noop_subject), "true")
        .await
        .expect("granted");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &other, "seen/a"))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(got, None, "another plugin's storage");
    let keys = Client::call(CALL, plugin_storage::keys(&stranger, (), &other, ""))
        .await
        .expect("forwarded")
        .expect("served");
    assert!(keys.is_empty(), "{keys:?}");
    // The same id under another publisher's key is another subject, and
    // names no installed plugin: an error, not an empty store.
    let impostor = format!("{id}@{}", "0".repeat(32));
    let nobody = grant(&stranger, PLUGIN_STORAGE, Some(&impostor), "true")
        .await
        .expect("granted: consent decides, the daemon does not know plugins");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &nobody, "seen/a"))
        .await
        .expect("forwarded");
    assert!(
        matches!(&got, Err(why) if why.contains("no installed plugin")),
        "{got:?}"
    );

    // No argument names a plugin: every parameter after the grant is a key,
    // a value or a prefix, in the very WIT the daemon serves by.
    let resolve = ezcap::env::resolve_package(icanhaz::DECLARED_WIT).expect("the declaration");
    let parts = ezcap::Kind::new(PLUGIN_STORAGE).parse().expect("a kind");
    let iface = ezcap::env::find_interface(
        &resolve,
        &parts.package,
        &parts.interface,
        parts.version.as_deref(),
    )
    .expect("served");
    for (name, func) in &resolve.interfaces[iface].functions {
        let params: Vec<&str> = func.params.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(params[0], "grant", "{name}");
        assert!(
            params[1..]
                .iter()
                .all(|p| ["key", "value", "prefix"].contains(p)),
            "{name}: {params:?}"
        );
    }
    // Nor does the first: a caller passing a call context of its own,
    // naming the plugin, has passed no token, and nothing is forwarded.
    let forged = CallContext {
        v: CallContext::VERSION,
        pinned: Some(subject.clone()),
        holder: Holder {
            kind: "installed-app".to_string(),
            id: "witmproxy".to_string(),
        },
        grant: CallContext::grant_digest(&storage),
    }
    .to_json();
    refused(
        Client::call(CALL, plugin_storage::get(&stranger, (), &forged, "seen/a")).await,
        "a forged call context",
    );

    // A grant with no pin is refused before any consent.
    let unpinned = grant(&stranger, PLUGIN_STORAGE, None, "true").await;
    assert!(unpinned.is_err(), "no pin: {unpinned:?}");

    // A clause on the key: in it, served; outside it, refused at the gate.
    let seen = grant(
        &stranger,
        &format!("{PLUGIN_STORAGE}.get"),
        Some(&subject),
        r#"call.args.key.startsWith("seen/")"#,
    )
    .await
    .expect("granted");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &seen, "seen/a"))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(got.as_deref(), Some(&b"1"[..]));
    refused(
        Client::call(CALL, plugin_storage::get(&stranger, (), &seen, "other")).await,
        "outside the clause",
    );
    refused(
        Client::call(CALL, plugin_storage::keys(&stranger, (), &seen, "seen/")).await,
        "a grant of `get` is not one of `keys`",
    );

    // The installed plugins: id, publisher, version, what each holds.
    let list = grant(&stranger, PLUGINS, None, "true")
        .await
        .expect("granted");
    let installed = Client::call(CALL, plugins::installed(&stranger, (), &list))
        .await
        .expect("forwarded")
        .expect("served");
    let mine = installed
        .iter()
        .find(|p| p.id == id)
        .expect("the test component is listed");
    assert_eq!(format!("{}@{}", mine.id, mine.publisher), subject);
    assert_eq!(mine.publisher, plugin.publisher_fingerprint());
    assert_eq!(mine.version, plugin.version);
    assert!(mine.enabled);
    assert!(
        mine.capabilities
            .iter()
            .any(|c| c == "witmproxy:plugin/capabilities.local-storage-client"),
        "{:?}",
        mine.capabilities
    );
    assert!(installed.iter().any(|p| p.id == noop));
    // Read-only: a `plugins` grant is no storage grant.
    refused(
        Client::call(CALL, plugin_storage::get(&stranger, (), &list, "seen/a")).await,
        "a plugins grant on storage",
    );

    // Revoked at the daemon: the next call is refused.
    Client::call(
        CONTROL_DEADLINE,
        icanhaz_client::broker::revoke(&stranger, (), &storage),
    )
    .await
    .expect("revoked");
    refused(
        Client::call(CALL, plugin_storage::get(&stranger, (), &storage, "seen/a")).await,
        "a revoked grant",
    );

    feed.abort();
    target.shutdown().await;
    proxy.shutdown().await;
    (under.stop)().await;
    db
}

#[tokio::test]
async fn served_through_a_child_daemon() {
    // `test-yes`: the human approves the second client's requests (the
    // default consent refuses every kind not proposed for a plugin).
    witmproxy_serves_through_the_daemon(under_child_consenting(Some("test-yes")).await).await;
}

#[tokio::test]
async fn served_through_a_daemon_somebody_else_runs() {
    witmproxy_serves_through_the_daemon(under_remote().await).await;
}

/// `embedded`, with a loopback listener so a second program has a socket:
/// served over the in-memory transport.
#[cfg(feature = "embedded")]
#[tokio::test]
async fn served_through_an_embedded_daemon() {
    use super::modes_tests::{Configure, TrayGrants};
    use crate::config::IcanhazOptions;
    let root = tempfile::tempdir().expect("tempdir");
    let options = IcanhazOptions {
        mode: Some("embedded".to_string()),
        consent: Some("test-yes".to_string()),
        bind: Some("127.0.0.1:0".to_string()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .expect("the daemon embeds")
        .expect("not off");
    let daemon = running.daemon.expect("witmproxy owns it");
    let crate::plugins::icanhaz_daemon::Daemon::Embedded(embedded) = &daemon else {
        panic!("an embedded daemon")
    };
    let ws = daemon.ready().ws.clone().expect("a listener");
    let (config, providers) = embedded.configuration();
    let under = Under {
        tray: running.icanhaz.client().clone(),
        grants: TrayGrants::Store(
            Arc::clone(embedded.grants()),
            Arc::clone(embedded.pairings()),
        ),
        stranger: Some(Client::mux(&ws).expect("url")),
        ws: None,
        configure: Configure::InProcess(Arc::clone(config), Arc::clone(providers)),
        pid: None,
        icanhaz: running.icanhaz,
        stop: Box::new(move || Box::pin(daemon.stop())),
        _dir: root,
    };
    witmproxy_serves_through_the_daemon(under).await;
}

// ==============================================================================
// witmproxy going away and coming back
// ==============================================================================

/// witmproxy stops while a call is in flight (its socket to the daemon
/// closes): the caller has an error well within the daemon's deadline, and
/// the handler hears the reset. witmproxy starts again against the same
/// daemon: the same grant is served again with no step by anyone (its
/// storage is in memory, so what the plugin wrote went with the process).
#[tokio::test]
async fn a_provider_that_goes_mid_call_fails_the_call_and_is_served_again_when_back() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let daemon = super::modes_tests::tray_daemon(&tray_dir).await;
    let url = super::modes_tests::ws_of(daemon.ready());
    let options = super::modes_tests::remote_at(&url, &tray_dir);
    let stranger = Client::mux(&url).expect("url");

    let first = icanhaz::start_with(&options, &root, &overrides())
        .await
        .expect("started")
        .expect("not off")
        .icanhaz;
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&first, db.clone(), &ca, config.clone()).await;
    first.serve(&registry);
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let subject = registry.plugins().get(&id).expect("installed").subject();
    let storage = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("granted");
    let value = bytes::Bytes::from_static(b"v");
    Client::call(
        CALL,
        plugin_storage::set(&stranger, (), &storage, "k", &value),
    )
    .await
    .expect("forwarded")
    .expect("written");

    // A call held in witmproxy's handler, then witmproxy's socket closed.
    let serving = Arc::clone(first.provided().expect("serving"));
    let stall = serving.stall().await;
    let call = tokio::spawn({
        let stranger = stranger.clone();
        let storage = storage.clone();
        async move {
            let t = Instant::now();
            let got = Client::call(CALL, plugin_storage::get(&stranger, (), &storage, "k")).await;
            (got, t.elapsed())
        }
    });
    let t = Instant::now();
    while serving.stalled() == 0 {
        assert!(t.elapsed() < CALL, "the call never reached witmproxy");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let Client::Mux(mux) = first.client() else {
        panic!("a socket")
    };
    mux.close().await;
    let (got, took) = call.await.expect("the call's task");
    refused(got, "a call whose provider went");
    assert!(
        took < Duration::from_secs(10),
        "within the daemon's deadline: {took:?}"
    );
    let t = Instant::now();
    while serving.resets() == 0 {
        assert!(
            t.elapsed() < Duration::from_secs(5),
            "the held handler was told"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    drop(stall);
    feed.abort();
    proxy.shutdown().await;
    drop(registry);
    drop(first);

    // Started again, over the same database: the plugin is loaded, the
    // route follows the new socket, and the grant is good.
    let second = icanhaz::start_with(&options, &root, &overrides())
        .await
        .expect("started again")
        .expect("not off")
        .icanhaz;
    let (registry, mut proxy, feed) = witmproxy_over(&second, db, &ca, config).await;
    second.serve(&registry);
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &storage, "k"))
        .await
        .expect("served again")
        .expect("served");
    assert_eq!(got, None, "storage is in memory: it went with the process");
    Client::call(
        CALL,
        plugin_storage::set(&stranger, (), &storage, "k", &value),
    )
    .await
    .expect("forwarded")
    .expect("written");
    let plugin = registry.plugins().get(&id).expect("loaded").clone();
    assert_eq!(
        registry.storage_for_test(&plugin).get("k").await,
        Some(value)
    );
    feed.abort();
    proxy.shutdown().await;
    daemon.stop().await;
}

/// A one-off command (`witm plugin add`) beside the running proxy connects
/// as witmproxy and declares its kinds, but serves nothing: the daemon's
/// route stays with the proxy, and outlives the command's socket.
#[tokio::test]
async fn a_one_off_command_leaves_the_route_with_the_proxy() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("witmproxy");
    let tray_dir = dir.path().join("tray");
    let daemon = super::modes_tests::tray_daemon(&tray_dir).await;
    let url = super::modes_tests::ws_of(daemon.ready());
    let options = super::modes_tests::remote_at(&url, &tray_dir);
    let stranger = Client::mux(&url).expect("url");
    let proxy_side = icanhaz::start_with(&options, &root, &overrides())
        .await
        .expect("started")
        .expect("not off")
        .icanhaz;
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&proxy_side, db, &ca, config).await;
    proxy_side.serve(&registry);
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let subject = registry.plugins().get(&id).expect("installed").subject();
    let storage = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("granted");

    let command = icanhaz::start_for_command(&options, &root)
        .await
        .expect("connected")
        .expect("not off")
        .icanhaz;
    assert!(command.provided().is_none(), "a command serves nothing");
    command
        .declare_kinds()
        .await
        .expect("declared, as `decide` does");
    let Client::Mux(mux) = command.client() else {
        panic!("a socket")
    };
    mux.close().await;
    drop(command);

    let keys = Client::call(CALL, plugin_storage::keys(&stranger, (), &storage, ""))
        .await
        .expect("still forwarded to the proxy")
        .expect("served");
    assert!(keys.is_empty(), "{keys:?}");
    feed.abort();
    proxy.shutdown().await;
    daemon.stop().await;
}

/// The second client as a person uses it: the `icanhaz` command line,
/// against a daemon somebody else runs (here with consent `auto`, the
/// human saying yes), reading what the plugin wrote.
#[tokio::test]
async fn the_command_line_reads_a_plugins_storage_through_the_daemon() {
    let icanhaz_bin = super::modes_tests::icanhazd().with_file_name("icanhaz");
    assert!(
        icanhaz_bin.is_file(),
        "{} is missing: `cargo build -p icanhaz-host --bin icanhaz`",
        icanhaz_bin.display()
    );
    let _ = rustls::crypto::ring::default_provider().install_default();
    let under = under_remote().await;
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&under.icanhaz, db, &ca, config).await;
    under.icanhaz.serve(&registry);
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
        probe(&client, port, "seen/cli").await.storage.as_deref(),
        Some("ok")
    );
    let ws = format!("ws://{}", under.ws.expect("a WebSocket"));
    // Awaited, never waited on: witmproxy answers on this runtime, so a
    // blocking wait here would stall the very call it waits for.
    let run = async |args: &[&str]| {
        let out = tokio::process::Command::new(&icanhaz_bin)
            .args(["witmproxy"])
            .args(args)
            .args(["--daemon", &ws])
            .env("HOME", "/nonexistent")
            .output()
            .await
            .expect("run icanhaz");
        (
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )
    };
    let (ok, out, err) = run(&["storage", "get", "--plugin", &subject, "seen/cli"]).await;
    assert!(ok, "{err}");
    assert_eq!(out, "1");
    let (ok, out, err) = run(&["storage", "keys", "--plugin", &subject, "seen/"]).await;
    assert!(ok, "{err}");
    assert_eq!(out, "seen/cli\n");
    let (ok, out, err) = run(&["plugins"]).await;
    assert!(ok, "{err}");
    assert!(out.contains(&format!("\"subject\":\"{subject}\"")), "{out}");
    // Outside the clause the command asks for: refused, and said so.
    let (ok, _, err) = run(&[
        "storage",
        "get",
        "--plugin",
        &subject,
        "seen/cli",
        "--allow",
        r#"call.args.key.startsWith("other/")"#,
    ])
    .await;
    assert!(!ok);
    assert!(err.contains("did not forward"), "{err}");
    feed.abort();
    target.shutdown().await;
    proxy.shutdown().await;
    (under.stop)().await;
}
