// SPDX-License-Identifier: AGPL-3.0-only
//! The mirror's rules, one by one, without a daemon: states are handed to
//! [`Mirror::apply`] and [`Mirror::reconcile_locked`] as the feed would.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;
use crate::wasm::bindgen::ezco::ezcap::types::{CapabilityError, Scope as ScopeWire};
use crate::wasm::bindgen::witmproxy::plugin::capabilities::Capability as WitCapability;
use icanhaz_client::applications::{Cursor, Holdings};
use icanhaz_client::bindings::broker::ezco::ezcap::types::Scope as WireScope;
use icanhaz_client::bindings::broker::icanhaz::nocap::types::ProvidedRequest;

const PLUGIN: &str = "@ezco/noshorts";

fn mirror() -> Arc<Mirror> {
    for_tests()
}

fn cap(kind: CapabilityKind, when: &str, allow: &str) -> Capability {
    Capability {
        inner: WitCapability {
            kind,
            scope: ScopeWire {
                when: when.to_string(),
                allow: allow.to_string(),
            },
        },
        granted: true,
        when: None,
        token: None,
    }
}

fn held(
    token: &str,
    subject: &str,
    kind: &CapabilityKind,
    when: &str,
    allow: &str,
    revision: u64,
) -> HeldGrant {
    HeldGrant {
        token: token.to_string(),
        subject: Some(subject.to_string()),
        kind: WireKind::Provided(ProvidedRequest {
            kind: kind_path(kind),
            app: APPLICATION.to_string(),
            pinned: Some(subject.to_string()),
            declaration: Some("sha256:test".to_string()),
        }),
        scope: WireScope {
            when: when.to_string(),
            allow: allow.to_string(),
        },
        expires_in_secs: None,
        summary: String::new(),
        revision,
    }
}

fn current(grant: HeldGrant) -> (String, u64, HeldState) {
    (
        grant.token.clone(),
        grant.revision,
        HeldState::Current(grant),
    )
}

fn apply(mirror: &Mirror, grant: HeldGrant) -> bool {
    let (token, revision, state) = current(grant);
    mirror.apply(&token, revision, state)
}

/// Call `set(key)` on `subject`'s storage as the resource would.
fn store_key(mirror: &Mirror, subject: &str, key: &str) -> Result<(), CapabilityError> {
    let admission = mirror.provider_admission(subject, &CapabilityKind::LocalStorage, subject);
    crate::wasm::admit_for_test(
        &admission,
        "set",
        vec![("key", key.into()), ("value", vec![1u8].into())],
        1,
    )
}

const SEEN: &str = r#"call.args.key.startsWith("seen/")"#;

