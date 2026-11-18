// SPDX-License-Identifier: AGPL-3.0-only
//! `provided.md`'s proof, witmproxy's side: witmproxy serves
//! `witmproxy:host` (one plugin's storage, the installed plugins) through a
//! real daemon in every mode with one, and a second client that is not
//! witmproxy (an anonymous local program on the daemon's socket) uses it
//! with grants of the `provided` kind.
//!
//! The daemon is `icanhazd` (a child of witmproxy's, or one somebody else
//! runs); witmproxy is this process, its registry and proxy as `witm run` builds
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
    noshorts_plugin_path, test_component_path,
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

/// The call ended with no reply: refused at the daemon's gate, or not
/// forwarded at all. Alone this cannot tell the two apart (review item 4),
/// so [`refused`] follows it with an admitted call.
fn unanswered<T: std::fmt::Debug>(call: Result<T, CallError>, what: &str) {
    assert!(
        matches!(call, Err(CallError::Unreachable(_))),
        "{what}: refused at the daemon, nothing forwarded: {call:?}"
    );
}

/// [`unanswered`], and then an admitted call on `up` (a `plugins` grant)
/// served: the route is up, so the call before was refused, not lost.
async fn refused<T: std::fmt::Debug>(
    call: Result<T, CallError>,
    what: &str,
    stranger: &Client,
    up: &str,
) {
    unanswered(call, what);
    let served = Client::call(CALL, plugins::installed(stranger, (), up)).await;
    assert!(
        matches!(served, Ok(Ok(_))),
        "{what}: the route is up after the refusal: {served:?}"
    );
}

/// `plugin` installed with its capabilities granted as proposed, after
/// `edit` (tests: a quota, a huge manifest string).
async fn install_edited(
    registry: &crate::PluginRegistry,
    path: &str,
    edit: impl FnOnce(&mut crate::plugins::WitmPlugin),
) -> String {
    let bytes = std::fs::read(path).expect("plugin built");
    let mut plugin = registry
        .plugin_from_component(bytes)
        .await
        .expect("a plugin");
    registry
        .consent_for(&mut plugin)
        .await
        .expect("the daemon decides");
    edit(&mut plugin);
    let id = plugin.id();
    registry.register_plugin(plugin).await.expect("registered");
    id
}

