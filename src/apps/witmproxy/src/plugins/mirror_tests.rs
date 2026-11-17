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
        answered_ms: std::sync::atomic::AtomicI64::new(0),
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
        answered_ms: std::sync::atomic::AtomicI64::new(0),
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

// ------------------------------------------------------------------------------
// Kinds the daemon serves (`inference`, `annotator`)
// ------------------------------------------------------------------------------

fn served(token: &str, subject: Option<&str>, kind: WireKind, revision: u64) -> HeldGrant {
    HeldGrant {
        token: token.to_string(),
        subject: subject.map(str::to_string),
        kind,
        scope: WireScope {
            when: "true".to_string(),
            allow: "state.tokens < 1000".to_string(),
        },
        expires_in_secs: None,
        summary: String::new(),
        revision,
    }
}

fn inference_kind() -> WireKind {
    WireKind::Inference(
        icanhaz_client::bindings::broker::icanhaz::nocap::types::InferenceRequest {
            models: vec![],
        },
    )
}

fn annotate_kind(provides: &str, lent: &str) -> WireKind {
    WireKind::Component(
        icanhaz_client::bindings::broker::icanhaz::nocap::types::ComponentRequest {
            provides: provides.to_string(),
            provider: None,
            delegated: vec![lent.to_string()],
            source: None,
        },
    )
}

/// Recorded, not enforced: the token is handed to the resource of the
/// plugin it is held for, which asked for it, and to no other; nothing is
/// adopted into the store; a revocation takes it away.
#[tokio::test]
async fn a_served_grant_is_handed_only_to_the_plugin_it_is_held_for() {
    let m = mirror();
    let other = "@ezco/other";
    m.set_proposals(
        PLUGIN,
        &[cap(
            CapabilityKind::Inference,
            "true",
            "state.tokens < 1000",
        )],
    );
    m.set_proposals(other, &[cap(CapabilityKind::Inference, "true", "true")]);
    // An inference grant not recorded as asked for as the plugin's model
    // (one lent to its annotator, or one nothing here asked for) is never
    // its model (fix round, item 1).
    assert!(apply(
        &m,
        served("t-lent", Some(PLUGIN), inference_kind(), 1)
    ));
    let inference = CapabilityKind::Inference;
    assert_eq!(m.served_token(PLUGIN, &inference), None);
    assert!(
        m.apply_model_reply(served("t-inf", Some(PLUGIN), inference_kind(), 2))
            .await
    );
    assert_eq!(m.served_token(PLUGIN, &inference).as_deref(), Some("t-inf"));
    assert_eq!(
        m.inference_held_for(PLUGIN, false)
            .map(|(t, _)| t)
            .as_deref(),
        Some("t-lent")
    );
    // The model and the lent grant are two capabilities: the newer does
    // not supersede the other (the merge with review 8's supersede).
    assert!(m.superseded().is_empty(), "{:?}", m.superseded());
    // Another plugin, proposing the same kind, is handed nothing of it.
    assert_eq!(m.served_token(other, &inference), None);
    // Nothing of it is admitted here: no copy in the store.
    assert!(matches!(
        m.provider_admission(PLUGIN, &inference, PLUGIN),
        Admission::Denied
    ));
    assert!(grants::lock(&m.grants).counter("t-inf", "calls").is_none());
    // Revoked at the daemon: gone.
    assert!(m.apply("t-inf", 3, HeldState::Revoked));
    assert_eq!(m.served_token(PLUGIN, &inference), None);
}

/// Held for nobody, for a plugin that does not propose the kind (the
/// inference grant lent to an annotator), or a component grant for another
/// interface: recorded, never handed out.
#[test]
fn a_served_grant_nothing_proposes_is_held_and_not_handed_out() {
    let m = mirror();
    m.set_proposals(
        PLUGIN,
        &[cap(
            CapabilityKind::Annotator,
            "true",
            "state.tokens < 1000",
        )],
    );
    apply(&m, served("lent", Some(PLUGIN), inference_kind(), 1));
    apply(&m, served("own", None, inference_kind(), 2));
    apply(
        &m,
        served(
            "elsewhere",
            Some(PLUGIN),
            annotate_kind("example:other/annotate@0.1.0", "lent"),
            3,
        ),
    );
    assert_eq!(m.served_token(PLUGIN, &CapabilityKind::Inference), None);
    assert_eq!(
        m.held_for(PLUGIN, &CapabilityKind::Inference)
            .map(|(t, _)| t)
            .as_deref(),
        Some("lent"),
        "held, to be lent"
    );
    assert_eq!(m.served_token(PLUGIN, &CapabilityKind::Annotator), None);
    apply(
        &m,
        served(
            "annotator",
            Some(PLUGIN),
            annotate_kind(icanhaz_client::ANNOTATE_INTERFACE, "lent"),
            4,
        ),
    );
    assert_eq!(
        m.served_token(PLUGIN, &CapabilityKind::Annotator)
            .as_deref(),
        Some("annotator")
    );
    assert_eq!(m.delegated_of("annotator"), Some(vec!["lent".to_string()]));
}

