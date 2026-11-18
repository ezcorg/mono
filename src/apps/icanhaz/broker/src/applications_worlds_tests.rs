// SPDX-License-Identifier: AGPL-3.0-only
//! Several current declarations per application (provided.md, "Mission 8:
//! several current declarations per application (W2)"): one current
//! declaration per world, every lookup through `State::current_for`, and the
//! gate's equality untouched. What each test shows is the design's "What
//! tests must show", in its order; the property test at the end is its
//! last sentence.

use super::super::bindings::exports::icanhaz::nocap::applications::{
    Declaration as ServerDeclaration, Handler as _, Served as ServerServed,
};
use super::*;
use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;

// ==============================================================================
// Two worlds of one application, as witmproxy declares them
// ==============================================================================

/// The interfaces `proxy` serves, in a package of their own (as
/// `witmproxy:host` is).
const HOST_IFACES: &str = r#"
package proxy:host@0.1.0;

interface plugin-storage {
  get: func(grant: string, key: string) -> result<option<list<u8>>, string>;
}

interface plugins {
  installed: func(grant: string) -> result<list<string>, string>;
}
"#;

/// The plugin world: what `proxy`'s own kinds are checked against.
const PLUGIN_WORLD: &str = r#"
package proxy:declaration@0.1.0;

interface capabilities {
  resource kv {
    get: func(key: string) -> option<string>;
  }
}

world declaration {
  import capabilities;
}
"#;

/// [`PLUGIN_WORLD`] with one more function: the same world, other bytes (a
/// plugin WIT bump).
const PLUGIN_WORLD_2: &str = r#"
package proxy:declaration@0.1.0;

interface capabilities {
  resource kv {
    get: func(key: string) -> option<string>;
    delete: func(key: string);
  }
}

world declaration {
  import capabilities;
}
"#;

/// The host world: what `proxy` serves.
const HOST_WORLD: &str = r#"
package proxy:declaration@0.1.0;

world host {
  export proxy:host/plugin-storage@0.1.0;
  export proxy:host/plugins@0.1.0;
}
"#;

/// [`HOST_WORLD`] without the plugin list: the same world, other bytes.
const HOST_WORLD_STORAGE_ONLY: &str = r#"
package proxy:declaration@0.1.0;

world host {
  export proxy:host/plugin-storage@0.1.0;
}
"#;

const PLUGIN_KV: &str = "proxy:declaration/capabilities.kv";

/// `text` encoded as `declare` takes it, with `deps` resolved first.
fn encoded(deps: &[&str], text: &str) -> Bytes {
    let mut resolve = wit_parser::Resolve::default();
    for dep in deps {
        resolve.push_str("dep.wit", dep).expect("test WIT parses");
    }
    let pkg = resolve.push_str("main.wit", text).expect("test WIT parses");
    Bytes::from(wit_component::encode(&resolve, pkg).expect("test WIT encodes"))
}

fn plugin_world(text: &str) -> Declaration {
    Declaration {
        wit: encoded(&[], text),
        kinds: vec![PLUGIN_KV.into()],
        opaque: vec!["proxy:declaration/events.request".into()],
        serve: vec![],
    }
}

fn host_world(text: &str, serve: &[(&str, bool)]) -> Declaration {
    Declaration {
        wit: encoded(&[HOST_IFACES], text),
        kinds: vec![],
        opaque: vec![],
        serve: serve
            .iter()
            .map(|(interface, pin_required)| Served {
                interface: interface.to_string(),
                pin_required: *pin_required,
            })
            .collect(),
    }
}

fn the_host_world() -> Declaration {
    host_world(HOST_WORLD, &[(STORAGE, true), (PLUGINS, false)])
}

/// A grant of `kind` at `proxy` for a local program (`broker.request`),
/// pinned when `pinned`.
async fn stranger_grant(d: &Daemon, kind: &str, pinned: Option<&str>) -> String {
    d.broker
        .request(
            ReqCtx::default(),
            provided("proxy", kind, pinned),
            "r".into(),
            None,
        )
        .await
        .expect("invoke request")
        .expect("granted (consent auto)")
        .token
}

/// The digest `token`'s grant was checked against.
fn digest_of(d: &Daemon, token: &str) -> String {
    d.grants
        .lock()
        .unwrap()
        .provided_grant(token)
        .expect("a provided grant")
        .request
        .declaration
        .expect("the daemon names it")
}

/// Whether the daemon's route forwards a call on `interface` with `token`:
/// what `provided_serve::route` and `gate` decide together, through the
/// gate's own check ([`Served::admits_grant_of`]), not a copy of it.
fn forwards(d: &Daemon, token: &str, interface: &str) -> bool {
    d.apps
        .provider(interface)
        .is_some_and(|served| served.admits_grant_of(Some(&digest_of(d, token))))
}

/// `proxy`'s own `request-for` of `kind`, and the digest the daemon named.
async fn own_grant(s: &Socket, kind: &str) -> Result<String, Denied> {
    client::request_for(
        s,
        (),
        "p",
        &provided("proxy", kind, Some("p")),
        &scope("true"),
        "r",
    )
    .await
    .expect("invoke request-for")
    .map(|held| match held.kind {
        CapabilityKind::Provided(p) => p.declaration.expect("the daemon names it"),
        other => panic!("not a provided grant: {other:?}"),
    })
}

/// `proxy`'s own `request-for` of `kind`: the token.
async fn own_token(s: &Socket, kind: &str) -> String {
    client::request_for(
        s,
        (),
        "p",
        &provided("proxy", kind, Some("p")),
        &scope("true"),
        "r",
    )
    .await
    .expect("invoke request-for")
    .expect("granted")
    .token
}

