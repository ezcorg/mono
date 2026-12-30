// SPDX-License-Identifier: AGPL-3.0-only
//! The application's half of the authenticated handshake, and the session
//! layer the mux client runs it in.
//!
//! A socket to a daemon is anonymous when it opens. An application (a native
//! program the daemon knows by name and public key, such as a filtering proxy) makes
//! it its own with two ordinary calls on that socket:
//!
//! 1. `applications.hello(name, nonce-a)`: the daemon answers with its
//!    identity, its nonce and a signature over both nonces **and the
//!    socket's address pair as the daemon sees it**. The application checks
//!    the identity is the one it **pinned**, and the signature verifies under
//!    it over the pair as the application sees it. A process squatting on
//!    the daemon's address knows the daemon's public key but cannot sign
//!    with it; a process relaying the calls to the real daemon gets a
//!    signature over the relay's socket, which names the wrong pair. Either
//!    fails here, and nothing else is sent to it or taken from it.
//! 2. `applications.prove(signature)`: the application's signature over the
//!    daemon's nonce and the same pair binds the *connection* to the
//!    application; the daemon checks the pair is the socket's own, so a
//!    proof relayed onto another socket binds nobody.
//!
//! The pair ([`Channel`]) is `tcp:<client address>><daemon address>`, both
//! sides writing the same text (the client's local and remote addresses are
//! the daemon's remote and local ones), or `unix:<socket path>` for a Unix
//! domain socket (its canonical path; a `0600` socket in a `0700` directory
//! is not relayable by another account in the first place).
//!
//! **No blind first use.** The application knows the daemon's identity
//! before it connects ([`PinStore::pinned`]): the ready line of a child it
//! started, the identity file a local daemon writes beside its store, or an
//! identity the operator gave. A daemon that does not know the application
//! yet is registered with (`applications.register`, consent at the daemon),
//! and its reply is accepted only when it is signed by the pinned key over
//! the application's name, key and a nonce the application chose. Nothing is
//! confirmed as pinned ([`PinStore::confirm`]) before a session is bound.
//!
//! **A new key.** An application key is Ed25519 or SLH-DSA-SHA2-128f
//! ([`crate::app_key`]). An application replacing its key proves the old one
//! and then calls `applications.rekey` with the new one, signed by the new
//! one over the same channel ([`REKEY_DOMAIN`]): the daemon keeps the
//! registration, and what it holds, under the new key
//! ([`Session::moving_from`]).
//!
//! [`Session`] is that handshake as a policy a [`crate::MuxClient`] runs on
//! every socket it opens, before any other call goes out on it: a reconnect
//! proves again, and a socket whose daemon fails the check is dropped
//! without carrying anything else.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context as _;
use bytes::Bytes;
use sha2::{Digest as _, Sha256};

use crate::app_key::{sign_off_thread, ApplicationKey, ApplicationKeypair};
use crate::dial::Dial;

use crate::applications as stub;
use crate::bindings::broker::icanhaz::nocap::types::Denied;

/// What the daemon signs in `hello`: this domain, then the name, the
/// application's nonce, the daemon's, and the channel. The domains keep a
/// signature made for one step from being valid for another, or for a
/// certificate. (`v2`: `v1` signed no channel.)
pub const HELLO_DOMAIN: &[u8] = b"icanhaz-app-hello-v2";
/// What the application signs in `prove`: this domain, then the name, the
/// daemon's nonce, the application's (the reverse order of `hello`), and the
/// channel.
pub const PROVE_DOMAIN: &[u8] = b"icanhaz-app-prove-v2";
/// What the daemon signs in its `register` reply: this domain, then the
/// name, the application's public key (its text) and the application's nonce.
pub const REGISTER_DOMAIN: &[u8] = b"icanhaz-app-register-v1";
/// What the application's new key signs in `rekey`: this domain, then
/// [`rekey_parts`].
pub const REKEY_DOMAIN: &[u8] = b"icanhaz-app-rekey-v1";

