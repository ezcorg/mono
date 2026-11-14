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
type Socket = wrpc_transport::tcp::Client<std::net::SocketAddr>;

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
        let socket = wrpc_transport::tcp::Client::from(addr);
        for _ in 0..200 {
            if broker_client::identity(&socket, ()).await.is_ok() {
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
            (),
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
        verify_registration(name, &key.public(), &nonce, &reply, &self.identity())
            .expect("a signed reply");
        session(&socket, (), name, &key, &self.identity(), CHANNEL)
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
    let (bound, key) = d.app("witmproxy").await;
    assert!(client::held(&bound, ()).await.unwrap().is_ok());

    // The client refuses a daemon that is not the one it pinned (a squatter
    // has the public key, not the private one), and binds nothing.
    let squatted = d.local().await;
    let other = ezcap::Keypair::generate().unwrap().public();
    let err = session(&squatted, (), "witmproxy", &key, &other, CHANNEL)
        .await
        .expect_err("a daemon with another key");
    assert!(format!("{err:#}").contains("pinned"), "{err:#}");
    assert!(matches!(
        client::held(&squatted, ()).await.unwrap(),
        Err(Denied::NotAuthorized)
    ));

    // The wrong application key: `prove` is refused and nothing binds.
    let impostor = d.local().await;
    let wrong = ezcap::Keypair::generate().unwrap();
    let err = session(&impostor, (), "witmproxy", &wrong, &d.identity(), CHANNEL)
        .await
        .expect_err("a wrong application key");
    assert!(format!("{err:#}").contains("prove"), "{err:#}");
    assert!(client::held(&impostor, ()).await.unwrap().is_err());

    // A replayed `prove`: the nonce answered once already.
    let socket = d.local().await;
    let nonce_a = [7u8; NONCE_LEN];
    let hello = client::hello(&socket, (), "witmproxy", &Bytes::copy_from_slice(&nonce_a))
        .await
        .unwrap()
        .unwrap();
    let sig = key.sign_message(
        PROVE_DOMAIN,
        &[
            b"witmproxy",
            hello.nonce.as_ref(),
            &nonce_a,
            CHANNEL.as_bytes(),
        ],
    );
    let sig = Bytes::copy_from_slice(&sig);
    assert!(client::prove(&socket, (), &sig).await.unwrap().is_ok());
    // No `hello` pending any more: `revoked`, "say hello again".
    assert!(matches!(
        client::prove(&socket, (), &sig).await.unwrap(),
        Err(Denied::Revoked)
    ));
    // And on another connection, after its own `hello`, the old signature
    // is over the wrong nonce.
    let other_socket = d.local().await;
    client::hello(
        &other_socket,
        (),
        "witmproxy",
        &Bytes::copy_from_slice(&nonce_a),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(matches!(
        client::prove(&other_socket, (), &sig).await.unwrap(),
        Err(Denied::NotAuthorized)
    ));
    assert!(client::held(&other_socket, ()).await.unwrap().is_err());

    // A nonce of the wrong size, and a name nobody registered.
    assert!(
        client::hello(&socket, (), "witmproxy", &Bytes::from_static(b"short"))
            .await
            .unwrap()
            .is_err()
    );
    assert!(matches!(
        client::hello(&socket, (), "nobody", &Bytes::copy_from_slice(&nonce_a))
            .await
            .unwrap(),
        Err(Denied::NotAuthorized)
    ));
}

#[tokio::test]
async fn a_page_a_peer_or_a_connectionless_context_never_binds() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_bound, key) = d.app("witmproxy").await;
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
                client::hello(&socket, (), "witmproxy", &Bytes::copy_from_slice(&[1; 32]))
                    .await
                    .unwrap(),
                Err(Denied::NotAuthorized)
            ),
            "hello from {label}"
        );
        assert!(
            session(&socket, (), "witmproxy", &key, &d.identity(), CHANNEL)
                .await
                .is_err(),
            "session from {label}"
        );
        assert!(client::held(&socket, ()).await.unwrap().is_err());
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
            client::register(&socket, (), "pagey", &k, "x", &nonce())
                .await
                .unwrap(),
            Err(Denied::NotAuthorized)
        ));
    }
}

