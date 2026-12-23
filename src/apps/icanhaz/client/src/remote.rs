// SPDX-License-Identifier: AGPL-3.0-only
//! A daemon on another machine, over iroh (feature `iroh`).
//!
//! The maintainer's decision (`docs/agent-2026-11-13/modes.md`, "A remote
//! daemon, over iroh"): a remote daemon is reached over the iroh transport
//! the daemon already serves, authenticated and encrypted by QUIC. Its
//! **locator** (`iroh:<node id>[?addr=<ip:port>&…]`, what the daemon prints
//! and `broker.locator` returns) names it, and the node id in it *is* the
//! pin: dialling a node id succeeds only against the holder of that key, and
//! a daemon's node id is its broker identity. Nothing is learned on first
//! use.
//!
//! The application's endpoint uses its application key as its node key, so
//! the peer key QUIC proves to the daemon is the application's key. Every
//! connection runs the application handshake ([`Session`]) before anything
//! else is sent on it, with the channel `iroh:<application>><daemon>`
//! ([`Channel::iroh`]): both node ids QUIC proved on *that* connection, so
//! a proof made on another binds nobody.
//!
//! Each invocation is one QUIC bi-stream, not the
//! WebSocket mux: QUIC multiplexes streams itself, and resets them. Streams
//! the daemon opens towards the application (a capability the application
//! provides) are not served here yet; doing so is accepting bi-streams on
//! the connection this client opened and handing them to a
//! [`crate::ProvidedServer`], which the mux's `serving` does for sockets.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context as _;

use crate::dial::{dialled, invoke_by_dialling, BoxRx, BoxTx, Dial, Dialled};
use crate::session::{Channel, Session};

/// The ALPN icanhaz serves wRPC under on iroh.
pub const ALPN: &[u8] = b"icanhaz/0";

/// How long a connection may take to be made (QUIC's own handshake
/// timeout is far longer): past it the daemon is unreachable, and the call
/// fails as such well within a control call's deadline.
pub const CONNECT_DEADLINE: Duration = Duration::from_secs(3);

/// Parse a locator (`iroh:<identity>?addr=<ip:port>&addr=…`) into the
/// address to dial.
pub fn parse_locator(locator: &str) -> anyhow::Result<iroh::EndpointAddr> {
    let (key, addrs) = split_locator(locator).context("read the locator")?;
    let endpoint_id = iroh::EndpointId::from_bytes(key.as_bytes())
        .with_context(|| format!("locator `{locator}`: the identity is not a valid key"))?;
    Ok(iroh::EndpointAddr::from_parts(
        endpoint_id,
        addrs.into_iter().map(iroh::TransportAddr::Ip),
    ))
}

/// The identity (the node id, which is the pin) a locator names.
pub fn locator_identity(locator: &str) -> anyhow::Result<ezcap::PublicKey> {
    Ok(split_locator(locator).context("read the locator")?.0)
}

fn split_locator(locator: &str) -> anyhow::Result<(ezcap::PublicKey, Vec<std::net::SocketAddr>)> {
    let rest = locator
        .strip_prefix("iroh:")
        .with_context(|| format!("locator `{locator}` is not `iroh:…`"))?;
    let (id, query) = rest.split_once('?').unwrap_or((rest, ""));
    let key: ezcap::PublicKey = id
        .parse()
        .map_err(|e| anyhow::anyhow!("{e}"))
        .with_context(|| format!("locator `{locator}`: read the identity"))?;
    let mut addrs = Vec::new();
    for kv in query.split('&').filter(|kv| !kv.is_empty()) {
        let addr = kv
            .strip_prefix("addr=")
            .with_context(|| format!("locator `{locator}`: `{kv}` is not `addr=<ip:port>`"))?;
        addrs.push(
            addr.parse()
                .with_context(|| format!("locator `{locator}`: `{addr}` is not an ip:port"))?,
        );
    }
    Ok((key, addrs))
}