/// The parts of a `rekey` signature after [`REKEY_DOMAIN`]: the name, the
/// key the daemon knows the application by now, the new key, the daemon's
/// identity and the channel, as text, a NUL between each (none of them can
/// hold one). Signed by the new key: whoever moves a registration to a key
/// holds it, and only for this daemon, this registration and this socket.
pub fn rekey_parts(
    name: &str,
    old: &ApplicationKey,
    new: &ApplicationKey,
    daemon: &ezcap::PublicKey,
    channel: &str,
) -> Vec<Vec<u8>> {
    let texts = [
        name.to_string(),
        old.to_string(),
        new.to_string(),
        daemon.to_string(),
        channel.to_string(),
    ];
    let mut parts = Vec::with_capacity(2 * texts.len());
    for (i, text) in texts.into_iter().enumerate() {
        if i > 0 {
            parts.push(vec![0]);
        }
        parts.push(text.into_bytes());
    }
    parts
}

/// Nonces are 32 random bytes each way.
pub const NONCE_LEN: usize = 32;

/// How long `hello` and `prove` may each take. Both are answered at once by
/// a daemon that is there; a stall is a daemon to give up on.
pub const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(5);

/// How long a registration may wait: it puts a question to the human at the
/// daemon, who gets the broker's own two minutes to answer.
pub const REGISTER_DEADLINE: Duration = Duration::from_secs(130);

/// A key's fingerprint as both sides print it for a person to compare: the
/// first eight bytes of its SHA-256, in four groups.
pub fn fingerprint(key: &ezcap::PublicKey) -> String {
    grouped(&Sha256::digest(key.as_bytes()))
}

/// A digest's first eight bytes, in four groups: a fingerprint.
pub(crate) fn grouped(digest: &[u8]) -> String {
    digest[..8]
        .chunks(2)
        .map(|pair| format!("{:02x}{:02x}", pair[0], pair[1]))
        .collect::<Vec<_>>()
        .join("-")
}

fn random_nonce() -> anyhow::Result<[u8; NONCE_LEN]> {
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce)
        .map_err(|e| anyhow::anyhow!("{e}"))
        .context("draw a nonce from the system's randomness")?;
    Ok(nonce)
}

// ==============================================================================
// The channel
// ==============================================================================

/// The connection a handshake runs on, as both of its ends name it.
pub struct Channel;

impl Channel {
    /// A TCP connection from `client` to `daemon` (each side passes the
    /// addresses as it sees them: the client its local and peer address,
    /// the daemon its peer and local address). Each address is written
    /// canonically (`IpAddr::to_canonical`): a daemon listening on `[::]`
    /// sees an IPv4 client as `[::ffff:127.0.0.1]`, which the client knows
    /// as `127.0.0.1`, and the two must name one channel (review E10).
    pub fn tcp(client: std::net::SocketAddr, daemon: std::net::SocketAddr) -> String {
        let canonical =
            |a: std::net::SocketAddr| std::net::SocketAddr::new(a.ip().to_canonical(), a.port());
        format!("tcp:{}>{}", canonical(client), canonical(daemon))
    }

    /// An iroh (QUIC) connection from the application's endpoint to the
    /// daemon's, each named by its node id, which is its Ed25519 key: the
    /// application's is its application key (an Ed25519 one: no other kind
    /// can be a node key), the daemon's its broker identity. QUIC proves
    /// both on the connection, so the daemon can check the first against the
    /// peer it authenticated and the second against its own key, and a proof
    /// made on another connection binds nobody.
    pub fn iroh(application: &ezcap::PublicKey, daemon: &ezcap::PublicKey) -> String {
        format!("iroh:{application}>{daemon}")
    }

    /// A Unix domain socket at `path` (canonical, so both ends write the
    /// same text whatever spelling either was given).
    pub fn unix(path: &std::path::Path) -> String {
        format!("unix:{}", path.display())
    }
}

// ==============================================================================
// Refusals
// ==============================================================================