/// The proof body, in each mode with a daemon that forwards (not iroh).
/// Returns what the restart test needs: the registry's database.
async fn witmproxy_serves_through_the_daemon(under: Under) -> crate::db::Db {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&under.icanhaz, db.clone(), &ca, config).await;
    under.icanhaz.serve(&registry);
    // A W2 daemon serves the host world for witmproxy: nothing to say
    // (host A5 1; the probe is a refusal before any consent).
    assert!(!under.icanhaz.host_world_unserved().await);
    let stranger = under
        .stranger
        .clone()
        .expect("a socket a local program can use");
    let up = grant(&stranger, PLUGINS, None, "true")
        .await
        .expect("granted");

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

    // A grant pinned to another plugin reads that plugin's storage, never
    // this one's; and that plugin's quota holds through this route (two
    // keys here).
    let noshorts = install_edited(&registry, &noshorts_plugin_path().expect("built"), |p| {
        p.limits.max_local_storage_keys = Some(2);
    })
    .await;
    let noshorts_subject = registry
        .plugins()
        .get(&noshorts)
        .expect("installed")
        .subject();
    let other = grant(&stranger, PLUGIN_STORAGE, Some(&noshorts_subject), "true")
        .await
        .expect("granted");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &other, "seen/a"))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(got, None, "another plugin's storage");
    for (key, fits) in [("k1", true), ("k2", true), ("k3", false)] {
        let set = Client::call(
            CALL,
            plugin_storage::set(&stranger, (), &other, key, &value),
        )
        .await
        .expect("forwarded");
        assert_eq!(set.is_ok(), fits, "{key}: {set:?}");
        if !fits {
            assert!(matches!(&set, Err(why) if why.contains("quota")), "{set:?}");
        }
    }
    let keys = Client::call(CALL, plugin_storage::keys(&stranger, (), &other, ""))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(keys, ["k1", "k2"]);

    // A plugin that holds no storage capability has no storage to reach
    // (review item 8): every call on it is an error, nothing is written.
    let noop = install(&registry, &noop_plugin_path().expect("built"), false).await;
    let noop_subject = registry.plugins().get(&noop).expect("installed").subject();
    let bare = grant(&stranger, PLUGIN_STORAGE, Some(&noop_subject), "true")
        .await
        .expect("granted");
    let set = Client::call(CALL, plugin_storage::set(&stranger, (), &bare, "k", &value))
        .await
        .expect("forwarded");
    assert!(
        matches!(&set, Err(why) if why.contains("storage capability")),
        "{set:?}"
    );
    let noop_plugin = registry.plugins().get(&noop).expect("installed").clone();
    assert_eq!(registry.storage_for_test(&noop_plugin).get("k").await, None);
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
    let resolve = ezcap::env::resolve_package(icanhaz::HOST_DECLARED_WIT).expect("the host world");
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
        &stranger,
        &up,
    )
    .await;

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
        &stranger,
        &up,
    )
    .await;
    refused(
        Client::call(CALL, plugin_storage::keys(&stranger, (), &seen, "seen/")).await,
        "a grant of `get` is not one of `keys`",
        &stranger,
        &up,
    )
    .await;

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

    // Replies over what a call carries are refused with a reason, not
    // dropped at the daemon (so: an error result, and the route up).
    let own = registry.storage_for_test(&plugin);
    assert!(own.set("big".into(), vec![7; 4 * 1024 * 1024]).await);
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &storage, "big"))
        .await
        .expect("forwarded");
    assert!(
        matches!(&got, Err(why) if why.contains("more than a call")),
        "{got:?}"
    );
    own.delete("big").await;
    for i in 0..4000 {
        assert!(
            own.set(format!("long/{i:04}/{}", "x".repeat(1100)), vec![])
                .await
        );
    }
    let keys = Client::call(CALL, plugin_storage::keys(&stranger, (), &storage, "long/"))
        .await
        .expect("forwarded");
    assert!(
        matches!(&keys, Err(why) if why.contains("more than a call")),
        "{keys:?}"
    );
    for key in own.keys("long/").await {
        own.delete(&key).await;
    }
    // Read-only: a `plugins` grant is no storage grant.
    refused(
        Client::call(CALL, plugin_storage::get(&stranger, (), &list, "seen/a")).await,
        "a plugins grant on storage",
        &stranger,
        &up,
    )
    .await;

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
        &stranger,
        &up,
    )
    .await;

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
    unanswered(got, "a call whose provider went");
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
    // As `witm run` does: the daemon's word on what the plugins hold, before
    // anything is served from it (until then a plugin holds no storage
    // capability here, and its storage is not served).
    assert!(
        registry
            .await_first_reconcile(Duration::from_secs(10))
            .await,
        "reconciled"
    );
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

