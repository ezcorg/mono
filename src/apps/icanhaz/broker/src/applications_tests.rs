// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz:nocap/applications` over the loopback TCP serve, one listener per
//! socket (see [`super::serve_tcp_session`]): every refusal the design
//! promises, tried.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::client;
// The client's own types, over the server's of the same names.
use super::client::{Cursor as CursorWire, Declaration, Served, State as StateWire};
use super::*;
use crate::broker::bindings::icanhaz::nocap::broker as broker_client;
use crate::broker::{
    anonymous_principal, CapabilityKind, ComponentRequest, Consent, InferenceRequest, Pairings,
    ProvidedRequest,
};
use crate::ReqCtx;

const STORE_WIT: &str = r#"
package example:store@0.1.0;

interface capabilities {
  resource kv {
    get: func(key: string) -> option<string>;
    set: func(key: string, value: string);
  }
}
"#;
const KV: &str = "example:store/capabilities.kv";
const EVENT: &str = "example:store/events.request";

/// `STORE_WIT` with one more function: changed WIT, so a new digest.
const STORE_WIT_2: &str = r#"
package example:store@0.1.0;

interface capabilities {
  resource kv {
    get: func(key: string) -> option<string>;
    set: func(key: string, value: string);
    delete: func(key: string);
  }
}
"#;

fn wit_package(text: &str) -> Bytes {
    let mut resolve = wit_parser::Resolve::default();
    let pkg = resolve
        .push_str("store.wit", text)
        .expect("test WIT parses");
    Bytes::from(wit_component::encode(&resolve, pkg).expect("test WIT encodes"))
}

fn declaration(text: &str) -> Declaration {
    Declaration {
        wit: wit_package(text),
        kinds: vec![KV.to_string()],
        opaque: vec![EVENT.to_string()],
        serve: vec![],
    }
}

fn scope(allow: &str) -> ScopeWire {
    ScopeWire {
        when: "true".into(),
        allow: allow.into(),
    }
}

fn kv_want(app: &str) -> CapabilityKind {
    CapabilityKind::Provided(ProvidedRequest {
        kind: KV.into(),
        app: app.into(),
        pinned: Some("@ezco/noshorts".into()),
        declaration: None,
    })
}

struct Daemon {
    sessions: AppSessions,
    broker: BrokerProvider,
    apps: Applications,
    grants: Arc<Mutex<GrantStore>>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

/// What every test socket's transport names its connection: one listener
/// stands for one socket here, so one name serves them all. (The channel
/// binding itself is tried against the daemon's real transports, in
/// `icanhaz-host`.)
const CHANNEL: &str = "test-socket";

/// A registration nonce, for tests that do not check the reply's signature.
fn nonce() -> Bytes {
    Bytes::from_static(&[9; NONCE_LEN])
}

/// What a test socket is: a client whose every invocation carries one
/// context, as all invocations on one socket do.
type Socket = icanhaz_client::Client;

impl Daemon {
    fn new(consent: Consent) -> Self {
        Self::over(GrantStore::shared(), consent)
    }

    fn over(grants: Arc<Mutex<GrantStore>>, consent: Consent) -> Self {
        let sessions = AppSessions::new();
        let broker = BrokerProvider::new(grants.clone(), consent, Pairings::shared());
        let apps = Applications::new(broker.clone(), sessions.clone());
        Daemon {
            sessions,
            broker,
            apps,
            grants,
            tasks: Vec::new(),
        }
    }

    async fn socket_with(&mut self, template: ReqCtx) -> Socket {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let task = tokio::spawn({
            let (sessions, broker, apps) = (
                self.sessions.clone(),
                self.broker.clone(),
                self.apps.clone(),
            );
            async move {
                let _ = serve_tcp_session(listener, template, sessions, broker, apps).await;
            }
        });
        self.tasks.push(task);
        // The serve registers its handlers before it accepts; a connection
        // made before that would be refused, so wait for one to work.
        let socket = icanhaz_client::Client::tcp(addr);
        for _ in 0..200 {
            if broker_client::identity(&socket).await.is_ok() {
                return socket;
            }
            tokio::task::yield_now().await;
        }
        panic!("the test serve never came up");
    }

    /// A fresh local socket: a connection id, no origin, no peer.
    async fn local(&mut self) -> Socket {
        self.socket_with(ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(CHANNEL.to_string()),
            ..Default::default()
        })
        .await
    }

    fn identity(&self) -> ezcap::PublicKey {
        self.grants.lock().unwrap().identity()
    }

    /// Register `name` with a fresh key and open a session for it.
    async fn app(&mut self, name: &str) -> (Socket, ezcap::Keypair) {
        let key = ezcap::Keypair::generate().expect("key");
        let socket = self.local().await;
        let nonce = [5u8; NONCE_LEN];
        let reply = client::register(
            &socket,
            name,
            &key.public().to_string(),
            "test",
            &Bytes::copy_from_slice(&nonce),
        )
        .await
        .expect("wrpc")
        .expect("registered");
        // The reply is the daemon's: signed over the name, the key and our
        // nonce under the identity it names.
        verify_registration(name, key.public(), &nonce, &reply, &self.identity())
            .expect("a signed reply");
        session(&socket, name, &key, &self.identity(), CHANNEL)
            .await
            .expect("session");
        (socket, key)
    }
}

// ------------------------------------------------------------------------------
// The handshake
// ------------------------------------------------------------------------------

#[tokio::test]
async fn the_handshake_binds_only_with_both_keys_and_a_fresh_nonce() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (bound, key) = d.app("proxy").await;
    assert!(client::held(&bound).await.unwrap().is_ok());

    // The client refuses a daemon that is not the one it pinned (a squatter
    // has the public key, not the private one), and binds nothing.
    let squatted = d.local().await;
    let other = ezcap::Keypair::generate().unwrap().public();
    let err = session(&squatted, "proxy", &key, &other, CHANNEL)
        .await
        .expect_err("a daemon with another key");
    assert!(format!("{err:#}").contains("pinned"), "{err:#}");
    assert!(matches!(
        client::held(&squatted).await.unwrap(),
        Err(Denied::NotAuthorized)
    ));

    // The wrong application key: `prove` is refused and nothing binds.
    let impostor = d.local().await;
    let wrong = ezcap::Keypair::generate().unwrap();
    let err = session(&impostor, "proxy", &wrong, &d.identity(), CHANNEL)
        .await
        .expect_err("a wrong application key");
    assert!(format!("{err:#}").contains("prove"), "{err:#}");
    assert!(client::held(&impostor).await.unwrap().is_err());

    // A replayed `prove`: the nonce answered once already.
    let socket = d.local().await;
    let nonce_a = [7u8; NONCE_LEN];
    let hello = client::hello(&socket, "proxy", &Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()
        .unwrap();
    let sig = key.sign_message(
        PROVE_DOMAIN,
        &[b"proxy", hello.nonce.as_ref(), &nonce_a, CHANNEL.as_bytes()],
    );
    let sig = Bytes::copy_from_slice(&sig);
    assert!(client::prove(&socket, &sig).await.unwrap().is_ok());
    // No `hello` pending any more: `revoked`, "say hello again".
    assert!(matches!(
        client::prove(&socket, &sig).await.unwrap(),
        Err(Denied::Revoked)
    ));
    // And on another connection, after its own `hello`, the old signature
    // is over the wrong nonce.
    let other_socket = d.local().await;
    client::hello(&other_socket, "proxy", &Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        client::prove(&other_socket, &sig).await.unwrap(),
        Err(Denied::NotAuthorized)
    ));
    assert!(client::held(&other_socket).await.unwrap().is_err());

    // A nonce of the wrong size, and a name nobody registered.
    assert!(
        client::hello(&socket, "proxy", &Bytes::from_static(b"short"))
            .await
            .unwrap()
            .is_err()
    );
    assert!(matches!(
        client::hello(&socket, "nobody", &Bytes::copy_from_slice(&nonce_a))
            .await
            .unwrap(),
        Err(Denied::NotAuthorized)
    ));
}

#[tokio::test]
async fn a_page_a_peer_or_a_connectionless_context_never_binds() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_bound, key) = d.app("proxy").await;
    let peer = ezcap::Keypair::generate().unwrap().public();
    let contexts = [
        ReqCtx {
            origin: Some("https://evil.example".into()),
            conn: Some(crate::next_connection()),
            ..Default::default()
        },
        ReqCtx {
            peer: Some(peer),
            conn: Some(crate::next_connection()),
            ..Default::default()
        },
        ReqCtx::default(),
    ];
    for template in contexts {
        let label = format!("{template:?}");
        let socket = d.socket_with(template).await;
        assert!(
            matches!(
                client::hello(&socket, "proxy", &Bytes::copy_from_slice(&[1; 32]))
                    .await
                    .unwrap(),
                Err(Denied::NotAuthorized)
            ),
            "hello from {label}"
        );
        assert!(
            session(&socket, "proxy", &key, &d.identity(), CHANNEL)
                .await
                .is_err(),
            "session from {label}"
        );
        assert!(client::held(&socket).await.unwrap().is_err());
    }
    // A page or a peer cannot register either (no prompt from a browser).
    for template in [
        ReqCtx {
            origin: Some("https://evil.example".into()),
            ..Default::default()
        },
        ReqCtx {
            peer: Some(peer),
            ..Default::default()
        },
    ] {
        let socket = d.socket_with(template).await;
        let k = ezcap::Keypair::generate().unwrap().public().to_string();
        assert!(matches!(
            client::register(&socket, "pagey", &k, "x", &nonce())
                .await
                .unwrap(),
            Err(Denied::NotAuthorized)
        ));
    }
}

#[tokio::test]
async fn every_call_past_the_handshake_needs_a_session() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (bound, _) = d.app("proxy").await;
    let token = client::request_for(&bound, "s", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap();
    // Nothing declared yet: refused, but past the session check.
    assert!(matches!(token, Err(Denied::Unsupported(_))));
    client::declare(&bound, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&bound, "s", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();

    let peer = ezcap::Keypair::generate().unwrap().public();
    let strangers = [
        // `local`: a connection that never proved anything.
        ReqCtx {
            conn: Some(crate::next_connection()),
            ..Default::default()
        },
        ReqCtx {
            origin: Some("https://evil.example".into()),
            conn: Some(crate::next_connection()),
            ..Default::default()
        },
        ReqCtx {
            peer: Some(peer),
            conn: Some(crate::next_connection()),
            ..Default::default()
        },
    ];
    for template in strangers {
        let s = d.socket_with(template).await;
        macro_rules! na {
            ($e:expr) => {
                matches!($e, Err(Denied::NotAuthorized))
            };
        }
        assert!(na!(client::declare(&s, &declaration(STORE_WIT))
            .await
            .unwrap()));
        assert!(na!(client::request_for(
            &s,
            "s",
            &kv_want("proxy"),
            &scope("true"),
            "r"
        )
        .await
        .unwrap()));
        assert!(na!(client::restrict(&s, &held.token, &scope("false"))
            .await
            .unwrap()));
        assert!(na!(client::release(&s, &held.token).await.unwrap()));
        assert!(na!(client::release_subject(&s, "s").await.unwrap()));
        assert!(na!(client::held(&s).await.unwrap()));
        assert!(na!(client::changes(&s, None, 0).await.unwrap()));
    }
    // And the grant is untouched.
    assert!(d.grants.lock().unwrap().held_grant(&held.token).is_some());
}

// ------------------------------------------------------------------------------
// Registration and removal
// ------------------------------------------------------------------------------

#[tokio::test]
async fn register_is_idempotent_for_a_key_and_refuses_another_without_a_prompt() {
    // Consent is a human who approves the first question and is then gone:
    // a second prompt would wait for ever, so an answer that comes back was
    // given without asking.
    let pending = crate::approve::PendingConsent::with_notifier(|_| {});
    let mut d = Daemon::new(Consent::Surface(pending.clone()));
    let human = tokio::spawn({
        let pending = pending.clone();
        async move {
            loop {
                if let Some(req) = pending.list().pop() {
                    pending.resolve(
                        &req.id,
                        Some(crate::approve::Approval {
                            grant: None,
                            narrowing: None,
                            via: vec![],
                            remember: false,
                            ttl_secs: 60,
                        }),
                    );
                    return;
                }
                tokio::task::yield_now().await;
            }
        }
    });
    let (_s, key) = d.app("proxy").await;
    human.await.expect("the human answered");
    let socket = d.local().await;
    let public = key.public().to_string();
    let again = quickly(client::register(
        &socket,
        "proxy",
        &public,
        "again",
        &nonce(),
    ))
    .await
    .expect("answered without a prompt")
    .unwrap();
    assert!(matches!(again, Ok(ref r) if r.identity == d.identity().to_string()));
    let other = ezcap::Keypair::generate().unwrap().public().to_string();
    assert!(matches!(
        quickly(client::register(
            &socket,
            "proxy",
            &other,
            "takeover",
            &nonce(),
        ))
        .await
        .expect("answered without a prompt")
        .unwrap(),
        Err(Denied::NotAuthorized)
    ));
    assert!(pending.list().is_empty(), "nobody was asked");
}

/// `fut` within five seconds: what a prompt nobody answers would not be.
fn quickly<F: std::future::Future>(fut: F) -> tokio::time::Timeout<F> {
    tokio::time::timeout(Duration::from_secs(5), fut)
}

/// Host review 2, A1: a name the daemon was given at start is never
/// registrable over the wire, before or after its owner's session, under
/// any key and any consent (here one that approves everything it is asked).
#[tokio::test]
async fn a_configured_name_is_never_registered_over_the_wire() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let owner = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", owner.public()).unwrap();
    let stranger = ezcap::Keypair::generate().unwrap();
    let register = |socket: Socket, key: ezcap::PublicKey| async move {
        client::register(&socket, "proxy", &key.to_string(), "i am proxy", &nonce())
            .await
            .unwrap()
    };
    // Before the owner has a session: the stranger's key, and the owner's.
    let socket = d.local().await;
    assert!(matches!(
        register(socket.clone(), stranger.public()).await,
        Err(Denied::NotAuthorized)
    ));
    assert!(matches!(
        register(socket.clone(), owner.public()).await,
        Err(Denied::NotAuthorized)
    ));
    // A stranger's `hello` is answered (the handshake is open), and its
    // `prove` with its own key binds nothing.
    let err = session(&socket, "proxy", &stranger, &d.identity(), CHANNEL)
        .await
        .expect_err("the stranger's key is not the configured one");
    assert!(format!("{err:#}").contains("prove"), "{err:#}");
    assert!(client::held(&socket).await.unwrap().is_err());
    // After the owner bound its own socket: still refused.
    let owned = bind(&mut d, "proxy", &owner).await;
    assert!(client::held(&owned).await.unwrap().is_ok());
    assert!(matches!(
        register(d.local().await, stranger.public()).await,
        Err(Denied::NotAuthorized)
    ));
    assert!(matches!(
        register(owned, stranger.public()).await,
        Err(Denied::NotAuthorized)
    ));
}

