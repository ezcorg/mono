// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz:nocap/applications` over wRPC: a native program (witmproxy)
//! registers a public key under a name, proves it on each connection, declares
//! the capability kinds it provides as WIT, and holds its grants here, so the
//! tray lists, narrows and revokes them and a restart keeps them. The program
//! keeps admitting calls in-process from a mirror it reconciles through
//! `held` and the `changes` long-poll.
//!
//! The rules this module enforces, each with a test in `applications_tests`:
//!
//! - **Identity is a key, never a secret.** `hello` signs the application's
//!   nonce with the daemon's key (so a port squatter cannot impersonate the
//!   daemon); `prove` checks the application's signature over the daemon's
//!   nonce (single use) and binds the *connection* in [`AppSessions`]. A
//!   context with an origin (a page) or a peer key (a remote) never binds;
//!   one with no connection id cannot.
//! - **Every call past the handshake needs a bound session** and acts only
//!   on grants whose `app` is the session's application.
//! - **Names are not prefixes.** `[a-z0-9-]{1,32}`, minus the principal kinds
//!   and schemes a principal id could start with; a registered name with
//!   another key is refused without a prompt; removing an application
//!   revokes what it holds, so a later registrant inherits nothing.
//! - **Declarations are immutable by digest.** A grant names the digest its
//!   scope was checked against; changed WIT is a new declaration beside the
//!   old one, which is forgotten once no grant names it.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{bail, Context as _};
use base64::Engine as _;
use bytes::Bytes;
use futures::stream::select_all;
use futures::StreamExt as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::broker::{
    provided_env_key, scope_from_wire, BrokerProvider, CapabilityKind, Change, ForApplication,
    GrantStore, HeldGrant, Holder, Want,
};
use crate::{AppSessions, AsOrigin};

/// The `applications-wrpc` bindings, generated once in `icanhaz-client`
/// (sharing the broker's `capability-kind`, `denied` and `scope`), so the
/// handler here and an application's client share their types.
pub mod bindings {
    pub use icanhaz_client::bindings::applications::*;
}

/// The generated wRPC **client** stubs (`hello`, `prove`, `register`, …).
pub use bindings::icanhaz::nocap::applications as client;

use crate::broker::bindings::ezco::ezcap::types::Scope as ScopeWire;
use crate::broker::bindings::icanhaz::nocap::types::Denied;
use bindings::exports::icanhaz::nocap::applications::{
    Change as ChangeWire, ChangeBatch, Cursor as CursorWire, DaemonHello, Declaration,
    HeldGrant as HeldWire, Holdings, Registration, State as StateWire,
};

// ==============================================================================
// Limits and names
// ==============================================================================

/// The handshake's wire constants, the fingerprint both sides print, and
/// the application's half of the handshake live with the client (what an
/// application links without the broker); the handler here signs and checks
/// the same bytes.
pub use icanhaz_client::session::{
    fingerprint, session, verify_hello, verify_registration, HELLO_DOMAIN, NONCE_LEN, PROVE_DOMAIN,
    REGISTER_DOMAIN,
};

/// The most bytes a declaration's WIT package may have.
pub const MAX_DECLARATION_BYTES: usize = 256 * 1024;
/// The most kinds one declaration may name, typed and opaque together.
pub const MAX_DECLARED_KINDS: usize = 64;

/// The longest a `changes` long-poll waits.
pub const MAX_WAIT_MS: u32 = 30_000;

/// How long a `changes` call asking for `wait_ms` waits at most.
pub fn long_poll_wait(wait_ms: u32) -> Duration {
    Duration::from_millis(u64::from(wait_ms.min(MAX_WAIT_MS)))
}

/// Handshakes started and not finished, one per connection. A pending
/// `hello` is dropped when its connection closes (the transport's
/// [`AppSessions::forget`] runs this registry's hook), when its `prove`
/// arrives, and [`PENDING_TTL`] after it was made. The table is bounded:
/// when it is full a new `hello` is refused (`quota`) rather than an old
/// one evicted (re-review D4: a flood of hellos used to push the real
/// application's out, and its `prove` was then refused as if its key were
/// wrong).
const MAX_PENDING: usize = 4096;

/// How long a `hello` waits for its `prove`. The application sends it at
/// once; a pending entry older than this is a socket that went quiet.
const PENDING_TTL: Duration = Duration::from_secs(10);

/// Names an application may not take: the principal kinds and the schemes a
/// principal id begins with, so nothing reads one as another, and `local`,
/// the anonymous peer.
pub const RESERVED_NAMES: &[&str] = &["local", "http", "https", "ws", "wss", "iroh", "peer"];

/// Whether `name` may be registered: `[a-z0-9-]{1,32}`, not reserved.
pub fn valid_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 32 {
        return Err("an application name is 1 to 32 characters".to_string());
    }
    if !name
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("an application name is lowercase letters, digits and `-`".to_string());
    }
    if RESERVED_NAMES.contains(&name) {
        return Err(format!("`{name}` is reserved"));
    }
    Ok(())
}

/// Whether `subject` may name what a grant is for: what a plugin id is,
/// `[A-Za-z0-9@/_.:+-]{1,128}` (host review m49/9). A subject is shown at
/// consent beside the application's name, so it is an identifier, not text:
/// with only control characters excluded, a bidi override or a zero-width
/// character made `@ezco/\u{202e}stroh` read as another plugin there.
pub fn valid_subject(subject: &str) -> Result<(), String> {
    if subject.is_empty() || subject.len() > 128 {
        return Err("a subject is 1 to 128 characters".to_string());
    }
    if !subject
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"@/_.:+-".contains(&b))
    {
        return Err(
            "a subject is ASCII letters, digits and `@ / _ . : + -` (a plugin id)".to_string(),
        );
    }
    Ok(())
}

fn random_nonce() -> anyhow::Result<[u8; NONCE_LEN]> {
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce)
        .map_err(|e| anyhow::anyhow!("no randomness: {e}"))
        .context("read random bytes")?;
    Ok(nonce)
}

// ==============================================================================
// The registry
// ==============================================================================

