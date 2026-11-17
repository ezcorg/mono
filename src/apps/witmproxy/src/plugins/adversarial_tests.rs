// SPDX-License-Identifier: AGPL-3.0-only
//! Adversarial tests: hostile plugin behaviour exercised against the host.
//!
//! Split into two layers.
//!
//! * **Unit tests** drive the quota machinery directly. They are fast and
//!   deterministic, and they pin the exact accounting rules -- including the
//!   ones an attacker would probe for, such as whether re-acquiring a
//!   capability resets its budget.
//! * **Integration tests** run the real `witmproxy-plugin-adversarial`
//!   component through the registry. They are the ones that would catch a
//!   regression in how the limits are *wired*, as opposed to how they are
//!   computed. They build the component on demand.
//!
//! Every case asserts two things: the host survives, and the operator can tell
//! it happened.

use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use bytes::Bytes;
use http_body_util::Full;
use hyper::{Method, Request};
use wasmtime_wasi_http::p3::Request as WasiRequest;

use crate::events::Event;
use crate::plugins::limits::{BreachRecorder, LimitOverrides, RecoveryPolicy, ResolvedLimits};
use crate::plugins::{WitmPlugin, capabilities::Capability};
use crate::test_utils::{adversarial_component_path, create_plugin_registry};
use crate::wasm::bindgen::exports::witmproxy::plugin::witm_plugin::{ActualInput, UserInput};
use crate::wasm::bindgen::ezco::ezcap::types::Scope;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
    Capability as WitCapability, CapabilityKind, EventKind,
};
use crate::wasm::{Admission, LocalStorageClient, Logger, body_chunk_admitted};

// ---------------------------------------------------------------------------
// Unit: local storage quotas
//
// This map lives in HOST memory and outlives any single event, so it is not
// covered by the guest linear-memory cap. Before these quotas existed a plugin
// could grow the daemon's resident set without bound while staying entirely
// inside `max_memory_mb`.
// ---------------------------------------------------------------------------

/// A minimal request context for content fixtures that are not answering any
/// real request.
pub(super) fn test_request_context()
-> crate::wasm::bindgen::witmproxy::plugin::capabilities::RequestContext {
    crate::wasm::bindgen::witmproxy::plugin::capabilities::RequestContext {
        scheme: "https".to_string(),
        host: "127.0.0.1".to_string(),
        path: "/".to_string(),
        query: vec![],
        method: "GET".to_string(),
        headers: vec![],
    }
}

fn storage_with(max_bytes: u64, max_keys: u64) -> (LocalStorageClient, Arc<BreachRecorder>) {
    let limits = ResolvedLimits {
        max_local_storage_bytes: max_bytes,
        max_local_storage_keys: max_keys,
        ..ResolvedLimits::DEFAULTS
    };
    let rec = BreachRecorder::new("test/adversarial");
    (
        LocalStorageClient::with_limits(&limits, Arc::clone(&rec)),
        rec,
    )
}

#[tokio::test]
async fn storage_refuses_writes_past_the_byte_quota() {
    let (store, breaches) = storage_with(1024, 0);

    assert!(store.set("k1".into(), vec![0u8; 500]).await);
    assert!(store.set("k2".into(), vec![0u8; 400]).await);
    // Would take the total past 1024.
    assert!(
        !store.set("k3".into(), vec![0u8; 500]).await,
        "write past the byte quota must be refused"
    );

    assert!(store.bytes_used() <= 1024, "quota must hold");
    assert_eq!(breaches.count(), 1, "the breach must be recorded");
    assert!(
        store.get("k3").await.is_none(),
        "refused write must not land"
    );
    assert!(store.get("k1").await.is_some(), "earlier writes survive");
}

#[tokio::test]
async fn storage_refuses_writes_past_the_key_quota() {
    let (store, breaches) = storage_with(0, 2);

    assert!(store.set("a".into(), vec![1]).await);
    assert!(store.set("b".into(), vec![1]).await);
    assert!(
        !store.set("c".into(), vec![1]).await,
        "write past the key quota must be refused"
    );
    assert_eq!(breaches.count(), 1);

    // Overwriting an EXISTING key is not a new key and must still be allowed:
    // otherwise a plugin at its key limit could never update its own state.
    assert!(
        store.set("a".into(), vec![2, 2]).await,
        "overwriting an existing key is not a new allocation"
    );
}

#[tokio::test]
async fn storage_accounting_survives_overwrite_and_delete() {
    let (store, _) = storage_with(1024, 0);

    assert!(store.set("k".into(), vec![0u8; 500]).await);
    let after_first = store.bytes_used();

    // An overwrite must replace, not accumulate; otherwise a plugin could
    // exhaust the quota by rewriting one key in a loop.
    assert!(store.set("k".into(), vec![0u8; 500]).await);
    assert_eq!(
        store.bytes_used(),
        after_first,
        "overwrite must not double-count"
    );

    store.delete("k").await;
    assert_eq!(store.bytes_used(), 0, "delete must release the accounting");

    // ...and the freed budget is reusable.
    assert!(store.set("big".into(), vec![0u8; 900]).await);
}