/// W2 through witmproxy and a real daemon (provided.md, "Mission 8"): the
/// one-time stop at the switch from mission 7's combined declaration, and
/// from then on another program's storage grant outlives the plugin world
/// moving, whether a witmproxy session declares it with other bytes (what a
/// plugin WIT bump looks like to the daemon) or the proxy restarts and
/// declares it again.
#[tokio::test]
async fn a_storage_grant_stops_once_at_the_switch_and_then_outlives_the_plugin_world() {
    use icanhaz_client::applications::{Declaration, declare};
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
    let value = bytes::Bytes::from_static(b"v");
    let declared = async |client: &Client, declaration: &Declaration| {
        Client::call(CONTROL_DEADLINE, declare(client, (), declaration))
            .await
            .expect("the daemon answers")
            .expect("declared")
    };

    // As a proxy of mission 7 left it: the one combined declaration, on the
    // serving socket, and a program holding a grant checked against it.
    let combined = declared(
        first.client(),
        &Declaration {
            wit: bytes::Bytes::from_static(icanhaz::COMBINED_DECLARED_WIT),
            serve: crate::plugins::provided::served(),
            ..icanhaz::declaration()
        },
    )
    .await;
    let before = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("granted");
    Client::call(
        CALL,
        plugin_storage::set(&stranger, (), &before, "k", &value),
    )
    .await
    .expect("forwarded under the combined declaration")
    .expect("written");
    // The switch: the plugin world, then the host world. The grant checked
    // against the combined digest stops, once; a fresh one reads.
    let plugin = first.declare_kinds().await.expect("both worlds declared");
    assert_ne!(plugin, combined);
    unanswered(
        Client::call(CALL, plugin_storage::get(&stranger, (), &before, "k")).await,
        "a grant on the combined declaration, after the switch",
    );
    let held = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("asked again");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &held, "k"))
        .await
        .expect("forwarded under the host world")
        .expect("read");
    assert_eq!(got.as_deref(), Some(&b"v"[..]));

    // A witmproxy session (a one-off command's) declares the plugin world
    // with other bytes: the grant reads on.
    let command = icanhaz::start_for_command(&options, &root)
        .await
        .expect("connected")
        .expect("not off")
        .icanhaz;
    let other = declared(
        command.client(),
        &Declaration {
            wit: bytes::Bytes::from_static(icanhaz::PLUGIN_DECLARED_WIT_OTHER),
            ..icanhaz::declaration()
        },
    )
    .await;
    assert_ne!(other, plugin, "other bytes, another digest");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &held, "k"))
        .await
        .expect("still forwarded after the plugin world moved")
        .expect("read");
    assert_eq!(got.as_deref(), Some(&b"v"[..]));
    let Client::Mux(mux) = command.client() else {
        panic!("a socket")
    };
    mux.close().await;
    drop(command);

    // The proxy restarts, declaring its own plugin world again (the bytes
    // before the move): the grant is served by the new process.
    feed.abort();
    proxy.shutdown().await;
    drop(registry);
    drop(first);
    let second = icanhaz::start_with(&options, &root, &overrides())
        .await
        .expect("started again")
        .expect("not off")
        .icanhaz;
    let (registry, mut proxy, feed) = witmproxy_over(&second, db, &ca, config).await;
    second.serve(&registry);
    assert!(
        registry
            .await_first_reconcile(Duration::from_secs(10))
            .await,
        "reconciled"
    );
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &held, "k"))
        .await
        .expect("served by the restarted proxy")
        .expect("read");
    assert_eq!(got, None, "storage is in memory: it went with the process");
    feed.abort();
    proxy.shutdown().await;
    daemon.stop().await;
}

/// W2 shown by the plugin WIT bump it was built for (mission 8, A5 step
/// 6): a program holds a `witmproxy:host` grant made while the proxy's
/// plugin world was 0.0.9 (its encodings as a 0.0.9 build wrote them,
/// kept in `tests/fixtures/declarations/`), and still reads after the
/// proxy declares the 0.0.10 plugin world: the host world's bytes, and so
/// its digest, did not move. Both digests are printed for the record.
#[tokio::test]
async fn a_host_grant_made_under_plugin_0_0_9_reads_after_the_0_0_10_bump() {
    use icanhaz_client::applications::{Declaration, declare};
    const PLUGIN_0_0_9: &[u8] =
        include_bytes!("../../tests/fixtures/declarations/plugin-world-0.0.9.wasm");
    const HOST_AT_0_0_9: &[u8] =
        include_bytes!("../../tests/fixtures/declarations/host-world-at-plugin-0.0.9.wasm");
    assert_eq!(
        HOST_AT_0_0_9,
        icanhaz::HOST_DECLARED_WIT,
        "the host world's bytes are the same across the bump"
    );
    assert_ne!(PLUGIN_0_0_9, icanhaz::PLUGIN_DECLARED_WIT);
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
    let declared = async |declaration: &Declaration| {
        Client::call(
            CONTROL_DEADLINE,
            declare(proxy_side.client(), (), declaration),
        )
        .await
        .expect("the daemon answers")
        .expect("declared")
    };

    // The proxy as a 0.0.9 build declared itself: the plugin world, then
    // the host world, on its serving socket.
    let plugin_9 = declared(&Declaration {
        wit: bytes::Bytes::from_static(PLUGIN_0_0_9),
        ..icanhaz::declaration()
    })
    .await;
    let host_9 = declared(&Declaration {
        wit: bytes::Bytes::from_static(HOST_AT_0_0_9),
        ..icanhaz::host_declaration()
    })
    .await;
    let held = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("granted under the 0.0.9 build's declarations");
    let value = bytes::Bytes::from_static(b"before the bump");
    Client::call(CALL, plugin_storage::set(&stranger, (), &held, "k", &value))
        .await
        .expect("forwarded")
        .expect("written");

    // The 0.0.10 build declares itself: the plugin world moves, the host
    // world does not.
    let plugin_10 = proxy_side.declare_kinds().await.expect("both declared");
    let host_10 = declared(&icanhaz::host_declaration()).await;
    println!("plugin world: 0.0.9 {plugin_9}, 0.0.10 {plugin_10}");
    println!("host world:   at 0.0.9 {host_9}, at 0.0.10 {host_10}");
    assert_ne!(plugin_9, plugin_10, "the plugin world moved");
    assert_eq!(host_9, host_10, "the host world's digest did not");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &held, "k"))
        .await
        .expect("still forwarded after the bump")
        .expect("read");
    assert_eq!(got.as_deref(), Some(&b"before the bump"[..]));
    feed.abort();
    proxy.shutdown().await;
    daemon.stop().await;
}

