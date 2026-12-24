// SPDX-License-Identifier: AGPL-3.0-only
//! Serve a wasmtime **component's exports** over wRPC: resources, streams
//! and async exports included. This is the daemon's one serving path: every
//! shipped capability (`capabilities/`) and every novel component from the
//! store goes through a [`Router`], which owns the component's chains (one
//! instantiated composition per `via` a grant names, each in its own store
//! with a long-lived concurrent driver), routes each call by its first
//! argument (a served handle names the chain that minted it; a grant token
//! names the chain the grant is provided through), and records every handle a
//! reply carries in the daemon-wide [`Handles`] registry, under the grant it
//! was acquired with. Components see only WASI and the raw host layer
//! (`crate::raw`); the consent gate is one of its interfaces.
//!
//! A call lives in two places. Its *transport task* ([`Routers::answer`])
//! owns the stream: it decodes the parameters, admits the call, and sends
//! the results. Its *store task* ([`CallJob`]) runs in the chain's store and
//! never waits on the peer: it moves the parameters in, calls the guest and
//! moves the results out. Nothing a peer does or fails to do holds a store.
//!
//! **Not served:** functions whose types name a resource the *host* gives a
//! component (`wasi:io` streams and errors: `descriptor.read-via-stream`,
//! `write-via-stream`, `append-via-stream`, `filesystem-error-code`). wRPC
//! carries handles only of what a component itself exports; files are read
//! and written with `read` and `write` (`docs/next.md`).

use core::future::Future;
use core::pin::Pin;
use core::task::{Context, Poll};
use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::Arc;

use anyhow::Context as _;
use bytes::{Bytes, BytesMut};
use tokio::sync::{oneshot, Mutex};
use tokio_util::codec::{Decoder, Encoder};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use wasmtime::component::{
    self, types, Accessor, Component, Func, Linker, ResourceAny, ResourceTable, ResourceType, Type,
};
use wasmtime::{Engine, Store, StoreLimits, StoreLimitsBuilder};
use wasmtime_wasi::{WasiCtx, WasiCtxBuilder, WasiCtxView, WasiView};
use wrpc_core::{Codec, Receive, ReceiveError, Serve as _, ServeError, Transmit};
use wrpc_wasmtime::{TupleDecoder, TupleEncoder, Val};

use crate::broker::GrantStore;
use crate::components::ComponentStore;
use futures::StreamExt as _;
use icanhaz_client::{canonical_instance, until_over, Invocation};

// ==============================================================================
// Store limits
// ==============================================================================

// A component's size limits used to live only in the component itself: a
// store component (anyone's code) could grow its memory and tables until the
// daemon ran out. Every store the daemon instantiates a component into gets
// these limits. A grow past one traps (`trap_on_grow_failure`) rather than
// returning -1: a guest's allocator would abort on the -1 anyway, and the
// trap names the cause in the log. A trap poisons the whole store, so the
// router retires a chain whose call trapped and builds a fresh one on the
// next call (see `Router::retire`).

/// The most one linear memory of a component store may grow to.
pub const STORE_MEMORY_LIMIT: usize = 256 << 20;
/// The most elements one table of a component store may hold.
pub const STORE_TABLE_ELEMENTS: usize = 100_000;
/// The most core instances one store may create: a component is a handful
/// (its modules, adapters and shims), a chain the sum of its components.
pub const STORE_INSTANCES: usize = 256;
/// The most tables one store may create.
pub const STORE_TABLES: usize = 256;
/// The most linear memories one store may create; with
/// [`STORE_MEMORY_LIMIT`] this bounds a store's memory at 8 GiB.
// TODO: a limiter that bounds the store's memories together (one budget
// across them all), so a chain of several components cannot reach
// `STORE_MEMORIES` times the per-memory limit.
pub const STORE_MEMORIES: usize = 32;

/// The limits every component store is created with (see the constants).
fn store_limits() -> StoreLimits {
    StoreLimitsBuilder::new()
        .memory_size(STORE_MEMORY_LIMIT)
        .table_elements(STORE_TABLE_ELEMENTS)
        .instances(STORE_INSTANCES)
        .tables(STORE_TABLES)
        .memories(STORE_MEMORIES)
        .trap_on_grow_failure(true)
        .build()
}

/// A wasmtime engine configured for async component instantiation.
fn engine() -> anyhow::Result<Engine> {
    let mut config = wasmtime::Config::new();
    config.wasm_component_model(true);
    // Streams, async exports and concurrent calls: every chain's store runs
    // its invocations as concurrent tasks (see `Chain::jobs`).
    config.wasm_component_model_async(true);
    Engine::new(&config).map_err(anyhow::Error::from)
}

/// Store state for serving a capability: the host layers its component
/// imports, and the handles it serves.
pub struct CapabilityState {
    table: ResourceTable,
    wasi: WasiCtx,
    /// The raw host layer a capability component imports (`icanhaz:nocap`
    /// gates and raw operations; the gates reach the grant store through it,
    /// and `jail.open` mints descriptors into `table`).
    raw: Arc<crate::raw::Raw>,
    /// The component ids this store's chain was composed from, outermost
    /// first; empty for a router's default chain. `icanhaz:nocap/state` and
    /// `settings` serve a grant only on the chain it is provided by.
    chain: Vec<String>,
    /// The guest's resources this store's callers hold.
    held: Held,
    /// The store's resource limits (see [`store_limits`]).
    limits: StoreLimits,
}

impl crate::raw::HasRaw for CapabilityState {
    fn raw_view(&mut self) -> crate::raw::RawView<'_> {
        crate::raw::RawView {
            raw: &self.raw,
            table: &mut self.table,
            chain: &self.chain,
        }
    }
}

impl WasiView for CapabilityState {
    fn ctx(&mut self) -> WasiCtxView<'_> {
        WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

/// The most live handles one store holds before refusing new ones: a backstop
/// against a client that opens objects without dropping them. Exhaustion is a
/// failed call, not an out-of-memory. Override with `ICANHAZ_MAX_FS_HANDLES`
/// (0 = unbounded).
fn max_fs_handles() -> usize {
    std::env::var("ICANHAZ_MAX_FS_HANDLES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(4096)
}

/// The guest resources a store has handed out, by the handle sent to the
/// caller. A handle is honoured on the connection it was minted on and no
/// other: knowing its bytes is not enough.
struct Held {
    live: HashMap<Uuid, (ResourceAny, Option<u64>)>,
    /// The most of them at once; 0 is no limit.
    capacity: usize,
}

impl Held {
    fn new(capacity: usize) -> Self {
        Self {
            live: HashMap::new(),
            capacity,
        }
    }

    /// The resource `handle` names on connection `conn`, for a parameter of
    /// type `ty`. `used` records the call's handles and whether each was
    /// given away (`own`), so none is given away twice, or used once given.
    fn lift(
        &self,
        used: &mut HashMap<Uuid, bool>,
        ty: &Type,
        handle: &[u8],
        conn: Option<u64>,
    ) -> wasmtime::Result<ResourceAny> {
        let (Type::Own(expected) | Type::Borrow(expected)) = ty else {
            wasmtime::bail!("a handle where the function takes none")
        };
        let id = Uuid::from_slice_le(handle)?;
        // One refusal for a handle that never was and for another
        // connection's: which it is, is not the caller's to learn.
        let Some((resource, _)) = self
            .live
            .get(&id)
            .filter(|(_, minted_on)| *minted_on == conn)
        else {
            wasmtime::bail!("unknown resource handle")
        };
        if resource.ty() != *expected {
            wasmtime::bail!("the handle is of another resource type")
        }
        let own = matches!(ty, Type::Own(..));
        if let Some(given) = used.insert(id, own) {
            if own || given {
                wasmtime::bail!("a handle is given away and used again in one call")
            }
        }
        Ok(*resource)
    }

    /// Keep `resource` for connection `conn` and name it. Past the capacity
    /// it is kept too, for the caller to release with the rest of what the
    /// failed call minted (dropping it here would leak it in the guest).
    fn mint(
        &mut self,
        minted: &mut Vec<Uuid>,
        ty: &Type,
        resource: ResourceAny,
        conn: Option<u64>,
    ) -> wasmtime::Result<Bytes> {
        // Random, so one handle says nothing of another.
        let id = Uuid::new_v4();
        self.live.insert(id, (resource, conn));
        minted.push(id);
        if !matches!(ty, Type::Own(..)) {
            wasmtime::bail!("a borrowed resource cannot leave its component")
        }
        if self.capacity > 0 && self.live.len() > self.capacity {
            wasmtime::bail!("{} resource handles are live: drop some", self.capacity)
        }
        Ok(Bytes::copy_from_slice(&id.to_bytes_le()))
    }

    /// Take the resource `id` out, if connection `conn` holds it.
    fn remove(&mut self, id: &Uuid, conn: Option<u64>) -> Option<ResourceAny> {
        if self.live.get(id).is_none_or(|(_, on)| *on != conn) {
            return None;
        }
        self.live.remove(id).map(|(resource, _)| resource)
    }
}

/// Where the bytes of a grant's filesystem chain come from: given the chain's
/// component ids (outermost first) it composes them in front of the shipped
/// passthrough and returns the composition (see `components::filesystem_chain`).
pub type ChainSource = Arc<
    dyn Fn(Vec<String>) -> Pin<Box<dyn Future<Output = anyhow::Result<Vec<u8>>> + Send>>
        + Send
        + Sync,
>;

/// One function an interface serves, as its component declares it.
struct Signature {
    /// The interface as the component exports it, version and all.
    iface: Box<str>,
    /// The export's name (`[method]index.rename`).
    name: Box<str>,
    param_names: Arc<[String]>,
    params: Arc<[Type]>,
    results: Arc<[Type]>,
}

/// One instantiated chain: its own store (so its own lock, host tables,
/// limits and lifetime), and its exports.
struct Chain {
    id: u64,
    /// The chain's component ids joined by `,`; empty for the default chain.
    key: String,
    /// Work for the store's driver: a task that owns the store inside
    /// `run_concurrent` for the chain's life and spawns every call and drop
    /// as a concurrent task in it, so sessions on one chain never queue
    /// behind each other. Dropping the chain closes the channel, which ends
    /// the driver and drops the store.
    jobs: tokio::sync::mpsc::UnboundedSender<Job>,
    /// Fires when the store is about to go, before it does: a stream piped
    /// out of a store ends the same way whether the guest closed it or the
    /// store was dropped under it, so whoever is sending one watches this to
    /// fail instead of passing a cut stream off as a whole one.
    ended: CancellationToken,
    /// Its exported functions by `(interface, function)`.
    funcs: HashMap<(Box<str>, Box<str>), Func>,
    /// The live grants mounted on this chain. When the last ends (revoked or
    /// expired) the chain is dropped, store and all; the default chain stays.
    grants: std::sync::Mutex<HashSet<String>>,
    /// Releases a handle this chain minted (see [`Handles`]).
    release: Release,
}

/// Chain ids are daemon-wide: a handle names its chain in the shared
/// [`Handles`] registry, whichever router the chain belongs to.
static CHAIN_IDS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// One unit of work for a chain's store.
enum Job {
    Call(Box<CallJob>),
    Drop(DropJob),
}

/// An admitted call, ready to run in its chain's store.
struct CallJob {
    router: Arc<Router>,
    chain_id: u64,
    func: Func,
    params: Vec<Val>,
    conn: Option<u64>,
    /// The grant this call runs under (see [`Admit`]).
    grant: Option<String>,
    reply: oneshot::Sender<anyhow::Result<Vec<Val>>>,
}

impl CallJob {
    /// The task its chain's store runs.
    async fn run(self, accessor: &Accessor<CapabilityState>) -> wasmtime::Result<()> {
        let Self {
            router,
            chain_id,
            func,
            params,
            conn,
            grant,
            reply,
        } = self;
        let mut minted = Vec::new();
        let outcome =
            call_guest(accessor, &router, chain_id, func, params, conn, &mut minted).await;
        // The handles a reply carries are registered to this chain, under
        // this call's grant, before the reply leaves, so a drop or a method
        // on them cannot outrun it.
        router.minted(chain_id, grant.as_deref(), conn, &minted);
        let failed = outcome.is_err();
        // The caller may be gone (it reset the call, or its connection
        // ended): then nobody will ever drop what this call minted.
        if reply.send(outcome).is_err() || failed {
            router.discard(chain_id, conn, minted);
        }
        Ok(())
    }
}

/// Run one call in its store: parameters in, the guest, results out. The
/// ids of the handles it minted are left in `minted`, also when it fails.
async fn call_guest(
    accessor: &Accessor<CapabilityState>,
    router: &Router,
    chain_id: u64,
    func: Func,
    params: Vec<Val>,
    conn: Option<u64>,
    minted: &mut Vec<Uuid>,
) -> anyhow::Result<Vec<Val>> {
    let (params, given, n_results) = accessor
        .with(|mut store| -> wasmtime::Result<_> {
            // The live instance's types: its resources are not the ones the
            // component's type declares.
            let ty = func.ty(&store);
            if ty.params().len() != params.len() {
                wasmtime::bail!("the chain's function takes other parameters")
            }
            let mut used = HashMap::new();
            let params = wrpc_wasmtime::lift(
                &mut store,
                ty.params().map(|(_, ty)| ty),
                params,
                |state, ty, handle| state.held.lift(&mut used, ty, &handle, conn),
            )?;
            // What the call gives away is the guest's from here on.
            let given: Vec<Uuid> = used
                .into_iter()
                .filter_map(|(id, own)| own.then_some(id))
                .collect();
            for id in &given {
                store.data_mut().held.remove(id, conn);
            }
            let n_results = ty.results().len();
            Ok((params, given, n_results))
        })
        .map_err(anyhow::Error::from)
        .context("take the parameters")?;
    router.handles.forget(&given);

    let mut results = vec![component::Val::Bool(false); n_results];
    if let Err(err) = func.call_concurrent(accessor, &params, &mut results).await {
        // wasmtime poisons a store whose guest trapped (a grow past the
        // store's limits, a panic, `unreachable`), and every later call on
        // it fails. Retired before the caller hears of it, or its next call
        // could still be routed here.
        router.retire(chain_id);
        return Err(anyhow::Error::from(err)).context("call the component");
    }

    accessor
        .with(|mut store| {
            let ty = func.ty(&store);
            let tys: Vec<Type> = ty.results().collect();
            wrpc_wasmtime::lower(&mut store, tys, results, |state, ty, resource| {
                state.held.mint(minted, ty, resource, conn)
            })
        })
        .map_err(anyhow::Error::from)
        .context("return the results")
}

/// Release the served resource `id` of connection `conn` and run its guest
/// destructor.
struct DropJob {
    id: Uuid,
    conn: Option<u64>,
    reply: oneshot::Sender<anyhow::Result<bool>>,
}

/// Own `store` for its life: spawn every call sent as a concurrent task in
/// it. A drop cannot run inside the concurrent scope (the destructor is an
/// asynchronous call on the store, and a store whose host functions are
/// asynchronous refuses the synchronous one), so the driver steps out of the
/// scope for it: `run_concurrent` returns as soon as its future does and keeps
/// every pending task in the store, the drop runs with the store in hand, and
/// the driver steps back in.
fn spawn_driver(
    store: Store<CapabilityState>,
    ended: CancellationToken,
) -> tokio::sync::mpsc::UnboundedSender<Job> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Job>();
    tokio::spawn(async move {
        // Declared in this order so that, however this task ends, `ended`
        // fires before the store is dropped (locals go in reverse).
        let mut store = store;
        let _ended = ended.drop_guard();
        loop {
            let scope = store
                .run_concurrent(async |acc| {
                    while let Some(job) = rx.recv().await {
                        match job {
                            Job::Call(job) => {
                                if let Err(err) =
                                    acc.spawn(async move |acc: &Accessor<CapabilityState>| {
                                        job.run(acc).await
                                    })
                                {
                                    tracing::warn!(
                                        ?err,
                                        "could not spawn a call in the chain's store"
                                    );
                                }
                            }
                            Job::Drop(job) => return Some(job),
                        }
                    }
                    None
                })
                .await;
            match scope {
                Ok(Some(drop)) => {
                    let removed = store.data_mut().held.remove(&drop.id, drop.conn);
                    let outcome = match removed {
                        // Runs the guest resource destructor (the filesystem capability
                        // `Desc`/`DirStream` Drop), which closes the underlying fd.
                        Some(resource) => resource
                            .resource_drop_async(&mut store)
                            .await
                            .map(|()| true)
                            .map_err(|e| anyhow::anyhow!("resource_drop_async failed: {e}")),
                        None => Ok(false),
                    };
                    let _ = drop.reply.send(outcome);
                }
                Ok(None) => {
                    tracing::debug!("chain store driver ended");
                    break;
                }
                Err(err) => {
                    // A guest trapped and failed the store (a trap poisons
                    // it). Refuse further calls at once, so the router sees
                    // the chain is dead (`Router::live_chain_by_key`) and
                    // builds a fresh one rather than queueing onto this.
                    rx.close();
                    tracing::warn!(?err, "chain store driver failed");
                    break;
                }
            }
        }
    });
    tx
}

impl Chain {
    fn func(&self, iface: &str, name: &str) -> anyhow::Result<Func> {
        self.funcs
            .get(&(Box::from(iface), Box::from(name)))
            .copied()
            .with_context(|| format!("chain [{}] does not export `{iface}#{name}`", self.key))
    }
}

/// What a call's first argument may name. A copy, not a borrow: a parameter
/// may hold a stream, so a reference to one cannot cross an await.
enum Named {
    Handle(Bytes),
    /// A grant token, if the interface's rule says so.
    Text(String),
    Nothing,
}

impl Named {
    fn by(first: Option<&Val>) -> Self {
        match first {
            Some(Val::Resource(handle)) => Self::Handle(handle.clone()),
            Some(Val::String(text)) => Self::Text(text.clone()),
            _ => Self::Nothing,
        }
    }
}

/// Is `(interface, function, first parameter name)` a call whose first
/// argument is a grant token? The convention across every capability: a
/// `string` parameter named `grant` in first position, on the acquisition
/// function (`open`, `open-root`).
pub type TokenCalls = Arc<dyn Fn(&str, &str, &str) -> bool + Send + Sync>;

/// The default rule: the first parameter is named `grant`.
pub fn grant_first(_iface: &str, _name: &str, first_param: &str) -> bool {
    first_param == "grant"
}
/// Given `(interface, function, token)`, the chain the call runs on (component
/// ids, outermost first; empty for the default), after whatever validation
/// and admission the kind requires.
pub type ResolveToken = Arc<dyn Fn(&str, &str, &str) -> anyhow::Result<Vec<String>> + Send + Sync>;

/// Admit a decoded call: `(interface, function, parameter names, their types,
/// values, grant)`. The grant is the token a token-carrying call presented, or the
/// one the resource a method is called on was acquired under; `None` when
/// the call names neither. Refusing fails the call before the component runs.
pub type Admit = Arc<
    dyn Fn(&str, &str, &[String], &[Type], &[Val], Option<&str>) -> anyhow::Result<()>
        + Send
        + Sync,
>;

/// Releases a served handle: a task in its chain's store that evicts it in
/// the scope of one connection and runs its guest destructor, `true` when it
/// was live there.
type Release = Arc<
    dyn Fn(Uuid, Option<u64>) -> Pin<Box<dyn Future<Output = anyhow::Result<bool>> + Send>>
        + Send
        + Sync,
>;

/// What the registry knows about a served handle: the chain whose store
/// holds it, the grant it was acquired under (a capability object carries
/// its grant: minted by a token call, or by a method on such an object), the
/// connection it was minted on (the only one it is honored on, and whose end
/// releases it), and how to release it.
#[derive(Clone)]
struct HandleEntry {
    chain: u64,
    grant: Option<String>,
    conn: Option<u64>,
    release: Release,
}

/// Every handle a daemon serves, whichever router's chain minted it: what a
/// method call resolves its object through, and what the resource-drop
/// meta-op releases through. One per daemon, shared by every router on every
/// transport: a handle is scoped to the connection that minted it, and
/// connections are numbered daemon-wide, so one registry and one drop
/// service cover them all.
#[derive(Default)]
pub struct Handles {
    entries: std::sync::Mutex<HashMap<Uuid, HandleEntry>>,
}

impl Handles {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, HandleEntry>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn get(&self, id: &Uuid) -> Option<HandleEntry> {
        self.entries().get(id).cloned()
    }

