// SPDX-License-Identifier: AGPL-3.0-only
//! The grant store's application-facing rules: structured holders, the
//! opaque state, no admission without an environment, rescoping in place,
//! the ordered writer and the change feed. A child module of `broker`, so
//! it can reach the store's private rows.

use super::*;

/// A tiny declared WIT: what an application would send to `declare`.
pub(crate) const STORE_WIT: &str = r#"
package example:store@0.1.0;

interface capabilities {
  resource kv {
    get: func(key: string) -> option<string>;
    set: func(key: string, value: string);
  }
}
"#;

pub(crate) const KV: &str = "example:store/capabilities.kv";

pub(crate) fn kv_env() -> ezcap::CallEnv {
    let mut resolve = wit_parser::Resolve::default();
    resolve
        .push_str("store.wit", STORE_WIT)
        .expect("the test WIT parses");
    ezcap::CallEnv::for_kind(&resolve, &ezcap::Kind::new(KV)).expect("kv has an environment")
}

fn provided(app: &str, digest: &str, kind: &str) -> CapabilityKind {
    CapabilityKind::Provided(ProvidedRequest {
        kind: kind.to_string(),
        app: app.to_string(),
        pinned: Some("@ezco/noshorts".to_string()),
        declaration: Some(digest.to_string()),
    })
}

/// A store with the kv kind declared by `witmproxy` under digest `d1`.
fn declared_store() -> GrantStore {
    let store = GrantStore::default();
    store
        .add_environment(&provided_env_key("witmproxy", "d1", KV), kv_env())
        .expect("environment added");
    store
}

fn issue_app(
    store: &mut GrantStore,
    kind: CapabilityKind,
    scope: EzScope,
    subject: Option<&str>,
) -> Result<String, Denied> {
    let summary = summarize_scoped(&kind, &scope);
    store.issue_for(
        kind,
        scope,
        summary,
        GrantStore::<CapabilityKind>::FOREVER,
        Holder::application("witmproxy", subject),
        Vec::new(),
    )
}

async fn open_db(dir: &tempfile::TempDir) -> crate::store::Store {
    let source = ezdb::KeySource::File(dir.path().join("k"));
    crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
        .await
        .expect("store opens")
}

fn get(key: &str) -> AdmitCall {
    AdmitCall::new("get").arg("key", key)
}

// ------------------------------------------------------------------------------
// Holders
// ------------------------------------------------------------------------------

#[test]
fn holders_compare_application_subject_and_principal_kind_exactly() {
    let mut store = declared_store();
    let kind = provided("witmproxy", "d1", KV);
    let token = issue_app(&mut store, kind, EzScope::unrestricted(), Some("b:c")).unwrap();

    assert!(store.held_by(&token, &Holder::application("witmproxy", Some("b:c"))));
    // The application itself, another subject, another application.
    assert!(!store.held_by(&token, &Holder::application("witmproxy", None)));
    assert!(!store.held_by(&token, &Holder::application("witmproxy", Some("b"))));
    assert!(!store.held_by(&token, &Holder::application("other", Some("b:c"))));
    // A principal whose id reads the same but that is no application's: the
    // principal id `witmproxy:b:c` is for people, not for checks.
    let lookalike = Holder::principal(Principal {
        kind: PrincipalKind::InstalledApp,
        id: "witmproxy:b:c".to_string(),
        display_name: None,
    });
    assert!(!store.held_by(&token, &lookalike));
    // Same id, another kind.
    let peer = Holder {
        principal: Principal {
            kind: PrincipalKind::Peer,
            ..Holder::application("witmproxy", Some("b:c")).principal
        },
        app: Some("witmproxy".to_string()),
        subject: Some("b:c".to_string()),
    };
    assert!(!store.held_by(&token, &peer));
    assert!(!store.held_by(&token, &Holder::principal(anonymous_principal())));
}

#[tokio::test]
async fn granted_lists_only_the_callers_own_holder() {
    use bindings::exports::icanhaz::nocap::broker::Handler as _;
    let grants = Arc::new(Mutex::new(declared_store()));
    let for_subject = issue_app(
        &mut grants.lock().unwrap(),
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        Some("@ezco/noshorts"),
    )
    .unwrap();
    let provider = BrokerProvider::new(grants.clone(), Consent::AutoApprove, Pairings::shared());
    let app = crate::ReqCtx {
        app: Some("witmproxy".to_string()),
        ..Default::default()
    };
    // The application's session lists what it holds for itself, not what it
    // holds for a subject (those it reads through `applications.held`), and
    // `local` lists neither.
    let listed = provider.granted(app.clone()).await.unwrap();
    assert!(listed.iter().all(|g| g.id != for_subject));
    assert!(provider
        .granted(crate::ReqCtx::default())
        .await
        .unwrap()
        .is_empty());
    let own = provider
        .request(
            app.clone(),
            CapabilityKind::Inference(InferenceRequest { models: vec![] }),
            "r".into(),
            None,
        )
        .await
        .unwrap()
        .expect("granted");
    let listed = provider.granted(app).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, own.token);
}

// ------------------------------------------------------------------------------
// No environment, no admission; opaque grants
// ------------------------------------------------------------------------------

#[test]
fn a_restricted_grant_with_no_instance_is_denied() {
    let mut store = GrantStore::default();
    // Issuing refuses it, so plant one as a restore that kept it used to.
    let token = mint_token();
    let kind = CapabilityKind::Sockets(SocketRequest {
        allow: vec![],
        may_listen: false,
    });
    store.grants.insert(
        token.clone(),
        Grant {
            kind,
            scope: EzScope::allow("false"),
            instance: None,
            opaque: false,
            app: None,
            subject: None,
            revision: 0,
            parent: None,
            account: None,
            summary: String::new(),
            expires: Instant::now() + Duration::from_secs(60),
            principal: anonymous_principal(),
            cancel: CancellationToken::new(),
            remote: None,
            via: Vec::new(),
            issued_unix: 0,
            day: None,
        },
    );
    assert!(matches!(
        store.admit(&token, AdmitCall::new("connect")),
        Err(Denied::Unsupported(_))
    ));
    assert!(store.admit_grant(&token).is_err());
    // And issuing one is refused outright.
    assert!(matches!(
        store.issue_scoped(
            CapabilityKind::Sockets(SocketRequest {
                allow: vec![],
                may_listen: false
            }),
            EzScope::allow("false"),
            String::new(),
            Duration::from_secs(60),
            anonymous_principal(),
        ),
        Err(Denied::InvalidScope(_))
    ));
}