/// The second client as a person uses it: `witm host` (it was `icanhaz
/// witmproxy` before mission 8), against a daemon somebody else runs (here
/// with consent `auto`, the human saying yes), reading what the plugin
/// wrote. In process: the command's own `call`.
#[tokio::test]
async fn the_command_line_reads_a_plugins_storage_through_the_daemon() {
    use crate::cli::host::{Call, call};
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
    let run = async |c: Call, allow: &str| {
        let mut out = Vec::new();
        let res = call(&ws, &c, allow, &mut out).await;
        (
            res.is_ok(),
            String::from_utf8_lossy(&out).into_owned(),
            res.err().map(|e| format!("{e:#}")).unwrap_or_default(),
        )
    };
    let get = |key: &str| Call::Get {
        plugin: subject.clone(),
        key: key.to_string(),
    };
    let (ok, out, err) = run(get("seen/cli"), "true").await;
    assert!(ok, "{err}");
    assert_eq!(out, "1");
    // A key the plugin wrote with a newline and a terminal escape in it is
    // printed escaped, one JSON string a line (review item 6).
    let plugin = registry.plugins().get(&id).expect("installed").clone();
    assert!(
        registry
            .storage_for_test(&plugin)
            .set("seen/\n\u{1b}[31mred".into(), vec![])
            .await
    );
    let (ok, out, err) = run(
        Call::Keys {
            plugin: subject.clone(),
            prefix: "seen/".into(),
        },
        "true",
    )
    .await;
    assert!(ok, "{err}");
    assert_eq!(out, "\"seen/\\n\\u001b[31mred\"\n\"seen/cli\"\n");
    let (ok, out, err) = run(Call::Plugins, "true").await;
    assert!(ok, "{err}");
    assert!(out.contains(&format!("\"subject\":\"{subject}\"")), "{out}");
    // Outside the clause the command asks for: refused, and said so.
    let (ok, _, err) = run(get("seen/cli"), r#"call.args.key.startsWith("other/")"#).await;
    assert!(!ok);
    assert!(err.contains("did not forward"), "{err}");
    feed.abort();
    target.shutdown().await;
    proxy.shutdown().await;
    (under.stop)().await;
}

// ==============================================================================
// The review of witmproxy's side
// ==============================================================================

/// Item 1: another program's storage grant pinned to a plugin goes with
/// the plugin. Removed (with a call held in its handler at that moment),
/// then installed again under the same key: the old grant is refused at
/// the daemon, and the held call found no plugin. A fresh grant (asked
/// again, the human deciding again) reads the new, empty storage.
#[tokio::test]
async fn a_storage_grant_goes_with_its_plugin_and_does_not_reach_a_reinstall() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let under = under_remote().await;
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&under.icanhaz, db, &ca, config).await;
    under.icanhaz.serve(&registry);
    let stranger = under.stranger.clone().expect("a local socket");
    let up = grant(&stranger, PLUGINS, None, "true")
        .await
        .expect("granted");
    let path = test_component_path().expect("built");
    let id = install(&registry, &path, true).await;
    let plugin = registry.plugins().get(&id).expect("installed").clone();
    let subject = plugin.subject();
    let old = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("granted");
    let value = bytes::Bytes::from_static(b"before");
    Client::call(CALL, plugin_storage::set(&stranger, (), &old, "k", &value))
        .await
        .expect("forwarded")
        .expect("written");

    // A call held in witmproxy's handler while the plugin is removed.
    let serving = Arc::clone(under.icanhaz.provided().expect("serving"));
    let stall = serving.stall().await;
    let held = tokio::spawn({
        let (stranger, old) = (stranger.clone(), old.clone());
        async move { Client::call(CALL, plugin_storage::get(&stranger, (), &old, "k")).await }
    });
    let t = Instant::now();
    while serving.stalled() == 0 {
        assert!(t.elapsed() < CALL, "the call never reached witmproxy");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    registry
        .remove_plugin(&plugin.name, Some(&plugin.namespace))
        .await
        .expect("removed");
    drop(stall);
    let during = held.await.expect("the call's task");
    assert!(
        matches!(&during, Ok(Err(why)) if why.contains("no installed plugin")),
        "removed during the call: {during:?}"
    );

    // Installed again, same component, same key: the old grant is gone.
    let again = install(&registry, &path, true).await;
    assert_eq!(
        registry.plugins().get(&again).expect("installed").subject(),
        subject
    );
    refused(
        Client::call(CALL, plugin_storage::get(&stranger, (), &old, "k")).await,
        "the removed plugin's grant on its reinstall",
        &stranger,
        &up,
    )
    .await;
    let fresh = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true")
        .await
        .expect("asked again");
    let got = Client::call(CALL, plugin_storage::get(&stranger, (), &fresh, "k"))
        .await
        .expect("forwarded")
        .expect("served");
    assert_eq!(got, None, "the reinstall starts empty");
    feed.abort();
    proxy.shutdown().await;
    (under.stop)().await;
}