/// How often an idle connection is pinged, and how long the daemon may be
/// silent before the connection is dead: a daemon that went away without
/// closing (killed, a network gone) fails the calls on it within
/// [`IDLE_TIMEOUT`], as an unreachable daemon, not at a caller's deadline.
pub const KEEPALIVE: Duration = Duration::from_secs(1);
/// See [`KEEPALIVE`].
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(3);

/// What one stream (a call's results) may have in flight from the daemon.
pub const STREAM_WINDOW: u32 = 1 << 20;
/// What the daemon may have in flight towards this end, all streams.
pub const CONNECTION_WINDOW: u32 = 8 << 20;

/// After a dial failed, calls fail at once (unreachable) for this long
/// rather than each waiting out another dial: a daemon that went away is a
/// prompt error to every caller, as the socket transports make it.
pub const REDIAL_AFTER: Duration = Duration::from_secs(5);

/// The one way icanhaz builds an iroh endpoint, the daemon's and an
/// application's alike: the node key `keypair`, iroh's `Minimal` preset (no
/// relays, no address lookup: peers are dialled at the addresses their
/// locator names, and no third party learns of either end), and the port
/// mapper **off** (host review of the iroh stream, item 4: with it on,
/// `bind` asked the router, by UPnP, PCP and NAT-PMP, to open a public port
/// to this machine). Disabled in configuration rather than by building iroh
/// without its `portmapper` feature: any other crate in the build that depends
/// on iroh with default features would, by cargo's feature unification, turn
/// it back on. What remains on is iroh's net
/// report over relays, which with no relays configured does nothing.
/// `bind`: one address to bind (an interface, or a fixed port), else any.
pub fn endpoint_builder(
    keypair: &ezcap::Keypair,
    bind: Option<std::net::SocketAddr>,
) -> anyhow::Result<iroh::endpoint::Builder> {
    let mut builder = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
        .secret_key(iroh::SecretKey::from_bytes(&keypair.to_bytes()))
        .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled);
    if let Some(addr) = bind {
        builder = builder
            .clear_ip_transports()
            .bind_addr(addr)
            .map_err(|e| anyhow::anyhow!("{e}"))
            .with_context(|| format!("bind the iroh endpoint to {addr}"))?;
    }
    Ok(builder)
}

/// An iroh endpoint whose node key is `keypair` (an application's key), for
/// dialling daemons ([`endpoint_builder`]: no relays, no address lookup, no
/// port mapper), bound to `bind` when given.
pub async fn bind_endpoint(
    keypair: &ezcap::Keypair,
    bind: Option<std::net::SocketAddr>,
) -> anyhow::Result<iroh::Endpoint> {
    use iroh::endpoint::VarInt;
    // The daemon opens no streams towards an application here (a remote
    // application provides no interface yet), so none are admitted, and what
    // the daemon may have in flight towards this end is capped (host review
    // of the iroh stream, item 5: QUIC's defaults admitted 200 streams it
    // never accepts, and an unlimited connection window).
    let transport = iroh::endpoint::QuicTransportConfig::builder()
        .max_concurrent_bidi_streams(VarInt::from_u32(0))
        .max_concurrent_uni_streams(VarInt::from_u32(0))
        .stream_receive_window(VarInt::from_u32(STREAM_WINDOW))
        .receive_window(VarInt::from_u32(CONNECTION_WINDOW))
        .keep_alive_interval(KEEPALIVE)
        .max_idle_timeout(Some(
            IDLE_TIMEOUT
                .try_into()
                .map_err(|e| anyhow::anyhow!("{e:?}"))
                .context("express the idle timeout")?,
        ))
        .build();
    endpoint_builder(keypair, bind)
        .context("configure the iroh endpoint")?
        .transport_config(transport)
        .bind()
        .await
        .context("bind an iroh endpoint")
}

/// A daemon reached over iroh, connected on first use (and again after the
/// connection closed), every connection proving `session` first.
#[derive(Clone)]
pub struct IrohClient {
    inner: Arc<Inner>,
}

