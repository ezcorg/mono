// SPDX-License-Identifier: AGPL-3.0-only
//! Serving: one accepted invocation, and who answers it.
//!
//! Whoever accepts streams (the daemon on each of its transports, an
//! application answering the daemon) reads an invocation's header with
//! [`Invocation::accept`], decides whether its caller may make it, and hands
//! it to its [`Services`]. Those build the handler *for that invocation*,
//! holding its caller: there is no handler without one, and nothing the peer
//! sent has been decoded but the two names in the header.
//!
//! The bounds every invocation is held to live here, once for all of them:
//! until its parameters are decoded it may send at most
//! [`Bounds::max_params`] bytes and take at most [`Bounds::deadline`]. What
//! a stream parameter carries after that is bounded by whoever consumes it.

use core::future::Future;
use core::pin::Pin;
use core::task::{Context, Poll};
use core::time::Duration;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use bytes::BytesMut;
use futures::future::BoxFuture;
use futures::TryStreamExt as _;
use tokio::io::{AsyncRead, AsyncReadExt as _, ReadBuf, Take};
use tokio::sync::Semaphore;
use tokio_util::codec::{Decoder, Encoder, FramedRead, FramedWrite};
use tokio_util::sync::CancellationToken;
use wrpc_core::{
    Codec, Exports, FrameDecoder, FrameEncoder, Framed, Header, HeaderDecodeError, HeaderDecoder,
    Receive, Serve, ServeError, Transmit,
};

use crate::dial::{BoxRx, BoxTx};

/// The most bytes an invocation's header and parameters may take.
pub const MAX_PARAMS: usize = 8 << 20;

/// How long an invocation may take to send its header and parameters.
pub const PARAMS_DEADLINE: Duration = Duration::from_secs(10);

/// What an invocation may send before its parameters are decoded.
#[derive(Clone, Copy, Debug)]
pub struct Bounds {
    pub max_params: usize,
    pub deadline: Duration,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            max_params: MAX_PARAMS,
            deadline: PARAMS_DEADLINE,
        }
    }
}

/// Opened once an invocation's parameters are decoded: its [`Bounds`] end.
#[derive(Clone, Debug, Default)]
pub struct Gate(Arc<AtomicBool>);

impl Gate {
    pub fn open(&self) {
        self.0.store(true, Ordering::Release);
    }

    fn is_open(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}

/// The read half of an [`Invocation`], held to its [`Bounds`] until its
/// [`Gate`] opens.
pub struct Bounded {
    /// Its limit is what is left of [`Bounds::max_params`].
    inner: Take<BoxRx>,
    deadline: Pin<Box<tokio::time::Sleep>>,
    bounds: Bounds,
    gate: Gate,
}

impl AsyncRead for Bounded {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.gate.is_open() {
            // Past the limit, which counted the parameters alone.
            return Pin::new(this.inner.get_mut()).poll_read(cx, buf);
        }
        if this.deadline.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("the parameters took over {:?}", this.bounds.deadline),
            )));
        }
        // An error, where `Take` alone would report the end of the stream.
        if this.inner.limit() == 0 {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("over {} bytes of parameters", this.bounds.max_params),
            )));
        }
        Pin::new(&mut this.inner).poll_read(cx, buf)
    }
}

/// An invocation's frames, once its header is read.
pub type InvocationIo = Framed<Bounded, BoxTx>;

/// One accepted invocation, its header read and nothing else.
pub struct Invocation {
    /// Its frames: parameters in, results out.
    pub io: Box<InvocationIo>,
    /// To be opened when its parameters are decoded. [`Serve`] does.
    pub gate: Gate,
    /// Fired when its caller gave up on it, where the transport can tell.
    pub reset: Option<CancellationToken>,
    /// Who counts its handler while it runs, if anyone.
    pub counted: Option<Arc<Semaphore>>,
}

/// Whether a call failed because as many handlers as its server allows were
/// running ([`Invocation::counted_by`]).
pub fn is_busy(err: &ServeError) -> bool {
    matches!(err, ServeError::Handler(err) if err.kind() == io::ErrorKind::ResourceBusy)
}

impl Invocation {
    /// Run its handler only if `running` has a permit to spare, held until
    /// the reply is written. Taken once the parameters are decoded, so a peer
    /// that sends none (it has [`Bounds::deadline`] to) keeps nobody else's
    /// call out.
    pub fn counted_by(mut self, running: Arc<Semaphore>) -> Self {
        self.counted = Some(running);
        self
    }

    /// Run its handler whatever else is running.
    pub fn uncounted(mut self) -> Self {
        self.counted = None;
        self
    }