#[tokio::test]
async fn names_like_schemes_or_principals_cannot_be_registered() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let socket = d.local().await;
    let key = ezcap::Keypair::generate().unwrap().public().to_string();
    let too_long = "a".repeat(33);
    for name in [
        "local",
        "http",
        "https",
        "ws",
        "wss",
        "iroh",
        "peer",
        "Https",
        "app:proxy",
        "a/b",
        "",
        too_long.as_str(),
        "café",
    ] {
        assert!(
            matches!(
                client::register(&socket, name, &key, "x", &nonce())
                    .await
                    .unwrap(),
                Err(Denied::Unsupported(_))
            ),
            "`{name}` was accepted"
        );
    }
    assert!(d
        .apps
        .configure("https", ezcap::Keypair::generate().unwrap().public())
        .is_err());
    assert!(
        client::register(&socket, "not-a-key", "garbage", "x", &nonce())
            .await
            .unwrap()
            .is_err()
    );
}

#[tokio::test]
async fn removing_an_application_revokes_what_it_holds_and_forgets_it() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.apps.list().len(), 1);
    assert_eq!(d.apps.list()[0].grants, 1);
    assert!(d.apps.remove("proxy").await.expect("in memory"));
    assert!(d.grants.lock().unwrap().held_grant(&held.token).is_none());
    assert!(d.apps.list().is_empty());
    // The session that was bound acts as no one now.
    assert!(client::held(&s).await.unwrap().is_err());
    // The next registrant of the name inherits nothing, declarations
    // included.
    let (s2, _) = d.app("proxy").await;
    assert!(client::held(&s2).await.unwrap().unwrap().grants.is_empty());
    assert!(matches!(
        client::request_for(&s2, "p", &kv_want("proxy"), &scope("true"), "r")
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
}

#[tokio::test]
async fn registrations_and_declarations_persist_but_configured_applications_do_not() {
    let dir = tempfile::tempdir().unwrap();
    let source = ezdb::KeySource::File(dir.path().join("k"));
    let db = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
        .await
        .unwrap();
    let identity = ezcap::Keypair::generate().unwrap();

    let mut d = Daemon::new(Consent::AutoApprove);
    d.grants.lock().unwrap().set_identity(identity.clone());
    d.apps.restore(&db).await;
    GrantStore::restore(&d.grants, &db).await;
    d.apps
        .configure("configured", ezcap::Keypair::generate().unwrap().public())
        .unwrap();
    let (s, key) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(
        &s,
        "p",
        &kv_want("proxy"),
        &scope(r#"call.args.key.startsWith("seen/")"#),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(held.expires_in_secs, None);
    let narrowed = client::restrict(&s, &held.token, &scope("size(call.args.key) < 9"))
        .await
        .unwrap()
        .unwrap();
    assert!(narrowed.revision > held.revision);
    drop(d);

    // A restart: declarations come back before grants, so the grant's
    // environment is there for it.
    let mut d = Daemon::new(Consent::AutoDeny);
    d.grants.lock().unwrap().set_identity(identity);
    d.apps.restore(&db).await;
    GrantStore::restore(&d.grants, &db).await;
    d.apps.prune_all().await;
    let names: Vec<String> = d.apps.list().into_iter().map(|a| a.name).collect();
    assert_eq!(names, vec!["proxy".to_string()]);
    let s = d.local().await;
    session(&s, "proxy", &key, &d.identity(), CHANNEL)
        .await
        .expect("the stored key still proves");
    let restored = client::held(&s).await.unwrap().unwrap().grants;
    assert_eq!(restored.len(), 1);
    assert_eq!(restored[0].scope.allow, narrowed.scope.allow);
    assert_eq!(restored[0].subject.as_deref(), Some("p"));
    let mut g = d.grants.lock().unwrap();
    assert!(g
        .admit(
            &held.token,
            AdmitCallAlias::new("get").arg("key", "seen/abcdef")
        )
        .is_err());
    assert!(g
        .admit(&held.token, AdmitCallAlias::new("get").arg("key", "seen/a"))
        .is_ok());
}

use crate::broker::AdmitCall as AdmitCallAlias;

// ------------------------------------------------------------------------------
// Declarations
// ------------------------------------------------------------------------------

#[tokio::test]
async fn declarations_are_bounded_immutable_and_their_grants_keep_admitting() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let big = Declaration {
        wit: Bytes::from(vec![0u8; MAX_DECLARATION_BYTES + 1]),
        ..declaration(STORE_WIT)
    };
    assert!(matches!(
        client::declare(&s, &big).await.unwrap(),
        Err(Denied::Unsupported(_))
    ));
    let many = Declaration {
        opaque: (0..MAX_DECLARED_KINDS)
            .map(|i| format!("x:y/z.k{i}"))
            .collect(),
        ..declaration(STORE_WIT)
    };
    assert!(matches!(
        client::declare(&s, &many).await.unwrap(),
        Err(Denied::Unsupported(_))
    ));
    let serving = Declaration {
        serve: vec![Served {
            interface: "example:store/capabilities".into(),
            pin_required: true,
        }],
        ..declaration(STORE_WIT)
    };
    assert!(matches!(
        client::declare(&s, &serving).await.unwrap(),
        Err(Denied::Unsupported(_))
    ));
    let not_wit = Declaration {
        wit: Bytes::from_static(b"not wasm"),
        ..declaration(STORE_WIT)
    };
    assert!(client::declare(&s, &not_wit).await.unwrap().is_err());

    let d1 = client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    assert!(d1.starts_with("sha256:"));
    assert_eq!(
        client::declare(&s, &declaration(STORE_WIT))
            .await
            .unwrap()
            .unwrap(),
        d1,
        "the same bytes are the same declaration"
    );
    let old = client::request_for(
        &s,
        "p",
        &kv_want("proxy"),
        &scope(r#"call.method == "get""#),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    assert!(
        matches!(&old.kind, CapabilityKind::Provided(p) if p.declaration.as_deref() == Some(d1.as_str()))
    );
    // A scope naming an argument the declared kind lacks is refused.
    assert!(matches!(
        client::request_for(&s, "p", &kv_want("proxy"), &scope("call.args.ttl > 0"), "r")
            .await
            .unwrap(),
        Err(Denied::InvalidScope(_))
    ));

    // Changed WIT is a new declaration; the old grant keeps admitting under
    // the old one, the new one under the new.
    let d2 = client::declare(&s, &declaration(STORE_WIT_2))
        .await
        .unwrap()
        .unwrap();
    assert_ne!(d1, d2);
    assert!(d
        .grants
        .lock()
        .unwrap()
        .admit(&old.token, AdmitCallAlias::new("get").arg("key", "k"))
        .is_ok());
    let new = client::request_for(
        &s,
        "p",
        &kv_want("proxy"),
        &scope(r#"call.method == "delete""#),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    assert!(
        matches!(&new.kind, CapabilityKind::Provided(p) if p.declaration.as_deref() == Some(d2.as_str()))
    );
    // Once nothing names the old declaration, it is forgotten.
    assert!(client::release(&s, &old.token).await.unwrap().unwrap());
    d.apps.prune("proxy").await;
    assert!(!d
        .grants
        .lock()
        .unwrap()
        .has_environment(&provided_env_key("proxy", &d1, KV)));
    assert!(d
        .grants
        .lock()
        .unwrap()
        .has_environment(&provided_env_key("proxy", &d2, KV)));

    // Opaque kinds take closed clauses only, and the daemon admits nothing
    // on them.
    let event = CapabilityKind::Provided(ProvidedRequest {
        kind: EVENT.into(),
        app: "proxy".into(),
        pinned: None,
        declaration: None,
    });
    let when = ScopeWire {
        when: r#"request.host == "youtube.com""#.into(),
        allow: "true".into(),
    };
    let opaque = client::request_for(&s, "p", &event, &when, "r")
        .await
        .unwrap()
        .unwrap();
    assert!(d
        .grants
        .lock()
        .unwrap()
        .admit(&opaque.token, AdmitCallAlias::new("x"))
        .is_err());
    let escape = ScopeWire {
        when: "true) || (true".into(),
        allow: "true".into(),
    };
    assert!(client::request_for(&s, "p", &event, &escape, "r")
        .await
        .unwrap()
        .is_err());
    // Host review, item 1: a `//` comment is refused on the wire paths too
    // (`request-for` of an opaque kind and of a typed one, `restrict`).
    let approved = r#"request.host == "youtube.com""#;
    for when in [
        format!("({approved}) && (// (\ntrue) || (true\n// )\n|| true)"),
        format!("{approved} // && request.path != \"/x\""),
        format!("{approved} //"),
    ] {
        let comment = ScopeWire {
            when: when.clone(),
            allow: "true".into(),
        };
        assert!(
            client::request_for(&s, "p", &event, &comment, "r")
                .await
                .unwrap()
                .is_err(),
            "opaque `{when}`"
        );
    }
    for allow in [
        r#"call.args.key == "k" // && state.tokens < 1000"#,
        r#"call.args.key == "k" //"#,
    ] {
        assert!(
            client::request_for(&s, "p", &kv_want("proxy"), &scope(allow), "r")
                .await
                .unwrap()
                .is_err(),
            "typed `{allow}`"
        );
        assert!(
            client::restrict(
                &s,
                &opaque.token,
                &ScopeWire {
                    when: allow.into(),
                    allow: "true".into()
                }
            )
            .await
            .unwrap()
            .is_err(),
            "restrict `{allow}`"
        );
    }
}

// ------------------------------------------------------------------------------
// One application against another, and against everyone else
// ------------------------------------------------------------------------------

#[tokio::test]
async fn an_application_reaches_only_its_own_grants() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let mut d = Daemon::new(Consent::AutoApprove);
    let (a, _) = d.app("alpha").await;
    let (b, _) = d.app("beta").await;
    client::declare(&a, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    client::declare(&b, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let alphas = client::request_for(&a, "p", &kv_want("alpha"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    // `local`'s grant, and a web origin's.
    let local = d.local().await;
    let locals = broker_client::request(
        &local,
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "r",
        None,
    )
    .await
    .unwrap()
    .unwrap()
    .token;
    let page = ReqCtx {
        origin: Some("https://site.example".into()),
        ..Default::default()
    };
    let pages = d
        .broker
        .called_by(page)
        .request(
            CapabilityKind::Inference(InferenceRequest { models: vec![] }),
            "r".into(),
            None,
        )
        .await
        .unwrap()
        .unwrap()
        .token;

    for foreign in [&alphas.token, &locals, &pages] {
        assert!(matches!(
            client::restrict(&b, foreign, &scope("false"))
                .await
                .unwrap(),
            Err(Denied::NotAuthorized)
        ));
        assert!(matches!(
            client::release(&b, foreign).await.unwrap(),
            Ok(false)
        ));
        assert!(d.grants.lock().unwrap().inspect(foreign).is_ok());
    }
    assert!(matches!(
        client::release_subject(&b, "p").await.unwrap(),
        Ok(0)
    ));
    assert!(client::held(&b).await.unwrap().unwrap().grants.is_empty());
    let start = client::changes(&b, None, 0).await.unwrap().unwrap();
    assert!(start.changes.is_empty());
    // beta's feed from the beginning shows none of alpha's changes.
    let from_zero = CursorWire {
        epoch: start.cursor.epoch.clone(),
        revision: 0,
    };
    let feed = client::changes(&b, Some(from_zero.clone()), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(feed.changes.is_empty(), "{:?}", feed.changes.len());
    // beta cannot ask for alpha's provided kinds.
    assert!(matches!(
        client::request_for(&b, "p", &kv_want("alpha"), &scope("true"), "r")
            .await
            .unwrap(),
        Err(Denied::NotAuthorized)
    ));
    // Nor lend a component a grant held for another subject or by another
    // holder.
    let lend = |token: &str| {
        CapabilityKind::Component(ComponentRequest {
            provides: "example:greeter/greeter@0.1.0".into(),
            provider: None,
            delegated: vec![token.to_string()],
            source: None,
        })
    };
    let betas_q = client::request_for(
        &b,
        "q",
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        &scope("true"),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    for token in [&betas_q.token, &alphas.token, &locals] {
        assert!(matches!(
            client::request_for(&b, "p", &lend(token), &scope("true"), "r")
                .await
                .unwrap(),
            Err(Denied::Unsupported(_))
        ));
    }
    // Subjects are validated.
    for subject in ["", "a\nb"] {
        assert!(
            client::request_for(&b, subject, &kv_want("beta"), &scope("true"), "r")
                .await
                .unwrap()
                .is_err()
        );
    }
    // And `local`'s own listing holds none of the applications' grants.
    let listed = broker_client::granted(&local).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, locals);
    let _ = anonymous_principal();
}

// ------------------------------------------------------------------------------
// The feed
// ------------------------------------------------------------------------------

#[tokio::test]
async fn the_feed_resumes_reports_lost_and_ignores_other_principals() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    // `none`: the cursor, at once, even with a long wait asked for.
    let start = client::changes(&s, None, MAX_WAIT_MS)
        .await
        .unwrap()
        .unwrap();
    assert!(start.changes.is_empty() && !start.lost);

    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    // Churn by another principal does not show or move this feed.
    let local = d.local().await;
    let t = broker_client::request(
        &local,
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "r",
        None,
    )
    .await
    .unwrap()
    .unwrap()
    .token;
    broker_client::revoke(&local, &t).await.unwrap();

    let batch = client::changes(&s, Some(start.cursor.clone()), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(!batch.lost);
    assert_eq!(batch.changes.len(), 1);
    assert_eq!(batch.changes[0].token, held.token);
    assert_eq!(batch.changes[0].revision, held.revision);
    assert!(matches!(&batch.changes[0].state, StateWire::Current(h) if h.token == held.token));
    // Resuming from where it ended: nothing.
    let again = client::changes(&s, Some(batch.cursor.clone()), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(again.changes.is_empty() && !again.lost);

    // A long-poll waiting when the grant is released wakes with it; the
    // revoke is a higher revision than the reply that issued the grant.
    let (tx, mut in_flight) = tokio::sync::watch::channel(0usize);
    *d.apps.hooks().waiting.lock().unwrap() = Some(tx);
    let waiting = tokio::spawn({
        let s = s.clone();
        let cursor = batch.cursor.clone();
        async move { client::changes(&s, Some(cursor.clone()), 20_000).await }
    });
    // Release only once the poll is waiting, so the wake path (not the
    // first look) is what delivers the change.
    in_flight
        .wait_for(|n| *n >= 1)
        .await
        .expect("the long-poll started waiting");
    assert!(client::release(&s, &held.token).await.unwrap().unwrap());
    let woke = tokio::time::timeout(Duration::from_secs(10), waiting)
        .await
        .expect("the long-poll woke on the release")
        .unwrap()
        .unwrap()
        .unwrap();
    let revoked = woke
        .changes
        .iter()
        .find(|c| c.token == held.token)
        .expect("the release is in the feed");
    assert!(matches!(revoked.state, StateWire::Revoked));
    assert!(revoked.revision > held.revision);

    // Lost: a cursor from another process, or one from the future.
    let foreign = CursorWire {
        epoch: "another".into(),
        revision: 0,
    };
    let lost = client::changes(&s, Some(foreign.clone()), MAX_WAIT_MS)
        .await
        .unwrap()
        .unwrap();
    assert!(lost.lost && lost.changes.is_empty());
    let ahead = CursorWire {
        epoch: woke.cursor.epoch.clone(),
        revision: woke.cursor.revision + 100,
    };
    assert!(
        client::changes(&s, Some(ahead.clone()), 0)
            .await
            .unwrap()
            .unwrap()
            .lost
    );

    // A new process is a new epoch: the old cursor is lost there.
    let mut fresh = Daemon::new(Consent::AutoApprove);
    let (fs, _) = fresh.app("proxy").await;
    assert!(
        client::changes(&fs, Some(woke.cursor.clone()), 0)
            .await
            .unwrap()
            .unwrap()
            .lost
    );
}

#[tokio::test]
async fn restrict_release_and_release_subject_act_in_place() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let one = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let two = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let other = client::request_for(&s, "q", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let tightened = client::restrict(&s, &one.token, &scope(r#"call.args.key == "k""#))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(tightened.token, one.token, "restrict keeps the token");
    assert_eq!(tightened.scope.allow, r#"call.args.key == "k""#);
    // An unclosed clause is refused.
    assert!(client::restrict(&s, &one.token, &scope("true) || (true"))
        .await
        .unwrap()
        .is_err());
    assert!(matches!(
        client::release_subject(&s, "p").await.unwrap(),
        Ok(2)
    ));
    let held = client::held(&s).await.unwrap().unwrap().grants;
    let tokens: Vec<&str> = held.iter().map(|h| h.token.as_str()).collect();
    assert_eq!(tokens, vec![other.token.as_str()]);
    assert!(d.grants.lock().unwrap().held_grant(&two.token).is_none());
    assert!(matches!(
        client::release(&s, &other.token).await.unwrap(),
        Ok(true)
    ));
    assert!(matches!(
        client::release(&s, &other.token).await.unwrap(),
        Ok(false)
    ));
}

// ------------------------------------------------------------------------------
// The fix round: registrations, restarts, races, failures
// ------------------------------------------------------------------------------

async fn open_db(dir: &tempfile::TempDir) -> crate::store::Store {
    let source = ezdb::KeySource::File(dir.path().join("k"));
    crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
        .await
        .expect("store opens")
}

/// A daemon start over `db`, in the order `daemon::run` uses: configured
/// applications, then the stored ones and their declarations, then grants,
/// then what no registration holds any more is revoked.
async fn start(
    db: &crate::store::Store,
    identity: &ezcap::Keypair,
    configured: &[(&str, ezcap::PublicKey)],
    consent: Consent,
) -> Daemon {
    let d = Daemon::new(consent);
    d.grants.lock().unwrap().set_identity(identity.clone());
    for (name, key) in configured {
        d.apps.configure(name, *key).expect("configured");
    }
    d.apps.restore(db).await;
    GrantStore::restore(&d.grants, db).await;
    d.apps.settle().await.expect("settled");
    d
}

/// Bind `name` (already registered) on a fresh socket.
async fn bind(d: &mut Daemon, name: &str, key: &ezcap::Keypair) -> Socket {
    let s = d.local().await;
    session(&s, name, key, &d.identity(), CHANNEL)
        .await
        .expect("session");
    s
}

#[tokio::test]
async fn a_session_is_bound_to_a_registration_not_a_name() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (old, _) = d.app("proxy").await;
    assert!(client::held(&old).await.unwrap().is_ok());
    assert!(d.apps.remove("proxy").await.unwrap());
    // Registered again, with another key: the old socket is no one, even
    // though the name it proved is registered.
    let (fresh, _) = d.app("proxy").await;
    assert!(matches!(
        client::held(&old).await.unwrap(),
        Err(Denied::NotAuthorized)
    ));
    assert!(client::held(&fresh).await.unwrap().is_ok());
}

#[tokio::test]
async fn grants_of_an_application_no_longer_configured_do_not_survive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();

    let mut d = start(
        &db,
        &identity,
        &[("proxy", key.public())],
        Consent::AutoApprove,
    )
    .await;
    let s = bind(&mut d, "proxy", &key).await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    drop(d);

    // Started without it: the row is gone, and whoever registers the name
    // now holds nothing.
    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_err());
    let rows = db.state_list("broker", "grant:").await.unwrap();
    assert!(rows.is_empty(), "{} rows left", rows.len());
    let (s, _) = d.app("proxy").await;
    assert!(client::held(&s).await.unwrap().unwrap().grants.is_empty());
}

#[tokio::test]
async fn a_configured_key_that_changed_inherits_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();

    // Registered through consent and persisted, with one key…
    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    drop(d);

    // …then configured with another: a removal of the old registration.
    let other = ezcap::Keypair::generate().unwrap();
    let mut d = start(
        &db,
        &identity,
        &[("proxy", other.public())],
        Consent::AutoDeny,
    )
    .await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_err());
    let s = bind(&mut d, "proxy", &other).await;
    assert!(client::held(&s).await.unwrap().unwrap().grants.is_empty());
    // Its declarations went too.
    assert!(matches!(
        client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
    assert!(db
        .state_list("broker", "appdecl:")
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_request_for_waiting_at_consent_is_refused_once_its_application_is_removed() {
    let asked = Arc::new(tokio::sync::Notify::new());
    let pending = crate::approve::PendingConsent::with_notifier({
        let asked = Arc::clone(&asked);
        move |_req: &crate::approve::PendingRequest| asked.notify_one()
    });
    // Consent is a human who has not answered yet; the application is
    // configured, so registering it asks nobody.
    let mut held_up = Daemon::new(Consent::Surface(pending.clone()));
    let key = ezcap::Keypair::generate().unwrap();
    held_up.apps.configure("proxy", key.public()).unwrap();
    let s = bind(&mut held_up, "proxy", &key).await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let request = tokio::spawn({
        let s = s.clone();
        async move { client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r").await }
    });
    asked.notified().await;
    assert!(held_up.apps.remove("proxy").await.unwrap());
    let id = pending
        .list()
        .first()
        .map(|r| r.id.clone())
        .expect("parked");
    assert!(pending.resolve(
        &id,
        Some(crate::approve::Approval {
            grant: None,
            narrowing: None,
            via: vec![],
            remember: false,
            ttl_secs: 60,
        })
    ));
    let answer = request.await.unwrap().unwrap();
    assert!(
        matches!(answer, Err(Denied::NotAuthorized)),
        "issued after removal"
    );
    assert!(held_up
        .grants
        .lock()
        .unwrap()
        .tokens_held("proxy", None)
        .is_empty());
}

#[tokio::test]
async fn provided_kinds_come_only_through_request_for_and_with_the_daemons_digest() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    // Any prompt would be refused as `user-rejected`; `unsupported` means
    // nobody was asked.
    let mut d = Daemon::new(Consent::AutoApprove);
    let (alpha, _) = d.app("alpha").await;
    let digest = client::declare(&alpha, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let (beta, _) = d.app("beta").await;
    let quiet = BrokerProvider::new(d.grants.clone(), Consent::AutoDeny, Pairings::shared());
    let contexts = [
        ReqCtx::default(),
        ReqCtx {
            origin: Some("https://site.example".into()),
            ..Default::default()
        },
        ReqCtx {
            app: Some("beta".into()),
            ..Default::default()
        },
        ReqCtx {
            app: Some("alpha".into()),
            ..Default::default()
        },
    ];
    for cx in contexts {
        let label = format!("{cx:?}");
        let answer = quiet
            .called_by(cx)
            .request(kv_want("alpha"), "r".into(), None)
            .await
            .unwrap();
        assert!(matches!(answer, Err(Denied::Unsupported(_))), "{label}");
    }
    // Over the wire too, from beta's session.
    assert!(matches!(
        broker_client::request(&beta, &kv_want("alpha"), "r", None)
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
    // A requester's digest is ignored: the reply names the daemon's.
    let mut bogus = kv_want("alpha");
    if let CapabilityKind::Provided(p) = &mut bogus {
        p.declaration = Some("sha256:not-mine".into());
    }
    let held = client::request_for(&alpha, "p", &bogus, &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    assert!(
        matches!(&held.kind, CapabilityKind::Provided(p) if p.declaration.as_deref() == Some(digest.as_str()))
    );
}

#[tokio::test]
async fn a_write_that_does_not_land_is_not_answered_as_durable() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    db.close_for_test().await;
    macro_rules! not_persisted {
        ($r:expr) => {
            matches!($r, Err(Denied::Unsupported(ref m)) if m.starts_with("could not persist"))
        };
    }
    let restricted = client::restrict(&s, &held.token, &scope(r#"call.args.key == "k""#))
        .await
        .unwrap();
    assert!(not_persisted!(restricted));
    let released = client::release(&s, &held.token).await.unwrap();
    assert!(not_persisted!(released));
    // The tray's paths and removal say so too.
    let grants = d.grants.clone();
    let token = grants.lock().unwrap().issue_for(
        held.kind.clone(),
        EzScope::unrestricted(),
        String::new(),
        Duration::from_secs(60),
        Holder::application("proxy", None),
        vec![],
    );
    let token = token.expect("issued");
    assert!(
        crate::broker::revoke_and_unpair(&grants, &Pairings::shared(), &token)
            .await
            .is_err()
    );
    // Removal revokes what is held, and that write fails too.
    grants
        .lock()
        .unwrap()
        .issue_for(
            held.kind.clone(),
            EzScope::unrestricted(),
            String::new(),
            Duration::from_secs(60),
            Holder::application("proxy", Some("q")),
            vec![],
        )
        .expect("issued");
    assert!(d.apps.remove("proxy").await.is_err());
}

use crate::broker::Holder;
use ezcap::Scope as EzScope;

#[tokio::test]
async fn removing_an_application_drops_its_change_log() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let start_cursor = client::changes(&s, None, 0).await.unwrap().unwrap().cursor;
    client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    assert!(d.apps.remove("proxy").await.unwrap());
    let (s2, _) = d.app("proxy").await;
    let feed = client::changes(&s2, Some(start_cursor), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(
        feed.changes.is_empty(),
        "the old registration's log is gone"
    );
}

#[tokio::test]
async fn identical_declarations_in_parallel_leave_live_grants_admitting() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("state.calls < 2"), "r")
        .await
        .unwrap()
        .unwrap();
    assert!(d
        .grants
        .lock()
        .unwrap()
        .admit(&held.token, AdmitCallAlias::new("get").arg("key", "k"))
        .is_ok());
    // The same bytes with a kind more, twice at once: installs run, and
    // must not replace the environment the grant was minted under (its
    // instance, and the call it already spent, would be gone).
    let more = Declaration {
        opaque: vec![
            EVENT.to_string(),
            "example:store/events.response".to_string(),
        ],
        ..declaration(STORE_WIT)
    };
    let (a, b) = tokio::join!(client::declare(&s, &more), client::declare(&s, &more));
    assert_eq!(a.unwrap().unwrap(), b.unwrap().unwrap());
    let call = AdmitCallAlias::new("get").arg("key", "k");
    assert!(d
        .grants
        .lock()
        .unwrap()
        .admit(&held.token, call.clone())
        .is_ok());
    assert!(
        d.grants.lock().unwrap().admit(&held.token, call).is_err(),
        "the budget carried on under the same instance"
    );
}

#[tokio::test]
async fn revisions_rise_across_a_restart_and_restored_grants_keep_theirs() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let (s, key) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let before = client::held(&s).await.unwrap().unwrap().cursor;
    drop(d);

    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let s = bind(&mut d, "proxy", &key).await;
    let after = client::held(&s).await.unwrap().unwrap();
    assert_eq!(after.grants.len(), 1);
    assert_eq!(after.grants[0].revision, held.revision);
    assert!(after.cursor.revision >= before.revision);
    assert_ne!(after.cursor.epoch, before.epoch);
    let next = client::request_for(&s, "q", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    assert!(
        next.revision > before.revision,
        "a revision repeated across processes"
    );
}

#[tokio::test]
async fn held_carries_the_cursor_it_was_read_at() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let one = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let holdings = client::held(&s).await.unwrap().unwrap();
    assert_eq!(holdings.cursor.revision, one.revision);
    // Following the feed from it replays nothing already held.
    let feed = client::changes(&s, Some(holdings.cursor.clone()), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(feed.changes.is_empty() && !feed.lost);
}

/// Deliberate: a grant an application holds for itself (no subject),
/// including one from `broker.request` on its bound session, is its own,
/// so it is in its `held()` and its feed like any other it holds.
#[tokio::test]
async fn an_applications_own_grants_are_in_its_holdings_and_feed() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let start_cursor = client::changes(&s, None, 0).await.unwrap().unwrap().cursor;
    let own = broker_client::request(
        &s,
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "r",
        None,
    )
    .await
    .unwrap()
    .unwrap()
    .token;
    let holdings = client::held(&s).await.unwrap().unwrap();
    assert!(holdings
        .grants
        .iter()
        .any(|h| h.token == own && h.subject.is_none()));
    let feed = client::changes(&s, Some(start_cursor), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(feed.changes.iter().any(|c| c.token == own));
}

#[tokio::test]
async fn the_client_refuses_the_pinned_identity_with_a_bad_signature() {
    let daemon = ezcap::Keypair::generate().unwrap();
    let nonce_a = [3u8; NONCE_LEN];
    let nonce_d = [4u8; NONCE_LEN];
    let good = daemon.sign_message(
        HELLO_DOMAIN,
        &[b"proxy", &nonce_a, &nonce_d, CHANNEL.as_bytes()],
    );
    let hello = |signature: &[u8]| client::DaemonHello {
        nonce: Bytes::copy_from_slice(&nonce_d),
        identity: daemon.public().to_string(),
        signature: Bytes::copy_from_slice(signature),
    };
    assert_eq!(
        verify_hello("proxy", &nonce_a, &hello(&good), &daemon.public(), CHANNEL).unwrap(),
        nonce_d
    );
    let mut tampered = good;
    tampered[0] ^= 1;
    let err = verify_hello(
        "proxy",
        &nonce_a,
        &hello(&tampered),
        &daemon.public(),
        CHANNEL,
    )
    .expect_err("a bad signature from the pinned identity");
    assert!(err.to_string().contains("signature"), "{err:#}");
    // Signed for another name, or over another nonce of ours.
    assert!(verify_hello("other", &nonce_a, &hello(&good), &daemon.public(), CHANNEL).is_err());
    // Or for another connection: a relay's.
    assert!(verify_hello(
        "proxy",
        &nonce_a,
        &hello(&good),
        &daemon.public(),
        "elsewhere"
    )
    .is_err());
    assert!(verify_hello(
        "proxy",
        &[9u8; NONCE_LEN],
        &hello(&good),
        &daemon.public(),
        CHANNEL
    )
    .is_err());
}

#[tokio::test]
async fn a_revoke_between_issue_and_reply_is_a_later_revision_than_the_reply() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let start_cursor = client::changes(&s, None, 0).await.unwrap().unwrap().cursor;
    // The tray revokes the grant after it is issued and before the reply.
    let grants = d.grants.clone();
    *d.apps.hooks().after_issue.lock().unwrap() = Some(Box::new(move |token: &str| {
        assert!(grants.lock().unwrap().revoke(token));
    }));
    let reply = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let feed = client::changes(&s, Some(start_cursor), 0)
        .await
        .unwrap()
        .unwrap();
    let revoke = feed
        .changes
        .iter()
        .find(|c| c.token == reply.token && matches!(c.state, StateWire::Revoked))
        .expect("the revoke is in the feed");
    assert!(revoke.revision > reply.revision);
}

#[tokio::test]
async fn pending_handshakes_are_replaced_evicted_and_forgotten_with_their_socket() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_, key) = d.app("proxy").await;
    let prove_for = |hello: &client::DaemonHello, nonce_a: &[u8; NONCE_LEN]| {
        Bytes::copy_from_slice(&key.sign_message(
            PROVE_DOMAIN,
            &[b"proxy", hello.nonce.as_ref(), nonce_a, CHANNEL.as_bytes()],
        ))
    };
    // A second `hello` replaces the first.
    let s = d.local().await;
    let (a1, a2) = ([1u8; NONCE_LEN], [2u8; NONCE_LEN]);
    let h1 = client::hello(&s, "proxy", &Bytes::copy_from_slice(&a1))
        .await
        .unwrap()
        .unwrap();
    let h2 = client::hello(&s, "proxy", &Bytes::copy_from_slice(&a2))
        .await
        .unwrap()
        .unwrap();
    assert!(client::prove(&s, &prove_for(&h1, &a1))
        .await
        .unwrap()
        .is_err());
    // The failed prove took the pending entry: hello again for the second.
    let h3 = client::hello(&s, "proxy", &Bytes::copy_from_slice(&a2))
        .await
        .unwrap()
        .unwrap();
    assert!(client::prove(&s, &prove_for(&h2, &a2))
        .await
        .unwrap()
        .is_err());
    let h4 = client::hello(&s, "proxy", &Bytes::copy_from_slice(&a2))
        .await
        .unwrap()
        .unwrap();
    assert!(client::prove(&s, &prove_for(&h4, &a2))
        .await
        .unwrap()
        .is_ok());
    let _ = h3;

    // A socket that closes takes its pending `hello` with it.
    let conn = crate::next_connection();
    let closing = d
        .socket_with(ReqCtx {
            conn: Some(conn),
            channel: Some(CHANNEL.to_string()),
            ..Default::default()
        })
        .await;
    let hc = client::hello(&closing, "proxy", &Bytes::copy_from_slice(&a1))
        .await
        .unwrap()
        .unwrap();
    d.sessions.forget(conn);
    assert!(client::prove(&closing, &prove_for(&hc, &a1))
        .await
        .unwrap()
        .is_err());
}

/// Review E4. As found, the pending-hello table was one table for every
/// transport, capped at 4,096: a local program on loopback TCP (or, once
/// peers may say `hello`, any remote peer) held every slot, and proxy's
/// `hello` on its private Unix socket got `quota`. Now every live
/// connection holds at most its own one entry, gone with the connection,
/// and there is no table-wide cap to fill.
#[tokio::test]
async fn a_flood_of_hellos_from_elsewhere_does_not_stop_one_on_the_unix_socket() {
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_, key) = d.app("proxy").await;
    let peer = ezcap::Keypair::generate().unwrap().public();
    for i in 0..5_000u32 {
        // A local program on loopback TCP, and a remote anonymous peer.
        let loopback = ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(format!(
                "tcp:127.0.0.1:{}>127.0.0.1:7777",
                1024 + i % 60_000
            )),
            ..Default::default()
        };
        let remote = ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(format!(
                "tcp:192.0.2.1:{}>192.0.2.9:7777",
                1024 + i % 60_000
            )),
            peer: Some(peer),
            remote: true,
            ..Default::default()
        };
        for cx in [loopback, remote] {
            let _ = d
                .apps
                .called_by(cx)
                .hello("proxy".to_string(), Bytes::from_static(&[1; NONCE_LEN]))
                .await
                .unwrap();
        }
    }
    let own = ReqCtx {
        conn: Some(crate::next_connection()),
        channel: Some("unix:/run/icanhaz/icanhazd.sock".to_string()),
        ..Default::default()
    };
    let nonce_a = [4u8; NONCE_LEN];
    let hello = d
        .apps
        .called_by(own.clone())
        .hello("proxy".to_string(), Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()
        .expect("answered, whatever else is in progress");
    let proof = key.sign_message(
        PROVE_DOMAIN,
        &[
            b"proxy",
            hello.nonce.as_ref(),
            &nonce_a,
            b"unix:/run/icanhaz/icanhazd.sock",
        ],
    );
    d.apps
        .called_by(own)
        .prove(Bytes::copy_from_slice(&proof))
        .await
        .unwrap()
        .expect("bound");
}

#[tokio::test]
async fn an_expired_hello_is_a_transient_failure_not_another_key() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_, key) = d.app("proxy").await;
    d.apps.set_pending_ttl(Duration::ZERO);
    let socket = d.local().await;
    let err = session(&socket, "proxy", &key, &d.identity(), CHANNEL)
        .await
        .expect_err("every hello expires at once");
    assert!(
        !icanhaz_client::session::is_refused(&err),
        "transient: {err:#}"
    );
    assert!(format!("{err:#}").contains("lost the handshake"), "{err:#}");
    // With time to answer, the same socket binds.
    d.apps.set_pending_ttl(Duration::from_secs(10));
    session(&socket, "proxy", &key, &d.identity(), CHANNEL)
        .await
        .expect("bound");
}

#[tokio::test]
async fn declarations_refuse_flips_duplicates_bad_paths_and_undeclared_kinds() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let unsupported = |r: Result<String, Denied>| matches!(r, Err(Denied::Unsupported(_)));
    // A kind switching typed and opaque under one digest, either way.
    let flipped = Declaration {
        kinds: vec![],
        opaque: vec![KV.to_string()],
        ..declaration(STORE_WIT)
    };
    assert!(unsupported(client::declare(&s, &flipped).await.unwrap()));
    let flipped = Declaration {
        kinds: vec![KV.to_string(), EVENT.to_string()],
        opaque: vec![],
        ..declaration(STORE_WIT)
    };
    assert!(unsupported(client::declare(&s, &flipped).await.unwrap()));
    // Duplicates, within a list and across the two.
    for (kinds, opaque) in [
        (vec![KV, KV], vec![]),
        (vec![], vec![EVENT, EVENT]),
        (vec![KV], vec![KV]),
    ] {
        let dup = Declaration {
            kinds: kinds.into_iter().map(String::from).collect(),
            opaque: opaque.into_iter().map(String::from).collect(),
            ..declaration(STORE_WIT_2)
        };
        assert!(unsupported(client::declare(&s, &dup).await.unwrap()));
    }
    // A kind path that is empty or carries a control character.
    for bad in ["", "example:store/x\n"] {
        let decl = Declaration {
            kinds: vec![],
            opaque: vec![bad.to_string()],
            ..declaration(STORE_WIT_2)
        };
        assert!(unsupported(client::declare(&s, &decl).await.unwrap()));
    }
    // A kind the current declaration does not name.
    let mut undeclared = kv_want("proxy");
    if let CapabilityKind::Provided(p) = &mut undeclared {
        p.kind = "example:store/capabilities.other".into();
    }
    assert!(matches!(
        client::request_for(&s, "p", &undeclared, &scope("true"), "r")
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
}

#[test]
fn the_long_poll_waits_at_most_thirty_seconds() {
    assert_eq!(long_poll_wait(1_000), Duration::from_secs(1));
    assert_eq!(long_poll_wait(MAX_WAIT_MS), Duration::from_secs(30));
    assert_eq!(long_poll_wait(u32::MAX), Duration::from_secs(30));
}

// ------------------------------------------------------------------------------
// Serving (provided.md)
// ------------------------------------------------------------------------------

/// What proxy serves, a kind it declares without serving, and every shape
/// the route cannot relay, each in an interface of its own.
const SERVE_WIT: &str = r#"
package proxy:host@0.1.0;

interface plugin-storage {
  get: func(grant: string, key: string) -> result<option<list<u8>>, string>;
  set: func(grant: string, key: string, value: list<u8>) -> result<_, string>;
  keys: func(grant: string) -> result<list<string>, string>;
}

interface plugins {
  record plugin { id: string, version: string, enabled: bool }
  variant status { fine, failed(string) }
  flags caps { read, write }
  enum mode { a, b }
  type listing = result<list<plugin>>;
  installed: func(grant: string, filter: option<tuple<string, mode>>) -> listing;
  probe: func(grant: string, caps: caps, fixed: list<u8, 4>) -> result<status, status>;
}

interface store {
  get: func(grant: string, key: string) -> result<string>;
}

interface no-result { f: func(grant: string); }
interface not-result { f: func(grant: string) -> option<u32>; }
interface no-params { f: func() -> result; }
interface grant-second { f: func(key: string, grant: string) -> result; }
interface grant-type { f: func(grant: u64) -> result; }
interface grant-name { f: func(token: string) -> result; }
interface one-bad { fine: func(grant: string) -> result; bad: func(grant: string); }
interface res { resource thing { m: func(); } }
interface borrows { use res.{thing}; f: func(grant: string, t: borrow<thing>) -> result; }
interface owns { use res.{thing}; f: func(grant: string) -> result<thing>; }
interface streams { f: func(grant: string, body: stream<u8>) -> result; }
interface futures { f: func(grant: string) -> result<future<string>>; }
interface errors { f: func(grant: string) -> result<_, error-context>; }
interface deep {
  record inner { s: stream<u8> }
  variant v { a(list<option<tuple<u32, inner>>>) }
  f: func(grant: string, v: v) -> result;
}
interface aliased { type s = stream<u8>; type t = s; f: func(grant: string, t: t) -> result; }
interface maps { f: func(grant: string, m: map<string, u32>) -> result; }
interface fixed { f: func(grant: string, l: list<stream<u8>, 2>) -> result; }
interface asynchronous { f: async func(grant: string) -> result; }
interface empty { }
"#;
const STORAGE: &str = "proxy:host/plugin-storage@0.1.0";
const PLUGINS: &str = "proxy:host/plugins@0.1.0";
const STORE: &str = "proxy:host/store@0.1.0";

fn serving(text: &str, serve: &[(&str, bool)]) -> Declaration {
    Declaration {
        wit: wit_package(text),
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

/// proxy's usual declaration: storage pinned, the plugin list not.
fn proxy_serving() -> Declaration {
    serving(SERVE_WIT, &[(STORAGE, true), (PLUGINS, false)])
}

fn provided(app: &str, kind: &str, pinned: Option<&str>) -> CapabilityKind {
    CapabilityKind::Provided(ProvidedRequest {
        kind: kind.into(),
        app: app.into(),
        pinned: pinned.map(str::to_string),
        declaration: None,
    })
}

/// Register-free binding on a socket whose connection id the test knows.
async fn bind_on(d: &mut Daemon, name: &str, key: &ezcap::Keypair) -> (Socket, u64) {
    let conn = crate::next_connection();
    let s = d
        .socket_with(ReqCtx {
            conn: Some(conn),
            channel: Some(CHANNEL.to_string()),
            ..Default::default()
        })
        .await;
    session(&s, name, key, &d.identity(), CHANNEL)
        .await
        .expect("session");
    (s, conn)
}

fn refused_because(r: Result<String, Denied>, why: &str) -> Result<(), String> {
    match r {
        Err(Denied::Unsupported(msg)) if msg.contains(why) => Ok(()),
        other => Err(format!(
            "expected `unsupported` with `{why}`, got {other:?}"
        )),
    }
}

#[tokio::test]
async fn serve_refuses_every_shape_the_route_cannot_relay() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let iface = |name: &str| format!("proxy:host/{name}@0.1.0");
    let mut failures = Vec::new();
    let mut expect = |label: String, r: Result<String, Denied>, why: &str| {
        if let Err(e) = refused_because(r, why) {
            failures.push(format!("{label}: {e}"));
        }
    };
    // The call shape.
    for (name, why) in [
        ("no-result", "result<_, _>"),
        ("not-result", "result<_, _>"),
        ("one-bad", "result<_, _>"),
        ("no-params", "`grant: string`"),
        ("grant-second", "`grant: string`"),
        ("grant-type", "`grant: string`"),
        ("grant-name", "`grant: string`"),
        ("asynchronous", "flat, synchronous"),
        ("empty", "1 to 32 functions"),
        // Values only, wherever the type is.
        ("res", "declares a resource"),
        ("borrows", "a resource is not a value"),
        ("owns", "a resource is not a value"),
        ("streams", "`stream`"),
        ("futures", "`future`"),
        ("errors", "error-context"),
        ("deep", "`stream`"),
        ("aliased", "`stream`"),
        ("maps", "`map`"),
        ("fixed", "`stream`"),
    ] {
        let decl = serving(SERVE_WIT, &[(&iface(name), false)]);
        expect(
            name.to_string(),
            client::declare(&s, &decl).await.unwrap(),
            why,
        );
    }
    // The interface's name: versioned exactly, an interface, in the WIT.
    for (interface, why) in [
        ("proxy:host/plugin-storage", "names its version"),
        ("proxy:host/plugin-storage@0.1", "MAJOR.MINOR.PATCH"),
        ("proxy:host/plugin-storage@0.1.0-pre", "MAJOR.MINOR.PATCH"),
        ("proxy:host/plugin-storage@0.1.0.get", "an interface"),
        ("proxy:host/plugin-storage@0.2.0", "no such interface"),
        ("proxy:host/absent@0.1.0", "no such interface"),
        ("proxy:host/plugin-storage@0.1.0\n", "not a kind path"),
        ("plugin-storage", "cannot serve"),
        // Another namespace: the daemon's, whatever the WIT says.
        ("icanhaz:nocap/broker@0.1.0", "namespace"),
    ] {
        let decl = serving(SERVE_WIT, &[(interface, false)]);
        expect(
            interface.to_string(),
            client::declare(&s, &decl).await.unwrap(),
            why,
        );
    }
    // Twice, too many, and also opaque under any spelling.
    let twice = serving(SERVE_WIT, &[(STORAGE, false), (STORAGE, true)]);
    expect(
        "twice".into(),
        client::declare(&s, &twice).await.unwrap(),
        "served twice",
    );
    let many: Vec<(&str, bool)> = (0..=MAX_SERVED).map(|_| (STORAGE, false)).collect();
    expect(
        "too many".into(),
        client::declare(&s, &serving(SERVE_WIT, &many))
            .await
            .unwrap(),
        "at most 8 interfaces",
    );
    for opaque in [
        STORAGE.to_string(),
        format!("{STORAGE}.get"),
        "proxy:host/plugin-storage".to_string(),
        "proxy:host/plugin-storage.get".to_string(),
    ] {
        let decl = Declaration {
            opaque: vec![opaque.clone()],
            ..serving(SERVE_WIT, &[(STORAGE, false)])
        };
        expect(
            format!("opaque {opaque}"),
            client::declare(&s, &decl).await.unwrap(),
            "also an opaque kind",
        );
    }
    // Too many functions, and types nested past the bound.
    let wide = format!(
        "package proxy:wide@0.1.0;\ninterface wide {{\n{}}}\n",
        (0..=MAX_SERVED_FUNCTIONS)
            .map(|i| format!("  call{i}: func(grant: string) -> result;\n"))
            .collect::<String>()
    );
    expect(
        "wide".into(),
        client::declare(&s, &serving(&wide, &[("proxy:wide/wide@0.1.0", false)]))
            .await
            .unwrap(),
        "1 to 32 functions",
    );
    let deep = format!(
        "package proxy:deep@0.1.0;\ninterface deep {{\n  type t0 = u8;\n{}  f: func(grant: string, x: t40) -> result;\n}}\n",
        (1..=40)
            .map(|i| format!("  type t{i} = list<t{}>;\n", i - 1))
            .collect::<String>()
    );
    expect(
        "nested".into(),
        client::declare(&s, &serving(&deep, &[("proxy:deep/deep@0.1.0", false)]))
            .await
            .unwrap(),
        "nest deeper",
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));

    // The same WIT declared by another application serves none of it: the
    // interface exists, but is not in its namespace.
    let (other, _) = d.app("other").await;
    refused_because(
        client::declare(&other, &proxy_serving()).await.unwrap(),
        "namespace",
    )
    .unwrap();
    // Nothing refused was routed.
    assert!(d.apps.provider(STORAGE).is_none());
}

#[tokio::test]
async fn a_served_interface_cannot_turn_opaque_or_change_its_pin() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let digest = client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    // The same bytes, the storage interface opaque now (any spelling).
    for opaque in [STORAGE.to_string(), "proxy:host/plugin-storage.get".into()] {
        let decl = Declaration {
            opaque: vec![opaque.clone()],
            ..serving(SERVE_WIT, &[])
        };
        refused_because(client::declare(&s, &decl).await.unwrap(), "typed or opaque")
            .unwrap_or_else(|e| panic!("{opaque}: {e}"));
    }
    // The pin rule cannot be dropped under the same digest.
    refused_because(
        client::declare(&s, &serving(SERVE_WIT, &[(STORAGE, false)]))
            .await
            .unwrap(),
        "pin rule",
    )
    .unwrap();
    // The other way: opaque first, served after, under one digest.
    let (t, _) = d.app("other").await;
    let other_wit = SERVE_WIT.replace("proxy:host", "other:host");
    let opaque_first = Declaration {
        opaque: vec!["other:host/plugins@0.1.0".into()],
        ..serving(&other_wit, &[])
    };
    client::declare(&t, &opaque_first).await.unwrap().unwrap();
    refused_because(
        client::declare(
            &t,
            &serving(&other_wit, &[("other:host/plugins@0.1.0", false)]),
        )
        .await
        .unwrap(),
        "typed or opaque",
    )
    .unwrap();
    // The original stands, pinned.
    let route = d.apps.provider(STORAGE).expect("still served");
    assert!(route.pin_required);
    assert_eq!(route.digest, digest);
}

#[tokio::test]
async fn a_served_interface_is_a_typed_kind_anyone_may_ask_for() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    // `serve` alone is a declaration; its interfaces and their functions
    // are its typed kinds.
    let digest = client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    {
        let grants = d.grants.lock().unwrap();
        for kind in [
            STORAGE.to_string(),
            format!("{STORAGE}.get"),
            format!("{STORAGE}.set"),
            format!("{STORAGE}.keys"),
            PLUGINS.to_string(),
            format!("{PLUGINS}.installed"),
            format!("{PLUGINS}.probe"),
        ] {
            assert!(
                grants.has_environment(&provided_env_key("proxy", &digest, &kind)),
                "{kind}"
            );
            assert!(!grants.is_opaque_key(&provided_env_key("proxy", &digest, &kind)));
        }
    }
    // The same bytes with a kind it declares but does not serve: the same
    // declaration, grown.
    let with_store = Declaration {
        kinds: vec![STORE.into()],
        ..proxy_serving()
    };
    assert_eq!(
        client::declare(&s, &with_store).await.unwrap().unwrap(),
        digest
    );
    let (beta, _) = d.app("beta").await;
    client::declare(&beta, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();

    // A local requester (no application, no origin) gets a grant of a
    // served kind, checked against the serving declaration whatever it said.
    let mut want = provided("proxy", STORAGE, Some("@ezco/noshorts"));
    if let CapabilityKind::Provided(p) = &mut want {
        p.declaration = Some("sha256:not-it".into());
    }
    let grant = d
        .broker
        .called_by(ReqCtx::default())
        .request(want, "r".into(), None)
        .await
        .unwrap()
        .expect("a served kind is granted");
    let pg = d
        .grants
        .lock()
        .unwrap()
        .provided_grant(&grant.token)
        .unwrap();
    assert_eq!(pg.request.declaration.as_deref(), Some(digest.as_str()));
    assert_eq!(pg.request.pinned.as_deref(), Some("@ezco/noshorts"));
    assert_eq!(pg.request.app, "proxy");
    assert_eq!(
        (pg.holder_kind.as_str(), pg.holder_id.as_str()),
        // `ReqCtx::default()` is a local program, not the operator (the
        // access round): its principal says so.
        ("peer", "loopback")
    );
    // One function, scoped: the clause binds its arguments.
    let get = format!("{STORAGE}.get");
    let scoped = d
        .broker
        .called_by(ReqCtx::default())
        .request_scoped(
            provided("proxy", &get, Some("@ezco/noshorts")),
            scope(r#"call.args.key.startsWith("seen/")"#),
            "r".into(),
            None,
        )
        .await
        .unwrap()
        .expect("a served function is granted");
    {
        let mut grants = d.grants.lock().unwrap();
        assert!(grants
            .admit(
                &scoped.token,
                AdmitCallAlias::new("get").arg("key", "seen/a")
            )
            .is_ok());
        assert!(matches!(
            grants.admit(
                &scoped.token,
                AdmitCallAlias::new("get").arg("key", "other")
            ),
            Err(Denied::OutOfScope(_))
        ));
    }
    // Unpinned, where the interface allows it.
    d.broker
        .called_by(ReqCtx::default())
        .request(provided("proxy", PLUGINS, None), "r".into(), None)
        .await
        .unwrap()
        .expect("unpinned plugin list");

    // Refused, every one before consent (which would approve anything here).
    for (label, want) in [
        ("pin required", provided("proxy", STORAGE, None)),
        ("bad pin", provided("proxy", STORAGE, Some("a\nb"))),
        ("typed, not served", provided("proxy", STORE, None)),
        ("no version", provided("proxy", "proxy:host/plugins", None)),
        (
            "no such function",
            provided("proxy", &format!("{PLUGINS}.nope"), None),
        ),
        ("serves nothing", provided("beta", KV, Some("x"))),
        ("another application's", provided("beta", PLUGINS, None)),
        ("not registered", provided("ghost", PLUGINS, None)),
    ] {
        for cx in [
            ReqCtx::default(),
            ReqCtx {
                app: Some("beta".into()),
                ..Default::default()
            },
        ] {
            let answer = d
                .broker
                .called_by(cx)
                .request(want.clone(), "r".into(), None)
                .await
                .unwrap();
            assert!(
                matches!(answer, Err(Denied::Unsupported(_))),
                "{label}: {answer:?}"
            );
        }
    }
    // Over the wire too.
    assert!(matches!(
        broker_client::request(&beta, &provided("proxy", STORE, None), "r", None)
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
    assert!(
        broker_client::request(&beta, &provided("proxy", PLUGINS, None), "r", None)
            .await
            .unwrap()
            .is_ok()
    );

    // `request-for` is as before, for served and unserved kinds alike.
    for kind in [STORE, STORAGE, get.as_str()] {
        let held = client::request_for(
            &s,
            "p",
            &provided("proxy", kind, Some("p")),
            &scope("true"),
            "r",
        )
        .await
        .unwrap()
        .unwrap_or_else(|e| panic!("{kind}: {e:?}"));
        assert!(
            matches!(&held.kind, CapabilityKind::Provided(p) if p.declaration.as_deref() == Some(digest.as_str()))
        );
    }
}

#[tokio::test]
async fn auto_consent_for_the_owner_never_grants_its_served_interfaces_to_others() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let mut d = Daemon::new(Consent::AutoApproveFor("proxy".into()));
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", key.public()).unwrap();
    let (s, _) = bind_on(&mut d, "proxy", &key).await;
    client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    for cx in [
        ReqCtx::default(),
        ReqCtx {
            app: Some("proxy".into()),
            ..Default::default()
        },
    ] {
        let answer = d
            .broker
            .called_by(cx)
            .request(provided("proxy", PLUGINS, None), "r".into(), None)
            .await
            .unwrap();
        assert!(matches!(answer, Err(Denied::NotAuthorized)), "{answer:?}");
    }
    // Its own `request-for` is still approved.
    client::request_for(
        &s,
        "p",
        &provided("proxy", PLUGINS, None),
        &scope("true"),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test]
async fn the_route_follows_the_last_declaring_session_and_goes_with_the_registration() {
    use super::bindings::exports::icanhaz::nocap::applications::{
        Declaration as ServerDeclaration, Handler as _, Served as ServerServed,
    };
    let mut d = Daemon::new(Consent::AutoApprove);
    let seen: Arc<Mutex<Vec<(String, Option<u64>)>>> = Arc::default();
    // The hook runs before `declare` replies: what it recorded is there as
    // soon as the call returns, with nothing to wait for.
    d.apps.on_served(Arc::new({
        let seen = Arc::clone(&seen);
        move |s: super::Served| {
            let seen = Arc::clone(&seen);
            Box::pin(async move {
                tokio::task::yield_now().await;
                seen.lock().unwrap().push((s.interface.clone(), s.conn));
                Ok(())
            })
        }
    }));
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", key.public()).unwrap();
    let (s1, c1) = bind_on(&mut d, "proxy", &key).await;
    let digest = client::declare(&s1, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(seen.lock().unwrap().len(), 2, "hooks ran before the reply");
    let route = d.apps.provider(STORAGE).expect("served");
    assert_eq!(
        (
            route.app.as_str(),
            route.conn,
            route.digest.as_str(),
            route.pin_required
        ),
        ("proxy", Some(c1), digest.as_str(), true)
    );
    assert_eq!(
        route.resolve.interfaces[route.iface].name.as_deref(),
        Some("plugin-storage")
    );
    assert!(!d.apps.provider(PLUGINS).expect("served").pin_required);
    assert!(
        d.apps.provider("proxy:host/plugin-storage").is_none(),
        "exact names only"
    );
    assert!(d.apps.provider(STORE).is_none());

    // Reconnected: the same bytes on a new socket move the route, and the
    // hooks hear of it.
    let (s2, c2) = bind_on(&mut d, "proxy", &key).await;
    assert_eq!(
        client::declare(&s2, &proxy_serving())
            .await
            .unwrap()
            .unwrap(),
        digest
    );
    assert_eq!(d.apps.provider(STORAGE).unwrap().conn, Some(c2));
    assert_eq!(
        *seen.lock().unwrap(),
        vec![
            (STORAGE.to_string(), Some(c1)),
            (PLUGINS.to_string(), Some(c1)),
            (STORAGE.to_string(), Some(c2)),
            (PLUGINS.to_string(), Some(c2)),
        ]
    );
    // A later declaration that does not serve it: no provider, as the
    // route's declaration is no longer the current one. Declaring the first
    // bytes again makes them current and routes again.
    let other = serving(&SERVE_WIT.replace("0.1.0", "0.2.0"), &[]);
    let other = Declaration {
        kinds: vec!["proxy:host/store@0.2.0".into()],
        ..other
    };
    client::declare(&s2, &other).await.unwrap().unwrap();
    assert!(d.apps.provider(STORAGE).is_none());
    client::declare(&s1, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.apps.provider(STORAGE).unwrap().conn, Some(c1));

    // The in-process transport names its application with no connection.
    let in_process = ReqCtx {
        app: Some("proxy".into()),
        ..Default::default()
    };
    let decl = ServerDeclaration {
        wit: wit_package(SERVE_WIT),
        kinds: vec![],
        opaque: vec![],
        serve: vec![ServerServed {
            interface: STORAGE.into(),
            pin_required: true,
        }],
    };
    d.apps
        .called_by(in_process)
        .declare(decl)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.apps.provider(STORAGE).unwrap().conn, None);

    // Removed: no route; registered again: none inherited.
    assert!(d.apps.remove("proxy").await.unwrap());
    assert!(d.apps.provider(STORAGE).is_none());
    assert!(d.apps.provider(PLUGINS).is_none());
    let (_s3, _) = d.app("proxy").await;
    assert!(d.apps.provider(STORAGE).is_none());
}

#[tokio::test]
async fn served_kinds_persist_but_their_routes_do_not() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let key = ezcap::Keypair::generate().unwrap();
    let configured = [("proxy", key.public())];
    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    let (s, _) = bind_on(&mut d, "proxy", &key).await;
    let digest = client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(
        &s,
        "p",
        &provided("proxy", &format!("{STORAGE}.get"), Some("p")),
        &scope(r#"call.args.key == "k""#),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    drop(d);

    let mut d = start(&db, &identity, &configured, Consent::AutoApprove).await;
    // The grant came back with its environment, and admits as before.
    {
        let mut grants = d.grants.lock().unwrap();
        let pg = grants
            .provided_grant(&held.token)
            .expect("restored with its instance");
        assert_eq!(pg.request.declaration.as_deref(), Some(digest.as_str()));
        assert_eq!(
            (pg.holder_kind.as_str(), pg.holder_id.as_str()),
            ("installed-app", "proxy:p")
        );
        assert!(grants
            .admit(&held.token, AdmitCallAlias::new("get").arg("key", "k"))
            .is_ok());
        assert!(grants
            .admit(&held.token, AdmitCallAlias::new("get").arg("key", "j"))
            .is_err());
    }
    // Nobody serves until the application declares again, though the
    // declaration still says what it serves.
    assert!(d.apps.provider(STORAGE).is_none());
    d.broker
        .called_by(ReqCtx::default())
        .request(provided("proxy", PLUGINS, None), "r".into(), None)
        .await
        .unwrap()
        .expect("still a served kind");
    let (s, conn) = bind_on(&mut d, "proxy", &key).await;
    client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.apps.provider(STORAGE).unwrap().conn, Some(conn));
}

#[test]
fn declaration_rows_from_before_serving_still_load() {
    let old = br#"{"digest":"sha256:x","kinds":["a:b/c"],"opaque":[],"seq":3,"wit":""}"#;
    let row: Declared = serde_json::from_slice(old).expect("an old row loads");
    assert!(row.serve.is_empty());
    assert_eq!(row.typed(), vec!["a:b/c".to_string()]);
}

#[tokio::test]
async fn the_gate_refuses_grants_it_cannot_forward() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let decl = Declaration {
        opaque: vec![EVENT.into()],
        ..proxy_serving()
    };
    client::declare(&s, &decl).await.unwrap().unwrap();
    let opaque = client::request_for(
        &s,
        "p",
        &provided("proxy", EVENT, None),
        &scope("true"),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    let served = client::request_for(
        &s,
        "p",
        &provided("proxy", PLUGINS, None),
        &scope("true"),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    let native = d.grants.lock().unwrap().issue(
        CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "inference".into(),
        Duration::from_secs(60),
        anonymous_principal(),
    );
    let mut grants = d.grants.lock().unwrap();
    assert!(matches!(
        grants.provided_grant("no-such-token"),
        Err(Denied::NotAuthorized)
    ));
    assert!(matches!(
        grants.provided_grant(&native),
        Err(Denied::NotAuthorized)
    ));
    assert!(matches!(
        grants.provided_grant(&opaque.token),
        Err(Denied::Unsupported(_))
    ));
    assert!(grants.provided_grant(&served.token).is_ok());
    // Revoked: gone from the store, so refused like an unknown token.
    grants.revoke(&served.token);
    assert!(matches!(
        grants.provided_grant(&served.token),
        Err(Denied::Revoked | Denied::NotAuthorized)
    ));
}

// ------------------------------------------------------------------------------
// The host review's grant-store items (m49/6, m49/9)
// ------------------------------------------------------------------------------

/// m49/6. As found, the writer kept one "first failure since the last
/// flush" slot: `broker.revoke` never flushed, so its failed delete was
/// reported to nobody, and the next caller to flush (here a `release` that
/// wrote nothing at all) was told *its* change did not persist. Each
/// operation now hears its own writes and only those.
#[tokio::test]
async fn a_failed_write_is_reported_to_the_caller_that_made_it() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    db.close_for_test().await;
    // The bearer's revoke: its delete fails, and the handler hears it.
    // (`revoke` returns nothing on the wire, so the client is not waiting
    // for an answer; the invocation's error is logged at the daemon.)
    {
        use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let revoked = d
            .broker
            .called_by(ReqCtx::default())
            .revoke(held.token.clone())
            .await;
        assert!(
            revoked.is_err(),
            "the failed delete is reported: {revoked:?}"
        );
    }
    // A release of a token held by no one writes nothing, so nothing of
    // the revoke's failure is its to report.
    let released = client::release(&s, "no-such-token").await.unwrap();
    assert!(matches!(released, Ok(false)), "{released:?}");
    // The tray's revoke of a grant it issues now hears its own failure.
    let token = d
        .grants
        .lock()
        .unwrap()
        .issue_for(
            held.kind.clone(),
            EzScope::unrestricted(),
            String::new(),
            Duration::from_secs(60),
            Holder::application("proxy", None),
            vec![],
        )
        .expect("issued");
    assert!(
        crate::broker::revoke_and_unpair(&d.grants, &Pairings::shared(), &token)
            .await
            .is_err()
    );
}

/// m49/9. As found, a subject was any 1 to 128 bytes without control
/// characters, so bidi overrides and other format characters reached the
/// consent prompt, where `@ezco/\u{202e}stroh` reads as something else. A
/// subject is what a plugin id is: `[A-Za-z0-9@/_.:+-]{1,128}`.
#[tokio::test]
async fn a_subject_is_an_identifier_not_text() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let long = "a".repeat(129);
    for subject in [
        "@ezco/\u{202e}stroh",
        "@ezco/no\u{200b}shorts",
        "@ezco/no shorts",
        "@ezco/noshörts",
        "",
        long.as_str(),
    ] {
        let asked = client::request_for(&s, subject, &kv_want("proxy"), &scope("true"), "r")
            .await
            .unwrap();
        assert!(
            matches!(&asked, Err(Denied::Unsupported(why)) if why.contains("subject")),
            "{subject:?}: {asked:?}"
        );
    }
    for subject in [
        "@ezco/noshorts",
        "test/adversarial",
        "a.b_c:d+e-f",
        &"a".repeat(128),
    ] {
        assert!(
            client::request_for(&s, subject, &kv_want("proxy"), &scope("true"), "r")
                .await
                .unwrap()
                .is_ok(),
            "{subject:?}"
        );
    }
    assert!(valid_subject("@ezco/\u{202e}stroh").is_err());
}

/// Host review of provided, item 1: depth was capped, breadth was not, and a
/// named type was re-walked at every use. `record r{i} { a: r{i-1}, b:
/// r{i-1} }` is a few bytes per level and doubles the walk each time: 32
/// levels walked 2^32 nodes at `declare`, on a tokio worker. A signature is
/// now refused past a node budget.
#[tokio::test]
async fn a_type_that_expands_exponentially_is_refused_at_declare() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let mut wit = String::from("package proxy:host@0.1.0;\ninterface wide {\n");
    wit.push_str("  record r0 { a: u8, b: u8 }\n");
    for i in 1..=16 {
        wit.push_str(&format!(
            "  record r{i} {{ a: r{}, b: r{} }}\n",
            i - 1,
            i - 1
        ));
    }
    wit.push_str("  f: func(grant: string, x: r16) -> result<_, string>;\n}\n");
    let decl = serving(&wit, &[("proxy:host/wide@0.1.0", false)]);
    let started = std::time::Instant::now();
    let r = client::declare(&s, &decl).await.unwrap();
    refused_because(r, "nodes").expect("refused for its size");
    assert!(started.elapsed() < std::time::Duration::from_secs(1));
}

/// Host review of provided, item 10: an application serves the namespace
/// equal to its name, so a name is a namespace claim. `icanhaz` (the
/// daemon's own interfaces), `wasi` and `ezco` were registrable.
#[test]
fn the_daemons_and_its_standards_namespaces_are_not_application_names() {
    for name in ["icanhaz", "wasi", "ezco"] {
        assert!(
            crate::applications::valid_name(name).is_err(),
            "`{name}` is reserved"
        );
    }
}

/// Host review of provided, item 11: a pin is shown at consent beside the
/// application and the kind, so it is an identifier like a subject: a bidi
/// override or a zero-width character made one plugin's id read as
/// another's.
#[tokio::test]
async fn a_pin_is_an_identifier_not_text() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .expect("declared");
    for pin in ["@ezco/\u{202e}stroh", "@ezco/no\u{200b}shorts", "a b"] {
        let r = d
            .broker
            .called_by(ReqCtx::default())
            .request_scoped(
                provided("proxy", STORAGE, Some(pin)),
                scope("true"),
                "r".into(),
                None,
            )
            .await
            .unwrap();
        assert!(r.is_err(), "{pin:?} is refused as a pin: {r:?}");
    }
    let ok = d
        .broker
        .called_by(ReqCtx::default())
        .request_scoped(
            provided("proxy", STORAGE, Some("@ezco/noshorts")),
            scope("true"),
            "r".into(),
            None,
        )
        .await
        .unwrap();
    assert!(ok.is_ok(), "{ok:?}");
}

/// Host review of provided, item 7: the decoder binds a case's name for
/// every value of it, so a 200 KB case name turned each one-byte
/// discriminant of a list into 200 KB. Names in a served interface are short.
#[tokio::test]
async fn a_served_interface_has_short_names() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    let long = "c".repeat(200);
    let wit = format!(
        "package proxy:names@0.1.0;\ninterface names {{\n  enum e {{ {long} }}\n  \
         f: func(grant: string, x: list<e>) -> result<_, string>;\n}}\n"
    );
    let r = client::declare(&s, &serving(&wit, &[("proxy:names/names@0.1.0", false)]))
        .await
        .unwrap();
    refused_because(r, "a name longer than").expect("refused");
}

/// A peer's handshake for `name` under `key`, on an iroh context whose
/// channel names the peer and this daemon, run through the handler: the
/// result of `prove`.
async fn prove_as_peer(d: &Daemon, name: &str, key: &ezcap::Keypair) -> Result<(), Denied> {
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let channel = icanhaz_client::session::Channel::iroh(&key.public(), &d.identity());
    let cx = ReqCtx {
        conn: Some(crate::next_connection()),
        channel: Some(channel.clone()),
        peer: Some(key.public()),
        remote: true,
        ..Default::default()
    };
    let nonce_a = [8u8; NONCE_LEN];
    let hello = d
        .apps
        .called_by(cx.clone())
        .hello(name.to_string(), Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()?;
    let proof = key.sign_message(
        PROVE_DOMAIN,
        &[
            name.as_bytes(),
            hello.nonce.as_ref(),
            &nonce_a,
            channel.as_bytes(),
        ],
    );
    d.apps
        .called_by(cx)
        .prove(Bytes::copy_from_slice(&proof))
        .await
        .unwrap()
}

/// Host review of the iroh stream, item 2. As found, an application known
/// locally (given at start, or registered over a socket) could bind over
/// iroh from anywhere with a copy of its key: proxy's `0600` key file
/// was a network credential. Remote binding is now opt-in per application,
/// default no.
#[tokio::test]
async fn a_copy_of_a_local_applications_key_cannot_bind_over_iroh() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", key.public()).unwrap();
    assert!(matches!(
        prove_as_peer(&d, "proxy", &key).await,
        Err(Denied::NotAuthorized)
    ));
    // Registered over a socket: local-only too.
    let (_s, registered) = d.app("notes").await;
    assert!(matches!(
        prove_as_peer(&d, "notes", &registered).await,
        Err(Denied::NotAuthorized)
    ));
}

/// Item 2, the opt-in: an application configured `,remote`, or allowed at
/// the tray, binds over iroh; one turned back to local-only does not (on
/// its next handshake).
#[tokio::test]
async fn an_application_allowed_to_bind_remotely_does() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure_remote("proxy", key.public()).unwrap();
    prove_as_peer(&d, "proxy", &key)
        .await
        .expect("marked remote: binds");
    assert!(
        d.apps.set_remote("proxy", false).await.is_err(),
        "a configured application's setting is its configuration's"
    );
    let (_s, notes) = d.app("notes").await;
    d.apps.set_remote("notes", true).await.expect("allowed");
    prove_as_peer(&d, "notes", &notes)
        .await
        .expect("allowed: binds");
    d.apps.set_remote("notes", false).await.expect("forbidden");
    assert!(matches!(
        prove_as_peer(&d, "notes", &notes).await,
        Err(Denied::NotAuthorized)
    ));
    assert!(d.apps.list().iter().any(|a| a.name == "proxy" && a.remote));
}

/// Item 2: registered over iroh (by a peer the human approved as a host),
/// the application may bind over iroh, and the prompt said so; a remote
/// session's own requests are labelled remote.
#[tokio::test]
async fn an_application_registered_over_iroh_binds_and_its_prompts_say_remote() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let pending = crate::approve::PendingConsent::with_notifier(|_| {});
    let hosts = crate::broker::Hosts::shared();
    let key = ezcap::Keypair::generate().unwrap();
    hosts
        .lock()
        .unwrap()
        .add(&crate::broker::peer_principal(&key.public()).id);
    let grants = GrantStore::shared();
    let sessions = AppSessions::new();
    let broker = BrokerProvider::new(
        grants.clone(),
        Consent::Surface(pending.clone()),
        Pairings::shared(),
    )
    .with_hosts(hosts);
    let apps = Applications::new(broker.clone(), sessions.clone());
    let d = Daemon {
        sessions,
        broker,
        apps,
        grants,
        tasks: Vec::new(),
    };
    // The human approves whatever comes, and the test reads what it saw.
    let seen = Arc::new(Mutex::new(Vec::new()));
    let human = tokio::spawn({
        let pending = pending.clone();
        let seen = Arc::clone(&seen);
        async move {
            loop {
                if let Some(req) = pending.list().pop() {
                    seen.lock()
                        .unwrap()
                        .push((req.requester.clone(), req.summary.clone()));
                    pending.resolve(
                        &req.id,
                        Some(crate::approve::Approval {
                            grant: None,
                            narrowing: None,
                            via: vec![],
                            remember: false,
                            ttl_secs: 60,
                        }),
                    );
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    });
    let peer_cx = || ReqCtx {
        conn: Some(crate::next_connection()),
        channel: Some(icanhaz_client::session::Channel::iroh(
            &key.public(),
            &d.identity(),
        )),
        peer: Some(key.public()),
        remote: true,
        ..Default::default()
    };
    let registered = d
        .apps
        .called_by(peer_cx())
        .register(
            "remoteapp".to_string(),
            key.public().to_string(),
            "from afar".to_string(),
            Bytes::from_static(&[3; NONCE_LEN]),
        )
        .await
        .unwrap();
    assert!(registered.is_ok(), "{registered:?}");
    assert!(
        seen.lock().unwrap()[0].1.contains("another machine"),
        "the prompt says remote: {:?}",
        seen.lock().unwrap()
    );
    prove_as_peer(&d, "remoteapp", &key)
        .await
        .expect("registered over iroh: binds");

    // A bound remote session's own request: the prompt names it remote.
    let cx = peer_cx();
    let nonce_a = [8u8; NONCE_LEN];
    let hello = d
        .apps
        .called_by(cx.clone())
        .hello("remoteapp".to_string(), Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()
        .unwrap();
    let proof = key.sign_message(
        PROVE_DOMAIN,
        &[
            b"remoteapp",
            hello.nonce.as_ref(),
            &nonce_a,
            cx.channel.as_deref().unwrap().as_bytes(),
        ],
    );
    d.apps
        .called_by(cx.clone())
        .prove(Bytes::copy_from_slice(&proof))
        .await
        .unwrap()
        .expect("bound");
    let bound = ReqCtx {
        app: Some("remoteapp".to_string()),
        ..cx
    };
    let _ = d
        .broker
        .called_by(bound)
        .request(
            CapabilityKind::Terminal(crate::broker::TerminalRequest {
                shell: None,
                jailed: false,
            }),
            "a shell".to_string(),
            None,
        )
        .await
        .unwrap();
    assert!(
        seen.lock()
            .unwrap()
            .iter()
            .any(|(who, _)| who == "remoteapp (remote)"),
        "{:?}",
        seen.lock().unwrap()
    );
    human.abort();
}

/// Host review of the iroh stream, item 3: the hosts' review list is
/// bounded, so `register` from a stream of fresh keys cannot grow it without
/// end, nor bury the entries already there.
#[test]
fn the_hosts_review_list_is_bounded() {
    let hosts = crate::broker::Hosts::shared();
    let mut hosts = hosts.lock().unwrap();
    hosts.record_seen("https://first.example", "terminal");
    for i in 0..10_000 {
        hosts.record_seen(&format!("peer-{i}"), "registering an application");
    }
    let unknown = hosts.list_unknown();
    assert!(
        unknown.len() <= crate::broker::MAX_SEEN_HOSTS,
        "{}",
        unknown.len()
    );
    assert!(unknown.iter().any(|(o, _)| o == "https://first.example"));
}

/// Host review of the iroh stream, item 6: a peer's `hello` does not tell a
/// registered name from an unknown one. As found, `hello("proxy")` was
/// answered (signed) for any peer and `hello("nobody")` refused, which named
/// every registered application to anyone on the network.
#[tokio::test]
async fn a_peers_hello_does_not_enumerate_names() {
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let d = Daemon::new(Consent::AutoApprove);
    let owner = ezcap::Keypair::generate().unwrap();
    d.apps.configure_remote("proxy", owner.public()).unwrap();
    let stranger = ezcap::Keypair::generate().unwrap();
    let hello = |name: &'static str, key: ezcap::PublicKey| {
        let cx = ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(icanhaz_client::session::Channel::iroh(&key, &d.identity())),
            peer: Some(key),
            remote: true,
            ..Default::default()
        };
        let apps = d.apps.clone();
        async move {
            apps.called_by(cx)
                .hello(name.to_string(), Bytes::from_static(&[1; NONCE_LEN]))
                .await
                .unwrap()
        }
    };
    let known = hello("proxy", stranger.public()).await;
    let unknown = hello("nobody", stranger.public()).await;
    assert!(
        matches!(known, Err(Denied::NotAuthorized))
            && matches!(unknown, Err(Denied::NotAuthorized)),
        "the same refusal for both: {known:?} / {unknown:?}"
    );
    // The application's own key is answered.
    assert!(hello("proxy", owner.public()).await.is_ok());
}

/// Host review 25, finding 9: nor does a stranger's on a socket (another
/// machine, another account on this one). As found, `hello("proxy")` was
/// answered and `hello("nobody")` refused, which named every registered
/// application to anyone who could reach the port. Both are answered
/// alike now, and `prove` fails for the unknown name as for a wrong key.
/// This user's own program is still told a name is not known.
#[tokio::test]
async fn a_strangers_hello_does_not_enumerate_names() {
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let d = Daemon::new(Consent::AutoApprove);
    let owner = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", owner.public()).unwrap();
    let caller = |remote: bool| ReqCtx {
        conn: Some(crate::next_connection()),
        channel: Some("tcp:127.0.0.1:40000>127.0.0.1:7777".to_string()),
        remote,
        ..Default::default()
    };
    let hello = |cx: ReqCtx, name: &'static str| {
        let apps = d.apps.clone();
        async move {
            apps.called_by(cx)
                .hello(name.to_string(), Bytes::from_static(&[1; NONCE_LEN]))
                .await
                .unwrap()
        }
    };
    let known = hello(caller(true), "proxy").await;
    let stranger = caller(true);
    let unknown = hello(stranger.clone(), "nobody").await;
    assert!(
        known.is_ok() && unknown.is_ok(),
        "a stranger can tell a registered name from the answer: {known:?} / {unknown:?}"
    );
    // The unknown name leads nowhere: `prove` on that socket is refused.
    let proved = d
        .apps
        .called_by(stranger)
        .prove(Bytes::from_static(&[0; 64]))
        .await
        .unwrap();
    assert!(matches!(proved, Err(Denied::NotAuthorized)), "{proved:?}");
    // This user's own program: told the name is not known.
    assert!(matches!(
        hello(caller(false), "nobody").await,
        Err(Denied::NotAuthorized)
    ));
    assert!(hello(caller(false), "proxy").await.is_ok());
}

/// Host review of the iroh stream, item 7: a peer's `register` passes the
/// host gate on the peer's own key, session or not. As found it gated on
/// the context's principal, which for a peer with a bound session is the
/// application (never gated), so a remote session registered more names and
/// raised prompts at will.
#[tokio::test]
async fn a_remote_session_does_not_skip_the_host_gate_to_register() {
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    // Consent `deny`: a prompt would answer `user-rejected`.
    let mut d = Daemon::new(Consent::AutoDeny);
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure_remote("proxy", key.public()).unwrap();
    prove_as_peer(&d, "proxy", &key).await.expect("bound");
    let cx = ReqCtx {
        conn: Some(crate::next_connection()),
        channel: Some(icanhaz_client::session::Channel::iroh(
            &key.public(),
            &d.identity(),
        )),
        peer: Some(key.public()),
        app: Some("proxy".to_string()),
        remote: true,
        ..Default::default()
    };
    let more = d
        .apps
        .called_by(cx)
        .register(
            "another".to_string(),
            key.public().to_string(),
            "more".to_string(),
            Bytes::from_static(&[2; NONCE_LEN]),
        )
        .await
        .unwrap();
    assert!(
        matches!(more, Err(Denied::NotAuthorized)),
        "refused at the gate, no prompt: {more:?}"
    );
    let _ = &mut d;
}

/// The host's review of the plugin's side, 9: a kind path is shown in the
/// tray beside the application, so it is an identifier by the subject's
/// character set (`[A-Za-z0-9@/_.:+-]`, which every WIT path needs and no
/// more), never text a bidi override or a zero-width character could make
/// read as another's.
#[test]
fn a_kind_path_is_an_identifier() {
    for ok in [
        "proxy:plugin/capabilities.local-storage-client",
        "proxy:plugin/capabilities.handle-event.inbound-content",
        "example:greeter/greeter@0.1.0.hello",
    ] {
        assert!(valid_kind_path(ok), "{ok}");
    }
    for bad in [
        "proxy:plugin/capabilities.\u{202e}tneilc-egarots",
        "proxy:plugin/capabilities.local\u{200b}-storage-client",
        "proxy:plugin/capabilities.local storage",
        "",
    ] {
        assert!(!valid_kind_path(bad), "{bad:?}");
    }
}

/// proxy review of provided, item 1: a provider withdraws a pin (a
/// plugin removed) and every grant of its `provided` kinds pinned to it
/// goes, whoever holds it. Another application cannot do it to these
/// grants, and nothing else is touched: other pins, other applications'
/// kinds, grants of other kinds.
#[tokio::test]
async fn revoke_pinned_withdraws_a_providers_pin_and_nothing_else() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("proxy").await;
    client::declare(&s, &proxy_serving())
        .await
        .unwrap()
        .unwrap();
    let (beta, _) = d.app("beta").await;
    client::declare(&beta, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let ask = |kind: CapabilityKind| {
        let broker = d.broker.clone();
        async move {
            broker
                .called_by(ReqCtx::default())
                .request(kind, "r".into(), None)
                .await
                .unwrap()
                .expect("granted")
                .token
        }
    };
    // Another program's grants: pinned to `p` (the plugin going), and to
    // `q`; beta's own kind pinned to `p`.
    let outside_p = ask(provided("proxy", STORAGE, Some("p"))).await;
    let outside_p_get = ask(provided("proxy", &format!("{STORAGE}.get"), Some("p"))).await;
    let outside_q = ask(provided("proxy", STORAGE, Some("q"))).await;
    let unpinned = ask(provided("proxy", PLUGINS, None)).await;
    let mut betas_want = kv_want("beta");
    if let CapabilityKind::Provided(p) = &mut betas_want {
        p.pinned = Some("p".into());
    }
    let betas = client::request_for(&beta, "p", &betas_want, &scope("true"), "r")
        .await
        .unwrap()
        .unwrap()
        .token;
    let store = Arc::clone(&d.grants);
    let live = |t: &str| {
        let grants = store.lock().unwrap();
        grants.provided_grant(t).is_ok() || grants.held_grant(t).is_some()
    };

    // beta names proxy's pin: its own kinds only, so nothing of
    // proxy's goes; its own grant pinned to `p` does.
    assert!(matches!(
        client::revoke_pinned(&beta, "p").await.unwrap(),
        Ok(1)
    ));
    assert!(!live(&betas));
    assert!(live(&outside_p) && live(&outside_p_get));
    // A local program with no session cannot call it at all.
    let stranger = d.local().await;
    assert!(client::revoke_pinned(&stranger, "p")
        .await
        .unwrap()
        .is_err());
    assert!(live(&outside_p));

    // proxy withdraws `p`: both of the other program's grants pinned
    // to it go; `q` and the unpinned one stay.
    assert!(matches!(
        client::revoke_pinned(&s, "p").await.unwrap(),
        Ok(2)
    ));
    assert!(!live(&outside_p) && !live(&outside_p_get));
    assert!(live(&outside_q) && live(&unpinned));
    assert!(matches!(
        client::revoke_pinned(&s, "p").await.unwrap(),
        Ok(0)
    ));
}

/// The maintainer's decision on owned daemons (m70): under
/// `auto-for:<owner>` the install is the consent, so the proved owner's
/// `request-for` of what a plugin manifest can lead to (`inference`, and
/// the shipped annotate component lent the owner's inference grant) is
/// approved as asked. Nothing else changes: the same wants from an
/// anonymous local caller or another application are refused, and so is
/// the owner's `request-for` of any other native kind.
#[tokio::test]
async fn an_owned_daemon_approves_what_its_owners_plugins_can_ask_and_nothing_else() {
    let mut d = Daemon::new(Consent::AutoApproveFor("proxy".into()));
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", key.public()).unwrap();
    let (owner, _) = bind_on(&mut d, "proxy", &key).await;
    let inference = CapabilityKind::Inference(InferenceRequest { models: vec![] });
    let budget = scope("state.tokens < 30000");
    let model = client::request_for(&owner, "p", &inference, &budget, "a model")
        .await
        .unwrap()
        .expect("the owner's request-for of inference is approved");
    assert_eq!(model.scope.allow, budget.allow, "the scope as asked");
    let annotate = |provides: &str| {
        CapabilityKind::Component(ComponentRequest {
            provides: provides.into(),
            provider: None,
            delegated: vec![model.token.clone()],
            source: None,
        })
    };
    client::request_for(
        &owner,
        "p",
        &annotate(icanhaz_client::ANNOTATE_INTERFACE),
        &scope("true"),
        "labels",
    )
    .await
    .unwrap()
    .expect("the annotator, lent the owner's inference grant, is approved");
    // Another component interface: not what a manifest can ask.
    assert!(matches!(
        client::request_for(
            &owner,
            "p",
            &annotate("example:greeter/greeter@0.1.0"),
            &scope("true"),
            "r"
        )
        .await
        .unwrap(),
        Err(Denied::NotAuthorized)
    ));
    // Every other native kind stays refused, the owner included.
    for kind in [
        CapabilityKind::Process(crate::broker::ProcessRequest {
            image: "sh".into(),
            args: vec![],
            guest_chooses_argv: false,
        }),
        CapabilityKind::Terminal(crate::broker::TerminalRequest {
            shell: None,
            jailed: false,
        }),
    ] {
        let refused = client::request_for(&owner, "p", &kind, &scope("true"), "r")
            .await
            .unwrap();
        assert!(refused.is_err(), "{kind:?}: {refused:?}");
    }
    // Inference from an anonymous local caller on the socket: refused.
    let local = d.local().await;
    let anonymous = broker_client::request(&local, &inference, "r", None)
        .await
        .unwrap();
    assert!(
        matches!(anonymous, Err(Denied::NotAuthorized)),
        "{anonymous:?}"
    );
    // From another application the daemon knows: refused.
    let beta = ezcap::Keypair::generate().unwrap();
    d.apps.configure("beta", beta.public()).unwrap();
    let (other, _) = bind_on(&mut d, "beta", &beta).await;
    let beta = client::request_for(&other, "q", &inference, &budget, "r")
        .await
        .unwrap();
    assert!(beta.is_err(), "{beta:?}");
}

/// The operator's decision (m70, b): under `auto-for:<owner>`, a
/// `configuration` request (read or write, any of the daemon's own
/// declarations) from the operator's connection, the daemon's own `0600`
/// Unix socket from its own uid (`ReqCtx::is_operator`, decided at accept by
/// `serve::Locality`), is approved: whoever holds the operator's access may
/// configure, as the tray's human could. From anyone else it is refused: an
/// application session (the owner's included: a plugin host is not the
/// operator), an anonymous loopback (`ws://`) caller, an iroh peer.
#[tokio::test]
async fn an_owned_daemon_lets_its_operator_configure_and_nobody_else() {
    use crate::broker::ConfigurationRequest;
    let mut d = Daemon::new(Consent::AutoApproveFor("proxy".into()));
    let want = |capability: &str, write: bool| {
        CapabilityKind::Configuration(ConfigurationRequest {
            capability: capability.into(),
            write,
        })
    };
    let operator = d
        .socket_with(ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(CHANNEL.to_string()),
            operator: true,
            ..Default::default()
        })
        .await;
    for (capability, write) in [("annotate", true), ("inference", true), ("annotate", false)] {
        let granted =
            broker_client::request(&operator, &want(capability, write), "configure", None)
                .await
                .unwrap();
        assert!(granted.is_ok(), "{capability} write={write}: {granted:?}");
    }
    // A loopback caller (`ws://`, or the socket from another uid): refused.
    let loopback = d.local().await;
    let refused = broker_client::request(&loopback, &want("annotate", true), "r", None)
        .await
        .unwrap();
    assert!(matches!(refused, Err(Denied::NotAuthorized)), "{refused:?}");
    // An iroh peer: refused.
    let peer = d
        .socket_with(ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(CHANNEL.to_string()),
            peer: Some(ezcap::Keypair::generate().unwrap().public()),
            ..Default::default()
        })
        .await;
    let refused = broker_client::request(&peer, &want("annotate", true), "r", None)
        .await
        .unwrap();
    assert!(refused.is_err(), "{refused:?}");
    // The owner's application session, even on the operator's socket:
    // refused, by `broker.request` and by `request-for`.
    let key = ezcap::Keypair::generate().unwrap();
    d.apps.configure("proxy", key.public()).unwrap();
    let conn = crate::next_connection();
    let owner = d
        .socket_with(ReqCtx {
            conn: Some(conn),
            channel: Some(CHANNEL.to_string()),
            operator: true,
            ..Default::default()
        })
        .await;
    session(&owner, "proxy", &key, &d.identity(), CHANNEL)
        .await
        .expect("session");
    let refused = broker_client::request(&owner, &want("annotate", true), "r", None)
        .await
        .unwrap();
    assert!(refused.is_err(), "the owner's session: {refused:?}");
    let refused = client::request_for(&owner, "p", &want("annotate", true), &scope("true"), "r")
        .await
        .unwrap();
    assert!(refused.is_err(), "the owner's request-for: {refused:?}");
}

// ------------------------------------------------------------------------------
// Keys: SLH-DSA, and moving to a new one
// ------------------------------------------------------------------------------

fn slh_dsa() -> icanhaz_client::ApplicationKeypair {
    icanhaz_client::ApplicationKeypair::generate(icanhaz_client::Algorithm::SlhDsaSha2_128f)
        .expect("an SLH-DSA key")
}

/// `rekey` on `socket` (bound as `name` under `old`), signed by `new` over
/// `channel`: what an application moving to `new` sends.
async fn rekey_with(
    d: &Daemon,
    socket: &Socket,
    name: &str,
    old: &ApplicationKey,
    new: &icanhaz_client::ApplicationKeypair,
    channel: &str,
) -> Result<(), Denied> {
    let parts = rekey_parts(name, old, &new.public(), &d.identity(), channel);
    let parts: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    let signature = new.sign_message(REKEY_DOMAIN, &parts).expect("signed");
    client::rekey(
        socket,
        &new.public().to_string(),
        &Bytes::copy_from_slice(&signature),
    )
    .await
    .expect("wrpc")
}

#[tokio::test]
async fn an_slh_dsa_key_registers_and_binds_but_not_over_iroh() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let key = slh_dsa();
    let socket = d.local().await;
    let nonce = [5u8; NONCE_LEN];
    let reply = client::register(
        &socket,
        "proxy",
        &key.public().to_string(),
        "test",
        &Bytes::copy_from_slice(&nonce),
    )
    .await
    .expect("wrpc")
    .expect("registered");
    verify_registration("proxy", key.public(), &nonce, &reply, &d.identity())
        .expect("a signed reply");
    session(&socket, "proxy", &key, &d.identity(), CHANNEL)
        .await
        .expect("an SLH-DSA key proves");
    assert!(client::held(&socket).await.unwrap().is_ok());
    let listed = d.apps.list();
    assert_eq!(listed[0].fingerprint, key.public().fingerprint());

    // Another SLH-DSA key for the name: `prove` is refused.
    let other = d.local().await;
    let err = session(&other, "proxy", &slh_dsa(), &d.identity(), CHANNEL)
        .await
        .expect_err("another key");
    assert!(format!("{err:#}").contains("prove"), "{err:#}");

    // Over iroh a key is a node key: an SLH-DSA one registers nobody, and
    // cannot be configured to bind there.
    let peer = d
        .socket_with(ReqCtx {
            conn: Some(crate::next_connection()),
            channel: Some(CHANNEL.to_string()),
            peer: Some(ezcap::Keypair::generate().unwrap().public()),
            remote: true,
            ..Default::default()
        })
        .await;
    let refused = client::register(
        &peer,
        "notes",
        &slh_dsa().public().to_string(),
        "r",
        &Bytes::copy_from_slice(&nonce),
    )
    .await
    .unwrap();
    assert!(
        matches!(refused, Err(Denied::Unsupported(_))),
        "{refused:?}"
    );
    assert!(d
        .apps
        .configure_remote("notes", slh_dsa().public())
        .is_err());
}

#[tokio::test]
async fn an_application_moves_to_a_new_key_with_everything_it_holds() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, old) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();

    let new = slh_dsa();
    let old_key = ApplicationKey::from(old.public());
    rekey_with(&d, &s, "proxy", &old_key, &new, CHANNEL)
        .await
        .expect("moved");
    // Again, as after a lost reply: nothing to do.
    rekey_with(&d, &s, "proxy", &new.public(), &new, CHANNEL)
        .await
        .expect("idempotent");
    assert_eq!(d.apps.list()[0].fingerprint, new.public().fingerprint());

    // The socket stays bound (the registration is the same one) and holds
    // what it held.
    let grants = client::held(&s).await.unwrap().unwrap().grants;
    assert_eq!(grants.len(), 1);
    assert_eq!(grants[0].token, held.token);
    // A new socket proves the new key, and the old one no longer.
    let fresh = d.local().await;
    let err = session(&fresh, "proxy", &old, &d.identity(), CHANNEL)
        .await
        .expect_err("the old key");
    assert!(format!("{err:#}").contains("prove"), "{err:#}");
    let fresh = d.local().await;
    session(&fresh, "proxy", &new, &d.identity(), CHANNEL)
        .await
        .expect("the new key proves");
    let grants = client::held(&fresh).await.unwrap().unwrap().grants;
    assert_eq!(grants.len(), 1);
    // Its declarations went with it: a request against them still builds.
    assert!(
        client::request_for(&fresh, "q", &kv_want("proxy"), &scope("true"), "r")
            .await
            .unwrap()
            .is_ok()
    );
}

