// SPDX-License-Identifier: AGPL-3.0-only
//! An iroh endpoint for the sync layer, built for the browser.
//!
//! The sync layer (`@joinezco/storage`'s `Transport`) needs three things of a
//! network: an identity, a way to reach another identity by address, and the
//! connections others open to it, each a byte stream it frames into a port.
//! This crate gives exactly that over [iroh], compiled for
//! `wasm32-unknown-unknown` (where iroh is relay-only: a browser has no UDP
//! socket, so every packet crosses a relay over a WebSocket, as QUIC
//! ciphertext the relay cannot read) and natively (where the same code is
//! tested, two endpoints in one process, directly over loopback).
//!
//! - **Identity.** The endpoint's Ed25519 public key ([`SyncEndpoint::id`]),
//!   from a secret the host keeps ([`Options::secret`]) or one generated and
//!   read back ([`SyncEndpoint::secret`]) for the host to keep.
//! - **Address.** `iroh:<endpoint id>;relay=<relay url>` ([`PeerAddress`]),
//!   the form a share link's `peer=` entry carries.
//! - **Channels.** A connection is opened on a channel (a share's id), carried
//!   as the ALPN's suffix: `ezco/sync/0` for the empty channel,
//!   `ezco/sync/0/<channel>` otherwise ([`alpn`]). An endpoint answers only the
//!   channels it [listens](SyncEndpoint::listen) on; QUIC's ALPN negotiation
//!   refuses the rest before a byte of the sync protocol is read.
//! - **One stream per connection.** The connecting side opens one
//!   bidirectional stream and writes one byte ([`HELLO`]) on it, because a QUIC
//!   peer learns of a stream only when data arrives on it; the accepting side
//!   reads that byte before handing the connection over. After it, the
//!   stream is the caller's: [`SyncConnection::write`], [`SyncConnection::read`].
//!
//! The browser bindings (`wasm-bindgen`, `web` module) wrap these types one to
//! one; everything with logic in it lives here, so the native tests reach it.
//!
//! [iroh]: https://docs.rs/iroh

use std::collections::BTreeSet;
use std::fmt;
use std::str::FromStr;
use std::sync::{Mutex, PoisonError};

use anyhow::{Context, Result, bail, ensure};
use iroh::address_lookup::PkarrPublisher;
use iroh::endpoint::{
    Connection, ConnectionError, Incoming, ReadError, RecvStream, SendStream, presets,
};
use iroh::{EndpointAddr, EndpointId, RelayMode, RelayUrl, SecretKey};
use n0_future::time::{self, Duration};
use tokio::sync::mpsc;

#[cfg(all(target_family = "wasm", target_os = "unknown"))]
pub mod web;

// ==============================================================================
// Channels and ALPNs
// ==============================================================================

/// The sync protocol's ALPN, and the prefix of every channel's.
pub const ALPN: &str = "ezco/sync/0";

/// The byte a connecting side writes first on its stream, so the accepting
/// side sees the stream (QUIC announces a stream with its first data). It is
/// also a version: a later framing would open with another byte.
pub const HELLO: u8 = 0;

/// TLS caps an ALPN at 255 bytes, so a channel gets what `ezco/sync/0/` leaves.
const MAX_ALPN: usize = 255;

/// The ALPN a connection on `channel` negotiates: `ezco/sync/0` for the empty
/// channel, `ezco/sync/0/<channel>` otherwise.
///
/// # Errors
///
/// When the ALPN would be longer than TLS allows (a channel over 243 bytes).
pub fn alpn(channel: &str) -> Result<Vec<u8>> {
    let alpn = if channel.is_empty() {
        ALPN.to_owned()
    } else {
        format!("{ALPN}/{channel}")
    };
    ensure!(
        alpn.len() <= MAX_ALPN,
        "a channel of {} bytes is too long for an ALPN",
        channel.len()
    );
    Ok(alpn.into_bytes())
}