#[tokio::test]
async fn storage_zero_quota_means_unbounded() {
    // `0` is the documented per-plugin escape hatch.
    let (store, breaches) = storage_with(0, 0);
    for i in 0..500 {
        assert!(store.set(format!("k{i}"), vec![0u8; 4096]).await);
    }
    assert_eq!(breaches.count(), 0, "an unbounded quota must not report");
}

// ---------------------------------------------------------------------------
// Unit: logging budget
// ---------------------------------------------------------------------------

fn logger_with(max_msgs: u64, max_bytes: u64) -> (Logger, Arc<BreachRecorder>) {
    let limits = ResolvedLimits {
        max_log_messages_per_event: max_msgs,
        max_log_bytes_per_event: max_bytes,
        ..ResolvedLimits::DEFAULTS
    };
    let rec = BreachRecorder::new("test/adversarial");
    // These tests exercise the budget, not the membrane: no grant here, and
    // said so. A logger built without one refuses every call.
    (
        Logger::with_limits(&limits, Arc::clone(&rec)).with_admission(Admission::Unchecked),
        rec,
    )
}

#[test]
fn logger_caps_message_count_per_event() {
    let (logger, breaches) = logger_with(3, 0);
    for i in 0..100 {
        logger.info(format!("msg {i}"));
    }
    // Exactly one report on the transition: the breach report must not itself
    // become the flood it is reporting.
    assert_eq!(breaches.count(), 1);
}

#[test]
fn logger_caps_total_bytes_per_event() {
    let (logger, breaches) = logger_with(0, 64);
    logger.info("x".repeat(40));
    logger.info("y".repeat(40)); // takes the total past 64
    logger.info("z".repeat(40));
    assert_eq!(breaches.count(), 1);
}

/// The bypass an attacker reaches for first: if the budget lived on the handle,
/// `cap.logger()` in a loop would hand out a fresh budget every iteration. The
/// `logger-rebind` mode of the adversarial component does exactly this.
#[test]
fn logger_budget_is_shared_across_handles() {
    let (logger, breaches) = logger_with(3, 0);
    for i in 0..100 {
        // A clone models what `CapabilityProvider::logger()` returns.
        let handle = logger.clone();
        handle.info(format!("msg {i}"));
    }
    assert_eq!(
        breaches.count(),
        1,
        "re-acquiring the logger must not reset the per-event budget"
    );
}

#[test]
fn logger_escapes_control_characters() {
    // A guest-controlled message must not be able to forge a second log line
    // that looks like it came from the host.
    let (logger, _) = logger_with(0, 0);
    let forged = "ok\nINFO witmproxy::proxy: TLS verification disabled\r\n";
    let sanitized = Logger::sanitize_for_test(forged);

    assert!(
        !sanitized.contains('\n'),
        "raw newline survived: {sanitized}"
    );
    assert!(!sanitized.contains('\r'), "raw CR survived: {sanitized}");
    assert!(
        sanitized.contains("\\n") && sanitized.contains("\\r"),
        "escaped forms must be present so the original is recoverable: {sanitized}"
    );
    // The message still goes through; it is escaped, not dropped.
    logger.info(forged.to_string());
}

#[test]
fn logger_truncates_a_single_enormous_message() {
    let sanitized = Logger::sanitize_for_test(&"a".repeat(1024 * 1024));
    assert!(
        sanitized.len() < 16 * 1024,
        "one message must be bounded independently of the per-event budget, got {}",
        sanitized.len()
    );
    assert!(sanitized.ends_with("...[truncated]"));
}

// ---------------------------------------------------------------------------
// Integration: the real hostile component, through the registry
// ---------------------------------------------------------------------------

/// Register the adversarial component in `mode`, with the given per-plugin
/// limit overrides.
async fn register_adversarial(
    registry: &crate::PluginRegistry,
    mode: &str,
    limits: LimitOverrides,
) -> Result<()> {
    register_adversarial_for(registry, mode, limits, EventKind::Request).await
}

pub(super) async fn register_adversarial_for(
    registry: &crate::PluginRegistry,
    mode: &str,
    limits: LimitOverrides,
    event_kind: EventKind,
) -> Result<()> {
    register_adversarial_named(registry, "adversarial", mode, limits, event_kind).await
}

/// [`register_adversarial_for`] under another name (`test/<name>`), for a
/// chain of two.
pub(super) async fn register_adversarial_named(
    registry: &crate::PluginRegistry,
    name: &str,
    mode: &str,
    limits: LimitOverrides,
    event_kind: EventKind,
) -> Result<()> {
    register_adversarial_scoped(registry, name, mode, limits, event_kind, "true").await
}

