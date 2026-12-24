// SPDX-License-Identifier: AGPL-3.0-only
//! The peer path end to end: wRPC over iroh, the remote endpoint id as the
//! caller's identity, and a certificate bound to a peer key redeemed only by
//! that peer.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use icanhaz_client::remote::OnConnection as Client;
use iroh::endpoint::presets::Minimal;
use iroh::Endpoint;

use crate::broker::bindings::ezco::ezcap::types::Scope as ScopeWire;
use crate::broker::bindings::icanhaz::nocap::types::Denied;
use crate::broker::client::Audience;
use crate::broker::{
    client, BrokerProvider, CapabilityKind, Consent, GrantStore, Pairings, ProcessRequest,
};
use crate::component_serve::{Handles, Routers};
use crate::iroh::{accept_iroh, IROH_ALPN};
use crate::serve::Daemon;

/// The broker alone over iroh.
async fn serve_iroh(endpoint: Endpoint, provider: BrokerProvider) -> anyhow::Result<()> {
    let daemon = Daemon::of(
        crate::broker::services(provider),
        Routers::new(Handles::new()),
        None,
    );
    accept_iroh(endpoint, daemon, crate::AppSessions::new()).await;
    Ok(())
}

fn unrestricted() -> ScopeWire {
    ScopeWire {
        when: "true".to_string(),
        allow: "true".to_string(),
    }
}

fn ezkey(id: iroh::EndpointId) -> ezcap::PublicKey {
    ezcap::PublicKey::from_bytes(*id.as_bytes())
}

async fn peer(server: &iroh::EndpointAddr) -> (Endpoint, Client) {
    let ep = Endpoint::builder(Minimal).bind().await.expect("bind peer");
    let conn = ep
        .connect(server.clone(), IROH_ALPN)
        .await
        .expect("connect to the broker over iroh");
    (ep, Client(conn))
}

#[tokio::test]
async fn iroh_peer_redeems_a_certificate_bound_to_its_key() {
    tokio::time::timeout(Duration::from_secs(60), async {
        // The broker's key is the iroh endpoint's key: issuer == locator.
        let key = ezcap::Keypair::generate().expect("key");
        let store: Arc<Mutex<GrantStore>> = GrantStore::shared();
        store.lock().unwrap().set_identity(key.clone());
        let provider = BrokerProvider::new(store.clone(), Consent::AutoApprove, Pairings::shared());
        let server_ep = Endpoint::builder(Minimal)
            .secret_key(iroh::SecretKey::from_bytes(&key.to_bytes()))
            .alpns(vec![IROH_ALPN.to_vec()])
            .bind()
            .await
            .expect("bind broker endpoint");
        let server_addr = server_ep.addr();
        assert_eq!(ezkey(server_ep.id()), key.public());
        let server = tokio::spawn(serve_iroh(server_ep, provider));

        let (alice_ep, alice) = peer(&server_addr).await;
        let (bob_ep, bob) = peer(&server_addr).await;

        // The broker names itself by the same key the handshake proved.
        assert_eq!(
            client::identity(&alice).await.expect("identity"),
            key.public().to_string()
        );

        // Alice is granted (auto consent) as the peer the transport identified.
        let want = CapabilityKind::Process(ProcessRequest {
            image: "echo".to_string(),
            args: vec![],
            guest_chooses_argv: true,
        });
        let token = client::request_scoped(&alice, &want, &unrestricted(), "share", None)
            .await
            .expect("invoke")
            .expect("granted")
            .token;
        let mine = client::granted(&alice).await.expect("granted list");
        assert!(
            mine.iter()
                .any(|g| g.holder.id == ezkey(alice_ep.id()).to_string()),
            "{mine:?}"
        );

        // A certificate for Bob's key: Alice cannot redeem it, Bob can.
        let cert = client::certify(
            &alice,
            &token,
            &Audience::Peer(ezkey(bob_ep.id()).to_string()),
            60,
            &ScopeWire {
                when: "true".to_string(),
                allow: "size(call.args.args) < 2".to_string(),
            },
        )
        .await
        .expect("invoke")
        .expect("certified");
        let refused = client::redeem(&alice, &cert).await.expect("invoke");
        assert!(matches!(refused, Err(Denied::NotAuthorized)), "{refused:?}");
        let redeemed = client::redeem(&bob, &cert)
            .await
            .expect("invoke")
            .expect("redeemed");
        // Bob holds a grant narrowed by the chain, in his own name.
        let bobs = client::granted(&bob).await.expect("granted list");
        assert!(
            bobs.iter()
                .any(|g| g.holder.id == ezkey(bob_ep.id()).to_string()
                    && g.summary.contains("allow:")),
            "{bobs:?}"
        );
        let ok = crate::broker::AdmitCall::new("spawn").arg("args", vec!["x".to_string()]);
        assert!(store.lock().unwrap().admit(&redeemed.token, ok).is_ok());
        let two = crate::broker::AdmitCall::new("spawn")
            .arg("args", vec!["x".to_string(), "y".to_string()]);
        let outcome = store.lock().unwrap().admit(&redeemed.token, two);
        assert!(matches!(outcome, Err(Denied::OutOfScope(_))), "{outcome:?}");

        server.abort();
        drop((alice_ep, bob_ep));
    })
    .await
    .expect("test timed out");
}

