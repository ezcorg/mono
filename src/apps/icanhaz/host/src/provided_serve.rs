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
// function itself, from the first time an application declares the
// interface, with the provider looked up at each call (the last session of
// the owning application to declare it; `Applications::provider`). Per
// invocation, under one deadline:
//
// 1. read the token (at most `MAX_TOKEN` bytes) and gate the grant: live,
//    `provided`, for this provider and exactly this interface (or this
//    function), with a membrane instance and, where the interface requires
//    one, a pin;
// 2. buffer the remaining parameters (at most `MAX_PARAMS`) to their end,
//    decode them once by the declared WIT (`wit_value`), refuse trailing bytes, and admit the
//    call through the grant store with the arguments bound as the
//    interface's environment declares them (the token never bound);
// 3. forward: a stream the daemon opens on the provider's own connection,
//    the token replaced by the serialised call context, the other parameter
//    bytes exactly as consumed; at most `MAX_IN_FLIGHT` per provider;
// 4. relay the reply (at most `MAX_REPLY`, checked to decode as the
//    function's result) back to the caller.
//
// Any failure (refused, not connected, the provider gone mid-call, the
// deadline) ends the caller's stream without a complete reply, which its
// stub reports as a failed call; the reason is in this log. Telling a
// refusal from an unreachable provider needs a diagnostic channel wRPC does
// not have yet (`docs/next.md`).

use core::task::{Context, Poll};
use core::time::Duration;
use std::io;

use anyhow::Context as _;
use bytes::{Bytes, BytesMut};
use futures::future::BoxFuture;
use tokio_util::codec::Decoder;
use wrpc_core::{Codec, Invoke as _, RawCodec, Receive, ReceiveError, Serve as _, ServeError};

use crate::broker::{AdmitCall, GrantStore};
use crate::wit_value::{self, DecodeError, FuncSig, Ty};
use crate::AppSessions;
use icanhaz_broker::applications::{Applications, Served};
use icanhaz_client::{canonical_instance, CallContext, Dial as _, Holder, Invocation};

