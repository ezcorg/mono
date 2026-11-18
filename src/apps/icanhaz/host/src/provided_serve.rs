// SPDX-License-Identifier: AGPL-3.0-only
//! Serving what an application provides (`provided.md`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use icanhaz_client::wire::Link;
use icanhaz_client::LocalProvider;

// ==============================================================================
// Where providers are reached
// ==============================================================================

/// Every connection a forwarded call could be opened on: each WebSocket
/// while it lives (by connection id), and each in-memory transport's
/// embedder (by application name: it has no connection id). Which of them
/// is sent a given call is the route's decision, made per call against the
/// application the connection is bound to now.
#[derive(Clone, Default)]
pub struct Links {
    inner: Arc<Mutex<LinksInner>>,
}

#[derive(Default)]
struct LinksInner {
    sockets: HashMap<u64, Arc<Link>>,
    local: HashMap<String, LocalProvider>,
}

impl std::fmt::Debug for Links {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let inner = self.inner();
        f.debug_struct("Links")
            .field("sockets", &inner.sockets.len())
            .field("local", &inner.local.keys().collect::<Vec<_>>())
            .finish()
    }
}

impl Links {
    fn inner(&self) -> std::sync::MutexGuard<'_, LinksInner> {
        // Plain maps: a panic while holding one cannot leave it half-updated.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A WebSocket came up as connection `conn`.
    pub fn add_socket(&self, conn: u64, link: Arc<Link>) {
        self.inner().sockets.insert(conn, link);
    }

    /// Connection `conn` closed.
    pub fn remove_socket(&self, conn: u64) {
        self.inner().sockets.remove(&conn);
    }

    /// The in-memory transport naming `app` reaches its embedder through
    /// `provider`.
    pub fn add_local(&self, app: &str, provider: LocalProvider) {
        self.inner().local.insert(app.to_string(), provider);
    }

    /// The socket of connection `conn`, while it lives.
    pub fn socket(&self, conn: u64) -> Option<Arc<Link>> {
        self.inner().sockets.get(&conn).cloned()
    }

    /// The in-memory embedder named `app`.
    pub fn local(&self, app: &str) -> Option<LocalProvider> {
        self.inner().local.get(app).cloned()
    }
}

// ==============================================================================
// The route
// ==============================================================================
//
// A caller invokes `proxy:host/plugin-storage@0.1.0#get` at the daemon
// as it would any capability, its grant token first. The daemon serves that
// function itself: one dispatcher per served function per transport,
// registered the first time any application declares the interface (wRPC
// cannot unregister a function, and refuses a second registration), with
// the provider looked up at each call (the last session of the owning
// application to declare it; `Applications::provider`). Per invocation, on
// its own task from the first byte and under one deadline:
//
// 1. read the token (at most `MAX_TOKEN` bytes) and gate the grant: live,
//    `provided`, for this provider and exactly this interface (or this
//    function), with a membrane instance and, where the interface requires
//    one, a pin;
// 2. buffer the remaining parameters (at most `MAX_PARAMS`), decode them by
//    the declared WIT (`wit_value`), refuse trailing bytes, and admit the
//    call through the grant store with the arguments bound as the
//    interface's environment declares them (the token never bound);
// 3. forward: a stream the daemon opens on the provider's own connection,
//    the token replaced by the serialised call context, the other parameter
//    bytes exactly as consumed; at most `MAX_IN_FLIGHT` per provider;
// 4. relay the reply (at most `MAX_REPLY`, checked to decode as the
//    function's result) back to the caller through the frame codec.
//
// Any failure (refused, not connected, the provider gone mid-call, the
// deadline) ends the caller's stream without a complete reply, which its
// stub reports as a failed call; the reason is in this log. Telling a
// refusal from an unreachable provider needs a diagnostic channel wRPC does
// not have yet (`docs/next.md`).

use core::time::Duration;
use std::collections::HashSet;

use anyhow::Context as _;
use bytes::Bytes;
use futures::future::BoxFuture;
use futures::StreamExt as _;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::task::JoinSet;
use wrpc_transport::Invoke as _;