/// Item 3: an owned daemon with witmproxy's default consent (`auto`)
/// refuses another program's request for these interfaces, and the
/// command line says what to do about it.
#[tokio::test]
async fn the_default_consent_refuses_other_programs_and_the_cli_says_why() {
    let root = tempfile::tempdir().expect("tempdir");
    let options = crate::config::IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(super::modes_tests::icanhazd()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .expect("icanhazd starts")
        .expect("not off");
    let daemon = running.daemon.expect("a child");
    let unix = super::modes_tests::unix_of(daemon.ready());
    let stranger = Client::mux(&unix).expect("url");
    let subject = format!("ns/p@{}", "0".repeat(32));
    for kind in [PLUGIN_STORAGE, PLUGINS] {
        let pinned = (kind == PLUGIN_STORAGE).then_some(subject.as_str());
        let refused = grant(&stranger, kind, pinned, "true").await;
        assert_eq!(refused, Err("Denied::NotAuthorized".to_string()), "{kind}");
    }
    let mut out = Vec::new();
    let refused = crate::cli::host::call(
        &unix,
        &crate::cli::host::Call::Get {
            plugin: subject.clone(),
            key: "k".into(),
        },
        "true",
        &mut out,
    )
    .await;
    let err = format!("{:#}", refused.expect_err("refused"));
    assert!(
        err.contains("asks no human") && err.contains("--plugins-icanhaz-consent surface"),
        "{err}"
    );
    daemon.stop().await;
}

/// Item 7: a manifest's strings are bounded in the plugin list, so one
/// plugin cannot make the list unreachable for every caller.
#[tokio::test]
async fn a_huge_manifest_string_does_not_make_the_plugin_list_unreachable() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let under = under_remote().await;
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&under.icanhaz, db, &ca, config).await;
    under.icanhaz.serve(&registry);
    let stranger = under.stranger.clone().expect("a local socket");
    let id = install_edited(&registry, &noop_plugin_path().expect("built"), |p| {
        p.version = "9".repeat(5 * 1024 * 1024);
    })
    .await;
    let list = grant(&stranger, PLUGINS, None, "true")
        .await
        .expect("granted");
    let installed = Client::call(CALL, plugins::installed(&stranger, (), &list))
        .await
        .expect("forwarded, not dropped at the daemon")
        .expect("served");
    let listed = installed.iter().find(|p| p.id == id).expect("listed");
    assert!(listed.version.len() <= 1024, "{}", listed.version.len());
    assert!(listed.version.ends_with('…'));
    feed.abort();
    proxy.shutdown().await;
    (under.stop)().await;
}

/// Over iroh the daemon forwards nothing on a remote application's
/// connection, so witmproxy serves nothing there and declares its kinds
/// without `serve`: the daemon then has no `witmproxy:host` to grant.
#[cfg(feature = "remote")]
#[tokio::test]
async fn over_iroh_witmproxy_declares_without_serving() {
    let under = super::modes_tests::under_iroh().await;
    assert!(
        under.icanhaz.provided().is_none(),
        "nothing served over iroh"
    );
    under
        .icanhaz
        .declare_kinds()
        .await
        .expect("the kinds are declared");
    let stranger = under.stranger.clone().expect("the daemon's own socket");
    let subject = format!("ns/p@{}", "0".repeat(32));
    let refused = grant(&stranger, PLUGIN_STORAGE, Some(&subject), "true").await;
    assert!(
        matches!(&refused, Err(why) if why.contains("not served")),
        "{refused:?}"
    );
    (under.stop)().await;
}