/// Why `state` is never poisoned: nothing that can panic runs while it is
/// held (its sections are table edits). Were it poisoned anyway, the
/// handshake and binding tables would be unknown, so the call fails rather
/// than recover them.
const STATE_LOCK: &str = "nothing panics while holding the applications' state";
/// Why `registry` is never poisoned: a leaf lock over plain map edits.
const REGISTRY_LOCK: &str = "nothing panics while holding the applications' registry";
/// Why a test hook's lock is never poisoned: the hooks are set and read.
#[cfg(test)]
const HOOK_LOCK: &str = "nothing panics while holding a test hook";

// Three locks, always taken in this order and never the other way round:
// `state` (declarations, handshakes, bound connections), then the grant
// store, then `registry` (names, keys, generations). `registry` is a leaf:
// nothing is locked while it is held, which is what lets the grant store
// ask it, under its own lock, whether a registration still stands.

struct Registered {
    key: ezcap::PublicKey,
    /// Given at start from configuration (`ICANHAZ_APPLICATION`): it cannot
    /// be registered over, and comes back at the next start whatever the
    /// tray did.
    configured: bool,
    /// Which registration of the name this is. A session is bound to a
    /// generation, not a name: once the name is removed and registered
    /// again, the old socket is no one.
    generation: u64,
}

#[derive(Default)]
struct Registry {
    by_name: HashMap<String, Registered>,
    next_generation: u64,
}

impl Registry {
    fn insert(&mut self, name: &str, key: ezcap::PublicKey, configured: bool) -> u64 {
        self.next_generation += 1;
        let generation = self.next_generation;
        self.by_name.insert(
            name.to_string(),
            Registered {
                key,
                configured,
                generation,
            },
        );
        generation
    }

    fn generation(&self, name: &str) -> Option<u64> {
        self.by_name.get(name).map(|r| r.generation)
    }
}

/// A declaration as it persists (`broker/appdecl:<app>:<digest>`).
#[derive(Clone, Serialize, Deserialize)]
struct Declared {
    digest: String,
    kinds: Vec<String>,
    opaque: Vec<String>,
    /// Order of declaration: the highest is the application's current one.
    seq: u64,
    /// The WIT package, base64: environments are rebuilt from it at restore.
    wit: String,
}

/// A registration as it persists (`broker/app:<name>`). A configured
/// application's key is recorded too (`configured`), not to register it (the
/// configuration does that each start) but so a start can tell that the key
/// changed, or that the application is no longer configured, and treat what
/// the old registration held as removed.
#[derive(Serialize, Deserialize)]
struct RegisteredRow {
    key: ezcap::PublicKey,
    #[serde(default)]
    configured: bool,
}

struct Pending {
    /// The connection as the transport named it when `hello` came.
    channel: String,
    /// When `hello` came: past [`PENDING_TTL`] the entry answers nothing.
    at: std::time::Instant,
    name: String,
    nonce_a: [u8; NONCE_LEN],
    nonce_d: [u8; NONCE_LEN],
}

#[derive(Default)]
struct State {
    /// By application, then digest.
    declarations: HashMap<String, HashMap<String, Declared>>,
    next_seq: u64,
    pending: HashMap<u64, Pending>,
    /// The connections in `pending`, oldest first; always the same set.
    pending_order: VecDeque<u64>,
    /// Connections a `prove` bound, with the registration generation it
    /// proved. A session is valid only while this matches the registry.
    bound: HashMap<u64, (String, u64)>,
    /// Names whose stored registration had another key than configuration
    /// gives now: what the old registration held is revoked once grants are
    /// restored ([`Applications::settle`]).
    superseded: HashSet<String>,
}

impl State {
    fn current(&self, app: &str) -> Option<&Declared> {
        self.declarations
            .get(app)
            .and_then(|by_digest| by_digest.values().max_by_key(|d| d.seq))
    }

    fn drop_pending(&mut self, conn: u64) {
        if self.pending.remove(&conn).is_some() {
            self.pending_order.retain(|c| *c != conn);
        }
    }

    /// Drop the pending entries older than `ttl` (the order is oldest
    /// first, so they are at the front).
    fn expire_pending(&mut self, ttl: Duration) {
        while let Some(conn) = self.pending_order.front().copied() {
            match self.pending.get(&conn) {
                Some(p) if p.at.elapsed() < ttl => break,
                _ => {
                    self.pending.remove(&conn);
                    self.pending_order.pop_front();
                }
            }
        }
    }

    fn drop_pending_of(&mut self, name: &str) {
        let conns: Vec<u64> = self
            .pending
            .iter()
            .filter(|(_, p)| p.name == name)
            .map(|(c, _)| *c)
            .collect();
        for conn in conns {
            self.drop_pending(conn);
        }
    }
}

/// What the tray lists of an application.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ApplicationView {
    /// The registered name (`witmproxy`).
    pub name: String,
    /// Its key's fingerprint ([`fingerprint`]), which the program prints too.
    pub fingerprint: String,
    /// Given in the daemon's configuration: removing it lasts until the
    /// next start.
    pub configured: bool,
    /// How many live grants it holds.
    pub grants: usize,
}

/// The applications registry and the `icanhaz:nocap/applications` handler.
/// Clones share one registry.
#[derive(Clone)]
pub struct Applications {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for Applications {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<String> = self.registry().by_name.keys().cloned().collect();
        f.debug_struct("Applications")
            .field("registered", &names)
            .finish_non_exhaustive()
    }
}

struct Inner {
    broker: BrokerProvider,
    sessions: AppSessions,
    db: Mutex<Option<crate::store::Store>>,
    state: Mutex<State>,
    registry: Arc<Mutex<Registry>>,
    max_pending: std::sync::atomic::AtomicUsize,
    pending_ttl: Mutex<Duration>,
    #[cfg(test)]
    hooks: TestHooks,
}

/// Points in the handler a test can wait at or act in, so it awaits a state
/// rather than sleeping.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct TestHooks {
    /// Bumped as a `changes` long-poll starts waiting.
    pub waiting: Mutex<Option<tokio::sync::watch::Sender<usize>>>,
    /// Run with the token `request-for` issued, before it replies.
    pub after_issue: Mutex<Option<Box<dyn Fn(&str) + Send + Sync>>>,
}