    /// Read the header of the invocation arriving on `rx`, or `None` when
    /// the peer ended the stream without sending one.
    ///
    /// One stream carries one invocation here (wRPC would allow several in
    /// turn): every bound on streams is then a bound on calls, and a reset
    /// abandons exactly one. Whatever follows it on the stream is not read.
    pub async fn accept(
        tx: BoxTx,
        rx: BoxRx,
        reset: Option<CancellationToken>,
        bounds: Bounds,
    ) -> Result<Option<(Header, Self)>, HeaderDecodeError> {
        let gate = Gate::default();
        let rx = Bounded {
            inner: rx.take(u64::try_from(bounds.max_params).unwrap_or(u64::MAX)),
            deadline: Box::pin(tokio::time::sleep(bounds.deadline)),
            bounds,
            gate: gate.clone(),
        };
        let mut rx = FramedRead::new(rx, HeaderDecoder::default());
        let Some(header) = rx.try_next().await? else {
            return Ok(None);
        };
        let io = Box::new(Framed {
            tx: FramedWrite::new(tx, FrameEncoder),
            rx: rx.map_decoder(|_| FrameDecoder::default()),
        });
        let call = Self {
            io,
            gate,
            reset,
            counted: None,
        };
        Ok(Some((header, call)))
    }
}

impl core::fmt::Debug for Invocation {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Invocation").finish_non_exhaustive()
    }
}

/// The instance and function an invocation names, read from its first bytes
/// as [`Invocation::accept`] reads them: for whoever has to judge a call
/// before there is one (the daemon at its socket, an application that
/// carries calls for its page). `None` when they do not hold a whole header,
/// which is then to be refused.
pub fn called(first: &[u8]) -> Option<Header> {
    HeaderDecoder::default()
        .decode(&mut BytesMut::from(first))
        .ok()
        .flatten()
}

/// Resolves when `reset` fires; never when the transport has none.
pub async fn until_reset(reset: Option<CancellationToken>) {
    match reset {
        Some(reset) => reset.cancelled().await,
        None => core::future::pending().await,
    }
}

/// The error of a call whose caller gave up on it.
fn abandoned() -> ServeError {
    ServeError::Response(io::Error::new(
        io::ErrorKind::ConnectionReset,
        "the caller abandoned the call",
    ))
}

impl Serve for Invocation {
    type Output = ();

    /// Serves the invocation until it is done or its caller resets it: a
    /// handler waiting a long time for nothing (a long poll, a consent
    /// prompt) is dropped then, instead of running to its own end.
    async fn serve_with<E, D, T, Fut>(
        self,
        codec: Codec<E, D>,
        f: impl FnOnce(D::Item) -> Fut + Send,
    ) -> Result<(), ServeError>
    where
        E: Transmit + Encoder<T, Error = io::Error> + Send + 'static,
        D: Decoder<Error = io::Error> + Receive + Send + 'static,
        D::Item: Send,
        Fut: Future<Output = io::Result<T>> + Send,
    {
        let Self {
            io,
            gate,
            reset,
            counted,
        } = self;
        // Outlives the handler: the permit is given back with the reply sent.
        let held = std::sync::OnceLock::new();
        let slot = &held;
        let served = io.serve_with(codec, move |params| {
            gate.open();
            let admitted = match counted.map(Semaphore::try_acquire_owned) {
                Some(Ok(permit)) => slot.set(permit).is_ok(),
                Some(Err(_)) => false,
                None => true,
            };
            // Not called at all when refused.
            let handler = admitted.then(|| f(params));
            async move {
                match handler {
                    Some(handler) => handler.await,
                    None => Err(io::ErrorKind::ResourceBusy.into()),
                }
            }
        });
        tokio::select! {
            served = served => served,
            () = until_reset(reset) => Err(abandoned()),
        }
    }
}

type Served = BoxFuture<'static, Result<(), ServeError>>;
type Maker<Cx> =
    Arc<dyn Fn(&Cx, &str, &str, Invocation) -> Result<Served, Invocation> + Send + Sync>;

/// The interfaces a server answers, each through a handler made for the one
/// invocation, from its caller `Cx`.
pub struct Services<Cx> {
    makers: Vec<Maker<Cx>>,
    bounds: Bounds,
}

impl<Cx> Clone for Services<Cx> {
    fn clone(&self) -> Self {
        Self {
            makers: self.makers.clone(),
            bounds: self.bounds,
        }
    }
}

impl<Cx> Default for Services<Cx> {
    fn default() -> Self {
        Self {
            makers: Vec::new(),
            bounds: Bounds::default(),
        }
    }
}