/// The channel an ALPN names, or `None` when it is not one of the sync
/// protocol's.
pub fn channel_of(alpn: &[u8]) -> Option<String> {
    let alpn = std::str::from_utf8(alpn).ok()?;
    let rest = alpn.strip_prefix(ALPN)?;
    if rest.is_empty() {
        return Some(String::new());
    }
    rest.strip_prefix('/')
        .filter(|channel| !channel.is_empty())
        .map(str::to_owned)
}

// ==============================================================================
// Errors
// ==============================================================================

/// An error's context chain on one line (`connect to …: no answer …`),
/// with a link that only repeats the one before dropped: iroh's errors
/// often wrap a source that displays the same text ("timed out: timed out").
pub fn describe(error: &anyhow::Error) -> String {
    let mut parts: Vec<String> = Vec::new();
    for cause in error.chain() {
        let text = cause.to_string();
        if parts.last().is_some_and(|last| last.ends_with(&text)) {
            continue;
        }
        parts.push(text);
    }
    parts.join(": ")
}

// ==============================================================================
// Addresses
// ==============================================================================

/// How another endpoint is reached: its id, and the relay it is homed on.
///
/// Written `iroh:<endpoint id>;relay=<relay url>` (the id in lowercase hex,
/// as iroh prints it), the form §3.1 of the editor's platform RFC gives a
/// share link's `peer=` entries. Further `key=value` parameters are ignored
/// when parsing, so a later writer can add one (a direct address, say)
/// without breaking an older reader. Without a relay the address is only
/// reachable by an endpoint that [publishes](Options::publish) (resolves ids
/// through n0's pkarr DNS) or, natively, directly.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerAddress {
    /// The endpoint's public key: who answers, proven by the handshake.
    pub id: EndpointId,
    /// The relay the endpoint is homed on, when known.
    pub relay: Option<RelayUrl>,
}

/// The address scheme, the transport's prefix in a link.
const SCHEME: &str = "iroh:";

impl fmt::Display for PeerAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{SCHEME}{}", self.id)?;
        if let Some(relay) = &self.relay {
            write!(f, ";relay={relay}")?;
        }
        Ok(())
    }
}

impl FromStr for PeerAddress {
    type Err = anyhow::Error;

    fn from_str(address: &str) -> Result<Self> {
        let rest = address.strip_prefix(SCHEME).with_context(|| {
            format!("parse {address:?}: an iroh address starts with {SCHEME:?}")
        })?;
        let mut parts = rest.split(';');
        let id = parts.next().unwrap_or_default();
        let id =
            EndpointId::from_str(id).with_context(|| format!("parse the endpoint id {id:?}"))?;
        let mut relay = None;
        for part in parts {
            if let Some(url) = part.strip_prefix("relay=") {
                relay = Some(
                    RelayUrl::from_str(url)
                        .with_context(|| format!("parse the relay url {url:?}"))?,
                );
            }
        }
        Ok(Self { id, relay })
    }
}

impl From<PeerAddress> for EndpointAddr {
    fn from(peer: PeerAddress) -> Self {
        let addr = EndpointAddr::new(peer.id);
        match peer.relay {
            Some(relay) => addr.with_relay_url(relay),
            None => addr,
        }
    }
}

// ==============================================================================
// The endpoint
// ==============================================================================

/// Which relays an endpoint uses.
#[derive(Debug, Clone, Default)]
pub enum Network {
    /// n0's public relays (iroh's default relay map). What a browser uses.
    #[default]
    N0,
    /// One relay of ours in place of n0's.
    Relay(RelayUrl),
    /// No relay: direct addresses only. Native only (a browser has no
    /// direct path); the tests' two endpoints in one process.
    Local,
}