#[tokio::test]
async fn rekey_is_refused_unbound_unsigned_for_another_socket_configured_or_over_iroh() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, old) = d.app("proxy").await;
    let old_key = ApplicationKey::from(old.public());
    let new = slh_dsa();

    // No session on the socket.
    let unbound = d.local().await;
    assert!(matches!(
        rekey_with(&d, &unbound, "proxy", &old_key, &new, CHANNEL).await,
        Err(Denied::NotAuthorized)
    ));
    // Signed by another key than the one named.
    let parts = rekey_parts("proxy", &old_key, &new.public(), &d.identity(), CHANNEL);
    let parts: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    let forged = slh_dsa().sign_message(REKEY_DOMAIN, &parts).unwrap();
    let refused = client::rekey(&s, &new.public().to_string(), &Bytes::from(forged))
        .await
        .unwrap();
    assert!(matches!(refused, Err(Denied::NotAuthorized)), "{refused:?}");
    // Signed for another socket.
    assert!(matches!(
        rekey_with(&d, &s, "proxy", &old_key, &new, "another-socket").await,
        Err(Denied::NotAuthorized)
    ));
    // Signed as if it moved from another key.
    let stranger = ApplicationKey::from(ezcap::Keypair::generate().unwrap().public());
    assert!(matches!(
        rekey_with(&d, &s, "proxy", &stranger, &new, CHANNEL).await,
        Err(Denied::NotAuthorized)
    ));
    // Not text a key reads from.
    let refused = client::rekey(&s, "ed448:abc", &Bytes::from_static(b"x"))
        .await
        .unwrap();
    assert!(
        matches!(refused, Err(Denied::Unsupported(_))),
        "{refused:?}"
    );
    // Nothing moved.
    assert_eq!(d.apps.list()[0].fingerprint, old_key.fingerprint());

    // A configured application's key is its configuration's.
    let configured = ezcap::Keypair::generate().unwrap();
    d.apps.configure("notes", configured.public()).unwrap();
    let c = d.local().await;
    session(&c, "notes", &configured, &d.identity(), CHANNEL)
        .await
        .expect("session");
    match rekey_with(&d, &c, "notes", &configured.public().into(), &new, CHANNEL).await {
        Err(Denied::Unsupported(why)) => assert!(why.contains("succeeds:"), "{why}"),
        other => panic!("a configured application moved: {other:?}"),
    }

    // Over iroh an application's key is its node key: bound there, it
    // cannot move to another.
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let remote = ezcap::Keypair::generate().unwrap();
    d.apps.configure_remote("edge", remote.public()).unwrap();
    let channel = icanhaz_client::session::Channel::iroh(&remote.public(), &d.identity());
    let cx = ReqCtx {
        conn: Some(crate::next_connection()),
        channel: Some(channel.clone()),
        peer: Some(remote.public()),
        remote: true,
        ..Default::default()
    };
    let nonce_a = [8u8; NONCE_LEN];
    let hello = d
        .apps
        .called_by(cx.clone())
        .hello("edge".to_string(), Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()
        .expect("hello");
    let proof = remote.sign_message(
        PROVE_DOMAIN,
        &[b"edge", hello.nonce.as_ref(), &nonce_a, channel.as_bytes()],
    );
    d.apps
        .called_by(cx.clone())
        .prove(Bytes::copy_from_slice(&proof))
        .await
        .unwrap()
        .expect("bound over iroh");
    let moving = ezcap::Keypair::generate().unwrap();
    let parts = rekey_parts(
        "edge",
        &remote.public().into(),
        &moving.public().into(),
        &d.identity(),
        &channel,
    );
    let parts: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    let signature = moving.sign_message(REKEY_DOMAIN, &parts);
    // What the serve says of every call on a bound connection.
    let bound = ReqCtx {
        app: Some("edge".into()),
        ..cx
    };
    let refused = d
        .apps
        .called_by(bound)
        .rekey(
            moving.public().to_string(),
            Bytes::copy_from_slice(&signature),
        )
        .await
        .unwrap();
    assert!(
        matches!(refused, Err(Denied::Unsupported(_))),
        "{refused:?}"
    );
}