use crate::component_serve::{Answer, Names, Owner};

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
    /// Shared with what components serve.
    names: Names,
    /// Parsed signatures by `(interface, declaration digest)`.
    routes: Mutex<HashMap<(String, String), Arc<Route>>>,
    /// Every interface ever declared, by the name a call carries: two
    /// versions of one interface may share it.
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
        names: Names,
    ) -> Self {
        let this = Self {
            inner: Arc::new(ProvidedInner {
                apps: apps.clone(),
                grants,
                sessions,
                links,
                names,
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

    /// `served` was declared: remember its signatures, and answer it from
    /// now on.
    async fn declared(&self, served: Served) -> Result<(), String> {
        let route = route_of(served).map_err(|err| format!("{err:#}"))?;
        let interface = route.served.interface.clone();
        if !self.inner.names.claim(&interface, Owner::Application) {
            return Err(format!(
                "`{interface}` is served by something else on this daemon"
            ));
        }
        let mut funcs: Vec<String> = route.funcs.keys().cloned().collect();
        funcs.sort();
        lock(&self.inner.routes).insert(
            (interface.clone(), route.served.digest.clone()),
            Arc::new(route),
        );
        {
            let mut known = lock(&self.inner.known);
            let versions = known
                .entry(canonical_instance(&interface).into_owned())
                .or_default();
            if !versions.contains(&interface) {
                versions.push(interface.clone());
            }
        }
        tracing::info!(%interface, ?funcs, "serving an application's interface");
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

    /// Answer `call` of `instance#func` with whichever application declared
    /// it, or give it back when none did.
    pub fn answer(
        &self,
        instance: &str,
        func: &str,
        call: Invocation,
    ) -> Result<Answer, Invocation> {
        let Some(versions) = lock(&self.inner.known).get(instance).cloned() else {
            return Err(call);
        };
        let this = self.clone();
        let (instance, func) = (instance.to_string(), func.to_string());
        Ok(Box::pin(async move {
            let deadline = *lock(&this.inner.deadline);
            let outcome = tokio::time::timeout(deadline, this.forward(versions, &func, call))
                .await
                .unwrap_or_else(|_| {
                    Err(ServeError::Handler(io::Error::new(
                        io::ErrorKind::TimedOut,
                        format!("over its {deadline:?} deadline"),
                    )))
                });
            if let Err(err) = &outcome {
                let mut why = err.to_string();
                let mut source = std::error::Error::source(err);
                while let Some(err) = source {
                    why = format!("{why}: {err}");
                    source = err.source();
                }
                #[cfg(test)]
                lock(&FAILURES).push(why.clone());
                tracing::info!(%instance, %func, "forwarded call failed: {why}");
            }
            // Said here, at the level a caller's own failures deserve.
            Ok(())
        }))
    }

    /// One forwarded call, start to finish. A failure ends the caller's
    /// stream without a reply. A caller that resets the call stops it here,
    /// whatever it is at ([`Invocation`]'s `Serve`).
    async fn forward(
        &self,
        versions: Vec<String>,
        func: &str,
        call: Invocation,
    ) -> Result<(), ServeError> {
        let gate = {
            let (this, func) = (self.clone(), func.to_string());
            move |token: &str| this.admit_token(&versions, &func, token)
        };
        let codec = Codec {
            enc: RawCodec,
            dec: ForwardedDecoder {
                gate: Some(Box::new(gate)),
                gated: None,
            },
        };
        call.serve_with(codec, move |(gated, args): (Gated, Bytes)| async move {
            self.relay(func, gated, args)
                .await
                .map_err(io::Error::other)
        })
        .await
    }

    /// What `token` admits a call of `func` to, before anything more of the
    /// call is read: the version of the interface its grant is for, and a
    /// slot among the provider's calls (host review of provided, item 7: a
    /// call past the cap costs no parameters' worth of memory).
    fn admit_token(&self, versions: &[String], func: &str, token: &str) -> anyhow::Result<Gated> {
        let interface = match versions {
            [only] => only,
            many => {
                let granted = lock(&self.inner.grants)
                    .provided_grant(token)
                    .map_err(|d| anyhow::anyhow!("{}", crate::broker::denied_text(&d)))
                    .context("look the grant up")?;
                many.iter()
                    .find(|v| is_for_interface(&granted.request.kind, v))
                    .with_context(|| {
                        format!("the grant is for `{}`, not {many:?}", granted.request.kind)
                    })?
            }
        };
        let route = self.route(interface).with_context(|| {
            format!("nothing serves {interface} (not declared, or its application is gone)")
        })?;
        let sig = route
            .funcs
            .get(func)
            .cloned()
            .with_context(|| format!("{interface} declares no function {func}"))?;
        let grant = self.gate(&route, func, token).context("gate the grant")?;
        let slot = self
            .permit(&route.served.app, token)
            .context("take a slot among the provider's calls")?;
        Ok(Gated {
            token: token.to_string(),
            route,
            sig,
            grant,
            slot,
        })
    }

    /// Admit the call with its arguments, make it at the provider, and
    /// return the provider's reply, checked.
    async fn relay(&self, func: &str, gated: Gated, args: Bytes) -> anyhow::Result<Bytes> {
        let Gated {
            token,
            route,
            sig,
            grant,
            slot,
        } = gated;
        let tys: Vec<&Ty> = sig.params.iter().skip(1).map(|(_, t)| t).collect();
        let values = match wit_value::decode_values(&tys, &args) {
            Ok((values, used)) if used == args.len() => values,
            Ok((_, used)) => anyhow::bail!("{} bytes past the parameters", args.len() - used),
            Err(DecodeError::Incomplete) => anyhow::bail!("the parameters ended early"),
            Err(DecodeError::Invalid(why)) => {
                anyhow::bail!("the parameters do not decode: {why}")
            }
        };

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
        params.extend_from_slice(&args);

        // The provider's own connection (the slot was taken above).
        let provider = self.reach(&route.served).context("reach the provider")?;
        let codec = Codec {
            enc: RawCodec,
            dec: Whole { max: MAX_REPLY },
        };
        let (reply, io) = provider
            .invoke_with(
                codec,
                &canonical_instance(&route.served.interface),
                func,
                params,
            )
            .await
            .context("invoke the provider")?;
        // The whole reply is here; nothing of it is asynchronous.
        drop(io);
        check_reply(&reply, sig.result.as_ref()).context("check the provider's reply")?;
        // The provider has answered: its slot is free before the reply is
        // written (a caller that does not read cannot hold it).
        drop(slot);
        Ok(reply)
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
        let have = ezcap::Kind::new(grant.request.kind.as_str())
            .parse()
            .context("parse the grant's kind")?;
        anyhow::ensure!(
            is_for_interface(&grant.request.kind, &served.interface),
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

    /// A stream to the provider `served` names: on its session's socket, if
    /// that socket is still bound to it, or to its in-memory embedder.
    /// Nothing else is ever sent a forwarded call.
    fn reach(&self, served: &Served) -> anyhow::Result<icanhaz_client::Dialled> {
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
                Ok(icanhaz_client::dial::dialled(async move {
                    Ok((
                        Box::new(stream.tx) as icanhaz_client::BoxTx,
                        Box::new(stream.rx) as icanhaz_client::BoxRx,
                    ))
                }))
            }
            None => Ok(self
                .inner
                .links
                .local(&served.app)
                .with_context(|| format!("`{}` is not embedded here", served.app))?
                .dial()),
        }
    }
}

/// Whether a grant of `kind` is for exactly `interface`, version and all
/// (whole, or one of its functions).
fn is_for_interface(kind: &str, interface: &str) -> bool {
    let (Ok(have), Ok(want)) = (
        ezcap::Kind::new(kind).parse(),
        ezcap::Kind::new(interface).parse(),
    ) else {
        return false;
    };
    have.package == want.package
        && have.interface == want.interface
        && have.version.is_some()
        && have.version == want.version
}

/// A call whose token was admitted: what the rest of it is handled with.
struct Gated {
    token: String,
    route: Arc<Route>,
    sig: Arc<FuncSig>,
    grant: crate::broker::ProvidedGrant,
    slot: Slot,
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

type TokenGate = Box<dyn FnOnce(&str) -> anyhow::Result<Gated> + Send>;

/// Decodes a forwarded call's parameters as far as the daemon needs: the
/// token, gated as soon as it is there, and the rest as the bytes to pass
/// on, once they have all come.
struct ForwardedDecoder {
    gate: Option<TokenGate>,
    /// What the gate returned, and the bytes the token took.
    gated: Option<(Gated, usize)>,
}

impl ForwardedDecoder {
    fn advance(&mut self, src: &[u8]) -> io::Result<()> {
        if self.gated.is_none() {
            let Some((token, len)) = read_token(src).map_err(io::Error::other)? else {
                return Ok(());
            };
            let gate = self
                .gate
                .take()
                .ok_or_else(|| io::Error::other("the call was refused"))?;
            self.gated = Some((gate(token).map_err(io::Error::other)?, len));
        }
        let head = self.gated.as_ref().map_or(0, |(_, len)| *len);
        if src.len() - head > MAX_PARAMS {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("more than {MAX_PARAMS} bytes of parameters"),
            ));
        }
        Ok(())
    }
}

impl Decoder for ForwardedDecoder {
    type Item = (Gated, Bytes);
    type Error = io::Error;

    fn decode(&mut self, src: &mut BytesMut) -> io::Result<Option<Self::Item>> {
        self.advance(src)?;
        Ok(None)
    }

    fn decode_eof(&mut self, src: &mut BytesMut) -> io::Result<Option<Self::Item>> {
        self.advance(src)?;
        let Some((gated, len)) = self.gated.take() else {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "the parameters ended early",
            ));
        };
        let mut params = src.split().freeze();
        Ok(Some((gated, params.split_off(len))))
    }
}

/// Decodes a value to its encoded bytes, all of them, at most `max`.
pub(crate) struct Whole {
    pub(crate) max: usize,
}

impl Whole {
    fn check(&self, src: &BytesMut) -> io::Result<()> {
        if src.len() > self.max {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("a reply longer than {} bytes", self.max),
            ));
        }
        Ok(())
    }
}