/// The daemon was reached and is not to be trusted, or would not have this
/// application: its identity is not the pinned one, its signature does not
/// verify, it refused the proof or the registration. Distinct from a daemon
/// that could not be reached or was momentarily busy (any other error),
/// because the remedy differs: a refusal does not go away by trying again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    /// What happened, for a person.
    pub message: String,
    /// The identity the daemon answered as, when that was the refusal (not
    /// the pinned one): what the operator pins if they replaced the daemon
    /// on purpose.
    pub answered: Option<ezcap::PublicKey>,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Refused {}

/// Whether `err` (or anything it wraps) is a [`Refused`].
pub fn is_refused(err: &anyhow::Error) -> bool {
    err.chain().any(|e| e.is::<Refused>())
}

fn refused(msg: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(Refused {
        message: msg.into(),
        answered: None,
    })
}

fn denied_text(d: &Denied) -> String {
    match d {
        Denied::UserRejected => "the human at the daemon refused".to_string(),
        Denied::NotAuthorized => "not-authorized".to_string(),
        other => format!("{other:?}"),
    }
}

/// The refusal for a daemon whose identity is not the pinned one.
fn mismatch(answered: &ezcap::PublicKey, pinned: &ezcap::PublicKey) -> anyhow::Error {
    anyhow::Error::new(Refused {
        message: format!(
            "the daemon answered as {answered} ({}), not the pinned {pinned} ({})",
            fingerprint(answered),
            fingerprint(pinned)
        ),
        answered: Some(*answered),
    })
}

// ==============================================================================
// The handshake, on one connection
// ==============================================================================

/// How one `hello`/`prove` ended, short of an error.
enum Step {
    /// The connection is bound to the application.
    Bound,
    /// `hello` was `not-authorized`: the daemon does not know the name
    /// (never registered, or removed at the tray).
    NotKnown,
    /// `prove` found no handshake in progress for this connection (the
    /// daemon's table was full, or the hello expired): try again.
    Lost,
    /// `prove` was `not-authorized`: the daemon is the pinned one (its
    /// `hello` verified over this channel) and does not take this key under
    /// the name, which it knows by another.
    WrongKey,
}

fn wrong_key(name: &str) -> anyhow::Error {
    refused(format!(
        "`prove` refused (not-authorized): the daemon has another key registered as `{name}`"
    ))
}

/// Establish a session as `name` on `client`'s connection, `channel` being
/// that connection as [`Channel`] names it: `hello`, check the daemon's
/// signature against `pinned_daemon_key`, then `prove` with `keypair`. No
/// registration. Every failure the daemon's answer caused is a [`Refused`].
pub async fn session<C>(
    client: &C,
    name: &str,
    keypair: impl Into<ApplicationKeypair>,
    pinned_daemon_key: &ezcap::PublicKey,
    channel: &str,
) -> anyhow::Result<()>
where
    C: Dial,
{
    let keypair = Arc::new(keypair.into());
    let mut lost = false;
    loop {
        match handshake(client, name, &keypair, pinned_daemon_key, channel)
            .await
            .context("run the handshake")?
        {
            Step::Bound => return Ok(()),
            Step::WrongKey => return Err(wrong_key(name)),
            Step::NotKnown => {
                return Err(refused(format!(
                    "`hello` refused: the daemon does not know `{name}`"
                )))
            }
            Step::Lost if !lost => lost = true,
            Step::Lost => return Err(lost_twice()),
        }
    }
}

fn lost_twice() -> anyhow::Error {
    // Not a refusal: the daemon is busy (a flood of handshakes), and a
    // later connection may well get through.
    anyhow::anyhow!("the daemon lost the handshake twice (its table of handshakes is busy)")
}