#[test]
fn what_is_enforced_is_never_wider_than_what_the_plugin_proposed() {
    // Host review 2, A2, at the mirror: a daemon answering `true` for
    // everything (a squatter, a bug) yields the proposal.
    let m = mirror();
    let request = CapabilityKind::HandleEvent(EventKind::Request);
    m.set_proposals(
        PLUGIN,
        &[
            cap(CapabilityKind::LocalStorage, "true", SEEN),
            cap(request, r#"request.host() == "a.example""#, "true"),
        ],
    );
    apply(
        &m,
        held(
            "t1",
            PLUGIN,
            &CapabilityKind::LocalStorage,
            "true",
            "true",
            1,
        ),
    );
    apply(&m, held("t2", PLUGIN, &request, "true", "true", 2));
    assert_eq!(
        m.enforced_scope(PLUGIN, &CapabilityKind::LocalStorage)
            .expect("enforced")
            .allow,
        SEEN
    );
    assert_eq!(
        m.enforced_scope(PLUGIN, &request).expect("enforced").when,
        r#"request.host() == "a.example""#
    );
    assert!(store_key(&m, PLUGIN, "seen/a").is_ok());
    assert!(matches!(
        store_key(&m, PLUGIN, "other/a"),
        Err(CapabilityError::Denied(_))
    ));
}

#[test]
fn a_narrower_answer_is_taken_an_unrelated_one_conjoined_and_a_bad_one_admits_nothing() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", SEEN)]);
    let narrower = format!("({SEEN}) && (size(call.args.key) < 64)");
    apply(&m, held("t1", PLUGIN, &storage, "true", &narrower, 1));
    assert_eq!(
        m.enforced_scope(PLUGIN, &storage).expect("enforced").allow,
        narrower
    );

    let m = mirror();
    m.set_proposals(PLUGIN, &[cap(storage, "true", SEEN)]);
    apply(
        &m,
        held("t1", PLUGIN, &storage, "true", r#"call.args.key == "x""#, 1),
    );
    assert_eq!(
        m.enforced_scope(PLUGIN, &storage).expect("enforced").allow,
        format!(r#"({SEEN}) && (call.args.key == "x")"#)
    );

    // Not canonical (a comment that would hide a disjunction from a textual
    // check), and canonical but not compiling here: nothing is admitted.
    for allow in ["true // ) || (true", "call.args.nonsense == 1"] {
        let m = mirror();
        m.set_proposals(PLUGIN, &[cap(storage, "true", SEEN)]);
        apply(&m, held("t1", PLUGIN, &storage, "true", allow, 1));
        assert!(!m.enforces(PLUGIN, &storage), "{allow}");
        assert!(matches!(
            store_key(&m, PLUGIN, "seen/a"),
            Err(CapabilityError::Unavailable)
        ));
    }
}

/// Re-review D3, kept: with float literals compared as numbers, the wider
/// answer `x < 1.0 / 0.0` "contained" the proposed `x < 1.0 / -0.0`.
#[test]
fn a_signed_zero_does_not_make_a_wider_answer_contained() {
    let proposed = ezcap::Scope::allow("x < 1.0 / -0.0");
    let answered = ezcap::Scope::allow("x < 1.0 / 0.0");
    let met = proposed.meet(&answered).expect("meets");
    let enforced = ezcap::canon::parse(&met.allow).expect("parses");
    assert!(ezcap::canon::contains(
        &ezcap::canon::parse(&proposed.allow).expect("parses"),
        &enforced
    ));
    assert_ne!(met.allow, answered.allow);
}

#[test]
fn an_event_when_that_does_not_compile_here_disables_the_capability() {
    let m = mirror();
    let response = CapabilityKind::HandleEvent(EventKind::Response);
    m.set_proposals(PLUGIN, &[cap(response, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &response, "true", "true", 1));
    assert!(m.enforces(PLUGIN, &response));
    // The tray narrows it with a clause the daemon accepts (it is closed)
    // but witmproxy's event environment has no such variable.
    apply(
        &m,
        held(
            "t1",
            PLUGIN,
            &response,
            "(true) && (nonsense.x == 1)",
            "true",
            2,
        ),
    );
    assert!(!m.enforces(PLUGIN, &response), "fail closed");
}

#[test]
fn older_states_are_ignored_and_revoked_is_final() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", SEEN, 5));
    // An older state (wider) changes nothing.
    assert!(!apply(&m, held("t1", PLUGIN, &storage, "true", "true", 4)));
    assert!(store_key(&m, PLUGIN, "other/a").is_err());
    // Revoked, then anything later for the token is ignored.
    assert!(m.apply("t1", 6, HeldState::Revoked));
    assert!(matches!(
        store_key(&m, PLUGIN, "seen/a"),
        Err(CapabilityError::Unavailable)
    ));
    assert!(!apply(&m, held("t1", PLUGIN, &storage, "true", "true", 7)));
    assert!(!m.enforces(PLUGIN, &storage));

    // The install race: the feed's revocation arrives before the
    // `request-for` reply that issued the grant. The reply is older.
    let m = mirror();
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    assert!(m.apply("t2", 9, HeldState::Revoked));
    assert!(!apply(&m, held("t2", PLUGIN, &storage, "true", "true", 8)));
    assert!(!m.enforces(PLUGIN, &storage));
}

#[test]
fn a_narrowing_moves_the_copy_in_place_with_its_counters() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(
        &m,
        held("t1", PLUGIN, &storage, "true", "state.calls < 3", 1),
    );
    assert!(store_key(&m, PLUGIN, "other/a").is_ok());
    apply(
        &m,
        held(
            "t1",
            PLUGIN,
            &storage,
            "true",
            &format!("(state.calls < 3) && ({SEEN})"),
            2,
        ),
    );
    match store_key(&m, PLUGIN, "other/a") {
        Err(CapabilityError::Denied(sentence)) => {
            assert!(sentence.contains("seen/"), "{sentence}")
        }
        other => panic!("denied with the sentence, not {other:?}"),
    }
    assert!(store_key(&m, PLUGIN, "seen/a").is_ok());
    assert!(store_key(&m, PLUGIN, "seen/b").is_ok());
    assert!(
        store_key(&m, PLUGIN, "seen/c").is_err(),
        "the budget carried over"
    );
}

#[test]
fn a_reconcile_ungrants_what_the_daemon_dropped_and_leaves_unknown_plugins_alone() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("mine", PLUGIN, &storage, "true", "true", 1));
    assert!(m.enforces(PLUGIN, &storage));
    // The daemon holds a grant for a plugin not installed here, and no
    // longer holds this one.
    m.reconcile_locked(Holdings {
        cursor: Cursor {
            epoch: "e".to_string(),
            revision: 10,
        },
        grants: vec![held("theirs", "@ezco/other", &storage, "true", "true", 3)],
    });
    assert!(!m.enforces(PLUGIN, &storage));
    assert!(m.is_revoked("mine"));
    assert!(!m.enforces("@ezco/other", &storage), "nothing proposes it");
    assert!(
        m.held_for("@ezco/other", &storage).is_some(),
        "but it is kept"
    );
    // Another publisher's plugin under the same id is another subject
    // (host review F1: subjects carry the publisher key's fingerprint), and
    // what is held for this one is nothing of its.
    m.set_proposals("@ezco/other@another-key", &[cap(storage, "true", "true")]);
    assert!(!m.enforces("@ezco/other@another-key", &storage));
    assert!(!m.enforces("@ezco/other", &storage), "still not proposed");
    // This publisher's plugin, loaded from witmproxy's database at a
    // restart (it was decided when installed): what is held for it applies.
    // A fresh install is decided first (`Icanhaz::decide`), which keeps a
    // held grant only for the same component or a contained upgrade.
    m.set_proposals("@ezco/other", &[cap(storage, "true", "true")]);
    assert!(m.enforces("@ezco/other", &storage));
    // Tombstones outlive a reconcile (host review F4; they go after
    // `TOMBSTONE_AGE`), so a late reply for this token adopts nothing.
    m.reconcile_locked(Holdings {
        cursor: Cursor {
            epoch: "e".to_string(),
            revision: 11,
        },
        grants: vec![held("theirs", "@ezco/other", &storage, "true", "true", 3)],
    });
    assert!(m.is_revoked("mine"));
}

