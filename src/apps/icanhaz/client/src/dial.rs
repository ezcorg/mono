// SPDX-License-Identifier: AGPL-3.0-only
//! How every transport here starts an invocation: a byte stream that is
//! opened by its first write.
//!
//! A generated stub encodes its parameters before it returns its future
//! ([`wrpc_core::Invoke`]), while these transports have to reach the daemon
//! first (dial, prove a session, open a stream), which only the future can
//! do. So a transport says how it opens one stream ([`Dial`]) and hands the
//! stub [`Dialled`], whose halves wait for that: nothing is dialled until
//! the call is polled, and a call that is dropped stops dialling.

use core::future::Future;
use core::pin::Pin;
use core::task::{ready, Context, Poll};
use std::io;

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::oneshot;
use wrpc_core::Framed;

/// The read half of a stream, whichever transport carries it.
pub type BoxRx = Box<dyn AsyncRead + Send + Unpin>;
/// The write half of a stream.
pub type BoxTx = Box<dyn AsyncWrite + Send + Unpin>;

/// One invocation's stream, opened when it is first written to. It is a
/// [`wrpc_core::Invoke`], so a generated stub takes it as is.
pub type Dialled = Framed<DialledRx, DialledTx>;

type Opening = Pin<Box<dyn Future<Output = anyhow::Result<(BoxTx, BoxRx)>> + Send>>;

/// A way to reach a daemon (or, from the daemon, an application): one new
/// stream per invocation.
pub trait Dial: Send + Sync {
    /// A stream for one invocation. Opened by its first write.
    fn dial(&self) -> Dialled;
}

/// The stream `opening` resolves to, as a [`Dialled`].
pub fn dialled(
    opening: impl Future<Output = anyhow::Result<(BoxTx, BoxRx)>> + Send + 'static,
) -> Dialled {
    let (give_rx, rx) = oneshot::channel();
    Framed::new(
        DialledTx::Opening(Box::pin(opening), Some(give_rx)),
        DialledRx::Opening(rx),
    )
}

/// The write half of a [`Dialled`]: drives the opening, then writes.
pub enum DialledTx {
    Opening(Opening, Option<oneshot::Sender<BoxRx>>),
    Open(BoxTx),
    /// Opening failed. Its error was returned once, by the write that saw it.
    Failed,
}

impl DialledTx {
    fn poll_open(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<&mut BoxTx>> {
        if let Self::Opening(opening, give_rx) = self {
            match ready!(opening.as_mut().poll(cx)) {
                Ok((tx, rx)) => {
                    if let Some(give_rx) = give_rx.take() {
                        // The reader is gone when the call was dropped; so is
                        // this half, next.
                        let _ = give_rx.send(rx);
                    }
                    *self = Self::Open(tx);
                }
                Err(err) => {
                    *self = Self::Failed;
                    // The whole `anyhow` chain stays reachable from the
                    // stub's error (`session::is_refused` walks it).
                    return Poll::Ready(Err(io::Error::other(
                        err.context("open a stream to the peer"),
                    )));
                }
            }
        }
        Poll::Ready(match self {
            Self::Open(tx) => Ok(tx),
            _ => Err(io::ErrorKind::NotConnected.into()),
        })
    }
}

impl AsyncWrite for DialledTx {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let tx = ready!(self.get_mut().poll_open(cx))?;
        Pin::new(tx).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let tx = ready!(self.get_mut().poll_open(cx))?;
        Pin::new(tx).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let tx = ready!(self.get_mut().poll_open(cx))?;
        Pin::new(tx).poll_shutdown(cx)
    }
}

/// The read half of a [`Dialled`]: waits for the write half to open it.
pub enum DialledRx {
    Opening(oneshot::Receiver<BoxRx>),
    Open(BoxRx),
}

impl AsyncRead for DialledRx {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if let Self::Opening(rx) = this {
            match Pin::new(rx).poll(cx) {
                Poll::Ready(Ok(rx)) => *this = Self::Open(rx),
                // Opening failed. The write half reports why, and an
                // invocation polls this half first, so an error here would
                // hide that one: wait instead. The invocation ends on the
                // write's error.
                Poll::Ready(Err(_)) | Poll::Pending => return Poll::Pending,
            }
        }
        match this {
            Self::Open(rx) => Pin::new(rx).poll_read(cx, buf),
            Self::Opening(_) => Poll::Pending,
        }
    }
}

/// `Invoke` for references to each [`Dial`]: what lets `&client` be passed
/// to a stub. (A blanket `impl for &T` is not allowed for a foreign trait.)
macro_rules! invoke_by_dialling {
    ($($client:ty),+ $(,)?) => {$(
        impl<'a> wrpc_core::Invoke for &'a $client {
            type Invocation<E, D>
                = <$crate::dial::Dialled as wrpc_core::Invoke>::Invocation<E, D>
            where
                E: wrpc_core::Transmit + Send + 'static,
                D: wrpc_core::Receive + Send + 'static;

            fn invoke_with<E, D, T>(
                self,
                codec: wrpc_core::Codec<E, D>,
                instance: &str,
                func: &str,
                params: T,
            ) -> impl core::future::Future<
                Output = Result<(D::Item, Self::Invocation<E, D>), wrpc_core::InvokeError>,
            > + Send
                   + use<'a, E, D, T>
            where
                E: wrpc_core::Transmit
                    + tokio_util::codec::Encoder<T, Error = std::io::Error>
                    + Send
                    + 'static,
                D: tokio_util::codec::Decoder<Error = std::io::Error>
                    + wrpc_core::Receive
                    + Send
                    + 'static,
                D::Item: Send,
            {
                $crate::dial::Dial::dial(self).invoke_with(codec, instance, func, params)
            }
        }
    )+};
}
pub(crate) use invoke_by_dialling;