async fn handshake<C>(
    client: &C,
    name: &str,
    keypair: &Arc<ApplicationKeypair>,
    pinned: &ezcap::PublicKey,
    channel: &str,
) -> anyhow::Result<Step>
where
    C: Dial,
{
    let nonce_a = random_nonce().context("mint the application's nonce")?;
    let hello = tokio::time::timeout(
        HANDSHAKE_DEADLINE,
        stub::hello(client.dial(), name, &Bytes::copy_from_slice(&nonce_a)),
    )
    .await
    .map_err(|_| anyhow::anyhow!("no answer within {HANDSHAKE_DEADLINE:?}"))
    .context("wait for `hello`")?
    .context("invoke `hello`")?;
    let hello = match hello {
        Ok(hello) => hello,
        Err(Denied::NotAuthorized) => return Ok(Step::NotKnown),
        // Too many handshakes in flight at the daemon: busy, not a refusal.
        Err(Denied::Quota) => anyhow::bail!("the daemon is busy with other handshakes (`hello`)"),
        Err(d) => return Err(refused(format!("`hello` refused: {}", denied_text(&d)))),
    };
    let nonce_d = verify_hello(name, &nonce_a, &hello, pinned, channel)
        .context("check the daemon's `hello`")?;
    // Signed only now, after the daemon's `hello` verified: an SLH-DSA
    // signature takes some milliseconds, well inside the daemon's 10 s.
    let signature = sign_off_thread(
        keypair,
        PROVE_DOMAIN,
        vec![
            name.as_bytes().to_vec(),
            nonce_d.to_vec(),
            nonce_a.to_vec(),
            channel.as_bytes().to_vec(),
        ],
    )
    .await
    .context("sign `prove`")?;
    let proved = tokio::time::timeout(
        HANDSHAKE_DEADLINE,
        stub::prove(client.dial(), &Bytes::copy_from_slice(&signature)),
    )
    .await
    .map_err(|_| anyhow::anyhow!("no answer within {HANDSHAKE_DEADLINE:?}"))
    .context("wait for `prove`")?
    .context("invoke `prove`")?;
    match proved {
        Ok(()) => Ok(Step::Bound),
        // The handshake this `prove` answers is gone at the daemon.
        Err(Denied::Revoked) => Ok(Step::Lost),
        Err(Denied::NotAuthorized) => Ok(Step::WrongKey),
        Err(d) => Err(refused(format!(
            "`prove` refused ({}) as `{name}`",
            denied_text(&d)
        ))),
    }
}

/// The client's check of the daemon's `hello`: the identity it answered as
/// is the pinned one, and its signature over the name, both nonces and
/// `channel` verifies against that key. Returns the daemon's nonce, to sign
/// in `prove`. A mismatch is a [`Refused`].
pub fn verify_hello(
    name: &str,
    nonce_a: &[u8; NONCE_LEN],
    hello: &stub::DaemonHello,
    pinned_daemon_key: &ezcap::PublicKey,
    channel: &str,
) -> anyhow::Result<[u8; NONCE_LEN]> {
    let identity: ezcap::PublicKey = hello
        .identity
        .parse()
        .map_err(|e| refused(format!("the daemon's identity does not parse: {e}")))
        .context("read the identity `hello` names")?;
    if identity != *pinned_daemon_key {
        return Err(mismatch(&identity, pinned_daemon_key));
    }
    let Ok(nonce_d) = <[u8; NONCE_LEN]>::try_from(hello.nonce.as_ref()) else {
        return Err(refused(format!(
            "the daemon's nonce is not {NONCE_LEN} bytes"
        )));
    };
    if !pinned_daemon_key.verify_message(
        HELLO_DOMAIN,
        &[name.as_bytes(), nonce_a, &nonce_d, channel.as_bytes()],
        &hello.signature,
    ) {
        return Err(refused(
            "the daemon's `hello` signature does not verify against the pinned key over this \
             connection (a relay, or another daemon)",
        ));
    }
    Ok(nonce_d)
}