    /// The handle `handle` names, if connection `conn` holds it.
    fn held_on(&self, handle: &[u8], conn: Option<u64>) -> Option<HandleEntry> {
        let id = Uuid::from_slice_le(handle).ok()?;
        self.get(&id).filter(|entry| entry.conn == conn)
    }

    /// Forget the handles `ids`: a call gave them away.
    fn forget(&self, ids: &[Uuid]) {
        if !ids.is_empty() {
            let mut entries = self.entries();
            for id in ids {
                entries.remove(id);
            }
        }
    }

    /// Forget every handle chain `chain` minted: its store is going.
    fn forget_chain(&self, chain: u64) {
        self.entries().retain(|_, entry| entry.chain != chain);
    }

    /// Connection `conn` has ended: release every handle minted on it, the
    /// way a drop from that connection would have (evicted from its chain's
    /// table, its guest destructor run), and forget it. A client that held
    /// its handles "until the connection closes" (`nocap.wit`) holds nothing
    /// afterwards. Returns how many handles were released.
    pub async fn forget_connection(&self, conn: u64) -> usize {
        let mine: Vec<(Uuid, HandleEntry)> = {
            let mut entries = self.entries();
            let ids: Vec<Uuid> = entries
                .iter()
                .filter(|(_, entry)| entry.conn == Some(conn))
                .map(|(id, _)| *id)
                .collect();
            ids.into_iter()
                .filter_map(|id| entries.remove(&id).map(|entry| (id, entry)))
                .collect()
        };
        let mut released = 0;
        for (id, entry) in mine {
            match (entry.release)(id, Some(conn)).await {
                Ok(true) => released += 1,
                Ok(false) => {
                    tracing::debug!(%id, conn, "connection ended: handle was already gone")
                }
                Err(err) => tracing::debug!(%id, conn, ?err, "connection ended: release failed"),
            }
        }
        if released > 0 {
            tracing::debug!(conn, released, "connection ended: its handles released");
        }
        released
    }

    /// Release the handle the 16 bytes `handle` name, in the scope of
    /// connection `conn`, running its guest destructor in the owning chain's
    /// store. Returns whether a live handle was actually released: a handle
    /// that is not a UUID errors; one already gone (double-drop, never ours,
    /// or minted on another connection) is `Ok(false)`, so dropping is
    /// idempotent.
    pub async fn release(&self, handle: &[u8], conn: Option<u64>) -> anyhow::Result<bool> {
        // Little-endian, as `Held::mint` writes them.
        let bytes: [u8; 16] = handle
            .try_into()
            .context("resource handle is not 16 bytes")?;
        let id = Uuid::from_bytes_le(bytes);
        let Some(entry) = self.get(&id) else {
            tracing::debug!(%id, "resource-drop: handle already released");
            return Ok(false);
        };
        let removed = (entry.release)(id, conn).await?;
        if removed {
            self.entries().remove(&id);
            tracing::debug!(%id, "dropped shared resource");
        } else {
            tracing::debug!(%id, "resource-drop: handle not released (not this connection's)");
        }
        Ok(removed)
    }
}

/// What a [`Router`] routes: the linker its chains instantiate with, where
/// chain bytes come from, which calls carry a token, how a token names a
/// chain, and how a decoded call is admitted (if the chain does not gate its
/// own calls, as the filesystem passthrough does).
pub struct RouterSpec {
    pub linker: Linker<CapabilityState>,
    pub source: Option<ChainSource>,
    pub token_calls: TokenCalls,
    pub resolve_token: ResolveToken,
    pub admit: Option<Admit>,
}

/// Flatten a decoded value into the clause environment's dotted names, by
/// its type and exactly as [`ezcap::shape::flatten_params`] declares them
/// (`crate::wit_value` does the same for a forwarded call). What that
/// declares opaque is not bound, so a clause that names it refuses the call:
/// bound as an empty optional, a value nobody could check read as one that
/// was not sent.
///
/// Handles are not bound: they are the daemon's, and name nothing to a clause.
pub fn flatten_val(prefix: &str, ty: &Type, val: &Val, out: &mut Vec<(String, ezcap::Val)>) {
    use wrpc_wasmtime::Val as W;
    match (ty, val) {
        (Type::Record(record), W::Record(values)) => {
            for (field, (_, v)) in record.fields().zip(values) {
                let name = format!("{prefix}.{}", ezcap::shape::cel_ident(field.name));
                flatten_val(&name, &field.ty, v, out);
            }
        }
        (Type::Tuple(tuple), W::Tuple(values)) => {
            for (i, (ty, v)) in tuple.types().zip(values).enumerate() {
                flatten_val(&format!("{prefix}.{i}"), &ty, v, out);
            }
        }
        // The case is addressable, its payload is not.
        (Type::Variant(_), W::Variant(case, _)) => {
            out.push((format!("{prefix}.tag"), ezcap::Val::Str(case.clone())));
        }
        (Type::Option(option), W::Option(inner)) if is_leaf(&option.ty()) => match inner {
            None => out.push((prefix.to_string(), ezcap::Val::Opt(None))),
            Some(v) => {
                if let Some(v) = leaf(&option.ty(), v) {
                    out.push((prefix.to_string(), ezcap::Val::Opt(Some(Box::new(v)))));
                }
            }
        },
        (Type::List(list), W::List(items)) => {
            // `list<tuple<string, T>>` is a map.
            if let Type::Tuple(pair) = list.ty() {
                let mut types = pair.types();
                let (Some(key), Some(value), None) = (types.next(), types.next(), types.next())
                else {
                    return;
                };
                if !matches!(key, Type::String | Type::Char | Type::Enum(_)) || !is_leaf(&value) {
                    return;
                }
                let entry = |item: &W| {
                    let W::Tuple(kv) = item else { return None };
                    let [k, v] = kv.as_slice() else { return None };
                    let ezcap::Val::Str(k) = leaf(&key, k)? else {
                        return None;
                    };
                    Some((k, leaf(&value, v)?))
                };
                if let Some(entries) = items.iter().map(entry).collect() {
                    out.push((prefix.to_string(), ezcap::Val::Map(entries)));
                }
            } else if let Some(v) = leaf(ty, val) {
                out.push((prefix.to_string(), v));
            }
        }
        (Type::Map(map), W::Map(entries))
            if matches!(map.key(), Type::String | Type::Char | Type::Enum(_))
                && is_leaf(&map.value()) =>
        {
            let entry = |(k, v): &(W, W)| {
                let ezcap::Val::Str(k) = leaf(&map.key(), k)? else {
                    return None;
                };
                Some((k, leaf(&map.value(), v)?))
            };
            if let Some(entries) = entries.iter().map(entry).collect() {
                out.push((prefix.to_string(), ezcap::Val::Map(entries)));
            }
        }
        _ => {
            if let Some(v) = leaf(ty, val) {
                out.push((prefix.to_string(), v));
            }
        }
    }
}

/// Whether `ty` is one value in a clause: a scalar, bytes, or a list of them
/// (`ezcap`'s `Shape::is_leaf`).
fn is_leaf(ty: &Type) -> bool {
    let scalar = |ty: &Type| match ty {
        Type::List(list) => matches!(list.ty(), Type::U8),
        _ => is_scalar(ty),
    };
    match ty {
        Type::Flags(_) => true,
        Type::List(list) => scalar(ty) || scalar(&list.ty()),
        _ => is_scalar(ty),
    }
}

fn is_scalar(ty: &Type) -> bool {
    matches!(
        ty,
        Type::Bool
            | Type::S8
            | Type::U8
            | Type::S16
            | Type::U16
            | Type::S32
            | Type::U32
            | Type::S64
            | Type::U64
            | Type::Float32
            | Type::Float64
            | Type::Char
            | Type::String
            | Type::Enum(_)
    )
}

/// The value of a type [`is_leaf`] says is one; `None` for any other.
fn leaf(ty: &Type, val: &Val) -> Option<ezcap::Val> {
    use wrpc_wasmtime::Val as W;
    Some(match (ty, val) {
        (_, W::Bool(b)) => ezcap::Val::Bool(*b),
        (_, W::S8(n)) => ezcap::Val::Int(i64::from(*n)),
        (_, W::U8(n)) => ezcap::Val::Int(i64::from(*n)),
        (_, W::S16(n)) => ezcap::Val::Int(i64::from(*n)),
        (_, W::U16(n)) => ezcap::Val::Int(i64::from(*n)),
        (_, W::S32(n)) => ezcap::Val::Int(i64::from(*n)),
        (_, W::U32(n)) => ezcap::Val::Int(i64::from(*n)),
        (_, W::S64(n)) => ezcap::Val::Int(*n),
        (_, W::U64(n)) => ezcap::Val::uint(*n),
        (_, W::Float32(f)) => ezcap::Val::Double(f64::from(*f)),
        (_, W::Float64(f)) => ezcap::Val::Double(*f),
        (_, W::Char(c)) => ezcap::Val::Str(c.to_string()),
        (_, W::String(s)) => ezcap::Val::Str(s.clone()),
        (_, W::Enum(name)) => ezcap::Val::Str(name.clone()),
        (_, W::Flags(names)) => {
            ezcap::Val::List(names.iter().cloned().map(ezcap::Val::Str).collect())
        }
        (Type::List(list), W::List(items)) if matches!(list.ty(), Type::U8) => ezcap::Val::Bytes(
            items
                .iter()
                .map(|i| if let W::U8(b) = i { Some(*b) } else { None })
                .collect::<Option<_>>()?,
        ),
        (Type::List(list), W::List(items)) if is_leaf(ty) => ezcap::Val::List(
            items
                .iter()
                .map(|i| leaf(&list.ty(), i))
                .collect::<Option<_>>()?,
        ),
        _ => return None,
    })
}

/// The chains one served interface set fronts, each in its own store. Calls
/// are routed here by their first argument: a method to the chain that
/// minted its handle (a registry from handle to chain, fed by what each store
/// mints), a token-carrying call to the chain the grant names (composed and
/// instantiated on first use, outside every store's lock), anything else to
/// the default chain when there is one. A chain lives while a live grant
/// names it: each grant mounted on it is watched, and when the last is
/// revoked or expires the chain is dropped.
pub struct Router {
    engine: Engine,
    spec: RouterSpec,
    /// A fresh store state for the chain keyed by the argument.
    state: Box<dyn Fn(&str) -> anyhow::Result<CapabilityState> + Send + Sync>,
    grants: Arc<std::sync::Mutex<GrantStore>>,
    chains: std::sync::RwLock<Vec<Arc<Chain>>>,
    /// The daemon's handle registry: every handle this router's chains mint
    /// is recorded there, and a method call resolves its object through it.
    handles: Arc<Handles>,
    /// Serializes chain creation, so two first mounts of one chain build it once.
    building: Mutex<()>,
    /// The default chain's component, so a retired default chain can be
    /// built again (see [`Router::retire`]).
    default: std::sync::Mutex<Option<Component>>,
}

impl Router {
    /// A router whose chains' stores see `grants` through the gate and the
    /// daemon's natives through `raw`. Their WASI context is bare: file
    /// authority enters only through the raw `jail.open(grant)`.
    pub fn new(
        spec: RouterSpec,
        grants: Arc<std::sync::Mutex<GrantStore>>,
        raw: Arc<crate::raw::Raw>,
        handles: Arc<Handles>,
    ) -> anyhow::Result<Arc<Self>> {
        let engine = spec.linker.engine().clone();
        let state = {
            Box::new(move |key: &str| {
                Ok(CapabilityState {
                    table: ResourceTable::new(),
                    wasi: WasiCtxBuilder::new().build(),
                    held: Held::new(max_fs_handles()),
                    raw: Arc::clone(&raw),
                    chain: key
                        .split(',')
                        .filter(|id| !id.is_empty())
                        .map(str::to_string)
                        .collect(),
                    limits: store_limits(),
                })
            })
        };
        Ok(Arc::new(Self {
            engine,
            spec,
            state,
            grants,
            chains: std::sync::RwLock::new(Vec::new()),
            handles,
            building: Mutex::new(()),
            default: std::sync::Mutex::new(None),
        }))
    }

    /// The engine this router's chains compile for.
    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    fn chain_by_id(&self, id: u64) -> Option<Arc<Chain>> {
        self.chains
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|c| c.id == id)
            .cloned()
    }