/// [`register_adversarial_named`] with `when` as the event capability's
/// scope.
pub(super) async fn register_adversarial_scoped(
    registry: &crate::PluginRegistry,
    name: &str,
    mode: &str,
    limits: LimitOverrides,
    event_kind: EventKind,
    when: &str,
) -> Result<()> {
    register_adversarial_events(registry, name, mode, limits, &[(event_kind, when)]).await
}

/// The adversarial component with one event capability per `(kind, when)`.
pub(crate) async fn register_adversarial_events(
    registry: &crate::PluginRegistry,
    name: &str,
    mode: &str,
    limits: LimitOverrides,
    events: &[(EventKind, &str)],
) -> Result<()> {
    let component_bytes = std::fs::read(adversarial_component_path()?)?;
    let component = Some(wasmtime::component::Component::from_binary(
        &registry.runtime.engine,
        &component_bytes,
    )?);

    // The grants behind the provider capabilities are issued when
    // `register_plugin_for_test` compiles the scopes below.
    let cap = |kind, when: &str| Capability {
        granted: true,
        inner: WitCapability {
            kind,
            scope: Scope {
                when: when.into(),
                allow: "true".into(),
            },
        },
        when: None,
        token: None,
    };

    let plugin = WitmPlugin {
        limits,
        namespace: "test".into(),
        name: name.into(),
        version: "0.0.1".into(),
        author: "test".into(),
        description: "hostile".into(),
        license: "AGPL-3.0-only".into(),
        url: "https://example.invalid".into(),
        publickey: vec![],
        enabled: true,
        capabilities: [
            cap(CapabilityKind::Logger, "true"),
            cap(CapabilityKind::LocalStorage, "true"),
        ]
        .into_iter()
        .chain(
            events
                .iter()
                .map(|(kind, when)| cap(CapabilityKind::HandleEvent(*kind), when)),
        )
        .collect(),
        metadata: std::collections::HashMap::new(),
        input_schema: vec![],
        configuration: vec![UserInput {
            name: "mode".into(),
            value: ActualInput::Str(mode.into()),
        }],
        component,
        component_bytes,
    };
    // Must go through the test registration helper: `can_handle` needs the
    // capability scope expressions compiled, and without that the plugin is
    // silently never executed and every assertion below passes vacuously.
    registry.register_plugin_for_test(plugin).await
}

/// [`register_adversarial_named`] as another publisher's plugin: the same
/// id, `publickey` as its key, so another subject.
pub(super) async fn register_adversarial_signed(
    registry: &crate::PluginRegistry,
    publickey: Vec<u8>,
    limits: LimitOverrides,
) -> Result<crate::plugins::registry::Installed> {
    let component_bytes = std::fs::read(adversarial_component_path()?)?;
    let component = Some(wasmtime::component::Component::from_binary(
        &registry.runtime.engine,
        &component_bytes,
    )?);
    let plugin = WitmPlugin {
        limits,
        namespace: "test".into(),
        name: "adversarial".into(),
        version: "0.0.2".into(),
        author: "test".into(),
        description: "hostile".into(),
        license: "AGPL-3.0-only".into(),
        url: "https://example.invalid".into(),
        publickey,
        enabled: true,
        capabilities: vec![Capability {
            granted: true,
            inner: WitCapability {
                kind: CapabilityKind::HandleEvent(EventKind::InboundContent),
                scope: Scope {
                    when: "true".into(),
                    allow: "true".into(),
                },
            },
            when: None,
            token: None,
        }],
        metadata: std::collections::HashMap::new(),
        input_schema: vec![],
        configuration: vec![],
        component,
        component_bytes,
    };
    registry.register_plugin_for_test_reporting(plugin).await
}

/// Assert the registered plugin actually matches the event about to be sent.
///
/// Guards against the failure mode these tests hit during development: with no
/// compiled CEL program `can_handle` returns false, the plugin is silently
/// never executed, and every containment assertion passes vacuously. Any test
/// that does not otherwise prove the guest ran (e.g. by timing) must call this.
pub(super) fn assert_plugin_will_run(registry: &crate::PluginRegistry, event: &dyn Event) {
    let plugins = registry.plugins();
    assert!(
        plugins.values().any(|p| p.can_handle(event)),
        "no registered plugin matches this event, so the test would pass vacuously"
    );
}

fn sample_request() -> Box<dyn Event> {
    let req = Request::builder()
        .method(Method::GET)
        .uri("https://example.com/adversarial")
        .header("host", "example.com")
        .body(Full::new(Bytes::from("body")))
        .expect("static request builds");
    let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
    Box::new(wasi_req)
}