/// The client's check of a `register` reply: the identity is the pinned one,
/// and its signature over the name, the application's key and the nonce the
/// application sent verifies under it. A [`Refused`] otherwise.
pub fn verify_registration(
    name: &str,
    public_key: impl Into<ApplicationKey>,
    nonce: &[u8; NONCE_LEN],
    reply: &stub::Registration,
    pinned_daemon_key: &ezcap::PublicKey,
) -> anyhow::Result<()> {
    let public_key: ApplicationKey = public_key.into();
    let identity: ezcap::PublicKey = reply
        .identity
        .parse()
        .map_err(|e| refused(format!("the daemon's identity does not parse: {e}")))
        .context("read the identity `register` names")?;
    if identity != *pinned_daemon_key {
        return Err(mismatch(&identity, pinned_daemon_key));
    }
    if !pinned_daemon_key.verify_message(
        REGISTER_DOMAIN,
        &[name.as_bytes(), public_key.to_string().as_bytes(), nonce],
        &reply.signature,
    ) {
        return Err(refused(
            "the daemon's `register` reply is not signed by the pinned key",
        ));
    }
    Ok(())
}

// ==============================================================================
// Pins
// ==============================================================================

/// Where an application keeps the daemon identity it trusts.
pub trait PinStore: Send + Sync {
    /// The identity to trust. Known before connecting (an error refuses the
    /// connection: there is no "nothing pinned" to fall back on, which would
    /// trust whoever answers).
    fn pinned(&self) -> anyhow::Result<ezcap::PublicKey>;
    /// A session was bound under `identity`: the daemon proved it holds the
    /// key. The first point at which a store may record it.
    fn confirm(&self, identity: &ezcap::PublicKey) -> anyhow::Result<()>;
}

/// An identity known before connecting and never recorded: what a child
/// daemon printed on its ready line, read from the pipe of the process the
/// application started.
#[derive(Clone, Copy, Debug)]
pub struct FixedPin(pub ezcap::PublicKey);

impl PinStore for FixedPin {
    fn pinned(&self) -> anyhow::Result<ezcap::PublicKey> {
        Ok(self.0)
    }

    fn confirm(&self, _: &ezcap::PublicKey) -> anyhow::Result<()> {
        Ok(())
    }
}

/// The file a daemon writes its public identity to, in its data directory
/// (`0600`, the directory `0700`): what an application on the same machine
/// pins before it connects.
pub const IDENTITY_FILE: &str = "identity.pub";

/// Read a daemon's identity from `<dir>/identity.pub`, believed only from
/// this process's own uid: see [`read_identity_file_owned_by`].
pub fn read_identity_file(dir: &std::path::Path) -> anyhow::Result<ezcap::PublicKey> {
    read_identity_file_owned_by(dir, None).context("read the daemon's identity file")
}

