// SPDX-License-Identifier: AGPL-3.0-only
//! Performance-characteristic tests for the plugin execution path.

use crate::events::Event;
use crate::test_utils::{create_plugin_registry, test_component_path, within};
use bytes::Bytes;
use http_body_util::Full;
use hyper::{Method, Request};
use std::time::{Duration, Instant};
use wasmtime_wasi_http::p3::Request as WasiRequest;

/// Build a fresh Request event each call (events are consumed by handle_event).
fn make_request_event() -> Box<dyn Event> {
    let req = Request::builder()
        .method(Method::GET)
        .uri("https://example.com/test")
        .header("host", "example.com")
        .body(Full::new(Bytes::from("test body")))
        .unwrap();
    let (wasi_req, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req);
    Box::new(wasi_req)
}

/// A plugin invoked many times must only pay component import-resolution
/// (`InstancePre` construction) ONCE — the expensive part of instantiation must
/// not be re-paid on every request. This asserts the resolution counter stays
/// at 1 across N events (it would equal N without the `InstancePre` cache), and
/// also observes that warm per-call latency is far below the cold first call.
#[tokio::test]
async fn instantiation_cost_is_not_repaid_per_event() {
    let (registry, _tmp) = create_plugin_registry().await.unwrap();
    let wasm_path = test_component_path().unwrap();
    let bytes = std::fs::read(&wasm_path).unwrap();
    let plugin = registry.plugin_from_component(bytes).await.unwrap();
    registry.register_plugin(plugin).await.unwrap();

    const N: usize = 25;
    let mut durations = Vec::new();
    for _ in 0..N {
        let event = make_request_event();
        let t = Instant::now();
        let _ = registry.handle_event(event).await.unwrap();
        durations.push(t.elapsed().as_micros());
    }

    let resolutions = registry.instance_pre_resolutions();
    let first = durations[0];
    let mut rest = durations[1..].to_vec();
    rest.sort_unstable();
    let median_rest = rest[rest.len() / 2];
    eprintln!(
        "instantiation: resolutions={resolutions} first={first}us median_rest={median_rest}us"
    );

    // The core guarantee: import resolution happens exactly once for a plugin,
    // regardless of how many events it handles. Without InstancePre caching this
    // would be N.
    assert_eq!(
        resolutions, 1,
        "expected exactly one import resolution across {N} events, got {resolutions}"
    );
}

/// A registry mutation (plugin upload/removal) must not serialize behind an
/// in-flight event, and — because a queued writer on a fair RwLock would also
/// block every NEW reader — must not stall new requests either. Production
/// shares the registry between the proxy request path (which uses it across
/// guest execution, bounded only by `plugins.timeout_ms`) and the web
/// server's plugin-management endpoints.
///
/// This simulates an in-flight event holding a plugin-map snapshot (what
/// `handle_event` holds across guest execution) until the registration has
/// returned, and asserts the registration completes while the snapshot is
/// still held. Serialized behind the snapshot, it would never complete (the
/// snapshot is let go only after it), and the outer deadline fails the test.
/// Before the lock-free registry this test held
/// `Arc<tokio::sync::RwLock<PluginRegistry>>`'s read side instead.
///
/// It used to time the registration against a bound (200 ms, then 400 ms)
/// with the snapshot held for a fixed 500 ms: under the full suite's load
/// the registration took 215 ms, and the test failed for being slow, not
/// for being serialized. No clock is needed to tell the two apart.
#[tokio::test]
async fn mutation_is_not_serialized_behind_inflight_event() {
    let (registry, _tmp) = create_plugin_registry().await.unwrap();
    let wasm_path = test_component_path().unwrap();
    let bytes = std::fs::read(&wasm_path).unwrap();

    // Share the registry the way production does (lib.rs / proxy / web server).
    let registry = std::sync::Arc::new(registry);

    // Parse/compile the plugin up front: only the registration is waited on.
    let plugin = registry.plugin_from_component(bytes).await.unwrap();

    // Simulate an in-flight event: handle_event takes one snapshot of the
    // plugin map and uses it across guest execution. It says when it holds
    // the snapshot, and holds it until it is told the registration ended.
    let (taken_tx, taken_rx) = tokio::sync::oneshot::channel::<()>();
    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
    let inflight = {
        let registry = registry.clone();
        tokio::spawn(async move {
            let snapshot = registry.plugins();
            taken_tx.send(()).expect("the test waits for the snapshot");
            done_rx.await.expect("the test says when it registered");
            // The snapshot is isolated: the mutation that happened meanwhile
            // must not be visible to the in-flight event's view.
            assert!(
                snapshot.is_empty(),
                "in-flight snapshot must keep its consistent (pre-mutation) view"
            );
        })
    };
    within(taken_rx, "the in-flight event's snapshot")
        .await
        .expect("the in-flight task lives");

    within(
        registry.register_plugin(plugin),
        "the registration while an event holds a snapshot (it serialized behind it)",
    )
    .await
    .unwrap();
    // A fresh snapshot (a new request) sees the registered plugin immediately,
    // even while the in-flight event is still running.
    assert!(!inflight.is_finished(), "the snapshot is still held");
    assert_eq!(registry.plugins().len(), 1);
    done_tx.send(()).expect("the in-flight task waits");
    inflight.await.unwrap();
}