impl<Cx> core::fmt::Debug for Services<Cx> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Services")
            .field("interfaces", &self.makers.len())
            .finish()
    }
}

impl<Cx: Clone + 'static> Services<Cx> {
    /// No interfaces: every invocation is unanswered.
    pub fn new() -> Self {
        Self::default()
    }

    /// Also answer what `make` exports, usually the `Exports` of generated
    /// bindings around a handler: `services.with(|cx| Exports(Notes { cx }))`.
    pub fn with<E>(mut self, make: impl Fn(Cx) -> E + Send + Sync + 'static) -> Self
    where
        E: Exports + 'static,
    {
        self.makers.push(Arc::new(move |cx, instance, func, call| {
            let served = make(cx.clone()).handle(instance, func, call)?;
            Ok(Box::pin(served))
        }));
        self
    }

    /// The most bytes of parameters [`Services::serve`] reads of one call
    /// ([`MAX_PARAMS`] unless changed); past it the call is refused.
    pub fn with_max_params(mut self, max_params: usize) -> Self {
        self.bounds.max_params = max_params;
        self
    }

    /// Answer `call` of `instance#func` for `cx`, or give it back when
    /// nothing here exports it.
    pub fn handle(
        &self,
        cx: &Cx,
        instance: &str,
        func: &str,
        mut call: Invocation,
    ) -> Result<Served, Invocation> {
        for make in &self.makers {
            call = match make(cx, instance, func, call) {
                Ok(served) => return Ok(served),
                Err(call) => call,
            };
        }
        Err(call)
    }

    /// Read the invocation arriving on `rx` and answer it for `cx`: all of
    /// serving one stream, for a server that judges no caller itself.
    pub async fn serve(
        &self,
        cx: Cx,
        tx: BoxTx,
        rx: BoxRx,
        reset: Option<CancellationToken>,
    ) -> anyhow::Result<()> {
        use anyhow::Context as _;
        let accepted = Invocation::accept(tx, rx, reset, self.bounds)
            .await
            .context("read the invocation's header")?;
        let Some((Header { instance, name }, call)) = accepted else {
            return Ok(());
        };
        self.handle(&cx, &instance, &name, call)
            .map_err(|_| anyhow::anyhow!("nothing here serves `{instance}#{name}`"))?
            .await
            .with_context(|| format!("serve `{instance}#{name}`"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt as _;

    /// An invocation of `test.f(string)` as `accept` gives it, and the peer's
    /// end of its stream.
    async fn invocation() -> (Invocation, tokio::io::DuplexStream) {
        let (mut peer, ours) = tokio::io::duplex(1024);
        // Version, then the two names: `test`, `f`.
        peer.write_all(b"\x01\x04test\x01f")
            .await
            .expect("the pipe holds the header");
        let (_, call) = Invocation::accept(
            Box::new(tokio::io::sink()),
            Box::new(ours),
            None,
            Bounds::default(),
        )
        .await
        .expect("a header")
        .expect("an invocation");
        (call, peer)
    }

    /// The parameters `("a",)` on the root path, and the root's end.
    const PARAMS: &[u8] = b"\x00\x02\x01a\x00\x00";

    async fn echo(call: Invocation) -> Result<(), ServeError> {
        wrpc_core::serve::<(String,), (String,), _, _>(call, |params| async move { Ok(params) })
            .await
    }

    /// A call whose parameters never come takes no handler's place.
    #[tokio::test]
    async fn a_stalled_call_is_not_counted() {
        let running = Arc::new(Semaphore::new(1));
        let (stalled, _peer) = invocation().await;
        let stalled = tokio::spawn(echo(stalled.counted_by(Arc::clone(&running))));
        tokio::task::yield_now().await;

        let (call, mut peer) = invocation().await;
        peer.write_all(PARAMS).await.expect("the pipe holds them");
        echo(call.counted_by(Arc::clone(&running)))
            .await
            .expect("answered beside the stalled one");
        assert_eq!(running.available_permits(), 1, "given back");
        assert!(!stalled.is_finished(), "it still waits");
        stalled.abort();
    }

    /// With every permit taken a call is refused, its handler never made.
    #[tokio::test]
    async fn a_call_past_the_count_is_refused() {
        let (call, mut peer) = invocation().await;
        peer.write_all(PARAMS).await.expect("the pipe holds them");
        let err = wrpc_core::serve::<(String,), (String,), _, _>(
            call.counted_by(Arc::new(Semaphore::new(0))),
            |_| -> core::future::Ready<io::Result<(String,)>> { panic!("the handler was called") },
        )
        .await
        .expect_err("refused");
        assert!(is_busy(&err), "{err}");
    }
}