use crate::broker::{AdmitCall, GrantStore};
use crate::wit_value::{self, DecodeError, FuncSig, Ty};
use crate::AppSessions;
use icanhaz_broker::applications::{Applications, Served};
use icanhaz_client::{CallContext, Holder};

/// The longest grant token a forwarded call may carry.
pub const MAX_TOKEN: usize = 128;
/// The most parameter bytes (after the token) a forwarded call may carry.
pub const MAX_PARAMS: usize = 1 << 20;
/// The most reply bytes a provider may answer with.
pub const MAX_REPLY: usize = 4 << 20;
/// Forwarded calls in flight to one provider at once; one more fails at once.
pub const MAX_IN_FLIGHT: usize = 64;
/// Of those, at most this many for one grant (host review of provided,
/// item 9): one holder cannot take every slot.
pub const MAX_IN_FLIGHT_PER_GRANT: usize = 16;
/// One deadline over a forwarded call: reading its parameters, the forward,
/// and the reply.
pub const DEADLINE: Duration = Duration::from_secs(10);
/// Decode attempts while parameters arrive: a stub sends them in one frame
/// (one attempt); a caller dribbling bytes is refused after this many.
const MAX_DECODE_ATTEMPTS: usize = 32;

/// Why each forwarded call failed, as this log says it: what a test reads
/// to tell the gate's refusal from any other (the caller sees only an
/// unanswered call).
#[cfg(test)]
pub(crate) static FAILURES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The served functions of one declaration of one interface.
struct Route {
    served: Served,
    funcs: HashMap<String, Arc<FuncSig>>,
}

/// Registers one served interface's functions on one transport's server,
/// those it has not registered yet.
type Sink =
    Arc<dyn Fn(String, Vec<String>) -> BoxFuture<'static, Result<(), String>> + Send + Sync>;

/// What serves the interfaces applications provide, shared by every
/// transport.
#[derive(Clone)]
pub struct ProvidedServe {
    inner: Arc<ProvidedInner>,
}

struct ProvidedInner {
    apps: Applications,
    grants: Arc<Mutex<GrantStore>>,
    sessions: AppSessions,
    links: Links,
    sinks: Mutex<Vec<Sink>>,
    /// Parsed signatures by `(interface, declaration digest)`.
    routes: Mutex<HashMap<(String, String), Arc<Route>>>,
    /// Every interface ever served, with its function names: what a
    /// transport that comes up later registers.
    known: Mutex<HashMap<String, Vec<String>>>,
    /// Forwarded calls in flight, per providing application.
    in_flight: Mutex<HashMap<String, Arc<tokio::sync::Semaphore>>>,
    deadline: Mutex<Duration>,
}