#[tokio::test]
async fn every_call_past_the_handshake_needs_a_session() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (bound, _) = d.app("witmproxy").await;
    let token = client::request_for(&bound, (), "s", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap();
    // Nothing declared yet: refused, but past the session check.
    assert!(matches!(token, Err(Denied::Unsupported(_))));
    client::declare(&bound, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&bound, (), "s", &kv_want("witmproxy"), &scope("true"), "r")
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
        assert!(na!(client::declare(&s, (), &declaration(STORE_WIT))
            .await
            .unwrap()));
        assert!(na!(client::request_for(
            &s,
            (),
            "s",
            &kv_want("witmproxy"),
            &scope("true"),
            "r"
        )
        .await
        .unwrap()));
        assert!(na!(client::restrict(&s, (), &held.token, &scope("false"))
            .await
            .unwrap()));
        assert!(na!(client::release(&s, (), &held.token).await.unwrap()));
        assert!(na!(client::release_subject(&s, (), "s").await.unwrap()));
        assert!(na!(client::held(&s, ()).await.unwrap()));
        assert!(na!(client::changes(&s, (), None, 0).await.unwrap()));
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
    let (_s, key) = d.app("witmproxy").await;
    human.await.expect("the human answered");
    let socket = d.local().await;
    let public = key.public().to_string();
    let again = quickly(client::register(
        &socket,
        (),
        "witmproxy",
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
            (),
            "witmproxy",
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
    d.apps.configure("witmproxy", owner.public()).unwrap();
    let stranger = ezcap::Keypair::generate().unwrap();
    let register = |socket: Socket, key: ezcap::PublicKey| async move {
        client::register(
            &socket,
            (),
            "witmproxy",
            &key.to_string(),
            "i am witmproxy",
            &nonce(),
        )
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
    let err = session(&socket, (), "witmproxy", &stranger, &d.identity(), CHANNEL)
        .await
        .expect_err("the stranger's key is not the configured one");
    assert!(format!("{err:#}").contains("prove"), "{err:#}");
    assert!(client::held(&socket, ()).await.unwrap().is_err());
    // After the owner bound its own socket: still refused.
    let owned = bind(&mut d, "witmproxy", &owner).await;
    assert!(client::held(&owned, ()).await.unwrap().is_ok());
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
        "witm:proxy",
        "a/b",
        "",
        too_long.as_str(),
        "café",
    ] {
        assert!(
            matches!(
                client::register(&socket, (), name, &key, "x", &nonce())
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
        client::register(&socket, (), "not-a-key", "garbage", "x", &nonce())
            .await
            .unwrap()
            .is_err()
    );
}

#[tokio::test]
async fn removing_an_application_revokes_what_it_holds_and_forgets_it() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.apps.list().len(), 1);
    assert_eq!(d.apps.list()[0].grants, 1);
    assert!(d.apps.remove("witmproxy").await.expect("in memory"));
    assert!(d.grants.lock().unwrap().held_grant(&held.token).is_none());
    assert!(d.apps.list().is_empty());
    // The session that was bound acts as no one now.
    assert!(client::held(&s, ()).await.unwrap().is_err());
    // The next registrant of the name inherits nothing, declarations
    // included.
    let (s2, _) = d.app("witmproxy").await;
    assert!(client::held(&s2, ())
        .await
        .unwrap()
        .unwrap()
        .grants
        .is_empty());
    assert!(matches!(
        client::request_for(&s2, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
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
    let (s, key) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(
        &s,
        (),
        "p",
        &kv_want("witmproxy"),
        &scope(r#"call.args.key.startsWith("seen/")"#),
        "r",
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(held.expires_in_secs, None);
    let narrowed = client::restrict(&s, (), &held.token, &scope("size(call.args.key) < 9"))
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
    assert_eq!(names, vec!["witmproxy".to_string()]);
    let s = d.local().await;
    session(&s, (), "witmproxy", &key, &d.identity(), CHANNEL)
        .await
        .expect("the stored key still proves");
    let restored = client::held(&s, ()).await.unwrap().unwrap().grants;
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
    let (s, _) = d.app("witmproxy").await;
    let big = Declaration {
        wit: Bytes::from(vec![0u8; MAX_DECLARATION_BYTES + 1]),
        ..declaration(STORE_WIT)
    };
    assert!(matches!(
        client::declare(&s, (), &big).await.unwrap(),
        Err(Denied::Unsupported(_))
    ));
    let many = Declaration {
        opaque: (0..MAX_DECLARED_KINDS)
            .map(|i| format!("x:y/z.k{i}"))
            .collect(),
        ..declaration(STORE_WIT)
    };
    assert!(matches!(
        client::declare(&s, (), &many).await.unwrap(),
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
        client::declare(&s, (), &serving).await.unwrap(),
        Err(Denied::Unsupported(_))
    ));
    let not_wit = Declaration {
        wit: Bytes::from_static(b"not wasm"),
        ..declaration(STORE_WIT)
    };
    assert!(client::declare(&s, (), &not_wit).await.unwrap().is_err());

    let d1 = client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    assert!(d1.starts_with("sha256:"));
    assert_eq!(
        client::declare(&s, (), &declaration(STORE_WIT))
            .await
            .unwrap()
            .unwrap(),
        d1,
        "the same bytes are the same declaration"
    );
    let old = client::request_for(
        &s,
        (),
        "p",
        &kv_want("witmproxy"),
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
        client::request_for(
            &s,
            (),
            "p",
            &kv_want("witmproxy"),
            &scope("call.args.ttl > 0"),
            "r"
        )
        .await
        .unwrap(),
        Err(Denied::InvalidScope(_))
    ));

    // Changed WIT is a new declaration; the old grant keeps admitting under
    // the old one, the new one under the new.
    let d2 = client::declare(&s, (), &declaration(STORE_WIT_2))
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
        (),
        "p",
        &kv_want("witmproxy"),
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
    assert!(client::release(&s, (), &old.token).await.unwrap().unwrap());
    d.apps.prune("witmproxy").await;
    assert!(!d
        .grants
        .lock()
        .unwrap()
        .has_environment(&provided_env_key("witmproxy", &d1, KV)));
    assert!(d
        .grants
        .lock()
        .unwrap()
        .has_environment(&provided_env_key("witmproxy", &d2, KV)));

    // Opaque kinds take closed clauses only, and the daemon admits nothing
    // on them.
    let event = CapabilityKind::Provided(ProvidedRequest {
        kind: EVENT.into(),
        app: "witmproxy".into(),
        pinned: None,
        declaration: None,
    });
    let when = ScopeWire {
        when: r#"request.host == "youtube.com""#.into(),
        allow: "true".into(),
    };
    let opaque = client::request_for(&s, (), "p", &event, &when, "r")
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
    assert!(client::request_for(&s, (), "p", &event, &escape, "r")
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
            client::request_for(&s, (), "p", &event, &comment, "r")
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
            client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope(allow), "r")
                .await
                .unwrap()
                .is_err(),
            "typed `{allow}`"
        );
        assert!(
            client::restrict(
                &s,
                (),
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
    client::declare(&a, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    client::declare(&b, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let alphas = client::request_for(&a, (), "p", &kv_want("alpha"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    // `local`'s grant, and a web origin's.
    let local = d.local().await;
    let locals = broker_client::request(
        &local,
        (),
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
        .request(
            page,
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
            client::restrict(&b, (), foreign, &scope("false"))
                .await
                .unwrap(),
            Err(Denied::NotAuthorized)
        ));
        assert!(matches!(
            client::release(&b, (), foreign).await.unwrap(),
            Ok(false)
        ));
        assert!(d.grants.lock().unwrap().inspect(foreign).is_ok());
    }
    assert!(matches!(
        client::release_subject(&b, (), "p").await.unwrap(),
        Ok(0)
    ));
    assert!(client::held(&b, ())
        .await
        .unwrap()
        .unwrap()
        .grants
        .is_empty());
    let start = client::changes(&b, (), None, 0).await.unwrap().unwrap();
    assert!(start.changes.is_empty());
    // beta's feed from the beginning shows none of alpha's changes.
    let from_zero = CursorWire {
        epoch: start.cursor.epoch.clone(),
        revision: 0,
    };
    let feed = client::changes(&b, (), Some(from_zero.clone()), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(feed.changes.is_empty(), "{:?}", feed.changes.len());
    // beta cannot ask for alpha's provided kinds.
    assert!(matches!(
        client::request_for(&b, (), "p", &kv_want("alpha"), &scope("true"), "r")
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
        (),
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
            client::request_for(&b, (), "p", &lend(token), &scope("true"), "r")
                .await
                .unwrap(),
            Err(Denied::Unsupported(_))
        ));
    }
    // Subjects are validated.
    for subject in ["", "a\nb"] {
        assert!(
            client::request_for(&b, (), subject, &kv_want("beta"), &scope("true"), "r")
                .await
                .unwrap()
                .is_err()
        );
    }
    // And `local`'s own listing holds none of the applications' grants.
    let listed = broker_client::granted(&local, ()).await.unwrap();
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    // `none`: the cursor, at once, even with a long wait asked for.
    let start = client::changes(&s, (), None, MAX_WAIT_MS)
        .await
        .unwrap()
        .unwrap();
    assert!(start.changes.is_empty() && !start.lost);

    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    // Churn by another principal does not show or move this feed.
    let local = d.local().await;
    let t = broker_client::request(
        &local,
        (),
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "r",
        None,
    )
    .await
    .unwrap()
    .unwrap()
    .token;
    broker_client::revoke(&local, (), &t).await.unwrap();

    let batch = client::changes(&s, (), Some(start.cursor.clone()), 0)
        .await
        .unwrap()
        .unwrap();
    assert!(!batch.lost);
    assert_eq!(batch.changes.len(), 1);
    assert_eq!(batch.changes[0].token, held.token);
    assert_eq!(batch.changes[0].revision, held.revision);
    assert!(matches!(&batch.changes[0].state, StateWire::Current(h) if h.token == held.token));
    // Resuming from where it ended: nothing.
    let again = client::changes(&s, (), Some(batch.cursor.clone()), 0)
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
        async move { client::changes(&s, (), Some(cursor.clone()), 20_000).await }
    });
    // Release only once the poll is waiting, so the wake path (not the
    // first look) is what delivers the change.
    in_flight
        .wait_for(|n| *n >= 1)
        .await
        .expect("the long-poll started waiting");
    assert!(client::release(&s, (), &held.token).await.unwrap().unwrap());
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
    let lost = client::changes(&s, (), Some(foreign.clone()), MAX_WAIT_MS)
        .await
        .unwrap()
        .unwrap();
    assert!(lost.lost && lost.changes.is_empty());
    let ahead = CursorWire {
        epoch: woke.cursor.epoch.clone(),
        revision: woke.cursor.revision + 100,
    };
    assert!(
        client::changes(&s, (), Some(ahead.clone()), 0)
            .await
            .unwrap()
            .unwrap()
            .lost
    );

    // A new process is a new epoch: the old cursor is lost there.
    let mut fresh = Daemon::new(Consent::AutoApprove);
    let (fs, _) = fresh.app("witmproxy").await;
    assert!(
        client::changes(&fs, (), Some(woke.cursor.clone()), 0)
            .await
            .unwrap()
            .unwrap()
            .lost
    );
}

#[tokio::test]
async fn restrict_release_and_release_subject_act_in_place() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let one = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let two = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let other = client::request_for(&s, (), "q", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let tightened = client::restrict(&s, (), &one.token, &scope(r#"call.args.key == "k""#))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(tightened.token, one.token, "restrict keeps the token");
    assert_eq!(tightened.scope.allow, r#"call.args.key == "k""#);
    // An unclosed clause is refused.
    assert!(
        client::restrict(&s, (), &one.token, &scope("true) || (true"))
            .await
            .unwrap()
            .is_err()
    );
    assert!(matches!(
        client::release_subject(&s, (), "p").await.unwrap(),
        Ok(2)
    ));
    let held = client::held(&s, ()).await.unwrap().unwrap().grants;
    let tokens: Vec<&str> = held.iter().map(|h| h.token.as_str()).collect();
    assert_eq!(tokens, vec![other.token.as_str()]);
    assert!(d.grants.lock().unwrap().held_grant(&two.token).is_none());
    assert!(matches!(
        client::release(&s, (), &other.token).await.unwrap(),
        Ok(true)
    ));
    assert!(matches!(
        client::release(&s, (), &other.token).await.unwrap(),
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
    session(&s, (), name, key, &d.identity(), CHANNEL)
        .await
        .expect("session");
    s
}

#[tokio::test]
async fn a_session_is_bound_to_a_registration_not_a_name() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (old, _) = d.app("witmproxy").await;
    assert!(client::held(&old, ()).await.unwrap().is_ok());
    assert!(d.apps.remove("witmproxy").await.unwrap());
    // Registered again, with another key: the old socket is no one, even
    // though the name it proved is registered.
    let (fresh, _) = d.app("witmproxy").await;
    assert!(matches!(
        client::held(&old, ()).await.unwrap(),
        Err(Denied::NotAuthorized)
    ));
    assert!(client::held(&fresh, ()).await.unwrap().is_ok());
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
        &[("witmproxy", key.public())],
        Consent::AutoApprove,
    )
    .await;
    let s = bind(&mut d, "witmproxy", &key).await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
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
    let (s, _) = d.app("witmproxy").await;
    assert!(client::held(&s, ())
        .await
        .unwrap()
        .unwrap()
        .grants
        .is_empty());
}

#[tokio::test]
async fn a_configured_key_that_changed_inherits_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_db(&dir).await;
    let identity = ezcap::Keypair::generate().unwrap();

    // Registered through consent and persisted, with one key…
    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    drop(d);

    // …then configured with another: a removal of the old registration.
    let other = ezcap::Keypair::generate().unwrap();
    let mut d = start(
        &db,
        &identity,
        &[("witmproxy", other.public())],
        Consent::AutoDeny,
    )
    .await;
    assert!(d.grants.lock().unwrap().inspect(&held.token).is_err());
    let s = bind(&mut d, "witmproxy", &other).await;
    assert!(client::held(&s, ())
        .await
        .unwrap()
        .unwrap()
        .grants
        .is_empty());
    // Its declarations went too.
    assert!(matches!(
        client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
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
    held_up.apps.configure("witmproxy", key.public()).unwrap();
    let s = bind(&mut held_up, "witmproxy", &key).await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let request = tokio::spawn({
        let s = s.clone();
        async move { client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r").await }
    });
    asked.notified().await;
    assert!(held_up.apps.remove("witmproxy").await.unwrap());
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
        .tokens_held("witmproxy", None)
        .is_empty());
}

#[tokio::test]
async fn provided_kinds_come_only_through_request_for_and_with_the_daemons_digest() {
    use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
    // Any prompt would be refused as `user-rejected`; `unsupported` means
    // nobody was asked.
    let mut d = Daemon::new(Consent::AutoApprove);
    let (alpha, _) = d.app("alpha").await;
    let digest = client::declare(&alpha, (), &declaration(STORE_WIT))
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
            .request(cx, kv_want("alpha"), "r".into(), None)
            .await
            .unwrap();
        assert!(matches!(answer, Err(Denied::Unsupported(_))), "{label}");
    }
    // Over the wire too, from beta's session.
    assert!(matches!(
        broker_client::request(&beta, (), &kv_want("alpha"), "r", None)
            .await
            .unwrap(),
        Err(Denied::Unsupported(_))
    ));
    // A requester's digest is ignored: the reply names the daemon's.
    let mut bogus = kv_want("alpha");
    if let CapabilityKind::Provided(p) = &mut bogus {
        p.declaration = Some("sha256:not-mine".into());
    }
    let held = client::request_for(&alpha, (), "p", &bogus, &scope("true"), "r")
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    db.close_for_test().await;
    macro_rules! not_persisted {
        ($r:expr) => {
            matches!($r, Err(Denied::Unsupported(ref m)) if m.starts_with("could not persist"))
        };
    }
    let restricted = client::restrict(&s, (), &held.token, &scope(r#"call.args.key == "k""#))
        .await
        .unwrap();
    assert!(not_persisted!(restricted));
    let released = client::release(&s, (), &held.token).await.unwrap();
    assert!(not_persisted!(released));
    // The tray's paths and removal say so too.
    let grants = d.grants.clone();
    let token = grants.lock().unwrap().issue_for(
        held.kind.clone(),
        EzScope::unrestricted(),
        String::new(),
        Duration::from_secs(60),
        Holder::application("witmproxy", None),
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
            Holder::application("witmproxy", Some("q")),
            vec![],
        )
        .expect("issued");
    assert!(d.apps.remove("witmproxy").await.is_err());
}

use crate::broker::Holder;
use ezcap::Scope as EzScope;

#[tokio::test]
async fn removing_an_application_drops_its_change_log() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let start_cursor = client::changes(&s, (), None, 0)
        .await
        .unwrap()
        .unwrap()
        .cursor;
    client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    assert!(d.apps.remove("witmproxy").await.unwrap());
    let (s2, _) = d.app("witmproxy").await;
    let feed = client::changes(&s2, (), Some(start_cursor), 0)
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(
        &s,
        (),
        "p",
        &kv_want("witmproxy"),
        &scope("state.calls < 2"),
        "r",
    )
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
    let (a, b) = tokio::join!(
        client::declare(&s, (), &more),
        client::declare(&s, (), &more)
    );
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
    let (s, key) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let before = client::held(&s, ()).await.unwrap().unwrap().cursor;
    drop(d);

    let mut d = start(&db, &identity, &[], Consent::AutoApprove).await;
    let s = bind(&mut d, "witmproxy", &key).await;
    let after = client::held(&s, ()).await.unwrap().unwrap();
    assert_eq!(after.grants.len(), 1);
    assert_eq!(after.grants[0].revision, held.revision);
    assert!(after.cursor.revision >= before.revision);
    assert_ne!(after.cursor.epoch, before.epoch);
    let next = client::request_for(&s, (), "q", &kv_want("witmproxy"), &scope("true"), "r")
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let one = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let holdings = client::held(&s, ()).await.unwrap().unwrap();
    assert_eq!(holdings.cursor.revision, one.revision);
    // Following the feed from it replays nothing already held.
    let feed = client::changes(&s, (), Some(holdings.cursor.clone()), 0)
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
    let (s, _) = d.app("witmproxy").await;
    let start_cursor = client::changes(&s, (), None, 0)
        .await
        .unwrap()
        .unwrap()
        .cursor;
    let own = broker_client::request(
        &s,
        (),
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        "r",
        None,
    )
    .await
    .unwrap()
    .unwrap()
    .token;
    let holdings = client::held(&s, ()).await.unwrap().unwrap();
    assert!(holdings
        .grants
        .iter()
        .any(|h| h.token == own && h.subject.is_none()));
    let feed = client::changes(&s, (), Some(start_cursor), 0)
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
        &[b"witmproxy", &nonce_a, &nonce_d, CHANNEL.as_bytes()],
    );
    let hello = |signature: &[u8]| client::DaemonHello {
        nonce: Bytes::copy_from_slice(&nonce_d),
        identity: daemon.public().to_string(),
        signature: Bytes::copy_from_slice(signature),
    };
    assert_eq!(
        verify_hello(
            "witmproxy",
            &nonce_a,
            &hello(&good),
            &daemon.public(),
            CHANNEL
        )
        .unwrap(),
        nonce_d
    );
    let mut tampered = good;
    tampered[0] ^= 1;
    let err = verify_hello(
        "witmproxy",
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
        "witmproxy",
        &nonce_a,
        &hello(&good),
        &daemon.public(),
        "elsewhere"
    )
    .is_err());
    assert!(verify_hello(
        "witmproxy",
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let start_cursor = client::changes(&s, (), None, 0)
        .await
        .unwrap()
        .unwrap()
        .cursor;
    // The tray revokes the grant after it is issued and before the reply.
    let grants = d.grants.clone();
    *d.apps.hooks().after_issue.lock().unwrap() = Some(Box::new(move |token: &str| {
        assert!(grants.lock().unwrap().revoke(token));
    }));
    let reply = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    let feed = client::changes(&s, (), Some(start_cursor), 0)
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
    let (_, key) = d.app("witmproxy").await;
    let prove_for = |hello: &client::DaemonHello, nonce_a: &[u8; NONCE_LEN]| {
        Bytes::copy_from_slice(&key.sign_message(
            PROVE_DOMAIN,
            &[
                b"witmproxy",
                hello.nonce.as_ref(),
                nonce_a,
                CHANNEL.as_bytes(),
            ],
        ))
    };
    // A second `hello` replaces the first.
    let s = d.local().await;
    let (a1, a2) = ([1u8; NONCE_LEN], [2u8; NONCE_LEN]);
    let h1 = client::hello(&s, (), "witmproxy", &Bytes::copy_from_slice(&a1))
        .await
        .unwrap()
        .unwrap();
    let h2 = client::hello(&s, (), "witmproxy", &Bytes::copy_from_slice(&a2))
        .await
        .unwrap()
        .unwrap();
    assert!(client::prove(&s, (), &prove_for(&h1, &a1))
        .await
        .unwrap()
        .is_err());
    // The failed prove took the pending entry: hello again for the second.
    let h3 = client::hello(&s, (), "witmproxy", &Bytes::copy_from_slice(&a2))
        .await
        .unwrap()
        .unwrap();
    assert!(client::prove(&s, (), &prove_for(&h2, &a2))
        .await
        .unwrap()
        .is_err());
    let h4 = client::hello(&s, (), "witmproxy", &Bytes::copy_from_slice(&a2))
        .await
        .unwrap()
        .unwrap();
    assert!(client::prove(&s, (), &prove_for(&h4, &a2))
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
    let hc = client::hello(&closing, (), "witmproxy", &Bytes::copy_from_slice(&a1))
        .await
        .unwrap()
        .unwrap();
    d.sessions.forget(conn);
    assert!(client::prove(&closing, (), &prove_for(&hc, &a1))
        .await
        .unwrap()
        .is_err());
}

/// Review E4. As found, the pending-hello table was one table for every
/// transport, capped at 4,096: a local program on loopback TCP (or, once
/// peers may say `hello`, any remote peer) held every slot, and witmproxy's
/// `hello` on its private Unix socket got `quota`. Now every live
/// connection holds at most its own one entry, gone with the connection,
/// and there is no table-wide cap to fill.
#[tokio::test]
async fn a_flood_of_hellos_from_elsewhere_does_not_stop_one_on_the_unix_socket() {
    use bindings::exports::icanhaz::nocap::applications::Handler as _;
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_, key) = d.app("witmproxy").await;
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
                .hello(
                    cx,
                    "witmproxy".to_string(),
                    Bytes::from_static(&[1; NONCE_LEN]),
                )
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
        .hello(
            own.clone(),
            "witmproxy".to_string(),
            Bytes::copy_from_slice(&nonce_a),
        )
        .await
        .unwrap()
        .expect("answered, whatever else is in progress");
    let proof = key.sign_message(
        PROVE_DOMAIN,
        &[
            b"witmproxy",
            hello.nonce.as_ref(),
            &nonce_a,
            b"unix:/run/icanhaz/icanhazd.sock",
        ],
    );
    d.apps
        .prove(own, Bytes::copy_from_slice(&proof))
        .await
        .unwrap()
        .expect("bound");
}

#[tokio::test]
async fn an_expired_hello_is_a_transient_failure_not_another_key() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (_, key) = d.app("witmproxy").await;
    d.apps.set_pending_ttl(Duration::ZERO);
    let socket = d.local().await;
    let err = session(&socket, (), "witmproxy", &key, &d.identity(), CHANNEL)
        .await
        .expect_err("every hello expires at once");
    assert!(
        !icanhaz_client::session::is_refused(&err),
        "transient: {err:#}"
    );
    assert!(format!("{err:#}").contains("lost the handshake"), "{err:#}");
    // With time to answer, the same socket binds.
    d.apps.set_pending_ttl(Duration::from_secs(10));
    session(&socket, (), "witmproxy", &key, &d.identity(), CHANNEL)
        .await
        .expect("bound");
}

#[tokio::test]
async fn declarations_refuse_flips_duplicates_bad_paths_and_undeclared_kinds() {
    let mut d = Daemon::new(Consent::AutoApprove);
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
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
    assert!(unsupported(
        client::declare(&s, (), &flipped).await.unwrap()
    ));
    let flipped = Declaration {
        kinds: vec![KV.to_string(), EVENT.to_string()],
        opaque: vec![],
        ..declaration(STORE_WIT)
    };
    assert!(unsupported(
        client::declare(&s, (), &flipped).await.unwrap()
    ));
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
        assert!(unsupported(client::declare(&s, (), &dup).await.unwrap()));
    }
    // A kind path that is empty or carries a control character.
    for bad in ["", "example:store/x\n"] {
        let decl = Declaration {
            kinds: vec![],
            opaque: vec![bad.to_string()],
            ..declaration(STORE_WIT_2)
        };
        assert!(unsupported(client::declare(&s, (), &decl).await.unwrap()));
    }
    // A kind the current declaration does not name.
    let mut undeclared = kv_want("witmproxy");
    if let CapabilityKind::Provided(p) = &mut undeclared {
        p.kind = "example:store/capabilities.other".into();
    }
    assert!(matches!(
        client::request_for(&s, (), "p", &undeclared, &scope("true"), "r")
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
        .await
        .unwrap()
        .unwrap();
    let held = client::request_for(&s, (), "p", &kv_want("witmproxy"), &scope("true"), "r")
        .await
        .unwrap()
        .unwrap();
    db.close_for_test().await;
    // The bearer's revoke: its delete fails, and the handler hears it.
    // (`revoke` returns nothing on the wire, so the client is not waiting
    // for an answer; the invocation's error is logged at the daemon.)
    {
        use crate::broker::bindings::exports::icanhaz::nocap::broker::Handler as _;
        let revoked = d.broker.revoke(ReqCtx::default(), held.token.clone()).await;
        assert!(
            revoked.is_err(),
            "the failed delete is reported: {revoked:?}"
        );
    }
    // A release of a token held by no one writes nothing, so nothing of
    // the revoke's failure is its to report.
    let released = client::release(&s, (), "no-such-token").await.unwrap();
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
            Holder::application("witmproxy", None),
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
    let (s, _) = d.app("witmproxy").await;
    client::declare(&s, (), &declaration(STORE_WIT))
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
        let asked =
            client::request_for(&s, (), subject, &kv_want("witmproxy"), &scope("true"), "r")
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
            client::request_for(&s, (), subject, &kv_want("witmproxy"), &scope("true"), "r")
                .await
                .unwrap()
                .is_ok(),
            "{subject:?}"
        );
    }
    assert!(valid_subject("@ezco/\u{202e}stroh").is_err());
}