/// The design's first test, failing before W2: a held grant on an
/// interface of world B (the host world) forwards before and after world A
/// (the plugin world) is declared, and again after A is declared with other
/// bytes. Before, each declare made its digest the application's one
/// current declaration, so A's first declare stopped the grant.
#[tokio::test]
async fn a_held_grant_on_one_world_forwards_across_a_change_of_another() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let host = client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    let held = stranger_grant(&d, PLUGINS, None).await;
    assert_eq!(digest_of(&d, &held), host);
    assert!(forwards(&d, &held, PLUGINS), "before world A");

    let a1 = client::declare(&s, (), &plugin_world(PLUGIN_WORLD))
        .await
        .unwrap()
        .unwrap();
    assert!(forwards(&d, &held, PLUGINS), "after world A is declared");
    let a2 = client::declare(&s, (), &plugin_world(PLUGIN_WORLD_2))
        .await
        .unwrap()
        .unwrap();
    assert_ne!(a1, a2);
    assert!(
        forwards(&d, &held, PLUGINS),
        "after world A is declared with other bytes"
    );
    // A kind asked for after the *other* world moved names the unchanged
    // digest; the moved world's kinds name its new one.
    let again = stranger_grant(&d, PLUGINS, None).await;
    assert_eq!(digest_of(&d, &again), host);
    assert_eq!(own_grant(&s, PLUGIN_KV).await.unwrap(), a2);
    assert_eq!(own_grant(&s, PLUGINS).await.unwrap(), host);
}

/// Two worlds current at once, each replaced alone; a later declaration of
/// world B that does not serve an interface leaves no provider (as before),
/// and world A's kinds stand through it.
#[tokio::test]
async fn two_worlds_are_current_at_once_and_each_is_replaced_alone() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let a = client::declare(&s, (), &plugin_world(PLUGIN_WORLD))
        .await
        .unwrap()
        .unwrap();
    let b = client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(own_grant(&s, PLUGIN_KV).await.unwrap(), a);
    assert_eq!(own_grant(&s, STORAGE).await.unwrap(), b);
    let storage = stranger_grant(&d, STORAGE, Some("p")).await;
    let plugins = stranger_grant(&d, PLUGINS, None).await;

    // World B again, other bytes, the plugin list not served: no provider
    // for it, and the old grant on it is not forwarded; storage moves to
    // the new digest (the old grant on it stops, as at any change of its
    // own world); world A is untouched.
    let b2 = client::declare(
        &s,
        (),
        &host_world(HOST_WORLD_STORAGE_ONLY, &[(STORAGE, true)]),
    )
    .await
    .unwrap()
    .unwrap();
    assert_ne!(b, b2);
    assert!(d.apps.provider(PLUGINS).is_none());
    assert!(!forwards(&d, &plugins, PLUGINS));
    assert!(!forwards(&d, &storage, STORAGE));
    assert!(matches!(
        d.broker
            .request(
                ReqCtx::default(),
                provided("proxy", PLUGINS, None),
                "r".into(),
                None
            )
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
    assert_eq!(
        digest_of(&d, &stranger_grant(&d, STORAGE, Some("p")).await),
        b2
    );
    assert_eq!(own_grant(&s, PLUGIN_KV).await.unwrap(), a);

    // World A again, other bytes: world B's new grants still forward.
    let fresh = stranger_grant(&d, STORAGE, Some("p")).await;
    let a2 = client::declare(&s, (), &plugin_world(PLUGIN_WORLD_2))
        .await
        .unwrap()
        .unwrap();
    assert!(forwards(&d, &fresh, STORAGE));
    assert_eq!(own_grant(&s, PLUGIN_KV).await.unwrap(), a2);
}

/// A name in two current worlds belongs to the one declared last, and the
/// daemon says so once, at warn: not again when the same bytes are
/// declared again (a reconnect), and again only when the name moves back.
#[tokio::test]
async fn a_name_in_two_current_worlds_goes_to_the_later_and_is_said_once() {
    // What the daemon said at warn, as its test hook heard it (a log line
    // is not something a test can wait for across the transport's tasks).
    let warned = |d: &Daemon| d.apps.hooks().shared.lock().unwrap().clone();
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let host = client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    // The plugin world also names the plugin list, as a kind it does not
    // serve: the list is now the plugin world's, so nobody serves it.
    let mut plugin = plugin_world(PLUGIN_WORLD);
    plugin.wit = encoded(
        &[HOST_IFACES],
        &PLUGIN_WORLD.replace(
            "import capabilities;",
            "import capabilities;\n  import proxy:host/plugins@0.1.0;",
        ),
    );
    plugin.kinds.push(PLUGINS.into());
    let a = client::declare(&s, (), &plugin).await.unwrap().unwrap();
    assert_eq!(warned(&d), [vec![PLUGINS.to_string()]]);
    assert_eq!(own_grant(&s, PLUGINS).await.unwrap(), a);
    assert!(d.apps.provider(PLUGINS).is_none());
    assert!(
        d.apps.provider(STORAGE).is_some(),
        "only the shared name moved"
    );
    // The same bytes again: nothing moves, nothing is said.
    client::declare(&s, (), &plugin).await.unwrap().unwrap();
    assert_eq!(warned(&d).len(), 1);
    // The host world declared again (the same bytes, a reconnect): the
    // later of the two again, so the list is served by it again, and said.
    client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(warned(&d).len(), 2);
    assert_eq!(warned(&d)[1], [PLUGINS.to_string()]);
    assert_eq!(own_grant(&s, PLUGINS).await.unwrap(), host);
    assert_eq!(d.apps.provider(PLUGINS).expect("served").digest, host);
}

/// Critique A5 3, the reviewer's probe: a later world names a served
/// interface as a kind it does not serve, so the interface is that world's
/// and nobody serves it. Its functions are not granted under the world
/// that served it before: a function belongs to the declaration its
/// interface belongs to (before, `broker.request` of `<iface>.<function>`
/// was granted under the host world's digest, and a person was asked to
/// consent to something nobody serves).
#[tokio::test]
async fn a_function_belongs_to_the_world_its_interface_belongs_to() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    let mut plugin = plugin_world(PLUGIN_WORLD);
    plugin.wit = encoded(
        &[HOST_IFACES],
        &PLUGIN_WORLD.replace(
            "import capabilities;",
            "import capabilities;\n  import proxy:host/plugin-storage@0.1.0;",
        ),
    );
    plugin.kinds.push(STORAGE.into());
    client::declare(&s, (), &plugin).await.unwrap().unwrap();
    assert!(d.apps.provider(STORAGE).is_none());
    for kind in [STORAGE.to_string(), format!("{STORAGE}.get")] {
        let asked = d
            .broker
            .request(
                ReqCtx::default(),
                provided("proxy", &kind, Some("p")),
                "r".into(),
                None,
            )
            .await
            .unwrap();
        assert!(
            matches!(asked, Err(Denied::Unsupported(_))),
            "{kind}: {asked:?}"
        );
    }
    // Its own `request-for` of the function is refused too: the world the
    // interface belongs to does not name it.
    assert!(own_grant(&s, &format!("{STORAGE}.get")).await.is_err());
}

