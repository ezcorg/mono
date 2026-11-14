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

use bytes::Bytes;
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
}

/// The daemon half of [`local_pair`]: every invocation's server end, in order.
pub struct LocalListener {
    from_clients: mpsc::Receiver<LocalStream>,
}

/// A connected in-memory client and listener. Give the listener to the
/// daemon (`DaemonConfig::local`), keep the client.
pub fn local_pair() -> (LocalClient, LocalListener) {
    let (to_daemon, from_clients) = mpsc::channel(PENDING);
    (LocalClient { to_daemon }, LocalListener { from_clients })
}

impl LocalListener {
    /// The next invocation's server end, or `None` once every client is gone.
    pub async fn accept(&mut self) -> Option<LocalStream> {
        self.from_clients.recv().await
    }
}

impl LocalClient {
    /// Whether the daemon still holds the listener. A stopped daemon dropped
    /// it, and every call fails at once.
    pub fn is_connected(&self) -> bool {
        !self.to_daemon.is_closed()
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