/// Read a daemon's identity from `<dir>/identity.pub`, refused unless (on
/// Unix) the open file (`fstat` of what was opened, not a second lookup by
/// name) is a regular file owned by `owner` (`None`: this process's
/// effective uid), writable by no group and no one else, in a directory no
/// group and no one else can write (who can write the directory can
/// replace the file). Anyone who could write it could name the key the
/// application trusts. As first built only the mode was checked (review
/// E9), which proves nothing to a reader running as root.
pub fn read_identity_file_owned_by(
    dir: &std::path::Path,
    owner: Option<u32>,
) -> anyhow::Result<ezcap::PublicKey> {
    use std::io::Read as _;
    let path = dir.join(IDENTITY_FILE);
    let mut file =
        std::fs::File::open(&path).with_context(|| format!("open {}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let opened = file
            .metadata()
            .with_context(|| format!("stat the open {}", path.display()))?;
        anyhow::ensure!(
            opened.file_type().is_file(),
            "{} is not a regular file: not trusted",
            path.display()
        );
        let expected = match owner {
            Some(uid) => uid,
            None => crate::own_uid().context("read this process's uid")?,
        };
        anyhow::ensure!(
            opened.uid() == expected,
            "{} is owned by uid {}, not {expected}: not trusted (name its owner explicitly if \
             that is who runs the daemon)",
            path.display(),
            opened.uid()
        );
        anyhow::ensure!(
            opened.mode() & 0o022 == 0,
            "{} is writable by its group or by others (mode {:o}): not trusted",
            path.display(),
            opened.mode() & 0o777
        );
        let parent = std::fs::metadata(dir).with_context(|| format!("stat {}", dir.display()))?;
        anyhow::ensure!(
            parent.mode() & 0o022 == 0,
            "the directory {} is writable by its group or by others (mode {:o}): its \
             identity file is not trusted",
            dir.display(),
            parent.mode() & 0o777
        );
    }
    #[cfg(not(unix))]
    let _ = owner;
    let mut text = String::new();
    file.read_to_string(&mut text)
        .with_context(|| format!("read {}", path.display()))?;
    text.trim()
        .parse()
        .map_err(|e| anyhow::anyhow!("{e}"))
        .with_context(|| format!("read the key in {}", path.display()))
}

// ==============================================================================
// The session layer
// ==============================================================================

/// An application's session policy for a [`crate::MuxClient`]: who it is,
/// its key, the daemon identity it trusts, and whether it may register.
pub struct Session {
    name: String,
    keypair: Arc<ApplicationKeypair>,
    /// The key a daemon may still know the application by, which it is
    /// moving from ([`Session::moving_from`]).
    previous: Option<Arc<ApplicationKeypair>>,
    pins: Arc<dyn PinStore>,
    /// `Some(reason)`: register at a daemon that does not know the name yet
    /// (its reply checked against the pin). `None` (a child, which is told
    /// its owner at start): never.
    register: Option<String>,
    /// Appended to a refusal for a daemon whose identity is not the pinned
    /// one: how the operator pins another, if they replaced it on purpose.
    /// `{identity}` is replaced by the identity the daemon answered as.
    repin_hint: Option<String>,
    /// The human at the daemon refused the registration: not asked again by
    /// this process (every reconnect would raise the same question).
    registration_refused: AtomicBool,
    /// The daemon refused `rekey` (one told the application's key in its
    /// configuration): sockets bind with the previous key first there, and
    /// it is not asked again.
    rekey_refused: AtomicBool,
}

/// Which of a session's keys a socket proves.
#[derive(Clone, Copy)]
enum Which {
    Current,
    Previous,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("name", &self.name)
            .field("key", &self.keypair.public().to_string())
            .field(
                "moving_from",
                &self.previous.as_ref().map(|k| k.public().to_string()),
            )
            .field("registers", &self.register.is_some())
            .finish_non_exhaustive()
    }
}

impl Session {
    /// A session as `name` under `keypair`, trusting what `pins` holds.
    pub fn new(
        name: &str,
        keypair: impl Into<ApplicationKeypair>,
        pins: impl PinStore + 'static,
    ) -> Self {
        Self {
            name: name.to_string(),
            keypair: Arc::new(keypair.into()),
            previous: None,
            pins: Arc::new(pins),
            register: None,
            repin_hint: None,
            registration_refused: AtomicBool::new(false),
            rekey_refused: AtomicBool::new(false),
        }
    }

    /// The application is moving to this session's key from `previous`,
    /// which a daemon may still know it by. Where the session's key is
    /// refused, a socket binds with `previous` and then calls
    /// `applications.rekey`: from then on that daemon knows the application
    /// by the session's key, with everything its registration held. A daemon
    /// that will not move it (one told the application's key in its
    /// configuration) goes on binding it with `previous`, which is logged
    /// once with the daemon's reason. A daemon that does not know the name
    /// is registered with the session's key.
    pub fn moving_from(mut self, previous: impl Into<ApplicationKeypair>) -> Self {
        let previous = previous.into();
        if previous.public() != self.keypair.public() {
            self.previous = Some(Arc::new(previous));
        }
        self
    }

    /// Register (with `reason`, shown at the daemon's consent) at a daemon
    /// that does not know the name, accepting its reply only when the pinned
    /// key signed it.
    pub fn registering(mut self, reason: &str) -> Self {
        self.register = Some(reason.to_string());
        self
    }