/// The server's direct address on loopback (IPv4).
fn loopback_of(ep: &Endpoint) -> std::net::SocketAddr {
    let port = ep
        .addr()
        .ip_addrs()
        .find(|a| a.is_ipv4())
        .expect("an IPv4 address")
        .port();
    std::net::SocketAddr::from(([127, 0, 0, 1], port))
}

/// Host review of the iroh stream, item 1. As found, the accept loop awaited
/// each QUIC handshake before taking the next connection, so one host that
/// sends its ClientHello and then goes silent (here: a UDP relay that passes
/// the client's packets to the daemon and drops every answer) held every
/// later connection for the handshake's idle timeout. Now each handshake
/// runs on its own, bounded, and an honest peer connects at once.
#[tokio::test]
async fn a_peer_silent_mid_handshake_does_not_hold_up_others() {
    let key = ezcap::Keypair::generate().expect("key");
    let store: Arc<Mutex<GrantStore>> = GrantStore::shared();
    store.lock().unwrap().set_identity(key.clone());
    let provider = BrokerProvider::new(store, Consent::AutoApprove, Pairings::shared());
    let server_ep = Endpoint::builder(Minimal)
        .secret_key(iroh::SecretKey::from_bytes(&key.to_bytes()))
        .alpns(vec![IROH_ALPN.to_vec()])
        .bind()
        .await
        .expect("bind broker endpoint");
    let server_id = server_ep.id();
    let server_udp = loopback_of(&server_ep);
    let server = tokio::spawn(serve_iroh(server_ep, provider));

    // The silent host: a one-way relay in front of the daemon.
    let relay = tokio::net::UdpSocket::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let relay_addr = relay.local_addr().expect("addr");
    let upstream = tokio::net::UdpSocket::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let one_way = tokio::spawn(async move {
        let mut up = vec![0u8; 65_536];
        let mut down = vec![0u8; 65_536];
        loop {
            tokio::select! {
                Ok((n, _from)) = relay.recv_from(&mut up) => {
                    let _ = upstream.send_to(&up[..n], server_udp).await;
                }
                // The daemon's answers are read and dropped.
                Ok(_) = upstream.recv_from(&mut down) => {}
            }
        }
    });
    let silent_ep = Endpoint::builder(Minimal).bind().await.expect("bind");
    let silent = tokio::spawn(async move {
        let addr = iroh::EndpointAddr::from_parts(server_id, [iroh::TransportAddr::Ip(relay_addr)]);
        let _ = silent_ep.connect(addr, IROH_ALPN).await;
    });
    // Let the silent handshake reach the daemon first.
    tokio::time::sleep(Duration::from_millis(500)).await;

    let honest = Endpoint::builder(Minimal).bind().await.expect("bind");
    let addr = iroh::EndpointAddr::from_parts(server_id, [iroh::TransportAddr::Ip(server_udp)]);
    let conn = tokio::time::timeout(Duration::from_secs(3), honest.connect(addr, IROH_ALPN))
        .await
        .expect("connected within 3 s despite the silent host")
        .expect("connected");
    let identity = client::identity(&Client(conn)).await.expect("answered");
    assert_eq!(identity, key.public().to_string());
    silent.abort();
    one_way.abort();
    server.abort();
}

/// A broker served over iroh on loopback, for the bound tests.
async fn served_broker() -> (
    iroh::EndpointAddr,
    tokio::task::JoinHandle<anyhow::Result<()>>,
) {
    let key = ezcap::Keypair::generate().expect("key");
    let store: Arc<Mutex<GrantStore>> = GrantStore::shared();
    store.lock().unwrap().set_identity(key.clone());
    let provider = BrokerProvider::new(store, Consent::AutoApprove, Pairings::shared());
    let ep = crate::iroh::bind_endpoint(&key, None)
        .await
        .expect("bind broker endpoint");
    let addr = iroh::EndpointAddr::from_parts(ep.id(), [iroh::TransportAddr::Ip(loopback_of(&ep))]);
    (addr, tokio::spawn(serve_iroh(ep, provider)))
}

/// Host review of the iroh stream, item 3: one peer may hold at most
/// `MAX_CONNECTIONS_PER_PEER` connections; past that a new one is closed
/// at once.
#[tokio::test]
async fn one_peer_holds_a_bounded_number_of_connections() {
    let (addr, server) = served_broker().await;
    let ep = Endpoint::builder(Minimal).bind().await.expect("bind");
    let mut held = Vec::new();
    for _ in 0..crate::iroh::MAX_CONNECTIONS_PER_PEER {
        let conn = ep.connect(addr.clone(), IROH_ALPN).await.expect("connect");
        client::identity(&Client(conn.clone()))
            .await
            .expect("served");
        held.push(conn);
    }
    let extra = ep
        .connect(addr.clone(), IROH_ALPN)
        .await
        .expect("handshake");
    let served = tokio::time::timeout(Duration::from_secs(5), client::identity(&Client(extra)))
        .await
        .expect("answered or closed promptly");
    assert!(served.is_err(), "the connection past the cap is closed");
    server.abort();
}