impl Applications {
    /// A registry issuing through `broker` (its grant store, consent, hosts
    /// and component store), binding connections in `sessions`: the table
    /// the transports read when they build each invocation's context.
    pub fn new(broker: BrokerProvider, sessions: AppSessions) -> Self {
        let apps = Applications {
            inner: Arc::new(Inner {
                broker,
                sessions: sessions.clone(),
                db: Mutex::new(None),
                state: Mutex::new(State::default()),
                registry: Arc::new(Mutex::new(Registry::default())),
                max_pending: std::sync::atomic::AtomicUsize::new(MAX_PENDING),
                pending_ttl: Mutex::new(PENDING_TTL),
                #[cfg(test)]
                hooks: TestHooks::default(),
            }),
        };
        // A closed socket's pending `hello` and binding go with it. Weak, so
        // the session table does not keep the registry alive.
        let weak = Arc::downgrade(&apps.inner);
        sessions.on_forget(Arc::new(move |conn| {
            if let Some(inner) = weak.upgrade() {
                let mut state = inner.state.lock().expect(STATE_LOCK);
                state.drop_pending(conn);
                state.bound.remove(&conn);
            }
        }));
        apps
    }

    #[cfg(test)]
    pub(crate) fn hooks(&self) -> &TestHooks {
        &self.inner.hooks
    }

    #[cfg(test)]
    pub(crate) fn set_pending_ttl(&self, ttl: Duration) {
        *self
            .inner
            .pending_ttl
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = ttl;
    }

    fn pending_ttl(&self) -> Duration {
        // A plain value: a panic elsewhere cannot have half-written it.
        *self
            .inner
            .pending_ttl
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(test)]
    pub(crate) fn set_max_pending(&self, n: usize) {
        self.inner
            .max_pending
            .store(n, std::sync::atomic::Ordering::Relaxed);
    }

    fn grants(&self) -> &Arc<Mutex<GrantStore>> {
        self.inner.broker.grants()
    }