/// Host A5 1: witmproxy tells a daemon from before W2 by a `request-for`
/// of a host-world interface under a scope that is never valid. The kind
/// is checked before the scope, and the scope before any consent: where
/// the host world is current for it the refusal is the scope's; where only
/// the plugin world is (what an old daemon keeps, the last declared), the
/// kind's. Nobody is asked either way.
#[tokio::test]
async fn the_old_daemon_probe_is_refused_before_consent_either_way() {
    // Consent says yes to anything (registration needs it): a refusal of
    // the probe is then the daemon's own, before any consent.
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let never = ScopeWire {
        when: "true) || (true".into(),
        allow: "true".into(),
    };
    let probe = async |s: &Socket| {
        client::request_for(
            s,
            (),
            "probe",
            &provided("proxy", PLUGINS, None),
            &never,
            "r",
        )
        .await
        .expect("invoke request-for")
    };
    client::declare(&s, (), &plugin_world(PLUGIN_WORLD))
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(probe(&s).await, Err(Denied::Unsupported(_))));
    client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(probe(&s).await, Err(Denied::InvalidScope(_))));
}

/// At most eight current worlds per application: the ninth is refused,
/// and a world already current may still be declared again.
#[tokio::test]
async fn the_ninth_world_is_refused() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let world = |n: usize, extra: &str| Declaration {
        wit: encoded(
            &[],
            &format!("package proxy:w{n}@0.1.0;\ninterface i {{ f: func(); {extra} }}\n"),
        ),
        kinds: vec![],
        opaque: vec![format!("proxy:w{n}/i.f")],
        serve: vec![],
    };
    for n in 0..MAX_CURRENT_WORLDS {
        client::declare(&s, (), &world(n, ""))
            .await
            .unwrap()
            .unwrap_or_else(|e| panic!("world {n}: {e:?}"));
    }
    refused_because(
        client::declare(&s, (), &world(MAX_CURRENT_WORLDS, ""))
            .await
            .unwrap(),
        "worlds",
    )
    .expect("the ninth world");
    client::declare(&s, (), &world(0, "g: func();"))
        .await
        .unwrap()
        .expect("a current world, other bytes");
    // Another application has worlds of its own.
    let (beta, _) = d.app("beta").await;
    client::declare(&beta, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .expect("beta's first world");
}

// ==============================================================================
// A world retires (U3)
// ==============================================================================

/// The interfaces the slot worlds serve: `proxy:slots/slot<k>@0.1.0`.
const SLOTS: usize = 10;

fn slot_iface(slot: usize) -> String {
    format!("proxy:slots/slot{slot}@0.1.0")
}

/// World `n` of `proxy` (package `proxy:w<n>`), serving the slots `slots`:
/// worlds that serve one slot take it from one another.
fn slots_world(n: usize, slots: &[usize]) -> Declaration {
    let host: String = std::iter::once("package proxy:slots@0.1.0;\n".to_string())
        .chain(
            (0..SLOTS)
                .map(|k| format!("interface slot{k} {{ f: func(grant: string) -> result; }}\n")),
        )
        .collect();
    let exports: String = slots
        .iter()
        .map(|&k| format!("  export {};\n", slot_iface(k)))
        .collect();
    Declaration {
        wit: encoded(
            &[&host],
            &format!("package proxy:w{n}@0.1.0;\nworld w {{\n{exports}}}\n"),
        ),
        kinds: vec![],
        opaque: vec![],
        serve: slots
            .iter()
            .map(|&k| Served {
                interface: slot_iface(k),
                pin_required: false,
            })
            .collect(),
    }
}

fn slot_world(n: usize, slot: usize) -> Declaration {
    slots_world(n, &[slot])
}

/// The digests of `app`'s declarations the daemon keeps.
fn kept(d: &Daemon, app: &str) -> std::collections::HashSet<String> {
    d.apps
        .state()
        .declarations
        .get(app)
        .map(|by_digest| by_digest.keys().cloned().collect())
        .unwrap_or_default()
}

fn digest_of_bytes(declaration: &Declaration) -> String {
    format!("sha256:{:x}", Sha256::digest(&declaration.wit))
}

