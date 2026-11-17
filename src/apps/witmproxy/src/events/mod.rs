// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::{Result, bail};
use cel_cxx::Activation;
use wasmtime::Store;

use crate::wasm::{
    Host,
    bindgen::{
        Event as WasmEvent,
        witmproxy::plugin::capabilities::{CapabilityKind, EventKind},
    },
};

pub mod connect;
pub mod content;
pub mod recovery;
pub mod request;
pub mod response;
pub mod timer;

/// Trait representing an event that can be handled by the plugin system
pub trait Event: Send {
    /// Returns the [EventKind] this event represents.
    fn kind(&self) -> EventKind;

    /// Returns the [CapabilityKind] required to handle events of this type.
    ///
    /// Derived from [`Self::kind`] rather than declared separately: the two
    /// were previously independent, so `kind()` had to panic on a capability
    /// that was not a `HandleEvent`. Deriving it makes that state
    /// unrepresentable.
    fn capability(&self) -> CapabilityKind {
        CapabilityKind::HandleEvent(self.kind())
    }

    /// Converts into Event by consuming the event and storing it in the provided Store
    fn into_event_data(self: Box<Self>, store: &mut Store<Host>) -> Result<WasmEvent>;

    /// Like [`Self::into_event_data`], but installs a bounded tee on the
    /// event's body so the event can be rebuilt if the guest fails.
    ///
    /// Only called under `RecoveryPolicy::FailOpen`; the default implementation
    /// hands the event over unchanged and reports that recovery is
    /// unavailable, which is the correct answer for an event type whose
    /// payload the host cannot duplicate.
    /// Like [`Self::into_event_data`], with the body watched for the
    /// upstream's failure and for the guest waiting on it (request and
    /// response events; the default hands the event over as it is).
    fn into_event_data_watched(
        self: Box<Self>,
        store: &mut Store<Host>,
        _watch: crate::events::recovery::BodyWatch,
    ) -> Result<WasmEvent> {
        self.into_event_data(store)
    }

    fn into_event_data_recoverable(
        self: Box<Self>,
        store: &mut Store<Host>,
        _terms: crate::events::recovery::RecordingTerms,
    ) -> Result<(WasmEvent, Option<crate::events::recovery::EventShadow>)> {
        Ok((self.into_event_data(store)?, None))
    }

    /// Where a guest's read of this event's body records an upstream
    /// failure, if the event has such a slot (content does): read after a
    /// failure, so the breaker does not blame the plugin for the
    /// upstream's error.
    fn upstream_failure_slot(&self) -> Option<crate::events::content::UpstreamFailure> {
        None
    }

    /// The hosts the event names for its request (its authority, its
    /// `Host` header, the request a response or content answers), as a
    /// scope would read them: what [`crate::proxy::reserved`] checks for
    /// the reserved name. Empty for events of no request (connect, timer).
    fn requested_hosts(&self) -> Vec<String> {
        Vec::new()
    }

    /// Register event-specific variables and functions with the CEL environment
    fn register_cel_env<'a>(env: cel_cxx::EnvBuilder<'a>) -> Result<cel_cxx::EnvBuilder<'a>>
    where
        Self: Sized;

    /// Bind all event-specific variables for the CEL activation
    fn bind_cel_activation<'a>(&'a self, a: Activation<'a>) -> Option<Activation<'a>>;
}

macro_rules! ensure_matches {
    ($expr:expr, $pat:pat $(if $guard:expr)? $(,)?) => {
        match $expr {
            $pat $(if $guard)? => Ok(()),
            _ => Err(anyhow::anyhow!(
                "pattern did not match, expected to find one of: {}",
                stringify!($pat)
            )),
        }
    };
}

impl EventKind {
    /// Validates that the received Event is a valid output variant for this EventKind
    pub fn validate_output(&self, event_data: &WasmEvent) -> Result<()> {
        match self {
            EventKind::Request => {
                ensure_matches!(event_data, WasmEvent::Request(_) | WasmEvent::Response(_))
            }
            EventKind::Response => ensure_matches!(event_data, WasmEvent::Response(_)),
            EventKind::Connect => {
                bail!("Connect events do not return Event (no guest handling)")
            }
            EventKind::InboundContent => ensure_matches!(event_data, WasmEvent::InboundContent(_)),
            EventKind::Timer => ensure_matches!(event_data, WasmEvent::Timer(_)),
        }
    }
}

impl std::fmt::Display for EventKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EventKind::Request => write!(f, "request"),
            EventKind::Response => write!(f, "response"),
            EventKind::Connect => write!(f, "connect"),
            EventKind::InboundContent => write!(f, "inbound_content"),
            EventKind::Timer => write!(f, "timer"),
        }
    }
}