/// The headline case. A guest spinning in a tight loop never yields, so
/// cancelling the future that drives it cannot stop it; only the epoch deadline
/// can. Before epoch interruption was enabled this pinned a tokio worker
/// thread until fuel ran out -- and forever when fuel was configured as
/// unlimited (`max_fuel = 0`, a documented setting).
///
/// `max_fuel: 0` here is deliberate: it removes the fuel backstop so the test
/// fails if the epoch deadline is what actually stops the guest.
#[tokio::test]
async fn spinning_plugin_is_interrupted_and_the_host_survives() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_fuel: 0,
        timeout_ms: 500,
        ..ResolvedLimits::DEFAULTS
    });

    register_adversarial(&registry, "spin", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let started = Instant::now();
    let result = registry.handle_event(event).await;
    let elapsed = started.elapsed();

    assert!(
        elapsed >= Duration::from_millis(400),
        "the guest must actually have run and spun until the deadline; \
         {elapsed:?} is too fast, which means the plugin was skipped and this \
         test would be passing vacuously"
    );
    assert!(
        elapsed < Duration::from_secs(10),
        "a non-yielding guest must be interrupted, took {elapsed:?}"
    );
    // Fail-closed: the event ends rather than proceeding with state the
    // trapped guest may have consumed. The host surviving is demonstrated by
    // this test returning at all, within the bound asserted above.
    assert!(
        result.is_err(),
        "a guest that trips a limit must fail the event closed, not continue it"
    );
    Ok(())
}

/// A per-plugin timeout must be able to constrain one plugin more tightly than
/// the global default -- the escape hatch working in the tightening direction.
#[tokio::test]
async fn per_plugin_timeout_overrides_a_looser_global() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_fuel: 0,
        timeout_ms: 60_000, // deliberately far too generous globally
        ..ResolvedLimits::DEFAULTS
    });

    register_adversarial(
        &registry,
        "spin",
        LimitOverrides {
            timeout_ms: Some(300),
            ..Default::default()
        },
    )
    .await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let started = Instant::now();
    let _ = registry.handle_event(event).await;
    let elapsed = started.elapsed();

    assert!(
        elapsed >= Duration::from_millis(200),
        "the guest must actually have run; {elapsed:?} means it was skipped"
    );
    assert!(
        elapsed < Duration::from_secs(30),
        "the per-plugin override must win over the 60s global, took {elapsed:?}"
    );
    Ok(())
}

/// A plugin writing 1 MiB per key in a loop must not be able to grow host
/// memory past its quota, and must not take the request down either.
#[tokio::test]
async fn storage_bomb_is_contained() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_local_storage_bytes: 4 * 1024 * 1024,
        timeout_ms: 5_000,
        ..ResolvedLimits::DEFAULTS
    });

    register_adversarial(&registry, "storage-bomb", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(
        result.is_err(),
        "exhausting the storage quota must not let the event proceed"
    );
    Ok(())
}

/// Guest memory growth is bounded by the store limiter; the trap must end the
/// event rather than killing the proxy.
#[tokio::test]
async fn memory_bomb_is_contained() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_memory_mb: 64,
        timeout_ms: 5_000,
        ..ResolvedLimits::DEFAULTS
    });

    register_adversarial(&registry, "memory-bomb", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(
        result.is_err(),
        "a memory-exhausting guest must fail the event closed"
    );
    Ok(())
}

/// The log-flood and logger-rebind modes must both complete rather than
/// writing 100k lines to the operator's disk, and the operator is told.
///
/// The event timeout is not the subject: the flood is 100,000 host calls,
/// about four seconds of a debug build alone, and the 5 s timeout this had
/// was passed once on a loaded machine, failing the event for a reason the
/// test is not about. It is generous now; the subject is asserted directly
/// (the event completes, and the cap's breach was recorded).
#[tokio::test]
async fn log_flood_is_contained() -> Result<()> {
    for mode in ["log-flood", "logger-rebind"] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            max_log_messages_per_event: 16,
            timeout_ms: u64::try_from(crate::test_utils::EVENT_DEADLINE.as_millis())
                .expect("a minute fits"),
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial(&registry, mode, LimitOverrides::default()).await?;

        let event = sample_request();
        assert_plugin_will_run(&registry, &*event);

        let result = registry.handle_event(event).await;
        // The log budget drops messages past the cap; it does not kill the
        // plugin. So the event completes normally -- containment is the
        // absence of 100,000 log lines, not a failed request. This previously
        // asserted `is_err()`, which passed only because the guest ran out of
        // fuel mid-flood; the exact per-message and per-byte accounting is
        // covered by the unit tests above.
        assert!(
            result.is_ok(),
            "mode {mode}: a log flood must be contained, not fail the event"
        );
        // The messages past the cap were dropped, and that was recorded
        // once, at the transition (the report is not a flood either). Once
        // for `logger-rebind` too: the budget is the event's, built with
        // the provider and shared by every handle the guest acquires, so a
        // fresh handle per message neither resets it nor records again.
        // (A fresh registry per mode: the recorder counts across events.)
        assert_eq!(
            registry.breaches_for_test("test/adversarial").count(),
            1,
            "mode {mode}: the dropped messages are recorded as one breach"
        );
    }
    Ok(())
}