    fn chain_by_key(&self, key: &str) -> Option<Arc<Chain>> {
        self.chains
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|c| c.key == key)
            .cloned()
    }

    /// Instantiate `component` into a fresh store and register it as a chain;
    /// an empty `key` makes it the default.
    async fn add_chain(&self, key: String, component: &Component) -> anyhow::Result<Arc<Chain>> {
        let ty = component.component_type();
        let mut store = Store::new(&self.engine, (self.state)(&key)?);
        store.limiter(|state| &mut state.limits);
        let instance = self
            .spec
            .linker
            .instantiate_pre(component)
            .map_err(anyhow::Error::from)?
            .instantiate_async(&mut store)
            .await
            .map_err(anyhow::Error::from)?;
        let mut funcs = HashMap::new();
        for (iface, types::ComponentExtern { ty: item, .. }) in ty.exports(&self.engine) {
            let types::ComponentItem::ComponentInstance(inst_ty) = item else {
                continue;
            };
            let Some(iface_idx) = instance.get_export_index(&mut store, None, iface) else {
                continue;
            };
            for (name, types::ComponentExtern { ty: fitem, .. }) in inst_ty.exports(&self.engine) {
                let Some(idx) = instance.get_export_index(&mut store, Some(&iface_idx), name)
                else {
                    continue;
                };
                if let types::ComponentItem::ComponentFunc(_) = fitem {
                    if let Some(func) = instance.get_func(&mut store, idx) {
                        funcs.insert((Box::from(iface), Box::from(name)), func);
                    }
                }
            }
        }
        if key.is_empty() {
            *self.default.lock().unwrap_or_else(|e| e.into_inner()) = Some(component.clone());
        }
        let ended = CancellationToken::new();
        let jobs = spawn_driver(store, ended.clone());
        let release: Release = {
            let jobs = jobs.clone();
            Arc::new(move |id, conn| {
                let jobs = jobs.clone();
                Box::pin(async move {
                    let (reply, outcome) = tokio::sync::oneshot::channel();
                    jobs.send(Job::Drop(DropJob { id, conn, reply }))
                        .map_err(|_| anyhow::anyhow!("the chain's store is gone"))?;
                    outcome
                        .await
                        .map_err(|_| anyhow::anyhow!("the drop task did not report"))?
                })
            })
        };
        let chain = Arc::new(Chain {
            id: CHAIN_IDS.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            key,
            jobs,
            ended,
            funcs,
            grants: std::sync::Mutex::new(HashSet::new()),
            release,
        });
        let mut chains = self.chains.write().unwrap_or_else(|e| e.into_inner());
        chains.push(Arc::clone(&chain));
        Ok(chain)
    }

    /// Count `token` among `chain`'s live grants and watch for its end. Checks
    /// under the chains lock that the chain is still registered, so a mount
    /// cannot land on a chain a concurrent release just dropped: when it did,
    /// the caller mounts again.
    fn track(self: &Arc<Self>, chain: &Arc<Chain>, token: &str) -> bool {
        if chain.key.is_empty() {
            return true;
        }
        let Some(revocation) = self
            .grants
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .revocation(token)
        else {
            // Not a live grant: the gate refuses the call, nothing to watch.
            return true;
        };
        let chains = self.chains.read().unwrap_or_else(|e| e.into_inner());
        if !chains.iter().any(|c| c.id == chain.id) {
            return false;
        }
        let fresh = chain
            .grants
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(token.to_string());
        drop(chains);
        if fresh {
            let router = Arc::downgrade(self);
            let chain_id = chain.id;
            let token = token.to_string();
            tokio::spawn(async move {
                revocation.cancelled().await;
                if let Some(router) = router.upgrade() {
                    router.release(chain_id, &token);
                }
            });
        }
        true
    }

    /// A grant mounted on chain `chain_id` has ended. When it was the last, the
    /// chain goes: out of the registry, its handles forgotten, its store dropped
    /// once no call still holds it. Its descriptors all belonged to grants that
    /// are gone, so nothing live is lost.
    fn release(&self, chain_id: u64, token: &str) {
        let mut chains = self.chains.write().unwrap_or_else(|e| e.into_inner());
        let Some(pos) = chains.iter().position(|c| c.id == chain_id) else {
            return;
        };
        let remaining = {
            let mut grants = chains[pos].grants.lock().unwrap_or_else(|e| e.into_inner());
            grants.remove(token);
            grants.len()
        };
        if remaining > 0 || chains[pos].key.is_empty() {
            return;
        }
        let chain = chains.remove(pos);
        self.handles.forget_chain(chain_id);
        tracing::info!(chain = %chain.key, "chain dropped: no live grant names it");
    }

    /// The chain keyed `key`, unless its store's driver has ended (a trap
    /// failed the whole store): such a chain is retired here, so the caller
    /// builds a fresh one.
    fn live_chain_by_key(&self, key: &str) -> Option<Arc<Chain>> {
        let chain = self.chain_by_key(key)?;
        if chain.jobs.is_closed() {
            self.retire(chain.id);
            return None;
        }
        Some(chain)
    }

    /// Chain `chain_id`'s store can no longer run calls (its guest trapped, or
    /// its driver ended): take it out of the registry, with its handles, so
    /// the next call that names it builds a fresh one. The default chain too:
    /// it is built again from its component. Idempotent; the store itself
    /// goes once the calls still holding it end.
    fn retire(&self, chain_id: u64) {
        let mut chains = self.chains.write().unwrap_or_else(|e| e.into_inner());
        let Some(pos) = chains.iter().position(|c| c.id == chain_id) else {
            return;
        };
        let chain = chains.remove(pos);
        self.handles.forget_chain(chain_id);
        tracing::warn!(chain = %chain.key, "chain retired: its store can no longer run calls");
    }

    /// The chain for `via` (outermost first): the default when empty, an
    /// existing one by key, else composed through the source, compiled and
    /// instantiated, all without holding any chain's store.
    async fn chain_for(&self, via: Vec<String>) -> anyhow::Result<Arc<Chain>> {
        let key = via.join(",");
        if let Some(chain) = self.live_chain_by_key(&key) {
            return Ok(chain);
        }
        let default = if key.is_empty() {
            Some(
                self.default
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()
                    .context("nothing provides this call: the grant names no chain")?,
            )
        } else {
            None
        };
        let _building = self.building.lock().await;
        if let Some(chain) = self.live_chain_by_key(&key) {
            return Ok(chain);
        }
        // A default chain that was retired: built again from its component.
        if let Some(component) = default {
            let chain = self
                .add_chain(key, &component)
                .await
                .context("instantiate the default chain again")?;
            tracing::info!("default chain instantiated again");
            return Ok(chain);
        }
        let Some(source) = &self.spec.source else {
            anyhow::bail!("the grant names a chain [{key}] but this serving has no chain source");
        };
        let bytes = source(via)
            .await
            .with_context(|| format!("compose chain [{key}]"))?;
        let engine = self.engine.clone();
        let component = tokio::task::spawn_blocking(move || Component::new(&engine, &bytes))
            .await
            .context("compile chain")?
            .map_err(anyhow::Error::from)
            .context("compile the chain's component")?;
        let chain = self
            .add_chain(key.clone(), &component)
            .await
            .context("instantiate the chain")?;
        tracing::info!(chain = %key, "chain instantiated");
        Ok(chain)
    }

    /// The chain a call runs on and the grant it runs under, by what its
    /// first argument names: a handle names the chain that minted it, and that chain the
    /// grant it was acquired with; a token names the grant, whose chain the
    /// spec resolves.
    async fn route(
        self: &Arc<Self>,
        sig: &Signature,
        named: &Named,
        conn: Option<u64>,
    ) -> anyhow::Result<(Arc<Chain>, Option<String>)> {
        let first_param = sig.param_names.first().map_or("", String::as_str);
        match named {
            Named::Handle(handle) => {
                let entry = self
                    .handles
                    .held_on(handle, conn)
                    .context("unknown resource handle")?;
                let chain = self
                    .chain_by_id(entry.chain)
                    .context("the handle was not minted by a chain of this interface")?;
                Ok((chain, entry.grant))
            }
            Named::Text(token) if (self.spec.token_calls)(&sig.iface, &sig.name, first_param) => {
                let via = (self.spec.resolve_token)(&sig.iface, &sig.name, token)
                    .context("resolve the grant")?;
                loop {
                    let chain = self
                        .chain_for(via.clone())
                        .await
                        .context("mount the grant's chain")?;
                    if self.track(&chain, token) {
                        return Ok((chain, Some(token.clone())));
                    }
                }
            }
            _ => Ok((
                self.chain_for(Vec::new())
                    .await
                    .context("nothing provides this call")?,
                None,
            )),
        }
    }

    /// Route, admit and run one decoded call. Returns its results, and what
    /// fires if their store goes before they are sent (see [`Chain::ended`]).
    async fn call(
        self: &Arc<Self>,
        sig: &Signature,
        mut params: Vec<Val>,
        conn: Option<u64>,
    ) -> anyhow::Result<(Vec<Val>, CancellationToken)> {
        let named = Named::by(params.first());
        let (mut chain, grant) = self
            .route(sig, &named, conn)
            .await
            .context("route the call")?;
        // Admitted once, here: a refused call never touches a store, and one
        // routed again below is not counted twice.
        if let Some(admit) = &self.spec.admit {
            admit(
                &sig.iface,
                &sig.name,
                &sig.param_names,
                &sig.params,
                &params,
                grant.as_deref(),
            )
            .context("admit the call")?;
        }
        // Twice at most: a chain whose store failed between routing and
        // queueing refuses the job, and hands it back; the call is routed
        // again, to the fresh chain that replaces it.
        for attempt in 0..2 {
            if attempt > 0 {
                (chain, _) = self
                    .route(sig, &named, conn)
                    .await
                    .context("route the call again")?;
            }
            let (reply, outcome) = oneshot::channel();
            let job = CallJob {
                router: Arc::clone(self),
                chain_id: chain.id,
                func: chain
                    .func(&sig.iface, &sig.name)
                    .context("find the chain's function")?,
                params,
                conn,
                grant: grant.clone(),
                reply,
            };
            let ended = chain.ended.clone();
            match chain.jobs.send(Job::Call(Box::new(job))) {
                Ok(()) => {
                    // The chain is not held while the guest runs: its last
                    // grant's end is to end the call too.
                    drop(chain);
                    let results = outcome
                        .await
                        .context("the chain's store ended during the call")?
                        .context("run the call")?;
                    return Ok((results, ended));
                }
                Err(refused) => {
                    self.retire(chain.id);
                    let Job::Call(job) = refused.0 else {
                        anyhow::bail!("the chain's store is gone");
                    };
                    params = job.params;
                }
            }
        }
        anyhow::bail!("the chain's store is gone")
    }

    /// Record which chain minted `ids`, under which grant, and on which
    /// connection.
    fn minted(&self, chain: u64, grant: Option<&str>, conn: Option<u64>, ids: &[Uuid]) {
        if ids.is_empty() {
            return;
        }
        let Some(owner) = self.chain_by_id(chain) else {
            return;
        };
        let mut handles = self.handles.entries();
        for id in ids {
            handles.insert(
                *id,
                HandleEntry {
                    chain,
                    grant: grant.map(str::to_string),
                    conn,
                    release: Arc::clone(&owner.release),
                },
            );
        }
    }

    /// Release `ids`, minted by a call whose results reach nobody.
    fn discard(&self, chain: u64, conn: Option<u64>, ids: Vec<Uuid>) {
        self.handles.forget(&ids);
        let Some(owner) = self.chain_by_id(chain) else {
            return;
        };
        for id in ids {
            // On a task of its own: this runs inside the store, which a drop
            // has to step out of.
            tokio::spawn((owner.release)(id, conn));
        }
    }

    /// Whether `head`, the first argument of a call to `sig`, is one this
    /// router answers for: a handle one of its chains minted, or a grant for
    /// exactly this interface.
    fn answers_for(&self, sig: &Signature, head: &[u8], conn: Option<u64>) -> bool {
        match sig.params.first() {
            Some(Type::Own(_) | Type::Borrow(_)) => self
                .handles
                .held_on(head, conn)
                .is_some_and(|entry| self.chain_by_id(entry.chain).is_some()),
            Some(Type::String) => core::str::from_utf8(head).is_ok_and(|token| {
                let grants = self.grants.lock().unwrap_or_else(|e| e.into_inner());
                matches!(
                    grants.kind_of(token),
                    Some(crate::broker::CapabilityKind::Component(c)) if *c.provides == *sig.iface
                )
            }),
            _ => false,
        }
    }
}

// ==============================================================================
// What is served, and one call of it
// ==============================================================================
//
// On the wire an interface's version is its compatible part alone: a call to
// `thing@1.2.0` and one to `thing@1.4.0` both name `thing@1`. Two components
// may provide the two, each to its own grants, so a name finds every function
// served under it, and where there are several the call's first argument (a
// grant for one exact interface, or a handle one of them minted) picks. That
// argument has to be read before the others can be decoded: their types are
// what it decides.

/// One function served, and the router its calls go through.
#[derive(Clone)]
struct Served {
    router: Arc<Router>,
    sig: Arc<Signature>,
}

/// Every function components serve, by the names a call carries, with the
/// one operation on handles that is the daemon's own ([`RESOURCES_INSTANCE`]).
/// Cloning shares it: what is added is served at once, on every transport.
#[derive(Clone)]
pub struct Routers {
    served: Arc<std::sync::RwLock<HashMap<(String, String), Vec<Served>>>>,
    handles: Arc<Handles>,
    names: Names,
}

/// Who answers to an interface's name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Owner {
    Component,
    Application,
}

/// The interfaces the daemon answers for others, each by whoever brought it
/// first, for as long as the daemon runs: a component added later does not
/// take over an application's interface, nor an application a component's.
#[derive(Clone, Default)]
pub struct Names(Arc<std::sync::Mutex<HashMap<String, Owner>>>);

impl Names {
    /// Take `interface` for `owner`; whether it is `owner`'s. Taken by the
    /// name a call carries, which two versions of an interface may share.
    pub fn claim(&self, interface: &str, owner: Owner) -> bool {
        // The daemon's own package is never an application's, whether or
        // not this daemon serves that interface of it.
        if owner == Owner::Application && crate::components::is_native_interface(interface) {
            return false;
        }
        let mut names = self.0.lock().unwrap_or_else(|e| e.into_inner());
        *names
            .entry(canonical_instance(interface).into_owned())
            .or_insert(owner)
            == owner
    }
}

/// A call being answered.
pub type Answer = Pin<Box<dyn Future<Output = Result<(), ServeError>> + Send>>;

impl Routers {
    pub fn new(handles: Arc<Handles>) -> Self {
        Self {
            served: Arc::default(),
            handles,
            names: Names::default(),
        }
    }

    /// The registry the served handles are in.
    pub fn handles(&self) -> &Arc<Handles> {
        &self.handles
    }

    /// Whose each interface is.
    pub fn names(&self) -> &Names {
        &self.names
    }

    /// Serve the functions `ty` exports (only those of the interface `only`,
    /// when named) through `router`. `ty` may be any component exporting
    /// them; every chain must export the same surface (checked when
    /// composed). What the router already serves is left as it is, and an
    /// interface an application serves is left to it.
    pub fn serve(&self, router: &Arc<Router>, ty: &types::Component, only: Option<&str>) {
        let engine = router.engine();
        // The resources the host gives the component. An interface that
        // `use`s one exports it again under the same identity, so what a
        // component makes itself is told apart by not being among these.
        let mut hosts = Vec::new();
        for (_, types::ComponentExtern { ty, .. }) in ty.imports(engine) {
            collect_resources(engine, &ty, &mut hosts);
        }
        for (iface, types::ComponentExtern { ty: item, .. }) in ty.exports(engine) {
            let types::ComponentItem::ComponentInstance(inst) = item else {
                continue;
            };
            if only.is_some_and(|only| only != iface) {
                continue;
            }
            if !self.names.claim(iface, Owner::Component) {
                tracing::warn!(%iface, "a component's interface is not served: an application serves it");
                continue;
            }
            for (name, types::ComponentExtern { ty: item, .. }) in inst.exports(engine) {
                let types::ComponentItem::ComponentFunc(func) = item else {
                    continue;
                };
                let sig = Signature {
                    iface: Box::from(iface),
                    name: Box::from(name),
                    param_names: func.params().map(|(n, _)| n.to_string()).collect(),
                    params: func.params().map(|(_, t)| t).collect(),
                    results: func.results().collect(),
                };
                if sig
                    .params
                    .iter()
                    .chain(sig.results.iter())
                    .any(|ty| names_resource_of(ty, &hosts))
                {
                    tracing::debug!(%iface, func = %name, "not served: it takes or returns a host resource");
                    continue;
                }
                let key = (
                    canonical_instance(iface).into_owned(),
                    rpc_func_name(name).to_string(),
                );
                let mut served = self.served.write().unwrap_or_else(|e| e.into_inner());
                let under = served.entry(key).or_default();
                if !under
                    .iter()
                    .any(|s| Arc::ptr_eq(&s.router, router) && s.sig.iface == sig.iface)
                {
                    under.push(Served {
                        router: Arc::clone(router),
                        sig: Arc::new(sig),
                    });
                }
            }
        }
    }