#[test]
fn a_grant_pinned_elsewhere_the_logger_and_foreign_kinds_are_not_served() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    let mut pinned_elsewhere = held("t1", PLUGIN, &storage, "true", "true", 1);
    if let WireKind::Provided(p) = &mut pinned_elsewhere.kind {
        p.pinned = Some("@ezco/other".to_string());
    }
    apply(&m, pinned_elsewhere);
    assert!(!m.enforces(PLUGIN, &storage));
    let mut another_app = held("t2", PLUGIN, &storage, "true", "true", 2);
    if let WireKind::Provided(p) = &mut another_app.kind {
        p.app = "notwitmproxy".to_string();
    }
    apply(&m, another_app);
    assert!(!m.enforces(PLUGIN, &storage));
    let logger = held("t3", PLUGIN, &CapabilityKind::Logger, "true", "true", 3);
    apply(&m, logger);
    assert!(m.held_for(PLUGIN, &CapabilityKind::Logger).is_none());
}

#[test]
fn a_grant_that_carries_an_expiry_lapses_on_the_mirrors_clock() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    let response = CapabilityKind::HandleEvent(EventKind::Response);
    m.set_proposals(
        PLUGIN,
        &[cap(storage, "true", "true"), cap(response, "true", "true")],
    );
    let mut lapsed = held("t1", PLUGIN, &storage, "true", "true", 1);
    lapsed.expires_in_secs = Some(0);
    apply(&m, lapsed);
    assert!(matches!(
        store_key(&m, PLUGIN, "a"),
        Err(CapabilityError::Unavailable)
    ));
    let mut lapsed = held("t2", PLUGIN, &response, "true", "true", 2);
    lapsed.expires_in_secs = Some(0);
    apply(&m, lapsed);
    assert!(!m.enforces(PLUGIN, &response));
}

