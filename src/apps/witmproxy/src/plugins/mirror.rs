// SPDX-License-Identifier: AGPL-3.0-only
//! The mirror: witmproxy's copy of the grants it holds at icanhaz.
//!
//! With a daemon (`--plugins-icanhaz` anything but `off`), a plugin's
//! capabilities are grants the daemon issues to witmproxy *for* the plugin
//! (`applications.request-for`, the plugin id as the subject), so the tray
//! lists, narrows and revokes them and a restart of either side keeps them.
//! Calls are still admitted here, in-process, from a copy: the registry's
//! [`GrantStore`] holds every provider
//! grant under the daemon's token, and this module holds the compiled `when`
//! of every event grant. A call never waits on the daemon.
//!
//! **One way in.** [`Mirror::apply`] is the only way a daemon-held grant
//! changes here, whether the state came from `request-for`'s reply, from
//! `restrict`, from a reconcile (`held`) or from the feed (`changes`):
//!
//! - a state older than what the mirror has for that token is ignored, and
//!   a token that was revoked stays revoked (its tombstone outlives every
//!   later state until the next full reconcile), so a revocation the feed
//!   delivered before a reply cannot be undone by the reply;
//! - `current` for an unknown token adopts it under the daemon's token; for
//!   a known one it moves the copy to the daemon's absolute scope in place,
//!   counters kept;
//! - `revoked` revokes the copy and leaves the tombstone.
//!
//! **Never wider than proposed.** What is enforced is the meet of what the
//! plugin proposed and what the daemon holds ([`ezcap::Scope::meet`], host
//! review A2), recomputed whenever either changes. A state whose scope is
//! not canonical, whose meet does not compile here, or that names a kind or
//! a pin witmproxy did not ask for, enforces nothing (fail closed) and says
//! why in the log. A grant for a plugin witmproxy does not know (yet) is
//! kept, enforcing nothing, and left alone at the daemon: an empty database,
//! or a second witmproxy under the name, must not release what the human
//! approved.
//!
//! **The lease.** [`Lease`] says whether the copy is trusted now. By default
//! (`--plugins-icanhaz-lease 0`, the maintainer's decision) it always is:
//! the mirror serves only what witmproxy serves in-process, and a filter
//! that goes silent whenever the daemon is away is the worse failure. A
//! positive lease is the opt-in for fail-closed: past it since the last
//! answered poll, every daemon-held grant admits nothing and no event
//! capability matches, until a reconcile succeeds. The check is one atomic
//! load and a monotonic clock read, on every admission.
//!
//! **The feed** ([`follow`]) is one task per connection: declare, reconcile
//! from `held` under the reconcile gate, then long-poll `changes`; `lost`,
//! a new socket, an error or a lapsed lease means reconcile again before
//! anything new is applied.
//!
//! The logger is not here: witmproxy grants it itself, in the store alone,
//! and never sends it to the daemon (decision 4 of the mission).
//!
//! **Kinds the daemon serves** (`inference`, and `annotator` as a component
//! grant for `icanhaz:annotate/annotate`) are recorded, not enforced: the
//! daemon admits every call on them, so no scope is met or compiled here.
//! The mirror only knows that the grant exists and when it is revoked, and
//! hands its token to the plugin's resource ([`Mirror::served_token`]) so
//! the provider stops handing the resource out once it is gone.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cel_cxx::{Activation, Env, Program};
use icanhaz_broker::broker::{GrantStore, denied_text};
use icanhaz_client::applications::{HeldGrant, Holdings, State as HeldState};
use icanhaz_client::bindings::broker::icanhaz::nocap::types::CapabilityKind as WireKind;
use tracing::{debug, info, warn};

use crate::events::Event;
use crate::plugins::capabilities::Capability;
use crate::plugins::grants::{self, Grants, PluginKind};
use crate::plugins::icanhaz::{Icanhaz, kind_path};
use crate::plugins::icanhaz_daemon::APPLICATION;
use crate::wasm::Admission;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{CapabilityKind, EventKind};
use icanhaz_client::ANNOTATE_INTERFACE;

// ==============================================================================
// The lease
// ==============================================================================

/// Whether the mirror is trusted now: always with no lease, else for `limit`
/// after the last poll the daemon answered. Read on every admission, so it
/// is lock-free: an atomic of milliseconds since the mirror was made.
#[derive(Debug)]
pub struct Lease {
    /// `0`: the mirror is trusted for as long as the daemon is away.
    limit_ms: u64,
    start: Instant,
    /// When the daemon last answered, in milliseconds since `start`.
    /// Negative when a saved copy was answered before this process started
    /// (its age is carried over: second host review, 7).
    answered_ms: std::sync::atomic::AtomicI64,
    /// The same, as wall-clock seconds, for the saved copy (F8).
    answered_unix: AtomicU64,
    /// Set while the mirror cannot be trusted whatever the lease (its feed
    /// is down, its lock was poisoned): every daemon-held grant fails
    /// closed until a reconcile succeeds.
    closed: std::sync::atomic::AtomicBool,
}

