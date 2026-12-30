// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz:nocap/applications` over wRPC: a native program (an application)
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
//! - **One current declaration per world** (provided.md, "Mission 8: several
//!   current declarations per application (W2)"). The world is the one the
//!   declared bytes encode ([`world_of`]); declaring a world again replaces
//!   that world's current declaration and no other's, so a grant checked
//!   against one world is not stopped by a change of another. A kind or a
//!   served interface belongs to the current declaration that names it, the
//!   latest declared if two do ([`State::current_for`], what every lookup
//!   below asks); at most [`MAX_CURRENT_WORLDS`] worlds per application.
//! - **An application serves only its own namespace, values only**
//!   (provided.md): an interface in `serve` is `<app>:pkg/iface@x.y.z`, in
//!   the declared WIT, every function flat, `grant: string` first and a
//!   `result` last, nothing but values anywhere in it, never opaque. It and
//!   each of its functions become typed kinds of the declaration, which
//!   anyone may then ask a grant of (`broker.request`), and the daemon routes
//!   its calls to the last session to declare it in the current declaration
//!   it belongs to ([`Applications::provider`]).

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{bail, Context as _};
use base64::Engine as _;
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::broker::{
    provided_env_key, scope_from_wire, BrokerProvider, CapabilityKind, Change, ForApplication,
    GrantStore, HeldGrant, Holder, ProvidedRequest, Want,
};
use crate::{AppSessions, AsOrigin, Called};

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
    HeldGrant as HeldWire, Holdings, Registration, Served as ServedWire, State as StateWire,
};

// ==============================================================================
// Limits and names
// ==============================================================================

/// The handshake's wire constants, the fingerprint both sides print, and
/// the application's half of the handshake live with the client (what an
/// application links without the broker); the handler here signs and checks
/// the same bytes.
pub use icanhaz_client::session::{
    fingerprint, rekey_parts, session, verify_hello, verify_registration, HELLO_DOMAIN, NONCE_LEN,
    PROVE_DOMAIN, REGISTER_DOMAIN, REKEY_DOMAIN,
};
pub use icanhaz_client::ApplicationKey;

/// The most bytes a declaration's WIT package may have.
pub const MAX_DECLARATION_BYTES: usize = 256 * 1024;
/// The most kinds one declaration may name, typed and opaque together.
pub const MAX_DECLARED_KINDS: usize = 64;
/// The most interfaces one declaration may serve. Each brings its own kinds
/// (the interface and every function), on top of [`MAX_DECLARED_KINDS`].
pub const MAX_SERVED: usize = 8;
/// The most worlds one application may have a current declaration of that
/// are not retired: a declaration of a ninth is refused. A world retires
/// when its latest declaration owns no names and no live grant names one of
/// its declarations ([`State::retired`]: U3); until then it stays one of the
/// application's, so this bounds what one application's declarations can
/// make every lookup walk.
pub const MAX_CURRENT_WORLDS: usize = 8;
/// The most functions a served interface may have: each is a kind with an
/// environment of its own.
pub const MAX_SERVED_FUNCTIONS: usize = 32;
/// How deep a served function's types may nest. WIT types cannot recurse, so
/// this bounds only a hostile declaration's cost to check.
const MAX_TYPE_DEPTH: usize = 32;
/// The most type nodes a served function's signature may expand to; the
/// daemon's decoder holds the same figure (`wit_value::MAX_TYPE_NODES`).
const MAX_TYPE_NODES: usize = 4096;
/// The longest name (function, parameter, field, case, flag) in a served
/// interface.
const MAX_IDENT: usize = 64;

/// The longest a `changes` long-poll waits.
pub const MAX_WAIT_MS: u32 = 30_000;

/// How long a `changes` call asking for `wait_ms` waits at most.
pub fn long_poll_wait(wait_ms: u32) -> Duration {
    Duration::from_millis(u64::from(wait_ms.min(MAX_WAIT_MS)))
}

// Handshakes started and not finished: at most one per live connection,
// keyed by it. A pending `hello` is dropped when its connection closes (the
// transport's [`AppSessions::forget`] runs this registry's hook), when its
// `prove` arrives, when another `hello` on the same connection replaces it,
// and [`PENDING_TTL`] after it was made. There is no table-wide cap (review
// E4): a cap was one pool for every transport, so a flood from loopback TCP
// or a remote peer held every slot and an application's `hello` on its private
// socket got `quota`. The table is bounded by the live connections instead,
// each of which costs its holder far more than its one entry.

/// How long a `hello` waits for its `prove`. The application sends it at
/// once; a pending entry older than this is a socket that went quiet.
const PENDING_TTL: Duration = Duration::from_secs(10);

/// Names an application may not take: the principal kinds and the schemes a
/// principal id begins with, so nothing reads one as another, and `local`,
/// the anonymous peer.
///
/// An application serves only the WIT namespace equal to its name, so a name
/// is also a claim on a namespace: the daemon's own (`icanhaz`), WASI's and
/// the shared vocabulary's (`ezco`) are reserved too (host review of
/// provided, item 10).
pub const RESERVED_NAMES: &[&str] = &[
    "local", "http", "https", "ws", "wss", "iroh", "peer", "icanhaz", "wasi", "ezco",
];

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
    key: ApplicationKey,
    /// Given at start from configuration (`ICANHAZ_APPLICATION`): it cannot
    /// be registered over, and comes back at the next start whatever the
    /// tray did.
    configured: bool,
    /// A configured key's predecessor (`,succeeds:<key>`): a registration
    /// stored under it is this one's, continued under the new key with
    /// everything it held, not another key's to revoke at
    /// [`Applications::restore`].
    succeeds: Option<ApplicationKey>,
    /// Which registration of the name this is. A session is bound to a
    /// generation, not a name: once the name is removed and registered
    /// again, the old socket is no one.
    generation: u64,
    /// May bind over iroh, from another machine. Opt-in per application,
    /// default no (host review of the iroh stream, item 2, the operator's
    /// decision): a child's, an embedded or a socket registration is never
    /// reachable remotely, so a copy of its key file is no network
    /// credential. Set by registering over iroh (the prompt says so), by
    /// `ICANHAZ_APPLICATION=<name>=<key>,remote`, or at the tray.
    remote: bool,
    /// When it registered over the wire (seconds since the epoch); `None`
    /// for one given in configuration, or a row written before this was
    /// kept.
    registered_unix: Option<u64>,
}

#[derive(Default)]
struct Registry {
    by_name: HashMap<String, Registered>,
    next_generation: u64,
}

impl Registry {
    fn insert(
        &mut self,
        name: &str,
        key: ApplicationKey,
        configured: bool,
        remote: bool,
        registered_unix: Option<u64>,
    ) -> u64 {
        self.next_generation += 1;
        let generation = self.next_generation;
        self.by_name.insert(
            name.to_string(),
            Registered {
                key,
                configured,
                succeeds: None,
                generation,
                remote,
                registered_unix,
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
    /// Order of declaration: the highest of a world is that world's current
    /// declaration.
    seq: u64,
    /// The WIT package, base64: environments are rebuilt from it at restore.
    wit: String,
    /// The interfaces it serves. Absent from rows written before serving.
    #[serde(default)]
    serve: Vec<ServedRow>,
    /// The world its bytes encode ([`world_of`]). Never written: it is read
    /// from `wit` at restore, so a row from before worlds (mission 7) lands
    /// in its world, and a row cannot say a world its bytes do not.
    #[serde(skip)]
    world: String,
}

/// One served interface of a declaration, as it persists.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ServedRow {
    /// `ns:pkg/iface@x.y.z`.
    interface: String,
    pin_required: bool,
    /// Its functions' names, each a kind `<interface>.<name>` (recomputed
    /// from the WIT at restore).
    #[serde(default)]
    functions: Vec<String>,
}

impl ServedRow {
    /// The kinds a grant on it may name: the interface, or one function.
    fn kinds(&self) -> impl Iterator<Item = String> + '_ {
        std::iter::once(self.interface.clone()).chain(
            self.functions
                .iter()
                .map(|f| format!("{}.{f}", self.interface)),
        )
    }
}

impl Declared {
    /// Every typed kind: the declared ones and the served interfaces'.
    fn typed(&self) -> Vec<String> {
        let mut typed = self.kinds.clone();
        for kind in self.serve.iter().flat_map(ServedRow::kinds) {
            if !typed.contains(&kind) {
                typed.push(kind);
            }
        }
        typed
    }

    /// Every kind with a key in the grant store, typed and opaque.
    fn every_kind(&self) -> Vec<String> {
        let mut all = self.typed();
        all.extend(self.opaque.iter().cloned());
        all
    }