/// U3: an application that rotates through twenty worlds over its life,
/// never more than three owning names at once (world `n` takes slot `n %
/// 3` from world `n - 3`), is never refused, and the daemon keeps at most
/// three of them, then four while a program holds a grant on an old one;
/// that grant's world stays until it is revoked, and retires at the next
/// declare. A retired world's names are granted against the bytes that
/// took them, never its own.
#[tokio::test]
async fn twenty_worlds_rotated_three_at_a_time_are_never_refused() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let mut held = None;
    for n in 0..20 {
        let world = slot_world(n, n % 3);
        client::declare(&s, (), &world)
            .await
            .unwrap()
            .unwrap_or_else(|e| panic!("world {n}: {e:?}"));
        if n == 1 {
            // A program holds a grant on world 1's slot.
            held = Some((
                stranger_grant(&d, &slot_iface(1), None).await,
                digest_of_bytes(&world),
            ));
        }
        let kept = kept(&d, "proxy");
        let limit = if (4..12).contains(&n) { 4 } else { 3 };
        assert!(kept.len() <= limit, "after world {n}: {} kept", kept.len());
        if let Some((_, was)) = held.as_ref().filter(|_| n < 12) {
            assert!(
                kept.contains(was),
                "after world {n}: the held grant's declaration is kept"
            );
        }
        // Every slot's name resolves to the world that took it last.
        for slot in 0..3 {
            if slot > n {
                continue;
            }
            let owner = (0..=n)
                .rev()
                .find(|k| k % 3 == slot)
                .expect("a world of the slot");
            let serving = d.apps.serving(&ProvidedRequest {
                kind: slot_iface(slot),
                app: "proxy".into(),
                pinned: None,
                declaration: None,
            });
            assert_eq!(
                serving.ok(),
                Some(digest_of_bytes(&slot_world(owner, slot))),
                "slot {slot} after world {n}"
            );
        }
        if n == 11 {
            // The grant goes: world 1 retires at the next declare.
            let (token, _) = held.as_ref().expect("held from world 1");
            assert!(d.grants.lock().unwrap().revoke(token));
        }
    }
    let (_, was) = held.expect("held");
    assert!(
        !kept(&d, "proxy").contains(&was),
        "world 1 retired once its grant went"
    );
    // A retired world's name is granted against the bytes that took it.
    let token = stranger_grant(&d, &slot_iface(1), None).await;
    assert_eq!(digest_of(&d, &token), digest_of_bytes(&slot_world(19, 1)));
}

/// U3, a hostile application: retiring takes nothing from the bound. Eight
/// worlds that each own a name of their own: a ninth is refused, as
/// before, even one that would take another's only name (the bound counts
/// the worlds live before the declare). Once one of the eight gives its
/// name away (world 1 declared again, other bytes, naming world 0's slot
/// too), world 0 owns nothing, retires, and the ninth fits.
#[tokio::test]
async fn worlds_that_own_names_still_meet_the_ninth_refused() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    for n in 0..MAX_CURRENT_WORLDS {
        client::declare(&s, (), &slot_world(n, n))
            .await
            .unwrap()
            .unwrap_or_else(|e| panic!("world {n}: {e:?}"));
    }
    for slot in [MAX_CURRENT_WORLDS, 0] {
        refused_because(
            client::declare(&s, (), &slot_world(MAX_CURRENT_WORLDS, slot))
                .await
                .unwrap(),
            "worlds",
        )
        .expect("a ninth world");
    }
    // World 1 takes world 0's only name: world 0 retires.
    let both = slots_world(1, &[1, 0]);
    client::declare(&s, (), &both)
        .await
        .unwrap()
        .expect("world 1 again");
    assert!(
        !kept(&d, "proxy").contains(&digest_of_bytes(&slot_world(0, 0))),
        "world 0 retired"
    );
    client::declare(&s, (), &slot_world(MAX_CURRENT_WORLDS, MAX_CURRENT_WORLDS))
        .await
        .unwrap()
        .expect("the ninth fits once world 0 retired");
    assert_eq!(kept(&d, "proxy").len(), MAX_CURRENT_WORLDS);
}

/// U3 fix 1 (the critique's five steps): a world retired by a revoke does
/// not come back. R (world 0) serves slot 0, a program holds a grant on it,
/// T (world 1) serves slots 0 and 1 (R kept: held), the grant is revoked
/// (nothing prunes), and T' (world 1 again) serves slot 1 only: slot 0 is
/// then served by nothing, not by R's stale bytes.
#[tokio::test]
async fn a_world_retired_by_a_revoke_does_not_come_back() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let r = slot_world(0, 0);
    client::declare(&s, (), &r).await.unwrap().expect("R");
    let g = stranger_grant(&d, &slot_iface(0), None).await;
    client::declare(&s, (), &slots_world(1, &[0, 1]))
        .await
        .unwrap()
        .expect("T");
    assert!(kept(&d, "proxy").contains(&digest_of_bytes(&r)), "R held");
    assert!(d.grants.lock().unwrap().revoke(&g));
    client::declare(&s, (), &slots_world(1, &[1]))
        .await
        .unwrap()
        .expect("T'");
    let serving = d.apps.serving(&ProvidedRequest {
        kind: slot_iface(0),
        app: "proxy".into(),
        pinned: None,
        declaration: None,
    });
    assert!(serving.is_err(), "slot 0 served by nothing: {serving:?}");
    assert!(d.apps.provider(&slot_iface(0)).is_none());
    assert!(
        !kept(&d, "proxy").contains(&digest_of_bytes(&r)),
        "R forgotten"
    );
}

/// U3 fixes 1 and 2: eight live worlds, world 7 live only through a grant
/// (world 0 took its slot); the grant is revoked, so world 7 is retired
/// and, until a declare, still kept. The design's claim: a released grant
/// frees its world's slot for that very declare, so a ninth world fits.
/// And the bound holds in the arm for bytes already kept: world 7's exact
/// bytes, kept again as they were in the window between a declare's record
/// and its prune (put back by hand), are refused as a ninth.
#[tokio::test]
async fn a_revoke_frees_a_slot_and_the_old_bytes_meet_the_bound() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    for n in 0..MAX_CURRENT_WORLDS {
        client::declare(&s, (), &slot_world(n, n))
            .await
            .unwrap()
            .unwrap_or_else(|e| panic!("world {n}: {e:?}"));
    }
    let seven = slot_world(7, 7);
    let g = stranger_grant(&d, &slot_iface(7), None).await;
    client::declare(&s, (), &slots_world(0, &[0, 7]))
        .await
        .unwrap()
        .expect("world 0 takes slot 7");
    assert!(
        kept(&d, "proxy").contains(&digest_of_bytes(&seven)),
        "world 7 held"
    );
    let saved = d.apps.state().declarations["proxy"][&digest_of_bytes(&seven)].clone();
    assert!(d.grants.lock().unwrap().revoke(&g));
    // The revoke freed world 7's slot: a ninth world fits, at once.
    client::declare(&s, (), &slot_world(8, 8))
        .await
        .unwrap()
        .expect("a ninth world, world 7's slot freed by the revoke");
    assert!(!kept(&d, "proxy").contains(&digest_of_bytes(&seven)));
    // World 7 kept again, as in the window before a prune.
    d.apps
        .state()
        .declarations
        .get_mut("proxy")
        .expect("proxy's")
        .insert(saved.digest.clone(), saved);
    refused_because(client::declare(&s, (), &seven).await.unwrap(), "worlds")
        .expect("world 7's old bytes are a ninth world");
}