/// How to make an endpoint.
#[derive(Clone, Default)]
pub struct Options {
    /// The device's secret key (32 bytes); generated when absent, and then
    /// readable back with [`SyncEndpoint::secret`] for the host to keep.
    pub secret: Option<[u8; 32]>,
    /// Which relays, if any.
    pub network: Network,
    /// Publish this endpoint's id and home relay to n0's pkarr DNS, and
    /// resolve ids that way, so an address without `relay=` can be reached.
    ///
    /// Off by default, on purpose. The id is also the vault's device key,
    /// the one that signs versions, so publishing it would let anyone who
    /// holds a link or a signed version see when this device is online and
    /// roughly where (its home relay), before and apart from any share.
    /// Links always carry `relay=`; the link is the only rendezvous.
    pub publish: bool,
    /// How long `connect` waits for a handshake (default 10 s).
    pub connect_timeout: Option<Duration>,
}

// Written by hand so that the secret never reaches a log.
impl fmt::Debug for Options {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Options")
            .field("secret", &self.secret.map(|_| "<redacted>"))
            .field("network", &self.network)
            .field("publish", &self.publish)
            .field("connect_timeout", &self.connect_timeout)
            .finish()
    }
}

/// How long `connect` waits by default.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// How long an incoming connection has to finish its handshake and open its
/// stream before it is dropped, so a peer that stalls cannot hold a slot.
const ADMIT_TIMEOUT: Duration = Duration::from_secs(20);

/// Admitted connections waiting for `accept`. Beyond this, the accept loop
/// waits, and QUIC's own backpressure holds further handshakes.
const BACKLOG: usize = 16;

/// How long `close` waits for the peer to acknowledge what was written
/// before the connection is closed (closing drops unacknowledged data).
const CLOSE_GRACE: Duration = Duration::from_secs(3);

/// The largest chunk one `read` hands over.
const READ_CHUNK: usize = 64 * 1024;

/// An iroh endpoint speaking the sync protocol's ALPNs.
#[derive(Debug)]
pub struct SyncEndpoint {
    endpoint: iroh::Endpoint,
    connect_timeout: Duration,
    /// The channels listened on; the endpoint's ALPNs are exactly these.
    channels: Mutex<BTreeSet<String>>,
    /// Connections admitted by the accept loop, in the order they finished.
    incoming: tokio::sync::Mutex<mpsc::Receiver<SyncConnection>>,
}

impl SyncEndpoint {
    /// Binds an endpoint, and starts admitting the connections others open
    /// to it (on the channels it [listens](Self::listen) on: none yet).
    ///
    /// It returns once bound, before a relay answers: [`Self::online`] waits
    /// for that, and [`Self::address`] has no relay until then.
    ///
    /// # Errors
    ///
    /// When the endpoint cannot bind (no crypto provider, a socket error).
    pub async fn bind(options: Options) -> Result<Self> {
        // `Minimal` (a crypto provider and nothing else) plus a relay map,
        // rather than the `N0` preset: `N0` would also add n0's pkarr
        // publisher, which announces the id and home relay at bind (see
        // `Options::publish`).
        let builder = iroh::Endpoint::builder(presets::Minimal).relay_mode(match options.network {
            Network::N0 => RelayMode::Default,
            Network::Relay(url) => RelayMode::custom([url]),
            Network::Local => RelayMode::Disabled,
        });
        let builder = if options.publish {
            // What the `N0` preset adds: publish to n0's pkarr relay, and
            // resolve through it (DNS over HTTPS in a browser, DNS natively).
            let builder = builder.address_lookup(PkarrPublisher::n0_dns());
            #[cfg(all(target_family = "wasm", target_os = "unknown"))]
            let builder = builder.address_lookup(iroh::address_lookup::PkarrResolver::n0_dns());
            #[cfg(not(all(target_family = "wasm", target_os = "unknown")))]
            let builder = builder.address_lookup(iroh::address_lookup::DnsAddressLookup::n0_dns());
            builder
        } else {
            builder
        };
        let builder = match options.secret {
            Some(secret) => builder.secret_key(SecretKey::from_bytes(&secret)),
            None => builder,
        };
        let endpoint = builder.bind().await.context("bind the iroh endpoint")?;

        // The accept loop runs for the endpoint's life: it ends when the
        // endpoint closes (`accept` yields `None`), and then `accept` below
        // sees the channel close.
        let (admitted, incoming) = mpsc::channel(BACKLOG);
        // Detached on purpose: it holds only a clone of the endpoint, and
        // ends with it.
        drop(n0_future::task::spawn(accept_loop(
            endpoint.clone(),
            admitted,
        )));

        Ok(Self {
            endpoint,
            connect_timeout: options.connect_timeout.unwrap_or(CONNECT_TIMEOUT),
            channels: Mutex::new(BTreeSet::new()),
            incoming: tokio::sync::Mutex::new(incoming),
        })
    }