#[test]
fn a_lease_lapses_without_an_answer_and_none_never_does() {
    let none = Lease::new(Duration::ZERO);
    none.answered_ms.store(0, Ordering::Release);
    assert!(none.holds());
    let lease = Lease::new(Duration::from_secs(1));
    lease.answered();
    assert!(lease.holds());
    // As if the last answer were long ago: no sleep needed.
    let start = Instant::now()
        .checked_sub(Duration::from_secs(60))
        .expect("the clock is past a minute");
    let old = Lease {
        limit_ms: 1_000,
        start,
        answered_ms: AtomicU64::new(0),
        answered_unix: AtomicU64::new(0),
        closed: std::sync::atomic::AtomicBool::new(false),
    };
    assert!(!old.holds());
    old.answered();
    assert!(old.holds());
    assert_eq!(poll_wait(Duration::ZERO), Duration::from_secs(10));
    assert_eq!(
        poll_wait(Duration::from_secs(1)),
        Duration::from_millis(500)
    );
}

/// A lapsed lease refuses every daemon-held call and event, whatever the
/// mirror holds, and leaves the logger (witmproxy's own) alone.
#[test]
fn past_the_lease_nothing_daemon_held_admits() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", "true", 1));
    let lapsed = Arc::new(Lease {
        limit_ms: 1_000,
        start: Instant::now()
            .checked_sub(Duration::from_secs(60))
            .expect("the clock is past a minute"),
        answered_ms: AtomicU64::new(0),
        answered_unix: AtomicU64::new(0),
        closed: std::sync::atomic::AtomicBool::new(false),
    });
    let admission = match m.provider_admission(PLUGIN, &storage, PLUGIN) {
        Admission::Mirrored {
            grants,
            token,
            caller,
            ..
        } => Admission::Mirrored {
            grants,
            token,
            caller,
            lease: lapsed,
        },
        _ => panic!("a mirrored admission"),
    };
    assert!(matches!(
        crate::wasm::admit_for_test(&admission, "get", vec![("key", "a".into())], 0),
        Err(CapabilityError::Unavailable)
    ));
}

// ------------------------------------------------------------------------------
// Host review (witmproxy half): F2, F3, F4
// ------------------------------------------------------------------------------

/// F2. As found, `Instant::now() + Duration::from_secs(expires_in_secs)`
/// panicked on a large value from the wire, killing the feed task. A
/// lifetime too long to represent is "until revoked".
#[test]
fn a_hostile_lifetime_from_the_wire_does_not_panic() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    let mut forever = held("t1", PLUGIN, &storage, "true", "true", 1);
    forever.expires_in_secs = Some(u64::MAX);
    apply(&m, forever);
    assert!(m.enforces(PLUGIN, &storage));
    assert!(store_key(&m, PLUGIN, "a").is_ok());
}