    /// How to pin another identity, for the refusal of a daemon with
    /// another identity.
    pub fn with_repin_hint(mut self, hint: &str) -> Self {
        self.repin_hint = Some(hint.to_string());
        self
    }

    /// The application's name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// The application's public key (the one it is moving to, if it is).
    pub fn public_key(&self) -> ApplicationKey {
        self.keypair.public()
    }

    fn key(&self, which: Which) -> &Arc<ApplicationKeypair> {
        match (which, &self.previous) {
            (Which::Previous, Some(previous)) => previous,
            _ => &self.keypair,
        }
    }

    /// Run the handshake on `client` (one connection, nothing else sent on
    /// it yet; `channel` is that connection, see [`Channel`]): `hello` and
    /// `prove` against the pin, registering first if the daemon does not
    /// know the name and this policy may, and moving the daemon to this
    /// session's key where it knows the previous one
    /// ([`Session::moving_from`]). Returns once the connection is bound to
    /// the application; any error means the connection must not be used.
    pub async fn establish<C>(&self, client: &C, channel: &str) -> anyhow::Result<()>
    where
        C: Dial,
    {
        let pinned = self
            .pins
            .pinned()
            .context("read the pinned daemon identity")?;
        let mut registered = false;
        let mut lost = false;
        // The keys to prove, in order: the session's, then the one it moved
        // from; the other way round at a daemon that would not move it.
        let mut order = match (&self.previous, self.rekey_refused.load(Ordering::Acquire)) {
            (None, _) => vec![Which::Current],
            (Some(_), false) => vec![Which::Current, Which::Previous],
            (Some(_), true) => vec![Which::Previous, Which::Current],
        };
        let mut at = 0;
        loop {
            let which = order[at];
            let step = handshake(client, &self.name, self.key(which), &pinned, channel)
                .await
                .map_err(|e| self.hinted(e))
                .context("run the handshake against the pinned identity")?;
            match step {
                Step::Bound => {
                    self.pins
                        .confirm(&pinned)
                        .context("record the proved daemon identity")?;
                    match which {
                        Which::Previous if !self.rekey_refused.load(Ordering::Acquire) => {
                            self.rekey_at(client, &pinned, channel)
                                .await
                                .context("move the daemon to the application's new key")?;
                        }
                        Which::Previous => {}
                        // The daemon takes the new key now (its configuration
                        // was changed): nothing is left to move.
                        Which::Current => self.rekey_refused.store(false, Ordering::Release),
                    }
                    return Ok(());
                }
                Step::Lost if !lost => lost = true,
                Step::Lost => return Err(lost_twice()),
                Step::WrongKey if at + 1 < order.len() => at += 1,
                Step::WrongKey => return Err(wrong_key(&self.name)),
                Step::NotKnown if registered => {
                    return Err(refused(format!(
                        "the daemon does not know `{}` after registering it",
                        self.name
                    )))
                }
                Step::NotKnown => {
                    if self.register.is_none() {
                        return Err(refused(format!(
                            "the daemon does not know `{}` (it was not told at start)",
                            self.name
                        )));
                    }
                    self.register_at(client, &pinned)
                        .await
                        .map_err(|e| self.hinted(e))
                        .context("register at the pinned daemon")?;
                    registered = true;
                    order = vec![Which::Current];
                    at = 0;
                }
            }
        }
    }