    /// Whether it names `name`: a kind it declared (typed or opaque), a
    /// served interface, or one of its functions.
    fn names(&self, name: &str) -> bool {
        self.kinds.iter().any(|k| k == name)
            || self.opaque.iter().any(|k| k == name)
            || self.serve.iter().any(|s| s.kinds().any(|k| k == name))
    }
}

/// A registration as it persists (`broker/app:<name>`). A configured
/// application's key is recorded too (`configured`), not to register it (the
/// configuration does that each start) but so a start can tell that the key
/// changed, or that the application is no longer configured, and treat what
/// the old registration held as removed.
#[derive(Serialize, Deserialize)]
struct RegisteredRow {
    /// Its text: an Ed25519 key's as every row before SLH-DSA wrote it.
    key: ApplicationKey,
    #[serde(default)]
    configured: bool,
    /// May bind over iroh. A row written before this existed reads `false`:
    /// every existing registration is local-only.
    #[serde(default)]
    remote: bool,
    /// When it registered ([`Registered::registered_unix`]).
    #[serde(default)]
    registered_unix: Option<u64>,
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
    /// The connections in `bound` that a `prove` bound over iroh: what
    /// [`Applications::set_remote`] unbinds when the switch goes off.
    over_iroh: HashSet<u64>,
    /// Names whose stored registration had another key than configuration
    /// gives now: what the old registration held is revoked once grants are
    /// restored ([`Applications::settle`]).
    superseded: HashSet<String>,
    /// Served interfaces, by `ns:pkg/iface@x.y.z` and then by world: the
    /// last session to declare each in that world. Kept per world because
    /// an interface may move between two of an application's worlds, and
    /// the one it belongs to ([`State::current_for`]) must find its own
    /// route, not the other world's. In memory only: a provider is a live
    /// session, so after a restart nobody serves until the application
    /// declares again.
    routes: HashMap<String, HashMap<String, Route>>,
}

/// Who serves an interface: a session of a registration, and what it
/// declared.
struct Route {
    app: String,
    /// The registration that declared it: a later one of the name inherits
    /// no route.
    generation: u64,
    conn: Option<u64>,
    digest: String,
    interface: String,
    pin_required: bool,
    resolve: Arc<wit_parser::Resolve>,
    iface: wit_parser::InterfaceId,
}

impl Route {
    fn served(&self) -> Served {
        Served {
            app: self.app.clone(),
            conn: self.conn,
            digest: self.digest.clone(),
            interface: self.interface.clone(),
            pin_required: self.pin_required,
            resolve: Arc::clone(&self.resolve),
            iface: self.iface,
        }
    }
}

/// One interface an application serves, as its latest declaring session
/// declared it: what the daemon's route forwards a call by.
#[derive(Clone, Debug)]
pub struct Served {
    pub app: String,
    /// The declaring session's connection (`ReqCtx.conn`); `None` for the
    /// in-process transport (which names its application with no
    /// connection).
    pub conn: Option<u64>,
    pub digest: String,
    /// `ns:pkg/iface@x.y.z` as declared.
    pub interface: String,
    pub pin_required: bool,
    pub resolve: Arc<wit_parser::Resolve>,
    pub iface: wit_parser::InterfaceId,
}

/// Asks backend `name` which models it lists (`icanhaz_host::discover`):
/// each model's id and the lifecycle its provider gave, if any.
pub type DiscoveryHook = Arc<
    dyn Fn(
            String,
        ) -> std::pin::Pin<
            Box<
                dyn std::future::Future<Output = Result<Vec<(String, Option<String>)>, String>>
                    + Send,
            >,
        > + Send
        + Sync,
>;

impl Served {
    /// The gate's equality (provided.md, "the gate does not move"): a call
    /// is forwarded only on a grant whose recorded digest is this
    /// declaration's, the one whose signatures decode the call. A grant
    /// checked against other WIT of the interface (a declaration before the
    /// application changed it) is refused, whatever its own scope says.
    /// The host's gate (`provided_serve::gate`) asks this, and the broker's
    /// tests ask the same function.
    pub fn admits_grant_of(&self, declaration: Option<&str>) -> bool {
        declaration == Some(self.digest.as_str())
    }
}

/// Called with each interface a `declare` serves, and awaited before it
/// replies ([`Applications::on_served`]).
///
/// A hook that fails (the daemon could not serve the interface's functions)
/// fails the `declare`, and the route it would have taken is dropped (host
/// review of provided, item 10).
pub type ServedHook =
    Arc<dyn Fn(Served) -> futures::future::BoxFuture<'static, Result<(), String>> + Send + Sync>;

impl State {
    /// `app`'s current declarations: the latest declared of each of its
    /// worlds.
    fn current_worlds(&self, app: &str) -> Vec<&Declared> {
        let mut latest: HashMap<&str, &Declared> = HashMap::new();
        for d in self
            .declarations
            .get(app)
            .into_iter()
            .flat_map(|m| m.values())
        {
            let slot = latest.entry(d.world.as_str()).or_insert(d);
            if d.seq > slot.seq {
                *slot = d;
            }
        }
        latest.into_values().collect()
    }

    /// The current declaration of `app` that `name` (a kind, a served
    /// interface or one of its functions) belongs to: of the current
    /// declarations naming it, the latest declared. The one rule
    /// `request-for`, `broker.request` ([`Applications::serving`]) and the
    /// route ([`Applications::provider`], which the daemon's forwarding
    /// asks) share, so no two of them can disagree on which digest a name
    /// is checked against now.
    ///
    /// A function of a served interface (`ns:pkg/iface@x.y.z.func`) is not
    /// a name of its own here: it belongs to the declaration its interface
    /// belongs to, and only if that declaration names it too (critique A5
    /// 3: resolved alone, a function could stay granted under a world that
    /// no longer has its interface, a consent for something nobody serves).
    /// A name shaped like a function whose interface no current
    /// declaration names (a declared resource kind such as
    /// `ns:pkg/iface@1.0.0.resource`) is resolved alone, as any other.
    fn current_for(&self, app: &str, name: &str) -> Option<&Declared> {
        let latest_naming = |n: &str| {
            self.current_worlds(app)
                .into_iter()
                .filter(|d| d.names(n))
                .max_by_key(|d| d.seq)
        };
        let owner = interface_of(name);
        if owner == name {
            return latest_naming(name);
        }
        match latest_naming(&owner) {
            Some(d) => Some(d).filter(|d| d.names(name)),
            None => latest_naming(name),
        }
    }

    /// Whether `world` of `app` is retired (U3; provided.md, "Mission 9: a
    /// world retires"): its latest declaration owns none of the names it
    /// names (each belongs, by [`State::current_for`], to a later
    /// declaration of another world, or to none), and no live grant names
    /// any declaration of the world (`held`: whether one names `d`). The one
    /// decision: `prune` forgets a retired world, and `declare`'s bound of
    /// [`MAX_CURRENT_WORLDS`] counts only the worlds that are not. Retiring
    /// changes what no name resolves to: a retired world owns none, and its
    /// older declarations, which no grant names either, go with it.
    fn retired(&self, app: &str, world: &str, held: &dyn Fn(&Declared) -> bool) -> bool {
        let of_world: Vec<&Declared> = self
            .declarations
            .get(app)
            .into_iter()
            .flat_map(HashMap::values)
            .filter(|d| d.world == world)
            .collect();
        let Some(latest) = of_world.iter().max_by_key(|d| d.seq) else {
            return false;
        };
        let owns = latest.every_kind().iter().any(|name| {
            self.current_for(app, name)
                .is_some_and(|owner| owner.digest == latest.digest)
        });
        !owns && !of_world.iter().any(|d| held(d))
    }

