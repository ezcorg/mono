// SPDX-License-Identifier: AGPL-3.0-only
//! icanhaz for a native application that is not a component: how it reaches
//! the daemon, and the typed calls it makes there.
//!
//! The crate is light on purpose: wRPC, a WebSocket client and the generated
//! stubs. No wasmtime, no iroh, no store. A program that links it can talk to
//! a daemon wherever that daemon runs:
//!
//! - [`Client::Mux`]: the daemon's WebSocket (over TCP, `ws://`, or a Unix
//!   domain socket, `unix:/path`), every invocation multiplexed over one
//!   socket ([`MuxClient`]), reconnected on the next call after the socket
//!   died; with a [`Session`], every socket proves the application's key and
//!   checks the daemon's pinned identity before anything else goes out on it;
//! - [`Client::Local`]: the daemon embedded in this very process, one
//!   in-memory duplex per invocation ([`local_pair`]), no socket at all;
//! - [`Client::Tcp`]: plain wRPC over TCP, one connection per invocation (the
//!   loopback serves tests use).
//!
//! Every call across the boundary is bounded: [`Client::call`] turns a stub's
//! future into a [`CallError`] when the daemon is not there or does not
//! answer within the deadline, so a caller on a latency-sensitive path (a
//! proxy answering a request) never waits on a daemon that has gone.
//!
//! **Install a `tracing` subscriber** (any, even one that records nothing)
//! before making calls with large arguments. Without one, `tracing`'s `log`
//! compatibility records every span's fields, and the wRPC frame writer's
//! span carries its buffer in hex: a 64 KiB argument is formatted on every
//! write, which more than halves the throughput of such calls.
//!
//! ```no_run
//! # async fn example() -> Result<(), icanhaz_client::CallError> {
//! use icanhaz_client::{configuration, Client, CONTROL_DEADLINE};
//!
//! let daemon = Client::mux("ws://127.0.0.1:7777").expect("a ws:// url");
//! let snapshot = Client::call(
//!     CONTROL_DEADLINE,
//!     configuration::configured(&daemon, (), "proxy/@ezco/noshorts/"),
//! )
//! .await?;
//! # let _ = snapshot;
//! # Ok(())
//! # }
//! ```

use core::fmt;
use core::future::Future;
use core::time::Duration;
use std::net::SocketAddr;

use bytes::Bytes;
use wrpc_transport::Invoke;

/// The icanhaz home: where the user's daemon is, by one shared rule.
pub mod home;
mod local;
mod mux;
mod provide;
/// A daemon on another machine, over iroh (feature `iroh`).
#[cfg(feature = "iroh")]
pub mod remote;
pub mod session;
pub mod wire;

pub use local::{local_pair, LocalClient, LocalListener, LocalProvider, LocalStream};
#[cfg(unix)]
pub use mux::own_uid;
pub use mux::{is_loopback, normalized_address, MuxClient, KEEPALIVE};
pub use provide::{CallContext, Forwarded, Holder, ProvidedRx, ProvidedServer, ProvidedTx};
pub use session::{FixedPin, PinStore, Refused, Session};

// ==============================================================================
// The generated stubs
// ==============================================================================

/// The wRPC bindings for the daemon's control-plane interfaces, generated
/// once, here. `icanhaz-broker` re-exports these modules as its own
/// `broker::bindings` and `configuration_serve::bindings`, so the daemon's
/// handlers and every client share one set of types: a `Denied` a client
/// receives is the `Denied` the broker sent, not a structurally identical copy.
pub mod bindings {
    /// `broker.wit`'s `broker-wrpc` world: the client stub (imports) and the
    /// handler trait plus `serve` (exports) the daemon implements.
    pub mod broker {
        wit_bindgen_wrpc::generate!({
            world: "broker-wrpc",
            path: "../wit",
            // `types` references `wasi:clocks` (caveat::expires(datetime)); generate
            // those bindings inline rather than expecting them already in scope.
            with: {
                "wasi:clocks/wall-clock@0.2.12": generate,
                // The shared scope record (`ezco:ezcap/types.scope`) the scoped
                // request and `narrow` take.
                "ezco:ezcap/types@0.1.0": generate,
            },
        });
    }

    /// `applications.wit`'s `applications-wrpc` world: a native application
    /// registers, proves its key on each connection and holds its grants.
    /// The shared vocabulary is the broker's: one `capability-kind`,
    /// `denied` and `scope` type across both interfaces.
    pub mod applications {
        wit_bindgen_wrpc::generate!({
            world: "applications-wrpc",
            path: "../wit",
            with: {
                "wasi:clocks/wall-clock@0.2.12": crate::bindings::broker::wasi::clocks::wall_clock,
                "ezco:ezcap/types@0.1.0": crate::bindings::broker::ezco::ezcap::types,
                "icanhaz:nocap/types@0.1.0": crate::bindings::broker::icanhaz::nocap::types,
            },
        });
    }