/// F2. As found, a panic while the mirror's lock was held (or between
/// removing an entry and putting it back) was recovered silently, with a
/// tombstone possibly gone. Now a poisoned mirror fails closed until a
/// reconcile rebuilds it.
#[test]
fn a_poisoned_mirror_fails_closed_until_a_reconcile() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", "true", 1));
    assert!(store_key(&m, PLUGIN, "a").is_ok());
    let poisoner = Arc::clone(&m);
    let _ = std::thread::spawn(move || {
        let _held = poisoner.state.lock();
        panic!("a panic while the mirror is locked");
    })
    .join();
    assert!(matches!(
        store_key(&m, PLUGIN, "a"),
        Err(CapabilityError::Unavailable)
    ));
    assert!(m.untrusted().is_some(), "and it says why");
    m.reconcile_locked(Holdings {
        cursor: Cursor {
            epoch: "e".to_string(),
            revision: 2,
        },
        grants: vec![held("t1", PLUGIN, &storage, "true", "true", 1)],
    });
    assert!(m.untrusted().is_none());
    assert!(store_key(&m, PLUGIN, "a").is_ok());
}

/// F3. As found, a snapshot's revision at or below the mirror's left the
/// mirror's in place, so after a daemon database restore later changes at
/// lower revisions were dropped. The snapshot is authoritative.
#[test]
fn a_reconcile_resets_revisions_to_the_snapshots() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", "true", 10));
    // The daemon's database was restored: it says revision 5, narrower.
    m.reconcile_locked(Holdings {
        cursor: Cursor {
            epoch: "e2".to_string(),
            revision: 5,
        },
        grants: vec![held("t1", PLUGIN, &storage, "true", SEEN, 5)],
    });
    assert_eq!(
        m.enforced_scope(PLUGIN, &storage).expect("enforced").allow,
        SEEN,
        "the snapshot's state"
    );
    // A revocation after it, at revision 6, is applied.
    assert!(m.apply("t1", 6, HeldState::Revoked));
    assert!(!m.enforces(PLUGIN, &storage));
}

/// F4. As found, a reconcile dropped every tombstone, so a `request-for`
/// reply arriving after a revocation and a reconcile adopted the revoked
/// grant. Tombstones now outlive reconciles (for `TOMBSTONE_AGE`).
#[tokio::test]
async fn a_late_reply_after_a_revocation_and_a_reconcile_adopts_nothing() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    let reply = held("t1", PLUGIN, &storage, "true", "true", 1);
    assert!(m.apply("t1", 2, HeldState::Revoked));
    m.reconcile_locked(Holdings {
        cursor: Cursor {
            epoch: "e".to_string(),
            revision: 3,
        },
        grants: vec![],
    });
    m.apply_reply(reply).await;
    assert!(!m.enforces(PLUGIN, &storage));
}

/// F2: a feed task that panics is restarted, and until it is running
/// again daemon-held grants fail closed, saying why.
#[tokio::test]
async fn a_feed_that_panics_is_restarted_and_fails_closed_meanwhile() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", "true", 1));
    let runs = Arc::new(AtomicU64::new(0));
    let (seen_down_tx, seen_down) = tokio::sync::oneshot::channel::<bool>();
    let seen_down_tx = std::sync::Mutex::new(Some(seen_down_tx));
    let supervised = {
        let (m, runs) = (Arc::clone(&m), Arc::clone(&runs));
        tokio::spawn(supervise(Arc::clone(&m), move || {
            let m = Arc::clone(&m);
            let run = runs.fetch_add(1, Ordering::SeqCst);
            let tx = if run == 0 {
                None
            } else {
                seen_down_tx.lock().unwrap().take()
            };
            async move {
                if run == 0 {
                    panic!("the feed panics");
                }
                // The second run: report whether the mirror was closed
                // while the first was down, then idle.
                if let Some(tx) = tx {
                    let _ = tx.send(m.untrusted().is_some());
                }
                std::future::pending::<()>().await;
            }
        }))
    };
    assert!(
        seen_down.await.expect("restarted"),
        "closed while it was down"
    );
    assert!(runs.load(Ordering::SeqCst) >= 2);
    supervised.abort();
}