struct Inner {
    endpoint: iroh::Endpoint,
    locator: String,
    addr: iroh::EndpointAddr,
    daemon: ezcap::PublicKey,
    session: Option<Arc<Session>>,
    conn: tokio::sync::Mutex<Option<OnConnection>>,
    closed: AtomicBool,
    opened: AtomicU64,
    /// When the last dial failed, if it did and none succeeded since.
    failed_at: std::sync::Mutex<Option<std::time::Instant>>,
}

impl std::fmt::Debug for IrohClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("IrohClient")
            .field(&self.inner.locator)
            .finish()
    }
}

impl IrohClient {
    /// A client for the daemon at `locator`, dialled from `endpoint`, as
    /// `session`'s application on every connection (`None`: an anonymous
    /// peer, with a peer's rights only). The session's pin must be the
    /// locator's node id; the caller builds it so.
    pub fn new(
        endpoint: iroh::Endpoint,
        locator: &str,
        session: Option<Session>,
    ) -> anyhow::Result<Self> {
        let addr = parse_locator(locator).context("read the daemon's locator")?;
        let daemon = locator_identity(locator).context("read the daemon's locator")?;
        Ok(Self {
            inner: Arc::new(Inner {
                endpoint,
                locator: locator.to_string(),
                addr,
                daemon,
                session: session.map(Arc::new),
                conn: tokio::sync::Mutex::new(None),
                closed: AtomicBool::new(false),
                opened: AtomicU64::new(0),
                failed_at: std::sync::Mutex::new(None),
            }),
        })
    }

    /// The locator this client dials.
    pub fn locator(&self) -> &str {
        &self.inner.locator
    }

    /// The daemon's identity: the node id dialled, and the pin.
    pub fn daemon(&self) -> ezcap::PublicKey {
        self.inner.daemon
    }

    /// How many connections this client has made and bound its session on
    /// (a reconnect is one more; a refused one is none).
    pub fn connections_opened(&self) -> u64 {
        self.inner.opened.load(Ordering::Relaxed)
    }

    /// Connect now (running the session's handshake), so a daemon that is
    /// not there, or will not have this application, is an error here.
    pub async fn establish(&self) -> anyhow::Result<()> {
        self.conn().await.map(|_| ())
    }

    /// Stop using this daemon: the connection is closed, and every later
    /// call fails at once.
    pub async fn close(&self) {
        self.inner.closed.store(true, Ordering::Release);
        if let Some(conn) = self.inner.conn.lock().await.take() {
            conn.0.close(0u32.into(), b"closed");
        }
    }