    /// `configuration.wit`'s `configuration-wrpc` world: another local
    /// application declares a `forms` schema and reads back what was saved.
    pub mod configuration {
        wit_bindgen_wrpc::generate!({
            world: "configuration-wrpc",
            path: "../wit",
            with: {
                "ezco:ezcap/forms@0.1.0": generate,
            },
        });
    }

    /// `operator.wit`'s `operator-wrpc` world: the operator's grants and
    /// applications (list, narrow, revoke; the remote switch), for a daemon
    /// with no tray. Served on every transport and refused on all of them
    /// but the operator's own socket.
    pub mod operator {
        wit_bindgen_wrpc::generate!({
            world: "operator-wrpc",
            path: "../wit",
            with: {
                "ezco:ezcap/types@0.1.0": crate::bindings::broker::ezco::ezcap::types,
            },
        });
    }

    /// `inference.wit`'s `inference-client` world: an application that holds
    /// an `inference` grant (for itself or for a subject) opens a session on
    /// it and completes through the daemon's providers; the key never
    /// leaves the daemon. Errors are the daemon's strings: an `Err` from
    /// `open` or `complete` is the gate's, a kind-2 frame in the stream the
    /// provider's.
    pub mod inference {
        wit_bindgen_wrpc::generate!({
            world: "inference-client",
            path: "../wit",
        });
    }

    /// The shipped `annotate` capability's client world
    /// (`icanhaz:annotate/annotate-client`): a session on a component grant
    /// for `icanhaz:annotate/annotate@0.1.0`, which the daemon serves on
    /// every transport like any store component.
    pub mod annotate {
        wit_bindgen_wrpc::generate!({
            world: "icanhaz:annotate/annotate-client",
            path: "../capabilities/annotate/wit",
        });
    }
}

/// The annotate client stub: `open`, then `session.annotate` and `rubric`.
pub use bindings::annotate::icanhaz::annotate::annotate;
/// The annotate records (`item`, `outcome`, `mode`, ...).
pub use bindings::annotate::icanhaz::annotate::types as annotate_types;
/// The inference client stub: `open`, then `session.complete` and `models`.
pub use bindings::inference::icanhaz::nocap::inference;

/// The interface the shipped annotate capability provides: what a
/// `component` request names to be lent it.
pub const ANNOTATE_INTERFACE: &str = "icanhaz:annotate/annotate@0.1.0";

/// The applications client stub: `hello`, `prove`, `register`, `held`, ...
pub use bindings::applications::icanhaz::nocap::applications;
/// The broker's client stub: `request`, `consent`, `granted`, `revoke`, ...
pub use bindings::broker::icanhaz::nocap::broker;
/// The configuration client stub: `declare`, `undeclare`, `configured`, ...
pub use bindings::configuration::icanhaz::nocap::configuration;

// ==============================================================================
// Deadlines
// ==============================================================================

/// The default bound on a control-plane call (consent asked of an
/// auto-deciding daemon, a declaration, a settings read). A call that waits on
/// a human (consent at a surface) or a model (inference) names its own.
pub const CONTROL_DEADLINE: Duration = Duration::from_secs(5);

/// Why a call across the boundary produced no answer. The daemon's own
/// refusals (`denied`, a declaration refused) are not here: those arrive as
/// the call's value.
#[derive(Debug)]
pub enum CallError {
    /// The daemon could not be reached, or the call failed in transport: not
    /// running, the socket died mid-call, the reply did not decode.
    Unreachable(anyhow::Error),
    /// No answer within the deadline (the daemon is stalled, or the call is
    /// waiting on something slower than the caller allowed).
    Deadline(Duration),
}

impl fmt::Display for CallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CallError::Unreachable(e) => write!(f, "icanhaz is unreachable: {e:#}"),
            CallError::Deadline(d) => write!(f, "icanhaz did not answer within {d:?}"),
        }
    }
}

impl std::error::Error for CallError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            CallError::Unreachable(e) => Some(e.as_ref()),
            CallError::Deadline(_) => None,
        }
    }
}

// ==============================================================================
// The client
// ==============================================================================

/// One handle on a daemon, whichever way it is reached. Cheap to clone (every
/// variant is a handle onto shared state), and an [`Invoke`] with no
/// per-call context, so every generated stub takes it as is.
#[derive(Clone)]
pub enum Client {
    /// The daemon's multiplexed WebSocket.
    Mux(MuxClient),
    /// A daemon embedded in this process.
    Local(LocalClient),
    /// Plain wRPC over TCP (loopback test serves).
    Tcp(wrpc_transport::tcp::Client<SocketAddr>),
    /// A daemon on another machine, over iroh (feature `iroh`).
    #[cfg(feature = "iroh")]
    Iroh(remote::IrohClient),
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Client::Mux(m) => f.debug_tuple("Mux").field(&m.url()).finish(),
            Client::Local(_) => f.write_str("Local"),
            Client::Tcp(t) => f.debug_tuple("Tcp").field(t).finish(),
            #[cfg(feature = "iroh")]
            Client::Iroh(i) => f.debug_tuple("Iroh").field(&i.locator()).finish(),
        }
    }
}

