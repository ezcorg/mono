// SPDX-License-Identifier: AGPL-3.0-only
//! Serving an interface through the daemon (`provided.md`).
//!
//! An application declares, with `applications.declare` and its `serve`
//! field, interfaces of its own WIT namespace it answers calls for. The
//! daemon serves them to whoever holds a grant of the `provided` kind, gates
//! each call against that grant, and forwards the admitted ones over the
//! application's own connection: a stream the daemon opens on the
//! application's proved socket ([`crate::MuxClient::serving`]), or over the
//! in-memory transport ([`crate::LocalClient::serve`]). There is no listener
//! at the application and nothing for the daemon to dial.
//!
//! The application answers those streams with a [`ProvidedServer`]: an
//! ordinary wRPC server, so its handlers are the ones `wit-bindgen-wrpc`
//! generates from its WIT (`exports` of a world that exports the served
//! interface), registered with the generated `serve(&server, handler)`.
//!
//! **The first argument.** Every served function's first parameter is
//! `grant: string`. A caller passes its token there; the daemon replaces it
//! before forwarding with the serialised [`CallContext`] (who holds the
//! grant, what it is pinned to, and a digest naming the grant), so the token
//! never reaches the application. A handler may trust that string because
//! the server is fed only by the daemon's streams on a socket whose session
//! the application proved; on any other path the same parameter would be a
//! stranger's string.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_util::sync::CancellationToken;

/// The read half of a forwarded invocation, whichever transport carried it.
pub type ProvidedRx = Box<dyn AsyncRead + Send + Sync + Unpin>;
/// The write half of a forwarded invocation.
pub type ProvidedTx = Box<dyn AsyncWrite + Send + Sync + Unpin>;

/// The server an application answers the daemon's forwarded calls with.
/// Build one (`ProvidedServer::default()`), register the generated handlers
/// on it, drive their invocation streams, and hand it to
/// [`crate::MuxClient::serving`] or [`crate::LocalClient::serve`].
pub type ProvidedServer = wrpc_transport::Server<Forwarded, ProvidedRx, ProvidedTx>;

/// The per-invocation context a [`ProvidedServer`]'s handlers receive.
#[derive(Clone, Debug)]
pub struct Forwarded {
    reset: CancellationToken,
}

impl Forwarded {
    pub(crate) fn new(reset: CancellationToken) -> Self {
        Self { reset }
    }

    /// Resolves when the daemon gave up on this call (its caller went away,
    /// its deadline passed) or the socket died: a handler doing slow work
    /// selects on it and stops. Never resolves on the in-memory transport.
    // TODO: the in-memory transport has no reset frame; a dropped duplex
    // could be watched for instead.
    pub async fn reset(&self) {
        self.reset.cancelled().await;
    }

    /// Whether [`Forwarded::reset`] would resolve now.
    pub fn is_reset(&self) -> bool {
        self.reset.is_cancelled()
    }
}

/// Who holds the grant a forwarded call runs under, as the daemon knows its
/// principal (kind and id: `installed-app` / `witmproxy:plugin-a`, `origin`
/// / `https://example.org`, …). For display and bookkeeping: the daemon has
/// already admitted the call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Holder {
    pub kind: String,
    pub id: String,
}

/// What the daemon passes as a forwarded call's first argument, serialised
/// as JSON (`{"v":1,"pinned":…,"holder":…,"grant":"<16 hex>"}`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallContext {
    /// The format's version: `1`.
    pub v: u32,
    /// What the grant is pinned to at the provider (a plugin id), fixed at
    /// consent: the provider acts on that and on nothing a caller names.
    pub pinned: Option<String>,
    pub holder: Holder,
    /// The first 16 hex digits of the SHA-256 of the grant's token: the same
    /// grant always names the same value (for logs, per-grant state), and
    /// the token cannot be recovered from it.
    pub grant: String,
}

impl CallContext {
    /// The version this crate writes and reads.
    pub const VERSION: u32 = 1;

    /// The context the daemon passed as `grant`, or why it is not one (a
    /// version this crate does not know, or not a context at all).
    pub fn parse(text: &str) -> anyhow::Result<Self> {
        use anyhow::Context as _;
        let cx: CallContext = serde_json::from_str(text).context("read the call context")?;
        anyhow::ensure!(
            cx.v == Self::VERSION,
            "call context version {} is not {}",
            cx.v,
            Self::VERSION
        );
        Ok(cx)
    }

    /// The JSON the daemon passes.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("a struct of strings always serialises")
    }

    /// The digest the context names for `token`.
    pub fn grant_digest(token: &str) -> String {
        use sha2::Digest as _;
        let digest = sha2::Sha256::digest(token.as_bytes());
        digest[..8].iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// Serve the daemon's forwarded calls arriving on `streams` with `server`,
/// each on its own task, until `streams` ends.
pub(crate) async fn serve_streams<S>(server: Arc<ProvidedServer>, mut streams: S)
where
    S: futures::Stream<Item = (ProvidedRx, ProvidedTx)> + Unpin,
{
    use futures::StreamExt as _;
    let mut served = tokio::task::JoinSet::new();
    while let Some((rx, tx)) = streams.next().await {
        while served.try_join_next().is_some() {}
        let server = Arc::clone(&server);
        served.spawn(async move {
            if let Err(err) = server
                .accept(Forwarded::new(CancellationToken::new()), tx, rx)
                .await
            {
                tracing::warn!(?err, "a forwarded call was not served");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_context_round_trips_and_names_its_version() {
        let cx = CallContext {
            v: 1,
            pinned: Some("@ezco/noshorts".into()),
            holder: Holder {
                kind: "origin".into(),
                id: "https://a.example/\"quoted\"".into(),
            },
            grant: CallContext::grant_digest("tok"),
        };
        assert_eq!(cx.grant.len(), 16);
        assert_eq!(CallContext::parse(&cx.to_json()).expect("parses"), cx);
        assert!(CallContext::parse(
            r#"{"v":2,"pinned":null,"holder":{"kind":"a","id":"b"},"grant":"x"}"#
        )
        .is_err());
        assert!(CallContext::parse("some caller's token").is_err());
    }
}
