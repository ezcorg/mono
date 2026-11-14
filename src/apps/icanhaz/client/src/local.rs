// SPDX-License-Identifier: AGPL-3.0-only
//! The in-memory transport: a daemon embedded in the same process as its
//! client, with no socket between them.
//!
//! Each invocation is one `tokio::io::duplex` pair. The client keeps one end
//! and runs the wRPC frame codec over it; the other end is handed to the
//! daemon over a channel, and the daemon's server accepts it as it would an
//! accepted TCP connection. Nothing about the connection is serialised and
//! nothing touches the kernel: what is left is the cost of the wRPC encoding
//! itself, which is what the benchmark's local column measures.
//!
//! Who is calling is not a question here: only code in this process holds a
//! [`LocalClient`], so the daemon names the caller from the listener it was
//! given (the embedder's application name), not from anything the client says.
//!
//! The other direction is the same in reverse: an embedder that serves an
//! interface through the daemon ([`LocalClient::serve`]) is handed a duplex
//! per forwarded call, which the daemon opens through
//! [`LocalListener::provider`].

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use futures::StreamExt as _;
use tokio::io::DuplexStream;
use tokio::sync::mpsc;
use wrpc_transport::Invoke;

/// The per-invocation buffer each direction of a duplex holds before a
/// writer waits for the reader. Large enough that a 64 KiB argument is one
/// write, small enough that a thousand calls in flight stay a few hundred MiB
/// below the worst case.
const DUPLEX_BUFFER: usize = 64 * 1024;

/// How many invocations may be waiting for the daemon to pick them up before
/// a caller waits too. A daemon that has stopped accepting is then felt as
/// backpressure (and the caller's deadline), not as unbounded memory.
const PENDING: usize = 256;

/// The daemon's end of one invocation.
pub type LocalStream = DuplexStream;

/// The client half of [`local_pair`]: cloneable, one invocation per call.
#[derive(Clone)]
pub struct LocalClient {
    to_daemon: mpsc::Sender<LocalStream>,
    /// The daemon's forwarded calls, until [`LocalClient::serve`] takes them.
    from_daemon: Arc<Mutex<Option<mpsc::Receiver<LocalStream>>>>,
    serving: Arc<AtomicBool>,
}

/// The daemon half of [`local_pair`]: every invocation's server end, in order.
pub struct LocalListener {
    from_clients: mpsc::Receiver<LocalStream>,
    provider: LocalProvider,
}

/// How the daemon invokes what the embedder serves: one duplex per call,
/// handed to the embedder's [`crate::ProvidedServer`]. Fails at once when the
/// embedder serves nothing or has gone.
#[derive(Clone)]
pub struct LocalProvider {
    to_client: mpsc::Sender<LocalStream>,
    serving: Arc<AtomicBool>,
}

/// A connected in-memory client and listener. Give the listener to the
/// daemon (`DaemonConfig::local`), keep the client.
pub fn local_pair() -> (LocalClient, LocalListener) {
    let (to_daemon, from_clients) = mpsc::channel(PENDING);
    let (to_client, from_daemon) = mpsc::channel(PENDING);
    let serving = Arc::new(AtomicBool::new(false));
    (
        LocalClient {
            to_daemon,
            from_daemon: Arc::new(Mutex::new(Some(from_daemon))),
            serving: Arc::clone(&serving),
        },
        LocalListener {
            from_clients,
            provider: LocalProvider { to_client, serving },
        },
    )
}

impl LocalListener {
    /// The next invocation's server end, or `None` once every client is gone.
    pub async fn accept(&mut self) -> Option<LocalStream> {
        self.from_clients.recv().await
    }

    /// How the daemon reaches what this listener's embedder serves.
    pub fn provider(&self) -> LocalProvider {
        self.provider.clone()
    }
}

impl LocalProvider {
    /// Whether the embedder serves (and is still there).
    pub fn is_serving(&self) -> bool {
        self.serving.load(Ordering::Acquire) && !self.to_client.is_closed()
    }
}

impl Invoke for LocalProvider {
    type Context = ();

    async fn invoke<P>(
        &self,
        (): Self::Context,
        instance: &str,
        func: &str,
        params: Bytes,
        paths: impl AsRef<[P]> + Send,
    ) -> anyhow::Result<(
        wrpc_transport::frame::Outgoing,
        wrpc_transport::frame::Incoming,
    )>
    where
        P: AsRef<[Option<usize>]> + Send + Sync,
    {
        anyhow::ensure!(self.is_serving(), "the embedder serves nothing");
        let (ours, theirs) = tokio::io::duplex(DUPLEX_BUFFER);
        // `try_send`: a full queue is an embedder not keeping up, a failed
        // call now rather than a daemon task parked on it.
        self.to_client
            .try_send(theirs)
            .map_err(|_| anyhow::anyhow!("the embedder is not taking forwarded calls"))?;
        let (rx, tx) = tokio::io::split(ours);
        wrpc_transport::frame::invoke(tx, rx, instance, func, params, paths).await
    }
}

impl LocalClient {
    /// Whether the daemon still holds the listener. A stopped daemon dropped
    /// it, and every call fails at once.
    pub fn is_connected(&self) -> bool {
        !self.to_daemon.is_closed()
    }

    /// Answer the daemon's forwarded calls with `server` (see
    /// [`crate::MuxClient::serving`]), on a task that runs until the daemon
    /// stops or the returned handle is dropped. Once per pair.
    pub fn serve(
        &self,
        server: Arc<crate::ProvidedServer>,
    ) -> anyhow::Result<tokio_util::task::AbortOnDropHandle<()>> {
        let from_daemon = self
            .from_daemon
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .ok_or_else(|| anyhow::anyhow!("this in-memory client already serves"))?;
        self.serving.store(true, Ordering::Release);
        let streams = tokio_stream::wrappers::ReceiverStream::new(from_daemon).map(|stream| {
            let (rx, tx) = tokio::io::split(stream);
            (
                Box::new(rx) as crate::ProvidedRx,
                Box::new(tx) as crate::ProvidedTx,
            )
        });
        let serving = Arc::clone(&self.serving);
        Ok(tokio_util::task::AbortOnDropHandle::new(tokio::spawn(
            async move {
                crate::provide::serve_streams(server, streams).await;
                serving.store(false, Ordering::Release);
            },
        )))
    }
}

impl Invoke for LocalClient {
    type Context = ();

    async fn invoke<P>(
        &self,
        (): Self::Context,
        instance: &str,
        func: &str,
        params: Bytes,
        paths: impl AsRef<[P]> + Send,
    ) -> anyhow::Result<(
        wrpc_transport::frame::Outgoing,
        wrpc_transport::frame::Incoming,
    )>
    where
        P: AsRef<[Option<usize>]> + Send + Sync,
    {
        let (ours, theirs) = tokio::io::duplex(DUPLEX_BUFFER);
        self.to_daemon
            .send(theirs)
            .await
            .map_err(|_| anyhow::anyhow!("the embedded daemon is not running"))?;
        let (rx, tx) = tokio::io::split(ours);
        wrpc_transport::frame::invoke(tx, rx, instance, func, params, paths).await
    }
}