    /// The endpoint's id (its public key, lowercase hex): the identity.
    pub fn id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// The endpoint's secret key, for the host to keep and pass back as
    /// [`Options::secret`] next time.
    pub fn secret(&self) -> [u8; 32] {
        self.endpoint.secret_key().to_bytes()
    }

    /// This endpoint's address as others reach it (`iroh:<id>;relay=<url>`),
    /// with the home relay once one answers.
    pub fn address(&self) -> PeerAddress {
        let addr = self.endpoint.addr();
        PeerAddress {
            id: addr.id,
            relay: addr.relay_urls().next().cloned(),
        }
    }

    /// How many address lookup services the endpoint runs: 0 unless
    /// [`Options::publish`] (then a publisher and a resolver).
    pub fn lookup_services(&self) -> usize {
        self.endpoint
            .address_lookup()
            .map_or(0, |services| services.len())
    }

    /// The full iroh address, direct addresses included (what a native peer
    /// on the same network dials).
    pub fn endpoint_addr(&self) -> EndpointAddr {
        self.endpoint.addr()
    }

    /// Resolves once a home relay answers. Never resolves when none does
    /// (the caller times it out) or when the network is [`Network::Local`].
    pub async fn online(&self) {
        self.endpoint.online().await;
    }

    /// Answers connections on `channel` from now on.
    ///
    /// # Errors
    ///
    /// When the channel is too long for an ALPN.
    pub fn listen(&self, channel: &str) -> Result<()> {
        alpn(channel).context("listen on a channel")?;
        let mut channels = self.channels.lock().unwrap_or_else(PoisonError::into_inner);
        if channels.insert(channel.to_owned()) {
            self.update_alpns(&channels);
        }
        Ok(())
    }

    /// Stops answering connections on `channel`; open ones stay open.
    pub fn unlisten(&self, channel: &str) {
        let mut channels = self.channels.lock().unwrap_or_else(PoisonError::into_inner);
        if channels.remove(channel) {
            self.update_alpns(&channels);
        }
    }

    fn update_alpns(&self, channels: &BTreeSet<String>) {
        // Every channel in the set was checked by `listen`, so none fails here.
        let alpns = channels
            .iter()
            .filter_map(|channel| alpn(channel).ok())
            .collect();
        self.endpoint.set_alpns(alpns);
    }

    /// Connects to `address` (`iroh:<id>;relay=<url>`) on `channel`.
    ///
    /// # Errors
    ///
    /// When the address does not parse, nobody answers, the other end does
    /// not listen on the channel, or the stream cannot be opened.
    pub async fn connect(&self, address: &str, channel: &str) -> Result<SyncConnection> {
        let peer = PeerAddress::from_str(address).context("parse the address to connect to")?;
        self.connect_addr(peer.into(), channel).await
    }