    /// The grant store, locked (see [`crate::broker::lock_store`]).
    fn store(&self) -> std::sync::MutexGuard<'_, GrantStore> {
        crate::broker::lock_store(self.grants())
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.inner.state.lock().expect(STATE_LOCK)
    }

    fn registry(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.inner.registry.lock().expect(REGISTRY_LOCK)
    }

    fn db(&self) -> Option<crate::store::Store> {
        // A plain handle: a panic elsewhere cannot have half-written it.
        self.inner
            .db
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Register `name` under `key` from the daemon's configuration: no
    /// prompt (whoever configures the daemon decides). Its key is recorded
    /// at [`Applications::restore`] so a later start can tell it changed.
    pub fn configure(&self, name: &str, key: ezcap::PublicKey) -> anyhow::Result<()> {
        valid_name(name)
            .map_err(|e| anyhow::anyhow!(e))
            .context("check the configured application's name")?;
        let mut registry = self.registry();
        if let Some(existing) = registry.by_name.get(name) {
            if existing.key != key {
                bail!("application `{name}` is configured twice, with two keys");
            }
            return Ok(());
        }
        registry.insert(name, key, true);
        Ok(())
    }

    /// Bring back registered applications and their declarations from
    /// `store`, install the declarations' environments in the grant store,
    /// and persist every later change there. Call this **before**
    /// [`GrantStore::restore`] (a persisted grant of a provided kind whose
    /// environment is not there is dropped), and [`Applications::settle`]
    /// after it. A declaration that no longer builds is dropped with a
    /// warning (and its grants with it).
    ///
    /// A stored registration loses to configuration: a configured key that
    /// differs from the stored one is a removal of the old registration (its
    /// declarations are dropped here, its grants in `settle`), and a row
    /// recording a configured application that is no longer configured is
    /// dropped the same way.
    pub async fn restore(&self, store: &crate::store::Store) {
        *self.inner.db.lock().unwrap_or_else(|e| e.into_inner()) = Some(store.clone());
        let apps = store
            .state_list("broker", "app:")
            .await
            .unwrap_or_else(|err| {
                tracing::warn!(?err, "could not read registered applications");
                Vec::new()
            });
        let decls = store
            .state_list("broker", "appdecl:")
            .await
            .unwrap_or_else(|err| {
                tracing::warn!(?err, "could not read application declarations");
                Vec::new()
            });
        let mut stale = Vec::new();
        let configured: Vec<(String, ezcap::PublicKey)> = {
            let mut state = self.state();
            {
                let mut registry = self.registry();
                for (key, bytes) in apps {
                    let name = key.trim_start_matches("app:").to_string();
                    let Ok(row) = serde_json::from_slice::<RegisteredRow>(&bytes) else {
                        stale.push(key);
                        continue;
                    };
                    if valid_name(&name).is_err() {
                        stale.push(key);
                        continue;
                    }
                    match registry.by_name.get(&name) {
                        Some(now) if now.configured => {
                            if now.key != row.key {
                                tracing::warn!(app = %name, "configured with another key than last run: the old registration's grants are revoked");
                                state.superseded.insert(name);
                            }
                        }
                        Some(_) => {}
                        None if row.configured => {
                            // Configured last run, not now: removed.
                            tracing::info!(app = %name, "no longer configured: its grants are revoked");
                            stale.push(key);
                        }
                        None => {
                            registry.insert(&name, row.key, false);
                        }
                    }
                }
            }
            for (key, bytes) in decls {
                let Some((app, digest)) = key
                    .strip_prefix("appdecl:")
                    .and_then(|rest| rest.split_once(':'))
                    .map(|(a, d)| (a.to_string(), d.to_string()))
                else {
                    stale.push(key);
                    continue;
                };
                let Ok(decl) = serde_json::from_slice::<Declared>(&bytes) else {
                    stale.push(key);
                    continue;
                };
                let registered = self.registry().by_name.contains_key(&app);
                if !registered || state.superseded.contains(&app) || decl.digest != digest {
                    stale.push(key);
                    continue;
                }
                let wit = match base64::engine::general_purpose::STANDARD.decode(&decl.wit) {
                    Ok(wit) => wit,
                    Err(_) => {
                        stale.push(key);
                        continue;
                    }
                };
                if let Err(err) = self.install(&app, &digest, &wit, &decl.kinds, &decl.opaque) {
                    tracing::warn!(%app, %digest, ?err, "a stored declaration no longer builds; dropped");
                    stale.push(key);
                    continue;
                }
                state.next_seq = state.next_seq.max(decl.seq + 1);
                state
                    .declarations
                    .entry(app)
                    .or_default()
                    .insert(digest, decl);
            }
            self.registry()
                .by_name
                .iter()
                .filter(|(_, r)| r.configured)
                .map(|(n, r)| (n.clone(), r.key))
                .collect()
        };
        for key in stale {
            if let Err(err) = store.state_delete("broker", &key).await {
                tracing::warn!(?err, key, "could not delete a stale application row");
            }
        }
        // Record the configured keys, for the next start to compare.
        for (name, key) in configured {
            let row = RegisteredRow {
                key,
                configured: true,
            };
            match serde_json::to_vec(&row) {
                Ok(bytes) => {
                    if let Err(err) = store
                        .state_set("broker", &format!("app:{name}"), &bytes)
                        .await
                    {
                        tracing::warn!(?err, app = %name, "could not record a configured application's key");
                    }
                }
                Err(err) => tracing::warn!(?err, "could not encode a registration"),
            }
        }
    }

    /// After [`GrantStore::restore`]: revoke every grant held for an
    /// application that is not registered now (removed, no longer
    /// configured) or whose registration was superseded by another key, then
    /// forget declarations no grant names. Answers once durable.
    pub async fn settle(&self) -> Result<(), String> {
        let (registered, superseded) = {
            let mut state = self.state();
            let superseded = std::mem::take(&mut state.superseded);
            let registered: HashSet<String> = self.registry().by_name.keys().cloned().collect();
            (registered, superseded)
        };
        let revoked = GrantStore::revoke_unregistered(self.grants(), |app| {
            registered.contains(app) && !superseded.contains(app)
        })
        .await?;
        if revoked > 0 {
            tracing::info!(revoked, "grants of unregistered applications revoked");
        }
        self.prune_all().await;
        Ok(())
    }

    /// Build and install the environments of one declaration. Called with
    /// `state` held (the lock order allows the grant store under it).
    fn install(
        &self,
        app: &str,
        digest: &str,
        wit: &[u8],
        kinds: &[String],
        opaque: &[String],
    ) -> Result<(), Denied> {
        // Build every environment before installing any, so a declaration
        // is all or nothing.
        let mut envs = Vec::new();
        if !kinds.is_empty() {
            let resolve = ezcap::env::resolve_package(wit)
                .map_err(|e| Denied::Unsupported(format!("not a binary WIT package: {e}")))?;
            for kind in kinds {
                let env = ezcap::CallEnv::for_kind(&resolve, &ezcap::Kind::new(kind.as_str()))
                    .map_err(|e| Denied::InvalidScope(format!("`{kind}`: {e}")))?;
                envs.push((provided_env_key(app, digest, kind), env));
            }
        }
        let mut grants = self.store();
        for (key, env) in envs {
            // An environment already there is never replaced: a live grant
            // may be admitting under it.
            if grants.has_environment(&key) {
                continue;
            }
            grants
                .add_environment(&key, env)
                .map_err(Denied::InvalidScope)?;
        }
        for kind in opaque {
            grants.add_opaque(&provided_env_key(app, digest, kind));
        }
        Ok(())
    }

    /// Forget declarations of `app` other than its current one that no live
    /// grant names any more: nothing ever replaces a membrane under a live
    /// grant, so an old one goes only once it is unused. The daemon calls
    /// this after restoring grants; `declare` after each new declaration.
    pub async fn prune(&self, app: &str) {
        let removed: Vec<String> = {
            let mut state = self.state();
            let current = state.current(app).map(|d| d.digest.clone());
            let Some(by_digest) = state.declarations.get_mut(app) else {
                return;
            };
            let mut grants = self.store();
            let unused: Vec<String> = by_digest
                .values()
                .filter(|d| Some(&d.digest) != current.as_ref())
                .filter(|d| {
                    !d.kinds
                        .iter()
                        .chain(&d.opaque)
                        .any(|k| grants.names_key(&provided_env_key(app, &d.digest, k)))
                })
                .map(|d| d.digest.clone())
                .collect();
            for digest in &unused {
                if let Some(d) = by_digest.remove(digest) {
                    for k in d.kinds.iter().chain(&d.opaque) {
                        grants.remove_environment(&provided_env_key(app, digest, k));
                    }
                }
            }
            unused
        };
        if let Some(db) = self.db() {
            for digest in removed {
                let key = format!("appdecl:{app}:{digest}");
                if let Err(err) = db.state_delete("broker", &key).await {
                    tracing::warn!(?err, key, "could not delete an unused declaration");
                }
            }
        }
    }

    /// [`Applications::prune`] for every application.
    pub async fn prune_all(&self) {
        let apps: Vec<String> = self.state().declarations.keys().cloned().collect();
        for app in apps {
            self.prune(&app).await;
        }
    }

    /// The registered applications, for the tray.
    pub fn list(&self) -> Vec<ApplicationView> {
        let names: Vec<(String, ezcap::PublicKey, bool)> = self
            .registry()
            .by_name
            .iter()
            .map(|(n, r)| (n.clone(), r.key, r.configured))
            .collect();
        let grants = self.store();
        let mut list: Vec<ApplicationView> = names
            .into_iter()
            .map(|(name, key, configured)| ApplicationView {
                fingerprint: fingerprint(&key),
                configured,
                grants: grants.held(&name).len(),
                name,
            })
            .collect();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list
    }

    /// Remove an application (the tray's "remove"): every connection bound
    /// to it is no one from now on, every grant it holds is revoked, its
    /// change log, declarations and key are forgotten, and their rows
    /// deleted, so whoever registers the name next inherits nothing. Returns
    /// whether it was registered, once the revocations are durable, or the
    /// write's failure.
    pub async fn remove(&self, name: &str) -> Result<bool, String> {
        // The registration goes first: a `request-for` waiting at consent
        // checks it under the grant store's lock at issue, so it either
        // issued before this (and is revoked below) or is refused.
        let was = self.registry().by_name.remove(name).is_some();
        self.inner.sessions.forget_app(name);
        let digests = {
            let mut state = self.state();
            state.drop_pending_of(name);
            state.bound.retain(|_, (app, _)| app != name);
            state.declarations.remove(name).unwrap_or_default()
        };
        let flush = {
            let mut grants = self.store();
            let mark = grants.write_mark();
            for token in grants.tokens_held(name, None) {
                grants.revoke(&token);
            }
            for d in digests.values() {
                for k in d.kinds.iter().chain(&d.opaque) {
                    grants.remove_environment(&provided_env_key(name, &d.digest, k));
                }
            }
            grants.forget_feed(name);
            grants.writes_since(mark)
        };
        let flushed = flush.await;
        if let Some(db) = self.db() {
            let keys = std::iter::once(format!("app:{name}"))
                .chain(digests.keys().map(|d| format!("appdecl:{name}:{d}")));
            for key in keys {
                if let Err(err) = db.state_delete("broker", &key).await {
                    tracing::warn!(?err, key, "could not delete a removed application's row");
                }
            }
        }
        flushed.map(|()| was)
    }

    /// The application a context's session is bound to, and the generation
    /// of the registration it proved, if that registration still stands.
    /// What every call past the handshake starts with.
    ///
    /// A context with no connection id and an application name comes only
    /// from the in-process transport, which names its embedder directly
    /// (no socket, no handshake): it is checked for being registered only.
    fn session(&self, cx: &impl AsOrigin) -> Result<(String, u64), Denied> {
        if cx.origin().is_some() || cx.peer().is_some() {
            return Err(Denied::NotAuthorized);
        }
        let app = Holder::of(cx).app.ok_or(Denied::NotAuthorized)?;
        let state = self.state();
        let generation = self.registry().generation(&app);
        let Some(generation) = generation else {
            return Err(Denied::NotAuthorized);
        };
        match cx.connection() {
            Some(conn) => match state.bound.get(&conn) {
                Some((bound, g)) if *bound == app && *g == generation => Ok((app, generation)),
                _ => Err(Denied::NotAuthorized),
            },
            None => Ok((app, generation)),
        }
    }

    fn held_wire(&self, h: HeldGrant<CapabilityKind>) -> HeldWire {
        let expires_in_secs = h.expires_in().map(|d| d.as_secs());
        HeldWire {
            token: h.token,
            subject: h.subject,
            kind: h.kind,
            scope: ScopeWire {
                when: h.scope.when,
                allow: h.scope.allow,
            },
            expires_in_secs,
            summary: h.summary,
            revision: h.revision,
        }
    }

    fn change_wire(&self, c: Change<CapabilityKind>) -> ChangeWire {
        ChangeWire {
            revision: c.revision,
            token: c.token,
            state: match c.state {
                Some(h) => StateWire::Current(self.held_wire(h)),
                None => StateWire::Revoked,
            },
        }
    }

    fn batch(&self, read: crate::broker::ChangeRead<CapabilityKind>) -> ChangeBatch {
        ChangeBatch {
            cursor: cursor_wire(read.cursor),
            changes: read
                .changes
                .into_iter()
                .map(|c| self.change_wire(c))
                .collect(),
            lost: read.lost,
        }
    }
}