impl Lease {
    /// A lease of `limit` (`Duration::ZERO` for none).
    pub fn new(limit: Duration) -> Self {
        Self {
            limit_ms: u64::try_from(limit.as_millis()).unwrap_or(u64::MAX),
            start: Instant::now(),
            answered_ms: std::sync::atomic::AtomicI64::new(0),
            answered_unix: AtomicU64::new(0),
            closed: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// The configured lease; zero for none.
    pub fn limit(&self) -> Duration {
        Duration::from_millis(self.limit_ms)
    }

    fn now_ms(&self) -> u64 {
        u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// Whether daemon-held grants admit anything right now.
    pub fn holds(&self) -> bool {
        !self.closed.load(Ordering::Acquire)
            && (self.limit_ms == 0
                || i64::try_from(self.now_ms())
                    .unwrap_or(i64::MAX)
                    .saturating_sub(self.answered_ms.load(Ordering::Acquire))
                    <= i64::try_from(self.limit_ms).unwrap_or(i64::MAX))
    }

    /// The daemon answered (a poll, a reconcile): the lease runs from now.
    fn answered(&self) {
        self.answered_ms.store(
            i64::try_from(self.now_ms()).unwrap_or(i64::MAX),
            Ordering::Release,
        );
        self.answered_unix.store(unix_now(), Ordering::Release);
    }

    /// How long ago the daemon last answered.
    pub fn answered_age(&self) -> Duration {
        let now = i64::try_from(self.now_ms()).unwrap_or(i64::MAX);
        let age = now.saturating_sub(self.answered_ms.load(Ordering::Acquire));
        Duration::from_millis(u64::try_from(age).unwrap_or(0))
    }

    /// The daemon last answered `age` ago (a saved copy's): the lease runs
    /// from then, not from now.
    fn answered_ago(&self, age: Duration) {
        let now = i64::try_from(self.now_ms()).unwrap_or(i64::MAX);
        let age = i64::try_from(age.as_millis()).unwrap_or(i64::MAX);
        self.answered_ms
            .store(now.saturating_sub(age), Ordering::Release);
        self.answered_unix.store(
            unix_now().saturating_sub(u64::try_from(age / 1000).unwrap_or(0)),
            Ordering::Release,
        );
    }
}

// ==============================================================================
// What the mirror holds
// ==============================================================================

/// One daemon token as the mirror last heard of it.
struct Entry {
    revision: u64,
    /// `None`: revoked (a tombstone).
    held: Option<Held>,
    /// When it was revoked here, for a tombstone: tombstones are kept for
    /// [`TOMBSTONE_AGE`], across reconciles.
    since: Instant,
}

/// How long a revoked token's tombstone is kept (host review F4). Tokens
/// are unique, so a tombstone only ever stops a stale state for its own
/// token: the one that matters is a `request-for` reply still in flight
/// when its grant was revoked and the mirror reconciled. No reply arrives
/// later than its request's deadline (130 s, for consent), so ten minutes
/// covers every request in flight with room, and bounds what a daemon that
/// revokes a great deal makes the mirror keep.
pub const TOMBSTONE_AGE: Duration = Duration::from_secs(600);

/// A live grant the daemon holds for witmproxy.
struct Held {
    /// The plugin it is for (`None`: witmproxy's own; nothing here uses it).
    subject: Option<String>,
    /// The plugin capability it is, when it is one witmproxy asked for: a
    /// `provided` kind of witmproxy's, pinned to its own subject.
    kind: Option<CapabilityKind>,
    /// The scope the daemon holds it at, as the daemon said it.
    daemon: ezcap::Scope,
    /// When it lapses, on this process's monotonic clock.
    expires: Option<Instant>,
    enforced: Enforced,
    /// The state as the daemon said it, for the saved copy (F8).
    wire: HeldGrant,
}

/// What admission reads (host review F9): for each (subject, kind path),
/// the one grant in force, immutable and swapped whole on every change, so
/// a plugin's event match and resource build take no lock and scan
/// nothing. `arc-swap` rather than a `RwLock` or a `watch`: reads are on
/// every event of every plugin and writes are rare, and an `ArcSwap` load
/// is a few atomic operations with no lock for a writer to hold up.
#[derive(Default)]
struct Snapshot {
    slots: HashMap<(String, String), Slot>,
}

struct Slot {
    token: String,
    expires: Option<Instant>,
    what: SlotKind,
}

enum SlotKind {
    Provider,
    Event(Program<'static>),
    /// A kind the daemon serves: the token is all there is to hand out.
    Served,
}

impl Slot {
    fn live(&self, now: Instant) -> bool {
        self.expires.is_none_or(|at| at > now)
    }
}

/// How a bearer token is named in the log: the first 16 hex of its
/// SHA-256, enough to tell grants apart and useless as the token (host
/// review, 5).
pub fn fingerprint(token: &str) -> String {
    use sha2::Digest as _;
    let digest = sha2::Sha256::digest(token.as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// The most tokens the mirror keeps, held and revoked together (F9): a
/// daemon that sends more is hostile or broken; past it the oldest
/// tombstones go first, and a new grant beyond it is not adopted (fail
/// closed, with a warning). Far above any real install's few hundred.
pub const MAX_ENTRIES: usize = 8192;

/// Programs compiled before the mirror's lock is taken (F9), by the `when`
/// text they were compiled from.
type Compiled = HashMap<String, Program<'static>>;

/// What a held grant admits here.
enum Enforced {
    /// Nothing: no plugin proposes it, or it does not meet what one did.
    Nothing,
    /// A provider capability, adopted in the grant store under the daemon's
    /// token.
    Provider,
    /// An event capability: its `when` compiled against the event
    /// environment.
    Event(Program<'static>),
    /// A kind the daemon serves and admits itself: held, nothing to enforce.
    Served,
}

#[derive(Default)]
struct State {
    entries: HashMap<String, Entry>,
    /// What each plugin proposed, by plugin id and kind path: the other side
    /// of every meet.
    proposals: HashMap<(String, String), ezcap::Scope>,
    /// The inference grants witmproxy asked for as a plugin's **own model**
    /// (fix round, item 1). Every other inference grant held for a plugin
    /// was asked for to be lent to its annotator, under the annotator's
    /// budget and the annotator's consent, and is never handed to the
    /// plugin as a model, whatever it proposes later. The daemon cannot say
    /// which is which (both are `inference` for the subject), so witmproxy
    /// records it when it asks, and saves it with the copy; a token with no
    /// record is taken as lent (fail closed: the worst case is a model
    /// asked about again).
    own_models: HashSet<String>,
    /// The component digest of each installed plugin, by subject: what a
    /// saved grant is bound to (second host review, 8).
    components: HashMap<String, String>,
    /// Live grants held for a (subject, kind) that a newer grant for the
    /// same replaced (second host review, 10): enforced nothing here, and
    /// released at the daemon by the feed.
    superseded: HashSet<String>,
}

/// The scope witmproxy asks the daemon for, for one capability: the
/// manifest's canonical text, `when` alone for an event (what decides
/// whether the plugin runs) and `allow` alone for a provider (`when` has no
/// event to bind to). `None` for the logger, which is never asked for.
pub fn proposal_of(cap: &Capability) -> Option<Result<ezcap::Scope, ezcap::types::ScopeError>> {
    let scope = match &cap.inner.kind {
        CapabilityKind::Logger => return None,
        CapabilityKind::HandleEvent(_) => ezcap::Scope {
            when: cap.inner.scope.when.clone(),
            allow: "true".to_string(),
        },
        _ => ezcap::Scope {
            when: "true".to_string(),
            allow: cap.inner.scope.allow.clone(),
        },
    };
    Some(scope.canonical())
}

/// The plugin capability a kind path names ([`kind_path`]'s inverse).
fn kind_of_path(path: &str) -> Option<CapabilityKind> {
    let events = [
        EventKind::Connect,
        EventKind::Request,
        EventKind::Response,
        EventKind::InboundContent,
        EventKind::Timer,
    ];
    // Not the annotator: since 0.0.9 it is a component grant the daemon
    // serves, and a `provided` annotator grant left from before is not one
    // witmproxy asks for (it enforces nothing, and a reinstall asks anew).
    [CapabilityKind::LocalStorage, CapabilityKind::Clock]
        .into_iter()
        .chain(events.into_iter().map(CapabilityKind::HandleEvent))
        .find(|kind| kind_path(kind) == path)
}

impl Held {
    fn of(grant: &HeldGrant) -> Self {
        // A plugin capability is a `provided` kind witmproxy declared,
        // pinned to the very plugin it is held for, or one of the two kinds
        // the daemon serves, held for a plugin: `inference`, and a component
        // grant for the annotate interface. Anything else (another
        // application's kind, a pin to another plugin, another component) is
        // not one witmproxy asked for.
        let kind = match &grant.kind {
            WireKind::Provided(p)
                if p.app == APPLICATION
                    && p.pinned.is_some()
                    && p.pinned.as_deref() == grant.subject.as_deref() =>
            {
                kind_of_path(&p.kind)
            }
            WireKind::Inference(_) if grant.subject.is_some() => Some(CapabilityKind::Inference),
            WireKind::Component(c)
                if grant.subject.is_some() && c.provides == ANNOTATE_INTERFACE =>
            {
                Some(CapabilityKind::Annotator)
            }
            _ => None,
        };
        Held {
            subject: grant.subject.clone(),
            kind,
            daemon: ezcap::Scope {
                when: grant.scope.when.clone(),
                allow: grant.scope.allow.clone(),
            },
            // A number from the wire (host review F2): a lifetime too long
            // for this clock is "until revoked", never a panic.
            expires: grant
                .expires_in_secs
                .and_then(|secs| Instant::now().checked_add(Duration::from_secs(secs))),
            enforced: Enforced::Nothing,
            wire: grant.clone(),
        }
    }

    fn live(&self, now: Instant) -> bool {
        self.expires.is_none_or(|at| at > now)
    }

    fn is(&self, subject: &str, kind: &CapabilityKind) -> bool {
        self.subject.as_deref() == Some(subject) && self.kind.as_ref() == Some(kind)
    }
}

/// What a held grant should admit, before it is put in place.
enum Target {
    Provider(CapabilityKind, String, ezcap::Scope),
    Event(Program<'static>),
    Served,
}

// ==============================================================================
// The mirror
// ==============================================================================

/// witmproxy's copy of what it holds at the daemon. Shared (`Arc`) between
/// the registry, every resource it builds and the feed.
pub struct Mirror {
    grants: Grants,
    env: &'static Env<'static>,
    lease: Arc<Lease>,
    state: Mutex<State>,
    /// Held by a reconcile from before it reads `held` until it has applied
    /// it, and by a `request-for` reply while it is applied: a reply that
    /// arrived after `held` was read and before it was applied would
    /// otherwise be revoked as "not held".
    gate: tokio::sync::Mutex<()>,
    /// Bumped on every change, for whoever waits on one (tests).
    changed: tokio::sync::watch::Sender<u64>,
    /// How many reconciles have completed.
    reconciles: AtomicU64,
    /// Why the mirror is closed (see [`Lease::closed`]), when it is.
    closed_why: Mutex<Option<String>>,
    /// What admission reads, republished under the state's lock after
    /// every change (see [`Snapshot`]).
    published: arc_swap::ArcSwap<Snapshot>,
    /// Where the copy is saved (witmproxy's database; F8), once set.
    saved_in: Mutex<Option<crate::db::Db>>,
    /// The identity of the daemon the copy is of (second host review, 7):
    /// saved with it, and a saved copy of another daemon's is discarded.
    origin: Mutex<Option<String>>,
    /// Held from before a save's snapshot until its commit, so saves land
    /// in the order their snapshots were taken and an older one never
    /// commits over a newer (second host review, 5).
    saving: tokio::sync::Mutex<()>,
    /// Subjects being installed in this process (asked about, not yet in
    /// the database): what they already hold at the daemon is theirs, not a
    /// removed plugin's left behind (see [`withdraw_uninstalled`]).
    installing: Mutex<HashSet<String>>,
}

impl std::fmt::Debug for Mirror {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Mirror")
            .field("lease", &self.lease)
            .finish_non_exhaustive()
    }
}

impl Mirror {
    /// A mirror adopting into `grants` and compiling event scopes against
    /// `env`, trusted for `lease` after each answered poll (zero: always).
    pub fn new(grants: Grants, env: &'static Env<'static>, lease: Duration) -> Arc<Self> {
        Arc::new(Self {
            grants,
            env,
            lease: Arc::new(Lease::new(lease)),
            state: Mutex::new(State::default()),
            gate: tokio::sync::Mutex::new(()),
            changed: tokio::sync::watch::channel(0).0,
            reconciles: AtomicU64::new(0),
            closed_why: Mutex::new(None),
            published: arc_swap::ArcSwap::from_pointee(Snapshot::default()),
            saved_in: Mutex::new(None),
            origin: Mutex::new(None),
            saving: tokio::sync::Mutex::new(()),
            installing: Mutex::new(HashSet::new()),
        })
    }

    /// `subject` is being installed: what it holds is not to be released as
    /// a removed plugin's until [`Mirror::installed`].
    pub fn installing(&self, subject: &str) {
        self.installing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(subject.to_string());
    }

    /// `subject`'s install ended (registered, or discarded).
    pub fn installed(&self, subject: &str) {
        self.installing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(subject);
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        // A panic while it was held may have left an entry half-changed: the
        // tables are used again (refusing would panic every event on the
        // proxy's path) but nothing daemon-held is trusted until a reconcile
        // has rebuilt them (host review F2).
        match self.state.lock() {
            Ok(state) => state,
            Err(poisoned) => {
                self.close("a panic while the mirror was being changed");
                poisoned.into_inner()
            }
        }
    }

    /// Whether a panic poisoned the state's lock (an atomic load): the
    /// readers, which take no lock, check it, so the snapshot of a mirror
    /// that may be half-changed is not trusted either.
    fn poisoned(&self) -> bool {
        if self.state.is_poisoned() {
            self.close("a panic while the mirror was being changed");
            return true;
        }
        false
    }

    /// Stop trusting the mirror, whatever the lease, until a reconcile.
    pub fn close(&self, why: &str) {
        if !self.lease.closed.swap(true, Ordering::AcqRel) {
            tracing::error!(
                why,
                "witmproxy's copy of its icanhaz grants is not trusted until it reconciles; daemon-held capabilities admit nothing"
            );
        }
        *self.closed_why.lock().unwrap_or_else(|e| e.into_inner()) = Some(why.to_string());
    }

    /// Why the mirror is not trusted now, if it is not (its feed is down,
    /// it was poisoned): what the API shows beside a plugin's capabilities.
    pub fn untrusted(&self) -> Option<String> {
        if !self.lease.closed.load(Ordering::Acquire) {
            return None;
        }
        self.closed_why
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn reopen(&self) {
        self.state.clear_poison();
        *self.closed_why.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.lease.closed.store(false, Ordering::Release);
    }

    /// After a change: republish what admission reads, then tell whoever
    /// waits. The snapshot is built and stored under the state's lock, so
    /// two changes racing cannot store an older one over a newer.
    fn bump(&self) {
        {
            let st = self.state();
            self.published.store(Arc::new(Self::snapshot_of(&st)));
        }
        self.changed.send_modify(|n| *n += 1);
    }

    fn snapshot_of(st: &State) -> Snapshot {
        let mut slots: HashMap<(String, String), (u64, Slot)> = HashMap::new();
        for (token, entry) in &st.entries {
            let Some(held) = &entry.held else { continue };
            let (Some(subject), Some(kind)) = (&held.subject, &held.kind) else {
                continue;
            };
            let what = match &held.enforced {
                Enforced::Nothing => continue,
                Enforced::Provider => SlotKind::Provider,
                Enforced::Event(program) => SlotKind::Event(program.clone()),
                // An annotator is handed out only while every grant lent to
                // it is held too: with its budget revoked it could only fail
                // (host review, 2).
                Enforced::Served
                    if matches!(&held.wire.kind, WireKind::Component(c)
                    if !c.delegated.iter().all(|t| {
                        st.entries.get(t).is_some_and(|e| e.held.is_some())
                    })) =>
                {
                    continue;
                }
                Enforced::Served => SlotKind::Served,
            };
            let key = (subject.clone(), kind_path(kind));
            // The most recent of several, as `best` chooses.
            if slots.get(&key).is_some_and(|(r, _)| *r >= entry.revision) {
                continue;
            }
            slots.insert(
                key,
                (
                    entry.revision,
                    Slot {
                        token: token.clone(),
                        expires: held.expires,
                        what,
                    },
                ),
            );
        }
        Snapshot {
            slots: slots.into_iter().map(|(k, (_, slot))| (k, slot)).collect(),
        }
    }

    /// The lease every daemon-held grant admits under.
    pub fn lease(&self) -> &Arc<Lease> {
        &self.lease
    }

    /// A receiver that sees every change the mirror makes.
    pub fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changed.subscribe()
    }

    // --------------------------------------------------------------------------
    // The one way in
    // --------------------------------------------------------------------------

    /// Apply `state` for `token` at `revision` (see the module's rules).
    /// Returns whether anything changed.
    pub fn apply(&self, token: &str, revision: u64, state: HeldState) -> bool {
        let changed = {
            let mut st = self.state();
            self.apply_locked(&mut st, token, revision, state)
        };
        if changed {
            self.bump();
        }
        changed
    }

    /// [`Mirror::apply`] for a reply (`request-for`, `restrict`), under the
    /// reconcile gate: a reconcile holds it from reading `held` until it
    /// has applied it.
    pub async fn apply_reply(&self, grant: HeldGrant) -> bool {
        let _gate = self.gate.lock().await;
        let (token, revision) = (grant.token.clone(), grant.revision);
        self.apply(&token, revision, HeldState::Current(grant))
    }

    fn apply_locked(&self, st: &mut State, token: &str, revision: u64, state: HeldState) -> bool {
        self.apply_compiled(st, token, revision, state, &Compiled::new())
    }

    fn apply_compiled(
        &self,
        st: &mut State,
        token: &str,
        revision: u64,
        state: HeldState,
        compiled: &Compiled,
    ) -> bool {
        match st.entries.get(token) {
            // Revoked is final.
            Some(entry) if entry.held.is_none() => return false,
            // Older than (or as old as) what is here: ignored.
            Some(entry) if entry.revision >= revision => return false,
            _ => {}
        }
        self.put_locked(st, token, revision, state, compiled);
        true
    }

    /// Put `state` in place for `token` at `revision`, whatever was there:
    /// what a reconcile's snapshot does (it is authoritative), and what
    /// [`Mirror::apply_locked`] does once a state is newer. The entry is
    /// changed where it stands, never taken out and put back, so a panic
    /// half-way loses no tombstone.
    fn put_locked(
        &self,
        st: &mut State,
        token: &str,
        revision: u64,
        state: HeldState,
        compiled: &Compiled,
    ) {
        // A bounded table (F9): a new token past the cap makes room from
        // the oldest tombstones, and is not adopted if there is none.
        if !st.entries.contains_key(token) && st.entries.len() >= MAX_ENTRIES {
            let oldest = st
                .entries
                .iter()
                .filter(|(_, e)| e.held.is_none())
                .min_by_key(|(_, e)| e.since)
                .map(|(t, _)| t.clone());
            match oldest {
                Some(oldest) => {
                    st.entries.remove(&oldest);
                }
                None => {
                    warn!(
                        token = %fingerprint(token),
                        "the mirror holds {MAX_ENTRIES} grants already; not adopting another"
                    );
                    return;
                }
            }
        }
        // What is in force now, taken out of the entry (which then enforces
        // nothing, so a panic below fails closed).
        let previous = st
            .entries
            .get_mut(token)
            .and_then(|e| e.held.as_mut())
            .map(|h| std::mem::replace(&mut h.enforced, Enforced::Nothing));
        let held = match state {
            HeldState::Revoked => {
                if let Some(previous) = previous {
                    self.unenforce(token, &previous);
                }
                None
            }
            HeldState::Current(grant) => {
                let mut held = Held::of(&grant);
                if let Some(previous) = previous {
                    // What is in place moves, rather than being replaced:
                    // a provider copy keeps its counters.
                    held.enforced = previous;
                }
                self.enforce(&st.proposals, &st.own_models, token, &mut held, compiled);
                Some(held)
            }
        };
        let entry = Entry {
            revision,
            held,
            since: Instant::now(),
        };
        match st.entries.get_mut(token) {
            Some(slot) => *slot = entry,
            None => {
                st.entries.insert(token.to_string(), entry);
            }
        }
        self.supersede_locked(st, token);
    }

    /// Of the live grants for the same (subject, kind) as `token`, only the
    /// newest is in force: the others are taken out of force here and
    /// marked for release (second host review, 10). One release that failed
    /// after a replacement was approved, or two installs racing, would
    /// otherwise leave two, and revoking the newer would hand over to the
    /// older.
    fn supersede_locked(&self, st: &mut State, token: &str) {
        let Some((subject, kind)) = st
            .entries
            .get(token)
            .and_then(|e| e.held.as_ref())
            .and_then(|h| Some((h.subject.clone()?, h.kind?)))
        else {
            st.superseded.remove(token);
            return;
        };
        let mut same: Vec<(u64, String)> = st
            .entries
            .iter()
            .filter_map(|(t, e)| e.held.as_ref().map(|h| (t, e.revision, h)))
            .filter(|(_, _, h)| h.is(&subject, &kind))
            // An inference grant's slot is its purpose too: the plugin's
            // own model and the one lent to its annotator are two
            // capabilities, and neither supersedes the other (fix round,
            // item 1).
            .filter(|(t, _, _)| {
                kind != CapabilityKind::Inference
                    || st.own_models.contains(*t) == st.own_models.contains(token)
            })
            .map(|(t, r, _)| (r, t.clone()))
            .collect();
        same.sort();
        let Some((_, newest)) = same.pop() else {
            return;
        };
        st.superseded.remove(&newest);
        for (_, older) in same {
            if let Some(held) = st.entries.get_mut(&older).and_then(|e| e.held.as_mut()) {
                let was = std::mem::replace(&mut held.enforced, Enforced::Nothing);
                self.unenforce(&older, &was);
            }
            if st.superseded.insert(older.clone()) {
                info!(plugin = %subject, %kind, token = %fingerprint(&older), "an older grant for the same capability is superseded; releasing it");
            }
        }
    }

    /// The tokens superseded by a newer grant for the same capability and
    /// not yet released at the daemon.
    pub fn superseded(&self) -> Vec<String> {
        let st = self.state();
        st.superseded
            .iter()
            .filter(|t| st.entries.get(*t).is_some_and(|e| e.held.is_some()))
            .cloned()
            .collect()
    }

    /// Put `held` in force as the meet of its proposal and the daemon's
    /// scope, or take it out of force (fail closed) and say why.
    fn enforce(
        &self,
        proposals: &HashMap<(String, String), ezcap::Scope>,
        own_models: &HashSet<String>,
        token: &str,
        held: &mut Held,
        compiled: &Compiled,
    ) {
        let target = self.target(proposals, own_models.contains(token), held, compiled);
        let was_provider = matches!(held.enforced, Enforced::Provider);
        held.enforced = match target {
            Ok(Target::Provider(kind, subject, scope)) => {
                let mut store = grants::lock(&self.grants);
                let done = if was_provider {
                    store.set_scope_in_place(token, &scope)
                } else {
                    let ttl = held
                        .expires
                        .map_or(GrantStore::<PluginKind>::FOREVER, |at| {
                            at.saturating_duration_since(Instant::now())
                        });
                    store.adopt(
                        token,
                        PluginKind(kind),
                        scope,
                        format!("{kind} ({subject}), held at icanhaz"),
                        ttl,
                        grants::principal(&subject),
                    )
                };
                match done {
                    Ok(()) => Enforced::Provider,
                    Err(denied) => {
                        if was_provider {
                            store.revoke(token);
                        }
                        warn!(plugin = %subject, %kind, why = %denied_text(&denied), "a capability held at icanhaz cannot be enforced here; it admits nothing");
                        Enforced::Nothing
                    }
                }
            }
            Ok(Target::Event(program)) => {
                self.unenforce(token, &held.enforced);
                Enforced::Event(program)
            }
            Ok(Target::Served) => {
                self.unenforce(token, &held.enforced);
                Enforced::Served
            }
            Err(why) => {
                self.unenforce(token, &held.enforced);
                match (&held.subject, &held.kind) {
                    // An inference grant held only to be lent to the
                    // plugin's annotator: nothing proposes it, as designed.
                    (Some(subject), Some(kind)) if grants::served_by_daemon(kind) => {
                        debug!(plugin = %subject, %kind, %why, "a grant the daemon serves is held, not handed out")
                    }
                    (Some(subject), Some(kind)) => {
                        warn!(plugin = %subject, %kind, %why, "a capability held at icanhaz is disabled here")
                    }
                    _ => debug!(%why, "a grant held at icanhaz is not one witmproxy serves"),
                }
                Enforced::Nothing
            }
        };
    }

    /// Take a provider copy out of the store (an event's goes with its
    /// entry).
    fn unenforce(&self, token: &str, enforced: &Enforced) {
        if matches!(enforced, Enforced::Provider) {
            grants::lock(&self.grants).revoke(token);
        }
    }

    /// What `held` should admit: the meet of the proposal and the daemon's
    /// scope, compiled. `Err` says why it admits nothing.
    fn target(
        &self,
        proposals: &HashMap<(String, String), ezcap::Scope>,
        own_model: bool,
        held: &Held,
        compiled: &Compiled,
    ) -> Result<Target, String> {
        let (Some(subject), Some(kind)) = (&held.subject, &held.kind) else {
            return Err("not a plugin capability witmproxy asked for".to_string());
        };
        let Some(proposed) = proposals.get(&(subject.clone(), kind_path(kind))) else {
            return Err("no installed plugin proposes it".to_string());
        };
        // The daemon admits every call on what it serves, against its own
        // scope: there is nothing to meet here, only a plugin that asked,
        // and, for a model, a grant asked for as its model (not one lent to
        // its annotator). Whether a held scope fits a new proposal is
        // decided where it is kept (`Icanhaz::decide`), with a `restrict` at
        // the daemon when it is narrower.
        if grants::served_by_daemon(kind) {
            if *kind == CapabilityKind::Inference && !own_model {
                return Err("lent to the plugin's annotator, not its model".to_string());
            }
            return Ok(Target::Served);
        }
        if !held.daemon.is_canonical() {
            return Err(format!(
                "the daemon's scope is not canonical: when `{}`, allow `{}`",
                held.daemon.when, held.daemon.allow
            ));
        }
        let met = proposed
            .meet(&held.daemon)
            .map_err(|e| format!("the scopes do not meet: {e}"))?;
        match kind {
            CapabilityKind::HandleEvent(_) => match compiled.get(&met.when) {
                Some(program) => Ok(program.clone()),
                None => self.env.compile(&met.when),
            }
            .map(Target::Event)
            .map_err(|e| {
                format!("its `when` does not compile against witmproxy's event environment: {e}")
            }),
            _ => Ok(Target::Provider(
                *kind,
                subject.clone(),
                ezcap::Scope {
                    when: "true".to_string(),
                    allow: met.allow,
                },
            )),
        }
    }

    /// Compile, before the mirror's lock is taken (F9), every event `when`
    /// these grants would be enforced at: the meet with what is proposed
    /// now. Whatever changes in between is compiled under the lock as
    /// before, so this only moves work, never decides anything.
    fn precompile<'g>(&self, grants: impl Iterator<Item = &'g HeldGrant>) -> Compiled {
        let proposals = self.state().proposals.clone();
        let mut compiled = Compiled::new();
        for grant in grants {
            let held = Held::of(grant);
            let (Some(subject), Some(kind @ CapabilityKind::HandleEvent(_))) =
                (&held.subject, &held.kind)
            else {
                continue;
            };
            let Some(proposed) = proposals.get(&(subject.clone(), kind_path(kind))) else {
                continue;
            };
            let Ok(met) = proposed.meet(&held.daemon) else {
                continue;
            };
            if !compiled.contains_key(&met.when)
                && let Ok(program) = self.env.compile(&met.when)
            {
                compiled.insert(met.when, program);
            }
        }
        compiled
    }

    /// Replace everything with `holdings`, as one change: the daemon's word
    /// on what witmproxy holds, read at its cursor. Tombstones from before
    /// go (the snapshot accounts for every revocation before it); every
    /// grant held here that the daemon does not hold is revoked, leaving a
    /// tombstone. Called by the feed with the reconcile gate held.
    fn reconcile_locked(&self, holdings: Holdings) {
        let compiled = self.precompile(holdings.grants.iter());
        {
            let mut st = self.state();
            // Tombstones outlive a reconcile (F4), up to their age.
            st.entries
                .retain(|_, e| e.held.is_some() || e.since.elapsed() < TOMBSTONE_AGE);
            let live: HashSet<String> = holdings.grants.iter().map(|g| g.token.clone()).collect();
            // The snapshot is authoritative for state and revision (F3): a
            // daemon whose database was restored says lower revisions, and
            // what it says after this is compared with what it said here.
            for grant in holdings.grants {
                let (token, revision) = (grant.token.clone(), grant.revision);
                self.put_locked(
                    &mut st,
                    &token,
                    revision,
                    HeldState::Current(grant),
                    &compiled,
                );
            }
            // What it asked as a model is remembered while the token is.
            let State {
                entries,
                own_models,
                ..
            } = &mut *st;
            own_models.retain(|t| entries.contains_key(t));
            let gone: Vec<String> = st
                .entries
                .keys()
                .filter(|t| !live.contains(*t))
                .cloned()
                .collect();
            for token in gone {
                if let Some(entry) = st.entries.get_mut(&token)
                    && let Some(held) = entry.held.take()
                {
                    if let (Some(subject), Some(kind)) = (&held.subject, &held.kind) {
                        info!(plugin = %subject, %kind, "the daemon no longer holds this capability; ungranted");
                    }
                    self.unenforce(&token, &held.enforced);
                    entry.revision = holdings.cursor.revision;
                    entry.since = Instant::now();
                }
            }
        }
        // The rebuilt state is published before the mirror is trusted
        // again (second host review, minor): reopened first, readers could
        // trust the snapshot from before the reconcile.
        self.lease.answered();
        self.reconciles.fetch_add(1, Ordering::AcqRel);
        self.bump();
        self.reopen();
    }

    /// How many full reconciles the mirror has made (each replaces what it
    /// holds with what the daemon said it holds).
    pub fn reconciles(&self) -> u64 {
        self.reconciles.load(Ordering::Acquire)
    }

    // --------------------------------------------------------------------------
    // What plugins proposed
    // --------------------------------------------------------------------------

    /// What plugin `subject` proposes, replacing what it proposed before
    /// (an install, a reload), and every grant held for it met with it again.
    pub fn set_proposals(&self, subject: &str, caps: &[Capability]) {
        self.propose(subject, caps, true);
    }

    /// What plugin `subject` asks for now, granted or not: the proposals an
    /// install's `decide` meets the daemon's replies with, before anything
    /// is decided ([`Mirror::set_proposals`] then keeps the granted ones).
    pub fn set_asked(&self, subject: &str, caps: &[Capability]) {
        self.propose(subject, caps, false);
    }

    fn propose(&self, subject: &str, caps: &[Capability], granted_only: bool) {
        {
            let mut st = self.state();
            st.proposals.retain(|(s, _), _| s != subject);
            // Only what was granted is proposed (second host review, 3): a
            // refused capability has nothing held for it enforced, whatever
            // the daemon still holds.
            for cap in caps.iter().filter(|c| c.granted || !granted_only) {
                if let Some(Ok(scope)) = proposal_of(cap) {
                    st.proposals
                        .insert((subject.to_string(), kind_path(&cap.inner.kind)), scope);
                }
            }
            self.reenforce(&mut st, subject);
        }
        self.bump();
    }

    /// Whether the installed version of `subject` proposes `kind`: read
    /// before a decision replaces what it proposes, so a grant the daemon
    /// serves is kept across an upgrade only for a purpose the installed
    /// version asked it for (fix round, item 1).
    pub fn proposes(&self, subject: &str, kind: &CapabilityKind) -> bool {
        self.state()
            .proposals
            .contains_key(&(subject.to_string(), kind_path(kind)))
    }

    /// [`Mirror::apply_reply`] for an inference grant asked for as its
    /// plugin's own model: recorded as one (see `State::own_models`) under
    /// the reconcile gate, before the reply is applied, so the reply puts it
    /// in force as a model and no reconcile in between forgets it.
    ///
    /// The feed may have delivered the same state first, as a grant of no
    /// recorded purpose (so, lent): the entry is then put in force again
    /// as a model.
    pub async fn apply_model_reply(&self, grant: HeldGrant) -> bool {
        let _gate = self.gate.lock().await;
        let (token, revision) = (grant.token.clone(), grant.revision);
        {
            let mut st = self.state();
            st.own_models.insert(token.clone());
            // The feed may have put it in as lent, superseding the lent
            // grant it is not (`supersede_locked`, by purpose): undone, and
            // decided again for each purpose's newest.
            let same: Vec<String> = match st.entries.get(&token).and_then(|e| e.held.as_ref()) {
                Some(held) => {
                    let subject = held.subject.clone();
                    st.entries
                        .iter()
                        .filter(|(_, e)| {
                            e.held.as_ref().is_some_and(|h| {
                                h.subject == subject && h.kind == Some(CapabilityKind::Inference)
                            })
                        })
                        .map(|(t, _)| t.clone())
                        .collect()
                }
                None => Vec::new(),
            };
            for t in &same {
                st.superseded.remove(t);
            }
            for t in &same {
                self.supersede_locked(&mut st, t);
            }
            let State {
                entries,
                proposals,
                own_models,
                superseded,
                ..
            } = &mut *st;
            if !superseded.contains(&token)
                && let Some(held) = entries.get_mut(&token).and_then(|e| e.held.as_mut())
            {
                self.enforce(proposals, own_models, &token, held, &Compiled::new());
            }
        }
        if !self.apply(&token, revision, HeldState::Current(grant)) {
            self.bump();
        }
        true
    }

    /// The component installed for `subject` now (its digest), which the
    /// saved copy binds its grants to.
    pub fn set_component(&self, subject: &str, digest: &str) {
        self.state()
            .components
            .insert(subject.to_string(), digest.to_string());
    }

    /// Forget what `subject` proposed (a plugin removed): what is held for
    /// it enforces nothing from now on.
    pub fn forget_subject(&self, subject: &str) {
        {
            let mut st = self.state();
            st.components.remove(subject);
            st.proposals.retain(|(s, _), _| s != subject);
            self.reenforce(&mut st, subject);
        }
        self.bump();
    }

    fn reenforce(&self, st: &mut State, subject: &str) {
        let State {
            entries,
            proposals,
            own_models,
            superseded,
            ..
        } = st;
        for (token, entry) in entries.iter_mut() {
            if let Some(held) = entry.held.as_mut()
                && held.subject.as_deref() == Some(subject)
                && !superseded.contains(token)
            {
                self.enforce(proposals, own_models, token, held, &Compiled::new());
            }
        }
    }

    /// Revoke `token` here at once (witmproxy released it at the daemon;
    /// the feed will say so too, and is ignored then).
    pub fn released(&self, token: &str) {
        {
            let mut st = self.state();
            if let Some(entry) = st.entries.get_mut(token)
                && let Some(held) = entry.held.take()
            {
                self.unenforce(token, &held.enforced);
                entry.since = Instant::now();
            }
        }
        self.bump();
    }

    // --------------------------------------------------------------------------
    // Reading it
    // --------------------------------------------------------------------------

    /// The live grant for `subject`'s `kind` that the mirror would admit
    /// through, if any: the most recent.
    fn best<'a>(
        st: &'a State,
        subject: &str,
        kind: &CapabilityKind,
    ) -> Option<(&'a str, &'a Held)> {
        let now = Instant::now();
        st.entries
            .iter()
            .filter_map(|(t, e)| e.held.as_ref().map(|h| (t, e.revision, h)))
            .filter(|(_, _, h)| h.is(subject, kind) && h.live(now))
            .max_by_key(|(_, revision, h)| (!matches!(h.enforced, Enforced::Nothing), *revision))
            .map(|(t, _, h)| (t.as_str(), h))
    }

    /// The token and daemon scope of the inference grant held for
    /// `subject` as its own model (`own_model`) or lent to its annotator
    /// (not), enforced or not: a grant of one purpose is never offered for
    /// the other.
    pub fn inference_held_for(
        &self,
        subject: &str,
        own_model: bool,
    ) -> Option<(String, ezcap::Scope)> {
        let st = self.state();
        let now = Instant::now();
        st.entries
            .iter()
            .filter(|(t, _)| st.own_models.contains(*t) == own_model)
            .filter_map(|(t, e)| e.held.as_ref().map(|h| (t, e.revision, h)))
            .filter(|(_, _, h)| h.is(subject, &CapabilityKind::Inference) && h.live(now))
            .max_by_key(|(_, revision, _)| *revision)
            .map(|(t, _, h)| (t.clone(), h.daemon.clone()))
    }

    /// The token and daemon scope of the grant held for `subject`'s `kind`,
    /// enforced or not.
    /// Whether the daemon holds anything for `subject` (any grant, live or
    /// not): what decides whether a start whose binding changed asks for
    /// the plugin's capabilities again (`crate::plugins::rebind`).
    pub fn holds_anything_for(&self, subject: &str) -> bool {
        let st = self.state();
        st.entries.values().any(|e| {
            e.held
                .as_ref()
                .is_some_and(|h| h.subject.as_deref() == Some(subject))
        })
    }

    pub fn held_for(&self, subject: &str, kind: &CapabilityKind) -> Option<(String, ezcap::Scope)> {
        let st = self.state();
        Self::best(&st, subject, kind).map(|(t, h)| (t.to_string(), h.daemon.clone()))
    }

    /// Whether a grant for `subject`'s `kind` admits anything here now
    /// (the lease aside).
    pub fn enforces(&self, subject: &str, kind: &CapabilityKind) -> bool {
        let st = self.state();
        Self::best(&st, subject, kind)
            .is_some_and(|(_, h)| !matches!(h.enforced, Enforced::Nothing))
    }

    /// The scope enforced here for `subject`'s `kind`, if one is (tests and
    /// the log).
    pub fn enforced_scope(&self, subject: &str, kind: &CapabilityKind) -> Option<ezcap::Scope> {
        let st = self.state();
        let (_, held) = Self::best(&st, subject, kind)?;
        let proposed = st.proposals.get(&(subject.to_string(), kind_path(kind)))?;
        match held.enforced {
            Enforced::Nothing => None,
            _ => proposed.meet(&held.daemon).ok(),
        }
    }

    /// Whether `token` is a tombstone (revoked, not yet reconciled away).
    pub fn is_revoked(&self, token: &str) -> bool {
        self.state()
            .entries
            .get(token)
            .is_some_and(|e| e.held.is_none())
    }

    /// How the resource for `subject`'s provider `kind` admits its calls:
    /// through the grant the mirror holds for it, under the lease, or not
    /// at all.
    pub fn provider_admission(
        &self,
        subject: &str,
        kind: &CapabilityKind,
        caller: &str,
    ) -> Admission {
        if self.poisoned() {
            return Admission::Denied;
        }
        let snapshot = self.published.load();
        match snapshot.slots.get(&(subject.to_string(), kind_path(kind))) {
            Some(slot) if matches!(slot.what, SlotKind::Provider) => Admission::mirrored(
                Arc::clone(&self.grants),
                slot.token.clone(),
                caller,
                Arc::clone(&self.lease),
            ),
            _ => Admission::Denied,
        }
    }

    /// The token of the grant held for `subject`'s `kind` when the daemon
    /// serves that kind (`inference`, `annotator`) and an installed plugin
    /// of that subject asked for it: what the plugin's resource opens its
    /// session with. `None` once it is revoked, lapsed or never held, so the
    /// provider hands out nothing. The lease does not apply: the daemon
    /// admits every call itself, so a stale copy cannot widen anything.
    pub fn served_token(&self, subject: &str, kind: &CapabilityKind) -> Option<String> {
        if self.poisoned() {
            return None;
        }
        let snapshot = self.published.load();
        match snapshot.slots.get(&(subject.to_string(), kind_path(kind))) {
            Some(slot) if matches!(slot.what, SlotKind::Served) && slot.live(Instant::now()) => {
                Some(slot.token.clone())
            }
            _ => None,
        }
    }

    /// The grants a component grant held here was lent (`delegated`), as
    /// the daemon last said: whether a held annotator still spends the
    /// inference grant it should.
    pub fn delegated_of(&self, token: &str) -> Option<Vec<String>> {
        let st = self.state();
        let held = st.entries.get(token)?.held.as_ref()?;
        match &held.wire.kind {
            WireKind::Component(c) => Some(c.delegated.clone()),
            _ => None,
        }
    }

    /// Whether `subject`'s event capability of `kind` admits `event`: the
    /// lease holds, a grant for it is in force, and its compiled `when`
    /// evaluates to `true` for the event.
    pub fn event_admits(&self, subject: &str, kind: &CapabilityKind, event: &dyn Event) -> bool {
        self.event_verdict(subject, kind, event) == crate::plugins::ScopeVerdict::Match
    }

    /// [`Mirror::event_admits`], telling a scope that does not match from
    /// one that could not be evaluated. A held grant whose authority is
    /// unavailable now is a scope error; see [`Mirror::event_state`].
    pub fn event_verdict(
        &self,
        subject: &str,
        kind: &CapabilityKind,
        event: &dyn Event,
    ) -> crate::plugins::ScopeVerdict {
        self.event_state(subject, kind, event)
            .unwrap_or_else(crate::plugins::ScopeVerdict::Error)
    }

    /// What the mirror says of `event` for `subject`'s `kind`: a verdict, or
    /// `Err(why)` when the grant is held but its authority is unavailable now.
    ///
    /// The slot is looked up first (critique 2 of item 4's second pass): no
    /// slot (never granted, refused, revoked by the operator) is a no-match
    /// whatever the lease, so the plugin does not see these events and
    /// nothing is refused. A slot that is there but cannot be trusted now
    /// (the lease lapsed with the daemon away, the copy is poisoned, the
    /// grant's lifetime ran out) is `Err`: the caller then judges the event
    /// by the plugin's own proposed scope (the local upper bound of what
    /// was granted) and treats a match there as the plugin's failure, so a
    /// lapsed lease is an error only for the events the plugin asked for,
    /// not for every host.
    pub fn event_state(
        &self,
        subject: &str,
        kind: &CapabilityKind,
        event: &dyn Event,
    ) -> Result<crate::plugins::ScopeVerdict, String> {
        use crate::plugins::ScopeVerdict;
        let snapshot = self.published.load();
        let Some(slot) = snapshot.slots.get(&(subject.to_string(), kind_path(kind))) else {
            return Ok(ScopeVerdict::NoMatch);
        };
        let program = match &slot.what {
            SlotKind::Event(program) => program,
            SlotKind::Provider | SlotKind::Served => return Ok(ScopeVerdict::NoMatch),
        };
        if !self.lease.holds() {
            return Err("icanhaz's lease on the grants lapsed".into());
        }
        if self.poisoned() {
            return Err("witmproxy's copy of the grants is not trusted".into());
        }
        if !slot.live(Instant::now()) {
            return Err("the grant's lifetime ran out".into());
        }
        let Some(activation) = event.bind_cel_activation(Activation::new()) else {
            return Ok(ScopeVerdict::Error(
                "the event could not be bound for its scope".into(),
            ));
        };
        Ok(ScopeVerdict::of(program.evaluate(activation)))
    }
}

// ==============================================================================
// The saved copy (host review F8, F10)
// ==============================================================================

/// A token's row in `icanhaz_mirror`: the state as the daemon last said
/// it, its lifetime as wall-clock seconds (the monotonic clock does not
/// survive a restart).
#[derive(serde::Serialize, serde::Deserialize)]
struct SavedGrant {
    subject: Option<String>,
    /// The kind's durable form (the broker's).
    kind: serde_json::Value,
    when: String,
    allow: String,
    expires_unix: Option<u64>,
    summary: String,
    /// The digest of the component installed for the subject when the copy
    /// was saved: a grant saved for one component is not served to another
    /// (second host review, 8).
    #[serde(default)]
    component: Option<String>,
}

/// How long a start waits for the first reconcile before it serves from
/// the saved copy (F8): long enough for a daemon on this machine that is
/// up (it answers in milliseconds), short enough that a proxy whose daemon
/// is away is not held up for long.
pub const FIRST_RECONCILE: Duration = Duration::from_secs(3);

#[cfg(test)]
pub(crate) fn unix_now_for_test() -> u64 {
    unix_now()
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Mirror {
    /// Save the copy in `db` from now on (after each reconcile and feed
    /// round, and after each install's decisions).
    /// The daemon (by identity) whose grants this copy is of.
    pub fn of_daemon(&self, identity: Option<String>) {
        *self.origin.lock().unwrap_or_else(|e| e.into_inner()) = identity;
    }

    fn origin(&self) -> String {
        self.origin
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or_default()
    }

    pub fn save_in(&self, db: crate::db::Db) {
        *self.saved_in.lock().unwrap_or_else(|e| e.into_inner()) = Some(db);
    }

    /// Write the copy: every token, its revision, its state and the copy's
    /// counters (its budgets' `calls` and `bytes`, which the daemon never
    /// sees: F10), and when the daemon last answered. A failure is logged:
    /// the copy in memory stands, and the next save tries again.
    pub async fn save(&self) {
        let Some(db) = self
            .saved_in
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        else {
            return;
        };
        let _saving = self.saving.lock().await;
        if let Err(err) = self.save_to(&db).await {
            warn!("could not save witmproxy's copy of its icanhaz grants: {err:#}");
        }
    }

    async fn save_to(&self, db: &crate::db::Db) -> anyhow::Result<()> {
        use anyhow::Context as _;
        use icanhaz_broker::broker::GrantKind as _;
        let rows: Vec<(String, i64, Option<String>, String)> = {
            let st = self.state();
            let store = grants::lock(&self.grants);
            let now = Instant::now();
            let mut rows = Vec::with_capacity(st.entries.len());
            for (token, entry) in &st.entries {
                let revision = i64::try_from(entry.revision).unwrap_or(i64::MAX);
                let Some(held) = &entry.held else {
                    rows.push((token.clone(), revision, None, "{}".to_string()));
                    continue;
                };
                let component = held
                    .wire
                    .subject
                    .as_ref()
                    .and_then(|s| st.components.get(s))
                    .cloned();
                let saved = SavedGrant {
                    component,
                    subject: held.wire.subject.clone(),
                    kind: held.wire.kind.to_json(),
                    when: held.wire.scope.when.clone(),
                    allow: held.wire.scope.allow.clone(),
                    expires_unix: held.expires.map(|at| {
                        unix_now().saturating_add(at.saturating_duration_since(now).as_secs())
                    }),
                    summary: held.wire.summary.clone(),
                };
                let counters: HashMap<&str, i64> = ["calls", "bytes"]
                    .into_iter()
                    .filter_map(|c| store.counter(token, c).map(|v| (c, v)))
                    .collect();
                rows.push((
                    token.clone(),
                    revision,
                    Some(serde_json::to_string(&saved).context("encode a saved grant")?),
                    serde_json::to_string(&counters).context("encode its counters")?,
                ));
            }
            rows
        };
        let answered = self.lease.answered_unix.load(Ordering::Acquire);
        let own_models: Vec<String> = {
            let st = self.state();
            let mut own: Vec<String> = st
                .own_models
                .iter()
                .filter(|t| st.entries.contains_key(*t))
                .cloned()
                .collect();
            own.sort();
            own
        };
        let own_models = serde_json::to_string(&own_models).context("encode the own models")?;
        let mut tx = db.pool.begin().await.context("begin saving the copy")?;
        sqlx::query("DELETE FROM icanhaz_mirror")
            .execute(&mut *tx)
            .await
            .context("clear the saved copy")?;
        for (token, revision, held, counters) in rows {
            sqlx::query(
                "INSERT INTO icanhaz_mirror (token, revision, held, counters) VALUES (?, ?, ?, ?)",
            )
            .bind(token)
            .bind(revision)
            .bind(held)
            .bind(counters)
            .execute(&mut *tx)
            .await
            .context("save a token")?;
        }
        sqlx::query(
            "INSERT OR REPLACE INTO icanhaz_mirror_meta (key, value) VALUES ('answered_unix', ?)",
        )
        .bind(answered.to_string())
        .execute(&mut *tx)
        .await
        .context("save when the daemon last answered")?;
        sqlx::query(
            "INSERT OR REPLACE INTO icanhaz_mirror_meta (key, value) VALUES ('own_models', ?)",
        )
        .bind(own_models)
        .execute(&mut *tx)
        .await
        .context("save which inference grants are plugins' own models")?;
        sqlx::query(
            "INSERT OR REPLACE INTO icanhaz_mirror_meta (key, value) VALUES ('identity', ?)",
        )
        .bind(self.origin())
        .execute(&mut *tx)
        .await
        .context("save whose copy it is")?;
        tx.commit().await.context("commit the saved copy")?;
        Ok(())
    }

    /// Start from the copy saved in `db` (F8). Each row goes through the
    /// same door as a reconcile's (canonical scopes, the meet with what the
    /// installed plugin proposes now, the subject naming its publisher), so
    /// load the plugins first; a grant that lapsed while witmproxy was down
    /// is dropped, and the copy's counters are put back on what it adopts
    /// (F10). With a lease, a copy older than the lease is not trusted
    /// until a reconcile succeeds, as a live one would not be. Returns how
    /// many grants it holds.
    pub async fn load(&self, db: &crate::db::Db) -> anyhow::Result<usize> {
        use anyhow::Context as _;
        use icanhaz_broker::broker::GrantKind as _;
        use sqlx::Row as _;
        // A copy of another daemon's grants (another address, pin, or a
        // reset store) is not this one's word on anything: discarded.
        let saved_origin: Option<String> =
            sqlx::query("SELECT value FROM icanhaz_mirror_meta WHERE key = 'identity'")
                .fetch_optional(&db.pool)
                .await
                .context("read whose copy it is")?
                .and_then(|row| row.try_get::<String, _>("value").ok());
        // No copy was ever saved here (a fresh database): nothing to
        // restore, nothing to discard, nothing to say.
        let (rows,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM icanhaz_mirror")
            .fetch_one(&db.pool)
            .await
            .context("count the saved copy")?;
        if saved_origin.is_none() && rows == 0 {
            return Ok(0);
        }
        let saved_origin = saved_origin.unwrap_or_default();
        // Whose daemon this is cannot be said now (its identity file could
        // not be read): the copy is neither restored nor discarded. It may
        // well be this daemon's; deleting it on an unread file would lose
        // the grants an outage is meant to keep serving (critique A11).
        let known = self
            .origin
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some();
        if !known && !saved_origin.is_empty() {
            warn!(saved = %saved_origin, "the daemon's identity is unknown, so the saved copy of icanhaz grants is not restored (and is kept)");
            return Ok(0);
        }
        if saved_origin != self.origin() {
            warn!(saved = %saved_origin, now = %self.origin(), "the saved copy of icanhaz grants is another daemon's; discarded");
            sqlx::query("DELETE FROM icanhaz_mirror")
                .execute(&db.pool)
                .await
                .context("discard another daemon's copy")?;
            return Ok(0);
        }
        let rows = sqlx::query("SELECT token, revision, held, counters FROM icanhaz_mirror")
            .fetch_all(&db.pool)
            .await
            .context("read the saved copy")?;
        let answered: Option<u64> =
            sqlx::query("SELECT value FROM icanhaz_mirror_meta WHERE key = 'answered_unix'")
                .fetch_optional(&db.pool)
                .await
                .context("read when the daemon last answered")?
                .and_then(|row| row.try_get::<String, _>("value").ok())
                .and_then(|v| v.parse().ok());
        let own_models: Vec<String> =
            sqlx::query("SELECT value FROM icanhaz_mirror_meta WHERE key = 'own_models'")
                .fetch_optional(&db.pool)
                .await
                .context("read which inference grants are plugins' own models")?
                .and_then(|row| row.try_get::<String, _>("value").ok())
                .and_then(|v| serde_json::from_str(&v).ok())
                .unwrap_or_default();
        let now_unix = unix_now();
        let mut held = 0;
        let mut counters_of: Vec<(String, HashMap<String, i64>)> = Vec::new();
        {
            let mut st = self.state();
            // Before the rows: what is put in force reads it.
            st.own_models.extend(own_models);
            for row in rows {
                let token: String = row.try_get("token").context("a saved token")?;
                let revision: i64 = row.try_get("revision").context("its revision")?;
                let revision = u64::try_from(revision).unwrap_or(0);
                let saved: Option<String> = row.try_get("held").context("its state")?;
                let Some(saved) = saved else {
                    self.put_locked(
                        &mut st,
                        &token,
                        revision,
                        HeldState::Revoked,
                        &Compiled::new(),
                    );
                    continue;
                };
                let Ok(saved) = serde_json::from_str::<SavedGrant>(&saved) else {
                    warn!(token = %fingerprint(&token), "a saved grant does not decode; dropped");
                    continue;
                };
                // Saved for another component than the one installed now
                // (or for none): not this one's (second host review, 8).
                let installed = saved.subject.as_ref().and_then(|s| st.components.get(s));
                if saved.subject.is_some() && saved.component.as_ref() != installed {
                    debug!(token = %fingerprint(&token), "a saved grant was for another component; not served from the copy");
                    continue;
                }
                let Some(kind) = WireKind::from_json(&saved.kind) else {
                    warn!(token = %fingerprint(&token), "a saved grant's kind does not decode; dropped");
                    continue;
                };
                let expires_in_secs = match saved.expires_unix {
                    Some(at) if at <= now_unix => continue,
                    Some(at) => Some(at - now_unix),
                    None => None,
                };
                let grant = HeldGrant {
                    token: token.clone(),
                    subject: saved.subject,
                    kind,
                    scope: icanhaz_client::bindings::broker::ezco::ezcap::types::Scope {
                        when: saved.when,
                        allow: saved.allow,
                    },
                    expires_in_secs,
                    summary: saved.summary,
                    revision,
                };
                self.put_locked(
                    &mut st,
                    &token,
                    revision,
                    HeldState::Current(grant),
                    &Compiled::new(),
                );
                held += 1;
                let counters: String = row.try_get("counters").unwrap_or_default();
                if let Ok(counters) = serde_json::from_str::<HashMap<String, i64>>(&counters) {
                    counters_of.push((token, counters));
                }
            }
        }
        {
            let mut store = grants::lock(&self.grants);
            for (token, counters) in counters_of {
                for (name, value) in counters {
                    store.set_counter(&token, &name, value);
                }
            }
        }
        let lease = self.lease.limit();
        let stale = !lease.is_zero()
            && answered.is_none_or(|at| now_unix.saturating_sub(at) > lease.as_secs());
        if stale {
            self.close("the saved copy is older than the lease; waiting for icanhaz");
        }
        // The lease runs from when the daemon last answered the copy, not
        // from this start (second host review, 7).
        if let Some(at) = answered {
            self.lease
                .answered_ago(Duration::from_secs(now_unix.saturating_sub(at)));
        }
        self.bump();
        Ok(held)
    }
}

/// Remove the copy of the daemon's grants saved in `db` (every token and
/// what is known of whose it is), in one transaction: what `auto` does
/// when it steps down from a daemon that is gone (`modes.md`, "Mission
/// 8"), so no later daemon serves from that one's word, not even the same
/// daemon reinstalled (which serves what its own store holds when bound
/// again; a plugin it holds nothing for is asked for again:
/// `crate::plugins::rebind`).
pub async fn forget_saved(db: &crate::db::Db) -> anyhow::Result<()> {
    use anyhow::Context as _;
    let mut tx = db.pool.begin().await.context("begin removing the copy")?;
    sqlx::query("DELETE FROM icanhaz_mirror")
        .execute(&mut *tx)
        .await
        .context("remove the saved tokens")?;
    sqlx::query("DELETE FROM icanhaz_mirror_meta")
        .execute(&mut *tx)
        .await
        .context("remove what is known of whose copy it was")?;
    tx.commit().await.context("commit the removal")?;
    Ok(())
}

// ==============================================================================
// The feed
// ==============================================================================

/// How long a `changes` long-poll waits for news: ten seconds, or half the
/// lease when that is shorter, so an idle but healthy daemon answers well
/// within the lease.
pub fn poll_wait(lease: Duration) -> Duration {
    const WAIT: Duration = Duration::from_secs(10);
    if lease.is_zero() {
        WAIT
    } else {
        WAIT.min(lease / 2).max(Duration::from_millis(50))
    }
}

/// Follow what witmproxy holds at the daemon behind `icanhaz`, forever: the
/// task one connection gets. Each round declares the plugin kinds (a no-op
/// at a daemon that has them), reconciles from `held` under the gate, then
/// long-polls `changes` from the cursor `held` returned, applying each
/// batch. It reconciles again, before applying anything new, when the
/// daemon says the cursor is `lost`, when a call fails, when the client is
/// on a socket it was not on at the reconcile, and when the lease lapsed
/// while it waited. Failures back off up to two seconds; every call is
/// bounded, so a daemon that stalls costs a round, never a hang.
pub async fn follow(mirror: Arc<Mirror>, icanhaz: Icanhaz) {
    const FIRST: Duration = Duration::from_millis(100);
    let mut backoff = FIRST;
    loop {
        // A round that applied a batch was healthy and starts again at
        // once; any other round (a reconcile that failed, or one whose feed
        // failed before anything arrived) backs off, so a daemon that
        // answers `held` and then fails every `changes` is not spun on
        // (host review F7).
        let healthy = match reconcile(&mirror, &icanhaz).await {
            Ok((cursor, socket)) => follow_from(&mirror, &icanhaz, cursor, socket).await,
            Err(err) => {
                debug!("icanhaz grant reconcile failed: {err:#}");
                false
            }
        };
        if healthy {
            backoff = FIRST;
        } else {
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(2));
        }
    }
}

/// Run `task` (the feed) for as long as the returned future runs: when it
/// ends or panics it is started again after a backoff, and until it has
/// reconciled again the mirror is closed (every daemon-held grant fails
/// closed), saying why (host review F2). Without this a panic in the feed
/// left the mirror frozen, and with no lease nothing would ever revoke.
pub async fn supervise<F, Fut>(mirror: Arc<Mirror>, mut task: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let mut backoff = Duration::from_millis(100);
    loop {
        let why = match tokio::spawn(task()).await {
            Ok(()) => "the grant feed stopped".to_string(),
            Err(join) if join.is_panic() => "the grant feed panicked".to_string(),
            Err(join) => format!("the grant feed was cancelled ({join})"),
        };
        mirror.close(&format!("{why}; restarting it"));
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(5));
    }
}

impl Mirror {
    /// After a call failed with `err`: when the daemon said witmproxy is not
    /// an application there ([`crate::plugins::icanhaz::NotAnApplication`],
    /// over a session that proved the daemon's identity), witmproxy holds
    /// nothing there, whatever the lease: everything is revoked here
    /// (tombstones left) and the empty copy saved (second host review, 1).
    /// Any other error changes nothing.
    pub async fn refused(&self, err: &anyhow::Error) {
        if !crate::plugins::icanhaz::NotAnApplication::is(err) {
            return;
        }
        warn!(
            "icanhaz says witmproxy is not an application there: every plugin grant held there is revoked here"
        );
        let _gate = self.gate.lock().await;
        let cursor = icanhaz_client::applications::Cursor {
            epoch: String::new(),
            revision: 0,
        };
        self.reconcile_locked(Holdings {
            cursor,
            grants: Vec::new(),
        });
        drop(_gate);
        self.save().await;
    }
}

/// One reconcile, for a caller with no feed running (`witm plugin add`).
pub async fn reconcile_once(mirror: &Mirror, icanhaz: &Icanhaz) -> anyhow::Result<()> {
    reconcile(mirror, icanhaz).await.map(drop)
}

/// One reconcile: declare, then `held` applied under the gate. Returns the
/// cursor to follow from and the socket it was read on.
async fn reconcile(
    mirror: &Mirror,
    icanhaz: &Icanhaz,
) -> anyhow::Result<(icanhaz_client::applications::Cursor, Option<u64>)> {
    use anyhow::Context as _;
    if let Err(err) = icanhaz.declare_kinds().await {
        mirror.refused(&err).await;
        return Err(err).context("declare witmproxy's plugin kinds");
    }
    let _gate = mirror.gate.lock().await;
    let socket = icanhaz.sockets_opened();
    let holdings = match icanhaz.held().await {
        Ok(holdings) => holdings,
        Err(err) => {
            drop(_gate);
            mirror.refused(&err).await;
            return Err(err).context("read what witmproxy holds");
        }
    };
    if icanhaz.sockets_opened() != socket {
        anyhow::bail!("the socket changed while reading what witmproxy holds");
    }
    let cursor = holdings.cursor.clone();
    debug!(
        grants = holdings.grants.len(),
        revision = cursor.revision,
        "reconciled with icanhaz"
    );
    // Removals the daemon did not hear are finished before the copy is
    // rebuilt, and their grants left out of it: the copy never adopts what
    // was just released (a reinstall right after would reuse it).
    let held: HashSet<String> = holdings
        .grants
        .iter()
        .filter_map(|g| g.subject.clone())
        .collect();
    let withdrawn = withdraw_uninstalled(mirror, icanhaz, held).await;
    let mut holdings = holdings;
    holdings
        .grants
        .retain(|g| !g.subject.as_ref().is_some_and(|s| withdrawn.contains(s)));
    mirror.reconcile_locked(holdings);
    drop(_gate);
    mirror.save().await;
    Ok((cursor, socket))
}

/// After each reconcile (each start, each reconnect, since witmproxy
/// declares on every socket): finish at the daemon any removal it did not
/// hear (host review 11, finding 4). A subject witmproxy still holds grants
/// for that is not an installed plugin (not in the database, and not being
/// installed here) was removed while the daemon was away, or by a process
/// that could not reach it: other programs' grants pinned to it are revoked
/// (`revoke-pinned`) and then what witmproxy holds for it released
/// (`release-subject`), in that order, so a failure leaves the subject held
/// and the next reconcile tries again.
///
/// What is used to find them: `applications.held` (what witmproxy holds,
/// by subject), as the daemon has no call listing the pins of other
/// programs' grants. A subject whose own grants were all released but
/// whose pin was not withdrawn is not found this way; the order above is
/// what keeps that from happening when the daemon is simply away.
///
/// Returns the subjects released, whose grants the caller leaves out of the
/// copy. Run under the mirror's gate; it costs one database read when there
/// is nothing to do.
async fn withdraw_uninstalled(
    mirror: &Mirror,
    icanhaz: &Icanhaz,
    held: HashSet<String>,
) -> HashSet<String> {
    let mut withdrawn = HashSet::new();
    let Some(db) = mirror
        .saved_in
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    else {
        return withdrawn;
    };
    // The installs in progress first, then the database: an install that
    // ends between the two was written to the database before it ended.
    let installing = mirror
        .installing
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let installed = match crate::plugins::installed_subjects(&db).await {
        Ok(installed) => installed,
        Err(err) => {
            warn!("could not read the installed plugins to reconcile removals: {err:#}");
            return withdrawn;
        }
    };
    for subject in held
        .iter()
        .filter(|s| !installed.contains(*s) && !installing.contains(*s))
    {
        info!("{subject} is not installed: withdrawing it at icanhaz");
        if !icanhaz.withdraw_pin(subject).await {
            continue;
        }
        match icanhaz.release_subject(subject).await {
            Ok(Ok(n)) => {
                info!("released {n} grants of {subject}, which is not installed");
                withdrawn.insert(subject.clone());
            }
            Ok(Err(denied)) => warn!(
                "icanhaz refused to release {subject}'s grants: {}",
                denied_text(&denied)
            ),
            Err(err) => warn!("could not release {subject}'s grants at icanhaz: {err:#}"),
        }
    }
    withdrawn
}

/// Long-poll from `cursor` until something calls for a reconcile.
async fn follow_from(
    mirror: &Mirror,
    icanhaz: &Icanhaz,
    mut cursor: icanhaz_client::applications::Cursor,
    socket: Option<u64>,
) -> bool {
    let mut applied = false;
    let wait = poll_wait(mirror.lease.limit());
    loop {
        let batch = match icanhaz.changes(&cursor, wait).await {
            Ok(batch) => batch,
            Err(err) => {
                mirror.refused(&err).await;
                debug!("icanhaz grant feed: {err:#}; reconciling");
                return applied;
            }
        };
        // A new socket may be a daemon that restarted, and nothing from it
        // is applied before a reconcile has said what it holds.
        if icanhaz.sockets_opened() != socket {
            debug!("icanhaz grant feed: a new socket; reconciling");
            return applied;
        }
        if batch.lost {
            debug!("icanhaz grant feed: the cursor was lost; reconciling");
            return applied;
        }
        // The answer came after the lease lapsed: what was missed in
        // between is not known, so it is not trusted until a reconcile.
        if !mirror.lease.holds() {
            debug!("icanhaz grant feed: the lease lapsed; reconciling");
            return applied;
        }
        let compiled = mirror.precompile(batch.changes.iter().filter_map(|c| match &c.state {
            HeldState::Current(grant) => Some(grant),
            HeldState::Revoked => None,
        }));
        let mut changed = false;
        {
            let mut st = mirror.state();
            for change in batch.changes {
                changed |= mirror.apply_compiled(
                    &mut st,
                    &change.token,
                    change.revision,
                    change.state,
                    &compiled,
                );
            }
        }
        cursor = batch.cursor;
        applied = true;
        mirror.lease.answered();
        if changed {
            mirror.bump();
        }
        // What a newer grant superseded is released (second host review,
        // 10); one that fails is tried again next round.
        for token in mirror.superseded() {
            match icanhaz.release(&token).await {
                Ok(Ok(_)) => mirror.released(&token),
                Ok(Err(denied)) => {
                    debug!(token = %fingerprint(&token), why = %denied_text(&denied), "a superseded grant's release was refused")
                }
                Err(err) => {
                    debug!(token = %fingerprint(&token), "a superseded grant's release failed: {err:#}")
                }
            }
        }
        // Each round (at most the poll's wait apart), so the saved copy's
        // counters and the time of the last answer stay close to the live.
        mirror.save().await;
    }
}

/// A mirror over the built-in environments and a fresh event environment,
/// with no lease: what tests that need one decide through.
#[cfg(test)]
pub(crate) fn for_tests() -> Arc<Mirror> {
    let env = crate::wasm::bindgen::witmproxy::plugin::capabilities::Event::register(
        Env::builder().with_standard(true),
    )
    .and_then(|builder| Ok(builder.build()?))
    .expect("the event environment builds");
    Mirror::new(
        grants::shared().expect("the built-in environments"),
        Box::leak(Box::new(env)),
        Duration::ZERO,
    )
}

#[cfg(test)]
#[path = "mirror_tests.rs"]
mod tests;