// ==============================================================================
// Restore
// ==============================================================================

/// A restart keeps both worlds current: the world is read from each row's
/// own bytes. The rows carry no world (they are what mission 7 wrote).
#[tokio::test]
async fn a_restart_keeps_both_worlds_current() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();
    let configured = [("proxy", key.public())];
    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    let a = client::declare(&s, (), &plugin_world(PLUGIN_WORLD))
        .await
        .unwrap()
        .unwrap();
    let b = client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    // Held by `proxy` itself (`request-for`, kept across a restart; a
    // local program's `broker.request` grant is not): the gate checks its
    // digest the same way.
    let held = own_token(&s, PLUGINS).await;
    for digest in [&a, &b] {
        let row = db
            .state_get("broker", &format!("appdecl:proxy:{digest}"))
            .await
            .unwrap()
            .expect("persisted");
        let row: serde_json::Value = serde_json::from_slice(&row).unwrap();
        assert!(row.get("world").is_none(), "no world in the row: {row}");
    }
    drop(d);

    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    assert_eq!(own_grant(&s, PLUGIN_KV).await.unwrap(), a);
    assert_eq!(digest_of(&d, &stranger_grant(&d, PLUGINS, None).await), b);
    // The route comes back with the host world's declare, and the grant
    // held across the restart forwards, whatever world A does after.
    client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    assert!(forwards(&d, &held, PLUGINS));
    client::declare(&s, (), &plugin_world(PLUGIN_WORLD_2))
        .await
        .unwrap()
        .unwrap();
    assert!(forwards(&d, &held, PLUGINS));
}

/// U3 fix 4: restore retires a world whose last grant went before the
/// daemon stopped, with nothing pruned since: world 0 (slot 0) is held by
/// `proxy`'s own grant while world 1 takes slot 0; the grant is released
/// (durably) and the daemon stops before any declare. At the restart,
/// `settle`'s prune forgets world 0, its row with it, and world 1 serves
/// slot 0.
#[tokio::test]
async fn restore_retires_a_world_whose_last_grant_went() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();
    let configured = [("proxy", key.public())];
    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    let zero = slot_world(0, 0);
    client::declare(&s, (), &zero)
        .await
        .unwrap()
        .expect("world 0");
    let held = own_token(&s, &slot_iface(0)).await;
    let one = slots_world(1, &[0, 1]);
    client::declare(&s, (), &one)
        .await
        .unwrap()
        .expect("world 1");
    assert!(kept(&d, "proxy").contains(&digest_of_bytes(&zero)), "held");
    assert!(client::release(&s, (), &held).await.unwrap().unwrap());
    // Nothing pruned yet: world 0 is retired, and kept until a declare.
    assert!(kept(&d, "proxy").contains(&digest_of_bytes(&zero)));
    drop(d);

    let d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    assert!(
        !kept(&d, "proxy").contains(&digest_of_bytes(&zero)),
        "retired at restore"
    );
    let row = db
        .state_get(
            "broker",
            &format!("appdecl:proxy:{}", digest_of_bytes(&zero)),
        )
        .await
        .unwrap();
    assert!(row.is_none(), "its row deleted");
    let serving = d.apps.serving(&ProvidedRequest {
        kind: slot_iface(0),
        app: "proxy".into(),
        pinned: None,
        declaration: None,
    });
    assert_eq!(serving.ok(), Some(digest_of_bytes(&one)));
}

/// U3 fix 4, next.md's case: a superseded declaration that a grant still
/// holds, in another world than its successor's, is current and counted
/// across a restart while held (it owns none of the names the successor
/// took), and is forgotten at the first declare after the grant goes.
#[tokio::test]
async fn a_held_superseded_world_is_counted_across_a_restart_and_retires_after() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();
    let configured = [("proxy", key.public())];
    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    let old = slot_world(0, 0);
    client::declare(&s, (), &old)
        .await
        .unwrap()
        .expect("the old world");
    let held = own_token(&s, &slot_iface(0)).await;
    let successor = slots_world(1, &[0, 1]);
    client::declare(&s, (), &successor)
        .await
        .unwrap()
        .expect("its successor, another world");
    drop(d);

    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    let both = kept(&d, "proxy");
    assert!(
        both.contains(&digest_of_bytes(&old)),
        "held: kept, and counted"
    );
    assert_eq!(both.len(), 2);
    let serving = d.apps.serving(&ProvidedRequest {
        kind: slot_iface(0),
        app: "proxy".into(),
        pinned: None,
        declaration: None,
    });
    assert_eq!(
        serving.ok(),
        Some(digest_of_bytes(&successor)),
        "the successor owns slot 0"
    );
    assert!(client::release(&s, (), &held).await.unwrap().unwrap());
    client::declare(&s, (), &successor)
        .await
        .unwrap()
        .expect("the successor again");
    assert!(
        !kept(&d, "proxy").contains(&digest_of_bytes(&old)),
        "retired once released"
    );
}