    /// Answer `call` of `instance#func`, from connection `conn`, or give it
    /// back when no component serves it.
    pub fn answer(
        &self,
        conn: Option<u64>,
        instance: &str,
        func: &str,
        call: Invocation,
    ) -> Result<Answer, Invocation> {
        if instance == RESOURCES_INSTANCE && func == "drop" {
            return Ok(Box::pin(release_handle(
                Arc::clone(&self.handles),
                conn,
                call,
            )));
        }
        let candidates = {
            let served = self.served.read().unwrap_or_else(|e| e.into_inner());
            served
                .get(&(instance.to_string(), func.to_string()))
                .cloned()
        };
        match candidates {
            Some(candidates) => Ok(Box::pin(serve_call(candidates, conn, call))),
            None => Err(call),
        }
    }
}

/// The transport's half of one call (see the module's docs).
async fn serve_call(
    candidates: Vec<Served>,
    conn: Option<u64>,
    call: Invocation,
) -> Result<(), ServeError> {
    let (called, store) = oneshot::channel::<CancellationToken>();
    // Fires when this future is done or dropped, which is when the caller is
    // done or gone: the guest's readers of its streams must hear of it, or a
    // shell with nothing to say outlives whoever opened it.
    let over = CancellationToken::new();
    let _over = over.clone().drop_guard();
    let codec = Codec {
        enc: ReplyEncoder::default(),
        dec: RoutedDecoder {
            candidates,
            conn,
            picked: None,
        },
    };
    let served = call.serve_with(
        codec,
        move |(served, params): (Served, Vec<Val>)| async move {
            let params = params
                .into_iter()
                .map(|param| ending_with(param, &over))
                .collect();
            let (results, ended) = served
                .router
                .call(&served.sig, params, conn)
                .await
                .map_err(io::Error::other)?;
            let _ = called.send(ended);
            Ok(Reply {
                tys: Arc::clone(&served.sig.results),
                vals: results,
            })
        },
    );
    let store_ended = async {
        match store.await {
            Ok(ended) => ended.cancelled().await,
            // Refused or failed: `served` says so.
            Err(_) => core::future::pending().await,
        }
    };
    tokio::select! {
        // First, so a stream its store cut short is never taken for a whole one.
        biased;
        () = store_ended => Err(ServeError::Response(io::Error::new(
            io::ErrorKind::BrokenPipe,
            "the component's store ended while its reply was being sent",
        ))),
        served = served => served,
    }
}

/// `val`, every stream in it ending once `over` fires ([`until_over`]).
///
/// TODO: a `future` cut short still leaves its reader waiting, until the
/// store ends. It has no end but a value, and failing it would trap the store
/// under every other call on the grant. No interface shipped here takes one.
fn ending_with(val: Val, over: &CancellationToken) -> Val {
    let each = |vals: Vec<Val>| -> Vec<Val> {
        vals.into_iter().map(|val| ending_with(val, over)).collect()
    };
    let boxed = |val: Option<Box<Val>>| val.map(|val| Box::new(ending_with(*val, over)));
    match val {
        Val::List(vals) => Val::List(each(vals)),
        Val::FixedLengthList(vals) => Val::FixedLengthList(each(vals)),
        Val::Tuple(vals) => Val::Tuple(each(vals)),
        Val::Map(entries) => Val::Map(
            entries
                .into_iter()
                .map(|(key, val)| (ending_with(key, over), ending_with(val, over)))
                .collect(),
        ),
        Val::Record(fields) => Val::Record(
            fields
                .into_iter()
                .map(|(name, val)| (name, ending_with(val, over)))
                .collect(),
        ),
        Val::Variant(case, val) => Val::Variant(case, boxed(val)),
        Val::Option(val) => Val::Option(boxed(val)),
        Val::Result(Ok(val)) => Val::Result(Ok(boxed(val))),
        Val::Result(Err(val)) => Val::Result(Err(boxed(val))),
        Val::Stream(items) => {
            let nested = over.clone();
            let items = items.map(move |chunk| {
                chunk
                    .into_iter()
                    .map(|val| ending_with(val, &nested))
                    .collect()
            });
            Val::Stream(Box::pin(until_over(items, over.clone())))
        }
        flat => flat,
    }
}

/// The longest first argument a call is picked by: a grant token or a handle.
const MAX_HEAD: usize = 1024;

/// Decodes a call's parameters, first finding which function they are for
/// where several share the call's name.
struct RoutedDecoder {
    candidates: Vec<Served>,
    conn: Option<u64>,
    picked: Option<(Served, TupleDecoder)>,
}

impl RoutedDecoder {
    /// The function called and its decoder, or `None` while the first
    /// argument has not all arrived.
    fn pick(&mut self, src: &[u8]) -> io::Result<Option<&mut (Served, TupleDecoder)>> {
        if self.picked.is_none() {
            let served = match &self.candidates[..] {
                [only] => only.clone(),
                many => {
                    let Some(head) = first_field(src)? else {
                        return Ok(None);
                    };
                    many.iter()
                        .find(|s| s.router.answers_for(&s.sig, head, self.conn))
                        .cloned()
                        .ok_or_else(|| {
                            io::Error::new(
                                io::ErrorKind::PermissionDenied,
                                "no live grant or handle for any version of this interface",
                            )
                        })?
                }
            };
            let dec = TupleDecoder::new(Arc::clone(&served.sig.params));
            self.picked = Some((served, dec));
        }
        Ok(self.picked.as_mut())
    }
}

/// The bytes of the length-prefixed value at the head of `src`, once they
/// are all there.
fn first_field(src: &[u8]) -> io::Result<Option<&[u8]>> {
    let too_long = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "the first argument is neither a grant nor a handle",
        )
    };
    let mut len = 0usize;
    for (i, byte) in src.iter().enumerate() {
        // Two bytes of LEB128 hold more than `MAX_HEAD`.
        if i == 2 {
            return Err(too_long());
        }
        len |= usize::from(byte & 0x7f) << (7 * i);
        if byte & 0x80 == 0 {
            if len > MAX_HEAD {
                return Err(too_long());
            }
            return Ok(src.get(i + 1..i + 1 + len));
        }
    }
    Ok(None)
}

impl Decoder for RoutedDecoder {
    type Item = (Served, Vec<Val>);
    type Error = io::Error;

    fn decode(&mut self, src: &mut BytesMut) -> io::Result<Option<Self::Item>> {
        let Some((served, dec)) = self.pick(src)? else {
            return Ok(None);
        };
        Ok(dec.decode(src)?.map(|vals| (served.clone(), vals)))
    }

    fn decode_eof(&mut self, src: &mut BytesMut) -> io::Result<Option<Self::Item>> {
        let Some((served, dec)) = self.pick(src)? else {
            return Ok(None);
        };
        Ok(dec.decode_eof(src)?.map(|vals| (served.clone(), vals)))
    }
}

impl Receive for RoutedDecoder {
    fn poll_receive(
        &mut self,
        cx: &mut Context<'_>,
        path: &[usize],
        src: &mut BytesMut,
    ) -> Poll<Result<(), ReceiveError>> {
        match &mut self.picked {
            Some((_, dec)) => dec.poll_receive(cx, path, src),
            None => Poll::Ready(Err(ReceiveError::UnknownPath)),
        }
    }

    fn is_complete(&self) -> bool {
        self.picked
            .as_ref()
            .is_none_or(|(_, dec)| dec.is_complete())
    }
}

/// A call's results with their types, which are only known once it is.
struct Reply {
    tys: Arc<[Type]>,
    vals: Vec<Val>,
}

#[derive(Default)]
struct ReplyEncoder(Option<TupleEncoder>);

impl Encoder<Reply> for ReplyEncoder {
    type Error = io::Error;

    fn encode(&mut self, Reply { tys, vals }: Reply, dst: &mut BytesMut) -> io::Result<()> {
        self.0.insert(TupleEncoder::new(tys)).encode(vals, dst)
    }
}

impl Transmit for ReplyEncoder {
    fn poll_transmit(
        &mut self,
        cx: &mut Context<'_>,
        path: &mut Vec<usize>,
        dst: &mut BytesMut,
    ) -> Poll<io::Result<()>> {
        match &mut self.0 {
            Some(enc) => enc.poll_transmit(cx, path, dst),
            None => Poll::Ready(Ok(())),
        }
    }

    fn is_complete(&self) -> bool {
        self.0.as_ref().is_none_or(Transmit::is_complete)
    }
}

/// The name a function has on the wire: its export's, without its kind.
fn rpc_func_name(name: &str) -> &str {
    ["[constructor]", "[static]", "[method]"]
        .iter()
        .find_map(|kind| name.strip_prefix(kind))
        .unwrap_or(name)
}

/// Every resource type in `item`, however deep.
fn collect_resources(engine: &Engine, item: &types::ComponentItem, out: &mut Vec<ResourceType>) {
    match item {
        types::ComponentItem::Component(ty) => {
            for (_, types::ComponentExtern { ty, .. }) in ty.exports(engine) {
                collect_resources(engine, &ty, out);
            }
        }
        types::ComponentItem::ComponentInstance(ty) => {
            for (_, types::ComponentExtern { ty, .. }) in ty.exports(engine) {
                collect_resources(engine, &ty, out);
            }
        }
        types::ComponentItem::Resource(ty) => out.push(*ty),
        _ => {}
    }
}

/// Whether a value of type `ty` may hold a handle to one of `resources`.
fn names_resource_of(ty: &Type, resources: &[ResourceType]) -> bool {
    let within = |ty: Type| names_resource_of(&ty, resources);
    match ty {
        Type::Own(r) | Type::Borrow(r) => resources.contains(r),
        Type::List(t) => within(t.ty()),
        Type::FixedLengthList(t) => within(t.ty()),
        Type::Map(t) => within(t.key()) || within(t.value()),
        Type::Record(t) => t.fields().any(|f| within(f.ty)),
        Type::Tuple(t) => t.types().any(within),
        Type::Variant(t) => t.cases().filter_map(|c| c.ty).any(within),
        Type::Option(t) => within(t.ty()),
        Type::Result(t) => t.ok().into_iter().chain(t.err()).any(within),
        Type::Future(t) => t.ty().is_some_and(within),
        Type::Stream(t) => t.ty().is_some_and(within),
        _ => false,
    }
}

/// A linker for a capability store: WASI, the raw host layer every shipped
/// component imports, and the filesystem passthrough's own `gate`.
pub fn capability_linker(engine: &Engine) -> anyhow::Result<Linker<CapabilityState>> {
    let mut linker = Linker::<CapabilityState>::new(engine);
    wasmtime_wasi::p2::add_to_linker_async(&mut linker)
        .map_err(anyhow::Error::from)
        .context("link WASI")?;
    crate::raw::link(&mut linker).context("link the raw host layer")?;
    Ok(linker)
}

/// Serve a shipped capability component on `routers`: `component_bytes` is
/// the default chain, linked with WASI and the raw host layer (`raw`) and
/// instantiated once. Its acquisition function (`open`, or the passthrough's
/// `open-root`) takes the grant token once; the object it returns is the
/// capability, and the component gates every operation itself through the raw
/// layer. No chain's store has preopens: file authority enters only through
/// the raw `jail.open(grant)`.
///
/// A grant provided through a chain (`via`, chosen at consent) is acquired on
/// that chain instead: `chains` composes it in front of the default, and it is
/// instantiated into its own store the first time a grant names it (see
/// [`Router`]).
pub async fn serve_capability(
    routers: &Routers,
    component_bytes: &[u8],
    grants: Arc<std::sync::Mutex<GrantStore>>,
    chains: Option<ChainSource>,
    raw: Arc<crate::raw::Raw>,
) -> anyhow::Result<()> {
    let engine = engine().context("configure the engine")?;
    let component = Component::new(&engine, component_bytes)
        .map_err(anyhow::Error::from)
        .context("compile component")?;
    let spec = RouterSpec {
        linker: capability_linker(&engine).context("link the host layers")?,
        source: chains,
        token_calls: Arc::new(grant_first),
        // The component validates the token itself; resolving is just
        // reading the grant's chain.
        resolve_token: {
            let grants = Arc::clone(&grants);
            Arc::new(move |_, _, token| {
                Ok(grants
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .via_of(token))
            })
        },
        // The component admits each operation itself, through the gate.
        admit: None,
    };
    let router = Router::new(spec, grants, raw, Arc::clone(&routers.handles))
        .context("create the capability's router")?;
    router
        .add_chain(String::new(), &component)
        .await
        .context("instantiate the default chain")?;
    routers.serve(&router, &component.component_type(), None);
    Ok(())
}

/// A router for a novel interface a store component provides. Its chains are
/// compositions of store components alone (no native base): the grant's
/// `via`, or the `provider` the requester suggested. Every function's first
/// argument is the grant token: it must be a live `component` grant for this
/// interface, and the call is admitted by name against the grant's scope.
pub fn component_router(
    interface: &str,
    components: Arc<ComponentStore>,
    grants: Arc<std::sync::Mutex<GrantStore>>,
    raw: Arc<crate::raw::Raw>,
    handles: Arc<Handles>,
) -> anyhow::Result<Arc<Router>> {
    let engine = engine()?;
    // A component may build on the daemon's own capabilities: its imports of
    // them are satisfied by composing the shipped components in (see
    // `ComponentStore::provide_imports`), whose own imports are the raw host
    // layer linked here, each call running under the grant its token resolves
    // to (the component grant's delegated grant of that kind).
    let linker = capability_linker(&engine)?;
    let provides = interface.to_string();
    let defaults = Arc::clone(&components);
    let source: ChainSource = {
        let provides = provides.clone();
        Arc::new(move |via: Vec<String>| {
            let components = Arc::clone(&components);
            let provides = provides.clone();
            Box::pin(async move {
                tokio::task::spawn_blocking(move || {
                    let mut parts = Vec::new();
                    for hash in via.iter().rev() {
                        parts.push(
                            components
                                .get(hash)
                                .with_context(|| format!("chain component {hash}"))?,
                        );
                    }
                    let bytes = if parts.len() == 1 {
                        parts.remove(0)
                    } else {
                        crate::components::compose(&parts)?
                    };
                    let bytes = components.provide_imports(bytes)?;
                    let info = crate::components::validate(&bytes)?;
                    anyhow::ensure!(
                        info.exports.contains(&provides),
                        "the chain must export {provides}; it exports {:?}",
                        info.exports
                    );
                    Ok(bytes)
                })
                .await
                .context("compose chain")?
            })
        })
    };
    let spec = RouterSpec {
        linker,
        source: Some(source),
        token_calls: Arc::new(grant_first),
        resolve_token: {
            let grants = Arc::clone(&grants);
            let provides = provides.clone();
            Arc::new(move |_iface, _name, token| {
                let g = grants.lock().unwrap_or_else(|e| e.into_inner());
                g.validate(token, |k| {
                    matches!(k, crate::broker::CapabilityKind::Component(c) if c.provides == provides)
                })
                .map_err(|d| anyhow::anyhow!("{provides} denied: {d:?}"))?;
                let via = g.via_of(token);
                if !via.is_empty() {
                    return Ok(via);
                }
                // Neither `via` nor `provider`: the daemon's default provider
                // of the interface (a component it ships, such as annotate),
                // resolved now rather than pinned in the grant, so the grant
                // follows an upgrade of the shipped component.
                match g.kind_of(token) {
                    Some(crate::broker::CapabilityKind::Component(c)) => c
                        .provider
                        .or_else(|| defaults.default_provider(&provides))
                        .map(|p| vec![p])
                        .context("the grant names no component to provide it"),
                    _ => anyhow::bail!("not a component grant"),
                }
            })
        },
        // Admitted against the decoded call: the method and every argument
        // after the token, flattened the way the interface's environment
        // declares them.
        admit: Some({
            let grants = Arc::clone(&grants);
            let provides = provides.clone();
            Arc::new(move |_iface, name, names, types, vals, grant| {
                // The token a call presented, or the grant the object it is
                // called on was acquired under.
                let Some(token) = grant else {
                    anyhow::bail!("{provides}: no grant for this call");
                };
                // The environment names a method bare (`rename`), the way
                // `ezcap::shape::method_name` does; the export is
                // `[method]index.rename`. A clause on `call.method` sees the
                // former.
                let method = if name.starts_with("[constructor]") {
                    "constructor"
                } else {
                    rpc_func_name(name).rsplit('.').next().unwrap_or(name)
                };
                let mut call = crate::broker::AdmitCall::new(method);
                for ((n, ty), v) in names.iter().zip(types).zip(vals).skip(1) {
                    let mut flat = Vec::new();
                    flatten_val(&ezcap::shape::cel_ident(n), ty, v, &mut flat);
                    // As for a forwarded call: a map with a duplicate key
                    // would be checked on one value and handed to the
                    // component with both (host review of provided, item 4).
                    if let Some((name, key)) = crate::wit_value::duplicate_key(&flat) {
                        anyhow::bail!(
                            "{provides}: `{name}` carries the key `{key}` more than once"
                        );
                    }
                    for (path, val) in flat {
                        call = call.arg(&path, val);
                    }
                }
                grants
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .admit(token, call)
                    .map_err(|d| {
                        anyhow::anyhow!("{provides} denied: {}", crate::broker::denied_text(&d))
                    })
            })
        }),
    };
    Router::new(spec, grants, raw, handles)
}