/// `witm plugin add` beside a proxy whose child daemon answers on its data
/// directory's socket: the command reuses that daemon, serves nothing, and
/// the proxy stays the one served.
#[tokio::test]
async fn a_command_beside_a_child_reuses_it_and_serves_nothing() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let root = tempfile::tempdir().expect("tempdir");
    let options = crate::config::IcanhazOptions {
        mode: Some("child".to_string()),
        bin: Some(super::modes_tests::icanhazd()),
        consent: Some("test-yes".to_string()),
        ..Default::default()
    };
    let running = icanhaz::start_with(&options, root.path(), &overrides())
        .await
        .expect("icanhazd starts")
        .expect("not off");
    let daemon = running.daemon.expect("a child");
    let stranger = Client::mux(&super::modes_tests::unix_of(daemon.ready())).expect("url");
    let (ca, config) = create_ca_and_config().await;
    let (db, _db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&running.icanhaz, db, &ca, config).await;
    running.icanhaz.serve(&registry);
    let up = grant(&stranger, PLUGINS, None, "true")
        .await
        .expect("granted");

    let command = icanhaz::start_for_command(&options, root.path())
        .await
        .expect("the running daemon is reused")
        .expect("not off");
    assert!(command.daemon.is_none(), "no second daemon over the store");
    assert!(
        command.icanhaz.provided().is_none(),
        "a command serves nothing"
    );
    command
        .icanhaz
        .declare_kinds()
        .await
        .expect("declared, as `decide` does");
    let Client::Mux(mux) = command.icanhaz.client() else {
        panic!("a socket")
    };
    mux.close().await;
    drop(command);
    let served = Client::call(CALL, plugins::installed(&stranger, (), &up)).await;
    assert!(matches!(served, Ok(Ok(_))), "still the proxy's: {served:?}");
    feed.abort();
    proxy.shutdown().await;
    daemon.stop().await;
}

// ==============================================================================
// Host review 11 (m73), finding 4: a removal the proxy did not make
// ==============================================================================

/// A proxy against a daemon somebody else runs, with the test component
/// installed and another program holding a storage grant pinned to it
/// (with `k` written through it), and a `plugins` grant to prove the route
/// is up with. The proxy is then stopped: what `witm plugin remove` finds
/// when it falls back to the database.
struct Stopped {
    daemon: crate::plugins::icanhaz_daemon::ChildDaemon,
    url: String,
    tray_dir: std::path::PathBuf,
    root: std::path::PathBuf,
    db: crate::db::Db,
    stranger: Client,
    up: String,
    old: String,
    plugin: crate::plugins::WitmPlugin,
    ca: crate::CertificateAuthority,
    config: crate::config::AppConfig,
    _dirs: (tempfile::TempDir, tempfile::TempDir),
}

async fn a_stopped_proxy() -> Stopped {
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
    let (db, db_dir) = create_db().await;
    let (registry, mut proxy, feed) = witmproxy_over(&first, db.clone(), &ca, config.clone()).await;
    first.serve(&registry);
    let up = grant(&stranger, PLUGINS, None, "true")
        .await
        .expect("granted");
    let id = install(&registry, &test_component_path().expect("built"), true).await;
    let plugin = (**registry.plugins().get(&id).expect("installed")).clone();
    let old = grant(&stranger, PLUGIN_STORAGE, Some(&plugin.subject()), "true")
        .await
        .expect("granted");
    let value = bytes::Bytes::from_static(b"before");
    Client::call(CALL, plugin_storage::set(&stranger, (), &old, "k", &value))
        .await
        .expect("forwarded")
        .expect("written");
    feed.abort();
    proxy.shutdown().await;
    let Client::Mux(mux) = first.client() else {
        panic!("a socket")
    };
    mux.close().await;
    drop(registry);
    drop(first);
    Stopped {
        daemon,
        url,
        tray_dir,
        root,
        db,
        stranger,
        up,
        old,
        plugin,
        ca,
        config,
        _dirs: (dir, db_dir),
    }
}