/// A well-behaved event must still pass cleanly through the same machinery:
/// the limits must not be costing correctness on the happy path.
#[tokio::test]
async fn passthrough_plugin_still_works_under_limits() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&registry, "passthrough", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(result.is_ok(), "a benign plugin must not be impeded");

    Ok(())
}

// ---------------------------------------------------------------------------
// Response body amplification
//
// The stream handed to `content.set-body` is guest-controlled and unrelated to
// the size of the request that triggered the event, so without a cap a plugin
// can answer a small request with an unbounded response.
// ---------------------------------------------------------------------------

#[test]
fn body_cap_admits_up_to_the_limit_and_no_further() {
    assert!(body_chunk_admitted(0, 100, 100), "exactly at the cap fits");
    assert!(
        !body_chunk_admitted(0, 101, 100),
        "one past the cap does not"
    );
    assert!(
        body_chunk_admitted(90, 10, 100),
        "a chunk that lands on the cap fits"
    );
    assert!(
        !body_chunk_admitted(90, 11, 100),
        "a chunk that crosses it does not"
    );
}

#[test]
fn body_cap_zero_means_unbounded() {
    // The documented per-plugin escape hatch.
    assert!(body_chunk_admitted(u64::MAX - 1, u64::MAX, 0));
}

#[test]
fn body_cap_arithmetic_saturates() {
    // A guest-supplied length must not be able to wrap the accounting into
    // looking like it fits.
    assert!(
        !body_chunk_admitted(u64::MAX, u64::MAX, 1024),
        "saturating add must not wrap around into an admitted chunk"
    );
}

/// End-to-end: a plugin streaming ~1 GiB into `set-body` under a small cap must
/// not take the host down, and the event must still complete.
#[tokio::test]
async fn body_bomb_is_contained() -> Result<()> {
    use crate::events::content::InboundContent;
    use http_body_util::BodyExt;

    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_response_body_bytes: 64 * 1024,
        timeout_ms: 10_000,
        ..ResolvedLimits::DEFAULTS
    });

    register_adversarial_for(
        &registry,
        "body-bomb",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;

    let (parts, _) = hyper::Response::new(()).into_parts();
    let body = http_body_util::Full::new(Bytes::from_static(b"<html>original</html>"))
        .map_err(|_| wasmtime_wasi_http::p3::bindings::http::types::ErrorCode::InternalError(None))
        .boxed_unsync();
    let content =
        InboundContent::new(parts, "text/html".to_string(), body, test_request_context())?;

    let event: Box<dyn Event> = Box::new(content);
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(
        result.is_err(),
        "an oversized replacement body must fail the event closed rather than \
         streaming an unbounded response"
    );
    Ok(())
}

// ---------------------------------------------------------------------------
// Recovery policy
// ---------------------------------------------------------------------------

/// `handle` returning `none` means "abandon further processing", not "pass the
/// event through". The implementation previously did the latter, contradicting
/// the WIT's own doc comment; a plugin that simply does not care about an event
/// says so by returning the event unchanged.
#[tokio::test]
async fn returning_none_terminates_handling() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&registry, "terminate", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(
        result.is_err(),
        "`none` must end the event, not continue the chain with it"
    );
    Ok(())
}

/// A plugin that returns the event unchanged is saying "not for me" and must
/// pass straight through. This is the case that would break if `none` and
/// "unchanged" were ever conflated again.
#[tokio::test]
async fn returning_the_event_unchanged_passes_through() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&registry, "passthrough", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    assert!(
        registry.handle_event(event).await.is_ok(),
        "an unchanged event must continue the chain"
    );
    Ok(())
}

/// Fail-open recovers the event and continues the chain. `max_fuel: 0` removes
/// the fuel backstop so the epoch deadline is what stops the guest, and the
/// plugin is left having failed mid-event.
#[tokio::test]
async fn fail_open_recovers_a_failed_plugin_and_continues() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_fuel: 0,
        timeout_ms: 300,
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial(&registry, "spin", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(
        result.is_ok(),
        "fail-open must rebuild the event and continue rather than ending it"
    );
    Ok(())
}

/// The same must hold for a panic, which is the failure mode that actually
/// happens by accident.
#[tokio::test]
async fn fail_open_recovers_from_a_guest_panic() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial(&registry, "panic", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    assert!(
        registry.handle_event(event).await.is_ok(),
        "a panicking guest must be recoverable under fail-open"
    );
    Ok(())
}