#[test]
fn opaque_grants_take_closed_clauses_and_are_never_admitted_here() {
    let mut store = GrantStore::default();
    let event = "witmproxy:plugin/events.request";
    let key = provided_env_key("witmproxy", "d1", event);
    // Not declared opaque (and no environment): refused.
    assert!(issue_app(
        &mut store,
        provided("witmproxy", "d1", event),
        EzScope {
            when: r#"request.host == "youtube.com""#.into(),
            allow: "true".into()
        },
        Some("@ezco/noshorts"),
    )
    .is_err());
    store.add_opaque(&key);
    // A clause that would escape its parentheses once conjoined is refused.
    for escape in ["true) || (true", "(true", ""] {
        let refused = issue_app(
            &mut store,
            provided("witmproxy", "d1", event),
            EzScope {
                when: escape.into(),
                allow: "true".into(),
            },
            Some("@ezco/noshorts"),
        );
        assert!(
            matches!(refused, Err(Denied::InvalidScope(_))),
            "`{escape}`"
        );
    }
    let token = issue_app(
        &mut store,
        provided("witmproxy", "d1", event),
        EzScope {
            when: r#"request.host == "youtube.com""#.into(),
            allow: "true".into(),
        },
        Some("@ezco/noshorts"),
    )
    .expect("an opaque grant issues");
    assert!(matches!(
        store.admit(&token, AdmitCall::new("anything")),
        Err(Denied::Unsupported(_))
    ));
    assert!(matches!(
        store.admit_grant(&token),
        Err(Denied::Unsupported(_))
    ));
    // Rescoped with the same check; the stored scope is what is fed back.
    assert!(store
        .rescope(&token, &Narrowing::when("true) || (true"))
        .is_err());
    store
        .rescope(&token, &Narrowing::when(r#"request.path != "/shorts""#))
        .expect("a closed clause rescopes");
    let held = store.held_grant(&token).expect("held");
    assert_eq!(
        held.scope.when,
        r#"(request.host == "youtube.com") && (request.path != "/shorts")"#
    );
    // Narrowing an opaque grant mints an opaque child, admitted nowhere here.
    let child = store
        .narrow_grant(&token, Narrowing::when("false"))
        .expect("narrowed");
    assert!(store.admit(&child, AdmitCall::new("x")).is_err());
    assert!(store
        .narrow_grant(&token, Narrowing::when("true) || (true"))
        .is_err());
}

// ------------------------------------------------------------------------------
// Rescope in place
// ------------------------------------------------------------------------------

#[test]
fn rescope_keeps_the_token_and_counters_and_binds_descendants() {
    let mut store = declared_store();
    let token = issue_app(
        &mut store,
        provided("witmproxy", "d1", KV),
        EzScope::allow("state.calls < 4"),
        Some("@ezco/noshorts"),
    )
    .unwrap();
    let child = store
        .narrow_grant(&token, Narrowing::default())
        .expect("narrowed");
    assert!(store.admit(&token, get("other/a")).is_ok());
    assert!(store.admit(&child, get("other/a")).is_ok());

    store
        .rescope(
            &token,
            &Narrowing::allow(r#"call.args.key.startsWith("seen/")"#),
        )
        .expect("rescoped");
    // Same token, tightened; the child narrowed before is bound too, and its
    // displayed scope says so.
    assert!(matches!(
        store.admit(&token, get("other/a")),
        Err(Denied::OutOfScope(_))
    ));
    assert!(store.admit(&child, get("other/a")).is_err());
    let child_scope = store.held_grant(&child).expect("live").scope;
    assert!(
        child_scope
            .allow
            .contains(r#"call.args.key.startsWith("seen/")"#),
        "{child_scope:?}"
    );
    // The budget carried over: two calls before, two more and it is spent.
    assert!(store.admit(&token, get("seen/a")).is_ok());
    assert!(store.admit(&child, get("seen/a")).is_ok());
    assert!(store.admit(&token, get("seen/a")).is_err());
    // A clause the interface lacks, or one that is not closed, is refused
    // and changes nothing.
    let before = store.held_grant(&token).expect("live").scope;
    assert!(store
        .rescope(&token, &Narrowing::allow("call.args.ttl > 0"))
        .is_err());
    assert!(store
        .rescope(&token, &Narrowing::allow("true) || (true"))
        .is_err());
    assert_eq!(store.held_grant(&token).expect("live").scope, before);
}

#[test]
fn narrowing_an_application_grant_does_not_reset_its_budget() {
    let mut store = declared_store();
    let token = issue_app(
        &mut store,
        provided("witmproxy", "d1", KV),
        EzScope::allow("state.calls < 1"),
        None,
    )
    .unwrap();
    assert!(store.admit(&token, get("k")).is_ok());
    let child = store.narrow_grant(&token, Narrowing::default()).unwrap();
    assert!(store.admit(&child, get("k")).is_err());
}

#[tokio::test]
async fn the_trays_narrow_forgets_the_pairing_that_covers_the_grant() {
    let grants = GrantStore::shared();
    let pairings = Pairings::shared();
    let origin = "https://site.example";
    let want = CapabilityKind::Process(ProcessRequest {
        image: "/bin/echo".into(),
        args: vec![],
        guest_chooses_argv: true,
    });
    let scope = EzScope::unrestricted();
    let secret = pairings
        .lock()
        .unwrap()
        .remember(None, origin, &want, &scope)
        .expect("secret");
    let token = grants.lock().unwrap().issue(
        want.clone(),
        "process".into(),
        Duration::from_secs(60),
        principal_from_origin(Some(origin)),
    );
    rescope_and_unpair(
        &grants,
        &pairings,
        &token,
        &Narrowing::allow("size(call.args.args) < 2"),
    )
    .await
    .expect("narrowed");
    assert!(
        !pairings
            .lock()
            .unwrap()
            .check(&secret, origin, &want, &scope),
        "the pairing would re-issue the wider scope without consent"
    );
    assert!(grants.lock().unwrap().validate_process(&token).is_ok());
}

// ------------------------------------------------------------------------------
// Expiry
// ------------------------------------------------------------------------------

#[test]
fn application_grants_need_not_lapse() {
    let mut store = declared_store();
    let token = issue_app(
        &mut store,
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        None,
    )
    .unwrap();
    assert_eq!(store.held_grant(&token).expect("live").expires_in(), None);
    let view = store
        .active_grants()
        .into_iter()
        .find(|g| g.id == token)
        .expect("listed");
    assert!(view.forever);
    assert_eq!(view.app.as_deref(), Some("witmproxy"));
    assert_eq!(view.kind, KV);
}

// ------------------------------------------------------------------------------
// The durable form
// ------------------------------------------------------------------------------

#[test]
fn a_provided_kind_round_trips_through_its_json_form() {
    let kind = provided("witmproxy", "d1", KV);
    assert_eq!(kind.tag(), "provided");
    assert_eq!(kind.env_key(), format!("witmproxy#d1#{KV}"));
    assert_eq!(kind.path(), KV);
    let back = kind_from_json(&kind_to_json(&kind)).expect("parses");
    assert_eq!(kind_to_json(&back), kind_to_json(&kind));
    let bare = CapabilityKind::Provided(ProvidedRequest {
        kind: KV.into(),
        app: "witmproxy".into(),
        pinned: None,
        declaration: None,
    });
    let back = kind_from_json(&kind_to_json(&bare)).expect("parses");
    assert!(
        matches!(back, CapabilityKind::Provided(p) if p.pinned.is_none() && p.declaration.is_none())
    );
}

#[tokio::test]
async fn revoke_then_restart_does_not_bring_a_grant_back() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let before = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&before, &db).await;
    // Issue and revoke back to back, with no wait between: the writer must
    // apply the delete after the insert.
    let (kept, gone) = {
        let mut g = before.lock().unwrap();
        let kept = issue_app(
            &mut g,
            provided("witmproxy", "d1", KV),
            EzScope::allow(r#"call.args.key.startsWith("seen/")"#),
            Some("a"),
        )
        .unwrap();
        let gone = issue_app(
            &mut g,
            provided("witmproxy", "d1", KV),
            EzScope::unrestricted(),
            Some("b"),
        )
        .unwrap();
        let child = g.narrow_grant(&gone, Narrowing::default()).unwrap();
        assert!(g.revoke(&gone));
        assert!(g.held_grant(&child).is_none());
        (kept, gone)
    };
    GrantStore::flushed(&before)
        .await
        .expect("the store takes writes");

    let after = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&after, &db).await;
    let g = after.lock().unwrap();
    assert!(g.held_grant(&gone).is_none());
    assert_eq!(g.tokens_held("witmproxy", None), vec![kept.clone()]);
    let held = g.held_grant(&kept).expect("restored");
    assert_eq!(held.subject.as_deref(), Some("a"));
    assert_eq!(held.expires_in(), None);
    // Restored with its scope enforced.
    drop(g);
    assert!(after.lock().unwrap().admit(&kept, get("other")).is_err());
    assert!(after.lock().unwrap().admit(&kept, get("seen/x")).is_ok());
}

#[tokio::test]
async fn a_rescope_persists() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let before = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&before, &db).await;
    let token = issue_app(
        &mut before.lock().unwrap(),
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        None,
    )
    .unwrap();
    before
        .lock()
        .unwrap()
        .rescope(&token, &Narrowing::allow(r#"call.args.key == "x""#))
        .unwrap();
    GrantStore::flushed(&before)
        .await
        .expect("the store takes writes");
    let after = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&after, &db).await;
    assert!(after.lock().unwrap().admit(&token, get("y")).is_err());
    assert!(after.lock().unwrap().admit(&token, get("x")).is_ok());
}

#[tokio::test]
async fn restore_drops_what_it_could_not_admit() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let before = Arc::new(Mutex::new(declared_store()));
    before.lock().unwrap().add_opaque(&provided_env_key(
        "witmproxy",
        "d1",
        "witmproxy:plugin/events.request",
    ));
    GrantStore::restore(&before, &db).await;
    let (restricted, unrestricted, opaque) = {
        let mut g = before.lock().unwrap();
        let restricted = issue_app(
            &mut g,
            provided("witmproxy", "d1", KV),
            EzScope::allow(r#"call.args.key == "x""#),
            None,
        )
        .unwrap();
        let unrestricted = issue_app(
            &mut g,
            provided("witmproxy", "d1", KV),
            EzScope::unrestricted(),
            None,
        )
        .unwrap();
        let opaque = issue_app(
            &mut g,
            provided("witmproxy", "d1", "witmproxy:plugin/events.request"),
            EzScope {
                when: "request.host == \"a\"".into(),
                allow: "true".into(),
            },
            None,
        )
        .unwrap();
        (restricted, unrestricted, opaque)
    };
    GrantStore::flushed(&before)
        .await
        .expect("the store takes writes");
    // A row naming a kind with no environment, restricted: what a restore
    // used to keep with nothing to admit it.
    let row = DurableGrant {
        kind: kind_to_json(&CapabilityKind::Sockets(SocketRequest {
            allow: vec![],
            may_listen: false,
        })),
        scope: EzScope::allow("false"),
        parent: None,
        summary: String::new(),
        expires_unix: unix_now() + 600,
        principal: ("peer".into(), "local".into(), None),
        sturdy: vec!["s".into()],
        via: vec![],
        app: None,
        subject: None,
        revision: 0,
        counters: HashMap::new(),
        account: None,
        issued_unix: 0,
        day: None,
    };
    db.state_set(
        "broker",
        "grant:planted",
        &serde_json::to_vec(&row).unwrap(),
    )
    .await
    .unwrap();

    // The declaration is gone after the restart: every provided grant under
    // it is dropped, restricted or not, opaque or not.
    let after = GrantStore::shared();
    GrantStore::restore(&after, &db).await;
    {
        let g = after.lock().unwrap();
        for t in [&restricted, &unrestricted, &opaque] {
            assert!(g.held_grant(t).is_none(), "{t} survived its declaration");
        }
        assert!(g.inspect("planted").is_err());
    }
    // And the rows are gone, not merely skipped.
    assert!(db.state_list("broker", "grant:").await.unwrap().is_empty());
}

// ------------------------------------------------------------------------------
// The change feed
// ------------------------------------------------------------------------------

#[test]
fn the_feed_logs_issue_rescope_and_revoke_for_application_grants_only() {
    let mut store = declared_store();
    let start = store.cursor();
    // Another principal's churn is not logged and moves no revision.
    let other = store.issue(
        CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "inference".into(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    store.revoke(&other);
    assert_eq!(store.cursor(), start);

    let token = issue_app(
        &mut store,
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        Some("p"),
    )
    .unwrap();
    let child = store.narrow_grant(&token, Narrowing::default()).unwrap();
    store
        .rescope(&token, &Narrowing::allow(r#"call.args.key == "x""#))
        .unwrap();
    store.revoke(&token);
    let read = store.changes_after("witmproxy", &start);
    assert!(!read.lost);
    let seen: Vec<(String, bool)> = read
        .changes
        .iter()
        .map(|c| (c.token.clone(), c.state.is_some()))
        .collect();
    assert_eq!(
        seen,
        vec![
            (token.clone(), true),  // issued
            (child.clone(), true),  // narrowed from it
            (token.clone(), true),  // rescoped
            (child.clone(), true),  // rescoped with it
            (token.clone(), false), // revoked
            (child.clone(), false), // cascaded
        ]
    );
    // Revisions rise; the cursor is the last.
    let revs: Vec<u64> = read.changes.iter().map(|c| c.revision).collect();
    assert!(revs.windows(2).all(|w| w[0] < w[1]));
    assert_eq!(read.cursor.revision, *revs.last().unwrap());
    // A rescope's state is the absolute scope at that revision.
    let rescoped = read.changes[2].state.as_ref().unwrap();
    assert_eq!(rescoped.scope.allow, r#"call.args.key == "x""#.to_string());
    assert_eq!(rescoped.revision, read.changes[2].revision);
    // Resuming from the cursor yields nothing new; another application's
    // log is empty.
    assert!(store
        .changes_after("witmproxy", &read.cursor)
        .changes
        .is_empty());
    assert!(store.changes_after("other", &start).changes.is_empty());
}

#[test]
fn the_feed_reports_lost_for_a_foreign_epoch_a_future_revision_or_a_dropped_one() {
    let mut store = declared_store();
    let start = store.cursor();
    let foreign = Cursor {
        epoch: "another-process".into(),
        revision: 0,
    };
    assert!(store.changes_after("witmproxy", &foreign).lost);
    let ahead = Cursor {
        epoch: start.epoch.clone(),
        revision: start.revision + 5,
    };
    assert!(store.changes_after("witmproxy", &ahead).lost);

    // Another application's churn, however much, cannot push this one off.
    let mine = issue_app(
        &mut store,
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        None,
    )
    .unwrap();
    let after_mine = store.cursor();
    store
        .add_environment(&provided_env_key("noisy", "d1", KV), kv_env())
        .unwrap();
    for _ in 0..(FEED_RING + 10) {
        let t = store
            .issue_for(
                provided("noisy", "d1", KV),
                EzScope::unrestricted(),
                String::new(),
                Duration::from_secs(60),
                Holder::application("noisy", None),
                Vec::new(),
            )
            .unwrap();
        store.revoke(&t);
    }
    let read = store.changes_after("witmproxy", &start);
    assert!(!read.lost);
    assert_eq!(read.changes.len(), 1);
    assert_eq!(read.changes[0].token, mine);
    assert!(store.changes_after("noisy", &after_mine).lost);
    // Its own churn past the ring does.
    for _ in 0..FEED_RING {
        let t = issue_app(
            &mut store,
            provided("witmproxy", "d1", KV),
            EzScope::unrestricted(),
            None,
        )
        .unwrap();
        store.revoke(&t);
    }
    assert!(store.changes_after("witmproxy", &start).lost);
    let recent = store.cursor();
    assert!(!store.changes_after("witmproxy", &recent).lost);
}

#[tokio::test]
async fn a_lineage_still_shares_its_budget_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let before = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&before, &db).await;
    let (parent, one, two) = {
        let mut g = before.lock().unwrap();
        let parent = issue_app(
            &mut g,
            provided("witmproxy", "d1", KV),
            EzScope::allow("state.calls < 3"),
            Some("p"),
        )
        .unwrap();
        let one = g.narrow_grant(&parent, Narrowing::default()).unwrap();
        let two = g
            .narrow_grant(&parent, Narrowing::allow(r#"call.args.key != "x""#))
            .unwrap();
        (parent, one, two)
    };
    GrantStore::flushed(&before)
        .await
        .expect("the store takes writes");

    // Counters start again at a restart; the lineage does not come apart.
    let after = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&after, &db).await;
    let mut g = after.lock().unwrap();
    assert!(g.admit(&one, get("k")).is_ok());
    assert!(g.admit(&two, get("k")).is_ok());
    assert!(g.admit(&parent, get("k")).is_ok());
    for token in [&one, &two, &parent] {
        assert!(
            matches!(g.admit(token, get("k")), Err(Denied::OutOfScope(_))),
            "the parent's budget binds its children after the restart"
        );
    }
    // And revoking the parent still takes the children.
    assert!(g.revoke(&parent));
    assert!(g.held_grant(&one).is_none() && g.held_grant(&two).is_none());
}

// ------------------------------------------------------------------------------
// Host review, item 1: `//` comments at every store entry point
// ------------------------------------------------------------------------------

/// The reviewer's strings (see `ezcap/tests/membrane.rs`), over the kv kind.
pub(crate) const APPROVED: &str = r#"call.args.key == "k""#;
pub(crate) fn widening(approved: &str) -> String {
    format!("({approved}) && (// (\ntrue) || (true\n// )\n|| true)")
}
pub(crate) const HIDDEN_BUDGET: &str = r#"call.args.key == "k" // && state.tokens < 1000"#;
pub(crate) const TRAILING: &str = r#"call.args.key == "k" //"#;

#[test]
fn a_comment_is_refused_at_issue_narrow_rescope_and_certify() {
    let mut store = declared_store();
    let kv = provided("witmproxy", "d1", KV);
    // Issue (what `request`, `request-scoped` and `request-for` reach).
    for allow in [widening(APPROVED), HIDDEN_BUDGET.into(), TRAILING.into()] {
        let issued = issue_app(
            &mut store,
            kv.clone(),
            EzScope {
                when: "true".into(),
                allow: allow.clone(),
            },
            None,
        );
        // Refused, or (were it ever accepted) admitting nothing the approved
        // scope denies.
        if let Ok(token) = issued {
            assert!(
                store.admit(&token, get("other")).is_err(),
                "`{allow}` widened"
            );
        }
        assert!(
            store
                .check_scope(
                    &kv,
                    &EzScope {
                        when: "true".into(),
                        allow: allow.clone()
                    }
                )
                .is_err(),
            "check_scope `{allow}`"
        );
    }
    let token = issue_app(&mut store, kv.clone(), EzScope::allow(APPROVED), None).expect("issued");
    for clause in [HIDDEN_BUDGET, TRAILING] {
        assert!(
            matches!(
                store.narrow_grant(&token, Narrowing::allow(clause)),
                Err(Denied::InvalidScope(_))
            ),
            "narrow `{clause}`"
        );
        assert!(
            matches!(
                store.rescope(&token, &Narrowing::allow(clause)),
                Err(Denied::InvalidScope(_))
            ),
            "rescope `{clause}`"
        );
        assert!(
            matches!(
                store.certify(
                    &token,
                    ezcap::Audience::Any,
                    Duration::from_secs(60),
                    Narrowing::allow(clause)
                ),
                Err(Denied::InvalidScope(_))
            ),
            "certify `{clause}`"
        );
    }
    // The grant still admits what it did, and nothing was widened.
    assert!(store.admit(&token, get("k")).is_ok());
    assert!(store.admit(&token, get("other")).is_err());
}

#[test]
fn a_comment_is_refused_on_an_opaque_grant() {
    let mut store = GrantStore::default();
    let event = "witmproxy:plugin/events.request";
    store.add_opaque(&provided_env_key("witmproxy", "d1", event));
    let approved = r#"request.host == "youtube.com""#;
    for when in [
        widening(approved),
        format!("{approved} // && request.path != \"/x\""),
        format!("{approved} //"),
    ] {
        let refused = issue_app(
            &mut store,
            provided("witmproxy", "d1", event),
            EzScope {
                when: when.clone(),
                allow: "true".into(),
            },
            None,
        );
        assert!(matches!(refused, Err(Denied::InvalidScope(_))), "`{when}`");
    }
    let token = issue_app(
        &mut store,
        provided("witmproxy", "d1", event),
        EzScope {
            when: approved.into(),
            allow: "true".into(),
        },
        None,
    )
    .expect("issued");
    for clause in [
        "request.path != \"/x\" // && false",
        "request.path != \"/x\" //",
    ] {
        assert!(
            store.rescope(&token, &Narrowing::when(clause)).is_err(),
            "rescope `{clause}`"
        );
        assert!(
            store.narrow_grant(&token, Narrowing::when(clause)).is_err(),
            "narrow `{clause}`"
        );
    }
}

/// Host review, item 1 (amended): every store-level entry point a scope can
/// come through, in one table, each handed a clause with a comment. Each
/// must refuse it (the wire paths, the tray's and witmproxy's are tried in
/// their own tests: `applications_tests`, `broker::tests::a_comment_does_
/// not_ride_a_pairing`, witmproxy's `plugins::grants` tests).
#[tokio::test]
async fn no_entry_point_skips_the_canonical_scope() {
    let kv = provided("witmproxy", "d1", KV);
    let comment = HIDDEN_BUDGET;
    let comment_scope = EzScope {
        when: "true".into(),
        allow: comment.into(),
    };
    type Entry = (
        &'static str,
        fn(&mut GrantStore, &str, &EzScope, &str) -> bool,
    );
    // Each entry returns whether the comment got through.
    let entries: &[Entry] = &[
        ("issue_for", |s, _, scope, _| {
            issue_app(s, provided("witmproxy", "d1", KV), scope.clone(), None).is_ok()
        }),
        ("check_scope", |s, _, scope, _| {
            s.check_scope(&provided("witmproxy", "d1", KV), scope)
                .is_ok()
        }),
        ("rescope", |s, token, _, clause| {
            s.rescope(token, &Narrowing::allow(clause)).is_ok()
        }),
        ("narrow_grant", |s, token, _, clause| {
            s.narrow_grant(token, Narrowing::allow(clause)).is_ok()
        }),
        ("certify", |s, token, _, clause| {
            s.certify(
                token,
                ezcap::Audience::Any,
                Duration::from_secs(60),
                Narrowing::allow(clause),
            )
            .is_ok()
        }),
        (
            "redeem (a link carrying the comment)",
            |s, token, _, clause| {
                let sturdy = "sturdy-for-the-test".to_string();
                s.sturdy.insert(sturdy.clone(), token.to_string());
                let cert = ezcap::Certificate::issue(
                    &s.identity,
                    sturdy,
                    ezcap::Audience::Any,
                    unix_now() + 60,
                    Narrowing::default(),
                );
                let holder_key = ezcap::Keypair::generate().expect("key");
                let linked = cert.attenuate(
                    &holder_key,
                    Narrowing {
                        when: None,
                        allow: Some(clause.to_string()),
                    },
                );
                s.redeem(
                    &linked.encode(),
                    &ezcap::Presented::default(),
                    Holder::application("witmproxy", None),
                )
                .is_ok()
            },
        ),
        ("pairing check", |_, _, scope, _| {
            let mut pairings = Pairings {
                by_secret: HashMap::new(),
                persist: Persist::None,
            };
            let secret = pairings
                .remember(
                    None,
                    "https://a.example",
                    &provided("witmproxy", "d1", KV),
                    // The control's scope: a pairing covers only the very
                    // text it approved (second host review, B1).
                    &EzScope::allow(APPROVED)
                        .narrowed(&Narrowing::allow(r#"call.args.key != "z""#)),
                )
                .expect("a secret");
            pairings.check(
                &secret,
                "https://a.example",
                &provided("witmproxy", "d1", KV),
                &EzScope {
                    when: "true".into(),
                    allow: widening(APPROVED),
                },
            ) || pairings.check(
                &secret,
                "https://a.example",
                &provided("witmproxy", "d1", KV),
                scope,
            )
        }),
    ];
    // The control: a clean narrower clause gets through every entry, so a
    // refusal above is the comment's and not the test's.
    let clean = r#"call.args.key != "z""#;
    let clean_scope = EzScope::allow(APPROVED).narrowed(&Narrowing::allow(clean));
    for (name, entry) in entries {
        for (clause, scope, through) in [
            (comment, &comment_scope, false),
            (clean, &clean_scope, true),
        ] {
            let mut store = declared_store();
            let token = issue_app(&mut store, kv.clone(), EzScope::allow(APPROVED), None)
                .expect("the approved scope issues");
            assert_eq!(
                entry(&mut store, &token, scope, clause),
                through,
                "{name} with `{clause}`"
            );
        }
    }

    // Restore from disk: a persisted row with a comment is dropped.
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let row = DurableGrant {
        kind: kind_to_json(&kv),
        scope: comment_scope.clone(),
        parent: None,
        summary: String::new(),
        expires_unix: unix_now() + 600,
        principal: ("installed-app".into(), "witmproxy".into(), None),
        sturdy: vec![],
        via: vec![],
        app: Some("witmproxy".into()),
        subject: None,
        revision: 0,
        counters: HashMap::new(),
        account: None,
        issued_unix: 0,
        day: None,
    };
    db.state_set(
        "broker",
        "grant:planted",
        &serde_json::to_vec(&row).unwrap(),
    )
    .await
    .unwrap();
    let after = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&after, &db).await;
    assert!(
        after.lock().unwrap().held_grant("planted").is_none(),
        "restore admitted a comment"
    );
    assert!(db.state_list("broker", "grant:").await.unwrap().is_empty());
}

// ------------------------------------------------------------------------------
// Counters across a restart (host review A5)
// ------------------------------------------------------------------------------

/// A persisted grant's counters come back after a restart, each instance's
/// own, under the restored lineage: `state.tokens` does not restart at 0
/// with the daemon, and a child's spend still binds its parent's budget.
#[tokio::test]
async fn a_persisted_grants_counters_survive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let before = Arc::new(Mutex::new(GrantStore::default()));
    GrantStore::restore(&before, &db).await;
    let inference = CapabilityKind::Inference(InferenceRequest { models: vec![] });
    let (parent, child) = {
        let mut g = before.lock().unwrap();
        let parent = issue_app(
            &mut g,
            inference.clone(),
            EzScope::allow("state.tokens < 100"),
            None,
        )
        .unwrap();
        let child = g.narrow_grant(&parent, Narrowing::default()).unwrap();
        g.charge(&parent, "tokens", 30);
        g.charge(&child, "tokens", 50);
        g.persist_counters(&child);
        (parent, child)
    };
    GrantStore::flushed(&before)
        .await
        .expect("the store takes writes");

    let after = Arc::new(Mutex::new(GrantStore::default()));
    GrantStore::restore(&after, &db).await;
    let mut g = after.lock().unwrap();
    assert_eq!(g.counter(&parent, "tokens"), Some(80));
    assert_eq!(g.counter(&child, "tokens"), Some(50));
    // The lineage binds again: 25 more on the child is the parent's 105.
    g.charge(&child, "tokens", 25);
    assert_eq!(g.counter(&parent, "tokens"), Some(105));
    assert!(g.admit(&child, AdmitCall::new("complete")).is_err());
}

/// Host review B4, across a restart: an approval's budget is persisted, so
/// a grant issued under the same approval after the daemon restarts still
/// counts what the earlier ones spent.
#[tokio::test]
async fn an_approvals_budget_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let before = Arc::new(Mutex::new(GrantStore::default()));
    GrantStore::restore(&before, &db).await;
    let inference = || CapabilityKind::Inference(InferenceRequest { models: vec![] });
    let scope = EzScope::allow("state.tokens < 100");
    let key = account_key(
        "https://notes.example.com",
        &kind_to_json(&inference()),
        &scope,
    );
    let issue = |g: &mut GrantStore| {
        g.issue_under(
            inference(),
            scope.clone(),
            "inference".to_string(),
            Duration::from_secs(60),
            Holder::principal(anonymous_principal()),
            Vec::new(),
            Some(&key),
        )
        .unwrap()
    };
    {
        let mut g = before.lock().unwrap();
        let first = issue(&mut g);
        g.charge(&first, "tokens", 90);
        g.persist_counters(&first);
    }
    GrantStore::flushed(&before)
        .await
        .expect("the store takes writes");

    let after = Arc::new(Mutex::new(GrantStore::default()));
    GrantStore::restore(&after, &db).await;
    let mut g = after.lock().unwrap();
    let again = issue(&mut g);
    g.charge(&again, "tokens", 20);
    assert!(
        g.admit(&again, AdmitCall::new("complete")).is_err(),
        "90 before the restart and 20 after are over 100"
    );
}

// ------------------------------------------------------------------------------
// Bounds on lineages and holders (host review m49/5)
// ------------------------------------------------------------------------------

/// m49/5. As found, a narrowing chain had no depth limit, and admission
/// walks the whole chain under the grant store's lock: a holder could narrow
/// a grant thousands of times and make every call on the last one slow for
/// everyone. Eight narrowings deep is the most; the ninth `narrow`, `redeem`
/// or child mint is refused, with the reason.
#[test]
fn a_lineage_is_at_most_eight_narrowings_deep() {
    let mut store = declared_store();
    let root = issue_app(
        &mut store,
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        None,
    )
    .unwrap();
    let mut at = root.clone();
    for depth in 1..=MAX_LINEAGE_DEPTH {
        at = store
            .narrow_grant(&at, Narrowing::default())
            .unwrap_or_else(|d| panic!("narrowing {depth} refused: {d:?}"));
    }
    let ninth = store.narrow_grant(&at, Narrowing::default());
    assert!(
        matches!(&ninth, Err(Denied::Unsupported(why)) if why.contains("deep")),
        "{ninth:?}"
    );
    // Redeeming a certificate on the deepest grant would be a ninth.
    let sturdy = "sturdy-for-the-depth-test".to_string();
    store.sturdy.insert(sturdy.clone(), at.clone());
    let cert = ezcap::Certificate::issue(
        &store.identity,
        sturdy,
        ezcap::Audience::Any,
        unix_now() + 60,
        Narrowing::default(),
    );
    let redeemed = store.redeem(
        &cert.encode(),
        &ezcap::Presented::default(),
        Holder::application("witmproxy", None),
    );
    assert!(
        matches!(&redeemed, Err(Denied::Unsupported(why)) if why.contains("deep")),
        "{redeemed:?}"
    );
    // The deepest grant still admits; a sibling higher up still narrows.
    assert!(store.admit(&at, get("k")).is_ok());
    assert!(store.narrow_grant(&root, Narrowing::default()).is_ok());
}

/// m49/5, the membrane's own bound: whatever a host does, an instance has
/// at most `MAX_ANCESTORS` above it, so admission's walk is short.
#[test]
fn the_membrane_refuses_a_child_past_its_bound() {
    let membranes = Membranes::from_envs(vec![("kv".to_string(), kv_env())], &[]).expect("env");
    let mut at = membranes
        .mint("kv", &EzScope::unrestricted())
        .expect("root");
    for _ in 0..ezcap::MAX_ANCESTORS {
        at = membranes
            .mint_child("kv", &at, &EzScope::unrestricted())
            .expect("within the bound");
    }
    let err = membranes
        .mint_child("kv", &at, &EzScope::unrestricted())
        .expect_err("past the bound");
    assert!(err.to_string().contains("deep"), "{err}");
    assert!(membranes.narrow("kv", &at, &Narrowing::default()).is_err());
}

/// m49/5. One principal holds at most 4,096 live grants: past that a new
/// one is `quota`, for that principal only, until one goes.
#[test]
fn one_principal_holds_at_most_4096_live_grants() {
    let mut store = GrantStore::default();
    let shell = || {
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: true,
        })
    };
    let holder = || Holder::application("witmproxy", Some("@ezco/noshorts"));
    let mut tokens = Vec::new();
    for _ in 0..MAX_GRANTS_PER_PRINCIPAL {
        tokens.push(
            store
                .issue_for(
                    shell(),
                    EzScope::unrestricted(),
                    String::new(),
                    Duration::from_secs(60),
                    holder(),
                    Vec::new(),
                )
                .expect("within the bound"),
        );
    }
    let over = store.issue_for(
        shell(),
        EzScope::unrestricted(),
        String::new(),
        Duration::from_secs(60),
        holder(),
        Vec::new(),
    );
    assert!(matches!(over, Err(Denied::Quota)), "{over:?}");
    // A narrowing is a grant too.
    assert!(matches!(
        store.narrow_grant(&tokens[0], Narrowing::default()),
        Err(Denied::Quota)
    ));
    // Another principal is not affected.
    assert!(store
        .issue_for(
            shell(),
            EzScope::unrestricted(),
            String::new(),
            Duration::from_secs(60),
            Holder::application("witmproxy", Some("@ezco/other")),
            Vec::new(),
        )
        .is_ok());
    // One gone, one more.
    assert!(store.revoke(&tokens[0]));
    assert!(store
        .issue_for(
            shell(),
            EzScope::unrestricted(),
            String::new(),
            Duration::from_secs(60),
            holder(),
            Vec::new(),
        )
        .is_ok());
}

// ------------------------------------------------------------------------------
// What a holder's mirror needs (witmproxy's grant store is one)
// ------------------------------------------------------------------------------

/// A holder that admits calls from a copy of what the daemon holds adopts a
/// grant under the daemon's token, and moves it to the daemon's absolute
/// scope in place, its counters kept.
#[test]
fn a_mirror_adopts_under_a_given_token_and_moves_to_an_absolute_scope() {
    let mut store = declared_store();
    let kind = provided("witmproxy", "d1", KV);
    store
        .adopt(
            "daemon-token",
            kind.clone(),
            EzScope::allow("state.calls < 3"),
            String::new(),
            GrantStore::<CapabilityKind>::FOREVER,
            Holder::application("witmproxy", Some("@ezco/noshorts")).principal,
        )
        .expect("adopted");
    // A token already live is never replaced.
    assert!(store
        .adopt(
            "daemon-token",
            kind.clone(),
            EzScope::unrestricted(),
            String::new(),
            GrantStore::<CapabilityKind>::FOREVER,
            Holder::application("witmproxy", None).principal,
        )
        .is_err());
    assert!(store.admit("daemon-token", get("other/a")).is_ok());
    store
        .set_scope_in_place(
            "daemon-token",
            &EzScope::allow(r#"(state.calls < 3) && (call.args.key.startsWith("seen/"))"#),
        )
        .expect("moved");
    assert!(matches!(
        store.admit("daemon-token", get("other/a")),
        Err(Denied::OutOfScope(_))
    ));
    // The counters carried over: one call before the move, two after, and
    // the fourth is over the budget.
    assert!(store.admit("daemon-token", get("seen/a")).is_ok());
    assert!(store.admit("daemon-token", get("seen/b")).is_ok());
    assert!(store.admit("daemon-token", get("seen/c")).is_err());
    // A scope that is not canonical, or does not compile, changes nothing.
    assert!(store
        .set_scope_in_place("daemon-token", &EzScope::allow("call.args.ttl > 0"))
        .is_err());
    assert!(store
        .set_scope_in_place("daemon-token", &EzScope::allow("true // x"))
        .is_err());
    assert!(store
        .set_scope_in_place("no-such-token", &EzScope::unrestricted())
        .is_err());
}

/// Host review (witmproxy half) F11. As found, the writer recorded an
/// outcome for every write and only a claim pruned them, so writes nobody
/// claims (`persist_counters` on every inference usage frame) grew the
/// list without bound. Outcomes are recorded only while a mark is open.
#[tokio::test]
async fn unclaimed_write_outcomes_do_not_accumulate() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let store = Arc::new(Mutex::new(declared_store()));
    GrantStore::restore(&store, &db).await;
    let token = issue_app(
        &mut store.lock().unwrap(),
        provided("witmproxy", "d1", KV),
        EzScope::unrestricted(),
        None,
    )
    .unwrap();
    for _ in 0..1000 {
        store.lock().unwrap().persist_counters(&token);
    }
    // Once the writer has caught up, the next write leaves only itself
    // (and whatever is still in flight) behind. Polled, with a bound: the
    // state is the writer task's progress, which nothing here can await
    // without claiming (and a claim prunes, which is what is tested).
    let waiting = |store: &Arc<Mutex<GrantStore>>| {
        let g = store.lock().unwrap();
        let n = g
            .writer
            .as_ref()
            .expect("persisting")
            .unclaimed()
            .waiting
            .len();
        n
    };
    let t = std::time::Instant::now();
    loop {
        store.lock().unwrap().persist_counters(&token);
        let n = waiting(&store);
        if n < 16 {
            break;
        }
        assert!(
            t.elapsed() < Duration::from_secs(5),
            "{n} outcomes nobody will claim"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // A mark still hears its own writes.
    let written = {
        let mut g = store.lock().unwrap();
        let mark = g.write_mark();
        g.rescope(&token, &Narrowing::allow(r#"call.args.key == "x""#))
            .unwrap();
        g.writes_since(mark)
    };
    written.await.expect("landed");
}

/// Host review (witmproxy half) F12. Every anonymous local caller is the
/// one principal `local`, so one process could fill that principal's whole
/// quota and leave every other local program refused. Each connection of an
/// anonymous caller now holds at most `MAX_ANONYMOUS_GRANTS_PER_CONNECTION`
/// live grants; another connection is not affected.
#[tokio::test]
async fn one_anonymous_connection_cannot_fill_the_shared_quota() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let provider = BrokerProvider::new(
        GrantStore::shared(),
        Consent::AutoApprove,
        Pairings::shared(),
    );
    let shell = || {
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: true,
        })
    };
    let on = |conn: u64| crate::ReqCtx {
        conn: Some(conn),
        ..Default::default()
    };
    for _ in 0..MAX_ANONYMOUS_GRANTS_PER_CONNECTION {
        provider
            .request(on(1), shell(), "r".to_string(), None)
            .await
            .unwrap()
            .expect("within the connection's share");
    }
    let over = provider
        .request(on(1), shell(), "r".to_string(), None)
        .await
        .unwrap();
    assert!(
        matches!(over, Err(Denied::Quota)),
        "{:?}",
        over.map(|g| g.token)
    );
    assert!(provider
        .request(on(2), shell(), "r".to_string(), None)
        .await
        .unwrap()
        .is_ok());
}

/// Second host review, 4. As found, `broker.narrow` minted children under
/// the parent's principal with only the principal's quota: one approved
/// anonymous grant narrowed thousands of times filled the shared principal.
/// A grant now has at most `MAX_CHILDREN_PER_GRANT` live children, and
/// children count against the connection their root was issued on.
#[tokio::test]
async fn narrowing_cannot_fill_the_shared_anonymous_quota() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let provider = BrokerProvider::new(
        GrantStore::shared(),
        Consent::AutoApprove,
        Pairings::shared(),
    );
    let shell = || {
        CapabilityKind::Terminal(TerminalRequest {
            shell: None,
            jailed: true,
        })
    };
    let on = |conn: u64| crate::ReqCtx {
        conn: Some(conn),
        ..Default::default()
    };
    let narrow = |token: String| {
        let provider = provider.clone();
        async move {
            provider
                .narrow(
                    on(1),
                    token,
                    ScopeWire {
                        when: "true".into(),
                        allow: "true".into(),
                    },
                )
                .await
                .unwrap()
        }
    };
    let root = provider
        .request(on(1), shell(), "r".to_string(), None)
        .await
        .unwrap()
        .expect("granted")
        .token;
    for _ in 0..MAX_CHILDREN_PER_GRANT {
        narrow(root.clone())
            .await
            .expect("within the parent's breadth");
    }
    assert!(matches!(narrow(root.clone()).await, Err(Denied::Quota)));
    // Children count against their root's connection: more roots, each
    // narrowed, run into the connection's share.
    let mut refused = false;
    for _ in 0..MAX_ANONYMOUS_GRANTS_PER_CONNECTION {
        let Ok(another) = provider
            .request(on(1), shell(), "r".to_string(), None)
            .await
            .unwrap()
        else {
            refused = true;
            break;
        };
        if narrow(another.token).await.is_err() {
            refused = true;
            break;
        }
    }
    assert!(
        refused,
        "the connection's share bounds roots and children together"
    );
    assert!(provider
        .request(on(2), shell(), "r".to_string(), None)
        .await
        .unwrap()
        .is_ok());
}