impl ProvidedServe {
    /// The route over `apps`' declarations and `grants`, reaching providers
    /// through `links` on the sockets `sessions` bound. Registers itself
    /// with `apps`, so every later `declare` with `serve` is served before
    /// it replies.
    pub fn new(
        apps: Applications,
        grants: Arc<Mutex<GrantStore>>,
        sessions: AppSessions,
        links: Links,
    ) -> Self {
        let this = Self {
            inner: Arc::new(ProvidedInner {
                apps: apps.clone(),
                grants,
                sessions,
                links,
                sinks: Mutex::new(Vec::new()),
                routes: Mutex::new(HashMap::new()),
                known: Mutex::new(HashMap::new()),
                in_flight: Mutex::new(HashMap::new()),
                deadline: Mutex::new(DEADLINE),
            }),
        };
        let hook = {
            // Weak: the hook lives in `apps`, which this holds.
            let weak = Arc::downgrade(&this.inner);
            Arc::new(
                move |served: Served| -> BoxFuture<'static, Result<(), String>> {
                    let weak = weak.clone();
                    Box::pin(async move {
                        match weak.upgrade() {
                            Some(inner) => ProvidedServe { inner }.declared(served).await,
                            None => Err("the daemon is stopping".to_string()),
                        }
                    })
                },
            )
        };
        apps.on_served(hook);
        this
    }

    /// The deadline over each forwarded call ([`DEADLINE`] unless changed).
    pub fn with_deadline(self, deadline: Duration) -> Self {
        *lock(&self.inner.deadline) = deadline;
        self
    }

    /// Where providers are reached.
    pub fn links(&self) -> &Links {
        &self.inner.links
    }

    /// Serve every interface declared so far, and every one declared later,
    /// on `srv` (one transport's server).
    pub async fn attach<S>(&self, srv: Arc<S>)
    where
        S: wrpc_transport::Serve + Send + Sync + 'static,
    {
        let registered: Arc<tokio::sync::Mutex<(HashSet<String>, JoinSet<()>)>> =
            Arc::new(tokio::sync::Mutex::new((HashSet::new(), JoinSet::new())));
        let sink: Sink = {
            let this = self.clone();
            Arc::new(move |instance: String, funcs: Vec<String>| {
                let this = this.clone();
                let srv = Arc::clone(&srv);
                let registered = Arc::clone(&registered);
                Box::pin(async move {
                    let mut registered = registered.lock().await;
                    let (names, dispatchers) = &mut *registered;
                    for func in funcs {
                        let key = format!("{instance}#{func}");
                        if names.contains(&key) {
                            continue;
                        }
                        match srv.serve(&instance, &func, Arc::from([])).await {
                            Ok(invocations) => {
                                names.insert(key);
                                dispatchers.spawn(this.clone().dispatch(
                                    instance.clone(),
                                    func,
                                    invocations,
                                ));
                            }
                            Err(err) => {
                                tracing::warn!(?err, %instance, %func, "a served function was not registered");
                                return Err(format!("`{instance}#{func}` is served by something else on this daemon"));
                            }
                        }
                    }
                    Ok(())
                })
            })
        };
        let known: Vec<(String, Vec<String>)> = lock(&self.inner.known)
            .iter()
            .map(|(i, f)| (i.clone(), f.clone()))
            .collect();
        for (instance, funcs) in known {
            if let Err(why) = sink(instance, funcs).await {
                tracing::warn!("a transport does not serve an application's interface: {why}");
            }
        }
        lock(&self.inner.sinks).push(sink);
    }

    /// `served` was declared: remember its signatures and register its
    /// functions on every transport.
    async fn declared(&self, served: Served) -> Result<(), String> {
        let route = route_of(served).map_err(|err| format!("{err:#}"))?;
        let instance = route.served.interface.clone();
        let mut funcs: Vec<String> = route.funcs.keys().cloned().collect();
        funcs.sort();
        lock(&self.inner.routes).insert(
            (instance.clone(), route.served.digest.clone()),
            Arc::new(route),
        );
        {
            let mut known = lock(&self.inner.known);
            let entry = known.entry(instance.clone()).or_default();
            for f in &funcs {
                if !entry.contains(f) {
                    entry.push(f.clone());
                }
            }
        }
        let sinks: Vec<Sink> = lock(&self.inner.sinks).clone();
        for sink in sinks {
            sink(instance.clone(), funcs.clone()).await?;
        }
        tracing::info!(interface = %instance, ?funcs, "serving an application's interface");
        Ok(())
    }

    /// The current route for `interface`, its signatures parsed once per
    /// declaration.
    fn route(&self, interface: &str) -> Option<Arc<Route>> {
        let served = self.inner.apps.provider(interface)?;
        let key = (interface.to_string(), served.digest.clone());
        if let Some(route) = lock(&self.inner.routes).get(&key) {
            // The declaration's signatures, the latest session's connection.
            if route.served.conn == served.conn {
                return Some(Arc::clone(route));
            }
            let moved = Route {
                funcs: route.funcs.clone(),
                served,
            };
            let moved = Arc::new(moved);
            lock(&self.inner.routes).insert(key, Arc::clone(&moved));
            return Some(moved);
        }
        let route = Arc::new(route_of(served).ok()?);
        lock(&self.inner.routes).insert(key, Arc::clone(&route));
        Some(route)
    }

    /// Drain one served function's invocations on one transport: each on
    /// its own task, at once.
    async fn dispatch<C, St>(self, instance: String, func: String, invocations: St)
    where
        C: Send + 'static,
        St: futures::Stream<
                Item = anyhow::Result<(
                    C,
                    wrpc_transport::frame::Outgoing,
                    wrpc_transport::frame::Incoming,
                )>,
            > + Send
            + 'static,
    {
        let mut calls = JoinSet::new();
        let mut invocations = std::pin::pin!(invocations);
        while let Some(inv) = invocations.next().await {
            while calls.try_join_next().is_some() {}
            let (_cx, tx, rx) = match inv {
                Ok(inv) => inv,
                Err(err) => {
                    tracing::warn!(?err, %instance, %func, "a forwarded invocation was not accepted");
                    continue;
                }
            };
            let this = self.clone();
            let (instance, func) = (instance.clone(), func.clone());
            calls.spawn(async move {
                let deadline = *lock(&this.inner.deadline);
                let outcome =
                    tokio::time::timeout(deadline, this.forward(&instance, &func, tx, rx)).await;
                match outcome {
                    Ok(Ok(())) => {}
                    Ok(Err(err)) => {
                        #[cfg(test)]
                        lock(&FAILURES).push(format!("{err:#}"));
                        tracing::info!(%instance, %func, "forwarded call failed: {err:#}")
                    }
                    Err(_) => {
                        tracing::info!(%instance, %func, "forwarded call failed: over its {deadline:?} deadline")
                    }
                }
            });
        }
    }

    /// One forwarded call, start to finish. Dropping `tx` without a reply
    /// is how every failure reaches the caller.
    async fn forward(
        &self,
        instance: &str,
        func: &str,
        mut tx: wrpc_transport::frame::Outgoing,
        mut rx: wrpc_transport::frame::Incoming,
    ) -> anyhow::Result<()> {
        // The token first: its length is known from the first bytes, and a
        // long one is refused before more is read.
        let mut buf = Vec::new();
        let (token, token_len) = read_token(&mut rx, &mut buf)
            .await
            .context("read the grant token")?;
        let route = self.route(instance).with_context(|| {
            format!("nothing serves {instance} (not declared, or its application is gone)")
        })?;
        let sig = route
            .funcs
            .get(func)
            .cloned()
            .with_context(|| format!("{instance} declares no function {func}"))?;
        let grant = self.gate(&route, func, &token).context("gate the grant")?;
        // A slot among the provider's calls before anything more is read
        // (host review of provided, item 7): a call past the cap costs no
        // parameters' worth of memory.
        let permit = self
            .permit(&route.served.app, &token)
            .context("take a slot among the provider's calls")?;

        // Then the rest of the parameters, decoded by the declared WIT.
        let tys: Vec<&Ty> = sig.params.iter().skip(1).map(|(_, t)| t).collect();
        let (values, used) = read_params(&mut rx, &mut buf, token_len, &tys)
            .await
            .context("read the parameters")?;
        let args = &buf[token_len..token_len + used];

        // Admission, with the arguments as the interface's environment names
        // them, under the store's lock only for this.
        let mut call = AdmitCall::new(func).bytes(i64::try_from(args.len()).unwrap_or(i64::MAX));
        // `values` are the parameters after the token, so bound from the
        // second parameter on: the token is never bound.
        let bound = wit_value::bind(&sig.params[1..], &values, 0);
        if let Some((name, key)) = wit_value::duplicate_key(&bound) {
            anyhow::bail!("`{name}` carries the key `{key}` more than once");
        }
        for (name, val) in bound {
            call = call.arg(&name, val);
        }
        lock(&self.inner.grants)
            .admit(&token, call)
            .map_err(|d| anyhow::anyhow!("denied: {}", crate::broker::denied_text(&d)))
            .context("admit the call")?;

        // A caller that resets from here on (gave up) stops the forward: the
        // read half is watched while the provider works.
        let caller_gone = async move {
            let mut scratch = [0u8; 256];
            loop {
                match rx.read(&mut scratch).await {
                    // The caller finished sending: nothing more to watch.
                    Ok(0) => futures::future::pending::<()>().await,
                    // Bytes past the parameters: ignored.
                    Ok(_) => continue,
                    Err(_) => return,
                }
            }
        };

        // The provider's own connection (the slot was taken above).
        let context = CallContext {
            v: CallContext::VERSION,
            pinned: grant.request.pinned.clone(),
            holder: Holder {
                kind: grant.holder_kind.clone(),
                id: grant.holder_id.clone(),
            },
            grant: CallContext::grant_digest(&token),
        }
        .to_json();
        let mut params = Vec::with_capacity(context.len() + 5 + args.len());
        wit_value::encode_value(&Ty::String, &wit_value::Value::String(context), &mut params);
        params.extend_from_slice(args);
        let params = Bytes::from(params);
        let result_ty = sig.result.clone();
        let relay = async {
            let (provider_tx, mut provider_rx) = self
                .invoke_provider(&route.served, instance, func, params)
                .await
                .context("reach the provider")?;
            let reply = read_reply(&mut provider_rx, result_ty.as_ref())
                .await
                .context("read the provider's reply")?;
            drop(provider_tx);
            // The provider has answered: its slot is free before the reply
            // is written (a caller that does not read cannot hold it).
            drop(permit);
            tx.write_all(&reply)
                .await
                .context("relay the reply to the caller")?;
            anyhow::Ok(())
        };
        tokio::select! {
            res = relay => res.context("forward the call")?,
            () = caller_gone => anyhow::bail!("the caller went away"),
        }
        Ok(())
    }

    /// The grant `token`, gated for `func` of `route`: what the context
    /// tells the provider of it.
    fn gate(
        &self,
        route: &Route,
        func: &str,
        token: &str,
    ) -> anyhow::Result<crate::broker::ProvidedGrant> {
        let grant = lock(&self.inner.grants)
            .provided_grant(token)
            .map_err(|d| anyhow::anyhow!("{}", crate::broker::denied_text(&d)))
            .context("look the grant up")?;
        let served = &route.served;
        anyhow::ensure!(
            grant.request.app == served.app,
            "the grant is for `{}`'s interfaces, not `{}`'s",
            grant.request.app,
            served.app
        );
        let want = ezcap::Kind::new(served.interface.as_str())
            .parse()
            .context("parse the served interface")?;
        let have = ezcap::Kind::new(grant.request.kind.as_str())
            .parse()
            .context("parse the grant's kind")?;
        anyhow::ensure!(
            have.package == want.package
                && have.interface == want.interface
                && have.version.is_some()
                && have.version == want.version,
            "the grant is for `{}`, not `{}`",
            grant.request.kind,
            served.interface
        );
        anyhow::ensure!(
            have.path.is_empty() || have.path == [func.to_string()],
            "the grant is for `{}`, not `{func}`",
            grant.request.kind
        );
        // The declaration the grant's scope was checked against is the one
        // whose signatures decode this call: a grant from before the
        // application declared changed WIT names another digest, and its
        // clause would read arguments laid out by the old one.
        anyhow::ensure!(
            served.admits_grant_of(grant.request.declaration.as_deref()),
            "the grant was checked against another declaration of {} than the one served now",
            served.interface
        );
        anyhow::ensure!(
            !served.pin_required || grant.request.pinned.is_some(),
            "{} requires a pinned grant",
            served.interface
        );
        Ok(grant)
    }

    /// A slot among the provider's calls in flight, or a refusal at once.
    /// A slot among `app`'s calls in flight and one among `token`'s share
    /// of them (item 9), or a refusal at once.
    fn permit(&self, app: &str, token: &str) -> anyhow::Result<Slot> {
        let (provider, grant) = {
            let mut in_flight = lock(&self.inner.in_flight);
            // Forget idle grants' shares now and then: a share whose every
            // permit is back holds nothing.
            if in_flight.len() > 4096 {
                in_flight.retain(|key, s| {
                    !key.starts_with("grant:") || s.available_permits() < MAX_IN_FLIGHT_PER_GRANT
                });
            }
            let provider = Arc::clone(
                in_flight
                    .entry(format!("app:{app}"))
                    .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(MAX_IN_FLIGHT))),
            );
            let grant = Arc::clone(
                in_flight
                    .entry(format!("grant:{}", CallContext::grant_digest(token)))
                    .or_insert_with(|| {
                        Arc::new(tokio::sync::Semaphore::new(MAX_IN_FLIGHT_PER_GRANT))
                    }),
            );
            (provider, grant)
        };
        let grant = grant.try_acquire_owned().map_err(|_| {
            anyhow::anyhow!("this grant has {MAX_IN_FLIGHT_PER_GRANT} calls in flight")
        })?;
        let provider = provider
            .try_acquire_owned()
            .map_err(|_| anyhow::anyhow!("`{app}` has {MAX_IN_FLIGHT} calls in flight"))?;
        Ok(Slot {
            _provider: provider,
            _grant: grant,
        })
    }

    /// Invoke `instance#func` on the provider `served` names: a stream on
    /// its session's socket, if that socket is still bound to it, or its
    /// in-memory embedder. Nothing else is ever sent a forwarded call.
    async fn invoke_provider(
        &self,
        served: &Served,
        instance: &str,
        func: &str,
        params: Bytes,
    ) -> anyhow::Result<(
        wrpc_transport::frame::Outgoing,
        wrpc_transport::frame::Incoming,
    )> {
        let paths: &[&[Option<usize>]] = &[];
        match served.conn {
            Some(conn) => {
                // Bound to the application now (a socket that was never
                // proved, or proved for someone else, is not), and served
                // without an origin (`serve_ws_mux` registers no other).
                anyhow::ensure!(
                    self.inner.sessions.app_of(conn).as_deref() == Some(served.app.as_str()),
                    "`{}`'s session is not connected",
                    served.app
                );
                let link = self
                    .inner
                    .links
                    .socket(conn)
                    .with_context(|| format!("`{}`'s session is not connected", served.app))?;
                let stream = link.open().context("open a stream to the provider")?;
                wrpc_transport::frame::invoke(stream.tx, stream.rx, instance, func, params, paths)
                    .await
                    .context("invoke the provider")
            }
            None => {
                let provider = self
                    .inner
                    .links
                    .local(&served.app)
                    .with_context(|| format!("`{}` is not embedded here", served.app))?;
                provider
                    .invoke((), instance, func, params, paths)
                    .await
                    .context("invoke the embedded provider")
            }
        }
    }
}