#[tokio::test]
async fn a_moved_key_is_the_one_a_restart_knows() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();

    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let (s, old) = d.app("proxy").await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let new = slh_dsa();
    rekey_with(&d, &s, "proxy", &old.public().into(), &new, CHANNEL)
        .await
        .expect("moved");
    drop(d);

    let mut d = start(&db, &identity, &[], Consent::AutoDeny).await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_ok());
    let s = d.local().await;
    assert!(session(&s, "proxy", &old, &d.identity(), CHANNEL)
        .await
        .is_err());
    let s = d.local().await;
    session(&s, "proxy", &new, &d.identity(), CHANNEL)
        .await
        .expect("the new key, after a restart");
    assert_eq!(client::held(&s).await.unwrap().unwrap().grants.len(), 1);
}

/// A daemon started with `(name, key, succeeds)`, in `start`'s order.
async fn start_succeeding(
    db: &crate::store::Store,
    identity: &ezcap::Keypair,
    name: &str,
    key: ApplicationKey,
    succeeds: Option<ApplicationKey>,
) -> Daemon {
    let d = Daemon::new(Consent::AutoDeny);
    d.grants.lock().unwrap().set_identity(identity.clone());
    d.apps
        .configure_application(name, key, false, succeeds)
        .expect("configured");
    d.apps.restore(db).await;
    GrantStore::restore(&d.grants, db).await;
    d.apps.settle().await.expect("settled");
    d
}