impl Stopped {
    /// witmproxy's own session at the daemon (the tray's stand-in): what
    /// it holds there.
    async fn held_for(&self, subject: &str) -> usize {
        let key = icanhaz::application_key(&self.root).expect("witmproxy's key");
        let tray = Client::Mux(
            icanhaz_client::MuxClient::authenticated(
                &self.url,
                icanhaz_client::Session::new(
                    APPLICATION,
                    key,
                    icanhaz_client::FixedPin(self.daemon.ready().identity),
                ),
            )
            .expect("url"),
        );
        let held = Client::call(
            CONTROL_DEADLINE,
            icanhaz_client::applications::held(&tray, ()),
        )
        .await
        .expect("the daemon answers")
        .expect("held");
        held.grants
            .iter()
            .filter(|g| g.subject.as_deref() == Some(subject))
            .count()
    }

    /// The proxy started again over the same database: (registry, proxy,
    /// feed), serving, reconciled.
    async fn start_again(
        &self,
    ) -> (
        Arc<crate::PluginRegistry>,
        crate::WitmProxy,
        tokio::task::JoinHandle<()>,
        icanhaz::Icanhaz,
    ) {
        let options = super::modes_tests::remote_at(&self.url, &self.tray_dir);
        let icanhaz = icanhaz::start_with(&options, &self.root, &overrides())
            .await
            .expect("started again")
            .expect("not off")
            .icanhaz;
        let (registry, proxy, feed) =
            witmproxy_over(&icanhaz, self.db.clone(), &self.ca, self.config.clone()).await;
        icanhaz.serve(&registry);
        assert!(
            registry
                .await_first_reconcile(Duration::from_secs(10))
                .await,
            "reconciled"
        );
        (registry, proxy, feed, icanhaz)
    }

    /// Installed again, same component, same key: the old grant is refused
    /// at the daemon, a fresh one (asked again) reads empty storage.
    async fn reinstall_and_see_the_old_grant_refused(&self, registry: &crate::PluginRegistry) {
        let again = install(registry, &test_component_path().expect("built"), true).await;
        let subject = registry.plugins().get(&again).expect("installed").subject();
        assert_eq!(subject, self.plugin.subject());
        refused(
            Client::call(
                CALL,
                plugin_storage::get(&self.stranger, (), &self.old, "k"),
            )
            .await,
            "another program's grant on the removed plugin, at its reinstall",
            &self.stranger,
            &self.up,
        )
        .await;
        let fresh = grant(&self.stranger, PLUGIN_STORAGE, Some(&subject), "true")
            .await
            .expect("asked again");
        let got = Client::call(CALL, plugin_storage::get(&self.stranger, (), &fresh, "k"))
            .await
            .expect("forwarded")
            .expect("served");
        assert_eq!(got, None, "the reinstall starts empty");
    }
}

/// Removed with the proxy down, the daemon there: the command tells it.
/// The plugin's own grants are released and other programs' grants pinned
/// to it revoked, before anything is installed again.
#[tokio::test]
async fn a_removal_with_the_proxy_down_withdraws_the_plugin_at_the_daemon() {
    let s = a_stopped_proxy().await;
    let subject = s.plugin.subject();
    assert!(s.held_for(&subject).await > 0, "the plugin holds grants");
    let options = super::modes_tests::remote_at(&s.url, &s.tray_dir);
    let removal = crate::cli::plugin::remove_directly(
        &options,
        &s.root,
        s.db.clone(),
        &s.plugin.name,
        Some(&s.plugin.namespace),
    )
    .await
    .expect("removed");
    assert_eq!(removal.removed, [s.plugin.id()]);
    assert!(removal.unreleased.is_empty(), "{removal:?}");
    assert_eq!(s.held_for(&subject).await, 0, "its own grants released");
    let (registry, mut proxy, feed, _icanhaz) = s.start_again().await;
    s.reinstall_and_see_the_old_grant_refused(&registry).await;
    feed.abort();
    proxy.shutdown().await;
    s.daemon.stop().await;
}