    async fn conn(&self) -> anyhow::Result<OnConnection> {
        let locator = &self.inner.locator;
        anyhow::ensure!(
            !self.inner.closed.load(Ordering::Acquire),
            "the daemon at {locator} is closed"
        );
        let mut slot = self.inner.conn.lock().await;
        anyhow::ensure!(
            !self.inner.closed.load(Ordering::Acquire),
            "the daemon at {locator} is closed"
        );
        let failed = |at: &std::sync::Mutex<Option<std::time::Instant>>| {
            *at.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
        };
        if let Some(conn) = slot.take() {
            match conn.0.close_reason() {
                None => {
                    *slot = Some(conn.clone());
                    return Ok(conn);
                }
                // The connection died (the daemon closed it, or went silent
                // past the idle timeout): it is unreachable now, and is
                // dialled again only after `REDIAL_AFTER`.
                Some(reason) => {
                    failed(&self.inner.failed_at);
                    anyhow::bail!("the connection to {locator} ended: {reason}");
                }
            }
        }
        if let Some(at) = *self
            .inner
            .failed_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
        {
            anyhow::ensure!(
                at.elapsed() >= REDIAL_AFTER,
                "the daemon at {locator} was unreachable {:?} ago; not dialled again yet",
                at.elapsed()
            );
        }
        // QUIC proves the remote holds the node id dialled: only the pinned
        // daemon can complete this.
        let connection = match tokio::time::timeout(
            CONNECT_DEADLINE,
            self.inner.endpoint.connect(self.inner.addr.clone(), ALPN),
        )
        .await
        {
            Ok(Ok(connection)) => connection,
            Ok(Err(e)) => {
                failed(&self.inner.failed_at);
                return Err(anyhow::anyhow!("{e}")).with_context(|| format!("dial {locator}"));
            }
            Err(_) => {
                failed(&self.inner.failed_at);
                anyhow::bail!("dial {locator}: no connection within {CONNECT_DEADLINE:?}");
            }
        };
        *self
            .inner
            .failed_at
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
        let client = OnConnection(connection);
        // The session first, on this connection, while the slot is held: no
        // other call goes out on a connection that has not proved who is at
        // each end.
        if let Some(session) = &self.inner.session {
            let own = ezcap::PublicKey::from_bytes(*self.inner.endpoint.id().as_bytes());
            let channel = Channel::iroh(&own, &self.inner.daemon);
            let established: std::pin::Pin<
                Box<dyn std::future::Future<Output = anyhow::Result<()>> + Send + '_>,
            > = Box::pin(session.establish(&client, &channel));
            if let Err(err) = established.await {
                client.0.close(0u32.into(), b"refused");
                // A daemon that connects and then fails the session is as
                // unreachable as one that does not answer: the next calls
                // fail at once rather than each dialling it again (host
                // review of the iroh stream, item 5).
                failed(&self.inner.failed_at);
                return Err(err.context(format!(
                    "establish `{}`'s session with the daemon at {locator}",
                    session.name()
                )));
            }
        }
        // Counted once the session is bound: what the mirror reconciles on
        // is a connection it can use, not every attempt.
        self.inner.opened.fetch_add(1, Ordering::Relaxed);
        *slot = Some(client.clone());
        Ok(client)
    }
}

/// One connection: each invocation a bi-stream of its own on it.
#[derive(Clone, Debug)]
pub struct OnConnection(pub iroh::endpoint::Connection);

impl OnConnection {
    async fn stream(&self) -> anyhow::Result<(BoxTx, BoxRx)> {
        let (tx, rx) = self
            .0
            .open_bi()
            .await
            .context("open a stream on the connection")?;
        Ok((Box::new(tx), Box::new(rx)))
    }
}

impl Dial for OnConnection {
    fn dial(&self) -> Dialled {
        let this = self.clone();
        dialled(async move { this.stream().await })
    }
}

impl Dial for IrohClient {
    fn dial(&self) -> Dialled {
        let this = self.clone();
        dialled(async move {
            let conn = this.conn().await.context("reach the daemon")?;
            conn.stream().await
        })
    }
}

invoke_by_dialling!(OnConnection, IrohClient);

#[cfg(test)]
mod locator_tests {
    #[test]
    fn a_locator_names_the_pin_and_where_to_dial() {
        let key = ezcap::Keypair::generate().expect("a key").public();
        let locator = format!("iroh:{key}?addr=127.0.0.1:7000&addr=[::1]:7000");
        assert_eq!(super::locator_identity(&locator).expect("valid"), key);
        let addr = super::parse_locator(&locator).expect("valid");
        assert_eq!(addr.ip_addrs().count(), 2);
        assert!(super::parse_locator(&format!("iroh:{key}?addr=nowhere")).is_err());
        assert!(super::parse_locator("ws://127.0.0.1:1").is_err());
        assert!(super::parse_locator("iroh:not-a-key").is_err());
    }
}

/// Calls over real loopback connections, one bi-stream each.
#[cfg(test)]
mod connection_tests {
    use super::*;
    use crate::{Bounds, Services};
    use bytes::Bytes;
    use iroh::endpoint::presets;
    use std::future::Future;

    const ALPN: &[u8] = b"icanhaz-test/0";
    const WAIT: Duration = Duration::from_secs(30);