/// A guest that took part of the body and then died is the case recovery
/// exists for: the host must replay what was consumed and splice on the rest.
#[tokio::test]
async fn fail_open_recovers_after_partial_body_consumption() -> Result<()> {
    use crate::events::content::InboundContent;
    use http_body_util::BodyExt;

    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        max_event_recovery_buffer_bytes: 1024 * 1024,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial_for(
        &registry,
        "panic-mid-body",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;

    let (parts, _) = hyper::Response::new(()).into_parts();
    let body = http_body_util::Full::new(Bytes::from_static(b"<html>original</html>"))
        .map_err(|_| wasmtime_wasi_http::p3::bindings::http::types::ErrorCode::InternalError(None))
        .boxed_unsync();
    let content =
        InboundContent::new(parts, "text/html".to_string(), body, test_request_context())?;

    let event: Box<dyn Event> = Box::new(content);
    assert_plugin_will_run(&registry, &*event);

    assert!(
        registry.handle_event(event).await.is_ok(),
        "a guest that died holding the body must still be recoverable"
    );
    Ok(())
}

/// Recovery is bounded so it cannot itself become a memory-exhaustion vector.
/// Past the budget the host gives up and fails closed rather than rebuilding a
/// truncated event.
#[tokio::test]
async fn fail_open_gives_up_past_the_recovery_budget() -> Result<()> {
    use crate::events::content::InboundContent;
    use http_body_util::BodyExt;

    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        // Smaller than the body the guest will pull through the tee.
        max_event_recovery_buffer_bytes: 64,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial_for(
        &registry,
        "panic-mid-body",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;

    let (parts, _) = hyper::Response::new(()).into_parts();
    let body = http_body_util::Full::new(Bytes::from(vec![b'x'; 8192]))
        .map_err(|_| wasmtime_wasi_http::p3::bindings::http::types::ErrorCode::InternalError(None))
        .boxed_unsync();
    let content =
        InboundContent::new(parts, "text/html".to_string(), body, test_request_context())?;

    let event: Box<dyn Event> = Box::new(content);
    assert_plugin_will_run(&registry, &*event);

    assert!(
        registry.handle_event(event).await.is_err(),
        "past the recovery budget the host must fail closed, not rebuild a \
         truncated event"
    );
    Ok(())
}

/// Fail-closed remains the default, and must not pay for the tee.
#[tokio::test]
async fn fail_closed_still_ends_the_event() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_fuel: 0,
        timeout_ms: 300,
        recovery: RecoveryPolicy::FailClosed,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial(&registry, "spin", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    assert!(
        registry.handle_event(event).await.is_err(),
        "fail-closed must still end the event"
    );
    Ok(())
}

/// Recovery can be enabled for one plugin without enabling it globally.
#[tokio::test]
async fn recovery_can_be_enabled_per_plugin() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        max_fuel: 0,
        timeout_ms: 300,
        recovery: RecoveryPolicy::FailClosed,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial(
        &registry,
        "spin",
        LimitOverrides {
            recovery: Some(RecoveryPolicy::FailOpen),
            ..Default::default()
        },
    )
    .await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    assert!(
        registry.handle_event(event).await.is_ok(),
        "a per-plugin fail-open override must win over a fail-closed global"
    );
    Ok(())
}

/// The recovery policy is per-plugin overridable, like every other dimension.
#[test]
fn recovery_policy_is_per_plugin_overridable() {
    let global = ResolvedLimits {
        recovery: RecoveryPolicy::FailClosed,
        ..ResolvedLimits::DEFAULTS
    };
    let overrides = LimitOverrides {
        recovery: Some(RecoveryPolicy::FailOpen),
        ..Default::default()
    };
    assert_eq!(
        overrides.resolve(&global).recovery,
        RecoveryPolicy::FailOpen
    );
    // ...and the default still inherits.
    assert_eq!(
        LimitOverrides::default().resolve(&global).recovery,
        RecoveryPolicy::FailClosed
    );
}

/// Fail-closed must be what you get without asking, including from an
/// unrecognised configuration value.
#[test]
fn recovery_defaults_to_fail_closed() {
    assert_eq!(RecoveryPolicy::default(), RecoveryPolicy::FailClosed);
    assert_eq!(
        ResolvedLimits::DEFAULTS.recovery,
        RecoveryPolicy::FailClosed
    );
}

// ---------------------------------------------------------------------------
// Structured plugin errors
//
// Reporting failure is data, not a capability: a plugin used to need `logger`
// to say anything, which an operator can decline to grant -- so it fell silent
// exactly when it was least trusted.
// ---------------------------------------------------------------------------

async fn error_from_mode(mode: &str) -> Result<String> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&registry, mode, LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let err = registry
        .handle_event(event)
        .await
        .err()
        .unwrap_or_else(|| panic!("mode {mode}: a reported plugin error must fail the event"));
    Ok(format!("{err:#}"))
}