/// Removed with the proxy down and the daemon not answering: the removal
/// happens here and says what it could not do; the next start reconciles
/// (the stale subject's grants released, the pin withdrawn).
#[tokio::test]
async fn a_removal_the_daemon_did_not_hear_is_reconciled_at_the_next_start() {
    let s = a_stopped_proxy().await;
    let subject = s.plugin.subject();
    // Where nothing listens: a daemon that is down.
    let closed = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.local_addr().expect("an address")
    };
    let down = super::modes_tests::remote_at(&format!("ws://{closed}"), &s.tray_dir);
    let removal = crate::cli::plugin::remove_directly(
        &down,
        &s.root,
        s.db.clone(),
        &s.plugin.name,
        Some(&s.plugin.namespace),
    )
    .await
    .expect("removed here all the same");
    assert_eq!(removal.removed, [s.plugin.id()]);
    assert_eq!(removal.unreleased, std::slice::from_ref(&subject), "said");
    assert!(s.held_for(&subject).await > 0, "the daemon heard nothing");

    let (registry, mut proxy, feed, _icanhaz) = s.start_again().await;
    let t = Instant::now();
    while s.held_for(&subject).await > 0 {
        assert!(
            t.elapsed() < Duration::from_secs(10),
            "the start reconciled the removal"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    s.reinstall_and_see_the_old_grant_refused(&registry).await;
    feed.abort();
    proxy.shutdown().await;
    s.daemon.stop().await;
}

// ==============================================================================
// Host review 11 (m73), finding 5: witmproxy's own bounds on what it serves
// ==============================================================================

/// The daemon bounds what it forwards (64 calls per provider, 1 MiB of
/// parameters), but a daemon witmproxy pinned is trusted, not obeyed: a
/// hostile one sends straight to witmproxy's server. Here the server is
/// driven directly over the in-memory transport, as such a daemon would.
async fn served_directly() -> (
    Arc<crate::plugins::provided::Serving>,
    icanhaz_client::LocalProvider,
    tokio_util::task::AbortOnDropHandle<()>,
) {
    let serving = Arc::new(
        crate::plugins::provided::Serving::start()
            .await
            .expect("serving"),
    );
    let (client, listener) = icanhaz_client::local_pair();
    let serve = client.serve(serving.server()).expect("serve");
    (serving, listener.provider(), serve)
}

fn a_context() -> String {
    CallContext {
        v: CallContext::VERSION,
        pinned: Some(format!("ns/p@{}", "0".repeat(32))),
        holder: Holder {
            kind: "peer".to_string(),
            id: "loopback".to_string(),
        },
        grant: "0".repeat(16),
    }
    .to_json()
}

/// At most 64 forwarded calls at once, whatever sends them: the 65th is
/// refused at once with an error result, not queued.
#[tokio::test]
async fn witmproxy_serves_at_most_64_calls_at_once() {
    let (serving, daemon, _serve) = served_directly().await;
    let stall = serving.stall().await;
    let cx = a_context();
    let mut held = Vec::new();
    for _ in 0..64 {
        let (daemon, cx) = (daemon.clone(), cx.clone());
        held.push(tokio::spawn(async move {
            plugin_storage::get(&daemon, (), &cx, "k").await
        }));
    }
    let t = Instant::now();
    while serving.stalled() < 64 {
        assert!(t.elapsed() < CALL, "64 calls held: {}", serving.stalled());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let refused = tokio::time::timeout(
        Duration::from_secs(5),
        plugin_storage::get(&daemon, (), &cx, "k"),
    )
    .await
    .expect("the 65th is answered at once, not queued")
    .expect("answered");
    assert!(
        matches!(&refused, Err(why) if why.contains("busy")),
        "{refused:?}"
    );
    drop(stall);
    for call in held {
        let answered = call.await.expect("task").expect("answered");
        assert!(answered.is_err(), "no registry here: {answered:?}");
    }
}

/// One call's parameters are at most 4 MiB at witmproxy: past it the call
/// is not decoded, and ends with no reply.
#[tokio::test]
async fn witmproxy_refuses_parameters_past_its_cap() {
    let (_serving, daemon, _serve) = served_directly().await;
    let cx = a_context();
    let small = bytes::Bytes::from(vec![1u8; 1024]);
    let answered = plugin_storage::set(&daemon, (), &cx, "k", &small)
        .await
        .expect("a small call is answered");
    assert!(answered.is_err(), "no registry here: {answered:?}");
    let large = bytes::Bytes::from(vec![1u8; 5 * 1024 * 1024]);
    let call = tokio::time::timeout(
        Duration::from_secs(15),
        plugin_storage::set(&daemon, (), &cx, "k", &large),
    )
    .await
    .expect("ended, not hung");
    assert!(call.is_err(), "refused, no reply: {call:?}");
}