impl Decoder for Whole {
    type Item = Bytes;
    type Error = io::Error;

    fn decode(&mut self, src: &mut BytesMut) -> io::Result<Option<Self::Item>> {
        self.check(src)?;
        Ok(None)
    }

    fn decode_eof(&mut self, src: &mut BytesMut) -> io::Result<Option<Self::Item>> {
        self.check(src)?;
        Ok(Some(src.split().freeze()))
    }
}

/// Neither carries a stream or a future: nothing a declared interface may
/// use has one (`wit_value`), so data for one is refused.
macro_rules! receives_nothing_more {
    ($($decoder:ty),+) => {$(
        impl Receive for $decoder {
            fn poll_receive(
                &mut self,
                _cx: &mut Context<'_>,
                _path: &[usize],
                _src: &mut BytesMut,
            ) -> Poll<Result<(), ReceiveError>> {
                Poll::Ready(Err(ReceiveError::UnknownPath))
            }

            fn is_complete(&self) -> bool {
                true
            }
        }
    )+};
}
receives_nothing_more!(ForwardedDecoder, Whole);

/// The token at the head of the parameters: a LEB128 length (at most
/// [`MAX_TOKEN`], refused at the prefix) and that many bytes of UTF-8.
/// Returns it and the bytes it took, or `None` until they have all come.
fn read_token(buf: &[u8]) -> anyhow::Result<Option<(&str, usize)>> {
    // The length prefix: at most two bytes for anything up to 16383.
    let (len, prefix) = match buf {
        [first, ..] if first & 0x80 == 0 => (usize::from(*first), 1),
        [first, second, ..] => {
            anyhow::ensure!(second & 0x80 == 0, "a token longer than {MAX_TOKEN} bytes");
            (usize::from(first & 0x7f) | usize::from(*second) << 7, 2)
        }
        _ => return Ok(None),
    };
    anyhow::ensure!(len <= MAX_TOKEN, "a token longer than {MAX_TOKEN} bytes");
    let Some(token) = buf.get(prefix..prefix + len) else {
        return Ok(None);
    };
    let token = std::str::from_utf8(token).context("the token is not UTF-8")?;
    Ok(Some((token, prefix + len)))
}

/// Check that a provider's whole reply is exactly one value of the
/// function's result type.
fn check_reply(reply: &[u8], result: Option<&Ty>) -> anyhow::Result<()> {
    let tys: Vec<&Ty> = result.into_iter().collect();
    // Checked, not built: the value is never used here, and a 4 MiB reply
    // of one-byte elements is a large tree (item 7).
    match wit_value::check_values(&tys, reply) {
        Ok(used) if used == reply.len() => Ok(()),
        Ok(used) => anyhow::bail!("{} bytes past the reply", reply.len() - used),
        Err(DecodeError::Incomplete) => anyhow::bail!("the provider's reply ended early"),
        Err(DecodeError::Invalid(why)) => {
            anyhow::bail!("the provider's reply does not decode: {why}")
        }
    }
}