/// Second host review, 3, for the kinds the daemon serves: a refused
/// `inference` (or `annotator`) capability is not proposed, so a grant
/// still held for it (left over) is handed to no resource.
#[tokio::test]
async fn a_refused_served_capability_is_handed_nothing_that_is_held() {
    let m = mirror();
    let mut refused = cap(CapabilityKind::Inference, "true", "true");
    refused.granted = false;
    m.set_proposals(PLUGIN, &[refused]);
    // Asked for as the plugin's model (an inference grant of no recorded
    // purpose is lent, and never handed out as one: fix round, item 1).
    assert!(
        m.apply_model_reply(served("t-left", Some(PLUGIN), inference_kind(), 1))
            .await
    );
    assert_eq!(m.served_token(PLUGIN, &CapabilityKind::Inference), None);
    m.set_proposals(PLUGIN, &[cap(CapabilityKind::Inference, "true", "true")]);
    assert_eq!(
        m.served_token(PLUGIN, &CapabilityKind::Inference)
            .as_deref(),
        Some("t-left"),
        "granted, it is"
    );
}

/// Second host review, 8 (second half): a saved grant is bound to the
/// component it was decided for, so a copy saved for one component is not
/// served to another under the same subject.
#[tokio::test]
async fn a_saved_grant_is_bound_to_its_component() {
    let (db, _dir) = crate::test_utils::create_db().await;
    let storage = CapabilityKind::LocalStorage;
    let m = mirror();
    m.save_in(db.clone());
    m.set_component(PLUGIN, "digest-one");
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", "true", 1));
    m.save().await;
    for (digest, served) in [("digest-two", false), ("digest-one", true)] {
        let again = mirror();
        again.set_component(PLUGIN, digest);
        again.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
        again.load(&db).await.expect("loaded");
        assert_eq!(again.enforces(PLUGIN, &storage), served, "{digest}");
    }
}

/// Second host review, 10. As found, two live grants for one (subject,
/// kind) (a release that failed after an approved replacement, two
/// installs racing) both stayed in force: revoking the newer left the older
/// admitting. Now adopting the newer stops enforcing the older here, and
/// the feed retries its release.
#[test]
fn an_older_grant_for_the_same_capability_is_superseded() {
    let m = mirror();
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("old", PLUGIN, &storage, "true", "true", 1));
    apply(&m, held("new", PLUGIN, &storage, "true", "true", 2));
    assert!(m.enforces(PLUGIN, &storage));
    assert!(
        m.superseded().contains(&"old".to_string()),
        "to be released"
    );
    assert!(m.apply("new", 3, HeldState::Revoked));
    assert!(
        matches!(
            store_key(&m, PLUGIN, "a"),
            Err(CapabilityError::Unavailable)
        ),
        "the older one does not take over"
    );
    // Re-proposing (a reload) does not bring it back either.
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    assert!(!m.enforces(PLUGIN, &storage));
}