/// The wRPC instance the resource-drop meta-op is served on
/// (`icanhaz:nocap/resources`, see `nocap.wit`), as a call names it. It is
/// **not** a component export: the daemon handles it directly, no component
/// sees it.
pub use icanhaz_client::RESOURCES_INSTANCE;

/// Serve one `drop(handle: list<u8>) -> bool` on [`RESOURCES_INSTANCE`]: the
/// handle is released through the daemon's [`Handles`] registry (taken from
/// its chain's store, its destructor run: closing the fd, ending the
/// session). Only the connection that minted a handle can drop it. The reply
/// says whether a live handle was released.
///
/// This is the drop wRPC cannot relay on its own: `own<T>` and `borrow<T>`
/// carry no lifetime over the wire, and a client's handle-drop never reaches
/// the host, so without it a client that keeps acquiring objects holds them
/// for the whole connection (the capacity cap is only a backstop). Framing the
/// handle as a plain `list<u8>` keeps it one uniform op over any served handle.
async fn release_handle(
    handles: Arc<Handles>,
    conn: Option<u64>,
    call: Invocation,
) -> Result<(), ServeError> {
    wrpc_core::serve::<(Bytes,), (bool,), _, _>(call, |(handle,)| async move {
        let released = handles.release(&handle, conn).await.unwrap_or_else(|err| {
            tracing::warn!(?err, "resource drop failed");
            false
        });
        Ok((released,))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Duration;

    // A wRPC client for what the host serves (the mirror `counter-client` world).
    mod counter_client {
        wit_bindgen_wrpc::generate!({
            world: "counter-client",
            path: "fixtures/counter-demo/wit",
        });
    }
    use counter_client::demo::res::counter::Counter;

    fn counter_wasm() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/counter_demo.wasm")
    }

    /// The whole resource-serving vertical on a 3-method surface: serve a
    /// guest-exported `counter` resource over wRPC and drive it from a client.
    /// The handle persists in the shared store, so the two increments accumulate —
    /// proving `SharedResourceTable` round-trips a real guest resource.
    #[tokio::test]
    async fn serves_a_guest_resource_over_wrpc() {
        let wasm = std::fs::read(counter_wasm()).expect("counter_demo.wasm fixture");
        let grants = GrantStore::shared();
        let raw = Arc::new(crate::raw::Raw::new(Arc::clone(&grants)));
        let routers = Routers::new(Handles::new());
        serve_capability(&routers, &wasm, grants, None, raw)
            .await
            .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;
        let c = Counter::new(&wrpc, 10).await.unwrap();
        let b = c.as_borrow();
        assert_eq!(Counter::increment(&wrpc, &b, 5).await.unwrap(), 15);
        assert_eq!(Counter::increment(&wrpc, &b, 5).await.unwrap(), 20);
        assert_eq!(Counter::value(&wrpc, &b).await.unwrap(), 20);

        accept.abort();
    }

    // A wRPC client for the served filesystem (the mirror `filesystem-client` world).
    mod fs_client {
        wit_bindgen_wrpc::generate!({
            world: "filesystem-client",
            path: "../wit",
            with: {
                "wasi:filesystem/types@0.2.12": generate,
                "icanhaz:nocap/filesystem@0.1.0": generate,
                "wasi:io/error@0.2.12": generate,
                "wasi:io/streams@0.2.12": generate,
                "wasi:io/poll@0.2.12": generate,
                "wasi:clocks/wall-clock@0.2.12": generate,
            },
        });
    }

    /// The raw layer for tests over a jail at `dir`: `jail.open` yields a
    /// grant's root under it, with the grant's rights.
    fn jail_raw(
        grants: &Arc<std::sync::Mutex<GrantStore>>,
        dir: &std::path::Path,
    ) -> Arc<crate::raw::Raw> {
        let jail = crate::workspace::WorkspaceProvider::new(dir.to_path_buf(), Arc::clone(grants));
        let mut raw = crate::raw::Raw::new(Arc::clone(grants));
        raw.root = Some(jail.native_for_grants());
        raw.open_root = Some(jail.native_open_root());
        Arc::new(raw)
    }

    fn fs_passthrough_wasm() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
            "../capabilities/filesystem/target/wasm32-wasip2/release/filesystem_capability.wasm",
        )
    }

    /// Two grants on one connection, one provided through the `fs_wrap`
    /// chain and one through none: each mounts on its own chain, their
    /// descriptors coexist in one handle table, and every later call is routed
    /// by the descriptor it names, so the wrapped grant's rule holds only for
    /// the wrapped grant. The chain is composed and instantiated the first
    /// time a grant names it.
    #[tokio::test]
    async fn grants_on_one_connection_mount_on_their_own_chains() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, ErrorCode, OpenFlags, PathFlags,
        };

        let passthrough =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let wrapper = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/fs_wrap.wasm"
        ))
        .expect("fs_wrap.wasm fixture");
        // The source composes `wrap` in front of the passthrough; anything
        // else is unknown, as an unregistered component would be.
        let composed = std::sync::atomic::AtomicUsize::new(0);
        let composed = Arc::new(composed);
        let source: ChainSource = {
            let passthrough = passthrough.clone();
            let composed = Arc::clone(&composed);
            Arc::new(move |via: Vec<String>| {
                let passthrough = passthrough.clone();
                let wrapper = wrapper.clone();
                let composed = Arc::clone(&composed);
                Box::pin(async move {
                    anyhow::ensure!(via == ["wrap"], "unknown chain {via:?}");
                    composed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    crate::components::compose(&[passthrough, wrapper])
                })
            })
        };

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"hello\n").unwrap();
        std::fs::write(dir.path().join("forbidden.txt"), b"secret\n").unwrap();
        let grants = GrantStore::shared();
        let kind = || {
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ | FsRights::WRITE,
                }],
            })
        };
        let (wrapped, plain, wrapped_again) = {
            let mut g = grants.lock().unwrap();
            let wrapped = g
                .issue_scoped_via(
                    kind(),
                    ezcap::Scope::unrestricted(),
                    "filesystem (/) via wrap".to_string(),
                    Duration::from_secs(60),
                    crate::broker::anonymous_principal(),
                    vec!["wrap".to_string()],
                )
                .unwrap();
            let plain = g.issue(
                kind(),
                "filesystem (/)".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            let wrapped_again = g
                .issue_scoped_via(
                    kind(),
                    ezcap::Scope::unrestricted(),
                    "filesystem (/) via wrap, again".to_string(),
                    Duration::from_secs(60),
                    crate::broker::anonymous_principal(),
                    vec!["wrap".to_string()],
                )
                .unwrap();
            (wrapped, plain, wrapped_again)
        };

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &passthrough,
            grants.clone(),
            Some(source),
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        let open = |root: &wrpc_core::ResourceOwn<Descriptor>, path: &'static str| {
            let root = root.as_borrow();
            let wrpc = wrpc.clone();
            async move {
                Descriptor::open_at(
                    &wrpc,
                    &root,
                    &PathFlags::empty(),
                    path,
                    &OpenFlags::empty(),
                    &DescriptorFlags::READ,
                )
                .await
                .unwrap()
            }
        };

        // The wrapped grant mounts on the chain: its rule applies.
        let wrapped_root = filesystem::open(&wrpc, &wrapped)
            .await
            .unwrap()
            .expect("mount through the chain");
        assert!(matches!(
            open(&wrapped_root, "forbidden.txt").await,
            Err(ErrorCode::Access)
        ));
        let file = open(&wrapped_root, "hello.txt")
            .await
            .expect("hello through the chain");
        let (bytes, _) = Descriptor::read(&wrpc, &file.as_borrow(), 1024, 0)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&bytes[..], b"hello\n");

        // The plain grant, on the same connection, mounts on the passthrough:
        // no rule, and its descriptors route to its own instance.
        let plain_root = filesystem::open(&wrpc, &plain)
            .await
            .unwrap()
            .expect("mount on the passthrough");
        let secret = open(&plain_root, "forbidden.txt")
            .await
            .expect("no rule on the plain grant");
        let (bytes, _) = Descriptor::read(&wrpc, &secret.as_borrow(), 1024, 0)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&bytes[..], b"secret\n");

        // Interleaved: the wrapped root still answers, still refuses.
        assert!(matches!(
            open(&wrapped_root, "forbidden.txt").await,
            Err(ErrorCode::Access)
        ));
        // A second grant naming the same chain shares the instance: composed once.
        let again = filesystem::open(&wrpc, &wrapped_again)
            .await
            .unwrap()
            .expect("mount on the existing chain");
        assert!(matches!(
            open(&again, "forbidden.txt").await,
            Err(ErrorCode::Access)
        ));
        assert_eq!(composed.load(std::sync::atomic::Ordering::SeqCst), 1);
        accept.abort();
    }

    /// A chain lives while a live grant names it. Two grants share one
    /// instance (composed once); revoking one keeps it for the other; once
    /// every grant on it is gone the chain is dropped, its handles with it, and
    /// the next grant naming the chain builds it again (composed twice).
    #[tokio::test]
    async fn a_chain_is_dropped_with_its_last_grant() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::Descriptor;

        let passthrough =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let wrapper = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/fs_wrap.wasm"
        ))
        .expect("fs_wrap.wasm fixture");
        let composed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let source: ChainSource = {
            let passthrough = passthrough.clone();
            let composed = Arc::clone(&composed);
            Arc::new(move |_via: Vec<String>| {
                let passthrough = passthrough.clone();
                let wrapper = wrapper.clone();
                let composed = Arc::clone(&composed);
                Box::pin(async move {
                    composed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    crate::components::compose(&[passthrough, wrapper])
                })
            })
        };
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"hello\n").unwrap();
        let grants = GrantStore::shared();
        let issue = |g: &mut GrantStore| {
            g.issue_scoped_via(
                CapabilityKind::Filesystem(FsRequest {
                    roots: vec![PathGrant {
                        path: "/".to_string(),
                        rights: FsRights::READ,
                    }],
                }),
                ezcap::Scope::unrestricted(),
                "filesystem (/) via wrap".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
                vec!["wrap".to_string()],
            )
            .unwrap()
        };
        let (a, b) = {
            let mut g = grants.lock().unwrap();
            (issue(&mut g), issue(&mut g))
        };

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &passthrough,
            grants.clone(),
            Some(source),
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;
        let count = || composed.load(std::sync::atomic::Ordering::SeqCst);

        let root_a = filesystem::open(&wrpc, &a).await.unwrap().unwrap();
        let root_b = filesystem::open(&wrpc, &b).await.unwrap().unwrap();
        assert_eq!(count(), 1, "both grants share one instance");

        // One grant gone: the other keeps the chain, and its handle still works.
        assert!(grants.lock().unwrap().revoke(&a));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(Descriptor::read_directory(&wrpc, &root_b.as_borrow())
            .await
            .is_ok());
        let c = issue(&mut grants.lock().unwrap());
        let _root_c = filesystem::open(&wrpc, &c).await.unwrap().unwrap();
        assert_eq!(count(), 1, "a live grant kept the chain");

        // The last grants gone: the chain is dropped, its handles unknown.
        assert!(grants.lock().unwrap().revoke(&b));
        assert!(grants.lock().unwrap().revoke(&c));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            Descriptor::read_directory(&wrpc, &root_b.as_borrow())
                .await
                .is_err(),
            "a dropped chain's handle resolves nowhere"
        );
        let _ = root_a;

        // A new grant naming the chain builds it again.
        let d = issue(&mut grants.lock().unwrap());
        let root_d = filesystem::open(&wrpc, &d).await.unwrap().unwrap();
        assert_eq!(count(), 2, "the chain was rebuilt");
        assert!(Descriptor::read_directory(&wrpc, &root_d.as_borrow())
            .await
            .is_ok());
        accept.abort();
    }

    /// A novel capability: nothing native provides `example:greeter/greeter`;
    /// the store does. A `component` grant naming the greeter as provider is
    /// served through a router of its own: the token is validated and the call
    /// admitted before the component runs, and scopes over the interface type-
    /// check against the environment built from the component's own WIT.
    #[tokio::test]
    async fn a_store_component_provides_a_novel_capability() {
        use crate::broker::{
            AdmitCall, CapabilityKind, ComponentRequest, FsRequest, FsRights, PathGrant,
        };
        use crate::store::Store as Db;

        const IFACE: &str = "example:greeter/greeter@0.1.0";
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = Db::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let components = Arc::new(crate::components::ComponentStore::new(
            dir.path().join("components"),
            Some(db),
        ));
        let info = components
            .add(&greeter, None)
            .await
            .expect("a novel export is a capability");
        assert!(
            info.exports.iter().any(|e| e == IFACE),
            "{:?}",
            info.exports
        );
        assert!(!crate::components::is_native_interface(IFACE));

        // The interface's environment comes from the component itself.
        let grants = GrantStore::shared();
        let env =
            crate::components::env_for(&greeter, IFACE).expect("env from the component's WIT");
        grants.lock().unwrap().add_environment(IFACE, env).unwrap();
        let kind = || {
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: Vec::new(),
                source: None,
            })
        };
        let (token, scoped, wrong) = {
            let mut g = grants.lock().unwrap();
            let token = g.issue(
                kind(),
                "greeter".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            // A clause over the novel interface type-checks and admits by method.
            assert!(g
                .check_scope(&kind(), &ezcap::Scope::allow("call.args.name != \"\""))
                .is_ok());
            assert!(g
                .check_scope(&kind(), &ezcap::Scope::allow("call.args.nope == 1"))
                .is_err());
            let scoped = g
                .issue_scoped(
                    kind(),
                    ezcap::Scope::allow("call.method == \"greet\""),
                    "greeter, greet only".to_string(),
                    Duration::from_secs(60),
                    crate::broker::anonymous_principal(),
                )
                .unwrap();
            assert!(g.admit(&scoped, AdmitCall::new("greet")).is_ok());
            assert!(g.admit(&scoped, AdmitCall::new("other")).is_err());
            let wrong = g.issue(
                CapabilityKind::Filesystem(FsRequest {
                    roots: vec![PathGrant {
                        path: "/".to_string(),
                        rights: FsRights::READ,
                    }],
                }),
                "filesystem".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            (token, scoped, wrong)
        };

        let routers = Routers::new(Handles::new());
        let router = component_router(
            IFACE,
            Arc::clone(&components),
            grants.clone(),
            Arc::new(crate::raw::Raw::new(grants.clone())),
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &greeter)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(IFACE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;
        let greet = |token: String, name: &'static str| {
            let wrpc = wrpc.clone();
            async move {
                crate::serve::testing::call::<(String, String), (Result<String, String>,)>(
                    &wrpc,
                    IFACE,
                    "greet",
                    (token, name.to_string()),
                )
                .await
                .map(|(r,)| r)
            }
        };

        let reply = greet(token.clone(), "world").await.expect("served");
        assert_eq!(
            reply.unwrap(),
            format!("hello, world (grant {}…)", &token[..4])
        );
        // The component's own refusal comes through as its error.
        let refused = greet(token.clone(), "").await.expect("served");
        assert_eq!(refused.unwrap_err(), "greeter: who?");
        // The scoped grant admits `greet` too.
        assert!(greet(scoped, "again").await.expect("served").is_ok());
        // A clause over the call's own arguments: admitted against the
        // decoded values, before the component runs.
        let named = grants
            .lock()
            .unwrap()
            .issue_scoped(
                kind(),
                ezcap::Scope::allow("call.args.name.startsWith(\"w\")"),
                "greeter, w-names only".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            )
            .unwrap();
        assert!(greet(named.clone(), "world").await.expect("served").is_ok());
        assert!(
            greet(named, "bob").await.is_err(),
            "refused by the grant's clause, not by the component"
        );
        // Not a grant for this interface, and not a grant at all: refused
        // before the component runs (the invocation fails).
        assert!(greet(wrong, "x").await.is_err());
        assert!(greet("bogus".to_string(), "x").await.is_err());
        accept.abort();
    }

    /// A novel component built on a native capability: the oracle imports
    /// `inference`, calls it with its own token, and the daemon runs the call
    /// under the inference grant the requester delegated to the component
    /// grant. Without a delegated grant the import refuses; with one, the
    /// model's answer comes back through the oracle.
    #[tokio::test]
    async fn a_component_builds_on_a_native_capability_through_delegated_grants() {
        use crate::broker::{CapabilityKind, ComponentRequest, InferenceRequest};
        use crate::store::Store as Db;

        const IFACE: &str = "example:oracle/oracle@0.1.0";
        let oracle = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/oracle.wasm"))
            .expect("oracle.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = Db::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let components = Arc::new(crate::components::ComponentStore::new(
            dir.path().join("components"),
            Some(db),
        ));
        let info = components.add(&oracle, None).await.expect("stored");
        assert!(
            info.imports
                .iter()
                .any(|i| i.starts_with("icanhaz:nocap/inference@")),
            "{:?}",
            info.imports
        );

        // The real inference provider over the echo backend: what the oracle's
        // import runs against, through the shipped inference component composed
        // in front of it, each call resolving the token it is handed to the
        // delegated inference grant.
        let grants = GrantStore::shared();
        let providers = Arc::new(crate::providers::Providers::new(
            vec![crate::providers::ProviderConfig {
                name: "echo".to_string(),
                kind: crate::providers::ProviderKind::Echo,
                base_url: String::new(),
                api_key: String::new(),
                models: vec!["echo".to_string()],
                max_output: crate::providers::DEFAULT_MAX_OUTPUT,
            }],
            None,
        ));
        let inference_provider =
            crate::inference::InferenceProvider::new(grants.clone(), providers);
        let (complete, models) = inference_provider.native_for_grants();
        let raw = Arc::new(crate::raw::Raw {
            grants: grants.clone(),
            spawn: None,
            terminal: None,
            watch: None,
            root: None,
            open_root: None,
            complete: Some(complete),
            models: Some(models),
            state: None,
        });
        // The shipped inference component provides the interface the oracle imports.
        let shipped = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../capabilities/inference/target/wasm32-wasip2/release/inference_capability.wasm"
        ))
        .expect("build capabilities/inference first");
        let shipped_info = components
            .add(&shipped, None)
            .await
            .expect("shipped inference");
        components.register_shipped(&shipped_info);

        let (lent, inference) = {
            let mut g = grants.lock().unwrap();
            let inference = g.issue(
                CapabilityKind::Inference(InferenceRequest { models: vec![] }),
                "inference".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            let lent = g.issue(
                CapabilityKind::Component(ComponentRequest {
                    provides: IFACE.to_string(),
                    provider: Some(info.hash.clone()),
                    delegated: vec![inference.clone()],
                    source: None,
                }),
                "oracle".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            (lent, inference)
        };
        let bare = grants.lock().unwrap().issue(
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: vec![],
                source: None,
            }),
            "oracle, nothing lent".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );
        // The token resolves through the component grant to the delegated one.
        assert_eq!(
            grants
                .lock()
                .unwrap()
                .delegated_for(&lent, "inference")
                .as_deref(),
            Some(inference.as_str())
        );
        assert_eq!(
            grants.lock().unwrap().delegated_for(&bare, "inference"),
            None
        );

        let routers = Routers::new(Handles::new());
        let router = component_router(
            IFACE,
            Arc::clone(&components),
            grants.clone(),
            raw,
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &oracle)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(IFACE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;
        let ask = |token: String, q: &'static str| {
            let wrpc = wrpc.clone();
            async move {
                crate::serve::testing::call::<(String, String), (Result<String, String>,)>(
                    &wrpc,
                    IFACE,
                    "ask",
                    (token, q.to_string()),
                )
                .await
                .map(|(r,)| r)
            }
        };
        let answer = ask(lent.clone(), "why?").await.expect("served").unwrap();
        assert!(
            answer.contains("why?"),
            "the echo model answered: {answer:?}"
        );
        // The inference grant paid for the call, not the component's.
        assert!(
            grants
                .lock()
                .unwrap()
                .counter(&inference, "tokens")
                .unwrap_or(0)
                > 0,
            "usage charged to the delegated grant"
        );
        // Nothing lent: the import refuses, and the oracle reports it.
        let refused = ask(bare, "why?").await.expect("served");
        assert_eq!(refused.unwrap_err(), "inference denied: not authorized");
        // Revoking the lent grant takes the ability with it.
        assert!(grants.lock().unwrap().revoke(&inference));
        let gone = ask(lent, "still?").await.expect("served");
        assert!(gone.is_err(), "{gone:?}");
        accept.abort();
    }

    // The wRPC client of the reader fixture (its `reader-client` world).
    mod reader_client {
        wit_bindgen_wrpc::generate!({
            world: "example:reader/reader-client",
            path: "fixtures/reader/wit",
        });
    }

    /// A component builds on the filesystem through a delegated grant: the
    /// shipped filesystem capability is composed in front of the reader, and
    /// the reader's `open` presents the component grant, which the raw jail
    /// resolves to the filesystem grant lent to it and opens as a descriptor
    /// scoped to that grant's root, with its rights. The chain's store has
    /// no preopens, so that descriptor is the only file authority in it.
    #[tokio::test]
    async fn a_component_reads_files_through_a_delegated_filesystem_grant() {
        use crate::broker::{CapabilityKind, ComponentRequest, FsRequest, FsRights, PathGrant};
        use crate::store::Store as Db;
        use reader_client::example::reader::reader::{self as reader, Reader};

        const IFACE: &str = "example:reader/reader@0.1.0";
        let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/reader.wasm"))
            .expect("reader.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = Db::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let components = Arc::new(crate::components::ComponentStore::new(
            dir.path().join("components"),
            Some(db),
        ));
        let info = components.add(&bytes, None).await.expect("stored");
        let filesystem =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let shipped_info = components
            .add(&filesystem, None)
            .await
            .expect("shipped filesystem");
        components.register_shipped(&shipped_info);

        // The jail: a file under the granted subtree, and one outside it. The
        // component's chain has no preopens; the shipped filesystem capability
        // composed in front of it opens the granted root through the raw jail.
        let jail = dir.path().join("jail");
        std::fs::create_dir_all(jail.join("notes")).unwrap();
        std::fs::write(
            jail.join("notes/hello.txt"),
            "read through a delegated grant\n",
        )
        .unwrap();
        std::fs::write(jail.join("secret.txt"), "not yours\n").unwrap();

        let grants = GrantStore::shared();
        let (lent, fs_grant) = {
            let mut g = grants.lock().unwrap();
            let fs_grant = g.issue(
                CapabilityKind::Filesystem(FsRequest {
                    roots: vec![PathGrant {
                        path: "/notes".to_string(),
                        rights: FsRights::READ,
                    }],
                }),
                "filesystem (/notes)".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            let lent = g.issue(
                CapabilityKind::Component(ComponentRequest {
                    provides: IFACE.to_string(),
                    provider: Some(info.hash.clone()),
                    delegated: vec![fs_grant.clone()],
                    source: None,
                }),
                "reader".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            );
            (lent, fs_grant)
        };
        let bare = grants.lock().unwrap().issue(
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: vec![],
                source: None,
            }),
            "reader, nothing lent".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        let router = component_router(
            IFACE,
            Arc::clone(&components),
            grants.clone(),
            jail_raw(&grants, &jail),
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &bytes)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(IFACE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        let opened = reader::open(&wrpc, &lent).await.unwrap().expect("opened");
        let text = Reader::read(&wrpc, &opened.as_borrow(), "hello.txt")
            .await
            .unwrap()
            .expect("read under the grant");
        assert_eq!(text, "read through a delegated grant\n");
        // The descriptor is the grant's subtree: nothing above it resolves.
        let outside = Reader::read(&wrpc, &opened.as_borrow(), "../secret.txt")
            .await
            .unwrap();
        assert!(outside.is_err(), "{outside:?}");
        // Nothing lent: the filesystem import refuses at `open`.
        let refused = reader::open(&wrpc, &bare).await.unwrap();
        assert_eq!(
            refused.unwrap_err(),
            "filesystem denied: no filesystem grant for this call"
        );
        // Revoking the lent grant takes the files with it.
        assert!(grants.lock().unwrap().revoke(&fs_grant));
        let gone = Reader::read(&wrpc, &opened.as_borrow(), "hello.txt")
            .await
            .unwrap();
        assert!(gone.is_err(), "{gone:?}");
        accept.abort();
    }

    // The wRPC client of the links example (its `links-client` world).
    mod links_client {
        wit_bindgen_wrpc::generate!({
            world: "example:links/links-client",
            path: "../examples/links/wit",
        });
    }

    /// The links example end to end, the way a page would use it: a store
    /// component nobody native provides, composed over the shipped filesystem
    /// capability, reading the vault through the filesystem grant lent to it.
    /// A read-only grant indexes but cannot rename; a component grant scoped
    /// with `call.method != "rename"` is refused at the method, before the
    /// component runs; a grant with write rights renames and rewrites links.
    #[tokio::test]
    async fn the_links_example_indexes_a_vault_through_a_delegated_grant() {
        use crate::broker::{CapabilityKind, ComponentRequest, FsRequest, FsRights, PathGrant};
        use crate::store::Store as Db;
        use links_client::example::links::links::{self as links, Index};

        const IFACE: &str = "example:links/links@0.1.0";
        let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/links.wasm"))
            .expect("links.wasm (scripts/build-wasm.sh)");
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = Db::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let components = Arc::new(crate::components::ComponentStore::new(
            dir.path().join("components"),
            Some(db),
        ));
        let info = components.add(&bytes, None).await.expect("stored");
        let filesystem =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let shipped_info = components
            .add(&filesystem, None)
            .await
            .expect("shipped filesystem");
        components.register_shipped(&shipped_info);
        // The component's own WIT gives its interface an admission environment.
        let grants = GrantStore::shared();
        let env = crate::components::env_for(&bytes, IFACE).expect("an environment from the WIT");
        grants.lock().unwrap().add_environment(IFACE, env).unwrap();

        // A small vault.
        let vault = dir.path().join("vault");
        std::fs::create_dir_all(vault.join("projects")).unwrap();
        std::fs::write(
            vault.join("index.md"),
            "# Index\n\nSee [[plan]] and [the roadmap](projects/roadmap.md).\nAlso [[nowhere]].\n",
        )
        .unwrap();
        std::fs::write(
            vault.join("plan.md"),
            "# Plan\n\nBack to [index](index.md) and [roadmap](projects/roadmap.md).\n",
        )
        .unwrap();
        std::fs::write(
            vault.join("projects/roadmap.md"),
            "# Roadmap\n\nUp to [[../plan]].\n",
        )
        .unwrap();

        let issue_fs = |g: &mut GrantStore, rights: FsRights| {
            g.issue(
                CapabilityKind::Filesystem(FsRequest {
                    roots: vec![PathGrant {
                        path: "/".to_string(),
                        rights,
                    }],
                }),
                "filesystem".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            )
        };
        let issue_links = |g: &mut GrantStore, fs: &str, allow: &str| {
            g.issue_scoped(
                CapabilityKind::Component(ComponentRequest {
                    provides: IFACE.to_string(),
                    provider: Some(info.hash.clone()),
                    delegated: vec![fs.to_string()],
                    source: None,
                }),
                ezcap::Scope::allow(allow),
                "links".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            )
            .expect("scope compiles")
        };
        let (rw, ro, scoped) = {
            let mut g = grants.lock().unwrap();
            let fs_rw = issue_fs(&mut g, FsRights::READ | FsRights::WRITE);
            let fs_ro = issue_fs(&mut g, FsRights::READ);
            let rw = issue_links(&mut g, &fs_rw, "true");
            let ro = issue_links(&mut g, &fs_ro, "true");
            let scoped = issue_links(&mut g, &fs_rw, "call.method != \"rename\"");
            (rw, ro, scoped)
        };

        let routers = Routers::new(Handles::new());
        let router = component_router(
            IFACE,
            Arc::clone(&components),
            grants.clone(),
            jail_raw(&grants, &vault),
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &bytes)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(IFACE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        // Read-only: the index answers, rename is refused by the descriptor.
        let index = links::open(&wrpc, &ro)
            .await
            .unwrap()
            .expect("opened read-only");
        let mut into_plan = Index::backlinks(&wrpc, &index.as_borrow(), "plan")
            .await
            .unwrap()
            .expect("backlinks");
        into_plan.sort_by(|a, b| a.source.cmp(&b.source));
        assert_eq!(
            into_plan
                .iter()
                .map(|l| (l.source.as_str(), l.line))
                .collect::<Vec<_>>(),
            vec![("index.md", 3), ("projects/roadmap.md", 3)]
        );
        let dangling = Index::unresolved(&wrpc, &index.as_borrow())
            .await
            .unwrap()
            .expect("unresolved");
        assert_eq!(dangling.len(), 1);
        assert_eq!(
            (dangling[0].source.as_str(), dangling[0].target.as_str()),
            ("index.md", "nowhere.md")
        );
        let refused = Index::rename(&wrpc, &index.as_borrow(), "plan.md", "planning.md")
            .await
            .unwrap();
        assert!(
            refused.unwrap_err().contains("not permitted"),
            "a read-only grant cannot rename"
        );
        assert!(vault.join("plan.md").exists());

        // Scoped: the clause on the component grant refuses the method itself.
        let index = links::open(&wrpc, &scoped)
            .await
            .unwrap()
            .expect("opened scoped");
        assert_eq!(
            Index::backlinks(&wrpc, &index.as_borrow(), "plan")
                .await
                .unwrap()
                .unwrap()
                .len(),
            2
        );
        let refused = Index::rename(&wrpc, &index.as_borrow(), "plan.md", "planning.md").await;
        assert!(
            refused.is_err(),
            "the scope refuses rename before the component runs: {refused:?}"
        );
        assert!(vault.join("plan.md").exists());

        // Read and write: rename moves the note and rewrites every link to it.
        let index = links::open(&wrpc, &rw)
            .await
            .unwrap()
            .expect("opened read-write");
        let rewritten = Index::rename(&wrpc, &index.as_borrow(), "plan.md", "projects/planning.md")
            .await
            .unwrap()
            .expect("renamed");
        assert_eq!(rewritten, 2);
        assert!(!vault.join("plan.md").exists());
        assert!(vault.join("projects/planning.md").exists());
        assert_eq!(
            std::fs::read_to_string(vault.join("index.md")).unwrap(),
            "# Index\n\nSee [[projects/planning]] and [the roadmap](projects/roadmap.md).\nAlso [[nowhere]].\n"
        );
        assert_eq!(
            std::fs::read_to_string(vault.join("projects/roadmap.md")).unwrap(),
            "# Roadmap\n\nUp to [[planning]].\n"
        );
        let mut into_planning = Index::backlinks(&wrpc, &index.as_borrow(), "projects/planning.md")
            .await
            .unwrap()
            .unwrap();
        into_planning.sort_by(|a, b| a.source.cmp(&b.source));
        assert_eq!(
            into_planning
                .iter()
                .map(|l| l.source.as_str())
                .collect::<Vec<_>>(),
            vec!["index.md", "projects/roadmap.md"]
        );
        accept.abort();
    }

    // The wRPC client of the stream-shaped fixture (its `pipe-client` world).
    mod pipe_client {
        wit_bindgen_wrpc::generate!({
            world: "example:pipe/pipe-client",
            path: "fixtures/pipe/wit",
            with: {
                "example:pipe/pipe@0.1.0": generate,
            },
        });
    }

    /// Streams and async exports through the generic serving path: the pipe
    /// fixture is resource-shaped (the token once, at `open`), its `run` is an
    /// `async func` carrying a byte stream each way, and it is served through
    /// a chain store's concurrent driver like any other component. Bytes sent
    /// come back upper-cased, and the reply stream ends when the input does.
    #[tokio::test]
    async fn a_stream_shaped_component_serves_through_the_generic_path() {
        use crate::broker::{CapabilityKind, ComponentRequest};
        use crate::store::Store as Db;
        use futures::StreamExt as _;
        use pipe_client::example::pipe::pipe::{open, Session};

        const IFACE: &str = "example:pipe/pipe@0.1.0";
        let pipe = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/pipe.wasm"))
            .expect("pipe.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let db = Db::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        let components = Arc::new(crate::components::ComponentStore::new(
            dir.path().join("components"),
            Some(db),
        ));
        let info = components.add(&pipe, None).await.expect("stored");
        let grants = GrantStore::shared();
        let token = grants.lock().unwrap().issue(
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: vec![],
                source: None,
            }),
            "pipe".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        let router = component_router(
            IFACE,
            Arc::clone(&components),
            grants.clone(),
            Arc::new(crate::raw::Raw::new(grants.clone())),
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &pipe)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(IFACE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        // The token once, at open; a bogus one is refused before the guest runs.
        assert!(open(&wrpc, "bogus").await.is_err());
        let session = open(&wrpc, &token).await.unwrap().expect("opened");

        let input: Pin<Box<dyn futures::Stream<Item = Bytes> + Send>> =
            Box::pin(futures::stream::iter(vec![
                Bytes::from_static(b"hello "),
                Bytes::from_static(b"stream"),
            ]));
        let (out, io) = Session::run(
            icanhaz_client::Dial::dial(&wrpc),
            &session.as_borrow(),
            input,
        )
        .await
        .expect("run invocation");
        tokio::spawn(io);
        let out = out.expect("a stream back");
        let chunks: Vec<Bytes> = out.collect().await;
        assert_eq!(String::from_utf8_lossy(&chunks.concat()), "HELLO STREAM");
        accept.abort();
    }

    /// A handle is bound to the connection that minted it. Two listeners feed
    /// one server, each tagging its connections with its own id: a descriptor
    /// mounted through the first is unknown on the second (its methods fail,
    /// its drop reports nothing released) and still live on the first.
    #[tokio::test]
    async fn handles_are_bound_to_the_connection_that_minted_them() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::Descriptor;

        let wasm =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"mine\n").unwrap();
        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ,
                }],
            }),
            "filesystem (/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        // One front per "connection": every call made through it carries that
        // connection's id, the way one WebSocket's mux frames do.
        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (first, _first) = crate::serve::testing::serve(&routers, Some(1)).await;
        let (second, _second) = crate::serve::testing::serve(&routers, Some(2)).await;

        let root = filesystem::open(&first, &grant)
            .await
            .unwrap()
            .expect("mount on the first connection");
        let ok = Descriptor::read_directory(&first, &root.as_borrow()).await;
        assert!(ok.is_ok(), "the minting connection uses its handle: {ok:?}");

        // The same handle bytes from the other connection: unknown.
        let other = Descriptor::read_directory(&second, &root.as_borrow()).await;
        assert!(
            other.is_err(),
            "a handle must not resolve on another connection, got {other:?}"
        );
        let handle: Bytes = AsRef::<Bytes>::as_ref(&root).clone();
        let (removed,) = crate::serve::testing::call::<(Bytes,), (bool,)>(
            &second,
            RESOURCES_INSTANCE,
            "drop",
            (handle.clone(),),
        )
        .await
        .expect("drop invocation");
        assert!(!removed, "another connection cannot drop the handle");

        // Still live where it was minted, and droppable there.
        let still = Descriptor::read_directory(&first, &root.as_borrow()).await;
        assert!(still.is_ok(), "{still:?}");
        let (removed,) = crate::serve::testing::call::<(Bytes,), (bool,)>(
            &first,
            RESOURCES_INSTANCE,
            "drop",
            (handle,),
        )
        .await
        .expect("drop invocation");
        assert!(removed);
    }

    /// A connection's end releases the handles minted on it: gone from the
    /// registry, evicted from the chain's table (a call on the handle fails,
    /// a drop finds nothing), while another connection's handles survive.
    #[tokio::test]
    async fn a_connection_ending_releases_its_handles() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::Descriptor;

        let wasm =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"mine\n").unwrap();
        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ,
                }],
            }),
            "filesystem (/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        // One front per "connection": every call made through it carries that
        // connection's id, the way one WebSocket's mux frames do.
        let routers = Routers::new(Handles::new());
        // The daemon-wide registry, held here so the test can end a connection
        // the way a transport does.
        let handles = Arc::clone(routers.handles());
        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (first, _first) = crate::serve::testing::serve(&routers, Some(11)).await;
        let (second, _second) = crate::serve::testing::serve(&routers, Some(12)).await;

        let root1 = filesystem::open(&first, &grant)
            .await
            .unwrap()
            .expect("mount on the first connection");
        let root2 = filesystem::open(&second, &grant)
            .await
            .unwrap()
            .expect("mount on the second connection");
        let id_of = |root: &wrpc_core::ResourceOwn<Descriptor>| {
            let bytes: [u8; 16] = AsRef::<Bytes>::as_ref(root)[..].try_into().unwrap();
            Uuid::from_bytes_le(bytes)
        };
        assert!(handles.get(&id_of(&root1)).is_some(), "registered on mint");
        assert!(handles.get(&id_of(&root2)).is_some(), "registered on mint");
        assert!(
            Descriptor::read_directory(&first, &root1.as_borrow())
                .await
                .is_ok(),
            "live before its connection ends"
        );

        // The first connection ends: its two handles (the root, and the
        // directory stream `read_directory` minted) are released, no others.
        let released = handles.forget_connection(11).await;
        assert_eq!(released, 2, "exactly the handles minted on it are released");
        assert!(
            handles.get(&id_of(&root1)).is_none(),
            "the ended connection's handle is forgotten"
        );
        assert!(
            handles.get(&id_of(&root2)).is_some(),
            "the other connection's handle stays"
        );
        // Evicted from the chain's table: the same handle bytes, presented on a
        // stream carrying the ended connection's id, resolve to nothing, and a
        // drop from there finds nothing to release.
        let gone = Descriptor::read_directory(&first, &root1.as_borrow()).await;
        assert!(
            gone.is_err(),
            "a released handle must not resolve, got {gone:?}"
        );
        let handle1: Bytes = AsRef::<Bytes>::as_ref(&root1).clone();
        let (removed,) = crate::serve::testing::call::<(Bytes,), (bool,)>(
            &first,
            RESOURCES_INSTANCE,
            "drop",
            (handle1,),
        )
        .await
        .expect("drop invocation");
        assert!(!removed, "nothing left to drop after the connection ended");

        // The second connection is untouched: its handle works and drops.
        let still = Descriptor::read_directory(&second, &root2.as_borrow()).await;
        assert!(still.is_ok(), "{still:?}");
        let handle2: Bytes = AsRef::<Bytes>::as_ref(&root2).clone();
        let (removed,) = crate::serve::testing::call::<(Bytes,), (bool,)>(
            &second,
            RESOURCES_INSTANCE,
            "drop",
            (handle2,),
        )
        .await
        .expect("drop invocation");
        assert!(removed);
        // Ending the second connection releases what it still held (the
        // directory stream); ending it again finds nothing.
        assert_eq!(handles.forget_connection(12).await, 1);
        assert_eq!(handles.forget_connection(12).await, 0);
    }

    /// A filesystem chain end to end: the `fs_wrap` fixture composed in front
    /// of the passthrough and served as the default chain, so every operation
    /// passes the wrapper first: it refuses paths naming `forbidden`,
    /// everything else reaches the real filesystem.
    #[tokio::test]
    async fn a_filesystem_chain_interposes_on_every_operation() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, ErrorCode, OpenFlags, PathFlags,
        };

        let passthrough =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let wrapper = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/fs_wrap.wasm"
        ))
        .expect("fs_wrap.wasm fixture");
        let chain = crate::components::compose(&[passthrough, wrapper]).expect("composes");

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"through the chain\n").unwrap();
        std::fs::write(dir.path().join("forbidden.txt"), b"never\n").unwrap();
        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ | FsRights::WRITE,
                }],
            }),
            "filesystem (/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &chain,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        // The passthrough behind the wrapper still gates: a bogus token is refused.
        assert!(filesystem::open(&wrpc, "bogus").await.unwrap().is_err());
        let root = filesystem::open(&wrpc, &grant)
            .await
            .unwrap()
            .expect("mount through the chain");
        let file = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "hello.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap()
        .expect("open hello.txt through the chain");
        let (bytes, _eof) = Descriptor::read(&wrpc, &file.as_borrow(), 1024, 0)
            .await
            .unwrap()
            .expect("read through the chain");
        assert_eq!(&bytes[..], &b"through the chain\n"[..]);
        // The wrapper's rule, before the passthrough ever sees the path.
        let refused = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "forbidden.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap();
        assert!(matches!(refused, Err(ErrorCode::Access)), "{refused:?}");
        accept.abort();
    }

    /// Serve REAL `wasi:filesystem@0.2` over wRPC, **grant-gated**: a bogus token is
    /// refused by the consent gate; a live filesystem grant exchanges (via
    /// `mount.open-root`) for the root descriptor, which then drives native
    /// `wasi:filesystem` (open-at, read) across the wire. No preopens exist,
    /// so the descriptor is the only way in — the grant is the gate, the descriptor
    /// is the capability.
    #[tokio::test]
    async fn serves_grant_gated_wasi_filesystem_over_wrpc() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, OpenFlags, PathFlags,
        };

        let wasm = std::fs::read(fs_passthrough_wasm()).expect(
            "build the filesystem capability first: cargo build --release --target wasm32-wasip2 \
             --manifest-path src/apps/icanhaz/capabilities/filesystem/Cargo.toml",
        );

        // A temp dir with one file is the jail: the raw authority behind the grant.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"hello from real wasi-fs\n").unwrap();

        // A live filesystem grant, as the broker would mint after consent.
        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ | FsRights::WRITE,
                }],
            }),
            "filesystem (/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());

        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();

        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        // The gate: a bogus token yields no descriptor.
        let denied = filesystem::open(&wrpc, "bogus-token").await.unwrap();
        assert!(
            denied.is_err(),
            "ungated mount must be refused, got {denied:?}"
        );

        // A valid grant exchanges for the root descriptor; then it's native wasi:filesystem.
        let root = filesystem::open(&wrpc, &grant)
            .await
            .unwrap()
            .expect("mount with a valid grant");
        let file = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "hello.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap()
        .expect("open hello.txt");
        let (bytes, _eof) = Descriptor::read(&wrpc, &file.as_borrow(), 1024, 0)
            .await
            .unwrap()
            .expect("read hello.txt");
        assert_eq!(&bytes[..], &b"hello from real wasi-fs\n"[..]);

        accept.abort();
    }

    /// The MEDIATING policy: a grant scoped to a subtree confines the descriptor to
    /// it. `mount` opens the grant's path as a directory and wasi:filesystem
    /// sandboxes that descriptor, so in-scope opens succeed but escaping it (`../`)
    /// is denied — per-grant path scoping enforced by the capability itself.
    #[tokio::test]
    async fn mount_scopes_the_descriptor_to_the_grant_subtree() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, OpenFlags, PathFlags,
        };

        let wasm =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("notes")).unwrap();
        std::fs::write(dir.path().join("notes/ok.txt"), b"inside the grant\n").unwrap();
        std::fs::write(dir.path().join("secret.txt"), b"OUTSIDE the grant\n").unwrap();

        // A grant scoped to /notes/ — NOT the whole jail.
        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/notes/".to_string(),
                    rights: FsRights::READ | FsRights::WRITE,
                }],
            }),
            "filesystem (/notes/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        // mount → a descriptor confined to the /notes/ subtree.
        let root = filesystem::open(&wrpc, &grant)
            .await
            .unwrap()
            .expect("mount with the scoped grant");

        // In scope: notes/ok.txt opens.
        let in_scope = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "ok.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap();
        assert!(
            in_scope.is_ok(),
            "in-scope open must succeed, got {in_scope:?}"
        );

        // Out of scope: ../secret.txt escapes the granted subtree → denied by the sandbox.
        let escape = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "../secret.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap();
        assert!(
            escape.is_err(),
            "escaping the granted subtree must be denied, got {escape:?}"
        );

        accept.abort();
    }

    /// Revocation is **retroactive**: a client holding a live root descriptor loses
    /// access the instant its grant is revoked, because every descriptor op
    /// re-authorizes through the gate (the grant is checked per op, not just at mount).
    /// This also covers derived descriptors + expiry, which a mount-time-only gate can't.
    #[tokio::test]
    async fn revoking_a_grant_denies_further_filesystem_ops() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, OpenFlags, PathFlags,
        };

        let wasm =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"live\n").unwrap();

        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ | FsRights::WRITE,
                }],
            }),
            "filesystem (/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        // Mount, and confirm the held descriptor works while the grant is live.
        let root = filesystem::open(&wrpc, &grant)
            .await
            .unwrap()
            .expect("mount with a valid grant");
        let before = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "hello.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap();
        assert!(
            before.is_ok(),
            "open must succeed while the grant is live, got {before:?}"
        );

        // Revoke — the client still holds the very same root descriptor handle.
        assert!(
            grants.lock().unwrap().revoke(&grant),
            "grant should have been live"
        );

        // The next op on that descriptor is refused: revocation reaches the live handle.
        let after = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "hello.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap();
        assert!(
            after.is_err(),
            "after revoke, ops on the held descriptor must be denied, got {after:?}"
        );
        // And a fresh mount is refused too.
        assert!(
            filesystem::open(&wrpc, &grant).await.unwrap().is_err(),
            "a revoked grant can't re-mount"
        );

        accept.abort();
    }

    /// Dropping a descriptor over the `resources` meta-op **releases** it: the handle
    /// is evicted from the shared table and its guest destructor runs (closing the fd),
    /// so the client's next op on that very handle fails at the host (the handle is no
    /// longer known). This is the descriptor-drop that keeps a long-lived client from
    /// leaking a handle per filesystem op.
    /// Per-operation scope through the real component: a grant whose `allow`
    /// clause restricts `open-at` to paths under `ok` admits `ok.txt` and refuses
    /// `hello.txt` with `access`, while methods the clause does not mention
    /// (`read`) stay admitted. The component reports `(method, path)` through
    /// `gate.admit`; the host evaluates the grant's membrane.
    #[tokio::test]
    async fn scoped_grant_confines_descriptor_ops_by_path() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, ErrorCode, OpenFlags, PathFlags,
        };

        let wasm =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ok.txt"), b"in scope\n").unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"out of scope\n").unwrap();

        let grants = GrantStore::shared();
        let grant = grants
            .lock()
            .unwrap()
            .issue_scoped(
                CapabilityKind::Filesystem(FsRequest {
                    roots: vec![PathGrant {
                        path: "/".to_string(),
                        rights: FsRights::READ | FsRights::WRITE,
                    }],
                }),
                ezcap::Scope::allow(
                    r#"call.method != "open-at" || call.args.path.startsWith("ok")"#,
                ),
                "filesystem (/) scoped".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            )
            .expect("scope compiles against the filesystem environment");

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        let root = filesystem::open(&wrpc, &grant)
            .await
            .unwrap()
            .expect("mount with a valid grant");
        let open = |path: &'static str| {
            let wrpc = wrpc.clone();
            let root = root.as_borrow();
            async move {
                Descriptor::open_at(
                    &wrpc,
                    &root,
                    &PathFlags::empty(),
                    path,
                    &OpenFlags::empty(),
                    &DescriptorFlags::READ,
                )
                .await
                .unwrap()
            }
        };

        let file = open("ok.txt").await.expect("ok.txt is in scope");
        let (bytes, _eof) = Descriptor::read(&wrpc, &file.as_borrow(), 1024, 0)
            .await
            .unwrap()
            .expect("read is not restricted by the clause");
        assert_eq!(&bytes[..], &b"in scope\n"[..]);

        let denied = open("hello.txt").await;
        assert!(
            matches!(denied, Err(ErrorCode::Access)),
            "hello.txt must be refused by the scope, got {denied:?}"
        );

        // The instance's counters advanced for the admitted ops only.
        // (open-root, the admitted open-at, and the read: three admitted calls;
        // the refused open-at does not count.)
        accept.abort();
    }

    #[tokio::test]
    async fn dropping_a_descriptor_releases_the_handle() {
        use crate::broker::{CapabilityKind, FsRequest, FsRights, PathGrant};
        use fs_client::icanhaz::nocap::filesystem;
        use fs_client::wasi::filesystem::types::{
            Descriptor, DescriptorFlags, OpenFlags, PathFlags,
        };

        let wasm =
            std::fs::read(fs_passthrough_wasm()).expect("build capabilities/filesystem first");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), b"drop me\n").unwrap();

        let grants = GrantStore::shared();
        let grant = grants.lock().unwrap().issue(
            CapabilityKind::Filesystem(FsRequest {
                roots: vec![PathGrant {
                    path: "/".to_string(),
                    rights: FsRights::READ | FsRights::WRITE,
                }],
            }),
            "filesystem (/)".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        serve_capability(
            &routers,
            &wasm,
            grants.clone(),
            None,
            jail_raw(&grants, dir.path()),
        )
        .await
        .unwrap();
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;

        let root = filesystem::open(&wrpc, &grant)
            .await
            .unwrap()
            .expect("mount with a valid grant");
        let file = Descriptor::open_at(
            &wrpc,
            &root.as_borrow(),
            &PathFlags::empty(),
            "hello.txt",
            &OpenFlags::empty(),
            &DescriptorFlags::READ,
        )
        .await
        .unwrap()
        .expect("open hello.txt");

        // The handle works while it's live.
        let before = Descriptor::read(&wrpc, &file.as_borrow(), 1024, 0)
            .await
            .unwrap();
        assert!(
            before.is_ok(),
            "read must succeed before drop, got {before:?}"
        );

        // Drop the descriptor handle over the resources meta-op (its raw 16-byte handle).
        // The op reports back that it released a live handle.
        let handle: Bytes = AsRef::<Bytes>::as_ref(&file).clone();
        let (removed,) = crate::serve::testing::call::<(Bytes,), (bool,)>(
            &wrpc,
            RESOURCES_INSTANCE,
            "drop",
            (handle,),
        )
        .await
        .expect("drop invocation");
        assert!(removed, "drop should report it released a live handle");

        // The dropped handle no longer resolves: the host can't find it, so a read on
        // the very same descriptor now fails (proving it was evicted, not just closed).
        let after = Descriptor::read(&wrpc, &file.as_borrow(), 1024, 0).await;
        assert!(
            after.is_err(),
            "read after drop must fail (handle released), got {after:?}"
        );

        accept.abort();
    }
}