/// Mission 7's combined declaration (one world importing the plugin
/// capabilities and exporting the served interfaces), as its row was
/// written: it loads into its own world, `proxy:declaration/declaration`.
/// Declaring the plugin world under that name replaces it there, and the
/// host world stands beside it: a grant checked against the combined
/// digest stops once (the switch), a fresh one forwards, and from then on
/// the plugin world moves alone.
#[tokio::test]
async fn mission_sevens_combined_row_loads_and_the_switch_stops_its_grants_once() {
    const COMBINED: &str = r#"
package proxy:declaration@0.1.0;

interface capabilities {
  resource kv {
    get: func(key: string) -> option<string>;
  }
}

world declaration {
  import capabilities;
  export proxy:host/plugin-storage@0.1.0;
  export proxy:host/plugins@0.1.0;
}
"#;
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();
    let configured = [("proxy", key.public())];
    let d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    drop(d);
    // The row as mission 7 wrote it: its fields, by hand.
    let wit = encoded(&[HOST_IFACES], COMBINED);
    let combined = format!("sha256:{:x}", Sha256::digest(&wit));
    let row = serde_json::json!({
        "digest": combined,
        "kinds": [PLUGIN_KV],
        "opaque": ["proxy:declaration/events.request"],
        "seq": 7,
        "wit": base64::engine::general_purpose::STANDARD.encode(&wit),
        "serve": [
            {"interface": STORAGE, "pin_required": true, "functions": ["get"]},
            {"interface": PLUGINS, "pin_required": false, "functions": ["installed"]},
        ],
    });
    db.state_set(
        "broker",
        &format!("appdecl:proxy:{combined}"),
        &serde_json::to_vec(&row).unwrap(),
    )
    .await
    .unwrap();

    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    assert_eq!(
        d.apps.state().declarations["proxy"][&combined].world,
        "proxy:declaration/declaration",
        "the world read from the row's bytes"
    );
    // The upgraded application's session declares the combined bytes once
    // more (as the running proxy would until it restarts), and a program
    // holds a grant checked against them.
    let mut old = plugin_world(PLUGIN_WORLD);
    old.wit = wit.clone();
    old.serve = vec![
        Served {
            interface: STORAGE.into(),
            pin_required: true,
        },
        Served {
            interface: PLUGINS.into(),
            pin_required: false,
        },
    ];
    assert_eq!(
        client::declare(&s, (), &old).await.unwrap().unwrap(),
        combined
    );
    let held = stranger_grant(&d, PLUGINS, None).await;
    assert!(forwards(&d, &held, PLUGINS));

    // The switch: the plugin world first, then the host world.
    let a = client::declare(&s, (), &plugin_world(PLUGIN_WORLD))
        .await
        .unwrap()
        .unwrap();
    let b = client::declare(&s, (), &the_host_world())
        .await
        .unwrap()
        .unwrap();
    assert_ne!(b, combined);
    assert!(!forwards(&d, &held, PLUGINS), "stopped once, at the switch");
    assert_eq!(own_grant(&s, PLUGIN_KV).await.unwrap(), a);
    let fresh = stranger_grant(&d, PLUGINS, None).await;
    assert_eq!(digest_of(&d, &fresh), b);
    assert!(forwards(&d, &fresh, PLUGINS));
    client::declare(&s, (), &plugin_world(PLUGIN_WORLD_2))
        .await
        .unwrap()
        .unwrap();
    assert!(forwards(&d, &fresh, PLUGINS), "and not after the switch");
}

/// Critique A5 6: a stored row whose bytes do not hash to its digest
/// (its key and its `digest` agree, its `wit` is other bytes) is dropped
/// at restore, with its row, rather than standing under a name it is not.
#[tokio::test]
async fn a_row_whose_bytes_are_not_its_digest_is_dropped_at_restore() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();
    let configured = [("proxy", key.public())];
    drop(start(&db, &identity, &configured, Consent::AutoApprove).await);
    let claimed = format!("sha256:{:x}", Sha256::digest(b"other bytes"));
    let row = serde_json::json!({
        "digest": claimed,
        "kinds": [PLUGIN_KV],
        "opaque": [],
        "seq": 1,
        "wit": base64::engine::general_purpose::STANDARD.encode(encoded(&[], PLUGIN_WORLD)),
    });
    let key_name = format!("appdecl:proxy:{claimed}");
    db.state_set("broker", &key_name, &serde_json::to_vec(&row).unwrap())
        .await
        .unwrap();
    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    assert!(d
        .apps
        .state()
        .declarations
        .get("proxy")
        .is_none_or(HashMap::is_empty));
    assert_eq!(db.state_get("broker", &key_name).await.unwrap(), None);
    let s = bind(&mut d, "proxy", &key).await;
    assert!(own_grant(&s, PLUGIN_KV).await.is_err());
}

#[test]
fn a_world_is_read_from_the_bytes() {
    assert_eq!(
        world_of(&encoded(&[], PLUGIN_WORLD)),
        "proxy:declaration/declaration"
    );
    assert_eq!(
        world_of(&encoded(&[HOST_IFACES], HOST_WORLD)),
        "proxy:declaration/host"
    );
    // No world in the package, or more than one: the package's name.
    assert_eq!(world_of(&wit_package(STORE_WIT)), "example:store");
    let two = "package proxy:two@1.0.0;\nworld a {}\nworld b {}\n";
    assert_eq!(world_of(&encoded(&[], two)), "proxy:two");
    // Not a WIT package at all (an opaque-only declaration may be any
    // bytes): one slot of its own.
    assert_eq!(world_of(b"not wasm"), "");
}

// ==============================================================================
// The property
// ==============================================================================

/// The worlds and interfaces the property draws from.
const WORLDS: usize = 3;
const VARIANTS: usize = 2;
const IFACES: usize = 3;

fn iface(i: usize) -> String {
    format!("proxy:host/i{i}@0.1.0")
}

