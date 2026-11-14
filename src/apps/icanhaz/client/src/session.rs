// SPDX-License-Identifier: AGPL-3.0-only
//! The application's half of the authenticated handshake, and the session
//! layer the mux client runs it in.
//!
//! A socket to a daemon is anonymous when it opens. An application (a native
//! program the daemon knows by name and public key, such as witmproxy) makes
//! it its own with two ordinary calls on that socket:
//!
//! 1. `applications.hello(name, nonce-a)`: the daemon answers with its
//!    identity, its nonce and a signature over both nonces. The application
//!    checks the identity is the one it **pinned** and the signature verifies
//!    under it. A process squatting on the daemon's address knows the
//!    daemon's public key but cannot sign with it, so it fails here, and
//!    nothing else is sent to it or taken from it.
//! 2. `applications.prove(signature)`: the application's signature over the
//!    daemon's nonce binds the *connection* to the application at the daemon.
//!
//! [`Session`] is that handshake as a policy a [`crate::MuxClient`] runs on
//! every socket it opens, before any other call goes out on it: a reconnect
//! proves again, and a socket whose daemon fails the check is dropped
//! without carrying anything else. Where the pin comes from is the
//! application's ([`PinStore`]): the ready line of a child it started (a
//! [`FixedPin`]), or what a daemon somebody else runs answered when the
//! application registered there, on first contact (trust on first use).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context as _;
use bytes::Bytes;
use sha2::{Digest as _, Sha256};
use wrpc_transport::Invoke;

use crate::applications as stub;
use crate::bindings::broker::icanhaz::nocap::types::Denied;

/// What the daemon signs in `hello`: this domain, then the name, the
/// application's nonce and the daemon's. The domains keep a signature made
/// for one step from being valid for the other, or for a certificate.
pub const HELLO_DOMAIN: &[u8] = b"icanhaz-app-hello-v1";
/// What the application signs in `prove`: this domain, then the name, the
/// daemon's nonce and the application's (the reverse order of `hello`).
pub const PROVE_DOMAIN: &[u8] = b"icanhaz-app-prove-v1";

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
    let digest = Sha256::digest(key.as_bytes());
    digest[..8]
        .chunks(2)
        .map(|pair| format!("{:02x}{:02x}", pair[0], pair[1]))
        .collect::<Vec<_>>()
        .join("-")
}

fn random_nonce() -> anyhow::Result<[u8; NONCE_LEN]> {
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce).map_err(|e| anyhow::anyhow!("no randomness: {e}"))?;
    Ok(nonce)
}

// ==============================================================================
// Refusals
// ==============================================================================

/// The daemon was reached and is not to be trusted, or would not have this
/// application: its identity is not the pinned one, its signature does not
/// verify, it refused the proof or the registration. Distinct from a daemon
/// that could not be reached (any other error), because the remedy differs:
/// a refusal does not go away by trying again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    /// What happened, for a person.
    pub message: String,
    /// The identity the daemon answered as, when that was the refusal (not
    /// the pinned one): what the operator re-pins to if they replaced the
    /// daemon on purpose.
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

// ==============================================================================
// The handshake, on one connection
// ==============================================================================

/// Establish a session as `name` on `client`'s connection: `hello`, check
/// the daemon's signature against `pinned_daemon_key` (the identity
/// `register` returned, or the one a child's ready line gave), then `prove`
/// with `keypair`. Adopt nothing from a connection this fails on. Every
/// failure the daemon's answer caused is a [`Refused`].
pub async fn session<C>(
    client: &C,
    cx: C::Context,
    name: &str,
    keypair: &ezcap::Keypair,
    pinned_daemon_key: &ezcap::PublicKey,
) -> anyhow::Result<()>
where
    C: Invoke,
    C::Context: Clone,
{
    match handshake(client, cx, name, keypair, pinned_daemon_key)
        .await
        .context("run the handshake")?
    {
        Ok(()) => Ok(()),
        Err(step) => Err(refused(format!("`{}` refused: not-authorized", step.0))),
    }
}