/// Host review, 5: no log line carries a bearer token; a token is named by
/// its fingerprint (the first 16 hex of its SHA-256). Every log macro in
/// the files that handle tokens that mentions one passes it through
/// `fingerprint`. (A capturing subscriber is not reliable beside the
/// suite's parallel tests: `tracing`'s per-callsite interest is
/// process-wide, and another test's thread can settle it before this one's
/// subscriber exists.)
#[test]
fn no_log_line_carries_a_token() {
    let token = "secret-token-0001";
    let print = crate::plugins::mirror::fingerprint(token);
    assert_eq!(print.len(), 16);
    assert!(print.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(!print.contains(token) && !token.contains(&print));
    for (file, source) in [
        ("mirror.rs", include_str!("mirror.rs")),
        ("icanhaz.rs", include_str!("icanhaz.rs")),
        ("registry.rs", include_str!("registry.rs")),
        ("served.rs", include_str!("../wasm/served.rs")),
    ] {
        for mac in ["info!(", "warn!(", "debug!(", "error!(", "trace!("] {
            let mut rest = source;
            while let Some(at) = rest.find(mac) {
                let call = &rest[at..];
                // To the macro's closing parenthesis.
                let mut depth = 0usize;
                let mut end = call.len();
                for (i, c) in call.char_indices() {
                    match c {
                        '(' => depth += 1,
                        ')' => {
                            depth -= 1;
                            if depth == 0 {
                                end = i;
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                let call = &call[..end];
                let names_one = call.contains("%token")
                    || call.contains("token = %")
                    || call.contains("token,")
                    || call.contains("?token");
                assert!(
                    !names_one || call.contains("fingerprint("),
                    "{file}: a token logged as is: {call}"
                );
                rest = &rest[at + mac.len()..];
            }
        }
    }
}

/// Found by the live run's flakes (`database is locked` at
/// `register_plugin`): a plugin's row is written (`WitmPlugin::insert_tx`
/// reads the stored limits, then replaces the row) while the mirror saves
/// its copy on another connection. A deferred transaction that has read
/// cannot take the write lock once another connection has committed, so
/// the install failed at once. Racing, many times: every write lands.
#[tokio::test(flavor = "multi_thread")]
async fn a_plugin_written_beside_the_mirrors_saves_is_never_locked_out() {
    use crate::db::Insert as _;
    let (db, _dir) = crate::test_utils::create_db().await;
    let m = mirror();
    m.save_in(db.clone());
    let storage = CapabilityKind::LocalStorage;
    m.set_proposals(PLUGIN, &[cap(storage, "true", "true")]);
    apply(&m, held("t1", PLUGIN, &storage, "true", "true", 1));
    let plugin = crate::plugins::WitmPlugin::from(crate::wasm::bindgen::PluginManifest {
        name: "noshorts".into(),
        namespace: "ezco".into(),
        author: String::new(),
        version: "0.1.0".into(),
        description: String::new(),
        license: String::new(),
        url: String::new(),
        publickey: vec![1, 2, 3],
        capabilities: vec![],
        metadata: vec![],
        configuration: vec![],
    });
    let mut plugin = plugin;
    plugin.capabilities = vec![cap(storage, "true", "true")];
    plugin.metadata.insert("k".into(), "v".into());
    let mut failed = Vec::new();
    for _ in 0..40 {
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..4 {
            let (p, mut d) = (plugin.clone(), db.clone());
            tasks
                .spawn(async move { p.insert(&mut d).await.map_err(|e| format!("insert: {e:#}")) });
            let (m, d) = (Arc::clone(&m), db.clone());
            tasks.spawn(async move { m.save_to(&d).await.map_err(|e| format!("save: {e:#}")) });
        }
        while let Some(done) = tasks.join_next().await {
            if let Err(e) = done.expect("ran") {
                failed.push(e);
            }
        }
    }
    assert!(
        failed.is_empty(),
        "{} writes failed: {:?}",
        failed.len(),
        failed.first()
    );
}

/// Critique 2 of item 4's second pass: with the lease lapsed, a grant that
/// is held is "unavailable" (the caller judges the event by the plugin's own
/// proposal), while a capability with no slot (never granted, refused,
/// revoked) is a plain no-match: nothing is refused for it.
#[test]
fn a_lapsed_lease_is_unavailable_only_where_a_grant_is_held() {
    let env = crate::wasm::bindgen::witmproxy::plugin::capabilities::Event::register(
        Env::builder().with_standard(true),
    )
    .and_then(|builder| Ok(builder.build()?))
    .expect("the event environment builds");
    let m = Mirror::new(
        grants::shared().expect("the built-in environments"),
        Box::leak(Box::new(env)),
        Duration::from_millis(1),
    );
    let request = CapabilityKind::HandleEvent(EventKind::Request);
    let response = CapabilityKind::HandleEvent(EventKind::Response);
    m.set_proposals(
        PLUGIN,
        &[cap(request, r#"request.host() == "a.example""#, "true")],
    );
    apply(&m, held("t1", PLUGIN, &request, "true", "true", 1));
    let deadline = Instant::now() + Duration::from_secs(30);
    while m.lease.holds() && Instant::now() < deadline {
        std::thread::yield_now();
    }
    assert!(!m.lease.holds(), "the 1 ms lease lapsed with no answer");

    let req = hyper::Request::builder()
        .uri("https://a.example/")
        .body(http_body_util::Empty::<bytes::Bytes>::new())
        .expect("a request");
    let event =
        wasmtime_wasi_http::p3::Request::from_http(wasmtime_wasi_http::default_hooks(), req).0;
    assert!(
        m.event_state(PLUGIN, &request, &event).is_err(),
        "held but unavailable"
    );
    assert_eq!(
        m.event_state(PLUGIN, &response, &event),
        Ok(crate::plugins::ScopeVerdict::NoMatch),
        "no slot: a no-match whatever the lease"
    );
    assert_eq!(
        m.event_state("@someone/else", &request, &event),
        Ok(crate::plugins::ScopeVerdict::NoMatch)
    );
}

/// A fresh database has no saved copy: loading says nothing (final pass,
/// 4). It used to warn that "the saved copy of icanhaz grants is another
/// daemon's; discarded" on every first `witm plugin add`.
#[tokio::test]
async fn no_saved_copy_is_no_warning() {
    #[derive(Clone, Default)]
    struct Lines(Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for Lines {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let lines = Lines::default();
    let writer = lines.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .with_max_level(tracing::Level::WARN)
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let (db, _dir) = crate::test_utils::create_db().await;
    let m = mirror();
    m.of_daemon(Some("a-daemon".to_string()));
    assert_eq!(m.load(&db).await.expect("loaded"), 0);
    let said = String::from_utf8(lines.0.lock().unwrap().clone()).unwrap();
    assert!(!said.contains("discarded"), "{said}");
}