/// Re-registering a plugin (an upgrade through `witm plugin add`) must not
/// keep serving the previously resolved component.
#[tokio::test]
async fn reregistration_drops_the_cached_resolution() {
    let (registry, _tmp) = create_plugin_registry().await.unwrap();
    let bytes = std::fs::read(test_component_path().unwrap()).unwrap();

    let plugin = registry.plugin_from_component(bytes.clone()).await.unwrap();
    registry.register_plugin(plugin).await.unwrap();
    let _ = registry.handle_event(make_request_event()).await.unwrap();
    assert_eq!(registry.instance_pre_resolutions(), 1);

    let plugin = registry.plugin_from_component(bytes).await.unwrap();
    registry.register_plugin(plugin).await.unwrap();
    let _ = registry.handle_event(make_request_event()).await.unwrap();
    assert_eq!(
        registry.instance_pre_resolutions(),
        2,
        "the upserted component must be resolved afresh"
    );
}

/// The admission path of a daemon-held grant (host review F9): what every
/// plugin pays on every event (an event capability's match) and on every
/// resource built (a provider's admission), through the mirror, with a
/// table the size of a busy install (fifty plugins, five grants each, and
/// a thousand tombstones). Prints the figure; asserts a generous bound.
#[tokio::test]
async fn admission_through_the_mirror_is_cheap() {
    use crate::plugins::capabilities::Capability;
    use crate::wasm::bindgen::ezco::ezcap::types::Scope as ScopeWire;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::{
        Capability as WitCapability, CapabilityKind, EventKind,
    };
    use icanhaz_client::applications::{HeldGrant, State};
    use icanhaz_client::bindings::broker::ezco::ezcap::types::Scope as WireScope;
    use icanhaz_client::bindings::broker::icanhaz::nocap::types::{
        CapabilityKind as WireKind, ProvidedRequest,
    };
    let mirror = crate::plugins::mirror::for_tests();
    let kinds = [
        CapabilityKind::LocalStorage,
        CapabilityKind::Clock,
        CapabilityKind::HandleEvent(EventKind::Request),
        CapabilityKind::HandleEvent(EventKind::Response),
        CapabilityKind::HandleEvent(EventKind::Connect),
    ];
    let mut revision = 0;
    for p in 0..50 {
        let subject = format!("@bench/p{p}@key");
        let caps: Vec<Capability> = kinds
            .iter()
            .map(|kind| Capability {
                inner: WitCapability {
                    kind: *kind,
                    scope: ScopeWire {
                        when: r#"request.host() != "nope.example""#.to_string(),
                        allow: "true".to_string(),
                    },
                },
                granted: true,
                when: None,
                token: None,
            })
            .collect();
        mirror.set_proposals(&subject, &caps);
        for kind in &kinds {
            revision += 1;
            let token = format!("t{revision}");
            let grant = HeldGrant {
                token: token.clone(),
                subject: Some(subject.clone()),
                kind: WireKind::Provided(ProvidedRequest {
                    kind: crate::plugins::icanhaz::kind_path(kind),
                    app: "witmproxy".to_string(),
                    pinned: Some(subject.clone()),
                    declaration: None,
                }),
                scope: WireScope {
                    when: "true".to_string(),
                    allow: "true".to_string(),
                },
                expires_in_secs: None,
                summary: String::new(),
                revision,
            };
            mirror.apply(&token, revision, State::Current(grant));
        }
    }
    for t in 0..1000 {
        mirror.apply(&format!("gone{t}"), 1, State::Revoked);
    }
    let subject = "@bench/p25@key";
    let request = CapabilityKind::HandleEvent(EventKind::Request);
    let event = make_request_event();
    const N: u32 = 20_000;
    let t = Instant::now();
    for _ in 0..N {
        assert!(mirror.event_admits(subject, &request, &*event));
        let admission = mirror.provider_admission(subject, &CapabilityKind::LocalStorage, subject);
        assert!(matches!(admission, crate::wasm::Admission::Mirrored { .. }));
    }
    let per = t.elapsed() / N;
    eprintln!("admission through the mirror: {per:?} per event match and provider admission");
    assert!(per < Duration::from_millis(1), "{per:?}");
}