/// One case: what each (world, bytes) declaration serves and names without
/// serving (bit `i` for interface `i`), and the order they are declared in.
/// The serve list is fixed per bytes, as an application's is (the same bytes
/// with another serve list grow one declaration: `declare`'s own rule,
/// tested above it, and not what this property is about).
#[derive(Clone, Debug)]
struct Declares {
    /// Per (world, variant): what it serves, what it names without
    /// serving, and whether it names its world's own opaque kind (a name no
    /// other world has: without it, a world's names can all be taken by
    /// later declarations of other worlds, and it retires: U3).
    table: [[(u8, u8, bool); VARIANTS]; WORLDS],
    steps: Vec<Step>,
}

#[derive(Clone, Copy, Debug)]
enum Step {
    /// The world and variant declared, and the interface (if any) a
    /// program then takes a grant on and holds, so the declaration it was
    /// checked against outlives `prune` (critique A5 2) until revoked.
    Declare(usize, usize, Option<usize>),
    /// The `n`-th held grant (modulo how many) revoked, then `prune` (U3:
    /// a world's last grant gone).
    Revoke(usize),
}

impl quickcheck::Arbitrary for Declares {
    fn arbitrary(g: &mut quickcheck::Gen) -> Self {
        let mut table = [[(0, 0, false); VARIANTS]; WORLDS];
        for row in &mut table {
            for cell in row.iter_mut() {
                let serves = u8::arbitrary(g) % (1 << IFACES);
                let names = (u8::arbitrary(g) % (1 << IFACES)) & !serves;
                // A declaration names at least one thing.
                let opaque = (serves | names) == 0 || bool::arbitrary(g);
                *cell = (serves, names, opaque);
            }
        }
        let len = 1 + usize::arbitrary(g) % 14;
        let steps = (0..len)
            .map(|_| {
                if u8::arbitrary(g) % 5 == 0 {
                    Step::Revoke(usize::arbitrary(g))
                } else {
                    Step::Declare(
                        usize::arbitrary(g) % WORLDS,
                        usize::arbitrary(g) % VARIANTS,
                        bool::arbitrary(g).then(|| usize::arbitrary(g) % IFACES),
                    )
                }
            })
            .collect();
        Declares { table, steps }
    }

    fn shrink(&self) -> Box<dyn Iterator<Item = Self>> {
        // One step fewer at a time.
        let table = self.table;
        let steps = self.steps.clone();
        Box::new(
            (0..steps.len())
                .map(move |n| {
                    let mut fewer = steps.clone();
                    fewer.remove(n);
                    fewer
                })
                .filter(|steps| !steps.is_empty())
                .map(move |steps| Declares { table, steps }),
        )
    }
}

/// Each (world, variant)'s bytes: world `w` of package `proxy:w<w>`, every
/// interface exported (so any may be served), the variant a marker
/// interface of its own (so other bytes, the same world).
fn world_bytes() -> &'static Vec<Vec<Bytes>> {
    static BYTES: std::sync::OnceLock<Vec<Vec<Bytes>>> = std::sync::OnceLock::new();
    BYTES.get_or_init(|| {
        let host: String = std::iter::once("package proxy:host@0.1.0;\n".to_string())
            .chain((0..IFACES).map(|i| format!("interface i{i} {{ f: func(grant: string) -> result; }}\n")))
            .collect();
        let bytes: Vec<Vec<Bytes>> = (0..WORLDS)
            .map(|w| {
                (0..VARIANTS)
                    .map(|v| {
                        let exports: String = (0..IFACES)
                            .map(|i| format!("  export {};\n", iface(i)))
                            .collect();
                        encoded(
                            &[&host],
                            &format!(
                                "package proxy:w{w}@0.1.0;\ninterface marker{v} {{ type t = u32; }}\nworld w {{\n{exports}}}\n"
                            ),
                        )
                    })
                    .collect()
            })
            .collect();
        let all: std::collections::HashSet<&Bytes> = bytes.iter().flatten().collect();
        assert_eq!(all.len(), WORLDS * VARIANTS, "every variant is other bytes");
        bytes
    })
}