/// Item 3: before a session binds, a connection may open only a few
/// streams at once; the next waits on QUIC's flow control.
#[tokio::test]
async fn streams_before_a_session_are_few() {
    let (addr, server) = served_broker().await;
    let ep = Endpoint::builder(Minimal).bind().await.expect("bind");
    let conn = ep.connect(addr, IROH_ALPN).await.expect("connect");
    let mut open = Vec::new();
    for _ in 0..crate::iroh::STREAMS_BEFORE_SESSION {
        // Opened and left silent: each holds its slot.
        let (mut tx, rx) = conn.open_bi().await.expect("a stream");
        tx.write_all(&[0]).await.expect("write");
        open.push((tx, rx));
    }
    let next = tokio::time::timeout(Duration::from_millis(800), async {
        let (mut tx, _rx) = conn.open_bi().await.expect("a stream");
        tx.write_all(&[0]).await
    })
    .await;
    assert!(next.is_err(), "the stream past the bound waits");
    server.abort();
}

/// Host review of the iroh stream, item 4: binding the daemon's endpoint,
/// or an application's, must not ask the router to open a port. As found, iroh's port mapper
/// was on, and `bind` started a mapping task (UPnP, PCP, NAT-PMP). No
/// network is needed to see it: the port mapper's own events are recorded
/// while the endpoint binds and runs a moment.
#[tokio::test]
async fn binding_the_endpoint_asks_no_router_for_a_port() {
    use tracing_subscriber::layer::SubscriberExt as _;
    #[derive(Clone, Default)]
    struct Targets(Arc<Mutex<Vec<String>>>);
    impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Targets {
        fn on_event(
            &self,
            event: &tracing::Event<'_>,
            _: tracing_subscriber::layer::Context<'_, S>,
        ) {
            self.0
                .lock()
                .unwrap()
                .push(event.metadata().target().to_string());
        }
        fn on_new_span(
            &self,
            attrs: &tracing::span::Attributes<'_>,
            _: &tracing::span::Id,
            _: tracing_subscriber::layer::Context<'_, S>,
        ) {
            self.0
                .lock()
                .unwrap()
                .push(attrs.metadata().target().to_string());
        }
    }
    let targets = Targets::default();
    let subscriber = tracing_subscriber::registry()
        .with(targets.clone())
        .with(tracing_subscriber::filter::LevelFilter::TRACE);
    let _guard = tracing::subscriber::set_default(subscriber);
    // Else a line another test's thread reaches first is never seen here
    // (`an_unusable_reply_is_logged_bounded_at_debug` says why).
    let _second = tracing::Dispatch::new(tracing_subscriber::registry());
    let key = ezcap::Keypair::generate().expect("key");
    let ep = crate::iroh::bind_endpoint(&key, None).await.expect("bind");
    // An application's endpoint, the same.
    let app = icanhaz_client::remote::bind_endpoint(&key, None)
        .await
        .expect("bind");
    tokio::time::sleep(Duration::from_secs(2)).await;
    drop((ep, app));
    let seen = targets.0.lock().unwrap().clone();
    let mapped: Vec<&String> = seen
        .iter()
        .filter(|t| t.starts_with("portmapper"))
        .collect();
    assert!(
        mapped.is_empty(),
        "the port mapper ran: {} events, e.g. {:?}",
        mapped.len(),
        mapped.first()
    );
}

/// Item 5: an application's endpoint admits no stream its daemon opens
/// towards it (it accepts none): a hostile daemon cannot park streams there.
#[tokio::test]
async fn an_application_endpoint_admits_no_daemon_opened_stream() {
    let server = Endpoint::builder(Minimal)
        .alpns(vec![IROH_ALPN.to_vec()])
        .bind()
        .await
        .expect("bind");
    let addr = iroh::EndpointAddr::from_parts(
        server.id(),
        [iroh::TransportAddr::Ip(loopback_of(&server))],
    );
    let key = ezcap::Keypair::generate().expect("key");
    let app = icanhaz_client::remote::bind_endpoint(&key, None)
        .await
        .expect("bind");
    let dial = tokio::spawn(async move {
        let conn = app.connect(addr, IROH_ALPN).await.expect("connect");
        tokio::time::sleep(Duration::from_secs(3)).await;
        drop(conn);
    });
    let conn = server
        .accept()
        .await
        .expect("incoming")
        .await
        .expect("connected");
    let opened = tokio::time::timeout(Duration::from_millis(800), async {
        let (mut tx, _rx) = conn.open_bi().await.expect("a stream");
        tx.write_all(&[0]).await
    })
    .await;
    assert!(
        opened.is_err(),
        "the daemon's stream waits: the client admits none"
    );
    dial.abort();
}