#[tokio::test]
async fn a_configured_key_that_succeeds_the_last_keeps_what_it_held() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();
    let old = ezcap::Keypair::generate().unwrap();

    // Configured with an Ed25519 key, holding a grant…
    let mut d = start(
        &db,
        &identity,
        &[("proxy", old.public())],
        Consent::AutoApprove,
    )
    .await;
    let s = bind(&mut d, "proxy", &old).await;
    client::declare(&s, &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, "p", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    drop(d);

    // …then with an SLH-DSA key that succeeds it: the same application.
    let new = slh_dsa();
    let mut d = start_succeeding(
        &db,
        &identity,
        "proxy",
        new.public(),
        Some(old.public().into()),
    )
    .await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_ok());
    let s = d.local().await;
    session(&s, "proxy", &new, &d.identity(), CHANNEL)
        .await
        .expect("the new key");
    assert_eq!(client::held(&s).await.unwrap().unwrap().grants.len(), 1);
    // Its declarations went on: a request is put to consent (which this
    // daemon denies), not refused for an undeclared kind.
    let asked = client::request_for(&s, "q", &kv_want("proxy"), &scope("true"), "r")
        .await
        .unwrap();
    assert!(!matches!(asked, Err(Denied::Unsupported(_))), "{asked:?}");
    assert!(!db
        .state_list("broker", "appdecl:")
        .await
        .unwrap()
        .is_empty());
    drop(d);

    // Started the same way again (the configuration still names the old
    // key): the stored key is the new one, so nothing changes.
    let d = start_succeeding(
        &db,
        &identity,
        "proxy",
        new.public(),
        Some(old.public().into()),
    )
    .await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_ok());
    drop(d);

    // A key that succeeds some other key, not the stored one: a removal of
    // the old registration, as for any changed key.
    let third = slh_dsa();
    let d = start_succeeding(
        &db,
        &identity,
        "proxy",
        third.public(),
        Some(old.public().into()),
    )
    .await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_err());
}

// Several current declarations per application (W2).
#[path = "applications_worlds_tests.rs"]
mod worlds;