    /// `echo: func(bytes: list<u8>) -> list<u8>`, whatever the instance.
    #[derive(Clone)]
    struct Echo;

    impl wrpc_core::Exports for Echo {
        fn handle<T: wrpc_core::Serve + Send>(
            &self,
            _instance: &str,
            func: &str,
            srv: T,
        ) -> Result<impl Future<Output = Result<T::Output, wrpc_core::ServeError>> + Send + use<T>, T>
        {
            if func != "echo" {
                return Err(srv);
            }
            Ok(wrpc_core::serve::<(Bytes,), (Bytes,), _, _>(
                srv,
                |params| async move { Ok(params) },
            ))
        }
    }

    async fn endpoint(alpns: Vec<Vec<u8>>) -> iroh::Endpoint {
        iroh::Endpoint::builder(presets::Minimal)
            .alpns(alpns)
            .bind()
            .await
            .expect("bind an endpoint")
    }

    async fn echo(client: &OnConnection, body: Bytes) -> anyhow::Result<Bytes> {
        let ((reply,), io) =
            wrpc_core::invoke::<_, (Bytes,), _>(client, "test:echo/echo", "echo", (body,))
                .await
                .context("invoke echo")?;
        io.await.context("finish echo")?;
        Ok(reply)
    }

    /// Many calls at once on one connection, and one of 5 MiB each way: more
    /// than any window or buffer on the path, so it is carried in pieces.
    #[tokio::test]
    async fn calls_share_a_connection_and_a_large_one_arrives_whole() {
        let (server, dialler) = (endpoint(vec![ALPN.to_vec()]).await, endpoint(vec![]).await);
        let addr = server.addr();
        let serving = tokio::spawn(async move {
            let incoming = server.accept().await.expect("incoming");
            let conn = incoming.await.expect("a connection");
            let echo = Services::<()>::new()
                .with(|()| Echo)
                .with_max_params(Bounds::default().max_params.max(6 << 20));
            while let Ok((tx, rx)) = conn.accept_bi().await {
                let echo = echo.clone();
                tokio::spawn(async move {
                    echo.serve((), Box::new(tx), Box::new(rx), None)
                        .await
                        .expect("served");
                });
            }
        });
        let conn = dialler.connect(addr, ALPN).await.expect("connect");
        let client = OnConnection(conn);
        tokio::time::timeout(WAIT, async {
            let calls = (0..16).map(|i| {
                let client = client.clone();
                async move {
                    let body = Bytes::from(format!("call {i}"));
                    assert_eq!(echo(&client, body.clone()).await.expect("echoed"), body);
                }
            });
            futures::future::join_all(calls).await;
            let body: Bytes = (0..5u32 << 20)
                .map(|i| (i % 251) as u8)
                .collect::<Vec<_>>()
                .into();
            assert!(echo(&client, body.clone()).await.expect("echoed") == body);
        })
        .await
        .expect("in time");
        serving.abort();
    }

    /// The peer going away under a call is an error there, not a hang.
    #[tokio::test]
    async fn a_peer_that_goes_away_mid_call_is_an_error() {
        let (server, dialler) = (endpoint(vec![ALPN.to_vec()]).await, endpoint(vec![]).await);
        let addr = server.addr();
        let serving = tokio::spawn(async move {
            let incoming = server.accept().await.expect("incoming");
            let conn = incoming.await.expect("a connection");
            // The call arrived: its stream is accepted, and never answered.
            let _stream = conn.accept_bi().await.expect("a stream");
            conn.close(0u32.into(), b"gone");
            // Until the close is sent.
            server.close().await;
        });
        let conn = dialler.connect(addr, ALPN).await.expect("connect");
        let result = tokio::time::timeout(
            WAIT,
            echo(&OnConnection(conn), Bytes::from_static(b"doomed")),
        )
        .await
        .expect("no hang");
        assert!(result.is_err(), "{result:?}");
        serving.await.expect("the server ends");
    }
}