// ==============================================================================
// Limits outside the guest (m49/7): the framing layer, call parameters, stores
// ==============================================================================
//
// What the daemon relies on wRPC for is tested here, through the daemon's own
// types: `wrpc-core` is not a member of this workspace.

#[cfg(test)]
mod limit_tests {
    use super::*;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;
    use std::time::Duration;
    use tokio::io::AsyncWriteExt as _;

    // --------------------------------------------------------------------------
    // The largest allocation a test makes
    // --------------------------------------------------------------------------

    // What a test of "allocates only what arrived" measures: the largest
    // single allocation made on this thread while armed. A `#[tokio::test]`
    // runs on a current-thread runtime, so whatever it spawns runs on the
    // test's thread too. Unarmed (every other test in
    // this binary), the allocator is the system's plus one thread-local read.
    struct Largest;

    thread_local! {
        static ARMED: Cell<bool> = const { Cell::new(false) };
        static LARGEST: Cell<usize> = const { Cell::new(0) };
    }

    fn note(size: usize) {
        let _ = ARMED.try_with(|armed| {
            if armed.get() {
                let _ = LARGEST.try_with(|largest| largest.set(largest.get().max(size)));
            }
        });
    }

    // SAFETY: every call is forwarded to `System` unchanged.
    unsafe impl GlobalAlloc for Largest {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            note(layout.size());
            unsafe { System.alloc(layout) }
        }
        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            note(layout.size());
            unsafe { System.alloc_zeroed(layout) }
        }
        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            unsafe { System.dealloc(ptr, layout) }
        }
        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            note(new_size);
            unsafe { System.realloc(ptr, layout, new_size) }
        }
    }

    #[global_allocator]
    static ALLOCATOR: Largest = Largest;

    fn arm() {
        LARGEST.with(|l| l.set(0));
        ARMED.with(|a| a.set(true));
    }

    fn disarm() -> usize {
        ARMED.with(|a| a.set(false));
        LARGEST.with(Cell::get)
    }

    // --------------------------------------------------------------------------
    // Frames by hand
    // --------------------------------------------------------------------------

    fn leb128(mut n: u64, out: &mut Vec<u8>) {
        loop {
            let byte = (n & 0x7f) as u8;
            n >>= 7;
            if n == 0 {
                out.push(byte);
                return;
            }
            out.push(byte | 0x80);
        }
    }

    /// A root frame's header: its (empty) path, then the length its data claims.
    fn head(len: u64) -> Vec<u8> {
        let mut out = vec![0];
        leb128(len, &mut out);
        out
    }

    fn frame(data: &[u8]) -> Vec<u8> {
        let mut out = head(data.len() as u64);
        out.extend_from_slice(data);
        out
    }

    /// One accepted invocation whose peer is `peer`, a caller written by
    /// hand; its answer goes nowhere.
    async fn accepted(ours: tokio::io::DuplexStream, max_params: usize) -> Invocation {
        let bounds = icanhaz_client::Bounds {
            max_params,
            ..Default::default()
        };
        Invocation::accept(Box::new(tokio::io::sink()), Box::new(ours), None, bounds)
            .await
            .expect("a header")
            .expect("an invocation")
            .1
    }

    /// The header of an invocation of `f` of `example:limits/api`.
    fn hello() -> Vec<u8> {
        let mut out = vec![1u8];
        for name in ["example:limits/api", "f"] {
            leb128(name.len() as u64, &mut out);
            out.extend_from_slice(name.as_bytes());
        }
        out
    }

    async fn within<T>(what: &str, fut: impl Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(5), fut)
            .await
            .unwrap_or_else(|_| panic!("{what}: no answer within five seconds"))
    }

    // --------------------------------------------------------------------------
    // (A) A claimed length allocates nothing
    // --------------------------------------------------------------------------

    /// Host review of provided, item 6: a value over 16 MiB (a large
    /// component, a big `filesystem.read`) could not be sent at all. The
    /// framing has no such limit now: it is read as it arrives.
    #[tokio::test]
    async fn a_reply_of_twenty_mebibytes_is_sent() {
        struct Big;
        impl wrpc_core::Exports for Big {
            fn handle<T>(
                &self,
                _instance: &str,
                _func: &str,
                srv: T,
            ) -> Result<impl Future<Output = Result<T::Output, ServeError>> + Send + use<T>, T>
            where
                T: wrpc_core::Serve + Send,
            {
                Ok(wrpc_core::serve::<(u32,), (Bytes,), _, _>(
                    srv,
                    |(n,)| async move { Ok((Bytes::from(vec![7u8; n as usize]),)) },
                ))
            }
        }
        let daemon = crate::serve::Daemon::of(
            icanhaz_broker::Services::new().with(|_cx| Big),
            Routers::new(Handles::new()),
            None,
        );
        let (client, _served) =
            crate::serve::testing::serve_daemon(daemon, crate::ReqCtx::default).await;
        let size = (20u32 << 20) + 3;
        let (got,) = within(
            "the reply",
            crate::serve::testing::call::<(u32,), (Bytes,)>(&client, "test:big/api", "f", (size,)),
        )
        .await
        .expect("the whole value arrives");
        assert_eq!(got.len(), size as usize);
    }

    /// A frame that claims 7 MiB (and one that claims 4 GiB less a byte) and
    /// delivers ten bytes costs the receiver what arrived, and ends in an
    /// error, not in ten bytes taken for the parameters.
    #[tokio::test]
    async fn a_frame_is_read_as_it_arrives_not_allocated_from_its_length() {
        for claim in [7u64 << 20, u64::from(u32::MAX)] {
            let (mut peer, ours) = tokio::io::duplex(1 << 16);
            arm();
            peer.write_all(&hello()).await.unwrap();
            peer.write_all(&head(claim)).await.unwrap();
            peer.write_all(b"0123456789").await.unwrap();
            drop(peer);
            let call = accepted(ours, icanhaz_client::MAX_PARAMS).await;
            let codec = Codec {
                enc: wrpc_core::RawCodec,
                dec: wrpc_core::RawCodec,
            };
            let mut reached = false;
            let res = within(
                "the reader",
                call.serve_with(codec, |_params| {
                    reached = true;
                    async { Ok(Vec::new()) }
                }),
            )
            .await;
            let largest = disarm();
            assert!(
                largest < 1 << 20,
                "the receiver allocated {largest} bytes for ten that arrived"
            );
            assert!(
                matches!(res, Err(ServeError::Request(_))),
                "a frame cut short is not a clean end: {res:?}"
            );
            assert!(!reached, "the handler never ran");
        }
    }

    /// A component's parameters are decoded dynamically, from its type: a
    /// list, a string and a list of strings that claim sixteen million
    /// elements in a few bytes allocate for what arrived. (A frame's length
    /// bounds nothing here: the claim is inside it.)
    #[tokio::test]
    async fn a_value_is_decoded_as_it_arrives_not_allocated_from_its_length() {
        let engine = Engine::default();
        let component = Component::new(
            &engine,
            r#"(component
                (type $s (stream u8))
                (import "f" (func
                    (param "a" (list u64)) (param "b" string) (param "c" (list string))))
            )"#,
        )
        .expect("a component");
        let ty = component.component_type();
        let types::ComponentItem::ComponentFunc(f) =
            ty.get_import(&engine, "f").expect("the function").ty
        else {
            panic!("a function");
        };
        for (_, ty) in f.params() {
            let mut dec = TupleDecoder::new(Arc::from([ty.clone()]));
            // 2^24 elements claimed: the longest the decoder admits.
            let mut src = Vec::new();
            leb128(1 << 24, &mut src);
            src.extend_from_slice(&[1, b'x']);
            let mut src = BytesMut::from(&src[..]);
            arm();
            let got = dec.decode(&mut src);
            let largest = disarm();
            assert!(matches!(got, Ok(None)), "{ty:?} waits for the rest");
            // The decoder reserves a mebibyte ahead at most, then grows with
            // what arrives; the claim itself would be 16 MiB or more.
            assert!(largest < 2 << 20, "{ty:?}: {largest} bytes allocated");
            // One more is refused at the length itself.
            let mut over = Vec::new();
            leb128((1 << 24) + 1, &mut over);
            let mut dec = TupleDecoder::new(Arc::from([ty.clone()]));
            assert!(dec.decode(&mut BytesMut::from(&over[..])).is_err());
        }
    }

    // --------------------------------------------------------------------------
    // (B) A cap on a call's parameters
    // --------------------------------------------------------------------------

    /// Past the cap the call is refused as the bytes come, with the caller
    /// still connected and no closing frame sent; at the cap it is served.
    #[tokio::test]
    async fn parameters_past_the_limit_are_refused_as_they_arrive() {
        let codec = || Codec {
            enc: wrpc_core::RawCodec,
            dec: wrpc_core::RawCodec,
        };
        // Everything counts: the header, each frame's own, and the data.
        let mut whole = hello();
        whole.extend(frame(&[7; 600]));
        whole.extend(frame(&[7; 400]));
        whole.extend(frame(&[]));
        let cap = whole.len();

        let (mut peer, ours) = tokio::io::duplex(1 << 16);
        peer.write_all(&whole).await.unwrap();
        let mut got = 0;
        within(
            "exactly the cap",
            accepted(ours, cap).await.serve_with(codec(), |params| {
                got = params.len();
                async { Ok(Vec::new()) }
            }),
        )
        .await
        .expect("at the cap is under it");
        assert_eq!(got, 1000);
        drop(peer);

        let (mut peer, ours) = tokio::io::duplex(1 << 16);
        peer.write_all(&hello()).await.unwrap();
        peer.write_all(&frame(&[7; 600])).await.unwrap();
        peer.write_all(&frame(&[7; 500])).await.unwrap();
        let res = within(
            "the refusal",
            accepted(ours, cap)
                .await
                .serve_with(codec(), |_params| async { Ok(Vec::new()) }),
        )
        .await;
        assert!(matches!(res, Err(ServeError::Request(_))), "{res:?}");
        drop(peer);
    }

    // Read errors reaching the reader (D) are the wRPC crate's to test now
    // (its framing is the one served); that a caller's reset is never taken
    // for the end of its parameters is `mux_tests`'.

    // --------------------------------------------------------------------------
    // Through the router: a store component's call over the cap (m49/7)
    // --------------------------------------------------------------------------

    /// A store component (the greeter) served through its router with the
    /// daemon's cap: a call whose parameters exceed it is
    /// refused before routing (the caller's stub fails, no chain is even
    /// built), and a call under it still works.
    #[tokio::test]
    async fn a_store_component_call_over_the_params_cap_is_refused() {
        use crate::broker::{CapabilityKind, ComponentRequest};

        const IFACE: &str = "example:greeter/greeter@0.1.0";
        let greeter = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/greeter.wasm"
        ))
        .expect("greeter.wasm fixture");
        let dir = tempfile::tempdir().unwrap();
        let components = Arc::new(ComponentStore::new(dir.path().join("components"), None));
        let info = components.add(&greeter, None).await.unwrap();
        let grants = GrantStore::shared();
        let env = crate::components::env_for(&greeter, IFACE).unwrap();
        grants.lock().unwrap().add_environment(IFACE, env).unwrap();
        let token = grants.lock().unwrap().issue(
            CapabilityKind::Component(ComponentRequest {
                provides: IFACE.to_string(),
                provider: Some(info.hash.clone()),
                delegated: Vec::new(),
                source: None,
            }),
            "greeter".to_string(),
            Duration::from_secs(60),
            crate::broker::anonymous_principal(),
        );

        let routers = Routers::new(Handles::new());
        let router = component_router(
            IFACE,
            Arc::clone(&components),
            grants.clone(),
            Arc::new(crate::raw::Raw::new(grants.clone())),
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &greeter)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(IFACE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;
        let greet = |name: String| {
            let wrpc = wrpc.clone();
            let token = token.clone();
            async move {
                crate::serve::testing::call::<(String, String), (Result<String, String>,)>(
                    &wrpc,
                    IFACE,
                    "greet",
                    (token, name),
                )
                .await
                .map(|(r,)| r)
            }
        };

        let chains = || router.chains.read().unwrap().len();
        let huge = "w".repeat(9 << 20);
        let refused = within("the refusal", greet(huge)).await;
        assert!(refused.is_err(), "a 9 MiB call was served");
        assert_eq!(chains(), 0, "refused before routing: no chain was built");
        let reply = within("the call under the cap", greet("world".to_string()))
            .await
            .expect("served");
        assert!(reply.expect("greeted").starts_with("hello, world"));
        assert_eq!(chains(), 1);
        accept.abort();
    }

    // --------------------------------------------------------------------------
    // (C) Every store has a memory limit; a trapped chain is replaced
    // --------------------------------------------------------------------------

    /// The spy, served through the router, asked to allocate 512 MiB: the
    /// call fails (a trap: the store's memory limit). A trap poisons a
    /// wasmtime store, so the router retires the chain: the next call on the
    /// same grant, and one on a fresh grant, run on a fresh chain and work.
    #[tokio::test]
    async fn a_component_growing_past_the_memory_limit_traps_and_the_router_recovers() {
        use crate::broker::{CapabilityKind, ComponentRequest};

        const PROBE: &str = "example:spy/probe@0.1.0";
        let read = |path: &str| {
            std::fs::read(format!("{}/{path}", env!("CARGO_MANIFEST_DIR")))
                .unwrap_or_else(|e| panic!("{path} (scripts/build-wasm.sh): {e}"))
        };
        let spy = read("fixtures/spy.wasm");
        let dir = tempfile::tempdir().unwrap();
        let components = Arc::new(ComponentStore::new(dir.path().join("components"), None));
        // The spy imports inference: the shipped component provides it.
        let inference = components
            .add(
                &read("../capabilities/inference/target/wasm32-wasip2/release/inference_capability.wasm"),
                None,
            )
            .await
            .unwrap();
        components.register_shipped(&inference);
        let info = components.add(&spy, None).await.unwrap();
        let grants = GrantStore::shared();
        let env = crate::components::env_for(&spy, PROBE).unwrap();
        grants.lock().unwrap().add_environment(PROBE, env).unwrap();
        let issue = || {
            grants.lock().unwrap().issue(
                CapabilityKind::Component(ComponentRequest {
                    provides: PROBE.to_string(),
                    provider: Some(info.hash.clone()),
                    delegated: Vec::new(),
                    source: None,
                }),
                "spy".to_string(),
                Duration::from_secs(60),
                crate::broker::anonymous_principal(),
            )
        };
        let token = issue();

        let routers = Routers::new(Handles::new());
        let router = component_router(
            PROBE,
            Arc::clone(&components),
            grants.clone(),
            Arc::new(crate::raw::Raw::new(grants.clone())),
            Arc::clone(routers.handles()),
        )
        .unwrap();
        let ty = Component::new(router.engine(), &spy)
            .unwrap()
            .component_type();
        routers.serve(&router, &ty, Some(PROBE));
        let (wrpc, accept) = crate::serve::testing::serve(&routers, None).await;
        let hoard = |token: String, bytes: u64| {
            let wrpc = wrpc.clone();
            async move {
                let call = crate::serve::testing::call::<(String, u64), (u64,)>(
                    &wrpc,
                    PROBE,
                    "hoard",
                    (token, bytes),
                );
                tokio::time::timeout(Duration::from_secs(60), call)
                    .await
                    .expect("answered in time")
                    .map(|(got,)| got)
            }
        };
        let chain_id = || {
            let chains = router.chains.read().unwrap();
            assert_eq!(chains.len(), 1, "one chain");
            chains[0].id
        };

        assert_eq!(hoard(token.clone(), 1 << 20).await.expect("1 MiB"), 1 << 20);
        let first = chain_id();
        let trapped = hoard(token.clone(), 512 << 20).await;
        assert!(trapped.is_err(), "512 MiB was allocated: {trapped:?}");
        assert_eq!(
            hoard(token.clone(), 1 << 20)
                .await
                .expect("the same grant again"),
            1 << 20
        );
        let second = chain_id();
        assert_ne!(first, second, "the trapped chain was replaced");
        assert_eq!(
            hoard(issue(), 1 << 20).await.expect("a fresh grant"),
            1 << 20
        );
        assert_eq!(chain_id(), second);
        accept.abort();
    }
}