/// A handshake step the daemon answered `not-authorized`: for `hello`, the
/// daemon does not know the name (never registered, or removed at the tray).
struct NotKnown(&'static str);

async fn handshake<C>(
    client: &C,
    cx: C::Context,
    name: &str,
    keypair: &ezcap::Keypair,
    pinned: &ezcap::PublicKey,
) -> anyhow::Result<Result<(), NotKnown>>
where
    C: Invoke,
    C::Context: Clone,
{
    let nonce_a = random_nonce().context("mint the application's nonce")?;
    let hello = tokio::time::timeout(
        HANDSHAKE_DEADLINE,
        stub::hello(client, cx.clone(), name, &Bytes::copy_from_slice(&nonce_a)),
    )
    .await
    .map_err(|_| anyhow::anyhow!("`hello` was not answered within {HANDSHAKE_DEADLINE:?}"))?
    .context("invoke `hello`")?;
    let hello = match hello {
        Ok(hello) => hello,
        Err(Denied::NotAuthorized) => return Ok(Err(NotKnown("hello"))),
        Err(d) => return Err(refused(format!("`hello` refused: {}", denied_text(&d)))),
    };
    let nonce_d =
        verify_hello(name, &nonce_a, &hello, pinned).context("check the daemon's `hello`")?;
    let signature = keypair.sign_message(PROVE_DOMAIN, &[name.as_bytes(), &nonce_d, &nonce_a]);
    let proved = tokio::time::timeout(
        HANDSHAKE_DEADLINE,
        stub::prove(client, cx, &Bytes::copy_from_slice(&signature)),
    )
    .await
    .map_err(|_| anyhow::anyhow!("`prove` was not answered within {HANDSHAKE_DEADLINE:?}"))?
    .context("invoke `prove`")?;
    match proved {
        Ok(()) => Ok(Ok(())),
        // The daemon is the pinned one (its `hello` verified) and does not
        // accept this key under the name: another key is registered there.
        Err(d) => Err(refused(format!(
            "`prove` refused ({}): the daemon has another key registered as `{name}`",
            denied_text(&d)
        ))),
    }
}

/// The client's check of the daemon's `hello`: the identity it answered as
/// is the pinned one, and its signature over the name and both nonces
/// verifies against that key. Returns the daemon's nonce, to sign in `prove`.
/// A mismatch is a [`Refused`].
pub fn verify_hello(
    name: &str,
    nonce_a: &[u8; NONCE_LEN],
    hello: &stub::DaemonHello,
    pinned_daemon_key: &ezcap::PublicKey,
) -> anyhow::Result<[u8; NONCE_LEN]> {
    let identity: ezcap::PublicKey = hello
        .identity
        .parse()
        .map_err(|e| refused(format!("the daemon's identity does not parse: {e}")))?;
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
        &[name.as_bytes(), nonce_a, &nonce_d],
        &hello.signature,
    ) {
        return Err(refused(
            "the daemon's `hello` signature does not verify against the pinned key",
        ));
    }
    Ok(nonce_d)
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
// Pins
// ==============================================================================

/// Where an application keeps the daemon identity it trusts.
pub trait PinStore: Send + Sync {
    /// The pinned identity, if one is. An error (a pin file that does not
    /// read) refuses the connection: it is never taken for "nothing pinned",
    /// which would trust whoever answers next.
    fn pinned(&self) -> anyhow::Result<Option<ezcap::PublicKey>>;
    /// Pin `identity` (first contact). Only called when nothing is pinned.
    fn pin(&self, identity: &ezcap::PublicKey) -> anyhow::Result<()>;
}

/// An identity known before connecting: what a child daemon printed on its
/// ready line, read from the pipe of the process the application started.
#[derive(Clone, Copy, Debug)]
pub struct FixedPin(pub ezcap::PublicKey);

impl PinStore for FixedPin {
    fn pinned(&self) -> anyhow::Result<Option<ezcap::PublicKey>> {
        Ok(Some(self.0))
    }

    fn pin(&self, _: &ezcap::PublicKey) -> anyhow::Result<()> {
        anyhow::bail!("a fixed pin is never replaced")
    }
}

// ==============================================================================
// The session layer
// ==============================================================================

/// An application's session policy for a [`crate::MuxClient`]: who it is,
/// its key, the daemon identity it trusts, and whether it may register.
pub struct Session {
    name: String,
    keypair: ezcap::Keypair,
    pins: Arc<dyn PinStore>,
    /// `Some(reason)`: register at the daemon when nothing is pinned yet
    /// (first contact). `None` (a child, which is told its owner at start):
    /// never.
    register: Option<String>,
    /// Also register when the pinned daemon does not know the name, once:
    /// the operator just re-pinned (a fresh daemon, or one the application
    /// was removed from at the tray). Otherwise a daemon that does not know
    /// the name is refused with nothing more sent: until its identity is
    /// proved, a registration would go to whoever answers the address.
    reregister_once: AtomicBool,
    /// Appended to a refusal for a daemon whose identity is not the pinned
    /// one: how the operator re-pins, if they replaced it on purpose.
    /// `{identity}` is replaced by the identity the daemon answered as.
    repin_hint: Option<String>,
    /// The human at the daemon refused the registration: not asked again by
    /// this process (every reconnect would raise the same question).
    registration_refused: AtomicBool,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("name", &self.name)
            .field("key", &self.keypair.public().to_string())
            .field("registers", &self.register.is_some())
            .finish_non_exhaustive()
    }
}

impl Session {
    /// A session as `name` under `keypair`, trusting what `pins` holds.
    pub fn new(name: &str, keypair: ezcap::Keypair, pins: impl PinStore + 'static) -> Self {
        Self {
            name: name.to_string(),
            keypair,
            pins: Arc::new(pins),
            register: None,
            reregister_once: AtomicBool::new(false),
            repin_hint: None,
            registration_refused: AtomicBool::new(false),
        }
    }

    /// Register (with `reason`, shown at the daemon's consent) on first
    /// contact, and pin the identity the daemon answers with.
    pub fn registering(mut self, reason: &str) -> Self {
        self.register = Some(reason.to_string());
        self
    }