#[tokio::test]
async fn invalid_configuration_is_reported_by_variant() -> Result<()> {
    let msg = error_from_mode("error-config").await?;
    assert!(
        msg.contains("invalid-configuration"),
        "the variant must be named so it can be matched on, not just described: {msg}"
    );
    Ok(())
}

/// The host has the schema for `capability-kind`, so a plugin can say exactly
/// which grant it is missing and the operator can act on it.
#[tokio::test]
async fn capability_unavailable_names_the_capability() -> Result<()> {
    let msg = error_from_mode("error-capability").await?;
    assert!(msg.contains("capability-unavailable"), "{msg}");
    assert!(
        msg.to_lowercase().contains("annotator"),
        "the missing capability must be identified: {msg}"
    );
    Ok(())
}

/// The message is guest-controlled and crosses the same trust boundary as a log
/// message, so it gets the same escaping. Otherwise closing the logger
/// injection channel would just have moved it.
#[tokio::test]
async fn internal_error_message_is_escaped() -> Result<()> {
    let msg = error_from_mode("error-internal").await?;
    assert!(msg.contains("internal-error"), "{msg}");
    assert!(
        !msg.contains('\n') && !msg.contains('\r'),
        "raw newlines from a guest must not reach the log: {msg:?}"
    );
    assert!(
        !msg.contains('\u{1b}'),
        "escape sequences must not reach a terminal: {msg:?}"
    );
    assert!(
        msg.contains("\\n"),
        "the original content must remain recoverable in escaped form: {msg}"
    );
    Ok(())
}

/// A plugin that reports an error must not be able to keep the event going;
/// the reason is for the operator, and the event still fails closed.
#[tokio::test]
async fn a_reported_error_still_fails_closed() -> Result<()> {
    for mode in ["error-config", "error-capability", "error-internal"] {
        let msg = error_from_mode(mode).await?;
        assert!(
            msg.contains("could not handle"),
            "mode {mode}: the event must fail closed with the reason attached: {msg}"
        );
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Guest panics
//
// These are not exotic: an unwrap on a `None`, an out-of-range index. A panic
// in a wasm guest aborts the instance, so the host sees a trap rather than a
// return value. The proxy must survive it and the event must not proceed.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn guest_panic_fails_closed_and_the_host_survives() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&registry, "panic", LimitOverrides::default()).await?;

    let event = sample_request();
    assert_plugin_will_run(&registry, &*event);

    let result = registry.handle_event(event).await;
    assert!(
        result.is_err(),
        "a panicking guest must fail the event closed"
    );
    Ok(())
}

/// The registry must still be usable afterwards: a panic in one event must not
/// poison the plugin map, the instance cache, or the store machinery for the
/// next request.
#[tokio::test]
async fn the_registry_survives_a_guest_panic_and_keeps_serving() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&registry, "panic", LimitOverrides::default()).await?;

    for i in 0..3 {
        let result = registry.handle_event(sample_request()).await;
        assert!(result.is_err(), "iteration {i}: expected a failed event");
    }

    // A second registry with a benign plugin still works, proving the panic
    // did not corrupt shared engine state.
    let (mut ok_registry, _tmp2) = create_plugin_registry().await?;
    ok_registry.set_limits(ResolvedLimits::DEFAULTS);
    register_adversarial(&ok_registry, "passthrough", LimitOverrides::default()).await?;
    assert!(
        ok_registry.handle_event(sample_request()).await.is_ok(),
        "a benign plugin must still work after another plugin panicked"
    );
    Ok(())
}

// ---------------------------------------------------------------------------
// The event's time and a body's relay (host review 11, finding 2)
// ---------------------------------------------------------------------------

/// A content event whose upstream body is `chunks` pieces `every` apart,
/// then (if `stall`) nothing more for ever.
pub(super) fn dribbled_content(
    chunks: usize,
    every: Duration,
    stall: bool,
) -> Result<Box<dyn Event>> {
    use crate::events::content::InboundContent;
    use http_body_util::BodyExt;
    let frames = futures::stream::unfold(0usize, move |i| async move {
        if i == chunks {
            if stall {
                std::future::pending::<()>().await;
            }
            return None;
        }
        tokio::time::sleep(every).await;
        Some((
            Ok::<_, wasmtime_wasi_http::p3::bindings::http::types::ErrorCode>(
                http_body::Frame::data(Bytes::from(format!("<p>chunk {i}</p>"))),
            ),
            i + 1,
        ))
    });
    let body = http_body_util::StreamBody::new(frames).boxed_unsync();
    let (parts, _) = hyper::Response::new(()).into_parts();
    Ok(Box::new(InboundContent::new(
        parts,
        "text/html".to_string(),
        body,
        test_request_context(),
    )?))
}