fn cursor_wire(c: crate::broker::Cursor) -> CursorWire {
    CursorWire {
        epoch: c.epoch,
        revision: c.revision,
    }
}

/// A handshake call's refusals: a page or a remote peer never binds, and a
/// context with no connection, or whose transport does not name the
/// connection (its channel), has nothing to bind: the handshake signs the
/// channel, so a proof relayed from another socket binds nobody.
fn handshake_conn(cx: &impl AsOrigin) -> Result<(u64, String), Denied> {
    if cx.origin().is_some() || cx.peer().is_some() {
        return Err(Denied::NotAuthorized);
    }
    let conn = cx.connection().ok_or(Denied::NotAuthorized)?;
    let channel = cx.channel().ok_or(Denied::NotAuthorized)?;
    Ok((conn, channel.to_string()))
}

fn valid_kind_path(kind: &str) -> bool {
    !kind.is_empty() && kind.len() <= 512 && !kind.chars().any(char::is_control)
}

/// Await a [`GrantStore::flush`] taken under the lock, as the wire says it.
async fn durable(
    flush: futures::future::BoxFuture<'static, Result<(), String>>,
) -> Result<(), Denied> {
    flush.await.map_err(|e| crate::broker::not_persisted(&e))
}

// ==============================================================================
// The handler
// ==============================================================================