    /// Connects to a full iroh address on `channel`.
    ///
    /// # Errors
    ///
    /// As [`Self::connect`].
    pub async fn connect_addr(&self, addr: EndpointAddr, channel: &str) -> Result<SyncConnection> {
        let alpn = alpn(channel).context("name the channel's ALPN")?;
        let remote = addr.id;
        let connection = time::timeout(self.connect_timeout, self.endpoint.connect(addr, &alpn))
            .await
            .map_err(|_elapsed| anyhow::anyhow!("no answer within {:?}", self.connect_timeout))
            .and_then(|connected| connected.map_err(anyhow::Error::from))
            .with_context(|| format!("connect to {remote} on channel {channel:?}"))?;
        let (mut send, recv) = connection
            .open_bi()
            .await
            .context("open the connection's stream")?;
        send.write_all(&[HELLO])
            .await
            .context("write the opening byte")?;
        Ok(SyncConnection::new(
            connection,
            send,
            recv,
            channel.to_owned(),
        ))
    }

    /// The next connection another endpoint opened (on a channel listened
    /// on), or `None` once the endpoint is closed.
    pub async fn accept(&self) -> Option<SyncConnection> {
        self.incoming.lock().await.recv().await
    }

    /// Closes every connection and the endpoint; `accept` yields `None`.
    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

/// Admits incoming connections, each in a task of its own so one slow
/// handshake does not hold the others, until the endpoint closes.
async fn accept_loop(endpoint: iroh::Endpoint, admitted: mpsc::Sender<SyncConnection>) {
    while let Some(incoming) = endpoint.accept().await {
        let admitted = admitted.clone();
        drop(n0_future::task::spawn(async move {
            match time::timeout(ADMIT_TIMEOUT, admit(incoming)).await {
                // A send fails only when the endpoint is gone; the connection
                // drops with it.
                Ok(Ok(connection)) => drop(admitted.send(connection).await),
                Ok(Err(error)) => tracing::debug!("refused an incoming connection: {error:#}"),
                Err(_elapsed) => tracing::debug!("dropped an incoming connection that stalled"),
            }
        }));
    }
}

/// One incoming connection, through its handshake, its stream and its
/// opening byte.
async fn admit(incoming: Incoming) -> Result<SyncConnection> {
    let connection = incoming
        .accept()
        .context("accept an incoming connection")?
        .await
        .context("complete an incoming handshake")?;
    let channel =
        channel_of(connection.alpn()).context("read the channel from the negotiated ALPN")?;
    let (send, mut recv) = connection
        .accept_bi()
        .await
        .context("accept the connection's stream")?;
    let mut hello = [0u8; 1];
    recv.read_exact(&mut hello)
        .await
        .context("read the opening byte")?;
    let [opening] = hello;
    if opening != HELLO {
        bail!(
            "an opening byte of {opening:#04x}, not {HELLO:#04x}: another version of the protocol"
        );
    }
    Ok(SyncConnection::new(connection, send, recv, channel))
}

// ==============================================================================
// A connection
// ==============================================================================

/// A connection to another endpoint and its one bidirectional stream.
///
/// The two halves lock separately, so a pending `read` never holds up a
/// `write`, and the caller may run one of each at a time.
#[derive(Debug)]
pub struct SyncConnection {
    connection: Connection,
    channel: String,
    send: tokio::sync::Mutex<SendStream>,
    recv: tokio::sync::Mutex<RecvStream>,
}

impl SyncConnection {
    fn new(connection: Connection, send: SendStream, recv: RecvStream, channel: String) -> Self {
        Self {
            connection,
            channel,
            send: tokio::sync::Mutex::new(send),
            recv: tokio::sync::Mutex::new(recv),
        }
    }

    /// The other end's endpoint id, proven by the handshake.
    pub fn remote(&self) -> String {
        self.connection.remote_id().to_string()
    }

    /// The channel the connection was opened on (`""` for none).
    pub fn channel(&self) -> &str {
        &self.channel
    }

    /// Writes all of `bytes`, waiting while the peer's window is full.
    ///
    /// # Errors
    ///
    /// When the connection is lost or the peer stopped reading.
    pub async fn write(&self, bytes: &[u8]) -> Result<()> {
        self.send
            .lock()
            .await
            .write_all(bytes)
            .await
            .context("write to the stream")
    }