    /// The pin was just set by the operator: if the pinned daemon does not
    /// know the name, register there (once), accepting the answer only from
    /// the pinned identity. Needs [`Session::registering`].
    pub fn reregistering_once(self) -> Self {
        self.reregister_once.store(true, Ordering::Release);
        self
    }

    /// How to re-pin, for the refusal of a daemon with another identity
    /// (and of a pinned daemon that does not know the name).
    pub fn with_repin_hint(mut self, hint: &str) -> Self {
        self.repin_hint = Some(hint.to_string());
        self
    }

    /// The application's name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// The application's public key.
    pub fn public_key(&self) -> ezcap::PublicKey {
        self.keypair.public()
    }

    /// Run the handshake on `client` (one connection, nothing else sent on
    /// it yet): register first if this policy says to, then `hello`/`prove`.
    /// Returns once the connection is bound to the application; any error
    /// means the connection must not be used.
    pub async fn establish<C>(&self, client: &C) -> anyhow::Result<()>
    where
        C: Invoke<Context = ()>,
    {
        let pinned = match self
            .pins
            .pinned()
            .context("read the pinned daemon identity")?
        {
            Some(pinned) => pinned,
            None => {
                let identity = self
                    .register_at(client)
                    .await
                    .context("register at the daemon (first contact)")?;
                self.pins
                    .pin(&identity)
                    .context("pin the daemon's identity")?;
                tracing::info!(
                    app = %self.name,
                    app_fingerprint = %fingerprint(&self.keypair.public()),
                    daemon = %identity,
                    daemon_fingerprint = %fingerprint(&identity),
                    "registered at the daemon and pinned its identity (first contact)"
                );
                identity
            }
        };
        let first = handshake(client, (), &self.name, &self.keypair, &pinned)
            .await
            .map_err(|e| self.hinted(e))
            .context("run the handshake against the pinned identity")?;
        if first.is_ok() {
            return Ok(());
        }
        // The address does not know this name, and nothing has shown it is
        // the pinned daemon: register again only when the operator just
        // re-pinned, and accept the answer only from the pinned identity.
        if self.register.is_none() || !self.reregister_once.load(Ordering::Acquire) {
            let mut msg = format!(
                "the daemon does not know `{}` (removed there, or another daemon at this \
                 address); nothing more was sent to it",
                self.name
            );
            if let (Some(hint), Some(_)) = (&self.repin_hint, &self.register) {
                msg.push_str(". ");
                msg.push_str(&hint.replace("{identity}", &pinned.to_string()));
            }
            return Err(refused(msg));
        }
        let identity = self
            .register_at(client)
            .await
            .context("register again at the re-pinned daemon")?;
        if identity != pinned {
            return Err(self.hinted(mismatch(&identity, &pinned)));
        }
        match handshake(client, (), &self.name, &self.keypair, &pinned)
            .await
            .context("run the handshake after registering")?
        {
            Ok(()) => {
                self.reregister_once.store(false, Ordering::Release);
                Ok(())
            }
            Err(step) => Err(refused(format!(
                "`{}` refused after registering: not-authorized",
                step.0
            ))),
        }
    }

    /// `applications.register`: consent at the daemon; its identity back.
    async fn register_at<C>(&self, client: &C) -> anyhow::Result<ezcap::PublicKey>
    where
        C: Invoke<Context = ()>,
    {
        let Some(reason) = &self.register else {
            return Err(refused("no daemon identity is pinned"));
        };
        if self.registration_refused.load(Ordering::Acquire) {
            return Err(refused(format!(
                "the daemon refused to register `{}`; restart to ask again",
                self.name
            )));
        }
        let reply = tokio::time::timeout(
            REGISTER_DEADLINE,
            stub::register(
                client,
                (),
                &self.name,
                &self.keypair.public().to_string(),
                reason,
            ),
        )
        .await
        .map_err(|_| anyhow::anyhow!("`register` was not answered within {REGISTER_DEADLINE:?}"))?
        .context("invoke `register`")?;
        match reply {
            Ok(identity) => identity
                .parse()
                .map_err(|e| refused(format!("the daemon's identity does not parse: {e}"))),
            Err(d) => {
                if matches!(d, Denied::UserRejected) {
                    self.registration_refused.store(true, Ordering::Release);
                }
                Err(refused(format!(
                    "registering `{}` (key {}) was refused: {}",
                    self.name,
                    fingerprint(&self.keypair.public()),
                    denied_text(&d)
                )))
            }
        }
    }

    /// A refusal for another identity, with the re-pin hint appended.
    fn hinted(&self, err: anyhow::Error) -> anyhow::Error {
        let Some(hint) = &self.repin_hint else {
            return err;
        };
        match err.downcast_ref::<Refused>() {
            Some(Refused {
                message,
                answered: Some(answered),
            }) => anyhow::Error::new(Refused {
                message: format!(
                    "{message}. {}",
                    hint.replace("{identity}", &answered.to_string())
                ),
                answered: Some(*answered),
            }),
            _ => err,
        }
    }
}