impl<C: AsOrigin + Send + Sync + 'static>
    bindings::exports::icanhaz::nocap::applications::Handler<C> for Applications
{
    async fn hello(
        &self,
        cx: C,
        name: String,
        nonce: Bytes,
    ) -> anyhow::Result<Result<DaemonHello, Denied>> {
        let (conn, channel) = match handshake_conn(&cx) {
            Ok(conn) => conn,
            Err(denied) => return Ok(Err(denied)),
        };
        let Ok(nonce_a) = <[u8; NONCE_LEN]>::try_from(nonce.as_ref()) else {
            return Ok(Err(Denied::Unsupported(format!(
                "a nonce is {NONCE_LEN} bytes"
            ))));
        };
        if self.registry().generation(&name).is_none() {
            return Ok(Err(Denied::NotAuthorized));
        }
        let nonce_d = random_nonce().context("mint the daemon's nonce")?;
        let (identity, signature) = {
            let grants = self.store();
            (
                grants.identity().to_string(),
                grants.sign_message(
                    HELLO_DOMAIN,
                    &[name.as_bytes(), &nonce_a, &nonce_d, channel.as_bytes()],
                ),
            )
        };
        let max_pending = self
            .inner
            .max_pending
            .load(std::sync::atomic::Ordering::Relaxed);
        let ttl = self.pending_ttl();
        let mut state = self.state();
        // One handshake in flight per connection: a second `hello` replaces
        // the first, whose nonce then answers nothing.
        state.drop_pending(conn);
        state.expire_pending(ttl);
        // Full: this `hello` waits its turn (the application retries), and
        // nobody's handshake in progress is pushed out.
        if state.pending.len() >= max_pending {
            return Ok(Err(Denied::Quota));
        }
        state.pending.insert(
            conn,
            Pending {
                name,
                nonce_a,
                nonce_d,
                channel,
                at: std::time::Instant::now(),
            },
        );
        state.pending_order.push_back(conn);
        Ok(Ok(DaemonHello {
            nonce: Bytes::copy_from_slice(&nonce_d),
            identity,
            signature: Bytes::copy_from_slice(&signature),
        }))
    }

    async fn prove(&self, cx: C, signature: Bytes) -> anyhow::Result<Result<(), Denied>> {
        let (conn, channel) = match handshake_conn(&cx) {
            Ok(conn) => conn,
            Err(denied) => return Ok(Err(denied)),
        };
        let ttl = self.pending_ttl();
        let mut state = self.state();
        // Taken, not read: whatever the outcome, this nonce answers once.
        // None, or expired: the handshake this answers is gone (`revoked`,
        // which the application takes as "say `hello` again", unlike a
        // signature refused).
        let Some(pending) = state.pending.remove(&conn) else {
            return Ok(Err(Denied::Revoked));
        };
        state.pending_order.retain(|c| *c != conn);
        if pending.at.elapsed() >= ttl {
            return Ok(Err(Denied::Revoked));
        }
        let registered = self
            .registry()
            .by_name
            .get(&pending.name)
            .map(|r| (r.key, r.generation));
        let Some((key, generation)) = registered else {
            return Ok(Err(Denied::NotAuthorized));
        };
        // Over this socket's own channel: a proof the application made for
        // its socket, relayed onto this one, names another pair.
        if channel != pending.channel
            || !key.verify_message(
                PROVE_DOMAIN,
                &[
                    pending.name.as_bytes(),
                    &pending.nonce_d,
                    &pending.nonce_a,
                    channel.as_bytes(),
                ],
                &signature,
            )
        {
            tracing::info!(app = %pending.name, conn, "application handshake refused: bad signature");
            return Ok(Err(Denied::NotAuthorized));
        }
        tracing::info!(app = %pending.name, conn, "application session bound");
        state.bound.insert(conn, (pending.name.clone(), generation));
        self.inner.sessions.bind(conn, pending.name);
        Ok(Ok(()))
    }

    async fn register(
        &self,
        cx: C,
        name: String,
        public_key: String,
        reason: String,
        nonce: Bytes,
    ) -> anyhow::Result<Result<Registration, Denied>> {
        if cx.origin().is_some() || cx.peer().is_some() {
            return Ok(Err(Denied::NotAuthorized));
        }
        let Ok(nonce) = <[u8; NONCE_LEN]>::try_from(nonce.as_ref()) else {
            return Ok(Err(Denied::Unsupported(format!(
                "a nonce is {NONCE_LEN} bytes"
            ))));
        };
        if let Err(e) = valid_name(&name) {
            return Ok(Err(Denied::Unsupported(e)));
        }
        let key: ezcap::PublicKey = match public_key.parse() {
            Ok(key) => key,
            Err(e) => return Ok(Err(Denied::Unsupported(format!("public key: {e}")))),
        };
        // Signed over the name, the key and the application's nonce: an
        // application that pinned this daemon's identity beforehand knows
        // the reply is this daemon's (re-review D1: a process on the
        // address could answer anything).
        let identity = {
            let grants = self.store();
            Registration {
                identity: grants.identity().to_string(),
                signature: Bytes::copy_from_slice(&grants.sign_message(
                    REGISTER_DOMAIN,
                    &[name.as_bytes(), key.to_string().as_bytes(), &nonce],
                )),
            }
        };
        // A name the daemon was given at start (`ICANHAZ_APPLICATION`, or
        // an in-process transport's) is never registrable over the wire,
        // whatever the key and whatever the consent: whoever started the
        // daemon decided who that is (host review 2, A1: a local process
        // registering the owner's name under its own key, before the owner
        // did, was approved by `auto` consent and became the owner).
        // Idempotent for the same key otherwise (a lost reply is retried,
        // not bricked); another key is refused before anyone is asked.
        match self.registry().by_name.get(&name) {
            Some(r) if r.configured => return Ok(Err(Denied::NotAuthorized)),
            Some(r) if r.key == key => return Ok(Ok(identity)),
            Some(_) => return Ok(Err(Denied::NotAuthorized)),
            None => {}
        }
        let want = Want::Application {
            name: name.clone(),
            fingerprint: fingerprint(&key),
        };
        let requester = crate::broker::principal_label_of(&cx);
        if !self.inner.broker.ask(&want, &reason, &requester).await {
            return Ok(Err(Denied::UserRejected));
        }
        {
            let mut registry = self.registry();
            // Two registrations may have raced through consent.
            match registry.by_name.get(&name) {
                Some(r) if r.configured => return Ok(Err(Denied::NotAuthorized)),
                Some(r) if r.key == key => return Ok(Ok(identity)),
                Some(_) => return Ok(Err(Denied::NotAuthorized)),
                None => {}
            }
            registry.insert(&name, key, false);
        }
        if let Some(db) = self.db() {
            let row = serde_json::to_vec(&RegisteredRow {
                key,
                configured: false,
            })
            .context("encode a registration")?;
            if let Err(err) = db.state_set("broker", &format!("app:{name}"), &row).await {
                // Not durable: undo, so nothing stands that a restart forgets.
                self.registry().by_name.remove(&name);
                return Ok(Err(crate::broker::not_persisted(&format!("{err:#}"))));
            }
        }
        tracing::info!(app = %name, fingerprint = %fingerprint(&key), "application registered");
        Ok(Ok(identity))
    }

    async fn declare(
        &self,
        cx: C,
        declaration: Declaration,
    ) -> anyhow::Result<Result<String, Denied>> {
        let (app, _) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let Declaration {
            wit,
            kinds,
            opaque,
            serve,
        } = declaration;
        // TODO(provided.md): serving an application's interfaces through the
        // daemon. Refused until then rather than half-accepted.
        if !serve.is_empty() {
            return Ok(Err(Denied::Unsupported(
                "serving an application's interfaces is not supported yet".to_string(),
            )));
        }
        if wit.len() > MAX_DECLARATION_BYTES {
            return Ok(Err(Denied::Unsupported(format!(
                "a declaration is at most {MAX_DECLARATION_BYTES} bytes"
            ))));
        }
        let total = kinds.len() + opaque.len();
        if total == 0 || total > MAX_DECLARED_KINDS {
            return Ok(Err(Denied::Unsupported(format!(
                "a declaration names 1 to {MAX_DECLARED_KINDS} kinds"
            ))));
        }
        let typed: HashSet<&String> = kinds.iter().collect();
        if kinds.iter().chain(&opaque).any(|k| !valid_kind_path(k))
            || opaque.iter().any(|k| typed.contains(k))
            || typed.len() != kinds.len()
            || opaque.iter().collect::<HashSet<_>>().len() != opaque.len()
        {
            return Ok(Err(Denied::Unsupported(
                "kinds are distinct paths, each typed or opaque".to_string(),
            )));
        }
        let digest = format!("sha256:{:x}", Sha256::digest(&wit));

        // Check, install and record under one lock: two identical declares
        // racing must not both install (one would replace the membrane the
        // other's first grant is minted under).
        let decl = {
            let mut state = self.state();
            // The same bytes declared again: a no-op, or (with kinds the
            // first did not name) an addition beside the existing
            // environments. A kind cannot move between typed and opaque
            // under one digest.
            let existing = state
                .declarations
                .get(&app)
                .and_then(|d| d.get(&digest))
                .cloned();
            let (new_kinds, new_opaque) = match &existing {
                Some(d) => {
                    if kinds.iter().any(|k| d.opaque.contains(k))
                        || opaque.iter().any(|k| d.kinds.contains(k))
                    {
                        return Ok(Err(Denied::Unsupported(
                            "a kind is typed or opaque for the life of a declaration".to_string(),
                        )));
                    }
                    let nk: Vec<String> = kinds
                        .iter()
                        .filter(|k| !d.kinds.contains(k))
                        .cloned()
                        .collect();
                    let no: Vec<String> = opaque
                        .iter()
                        .filter(|k| !d.opaque.contains(k))
                        .cloned()
                        .collect();
                    if nk.is_empty() && no.is_empty() {
                        return Ok(Ok(digest));
                    }
                    if d.kinds.len() + d.opaque.len() + nk.len() + no.len() > MAX_DECLARED_KINDS {
                        return Ok(Err(Denied::Unsupported(format!(
                            "a declaration names at most {MAX_DECLARED_KINDS} kinds"
                        ))));
                    }
                    (nk, no)
                }
                None => (kinds.clone(), opaque.clone()),
            };
            if let Err(denied) = self.install(&app, &digest, &wit, &new_kinds, &new_opaque) {
                return Ok(Err(denied));
            }
            let seq = state.next_seq;
            state.next_seq += 1;
            let by_digest = state.declarations.entry(app.clone()).or_default();
            match by_digest.get_mut(&digest) {
                Some(d) => {
                    d.kinds.extend(new_kinds);
                    d.opaque.extend(new_opaque);
                    d.seq = seq;
                    d.clone()
                }
                None => {
                    let d = Declared {
                        digest: digest.clone(),
                        kinds: new_kinds,
                        opaque: new_opaque,
                        seq,
                        wit: base64::engine::general_purpose::STANDARD.encode(&wit),
                    };
                    by_digest.insert(digest.clone(), d.clone());
                    d
                }
            }
        };
        if let Some(db) = self.db() {
            let row = serde_json::to_vec(&decl).context("encode a declaration")?;
            if let Err(err) = db
                .state_set("broker", &format!("appdecl:{app}:{digest}"), &row)
                .await
            {
                return Ok(Err(crate::broker::not_persisted(&format!("{err:#}"))));
            }
        }
        tracing::info!(%app, %digest, "application declaration");
        self.prune(&app).await;
        Ok(Ok(digest))
    }

    async fn request_for(
        &self,
        cx: C,
        subject: String,
        mut want: CapabilityKind,
        scope: ScopeWire,
        reason: String,
    ) -> anyhow::Result<Result<HeldWire, Denied>> {
        let (app, generation) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        if let Err(e) = valid_subject(&subject) {
            return Ok(Err(Denied::Unsupported(e)));
        }
        // A provided kind must be this application's, one it declared; the
        // daemon names the declaration its scope is checked against,
        // whatever the request said. Until `provided` (serving) lands,
        // nobody else asks for these.
        if let CapabilityKind::Provided(p) = &mut want {
            if p.app != app {
                return Ok(Err(Denied::NotAuthorized));
            }
            let state = self.state();
            let Some(current) = state.current(&app) else {
                return Ok(Err(Denied::Unsupported(
                    "this application has declared nothing".to_string(),
                )));
            };
            if !current.kinds.contains(&p.kind) && !current.opaque.contains(&p.kind) {
                return Ok(Err(Denied::Unsupported(format!(
                    "`{}` is not a kind this application declared",
                    p.kind
                ))));
            }
            p.declaration = Some(current.digest.clone());
        }
        // Consent may take minutes; the registration that asked must still
        // stand at the moment of issue (checked under the grant store's lock,
        // so a `remove` either sees the grant and revokes it, or refuses it).
        let registry = Arc::clone(&self.inner.registry);
        let still = {
            let app = app.clone();
            move || {
                registry
                    .lock()
                    .expect(REGISTRY_LOCK)
                    .generation(&app)
                    .is_some_and(|g| g == generation)
            }
        };
        let scope = match scope_from_wire(&scope) {
            Ok(scope) => scope,
            Err(denied) => return Ok(Err(denied)),
        };
        let issued = self
            .inner
            .broker
            .consent_and_issue(
                Holder::application(&app, Some(&subject)),
                None,
                want,
                scope,
                reason,
                None,
                Some(ForApplication {
                    lifetime: GrantStore::<CapabilityKind>::FOREVER,
                    still_registered: Box::new(still),
                }),
            )
            .await;
        let issued = match issued {
            Ok(issued) => issued,
            Err(denied) => return Ok(Err(denied)),
        };
        #[cfg(test)]
        if let Some(hook) = &*self.inner.hooks.after_issue.lock().expect(HOOK_LOCK) {
            hook(&issued.token);
        }
        // The issue's own writes, claimed under the lock it was issued under
        // (m49/6): not a flush taken later, which could report another
        // caller's failure, or miss this one's.
        if let Err(denied) = durable(issued.written).await {
            return Ok(Err(denied));
        }
        Ok(issued
            .held
            .map(|h| self.held_wire(h))
            .ok_or(Denied::Revoked))
    }

    async fn restrict(
        &self,
        cx: C,
        token: String,
        extra: ScopeWire,
    ) -> anyhow::Result<Result<HeldWire, Denied>> {
        let (app, _) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let extra = match crate::broker::narrowing_of_wire(&extra) {
            Ok(extra) => extra,
            Err(denied) => return Ok(Err(denied)),
        };
        let (held, flush) = {
            let mut grants = self.store();
            if grants.app_of(&token).as_deref() != Some(app.as_str()) {
                return Ok(Err(Denied::NotAuthorized));
            }
            let mark = grants.write_mark();
            if let Err(denied) = grants.rescope(&token, &extra) {
                return Ok(Err(denied));
            }
            (grants.held_grant(&token), grants.writes_since(mark))
        };
        if let Err(denied) = durable(flush).await {
            return Ok(Err(denied));
        }
        Ok(held.map(|h| self.held_wire(h)).ok_or(Denied::Revoked))
    }

    async fn release(&self, cx: C, token: String) -> anyhow::Result<Result<bool, Denied>> {
        let (app, _) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let (released, flush) = {
            let mut grants = self.store();
            let mark = grants.write_mark();
            // Another holder's token and no token at all answer alike.
            let released =
                grants.app_of(&token).as_deref() == Some(app.as_str()) && grants.revoke(&token);
            (released, grants.writes_since(mark))
        };
        Ok(durable(flush).await.map(|()| released))
    }

    async fn release_subject(&self, cx: C, subject: String) -> anyhow::Result<Result<u32, Denied>> {
        let (app, _) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let (count, flush) = {
            let mut grants = self.store();
            let mark = grants.write_mark();
            let mut count = 0u32;
            for token in grants.tokens_held(&app, Some(&subject)) {
                if grants.held_grant(&token).is_some() && grants.revoke(&token) {
                    count += 1;
                }
            }
            (count, grants.writes_since(mark))
        };
        Ok(durable(flush).await.map(|()| count))
    }

    async fn held(&self, cx: C) -> anyhow::Result<Result<Holdings, Denied>> {
        let (app, _) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let (cursor, held) = self.store().holdings(&app);
        Ok(Ok(Holdings {
            cursor: cursor_wire(cursor),
            grants: held.into_iter().map(|h| self.held_wire(h)).collect(),
        }))
    }

    async fn changes(
        &self,
        cx: C,
        after: Option<CursorWire>,
        wait_ms: u32,
    ) -> anyhow::Result<Result<ChangeBatch, Denied>> {
        let (app, _) = match self.session(&cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let Some(after) = after else {
            let cursor = self.store().cursor();
            return Ok(Ok(ChangeBatch {
                cursor: cursor_wire(cursor),
                changes: Vec::new(),
                lost: false,
            }));
        };
        let after = crate::broker::Cursor {
            epoch: after.epoch,
            revision: after.revision,
        };
        // Register for the next append *before* looking, so a change that
        // lands between the look and the wait still wakes us.
        let notify = self.store().feed_notify(&app);
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let read = self.store().changes_after(&app, &after);
        if read.lost || !read.changes.is_empty() || wait_ms == 0 {
            return Ok(Ok(self.batch(read)));
        }
        #[cfg(test)]
        if let Some(waiting) = &*self.inner.hooks.waiting.lock().expect(HOOK_LOCK) {
            waiting.send_modify(|n| *n += 1);
        }
        let _ = tokio::time::timeout(long_poll_wait(wait_ms), notified).await;
        let read = self.store().changes_after(&app, &after);
        Ok(Ok(self.batch(read)))
    }
}

// ==============================================================================
// Serving
// ==============================================================================

/// Drive every `applications` invocation arriving at `srv` until the stream
/// ends.
pub async fn drive_applications<C, S>(srv: &S, provider: Applications) -> anyhow::Result<()>
where
    C: AsOrigin + Send + Sync + 'static,
    S: wrpc_transport::Serve<Context = C>,
{
    let invocations = bindings::serve(srv, provider)
        .await
        .context("serve applications")?;
    let mut invocations = select_all(
        invocations
            .into_iter()
            .map(|(instance, name, invocations)| invocations.map(move |res| (instance, name, res))),
    );
    while let Some((instance, name, res)) = invocations.next().await {
        match res {
            Ok(fut) => {
                tokio::spawn(async move {
                    if let Err(err) = fut.await {
                        tracing::warn!(?err, instance, name, "invocation failed");
                    }
                });
            }
            Err(err) => tracing::warn!(?err, instance, name, "failed to accept invocation"),
        }
    }
    Ok(())
}

/// Serve the broker and `applications` over wRPC/TCP on `listener`, as one
/// *socket* would be served: every TCP connection (the TCP transport opens
/// one per invocation) gets `template`'s origin, peer and connection id,
/// and the application [`AppSessions`] has bound to that id, the way the
/// daemon's transports build each invocation's context. One listener stands
/// for one socket; a second listener with another connection id is another.
///
/// **Tests only** (here, and an embedding host's with the `test-helpers`
/// feature): every connection to the listener shares one connection id, so
/// a session proved by one client is everyone's who reaches the port.
#[cfg(any(test, feature = "test-helpers"))]
pub async fn serve_tcp_session(
    listener: tokio::net::TcpListener,
    template: crate::ReqCtx,
    sessions: AppSessions,
    broker: BrokerProvider,
    apps: Applications,
) -> anyhow::Result<()> {
    use futures::FutureExt as _;
    let srv = Arc::new(wrpc_transport::Server::<crate::ReqCtx, _, _>::default());
    let accept = tokio::spawn({
        let srv = Arc::clone(&srv);
        async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _addr)) => {
                        let cx = crate::ReqCtx {
                            app: template.conn.and_then(|c| sessions.app_of(c)),
                            ..template.clone()
                        };
                        let (rx, tx) = stream.into_split();
                        if let Err(err) = srv.accept(cx, tx, rx).await {
                            tracing::error!(?err, "failed to serve TCP connection");
                        }
                    }
                    Err(err) => tracing::error!(?err, "failed to accept TCP connection"),
                }
            }
        }
    });
    let broker_invs = crate::broker::bindings::serve(srv.as_ref(), broker)
        .await
        .context("serve the broker")?;
    let app_invs = bindings::serve(srv.as_ref(), apps)
        .await
        .context("serve applications")?;
    let mut invocations = select_all(
        broker_invs
            .into_iter()
            .map(|(i, n, s)| s.map(move |r| (i, n, r.map(|f| f.boxed()))).boxed())
            .chain(
                app_invs
                    .into_iter()
                    .map(|(i, n, s)| s.map(move |r| (i, n, r.map(|f| f.boxed()))).boxed()),
            ),
    );
    while let Some((instance, name, res)) = invocations.next().await {
        match res {
            Ok(fut) => {
                tokio::spawn(async move {
                    if let Err(err) = fut.await {
                        tracing::warn!(?err, instance, name, "invocation failed");
                    }
                });
            }
            Err(err) => tracing::warn!(?err, instance, name, "failed to accept invocation"),
        }
    }
    accept.abort();
    Ok(())
}

#[cfg(test)]
#[path = "applications_tests.rs"]
mod tests;