    /// The next bytes that arrived (at most 64 KiB, cut wherever QUIC cut
    /// them, so the caller frames), or `None` once the peer finished the
    /// stream or closed the connection.
    ///
    /// # Errors
    ///
    /// When the connection is lost otherwise (a timeout, a reset).
    pub async fn read(&self) -> Result<Option<Vec<u8>>> {
        match self.recv.lock().await.read_chunk(READ_CHUNK).await {
            Ok(chunk) => Ok(chunk.map(|bytes| bytes.to_vec())),
            // An orderly end from either side is the end of the stream, not
            // an error: the port above reports `close` the same way.
            Err(ReadError::ConnectionLost(
                ConnectionError::ApplicationClosed(_) | ConnectionError::LocallyClosed,
            )) => Ok(None),
            Err(error) => Err(error).context("read from the stream"),
        }
    }

    /// Finishes the stream, waits (briefly) for the peer to acknowledge what
    /// was written, then closes the connection.
    pub async fn close(&self) {
        let _acknowledged = time::timeout(CLOSE_GRACE, async {
            let mut send = self.send.lock().await;
            // Finishing twice, or after a reset, is harmless here.
            let _finished = send.finish();
            let _stopped = send.stopped().await;
        })
        .await;
        self.connection.close(0u32.into(), b"close");
    }
}

// ==============================================================================
// Tests
// ==============================================================================

#[cfg(all(test, not(target_family = "wasm")))]
mod tests {
    use super::*;

    #[test]
    fn alpns_name_channels() -> Result<()> {
        assert_eq!(alpn("")?, b"ezco/sync/0");
        assert_eq!(alpn("share-1")?, b"ezco/sync/0/share-1");
        assert_eq!(channel_of(b"ezco/sync/0").as_deref(), Some(""));
        assert_eq!(
            channel_of(b"ezco/sync/0/share-1").as_deref(),
            Some("share-1")
        );
        // Not ours: another protocol, a lookalike prefix, an empty suffix.
        assert_eq!(channel_of(b"ezco/sync/1"), None);
        assert_eq!(channel_of(b"ezco/sync/0x"), None);
        assert_eq!(channel_of(b"ezco/sync/0/"), None);
        assert!(alpn(&"x".repeat(243)).is_ok());
        assert!(alpn(&"x".repeat(244)).is_err());
        Ok(())
    }

    #[test]
    fn errors_read_once() {
        let inner = anyhow::anyhow!("timed out")
            .context("timed out")
            .context("connect to x");
        assert_eq!(describe(&inner), "connect to x: timed out");
    }

    #[test]
    fn options_never_print_the_secret() {
        let options = Options {
            secret: Some([7; 32]),
            ..Options::default()
        };
        let printed = format!("{options:?}");
        assert!(printed.contains("<redacted>"), "{printed}");
        assert!(!printed.contains("7, 7"), "{printed}");
    }

    /// The privacy default: binding publishes nothing, unless asked to.
    #[tokio::test]
    async fn publishing_is_off_unless_asked() -> Result<()> {
        let quiet = SyncEndpoint::bind(Options::default()).await?;
        assert_eq!(quiet.lookup_services(), 0);
        quiet.close().await;
        let loud = SyncEndpoint::bind(Options {
            publish: true,
            ..Options::default()
        })
        .await?;
        assert_eq!(loud.lookup_services(), 2);
        loud.close().await;
        Ok(())
    }

    /// A peer that is gone: `connect` gives up after its timeout, once.
    #[tokio::test]
    async fn connect_gives_up_on_a_dead_peer() -> Result<()> {
        let gone = SyncEndpoint::bind(Options {
            network: Network::Local,
            ..Options::default()
        })
        .await?;
        gone.listen("")?;
        let port = gone
            .endpoint
            .bound_sockets()
            .first()
            .map(|socket| socket.port())
            .context("bound")?;
        let addr =
            EndpointAddr::new(gone.endpoint.id()).with_ip_addr(([127, 0, 0, 1], port).into());
        gone.close().await;

        let alice = SyncEndpoint::bind(Options {
            network: Network::Local,
            connect_timeout: Some(Duration::from_millis(500)),
            ..Options::default()
        })
        .await?;
        let started = std::time::Instant::now();
        let error = alice
            .connect_addr(addr, "")
            .await
            .err()
            .context("nobody answers")?;
        assert!(started.elapsed() < Duration::from_secs(5));
        let text = describe(&error);
        assert!(text.starts_with("connect to "), "{text}");
        alice.close().await;
        Ok(())
    }