    /// Keep only the routes `keep` says yes to.
    fn retain_routes(&mut self, mut keep: impl FnMut(&Route) -> bool) {
        self.routes.retain(|_, by_world| {
            by_world.retain(|_, r| keep(r));
            !by_world.is_empty()
        });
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
    /// The registered name (`proxy`).
    pub name: String,
    /// Its key's fingerprint ([`fingerprint`]), which the program prints too.
    pub fingerprint: String,
    /// Given in the daemon's configuration: removing it lasts until the
    /// next start.
    pub configured: bool,
    /// May bind over iroh, from another machine (off unless asked for).
    pub remote: bool,
    /// How many live grants it holds.
    pub grants: usize,
    /// When it registered over the wire (seconds since the epoch); `None`
    /// for one given in configuration.
    pub registered_unix: Option<u64>,
    /// Whether a connection is bound to its current registration now (a
    /// socket or iroh session that proved its key). The in-process
    /// transport binds none, so an embedded application reads `false`.
    pub connected: bool,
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
    pending_ttl: Mutex<Duration>,
    /// [`Applications::on_served`]'s hooks.
    served_hooks: Mutex<Vec<ServedHook>>,
    /// [`Applications::set_discovery`]'s: model discovery for the operator.
    discovery: std::sync::OnceLock<DiscoveryHook>,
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
    /// The names each `declare` said, at warn, it took from another
    /// current world of its application.
    pub shared: Mutex<Vec<Vec<String>>>,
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
                pending_ttl: Mutex::new(PENDING_TTL),
                served_hooks: Mutex::new(Vec::new()),
                discovery: std::sync::OnceLock::new(),
                #[cfg(test)]
                hooks: TestHooks::default(),
            }),
        };
        // `broker.request` for a `provided` kind asks this registry whether
        // the kind is served. Weak, like the hook below: the broker is held
        // here, and must not keep the registry alive in return.
        let weak = Arc::downgrade(&apps.inner);
        apps.inner
            .broker
            .set_serves(Arc::new(move |p| match weak.upgrade() {
                Some(inner) => Applications { inner }.serving(p),
                None => Err(Denied::Unsupported(format!(
                    "`{}` is not served by `{}`",
                    p.kind, p.app
                ))),
            }));
        // A closed socket's pending `hello` and binding go with it. Weak, so
        // the session table does not keep the registry alive.
        let weak = Arc::downgrade(&apps.inner);
        sessions.on_forget(Arc::new(move |conn| {
            if let Some(inner) = weak.upgrade() {
                let mut state = inner.state.lock().expect(STATE_LOCK);
                state.drop_pending(conn);
                state.bound.remove(&conn);
                state.over_iroh.remove(&conn);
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

    fn grants(&self) -> &Arc<Mutex<GrantStore>> {
        self.inner.broker.grants()
    }

    /// The broker this registry issues through (its grant store and
    /// pairings): what the operator interface acts on.
    pub fn broker(&self) -> &BrokerProvider {
        &self.inner.broker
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
    pub fn configure(&self, name: &str, key: impl Into<ApplicationKey>) -> anyhow::Result<()> {
        self.configure_application(name, key.into(), false, None)
    }

    /// [`Applications::configure`], allowed to bind over iroh too
    /// (`ICANHAZ_APPLICATION=<name>=<key>,remote`).
    pub fn configure_remote(
        &self,
        name: &str,
        key: impl Into<ApplicationKey>,
    ) -> anyhow::Result<()> {
        self.configure_application(name, key.into(), true, None)
    }

    /// [`Applications::configure`] in full: `remote` as
    /// [`Applications::configure_remote`], and `succeeds`, the key `key`
    /// replaces (`ICANHAZ_APPLICATION=<name>=<key>,succeeds:<old key>`). A
    /// registration stored under `succeeds` is continued under `key` at
    /// [`Applications::restore`], its declarations and grants kept, where
    /// another stored key's is revoked: whoever configures the daemon says
    /// the new key is the same application. An iroh endpoint's key is its
    /// node key, so `remote` takes an Ed25519 key only.
    pub fn configure_application(
        &self,
        name: &str,
        key: ApplicationKey,
        remote: bool,
        succeeds: Option<ApplicationKey>,
    ) -> anyhow::Result<()> {
        valid_name(name)
            .map_err(|e| anyhow::anyhow!(e))
            .context("check the configured application's name")?;
        if remote && key.as_ed25519().is_none() {
            bail!(
                "application `{name}` may bind over iroh, where its key is its node key: an \
                 Ed25519 key, not {}",
                key.algorithm()
            );
        }
        let mut registry = self.registry();
        if let Some(existing) = registry.by_name.get(name) {
            if existing.key != key {
                bail!("application `{name}` is configured twice, with two keys");
            }
            return Ok(());
        }
        registry.insert(name, key, true, remote, None);
        if let Some(registered) = registry.by_name.get_mut(name) {
            registered.succeeds = succeeds.filter(|previous| *previous != key);
        }
        Ok(())
    }

    /// Allow or forbid `name` to bind over iroh (the tray's switch, and
    /// `icanhaz applications remote`). A configured application's setting
    /// is its configuration's, and is refused here. Turning it off unbinds
    /// every session `name` has bound over iroh (B4): each such connection
    /// is no one from its next call, as if it had closed, and the routes it
    /// declared go; a new handshake over iroh is refused. Its sessions on
    /// this machine stay bound. As first built the switch was read only at
    /// the handshake, so a remote session outlived it.
    pub async fn set_remote(&self, name: &str, remote: bool) -> Result<(), String> {
        let key = {
            let mut registry = self.registry();
            let Some(r) = registry.by_name.get_mut(name) else {
                return Err(format!("no application `{name}`"));
            };
            if r.configured {
                return Err(format!(
                    "`{name}` is given in the daemon's configuration: mark it `,remote` there"
                ));
            }
            r.remote = remote;
            (r.key, r.registered_unix)
        };
        let (key, registered_unix) = key;
        if !remote {
            // The lock order: `state` before `registry`, so not under the
            // one above.
            let cut: Vec<u64> = {
                let mut state = self.state();
                let state = &mut *state;
                let cut: Vec<u64> = state
                    .over_iroh
                    .iter()
                    .copied()
                    .filter(|c| state.bound.get(c).is_some_and(|(app, _)| app == name))
                    .collect();
                for conn in &cut {
                    state.bound.remove(conn);
                    state.over_iroh.remove(conn);
                }
                state.retain_routes(|r| r.conn.is_none_or(|c| !cut.contains(&c)));
                cut
            };
            for conn in cut {
                tracing::info!(app = %name, conn, "application session over iroh unbound: remote binding turned off");
                // The transport's binding too, and every forget hook (this
                // registry's drops what is left of the connection's state).
                self.inner.sessions.forget(conn);
            }
        }
        if let Some(db) = self.db() {
            let row = serde_json::to_vec(&RegisteredRow {
                key,
                configured: false,
                remote,
                registered_unix,
            })
            .map_err(|e| format!("encode a registration: {e}"))?;
            db.state_set("broker", &format!("app:{name}"), &row)
                .await
                .map_err(|e| format!("could not persist: {e:#}"))?;
        }
        tracing::info!(app = %name, remote, "remote binding changed at the tray");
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
        let configured: Vec<(String, ApplicationKey)> = {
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
                        Some(now) if now.configured && now.key != row.key => {
                            if now.succeeds == Some(row.key) {
                                tracing::info!(
                                    app = %name,
                                    from = %row.key.fingerprint(),
                                    to = %now.key.fingerprint(),
                                    algorithm = %now.key.algorithm(),
                                    "configured with a key that succeeds last run's: its registration goes on under the new key"
                                );
                            } else {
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
                            registry.insert(&name, row.key, false, row.remote, row.registered_unix);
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
                // A row is its digest's only if its bytes hash to it: the
                // world, the environments and every grant's check are read
                // from these bytes under that name.
                if format!("sha256:{:x}", Sha256::digest(&wit)) != digest {
                    tracing::warn!(%app, %digest, "a stored declaration's bytes are not its digest's; dropped");
                    stale.push(key);
                    continue;
                }
                let mut decl = decl;
                // Its world, from its own bytes: rows carry none.
                decl.world = world_of(&wit);
                // A served interface is checked again as `declare` checks it
                // (its functions come from the WIT, not the row): the rules
                // may have tightened since it was written.
                let resolve = if decl.serve.is_empty() {
                    None
                } else {
                    let serve: Vec<(String, bool)> = decl
                        .serve
                        .iter()
                        .map(|s| (s.interface.clone(), s.pin_required))
                        .collect();
                    let checked = resolve_wit(&wit).and_then(|resolve| {
                        let rows = check_served(&app, &resolve, &serve, &decl.opaque)?;
                        Ok((resolve, rows))
                    });
                    match checked {
                        Ok((resolve, rows)) => {
                            decl.serve = rows.into_iter().map(|(row, _)| row).collect();
                            Some(resolve)
                        }
                        Err(err) => {
                            tracing::warn!(%app, %digest, ?err, "a stored declaration no longer serves; dropped");
                            stale.push(key);
                            continue;
                        }
                    }
                };
                if let Err(err) = self.install(
                    &app,
                    &digest,
                    resolve.as_ref(),
                    &wit,
                    &decl.typed(),
                    &decl.opaque,
                ) {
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
                remote: false,
                registered_unix: None,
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

    /// Build and install the environments of one declaration (`kinds` are
    /// the typed ones, served interfaces' included), from `resolve` when the
    /// caller has resolved `wit` already. Called with `state` held (the lock
    /// order allows the grant store under it).
    fn install(
        &self,
        app: &str,
        digest: &str,
        resolve: Option<&wit_parser::Resolve>,
        wit: &[u8],
        kinds: &[String],
        opaque: &[String],
    ) -> Result<(), Denied> {
        // Build every environment before installing any, so a declaration
        // is all or nothing.
        let mut envs = Vec::new();
        if !kinds.is_empty() {
            let resolved;
            let resolve = match resolve {
                Some(resolve) => resolve,
                None => {
                    resolved = resolve_wit(wit)?;
                    &resolved
                }
            };
            for kind in kinds {
                let env = ezcap::CallEnv::for_kind(resolve, &ezcap::Kind::new(kind.as_str()))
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

    /// Forget declarations of `app` other than its current ones (one per
    /// world) that no live grant names any more: nothing ever replaces a
    /// membrane under a live grant, so an old one goes only once it is
    /// unused. The daemon calls this after restoring grants; `declare` after
    /// each new declaration.
    pub async fn prune(&self, app: &str) {
        let removed = {
            let mut state = self.state();
            self.forget_unused(&mut state, app)
        };
        self.delete_rows(app, removed).await;
    }

    /// What `prune` forgets, under `state`'s lock (and the grant store's,
    /// taken here: the lock order allows it under `state`): every
    /// declaration of a retired world ([`State::retired`]), and every one
    /// that is not its world's current and that no live grant names; their
    /// environments and routes with them. The digests forgotten, whose rows
    /// the caller deletes once the lock is released
    /// ([`Applications::delete_rows`]). `declare` calls it before it decides
    /// anything (U3 fix 1), so no declare records beside a world that is
    /// retired and not yet forgotten.
    fn forget_unused(&self, state: &mut State, app: &str) -> Vec<String> {
        let current: HashSet<String> = state
            .current_worlds(app)
            .into_iter()
            .map(|d| d.digest.clone())
            .collect();
        let mut grants = self.store();
        let unused: Vec<String> = {
            let held = |d: &Declared| {
                d.every_kind()
                    .iter()
                    .any(|k| grants.names_key(&provided_env_key(app, &d.digest, k)))
            };
            let Some(by_digest) = state.declarations.get(app) else {
                return Vec::new();
            };
            // Each world asked once (U3 fix 6).
            let worlds: HashSet<&str> = by_digest.values().map(|d| d.world.as_str()).collect();
            let retired: HashSet<&str> = worlds
                .into_iter()
                .filter(|world| state.retired(app, world, &held))
                .collect();
            // What no grant names and is not its world's current, and every
            // declaration of a retired world (none of which a grant names).
            by_digest
                .values()
                .filter(|d| {
                    retired.contains(d.world.as_str()) || (!current.contains(&d.digest) && !held(d))
                })
                .map(|d| d.digest.clone())
                .collect()
        };
        let Some(by_digest) = state.declarations.get_mut(app) else {
            return Vec::new();
        };
        for digest in &unused {
            if let Some(d) = by_digest.remove(digest) {
                for k in d.every_kind() {
                    grants.remove_environment(&provided_env_key(app, digest, &k));
                }
            }
        }
        drop(grants);
        // A route to a forgotten declaration answers nothing already
        // (`provider` wants a current one); this frees its WIT.
        state.retain_routes(|r| r.app != app || !unused.contains(&r.digest));
        unused
    }

    /// Delete the stored rows of `app`'s forgotten declarations `digests`.
    async fn delete_rows(&self, app: &str, digests: Vec<String>) {
        if let Some(db) = self.db() {
            for digest in digests {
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

    /// Model discovery for the operator interface (`discover-models`): the
    /// daemon's providers live in `icanhaz-host`, out of this crate's
    /// reach, so the daemon hands it in once. Kept here because the
    /// operator's handler is built over this registry on every transport.
    pub fn set_discovery(&self, hook: DiscoveryHook) {
        let _ = self.inner.discovery.set(hook);
    }

    /// See [`Applications::set_discovery`].
    pub fn discovery(&self) -> Option<&DiscoveryHook> {
        self.inner.discovery.get()
    }

    /// Call `hook` after each successful `declare` (outside every lock),
    /// once per interface it serves, a re-declare of bytes already declared
    /// included: a reconnecting application declares the same bytes on a new
    /// socket, and the route must move to it. `declare` awaits every hook
    /// before it replies, so whatever a hook registers (the daemon's
    /// dispatchers) is in place when the application hears its declaration
    /// stands; a caller right after cannot race it. Hooks accumulate, and run
    /// one after another in the order they were added.
    pub fn on_served(&self, hook: ServedHook) {
        self.inner
            .served_hooks
            .lock()
            .expect("the hooks are a plain list: a panic cannot leave it torn")
            .push(hook);
    }

    /// The current provider of `interface` (`ns:pkg/iface@x.y.z` exactly):
    /// the last session of its application to declare it in the world it
    /// belongs to now, if that registration still stands and that session
    /// declared the very declaration it belongs to ([`State::current_for`]).
    /// A provider whose socket has since closed is still returned: a call to
    /// it fails, a route does not go missing.
    pub fn provider(&self, interface: &str) -> Option<Served> {
        let state = self.state();
        let registry = self.registry();
        // Every route of one interface is one application's (an application
        // serves only its own namespace), one per world it was served in; at
        // most one of them is the current declaration's.
        state
            .routes
            .get(interface)?
            .values()
            .find(|route| {
                registry.generation(&route.app) == Some(route.generation)
                    && state
                        .current_for(&route.app, interface)
                        .is_some_and(|current| current.digest == route.digest)
            })
            .map(Route::served)
    }

    /// The declaration that serves `interface` for `app` now, for the
    /// operator's `declared-wit` (`icanhaz call`): the interface's full
    /// name, the declaration's digest and its WIT package, as declared.
    /// `interface` may leave the version out when `app` serves exactly one
    /// version of it. Through [`Applications::provider`], so a route of a
    /// gone registration or a superseded declaration is not served.
    pub fn declared_wit(
        &self,
        app: &str,
        interface: &str,
    ) -> Result<(String, String, Vec<u8>), String> {
        let not_served = || format!("`{app}` does not serve `{interface}` now");
        let names: Vec<String> = {
            let state = self.state();
            state
                .routes
                .iter()
                .filter(|(name, by_world)| {
                    by_world.values().any(|route| route.app == app)
                        && (name.as_str() == interface
                            || (!interface.contains('@')
                                && name
                                    .strip_prefix(interface)
                                    .is_some_and(|v| v.starts_with('@'))))
                })
                .map(|(name, _)| name.clone())
                .collect()
        };
        let name = match names.as_slice() {
            [one] => one.clone(),
            [] => return Err(not_served()),
            several => {
                return Err(format!(
                    "`{app}` serves several versions of `{interface}`: name one ({})",
                    several.join(", ")
                ))
            }
        };
        let served = self.provider(&name).ok_or_else(not_served)?;
        let state = self.state();
        let declared = state
            .declarations
            .get(&served.app)
            .and_then(|by_digest| by_digest.get(&served.digest))
            .ok_or_else(not_served)?;
        let wit = base64::engine::general_purpose::STANDARD
            .decode(&declared.wit)
            .map_err(|e| format!("the stored declaration does not decode: {e}"))?;
        Ok((served.interface, served.digest, wit))
    }

    /// Whether `p.app` serves `p.kind` (the interface or one of its
    /// functions) in the current declaration it belongs to, for
    /// `broker.request`: the digest the grant is then checked against, or
    /// the refusal. An interface declared `pin-required` is granted only
    /// pinned.
    fn serving(&self, p: &ProvidedRequest) -> Result<String, Denied> {
        // One answer for "not registered", "declared nothing" and "does not
        // serve that": whoever asks learns no more than that.
        let not_served =
            || Denied::Unsupported(format!("`{}` is not served by `{}`", p.kind, p.app));
        let state = self.state();
        if self.registry().generation(&p.app).is_none() {
            return Err(not_served());
        }
        let current = state.current_for(&p.app, &p.kind).ok_or_else(not_served)?;
        let served = current
            .serve
            .iter()
            .find(|s| s.kinds().any(|k| k == p.kind))
            .ok_or_else(not_served)?;
        match &p.pinned {
            None if served.pin_required => {
                return Err(Denied::Unsupported(format!(
                    "`{}` is granted only pinned (to what at `{}`)",
                    served.interface, p.app
                )))
            }
            Some(pin) => valid_pin(pin).map_err(Denied::Unsupported)?,
            None => {}
        }
        Ok(current.digest.clone())
    }

    /// The registered applications, for the tray.
    pub fn list(&self) -> Vec<ApplicationView> {
        // The lock order: `state`, then the grant store, then `registry`.
        let bound: Vec<(String, u64)> = self.state().bound.values().cloned().collect();
        let grants = self.store();
        let names: Vec<(String, ApplicationKey, bool, bool, Option<u64>, u64)> = self
            .registry()
            .by_name
            .iter()
            .map(|(n, r)| {
                (
                    n.clone(),
                    r.key,
                    r.configured,
                    r.remote,
                    r.registered_unix,
                    r.generation,
                )
            })
            .collect();
        let mut list: Vec<ApplicationView> = names
            .into_iter()
            .map(
                |(name, key, configured, remote, registered_unix, generation)| ApplicationView {
                    fingerprint: key.fingerprint(),
                    configured,
                    remote,
                    grants: grants.held(&name).len(),
                    registered_unix,
                    connected: bound.iter().any(|(b, g)| *b == name && *g == generation),
                    name,
                },
            )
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
            let bound = &state.bound;
            let over_iroh: HashSet<u64> = state
                .over_iroh
                .iter()
                .copied()
                .filter(|c| bound.contains_key(c))
                .collect();
            state.over_iroh = over_iroh;
            state.retain_routes(|r| r.app != name);
            state.declarations.remove(name).unwrap_or_default()
        };
        let flush = {
            let mut grants = self.store();
            let mark = grants.write_mark();
            for token in grants.tokens_held(name, None) {
                grants.revoke(&token);
            }
            for d in digests.values() {
                for k in d.every_kind() {
                    grants.remove_environment(&provided_env_key(name, &d.digest, &k));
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
    ///
    /// An iroh peer is an application only on a connection that proved it:
    /// its context carries the application (set by the transport from
    /// [`AppSessions`] after `prove`) and a connection id, which must be
    /// bound below like any socket's.
    fn session(&self, cx: &impl AsOrigin) -> Result<(String, u64), Denied> {
        if cx.origin().is_some() {
            return Err(Denied::NotAuthorized);
        }
        if cx.peer().is_some() && cx.connection().is_none() {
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

/// A handshake call's refusals: a page never binds, and a context with no
/// connection, or whose transport does not name the connection (its
/// channel), has nothing to bind: the handshake signs the channel, so a
/// proof relayed from another connection binds nobody.
///
/// An iroh peer may run the handshake (a remote daemon, the maintainer's
/// decision; `modes.md`), on a channel that names exactly the two node ids
/// QUIC proved: `iroh:<the peer's key>><this daemon's identity>`. The
/// transport writes it from the connection, and it is checked here too, so
/// a context that carries a peer key and any other channel binds nobody.
fn handshake_conn(
    cx: &impl AsOrigin,
    identity: &ezcap::PublicKey,
) -> Result<(u64, String), Denied> {
    if cx.origin().is_some() {
        return Err(Denied::NotAuthorized);
    }
    let conn = cx.connection().ok_or(Denied::NotAuthorized)?;
    let channel = cx.channel().ok_or(Denied::NotAuthorized)?;
    if let Some(peer) = cx.peer() {
        if channel != icanhaz_client::session::Channel::iroh(peer, identity) {
            return Err(Denied::NotAuthorized);
        }
    }
    Ok((conn, channel.to_string()))
}

///
/// An identifier, by the subject's character set (`[A-Za-z0-9@/_.:+-]`),
/// which is every character a WIT path needs (package `ns:pkg@version`,
/// `/interface`, `.resource`, kebab-case names) and no more: the tray shows
/// it beside the application, and a bidi override or a zero-width
/// character must not make one kind read as another (the host's review of
/// the plugin's side, 9).
fn valid_kind_path(kind: &str) -> bool {
    !kind.is_empty()
        && kind.len() <= 512
        && kind
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"@/_.:+-".contains(&b))
}

/// Whether `pin` may be what a grant is pinned to: shown at consent and
/// handed to the provider, so bounded like a subject.
/// A pin is shown at consent beside the application and the kind, and
/// names what the grant acts on at the provider (a plugin id): an
/// identifier, by the subject's grammar, not text (host review of provided,
/// item 11: a bidi override or a zero-width character made one plugin's id
/// read as another's).
fn valid_pin(pin: &str) -> Result<(), String> {
    valid_subject(pin).map_err(|e| e.replace("a subject", "a pin"))
}

/// The interface `kind` is a function of, when it is one
/// (`ns:pkg/iface@x.y.z.func`: a served interface's are always versioned),
/// else `kind` itself. A resource method of a declared kind
/// (`ns:pkg/iface.resource`, unversioned) is its own name, as before.
fn interface_of(kind: &str) -> String {
    match ezcap::Kind::new(kind).parse() {
        Ok(parts) if parts.version.is_some() && parts.path.len() == 1 => format!(
            "{}/{}@{}",
            parts.package,
            parts.interface,
            parts.version.as_deref().unwrap_or_default()
        ),
        _ => kind.to_string(),
    }
}

fn resolve_wit(wit: &[u8]) -> Result<wit_parser::Resolve, Denied> {
    decode_wit(wit).map(|(resolve, _)| resolve)
}

/// `wit` resolved, and the world it encodes ([`world_of`]).
fn decode_wit(wit: &[u8]) -> Result<(wit_parser::Resolve, String), Denied> {
    let not_wit = |e: String| Denied::Unsupported(format!("not a binary WIT package: {e}"));
    match wit_parser::decoding::decode(wit).map_err(|e| not_wit(format!("{e:#}")))? {
        wit_parser::decoding::DecodedWasm::WitPackage(resolve, package) => {
            let world = world_in(&resolve, package);
            Ok((resolve, world))
        }
        wit_parser::decoding::DecodedWasm::Component(..) => {
            Err(not_wit("a component, not a WIT package".to_string()))
        }
    }
}

/// The world a declaration's bytes encode: `ns:pkg/world`, the version left
/// out, so a declaration of the same world in a later version of its
/// package replaces the earlier one. Bytes whose package has no world, or
/// more than one, are their package's (`ns:pkg`): a slot of their own.
/// Bytes that are no WIT package at all (allowed for opaque kinds alone,
/// which the daemon never resolves) share one slot, the empty name.
pub(crate) fn world_of(wit: &[u8]) -> String {
    decode_wit(wit).map(|(_, world)| world).unwrap_or_default()
}

fn world_in(resolve: &wit_parser::Resolve, package: wit_parser::PackageId) -> String {
    let package = &resolve.packages[package];
    let name = format!("{}:{}", package.name.namespace, package.name.name);
    match package.worlds.keys().collect::<Vec<_>>()[..] {
        [world] => format!("{name}/{world}"),
        _ => name,
    }
}

// ==============================================================================
// What an application may serve
// ==============================================================================

// The rules are provided.md's "call shape (v1)", checked once at `declare`
// so that the route (which decodes, admits and forwards by the WIT) never
// meets a shape it cannot relay soundly:
//
// - the namespace is the application's name, so it cannot squat on the
//   daemon's interfaces, a store component's or another application's;
// - a version is required and exact, so a grant names one interface, never
//   a family of them;
// - flat functions, `grant: string` first (the daemon replaces it with the
//   call context, and the token never reaches the provider) and a `result`
//   last (a function with no result would decode as success from a dropped
//   stream);
// - values only: no stream, future, resource, handle, error-context or map
//   anywhere, so a call carries no sub-frames and the daemon can buffer,
//   decode and re-encode it;
// - never opaque: the gate admits calls on a served kind, and the daemon
//   admits nothing on an opaque one.

/// Check `serve` (interface, pin required) against `resolve` for `app`,
/// with `opaque` the declaration's opaque kinds: each interface's row (its
/// functions listed) and its id, or the first refusal.
fn check_served(
    app: &str,
    resolve: &wit_parser::Resolve,
    serve: &[(String, bool)],
    opaque: &[String],
) -> Result<Vec<(ServedRow, wit_parser::InterfaceId)>, Denied> {
    let refuse = |interface: &str, why: &str| {
        Denied::Unsupported(format!("cannot serve `{interface}`: {why}"))
    };
    let mut rows: Vec<(ServedRow, wit_parser::InterfaceId)> = Vec::new();
    for (interface, pin_required) in serve {
        let interface = interface.as_str();
        if !valid_kind_path(interface) {
            return Err(refuse(interface, "not a kind path"));
        }
        let parts = ezcap::Kind::new(interface)
            .parse()
            .map_err(|e| refuse(interface, &e.to_string()))?;
        let Some(version) = parts.version.as_deref() else {
            return Err(refuse(interface, "a served interface names its version"));
        };
        let exact = {
            let numbers: Vec<&str> = version.split('.').collect();
            numbers.len() == 3
                && numbers
                    .iter()
                    .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        };
        if !exact {
            return Err(refuse(interface, "the version is `MAJOR.MINOR.PATCH`"));
        }
        // Path empty, and spelled as parsed: the route and the grants match
        // this string exactly.
        if !parts.path.is_empty()
            || format!("{}/{}@{version}", parts.package, parts.interface) != interface
        {
            return Err(refuse(interface, "an interface, `ns:pkg/iface@x.y.z`"));
        }
        let namespace = parts.package.split_once(':').map(|(ns, _)| ns);
        if namespace != Some(app) {
            return Err(refuse(
                interface,
                &format!("`{app}` serves only interfaces in the `{app}:` namespace"),
            ));
        }
        if rows.iter().any(|(r, _)| r.interface == interface) {
            return Err(refuse(interface, "served twice"));
        }
        if opaque.iter().any(|k| overlaps_served(k, &parts)) {
            return Err(refuse(interface, "it is also an opaque kind"));
        }
        let id =
            ezcap::env::find_interface(resolve, &parts.package, &parts.interface, Some(version))
                .ok_or_else(|| refuse(interface, "no such interface in the declared WIT"))?;
        let iface = resolve
            .interfaces
            .get(id)
            .ok_or_else(|| refuse(interface, "no such interface in the declared WIT"))?;
        let declares_resource = iface.types.values().any(|t| {
            resolve
                .types
                .get(*t)
                .is_some_and(|d| matches!(d.kind, wit_parser::TypeDefKind::Resource))
        });
        if declares_resource {
            return Err(refuse(interface, "it declares a resource"));
        }
        if iface.functions.is_empty() || iface.functions.len() > MAX_SERVED_FUNCTIONS {
            return Err(refuse(
                interface,
                &format!("a served interface has 1 to {MAX_SERVED_FUNCTIONS} functions"),
            ));
        }
        let mut functions = Vec::new();
        for (name, func) in &iface.functions {
            let refuse_fn = |why: &str| refuse(interface, &format!("`{name}`: {why}"));
            if name.len() > MAX_IDENT || func.params.iter().any(|p| p.name.len() > MAX_IDENT) {
                return Err(refuse_fn(&format!("a name longer than {MAX_IDENT} bytes")));
            }
            if func.kind != wit_parser::FunctionKind::Freestanding {
                return Err(refuse_fn("only flat, synchronous functions are served"));
            }
            match func.params.first() {
                Some(first) if first.name == "grant" && first.ty == wit_parser::Type::String => {}
                _ => return Err(refuse_fn("the first parameter is `grant: string`")),
            }
            if !func.result.is_some_and(|r| is_result(resolve, &r, 0)) {
                return Err(refuse_fn("the result is a `result<_, _>`"));
            }
            // One node budget for the whole signature (host review of
            // provided, item 1: a named type is walked at every use, so
            // depth alone does not bound the walk).
            let mut budget = MAX_TYPE_NODES;
            for ty in func
                .params
                .iter()
                .map(|p| &p.ty)
                .chain(func.result.as_ref())
            {
                value_only(resolve, ty, 0, &mut budget).map_err(|why| refuse_fn(&why))?;
            }
            functions.push(name.clone());
        }
        rows.push((
            ServedRow {
                interface: interface.to_string(),
                pin_required: *pin_required,
                functions,
            },
            id,
        ));
    }
    Ok(rows)
}

/// Whether the kind `kind` names the served interface `served` or anything
/// in it, under any spelling: the same package and interface, with the same
/// version or none.
fn overlaps_served(kind: &str, served: &ezcap::types::KindParts) -> bool {
    ezcap::Kind::new(kind).parse().is_ok_and(|k| {
        k.package == served.package
            && k.interface == served.interface
            && (k.version.is_none() || k.version == served.version)
    })
}

/// Whether `ty` is a `result`, through aliases.
fn is_result(resolve: &wit_parser::Resolve, ty: &wit_parser::Type, depth: usize) -> bool {
    use wit_parser::{Type, TypeDefKind};
    let Type::Id(id) = ty else { return false };
    match resolve.types.get(*id).map(|d| &d.kind) {
        Some(TypeDefKind::Result(_)) => true,
        Some(TypeDefKind::Type(inner)) if depth < MAX_TYPE_DEPTH => {
            is_result(resolve, inner, depth + 1)
        }
        _ => false,
    }
}

/// Whether `ty` is made of values only, walking aliases and every compound
/// type: the reason it is not, if not.
fn value_only(
    resolve: &wit_parser::Resolve,
    ty: &wit_parser::Type,
    depth: usize,
    budget: &mut usize,
) -> Result<(), String> {
    use wit_parser::{Type, TypeDefKind};
    if depth > MAX_TYPE_DEPTH {
        return Err(format!("types nest deeper than {MAX_TYPE_DEPTH}"));
    }
    *budget = budget
        .checked_sub(1)
        .ok_or_else(|| format!("the signature expands to more than {MAX_TYPE_NODES} type nodes"))?;
    let id = match ty {
        Type::ErrorContext => return Err("an `error-context` is not a value".to_string()),
        Type::Id(id) => *id,
        _ => return Ok(()),
    };
    let Some(def) = resolve.types.get(id) else {
        return Err("a type the WIT does not define".to_string());
    };
    // Names are at most `MAX_IDENT` bytes (item 7): the decoder binds a
    // case's name for every value of it, so a long one multiplied a
    // one-byte discriminant into its length.
    let short = |names: Vec<&String>| names.iter().all(|n| n.len() <= MAX_IDENT);
    let short = match &def.kind {
        TypeDefKind::Record(r) => short(r.fields.iter().map(|f| &f.name).collect()),
        TypeDefKind::Variant(v) => short(v.cases.iter().map(|c| &c.name).collect()),
        TypeDefKind::Enum(e) => short(e.cases.iter().map(|c| &c.name).collect()),
        TypeDefKind::Flags(f) => short(f.flags.iter().map(|f| &f.name).collect()),
        _ => true,
    };
    if !short {
        return Err(format!("a name longer than {MAX_IDENT} bytes"));
    }
    let budget = std::cell::RefCell::new(budget);
    let inner = |ty: &Type| value_only(resolve, ty, depth + 1, &mut budget.borrow_mut());
    match &def.kind {
        TypeDefKind::Record(r) => r.fields.iter().try_for_each(|f| inner(&f.ty)),
        TypeDefKind::Tuple(t) => t.types.iter().try_for_each(inner),
        TypeDefKind::Variant(v) => v
            .cases
            .iter()
            .filter_map(|c| c.ty.as_ref())
            .try_for_each(inner),
        TypeDefKind::Result(r) => r.ok.iter().chain(&r.err).try_for_each(inner),
        TypeDefKind::Option(t)
        | TypeDefKind::List(t)
        | TypeDefKind::FixedLengthList(t, _)
        | TypeDefKind::Type(t) => inner(t),
        TypeDefKind::Flags(_) | TypeDefKind::Enum(_) => Ok(()),
        TypeDefKind::Resource | TypeDefKind::Handle(_) => {
            Err("a resource is not a value (not served yet)".to_string())
        }
        TypeDefKind::Future(_) => Err("a `future` is not a value".to_string()),
        TypeDefKind::Stream(_) => Err("a `stream` is not a value".to_string()),
        // TODO: a `map` is a value, but the route's decoder does not read
        // one yet; refused until it does.
        TypeDefKind::Map(..) => Err("a `map` is not served yet".to_string()),
        TypeDefKind::Unknown => Err("a type the WIT does not define".to_string()),
    }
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

impl bindings::exports::icanhaz::nocap::applications::Handler for Called<Applications> {
    async fn hello(
        &self,
        name: String,
        nonce: Bytes,
    ) -> std::io::Result<Result<DaemonHello, Denied>> {
        let cx = &self.cx;
        let own = self.store().identity();
        let (conn, channel) = match handshake_conn(cx, &own) {
            Ok(conn) => conn,
            Err(denied) => return Ok(Err(denied)),
        };
        let Ok(nonce_a) = <[u8; NONCE_LEN]>::try_from(nonce.as_ref()) else {
            return Ok(Err(Denied::Unsupported(format!(
                "a nonce is {NONCE_LEN} bytes"
            ))));
        };
        // A peer is answered only for the application its key is, and one
        // allowed to bind over iroh; every other name is refused the same
        // way as a name nobody registered (host review of the iroh stream,
        // item 6: answering a registered name for anyone told the network
        // which applications this daemon knows).
        //
        // A stranger on a socket (another machine, another account: host
        // review 25, finding 9) is answered alike for *every* name, known
        // or not: it could tell a registered name by the signed reply. The
        // answer names nobody (the signature is over what the stranger
        // sent and the daemon's own nonce; the daemon's identity is no
        // secret), and `prove` then fails for an unknown name exactly as
        // for a wrong key. This user's own programs are still told a name
        // is not known: that is how one learns it must register.
        let known = match (self.registry().by_name.get(&name), cx.peer()) {
            (Some(r), Some(peer)) => r.key.as_ed25519() == Some(peer) && r.remote,
            (Some(_), None) => true,
            (None, None) => cx.remote(),
            (None, Some(_)) => false,
        };
        if !known {
            return Ok(Err(Denied::NotAuthorized));
        }
        let nonce_d = random_nonce()
            .context("mint the daemon's nonce")
            .map_err(std::io::Error::other)?;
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
        let ttl = self.pending_ttl();
        let mut state = self.state();
        // One handshake in flight per connection: a second `hello` replaces
        // the first, whose nonce then answers nothing.
        state.drop_pending(conn);
        state.expire_pending(ttl);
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

    async fn prove(&self, signature: Bytes) -> std::io::Result<Result<(), Denied>> {
        let cx = &self.cx;
        let own = self.store().identity();
        let (conn, channel) = match handshake_conn(cx, &own) {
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
            .map(|r| (r.key, r.generation, r.remote));
        let Some((key, generation, remote)) = registered else {
            return Ok(Err(Denied::NotAuthorized));
        };
        // Over iroh, only an application allowed to bind remotely, from a
        // peer the host allowlist admits (host review of the iroh stream,
        // item 2).
        if let Some(peer) = cx.peer() {
            if !remote {
                tracing::info!(app = %pending.name, conn, "application handshake refused: not allowed to bind over iroh");
                return Ok(Err(Denied::NotAuthorized));
            }
            if !self.inner.broker.host_allows(
                &crate::broker::peer_principal(peer),
                "an application session",
            ) {
                return Ok(Err(Denied::NotAuthorized));
            }
        }
        // An iroh peer binds only as the application whose key it is: its
        // node key is the application key (an application's endpoint uses it), so
        // a peer holding some other key cannot be any application, even one
        // whose proof it somehow had.
        if cx.peer().is_some_and(|peer| key.as_ed25519() != Some(peer)) {
            tracing::info!(app = %pending.name, conn, "application handshake refused: the peer is not the application's key");
            return Ok(Err(Denied::NotAuthorized));
        }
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
        if cx.peer().is_some() {
            state.over_iroh.insert(conn);
        } else {
            state.over_iroh.remove(&conn);
        }
        self.inner.sessions.bind(conn, pending.name);
        Ok(Ok(()))
    }

    async fn register(
        &self,
        name: String,
        public_key: String,
        reason: String,
        nonce: Bytes,
    ) -> std::io::Result<Result<Registration, Denied>> {
        let cx = &self.cx;
        if cx.origin().is_some() {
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
        let key: ApplicationKey = match public_key.parse() {
            Ok(key) => key,
            Err(e) => return Ok(Err(Denied::Unsupported(format!("public key: {e}")))),
        };
        // An iroh peer registers only its own key: the key QUIC proved is
        // the one it would prove with, so it cannot register a name for
        // anyone else. That makes it an Ed25519 key, a node key's kind.
        if let Some(peer) = cx.peer() {
            match key.as_ed25519() {
                Some(own) if own == peer => {}
                Some(_) => return Ok(Err(Denied::NotAuthorized)),
                None => {
                    return Ok(Err(Denied::Unsupported(format!(
                        "over iroh an application's key is its node key, an Ed25519 key, not {}",
                        key.algorithm()
                    ))))
                }
            }
        }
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
        // A peer the human has not approved as a host raises no prompt: its
        // attempt is recorded for the review list, as any peer request is.
        // Gated on the peer's own key, whatever session its connection
        // holds (host review of the iroh stream, item 7: the context's
        // principal is the application once a session is bound, and an
        // application is never gated).
        if let Some(peer) = cx.peer() {
            if !self.inner.broker.host_admits(
                &crate::broker::peer_principal(peer),
                "registering an application",
            ) {
                return Ok(Err(Denied::NotAuthorized));
            }
        }
        // Registered over iroh: it may bind over iroh, which the prompt says
        // (a socket's registration is local-only).
        let remote = cx.peer().is_some();
        let want = Want::Application {
            name: name.clone(),
            fingerprint: key.fingerprint(),
            remote,
        };
        // A peer's registration is labelled by the peer that asked, not by
        // whatever application its connection holds.
        let requester = match cx.peer() {
            Some(peer) => crate::broker::peer_principal(peer)
                .display_name
                .unwrap_or_else(|| peer.to_string()),
            None => crate::broker::principal_label_of(cx),
        };
        if !self.inner.broker.ask(&want, &reason, &requester).await {
            return Ok(Err(Denied::UserRejected));
        }
        let registered_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or_default();
        {
            let mut registry = self.registry();
            // Two registrations may have raced through consent.
            match registry.by_name.get(&name) {
                Some(r) if r.configured => return Ok(Err(Denied::NotAuthorized)),
                Some(r) if r.key == key => return Ok(Ok(identity)),
                Some(_) => return Ok(Err(Denied::NotAuthorized)),
                None => {}
            }
            registry.insert(&name, key, false, remote, Some(registered_at));
        }
        if let Some(db) = self.db() {
            let row = serde_json::to_vec(&RegisteredRow {
                key,
                configured: false,
                remote,
                registered_unix: Some(registered_at),
            })
            .context("encode a registration")
            .map_err(std::io::Error::other)?;
            if let Err(err) = db.state_set("broker", &format!("app:{name}"), &row).await {
                // Not durable: undo, so nothing stands that a restart forgets.
                self.registry().by_name.remove(&name);
                return Ok(Err(crate::broker::not_persisted(&format!("{err:#}"))));
            }
        }
        tracing::info!(
            app = %name,
            fingerprint = %key.fingerprint(),
            algorithm = %key.algorithm(),
            "application registered"
        );
        Ok(Ok(identity))
    }

    async fn rekey(
        &self,
        public_key: String,
        signature: Bytes,
    ) -> std::io::Result<Result<(), Denied>> {
        let cx = &self.cx;
        // The application a `prove` bound this socket to, at the
        // registration it proved: the old key's holder, on this connection.
        let (name, generation) = match self.session(cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        if cx.peer().is_some() {
            return Ok(Err(Denied::Unsupported(
                "over iroh an application's key is its endpoint's node key: an endpoint with \
                 another key is another application, which registers"
                    .to_string(),
            )));
        }
        // An in-process application proved no key to move from.
        let identity = self.store().identity();
        let channel = match handshake_conn(cx, &identity) {
            Ok((_, channel)) => channel,
            Err(denied) => return Ok(Err(denied)),
        };
        let new: ApplicationKey = match public_key.parse() {
            Ok(key) => key,
            Err(e) => return Ok(Err(Denied::Unsupported(format!("public key: {e}")))),
        };
        let registered = self
            .registry()
            .by_name
            .get(&name)
            .filter(|r| r.generation == generation)
            .map(|r| (r.key, r.configured, r.remote, r.registered_unix));
        let Some((old, configured, remote, registered_unix)) = registered else {
            return Ok(Err(Denied::NotAuthorized));
        };
        // Its key is what whoever started the daemon gave, as for `register`.
        if configured {
            return Ok(Err(Denied::Unsupported(format!(
                "`{name}` is given in the daemon's configuration, and so is its key: give the new \
                 key there, `{name}=<new key>,succeeds:<the key now>`"
            ))));
        }
        // A lost reply, retried.
        if new == old {
            return Ok(Ok(()));
        }
        if remote && new.as_ed25519().is_none() {
            return Ok(Err(Denied::Unsupported(format!(
                "`{name}` may bind over iroh, where its key is its node key: an Ed25519 key, \
                 not {}",
                new.algorithm()
            ))));
        }
        // Signed by the new key over this registration and this socket: the
        // move names a key its caller holds, for this daemon only.
        let parts = rekey_parts(&name, &old, &new, &identity, &channel);
        let parts: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
        if !new.verify_message(REKEY_DOMAIN, &parts, &signature) {
            tracing::info!(app = %name, "application key not replaced: the new key's signature does not verify");
            return Ok(Err(Denied::NotAuthorized));
        }
        // The same registration (its generation): its grants, declarations
        // and bound sessions go on as they were, under the new key.
        {
            let mut registry = self.registry();
            match registry.by_name.get_mut(&name) {
                Some(r) if r.generation == generation && r.key == old => r.key = new,
                Some(r) if r.generation == generation && r.key == new => return Ok(Ok(())),
                // Removed, registered again or moved elsewhere meanwhile.
                _ => return Ok(Err(Denied::NotAuthorized)),
            }
        }
        if let Some(db) = self.db() {
            let row = serde_json::to_vec(&RegisteredRow {
                key: new,
                configured: false,
                remote,
                registered_unix,
            })
            .context("encode a registration")
            .map_err(std::io::Error::other)?;
            if let Err(err) = db.state_set("broker", &format!("app:{name}"), &row).await {
                // Not durable: undo, so the key a restart reads is the one
                // in use.
                if let Some(r) = self.registry().by_name.get_mut(&name) {
                    if r.generation == generation && r.key == new {
                        r.key = old;
                    }
                }
                return Ok(Err(crate::broker::not_persisted(&format!("{err:#}"))));
            }
        }
        tracing::info!(
            app = %name,
            from = %old.fingerprint(),
            to = %new.fingerprint(),
            algorithm = %new.algorithm(),
            "application key replaced: its registration goes on under the new key"
        );
        Ok(Ok(()))
    }

    async fn declare(&self, declaration: Declaration) -> std::io::Result<Result<String, Denied>> {
        let cx = &self.cx;
        let (app, generation) = match self.session(cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        let Declaration {
            wit,
            kinds,
            opaque,
            serve,
        } = declaration;
        if wit.len() > MAX_DECLARATION_BYTES {
            return Ok(Err(Denied::Unsupported(format!(
                "a declaration is at most {MAX_DECLARATION_BYTES} bytes"
            ))));
        }
        // `serve` alone is a declaration: its interfaces are its kinds.
        let total = kinds.len() + opaque.len();
        if total + serve.len() == 0 || total > MAX_DECLARED_KINDS {
            return Ok(Err(Denied::Unsupported(format!(
                "a declaration names 1 to {MAX_DECLARED_KINDS} kinds"
            ))));
        }
        if serve.len() > MAX_SERVED {
            return Ok(Err(Denied::Unsupported(format!(
                "a declaration serves at most {MAX_SERVED} interfaces"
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

        // Resolved once, outside the lock, for the served interfaces' checks
        // and every environment, and for the world the bytes encode. Opaque
        // kinds alone need no WIT (the daemon admits nothing on them), so
        // their bytes may be anything: they are read for a world only.
        let (resolve, world) = if kinds.is_empty() && serve.is_empty() {
            (None, world_of(&wit))
        } else {
            match decode_wit(&wit) {
                Ok((resolve, world)) => (Some(Arc::new(resolve)), world),
                Err(denied) => return Ok(Err(denied)),
            }
        };
        let serve: Vec<(String, bool)> = serve
            .into_iter()
            .map(
                |ServedWire {
                     interface,
                     pin_required,
                 }| (interface, pin_required),
            )
            .collect();
        let served = match &resolve {
            Some(resolve) if !serve.is_empty() => {
                match check_served(&app, resolve, &serve, &opaque) {
                    Ok(served) => served,
                    Err(denied) => return Ok(Err(denied)),
                }
            }
            _ => Vec::new(),
        };

        // Check, install and record under one lock: two identical declares
        // racing must not both install (one would replace the membrane the
        // other's first grant is minted under).
        let forgotten;
        let decl = {
            let mut state = self.state();
            // First, what is retired or unused is forgotten (U3 fix 1),
            // under this lock: a world retired since the last prune (its
            // last grant revoked) cannot own a name again by what this
            // declare withdraws, nor be declared again in its old slot
            // past the bound (fix 2).
            forgotten = self.forget_unused(&mut state, &app);
            // The worlds counted toward the bound: every world kept now,
            // none retired. Asked in both arms below: the same bytes of a
            // world not counted are a new world's (fix 2).
            let counted: HashSet<String> = state
                .declarations
                .get(&app)
                .into_iter()
                .flat_map(HashMap::values)
                .map(|d| d.world.clone())
                .collect();
            if !counted.contains(world.as_str()) && counted.len() >= MAX_CURRENT_WORLDS {
                return Ok(Err(Denied::Unsupported(format!(
                    "an application declares at most {MAX_CURRENT_WORLDS} worlds"
                ))));
            }
            // The same bytes declared again: nothing new (it becomes its
            // world's latest declaration again if a later one had replaced
            // it, or another world's had taken one of its names), or
            // (with kinds or interfaces the first did not name) an addition
            // beside the existing environments. A kind cannot move between
            // typed and opaque under one digest, and a served interface's pin
            // rule is fixed with it.
            let existing = state
                .declarations
                .get(&app)
                .and_then(|d| d.get(&digest))
                .cloned();
            let (new_kinds, new_opaque, new_serve) = match &existing {
                Some(d) => {
                    let opaque_now = d.opaque.iter().chain(&opaque);
                    let flipped = kinds.iter().any(|k| d.opaque.contains(k))
                        || opaque.iter().any(|k| d.typed().contains(k))
                        || served.iter().any(|(row, _)| {
                            let parts = ezcap::Kind::new(row.interface.as_str())
                                .parse()
                                .expect("checked by check_served");
                            opaque_now.clone().any(|k| overlaps_served(k, &parts))
                        })
                        || d.serve.iter().any(|old| {
                            let parts = ezcap::Kind::new(old.interface.as_str())
                                .parse()
                                .expect("checked when it was declared");
                            opaque.iter().any(|k| overlaps_served(k, &parts))
                        });
                    if flipped {
                        return Ok(Err(Denied::Unsupported(
                            "a kind is typed or opaque for the life of a declaration".to_string(),
                        )));
                    }
                    if served.iter().any(|(row, _)| {
                        d.serve.iter().any(|old| {
                            old.interface == row.interface && old.pin_required != row.pin_required
                        })
                    }) {
                        return Ok(Err(Denied::Unsupported(
                            "a served interface's pin rule is fixed for the life of a declaration"
                                .to_string(),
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
                    let ns: Vec<ServedRow> = served
                        .iter()
                        .map(|(row, _)| row)
                        .filter(|row| !d.serve.iter().any(|old| old.interface == row.interface))
                        .cloned()
                        .collect();
                    if d.kinds.len() + d.opaque.len() + nk.len() + no.len() > MAX_DECLARED_KINDS {
                        return Ok(Err(Denied::Unsupported(format!(
                            "a declaration names at most {MAX_DECLARED_KINDS} kinds"
                        ))));
                    }
                    if d.serve.len() + ns.len() > MAX_SERVED {
                        return Ok(Err(Denied::Unsupported(format!(
                            "a declaration serves at most {MAX_SERVED} interfaces"
                        ))));
                    }
                    (nk, no, ns)
                }
                None => {
                    // New bytes. Of a world the application has, they replace
                    // that world's current declaration; of a new world they
                    // stand beside the others, up to the bound (asked above).
                    (
                        kinds.clone(),
                        opaque.clone(),
                        served.iter().map(|(row, _)| row.clone()).collect(),
                    )
                }
            };
            // Nothing to record when these very bytes come again, unchanged,
            // and every name they name belongs to them already (a reconnect).
            // That they own every name implies they are their world's
            // current declaration: a declaration names at least one kind or
            // interface, and only current ones own any.
            let owns_all = existing.as_ref().is_some_and(|d| {
                d.every_kind().iter().all(|k| {
                    state
                        .current_for(&app, k)
                        .is_some_and(|c| c.digest == digest)
                })
            });
            let unchanged = new_kinds.is_empty() && new_opaque.is_empty() && new_serve.is_empty();
            if unchanged && owns_all {
                None
            } else {
                // Typed kinds to install: the new declared ones and the new
                // served interfaces' (the interface, and each function).
                let mut install_kinds = new_kinds.clone();
                for kind in new_serve.iter().flat_map(ServedRow::kinds) {
                    if !install_kinds.contains(&kind) {
                        install_kinds.push(kind);
                    }
                }
                if let Err(denied) = self.install(
                    &app,
                    &digest,
                    resolve.as_deref(),
                    &wit,
                    &install_kinds,
                    &new_opaque,
                ) {
                    return Ok(Err(denied));
                }
                let seq = state.next_seq;
                state.next_seq += 1;
                let by_digest = state.declarations.entry(app.clone()).or_default();
                let recorded = match by_digest.get_mut(&digest) {
                    Some(d) => {
                        d.kinds.extend(new_kinds);
                        d.opaque.extend(new_opaque);
                        d.serve.extend(new_serve);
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
                            serve: new_serve,
                            world: world.clone(),
                        };
                        by_digest.insert(digest.clone(), d.clone());
                        d
                    }
                };
                // A name another current world names too is now this
                // declaration's (the latest declared): said once, here, as
                // it moves. Nothing is refused for it: an application
                // reorganising its worlds may declare them in either order.
                let others: Vec<&Declared> = state
                    .current_worlds(&app)
                    .into_iter()
                    .filter(|c| c.world != recorded.world)
                    .collect();
                let shared: Vec<String> = recorded
                    .every_kind()
                    .into_iter()
                    .filter(|k| others.iter().any(|c| c.names(k)))
                    .collect();
                if !shared.is_empty() {
                    tracing::warn!(
                        %app,
                        world = %recorded.world,
                        names = ?shared,
                        "names in two of its current worlds belong to the one declared last: this one"
                    );
                    #[cfg(test)]
                    self.inner
                        .hooks
                        .shared
                        .lock()
                        .expect(HOOK_LOCK)
                        .push(shared);
                }
                Some(recorded)
            }
        };
        // The rows of what was forgotten before deciding (U3 fix 1).
        self.delete_rows(&app, forgotten).await;
        if let (Some(decl), Some(db)) = (&decl, self.db()) {
            let row = serde_json::to_vec(decl)
                .context("encode a declaration")
                .map_err(std::io::Error::other)?;
            if let Err(err) = db
                .state_set("broker", &format!("appdecl:{app}:{digest}"), &row)
                .await
            {
                return Ok(Err(crate::broker::not_persisted(&format!("{err:#}"))));
            }
        }
        if decl.is_some() {
            tracing::info!(%app, %digest, "application declaration");
            self.prune(&app).await;
        }

        // The routes move to this session: it is the last to declare these
        // interfaces. Not if the registration went meanwhile (a `remove`
        // dropped its routes; a later registrant inherits none).
        let routed: Vec<Served> = match &resolve {
            Some(resolve) if !served.is_empty() => {
                let mut state = self.state();
                // Nor if another session declared this world anew meanwhile:
                // the older route written over the newer would leave the
                // interface with no provider.
                let current = state
                    .current_worlds(&app)
                    .iter()
                    .any(|d| d.digest == digest);
                if !current || self.registry().generation(&app) != Some(generation) {
                    Vec::new()
                } else {
                    served
                        .iter()
                        .map(|(row, iface)| {
                            let route = Route {
                                app: app.clone(),
                                generation,
                                conn: cx.connection(),
                                digest: digest.clone(),
                                interface: row.interface.clone(),
                                pin_required: row.pin_required,
                                resolve: Arc::clone(resolve),
                                iface: *iface,
                            };
                            let served = route.served();
                            state
                                .routes
                                .entry(row.interface.clone())
                                .or_default()
                                .insert(world.clone(), route);
                            served
                        })
                        .collect()
                }
            }
            _ => Vec::new(),
        };
        if !routed.is_empty() {
            let hooks = self
                .inner
                .served_hooks
                .lock()
                .expect("the hooks are a plain list: a panic cannot leave it torn")
                .clone();
            for served in routed {
                tracing::info!(%app, interface = %served.interface, conn = ?served.conn, "serving");
                for hook in &hooks {
                    if let Err(why) = hook(served.clone()).await {
                        // Not served after all: the route goes (if it is
                        // still this session's), and the declare fails.
                        let mut state = self.state();
                        if let Some(by_world) = state.routes.get_mut(&served.interface) {
                            if by_world.get(&world).is_some_and(|r| r.conn == served.conn) {
                                by_world.remove(&world);
                            }
                            if by_world.is_empty() {
                                state.routes.remove(&served.interface);
                            }
                        }
                        return Ok(Err(Denied::Unsupported(format!(
                            "`{}` cannot be served: {why}",
                            served.interface
                        ))));
                    }
                }
            }
        }
        Ok(Ok(digest))
    }

    async fn request_for(
        &self,
        subject: String,
        mut want: CapabilityKind,
        scope: ScopeWire,
        reason: String,
    ) -> std::io::Result<Result<HeldWire, Denied>> {
        let cx = &self.cx;
        let (app, generation) = match self.session(cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        if let Err(e) = valid_subject(&subject) {
            return Ok(Err(Denied::Unsupported(e)));
        }
        // A provided kind must be this application's, one it declared (a
        // served interface's included); the daemon names the declaration its
        // scope is checked against, whatever the request said. Others ask
        // for a served one through `broker.request` ([`Applications::serving`]).
        if let CapabilityKind::Provided(p) = &mut want {
            if p.app != app {
                return Ok(Err(Denied::NotAuthorized));
            }
            let state = self.state();
            if state.declarations.get(&app).is_none_or(HashMap::is_empty) {
                return Ok(Err(Denied::Unsupported(
                    "this application has declared nothing".to_string(),
                )));
            }
            let Some(current) = state.current_for(&app, &p.kind) else {
                return Ok(Err(Denied::Unsupported(format!(
                    "`{}` is not a kind this application declared",
                    p.kind
                ))));
            };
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
                    app: app.clone(),
                    remote: cx.peer().is_some(),
                    lifetime: GrantStore::<CapabilityKind>::FOREVER,
                    still_registered: Box::new(still),
                }),
                None,
                false,
                // `request-for` is an application's: never the operator's.
                false,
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
        token: String,
        extra: ScopeWire,
    ) -> std::io::Result<Result<HeldWire, Denied>> {
        let cx = &self.cx;
        let (app, _) = match self.session(cx) {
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

    async fn release(&self, token: String) -> std::io::Result<Result<bool, Denied>> {
        let cx = &self.cx;
        let (app, _) = match self.session(cx) {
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

    async fn release_subject(&self, subject: String) -> std::io::Result<Result<u32, Denied>> {
        let cx = &self.cx;
        let (app, _) = match self.session(cx) {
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

    async fn revoke_pinned(&self, pin: String) -> std::io::Result<Result<u32, Denied>> {
        let cx = &self.cx;
        let (app, _) = match self.session(cx) {
            Ok(session) => session,
            Err(denied) => return Ok(Err(denied)),
        };
        // The session's own application only: its kinds are the ones it
        // declared (a `provided` kind names its application), so another
        // application cannot reach these grants through this call.
        let (count, flush) = {
            let mut grants = self.store();
            let mark = grants.write_mark();
            let mut count = 0u32;
            for token in grants.tokens_pinned(&app, &pin) {
                if grants.revoke(&token) {
                    count += 1;
                }
            }
            (count, grants.writes_since(mark))
        };
        if count > 0 {
            tracing::info!(%app, %pin, count, "grants pinned to a withdrawn pin revoked");
        }
        Ok(durable(flush).await.map(|()| count))
    }

    async fn held(&self) -> std::io::Result<Result<Holdings, Denied>> {
        let cx = &self.cx;
        let (app, _) = match self.session(cx) {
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
        after: Option<CursorWire>,
        wait_ms: u32,
    ) -> std::io::Result<Result<ChangeBatch, Denied>> {
        let cx = &self.cx;
        let (app, _) = match self.session(cx) {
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
        // Woken by a removal (or a key change): the waiter is no one now,
        // and says so, rather than hand back an empty batch a holder would
        // take for "nothing changed" (second host review, 1).
        if let Err(denied) = self.session(cx) {
            return Ok(Err(denied));
        }
        let read = self.store().changes_after(&app, &after);
        Ok(Ok(self.batch(read)))
    }
}

// ==============================================================================
// Serving
// ==============================================================================

/// `applications`, answering each invocation for its caller.
pub fn services(provider: Applications) -> crate::Services {
    crate::Services::new().with(move |cx| bindings::Exports(provider.called_by(cx)))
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
    let services =
        crate::broker::services(broker).with(move |cx| bindings::Exports(apps.called_by(cx)));
    // Bound per invocation, as the daemon reads it: a session may be proved
    // after the first of them.
    crate::serve_tcp_as(listener, services, move || crate::ReqCtx {
        app: template.conn.and_then(|c| sessions.app_of(c)),
        ..template.clone()
    })
    .await
}

#[cfg(test)]
#[path = "applications_tests.rs"]
mod tests;