/// The measurements of `recovery.md` section 2: requests a second and peak
/// resident memory through a content plugin that reads the body (the test
/// component, which rewrites it) and one that reads nothing (the
/// adversarial component's `passthrough`), fail-closed against fail-open,
/// for 64 KiB, 1 MiB and 16 MiB bodies.
///
/// Ignored: run in a release build, one configuration per process (peak
/// RSS is the process's), by `src/scripts/measure-recovery.sh`, which sets
/// `RECOVERY_MEASURE=<policy>,<bytes>,<reader|nothing>`.
#[tokio::test]
#[ignore = "a measurement, not a test: run by src/scripts/measure-recovery.sh"]
async fn measure_recovery_costs() {
    use crate::events::content::InboundContent;
    use crate::plugins::limits::{LimitOverrides, RecoveryPolicy, ResolvedLimits};
    use http_body_util::BodyExt;
    let Ok(spec) = std::env::var("RECOVERY_MEASURE") else {
        return;
    };
    let mut parts = spec.split(',');
    let policy = match parts.next() {
        Some("fail-open") => RecoveryPolicy::FailOpen,
        _ => RecoveryPolicy::FailClosed,
    };
    let bytes: usize = parts
        .next()
        .and_then(|b| b.parse().ok())
        .expect("RECOVERY_MEASURE=<policy>,<bytes>,<reader|nothing>");
    let reader = parts.next() == Some("reader");

    let (mut registry, _tmp) = create_plugin_registry().await.expect("a registry");
    registry.set_limits(ResolvedLimits {
        recovery: policy,
        ..ResolvedLimits::DEFAULTS
    });
    if reader {
        crate::test_utils::register_test_component(&registry)
            .await
            .expect("the test component");
    } else {
        super::adversarial_tests::register_adversarial_named(
            &registry,
            "adversarial",
            "passthrough",
            LimitOverrides::default(),
            crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind::InboundContent,
        )
        .await
        .expect("the adversarial component");
    }
    let chunk = Bytes::from(vec![b'x'; 16 * 1024]);
    let frames = bytes.div_ceil(chunk.len());
    let event = || -> Box<dyn Event> {
        let data = (0..frames).map({
            let chunk = chunk.clone();
            move |_| Ok(http_body::Frame::data(chunk.clone()))
        });
        let body = http_body_util::StreamBody::new(futures::stream::iter(data)).boxed_unsync();
        let (parts, _) = hyper::Response::new(()).into_parts();
        Box::new(
            InboundContent::new(
                parts,
                "text/html".to_string(),
                body,
                super::adversarial_tests::test_request_context(),
            )
            .expect("content"),
        )
    };
    // Warm up, then as many requests as fit in three seconds (at least 5).
    let _ = registry.handle_event(event()).await;
    let started = Instant::now();
    let mut done = 0u64;
    while done < 5 || started.elapsed() < Duration::from_secs(3) {
        let (ev, mut store) = registry.handle_event(event()).await.expect("handled");
        let crate::wasm::bindgen::Event::InboundContent(c) = ev else {
            panic!("content")
        };
        let content = store.data_mut().table.delete(c).expect("content");
        let body = content
            .into_response()
            .expect("a response")
            .into_body()
            .collect()
            .await
            .expect("a body");
        let body = body.to_bytes();
        assert!(body.len() >= bytes);
        // The reader really read and rewrote it (else this measures nothing).
        assert_eq!(
            reader,
            String::from_utf8_lossy(&body).contains("Processed by"),
            "the plugin ran as configured"
        );
        done += 1;
    }
    let rate = done as f64 / started.elapsed().as_secs_f64();
    let peak_kib = std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("VmHWM:"))
                .and_then(|l| l.split_whitespace().nth(1).map(str::to_string))
        })
        .unwrap_or_default();
    println!("MEASURE {spec} requests_per_s={rate:.1} peak_rss_kib={peak_kib} requests={done}");
}