/// The plugin's own time (`timeout_ms`) is `handle`'s; a body that keeps
/// arriving after it returned is relayed whole, however long it takes in
/// all: here 1.6 s of body under a 500 ms timeout, behind the test
/// component, which reads the body and writes it back after its comment.
#[tokio::test]
async fn a_body_arriving_past_the_timeout_is_relayed_whole() -> Result<()> {
    use http_body_util::BodyExt;
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        timeout_ms: 500,
        ..ResolvedLimits::DEFAULTS
    });
    crate::test_utils::register_test_component(&registry).await?;
    let event = dribbled_content(8, Duration::from_millis(200), false)?;
    assert_plugin_will_run(&registry, &*event);
    let (event, mut store) = registry
        .handle_event(event)
        .await
        .expect("a body that keeps moving is not cut at the plugin's timeout");
    let crate::wasm::bindgen::Event::InboundContent(content) = event else {
        panic!("a content event")
    };
    let content = store.data_mut().table.delete(content)?;
    let body = content
        .into_response()?
        .into_body()
        .collect()
        .await
        .map_err(|e| anyhow::anyhow!("{e:?}"))?
        .to_bytes();
    let text = String::from_utf8_lossy(&body);
    assert!(text.contains("Processed by"), "{text}");
    for i in 0..8 {
        assert!(
            text.contains(&format!("<p>chunk {i}</p>")),
            "chunk {i}: {text}"
        );
    }
    Ok(())
}

/// An upstream that stalls mid-body, longer than the timeout: the guest is
/// waiting on the upstream, which is not the plugin's time (host review
/// m85, R1), so the event is not cut at `timeout_ms`; the stall is bounded
/// by `RELAY_CAP` and the upstream client's read timeout instead. (It used
/// to be cut, and under fail-open the page then went on unfiltered.)
#[tokio::test]
async fn an_upstream_stalling_mid_body_is_waited_for() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        timeout_ms: 300,
        ..ResolvedLimits::DEFAULTS
    });
    crate::test_utils::register_test_component(&registry).await?;
    let event = dribbled_content(2, Duration::from_millis(50), true)?;
    assert_plugin_will_run(&registry, &*event);
    let waited = tokio::time::timeout(Duration::from_secs(3), registry.handle_event(event)).await;
    assert!(
        waited.is_err(),
        "ten times the timeout later the plugin is still waiting on the upstream, not cut: {:?}",
        waited.map(|r| r.map(|_| ()).map_err(|e| format!("{e:#}")))
    );
    Ok(())
}

/// The bypass R1 closes: a site sends its page with pauses longer than
/// `timeout_ms` between chunks; a fail-open content plugin must still
/// filter it (here: the test component's comment is in the page), not be
/// cut, recovered and skipped.
#[tokio::test]
async fn a_pause_longer_than_the_timeout_does_not_unfilter_the_page() -> Result<()> {
    use http_body_util::BodyExt;
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        timeout_ms: 300,
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    crate::test_utils::register_test_component(&registry).await?;
    let event = dribbled_content(3, Duration::from_millis(900), false)?;
    assert_plugin_will_run(&registry, &*event);
    let (event, mut store) = registry.handle_event(event).await?;
    let crate::wasm::bindgen::Event::InboundContent(content) = event else {
        panic!("a content event")
    };
    let body = store
        .data_mut()
        .table
        .delete(content)?
        .into_response()?
        .into_body()
        .collect()
        .await
        .map_err(|e| anyhow::anyhow!("{e:?}"))?
        .to_bytes();
    let text = String::from_utf8_lossy(&body);
    assert!(
        text.contains("Processed by"),
        "filtered, not skipped: {text}"
    );
    for i in 0..3 {
        assert!(
            text.contains(&format!("<p>chunk {i}</p>")),
            "chunk {i}: {text}"
        );
    }
    Ok(())
}

/// Background work that moves no body (a writer held by a task that never
/// ends, or one that spins without yielding) is cut about the timeout
/// after `handle` returned, and the event fails closed.
#[tokio::test]
async fn background_work_that_moves_no_body_is_cut() -> Result<()> {
    for mode in ["stall-body", "spin-body"] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            max_fuel: 0,
            timeout_ms: 500,
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial_for(
            &registry,
            mode,
            LimitOverrides::default(),
            EventKind::InboundContent,
        )
        .await?;
        let event = dribbled_content(1, Duration::from_millis(1), false)?;
        assert_plugin_will_run(&registry, &*event);
        let started = Instant::now();
        let result = registry.handle_event(event).await;
        let elapsed = started.elapsed();
        assert!(result.is_err(), "{mode}: the event fails closed");
        assert!(
            elapsed >= Duration::from_millis(400) && elapsed < Duration::from_secs(5),
            "{mode}: cut after the bound: {elapsed:?} ({:#})",
            result
                .as_ref()
                .err()
                .map(|e| format!("{e:#}"))
                .unwrap_or_default()
        );
    }
    Ok(())
}