/// For any sequence of declares by one application, a grant's call is
/// forwarded if and only if its digest is that of the latest declare of the
/// world that last named its interface, and that declare serves it. And
/// (U3) for any sequence of declares and revocations: a world's
/// declarations are kept if and only if the world is live (its latest
/// declaration owns a name, or a live grant names one of its
/// declarations), and a held grant's declaration is always kept.
fn forwarded_iff_the_latest_naming_world_serves(case: Declares) -> quickcheck::TestResult {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime");
    rt.block_on(async move {
        let d = Daemon::new(Consent::AutoApprove);
        let key = ezcap::Keypair::generate().expect("key");
        d.apps.configure("proxy", key.public()).expect("configured");
        let cx = ReqCtx {
            app: Some("proxy".into()),
            ..Default::default()
        };
        let digest =
            |w: usize, v: usize| format!("sha256:{:x}", Sha256::digest(&world_bytes()[w][v]));
        let bit = |mask: u8, i: usize| mask & (1 << i) != 0;
        // The model: each world's latest declare (step, variant).
        let mut latest: [Option<(usize, usize)>; WORLDS] = [None; WORLDS];
        // Grants held: (token, interface, the digest it was checked
        // against, the world it is of).
        let mut held: Vec<(String, usize, String, usize)> = Vec::new();
        // U3, the model's retirement: a world whose latest declare owns no
        // name (its own opaque kind, or an interface it is the owner of) and
        // of which no grant is held is forgotten, at a declare: before it
        // decides (fix 1) and at its prune after. It does not come back
        // when the world that took its names withdraws them. A revoke
        // forgets nothing by itself.
        let forget = |latest: &mut [Option<(usize, usize)>; WORLDS],
                      held: &[(String, usize, String, usize)]| {
            let owner = |latest: &[Option<(usize, usize)>; WORLDS], i: usize| {
                (0..WORLDS)
                    .filter_map(|w| latest[w].map(|(step, v)| (step, w, v)))
                    .filter(|&(_, w, v)| {
                        let (serves, names, _) = case.table[w][v];
                        bit(serves | names, i)
                    })
                    .max()
            };
            let snapshot = *latest;
            for (world, slot) in latest.iter_mut().enumerate() {
                let owns = slot.is_some_and(|(_, lv)| {
                    let (serves, names, opaque) = case.table[world][lv];
                    opaque
                        || (0..IFACES).any(|i| {
                            bit(serves | names, i)
                                && owner(&snapshot, i).is_some_and(|(_, ow, _)| ow == world)
                        })
                });
                if !owns && !held.iter().any(|(.., gw)| *gw == world) {
                    *slot = None;
                }
            }
        };
        for (step, &what) in case.steps.iter().enumerate() {
            // The owner of interface `i` now: of the worlds' latest
            // declares naming it, the latest; served or only named.
            let owner_of = |latest: &[Option<(usize, usize)>; WORLDS], i: usize| {
                (0..WORLDS)
                    .filter_map(|w| latest[w].map(|(step, v)| (step, w, v)))
                    .filter(|&(_, w, v)| {
                        let (serves, names, _) = case.table[w][v];
                        bit(serves | names, i)
                    })
                    .max()
            };
            let (w, v) = match what {
                Step::Revoke(n) => {
                    if held.is_empty() {
                        continue;
                    }
                    // Nothing prunes at a revoke (the daemon does not):
                    // the world it frees is forgotten at the next declare.
                    let (token, ..) = held.remove(n % held.len());
                    assert!(d.grants.lock().unwrap().revoke(&token), "a held grant");
                    (usize::MAX, usize::MAX)
                }
                Step::Declare(w, v, hold) => {
                    forget(&mut latest, &held);
                    let (serves, names, opaque) = case.table[w][v];
                    let declaration = ServerDeclaration {
                        wit: world_bytes()[w][v].clone(),
                        kinds: (0..IFACES).filter(|&i| bit(names, i)).map(iface).collect(),
                        opaque: if opaque {
                            vec![format!("proxy:w{w}/events.request")]
                        } else {
                            vec![]
                        },
                        serve: (0..IFACES)
                            .filter(|&i| bit(serves, i))
                            .map(|i| ServerServed {
                                interface: iface(i),
                                pin_required: false,
                            })
                            .collect(),
                    };
                    match d.apps.declare(cx.clone(), declaration).await {
                        Ok(Ok(got)) if got == digest(w, v) => {}
                        other => {
                            return quickcheck::TestResult::error(format!(
                                "declare {w}/{v}: {other:?}"
                            ))
                        }
                    }
                    latest[w] = Some((step, v));
                    forget(&mut latest, &held);
                    if let Some(i) = hold {
                        if let Some((_, ow, ov)) = owner_of(&latest, i)
                            .filter(|&(_, ow, ov)| bit(case.table[ow][ov].0, i))
                        {
                            let token = d
                                .broker
                                .request(
                                    ReqCtx::default(),
                                    provided("proxy", &iface(i), None),
                                    "held".into(),
                                    None,
                                )
                                .await
                                .expect("invoke request")
                                .expect("a served interface is granted")
                                .token;
                            held.push((token, i, digest(ow, ov), ow));
                        }
                    }
                    (w, v)
                }
            };
            let expected_of = |i: usize| {
                owner_of(&latest, i)
                    .filter(|&(_, w, v)| bit(case.table[w][v].0, i))
                    .map(|(_, w, v)| digest(w, v))
            };
            let serving = |kind: String| {
                d.apps.serving(&ProvidedRequest {
                    kind,
                    app: "proxy".into(),
                    pinned: None,
                    declaration: None,
                })
            };
            for i in 0..IFACES {
                let expected = expected_of(i);
                let routed = d.apps.provider(&iface(i)).map(|s| s.digest);
                // What `broker.request` would check a new grant against,
                // for the interface and for its function: a function
                // belongs to the declaration its interface belongs to
                // (critique A5 3).
                let granted = serving(iface(i));
                let function = serving(format!("{}.f", iface(i)));
                if routed != expected
                    || granted.as_ref().ok() != expected.as_ref()
                    || function.as_ref().ok() != expected.as_ref()
                {
                    return quickcheck::TestResult::error(format!(
                        "after step {step} ({w}/{v}), interface {i}: routed {routed:?}, \
                         granted {granted:?}, its function {function:?}, expected {expected:?}"
                    ));
                }
            }
            // Every grant held: forwarded if and only if the model says
            // its digest is the one serving its interface now.
            for (token, i, was, _) in &held {
                let model = expected_of(*i).as_ref() == Some(was);
                if forwards(&d, token, &iface(*i)) != model {
                    return quickcheck::TestResult::error(format!(
                        "after step {step} ({w}/{v}), a grant on interface {i} checked \
                         against {was}: forwarded {}, the model says {model}",
                        !model
                    ));
                }
            }
            // U3: which worlds are kept: those the model has not forgotten.
            let kept: std::collections::HashSet<String> = d
                .apps
                .state()
                .declarations
                .get("proxy")
                .map(|by_digest| by_digest.keys().cloned().collect())
                .unwrap_or_default();
            for (world, slot) in latest.iter().enumerate() {
                let live = slot.is_some();
                let any_kept = (0..VARIANTS).any(|var| kept.contains(&digest(world, var)));
                if any_kept != live {
                    return quickcheck::TestResult::error(format!(
                        "after step {step}, world {world}: kept {any_kept}, the model says live {live}"
                    ));
                }
            }
            for (_, i, was, _) in &held {
                if !kept.contains(was) {
                    return quickcheck::TestResult::error(format!(
                        "after step {step}, the declaration {was} a grant on interface {i} holds was forgotten"
                    ));
                }
            }
        }
        quickcheck::TestResult::passed()
    })
}

#[test]
fn a_call_is_forwarded_iff_the_latest_declare_of_the_world_naming_it_serves_it() {
    quickcheck::QuickCheck::new().tests(300).quickcheck(
        forwarded_iff_the_latest_naming_world_serves as fn(Declares) -> quickcheck::TestResult,
    );
}
