// SPDX-License-Identifier: AGPL-3.0-only
//! icanhaz host — the daemon's capability providers + serving layer.
//!
//! Authority is never ambient: every capability is consent-gated through the
//! [`broker`] (NoCap — a grant is a narrowable, revocable token bound to a
//! principal). The daemon serves them all over wRPC on one endpoint per transport
//! ([`serve`]):
//!   - real `wasi:filesystem@0.2`, grant-gated + jail-scoped ([`component_serve`]);
//!   - a native PTY ([`terminal`]) and grant-pinned child processes ([`process`]);
//!   - host metadata ([`workspace`]) and native fs change events ([`watch`]).
//!
//! WASI **Preview 2** (`wrpc-wasmtime` / `wasmtime-wasi` are p2-only).

/// Serving a wasmtime **component's** exports over wRPC (resources + streams):
/// every capability's path.
pub mod component_serve;
/// Host byte streams to and from a guest's `stream<u8>`.
pub mod guest_stream;

/// A native interactive PTY exposed over wRPC streams (the terminal capability).
pub mod terminal;

/// The `process` capability — spawn a caller-named host program with piped stdio
/// (the language-server / build-tool sibling of `terminal`). Served natively.
pub mod process;

/// The `workspace` capability — host metadata for a consented grant (the jail's
/// host absolute path), so a client can form real `file://` URIs for a native LSP.
pub mod workspace;

/// The `watch` capability — stream native filesystem change events for a path under
/// a consented filesystem grant (`wasi:filesystem@0.2` has no change notifications).
pub mod watch;

/// LLM inference through the host's configured providers (`inference.wit`).
pub mod inference;
/// The daemon's serving layer — every capability on one wRPC server per transport.
/// Whose socket is at the far end of a loopback connection. It lives in the
/// broker crate, whose consent page asks the same question (E fix 2).
pub use icanhaz_broker::peer_owner;
pub mod provided_serve;
/// The inference backends and their streaming clients.
pub mod providers;
pub mod serve;

/// One-call daemon bring-up (seed jail + build providers + serve), shared by the
/// headless `icanhazd` binary and the native app.
/// `icanhaz call`: what an application serves, called with WAVE values and
/// no compiled stubs (`docs/call.md`).
pub mod call;
#[cfg(test)]
mod call_tests;
/// The tray's Capabilities tab, as data: providers, grants, dependencies.
pub mod capability_view;
pub mod daemon;
/// Model discovery: which models a configured inference backend lists (B5).
pub mod discover;
/// The install record a user's daemon leaves in its home.
pub mod install_record;

/// Grant-scoped streaming — ends a capability's stream + releases its resource when
/// the grant is revoked or expires. Shared by terminal / process / watch.
pub mod session;

#[cfg(test)]
mod capability_tests;
#[cfg(test)]
mod daemon_tests;
#[cfg(test)]
mod iroh_tests;
#[cfg(test)]
mod provided_tests;
#[cfg(test)]
mod remote_tests;

// The broker itself is a library (`icanhaz-broker`), re-exported here so the
// daemon, the tray app and tests address it as they always did.
pub use icanhaz_broker::next_connection;
pub use icanhaz_broker::{
    applications, approve, broker, capabilities, configuration, configuration_serve, operator,
    store, AppSessions, AsOrigin, ReqCtx,
};

/// The daemon's side of the shipped `annotate` capability: its rubric
/// declaration, its name, and its wRPC client.
pub mod annotate;
#[cfg(test)]
mod annotate_tests;

/// The component store: capability components a user brings, validated and kept by hash.
pub mod components;
pub mod fetch;
/// The peer path: serving over iroh.
pub mod iroh;
/// What `icanhaz:nocap/state` and `settings` run on: owners from grants, the
/// store behind them, quota and expiry.
pub mod owned_state;
/// The resolver's runtime: grants provided through store components (wac-composed wrappers).
pub mod raw;
pub mod registry;
/// Other brokers over iroh: locators, connections, remote redemption.
pub mod remote;
/// Scaffolds for authoring capabilities (`icanhaz capability new|wrap`).
pub mod scaffold;
/// The shipped capability components, embedded in the binary.
pub mod shipped;
pub mod wit_value;
#[cfg(test)]
mod wit_value_stubs_tests;
/// The multiplexed WebSocket client a native program uses to talk to a daemon.
/// It lives in `icanhaz-client` (what an application embeds without linking
/// the daemon); re-exported here so the command line and the tests keep
/// their paths.
pub mod ws_client {
    #[cfg(unix)]
    pub use icanhaz_client::own_uid;
    pub use icanhaz_client::MuxClient;
}