    #[test]
    fn addresses_round_trip() -> Result<()> {
        let id = SecretKey::from_bytes(&[7; 32]).public();
        let relay: RelayUrl = "https://euw1-1.relay.n0.iroh.link./".parse()?;
        let address = PeerAddress {
            id,
            relay: Some(relay.clone()),
        };
        let written = address.to_string();
        assert_eq!(
            written,
            format!("iroh:{id};relay=https://euw1-1.relay.n0.iroh.link./")
        );
        assert_eq!(written.parse::<PeerAddress>()?, address);

        // Without a relay; and with a parameter this version does not know.
        assert_eq!(
            format!("iroh:{id}").parse::<PeerAddress>()?,
            PeerAddress { id, relay: None }
        );
        assert_eq!(
            format!("iroh:{id};via=x;relay={relay}").parse::<PeerAddress>()?,
            address
        );

        assert!(format!("memory:{id}").parse::<PeerAddress>().is_err());
        assert!("iroh:not-a-key".parse::<PeerAddress>().is_err());
        Ok(())
    }

    /// Two endpoints in one process, no relay, directly over loopback: the
    /// API the browser gets, end to end.
    #[tokio::test]
    async fn two_endpoints_exchange_bytes_on_a_channel() -> Result<()> {
        let local = || Options {
            network: Network::Local,
            ..Options::default()
        };
        let alice = SyncEndpoint::bind(local()).await?;
        let bob = SyncEndpoint::bind(Options {
            secret: Some([9; 32]),
            network: Network::Local,
            ..Options::default()
        })
        .await?;
        assert_eq!(bob.secret(), [9; 32]);
        assert_eq!(
            bob.id(),
            SecretKey::from_bytes(&[9; 32]).public().to_string()
        );
        bob.listen("share-1")?;

        // Bob's loopback address: what he is bound to, on 127.0.0.1.
        let port = bob
            .endpoint
            .bound_sockets()
            .first()
            .map(|socket| socket.port())
            .context("bob is bound")?;
        let bob_addr =
            EndpointAddr::new(bob.endpoint.id()).with_ip_addr(([127, 0, 0, 1], port).into());

        // A channel bob does not listen on is refused in the handshake.
        assert!(
            alice
                .connect_addr(bob_addr.clone(), "share-2")
                .await
                .is_err()
        );

        let to_bob = alice.connect_addr(bob_addr, "share-1").await?;
        let from_alice = time::timeout(Duration::from_secs(10), bob.accept())
            .await?
            .context("bob accepts")?;
        assert_eq!(from_alice.remote(), alice.id());
        assert_eq!(from_alice.channel(), "share-1");
        assert_eq!(to_bob.remote(), bob.id());

        // Both ways, and more than one read's worth.
        to_bob.write(b"hello bob").await?;
        assert_eq!(from_alice.read().await?.as_deref(), Some(&b"hello bob"[..]));
        let big = vec![42u8; 200 * 1024];
        from_alice.write(&big).await?;
        let mut got = Vec::new();
        while got.len() < big.len() {
            got.extend(to_bob.read().await?.context("the stream stays open")?);
        }
        assert_eq!(got, big);

        // Alice closes; bob reads the end, not an error.
        to_bob.close().await;
        assert_eq!(from_alice.read().await?, None);

        alice.close().await;
        bob.close().await;
        assert!(bob.accept().await.is_none());
        Ok(())
    }
}