    /// `applications.register` of the session's key: consent at the daemon;
    /// the reply checked against `pinned` before anything is believed of it.
    async fn register_at<C>(&self, client: &C, pinned: &ezcap::PublicKey) -> anyhow::Result<()>
    where
        C: Dial,
    {
        let Some(reason) = &self.register else {
            return Err(refused("this application does not register"));
        };
        if self.registration_refused.load(Ordering::Acquire) {
            return Err(refused(format!(
                "the daemon refused to register `{}`; restart to ask again",
                self.name
            )));
        }
        let public = self.keypair.public();
        let nonce = random_nonce().context("mint the registration's nonce")?;
        let reply = tokio::time::timeout(
            REGISTER_DEADLINE,
            stub::register(
                client.dial(),
                &self.name,
                &public.to_string(),
                reason,
                &Bytes::copy_from_slice(&nonce),
            ),
        )
        .await
        .map_err(|_| anyhow::anyhow!("no answer within {REGISTER_DEADLINE:?}"))
        .context("wait for `register`")?
        .context("invoke `register`")?;
        match reply {
            Ok(reply) => {
                verify_registration(&self.name, public, &nonce, &reply, pinned)
                    .context("check the daemon's `register` reply")?;
                tracing::info!(
                    app = %self.name,
                    app_fingerprint = %public.fingerprint(),
                    algorithm = %public.algorithm(),
                    daemon = %pinned,
                    daemon_fingerprint = %fingerprint(pinned),
                    "registered at the pinned daemon"
                );
                Ok(())
            }
            Err(d) => {
                if matches!(d, Denied::UserRejected) {
                    self.registration_refused.store(true, Ordering::Release);
                }
                Err(refused(format!(
                    "registering `{}` (key {}) was refused: {}",
                    self.name,
                    public.fingerprint(),
                    denied_text(&d)
                )))
            }
        }
    }

    /// `applications.rekey`, on a socket bound with the previous key: the
    /// daemon moves the registration to the session's key. Its refusal is
    /// not an error (the socket is bound, with the previous key), and nor is
    /// a daemon that does not answer `rekey` at all (one from before keys
    /// could be moved): either is logged once, and not asked again by this
    /// session, whose sockets bind with the previous key there from then on.
    async fn rekey_at<C>(
        &self,
        client: &C,
        pinned: &ezcap::PublicKey,
        channel: &str,
    ) -> anyhow::Result<()>
    where
        C: Dial,
    {
        let Some(previous) = &self.previous else {
            return Ok(());
        };
        let (old, new) = (previous.public(), self.keypair.public());
        let signature = sign_off_thread(
            &self.keypair,
            REKEY_DOMAIN,
            rekey_parts(&self.name, &old, &new, pinned, channel),
        )
        .await
        .context("sign `rekey`")?;
        let reply = tokio::time::timeout(
            HANDSHAKE_DEADLINE,
            stub::rekey(
                client.dial(),
                &new.to_string(),
                &Bytes::copy_from_slice(&signature),
            ),
        )
        .await;
        let not_moved = match reply {
            Ok(Ok(Ok(()))) => {
                tracing::info!(
                    app = %self.name,
                    from = %old.fingerprint(),
                    to = %new.fingerprint(),
                    algorithm = %new.algorithm(),
                    "the daemon knows the application by its new key now"
                );
                return Ok(());
            }
            Ok(Ok(Err(d))) => denied_text(&d),
            Ok(Err(err)) => format!("`rekey` failed, as at a daemon that predates it: {err:#}"),
            Err(_) => format!("no answer to `rekey` within {HANDSHAKE_DEADLINE:?}"),
        };
        if !self.rekey_refused.swap(true, Ordering::AcqRel) {
            tracing::warn!(
                app = %self.name,
                key = %old.fingerprint(),
                new_key = %new,
                "the daemon did not move the application to its new key ({not_moved}); it binds \
                 with the previous key there"
            );
        }
        Ok(())
    }

    /// A refusal for another identity, with the re-pin hint appended.
    fn hinted(&self, err: anyhow::Error) -> anyhow::Error {
        let Some(hint) = &self.repin_hint else {
            return err;
        };
        let answered = err
            .chain()
            .find_map(|e| e.downcast_ref::<Refused>())
            .and_then(|r| r.answered.map(|a| (r.message.clone(), a)));
        match answered {
            Some((message, answered)) => anyhow::Error::new(Refused {
                message: format!(
                    "{message}. {}",
                    hint.replace("{identity}", &answered.to_string())
                ),
                answered: Some(answered),
            }),
            None => err,
        }
    }
}