impl Client {
    /// A client for the daemon at `url` (`ws://127.0.0.1:7777`,
    /// `unix:/path`), as an anonymous local client. Nothing is connected
    /// until the first call, so a daemon that is not running yet
    /// is not an error here; it is the first call's [`CallError`].
    pub fn mux(url: &str) -> anyhow::Result<Self> {
        Ok(Client::Mux(MuxClient::lazy(url)?))
    }

    /// A client for a plain wRPC/TCP serve at `addr`.
    pub fn tcp(addr: SocketAddr) -> Self {
        Client::Tcp(wrpc_transport::tcp::Client::from(addr))
    }

    /// Await `fut` (a stub's call on this or any client) for at most
    /// `deadline`. A transport failure is [`CallError::Unreachable`], no
    /// answer in time [`CallError::Deadline`]; the daemon's answer, refusal
    /// or not, is the `Ok` value.
    pub async fn call<T>(
        deadline: Duration,
        fut: impl Future<Output = anyhow::Result<T>>,
    ) -> Result<T, CallError> {
        match tokio::time::timeout(deadline, fut).await {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => Err(CallError::Unreachable(e)),
            Err(_) => Err(CallError::Deadline(deadline)),
        }
    }
}

// ==============================================================================
// Served handles
// ==============================================================================

/// A handle the daemon serves (an `inference` or `annotate` session, a
/// file descriptor), as the generated stubs pass it: owned, or borrowed for
/// one call.
pub use wrpc_transport::{ResourceBorrow, ResourceOwn};

/// The wRPC instance the daemon releases served handles on
/// (`icanhaz:nocap/resources`, `nocap.wit`): not a component export, so no
/// stub is generated for it.
pub const RESOURCES_INSTANCE: &str = "icanhaz:nocap/resources@0.1.0";

/// Release a handle the daemon serves, so it does not live until the
/// connection closes (wRPC carries no drop of its own). Returns whether a
/// live handle was released; only the connection that minted it can.
pub async fn release_handle(client: &Client, handle: Bytes) -> anyhow::Result<bool> {
    use anyhow::Context as _;
    use wrpc_transport::InvokeExt as _;
    let no_paths: [&[Option<usize>]; 0] = [];
    let ((released,), _) = client
        .invoke_values::<_, (Bytes,), (bool,), _>(
            (),
            RESOURCES_INSTANCE,
            "drop",
            (handle,),
            no_paths,
        )
        .await
        .context("invoke resources.drop")?;
    Ok(released)
}

/// The wRPC instance of the `workspace` capability (`workspace.wit`).
pub const WORKSPACE_INSTANCE: &str = "icanhaz:nocap/workspace@0.1.0";

/// The host path a filesystem grant is rooted at, as the daemon's
/// `workspace` capability answers it (`open`, `root-path`, then the handle
/// released): for an application that must know where the daemon keeps a
/// grant's files before it asks for a folder among them. The outer error
/// is the transport's; the inner one the daemon's own sentence (an
/// unknown or revoked grant, a wrong kind).
pub async fn files_root(client: &Client, grant: &str) -> anyhow::Result<Result<String, String>> {
    use anyhow::Context as _;
    use wrpc_transport::InvokeExt as _;
    let no_paths: [&[Option<usize>]; 0] = [];
    let ((opened,), _) = client
        .invoke_values::<_, (&str,), (Result<Bytes, String>,), _>(
            (),
            WORKSPACE_INSTANCE,
            "open",
            (grant,),
            no_paths,
        )
        .await
        .context("invoke workspace.open")?;
    let handle = match opened {
        Ok(handle) => handle,
        Err(refused) => return Ok(Err(refused)),
    };
    let ((root,), _) = client
        .invoke_values::<_, (Bytes,), (Result<String, String>,), _>(
            (),
            WORKSPACE_INSTANCE,
            "workspace.root-path",
            (handle.clone(),),
            no_paths,
        )
        .await
        .context("invoke workspace.root-path")?;
    // Best effort: an unreleased handle goes with the connection.
    let _ = release_handle(client, handle).await;
    Ok(root)
}

impl From<MuxClient> for Client {
    fn from(c: MuxClient) -> Self {
        Client::Mux(c)
    }
}

impl From<LocalClient> for Client {
    fn from(c: LocalClient) -> Self {
        Client::Local(c)
    }
}

impl Invoke for Client {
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
        match self {
            Client::Mux(c) => c.invoke((), instance, func, params, paths).await,
            Client::Local(c) => c.invoke((), instance, func, params, paths).await,
            Client::Tcp(c) => c.invoke((), instance, func, params, paths).await,
            #[cfg(feature = "iroh")]
            Client::Iroh(c) => c.invoke((), instance, func, params, paths).await,
        }
    }
}

#[cfg(test)]
mod tests;