/// A forwarded call's places among its provider's and its grant's calls in
/// flight, given back when dropped.
struct Slot {
    _provider: tokio::sync::OwnedSemaphorePermit,
    _grant: tokio::sync::OwnedSemaphorePermit,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    // Plain maps and a duration: a panic while holding one cannot leave it
    // half-updated in a way later readers would misread.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The parsed functions of `served`'s interface.
fn route_of(served: Served) -> anyhow::Result<Route> {
    let iface = served
        .resolve
        .interfaces
        .get(served.iface)
        .context("the declaration's interface")?;
    let mut funcs = HashMap::new();
    for (name, f) in &iface.functions {
        let sig = wit_value::sig_of(&served.resolve, f)
            .map_err(|e| anyhow::anyhow!("{name}: {e}"))
            .context("read a served function's signature")?;
        funcs.insert(name.clone(), Arc::new(sig));
    }
    Ok(Route { served, funcs })
}

/// Read more of `rx` into `buf`: at least one byte (or the end), then
/// whatever else is already there, never past `cap` bytes in all. `Ok(false)`
/// at the end of input.
async fn fill(
    rx: &mut wrpc_transport::frame::Incoming,
    buf: &mut Vec<u8>,
    cap: usize,
) -> anyhow::Result<bool> {
    use futures::FutureExt as _;
    let mut chunk = [0u8; 16 * 1024];
    anyhow::ensure!(buf.len() < cap, "more than {cap} bytes");
    let room = (cap - buf.len()).min(chunk.len());
    let n = rx.read(&mut chunk[..room]).await.context("read")?;
    if n == 0 {
        return Ok(false);
    }
    buf.extend_from_slice(&chunk[..n]);
    // What is already buffered, without waiting: one decode attempt per
    // burst, not per frame.
    while buf.len() < cap {
        let room = (cap - buf.len()).min(chunk.len());
        match rx.read(&mut chunk[..room]).now_or_never() {
            Some(Ok(0)) | None => break,
            Some(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
            Some(Err(e)) => return Err(e).context("read"),
        }
    }
    Ok(true)
}

/// The token at the head of the parameters: a LEB128 length (at most
/// [`MAX_TOKEN`], refused at the prefix) and that many bytes of UTF-8.
/// Returns it and the bytes it took.
async fn read_token(
    rx: &mut wrpc_transport::frame::Incoming,
    buf: &mut Vec<u8>,
) -> anyhow::Result<(String, usize)> {
    let cap = MAX_TOKEN + 2 + MAX_PARAMS;
    loop {
        // The length prefix: at most two bytes for anything up to 16383.
        if let Some(&first) = buf.first() {
            let (len, prefix) = if first & 0x80 == 0 {
                (usize::from(first), 1)
            } else if let Some(&second) = buf.get(1) {
                anyhow::ensure!(second & 0x80 == 0, "a token longer than {MAX_TOKEN} bytes");
                (usize::from(first & 0x7f) | usize::from(second) << 7, 2)
            } else {
                (0, 0)
            };
            if prefix > 0 {
                anyhow::ensure!(len <= MAX_TOKEN, "a token longer than {MAX_TOKEN} bytes");
                if buf.len() >= prefix + len {
                    let token = std::str::from_utf8(&buf[prefix..prefix + len])
                        .context("the token is not UTF-8")?;
                    return Ok((token.to_string(), prefix + len));
                }
            }
        }
        anyhow::ensure!(
            fill(rx, buf, cap).await.context("read the token")?,
            "the parameters ended early"
        );
    }
}

/// The parameters after the token, decoded by `tys`: buffered up to
/// [`MAX_PARAMS`], decoded as bytes arrive, every byte consumed (trailing
/// bytes refused). Returns the values and the bytes they took.
async fn read_params(
    rx: &mut wrpc_transport::frame::Incoming,
    buf: &mut Vec<u8>,
    from: usize,
    tys: &[&Ty],
) -> anyhow::Result<(Vec<wit_value::Value>, usize)> {
    let cap = from + MAX_PARAMS;
    for _ in 0..MAX_DECODE_ATTEMPTS {
        match wit_value::decode_values(tys, &buf[from..]) {
            Ok((values, used)) => {
                anyhow::ensure!(
                    from + used == buf.len(),
                    "{} bytes past the parameters",
                    buf.len() - from - used
                );
                return Ok((values, used));
            }
            Err(DecodeError::Invalid(why)) => anyhow::bail!("the parameters do not decode: {why}"),
            Err(DecodeError::Incomplete) => {
                anyhow::ensure!(
                    fill(rx, buf, cap).await.context("read the parameters")?,
                    "the parameters ended early"
                );
            }
        }
    }
    anyhow::bail!("the parameters arrived in more than {MAX_DECODE_ATTEMPTS} pieces")
}

/// The provider's whole reply (until it ends its output), at most
/// [`MAX_REPLY`] bytes, checked to be exactly one value of the function's
/// result type.
async fn read_reply(
    rx: &mut wrpc_transport::frame::Incoming,
    result: Option<&Ty>,
) -> anyhow::Result<Vec<u8>> {
    let mut reply = Vec::new();
    while fill(rx, &mut reply, MAX_REPLY + 1)
        .await
        .context("read the reply")?
    {
        anyhow::ensure!(
            reply.len() <= MAX_REPLY,
            "a reply longer than {MAX_REPLY} bytes"
        );
    }
    let tys: Vec<&Ty> = result.into_iter().collect();
    // Checked, not built: the value is never used here, and a 4 MiB reply
    // of one-byte elements is a large tree (item 7).
    match wit_value::check_values(&tys, &reply) {
        Ok(used) if used == reply.len() => Ok(reply),
        Ok(used) => anyhow::bail!("{} bytes past the reply", reply.len() - used),
        Err(DecodeError::Incomplete) => anyhow::bail!("the provider's reply ended early"),
        Err(DecodeError::Invalid(why)) => {
            anyhow::bail!("the provider's reply does not decode: {why}")
        }
    }
}
