// SPDX-License-Identifier: AGPL-3.0-only
//! What happens when a plugin fails: the operator's policy
//! (`docs/agent-2026-11-13/recovery.md`), through the registry, with the
//! adversarial component as the failing plugin.

use anyhow::Result;
use bytes::Bytes;
use http_body_util::BodyExt;
use wasmtime_wasi_http::p3::bindings::http::types::ErrorCode;

use super::adversarial_tests::{
    assert_plugin_will_run, register_adversarial_for, test_request_context,
};
use crate::events::Event;
use crate::events::content::InboundContent;
use crate::plugins::limits::{LimitOverrides, RecoveryPolicy, ResolvedLimits};
use crate::test_utils::create_plugin_registry;
use crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind;

const PLUGIN: &str = "test/adversarial";

/// A content event over `body`, as the proxy builds one (no encoding).
fn content_over(
    body: http_body_util::combinators::UnsyncBoxBody<Bytes, ErrorCode>,
) -> Result<Box<dyn Event>> {
    let (parts, _) = hyper::Response::new(()).into_parts();
    Ok(Box::new(InboundContent::new(
        parts,
        "text/html".to_string(),
        body,
        test_request_context(),
    )?))
}

/// `n` frames of `frame`, then (if `fail`) the upstream's reset.
fn frames(
    frame: Bytes,
    n: usize,
    fail: bool,
) -> http_body_util::combinators::UnsyncBoxBody<Bytes, ErrorCode> {
    let data = (0..n).map(move |_| Ok(http_body::Frame::data(frame.clone())));
    let end = fail.then_some(Err(ErrorCode::ConnectionTerminated));
    http_body_util::StreamBody::new(futures::stream::iter(data.chain(end))).boxed_unsync()
}

/// Run `event` through the registry and hand back the client's response
/// body, collected (an `Err` when the body ended in an error), and the
/// store the registry returned.
async fn through(
    registry: &crate::PluginRegistry,
    event: Box<dyn Event>,
) -> Result<(
    std::result::Result<Bytes, ErrorCode>,
    wasmtime::Store<crate::wasm::Host>,
)> {
    let (event, mut store) = registry.handle_event(event).await?;
    let crate::wasm::bindgen::Event::InboundContent(content) = event else {
        anyhow::bail!("a content event comes back as content")
    };
    let content = store.data_mut().table.delete(content)?;
    let body = content
        .into_response()?
        .into_body()
        .collect()
        .await
        .map(|c| c.to_bytes());
    Ok((body, store))
}

// ==============================================================================
// The critique's findings 1, 2, 4 and 9 (each failed before its fix)
// ==============================================================================

/// Finding 1: after a fail-open plugin succeeded without reading, the body
/// flows to the client and the tee records none of it. Before the fix the
/// tee kept recording what the client pulled, up to the cap, and then
/// reported a breach of the cap for a plugin that had long finished.
#[tokio::test]
async fn after_a_fail_open_plugin_succeeds_a_32_mib_body_flows_unrecorded() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        max_event_recovery_buffer_bytes: 1024 * 1024,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial_for(
        &registry,
        "passthrough",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;
    let chunk = Bytes::from(vec![b'x'; 64 * 1024]);
    let event = content_over(frames(chunk, 512, false))?;
    assert_plugin_will_run(&registry, &*event);

    let (body, _store) = through(&registry, event).await?;
    let body = body.map_err(|e| anyhow::anyhow!("{e:?}"))?;
    assert_eq!(body.len(), 32 * 1024 * 1024, "the whole body flows");
    assert_eq!(
        registry.breaches_for_test(PLUGIN).count(),
        0,
        "nothing is recorded once the plugin's run ended"
    );
    Ok(())
}

/// Finding 2: a plugin that cannot be started has failed. Under
/// fail-closed the event fails (before the fix the plugin was skipped and
/// the event went on); under fail-open it goes on without the plugin.
#[tokio::test]
async fn a_plugin_that_cannot_start_refuses_under_fail_closed_and_is_skipped_under_fail_open()
-> Result<()> {
    for (policy, refuses) in [
        (RecoveryPolicy::FailClosed, true),
        (RecoveryPolicy::FailOpen, false),
    ] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: policy,
            ..ResolvedLimits::DEFAULTS
        });
        // One MiB of linear memory is less than the component starts with.
        register_adversarial_for(
            &registry,
            "passthrough",
            LimitOverrides {
                max_memory_mb: Some(1),
                ..Default::default()
            },
            EventKind::InboundContent,
        )
        .await?;
        let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 1, false))?;
        assert_plugin_will_run(&registry, &*event);
        match registry.handle_event(event).await {
            Ok(_) => assert!(!refuses, "{policy:?}: the event must be refused"),
            Err(e) => {
                assert!(refuses, "{policy:?}: the event goes on: {e:#}");
                assert!(format!("{e:#}").contains("could not be started"), "{e:#}");
            }
        }
    }
    Ok(())
}

/// Finding 4: an upstream reset under a fail-open plugin that then failed
/// still fails the client's response. Before the fix the rebuilt body
/// ended cleanly: a short 200.
#[tokio::test]
async fn an_upstream_reset_under_a_recovered_plugin_still_fails_the_response() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial_for(
        &registry,
        "panic-mid-body",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;
    let event = content_over(frames(Bytes::from_static(b"<html>half a page"), 3, true))?;
    assert_plugin_will_run(&registry, &*event);

    let (body, _store) = through(&registry, event).await?;
    assert!(
        body.is_err(),
        "the client's response ends in the upstream's error, not cleanly: {body:?}"
    );
    Ok(())
}

/// Finding 4, more cases: the error survives recovery for a request and a
/// response event too, and when a later plugin of the chain is the one
/// that fails and recovers.
#[tokio::test]
async fn an_upstream_reset_survives_recovery_for_every_event_and_a_later_plugin() -> Result<()> {
    use wasmtime_wasi_http::WasiHttpView as _;
    use wasmtime_wasi_http::p3::{Request as WasiRequest, Response as WasiResponse};
    for kind in [EventKind::Request, EventKind::Response] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: RecoveryPolicy::FailOpen,
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial_for(&registry, "panic", LimitOverrides::default(), kind).await?;
        let body = frames(Bytes::from_static(b"half a body"), 2, true);
        let event: Box<dyn Event> = if kind == EventKind::Request {
            let req = hyper::Request::builder()
                .method("POST")
                .uri("https://example.com/upload")
                .body(body)?;
            Box::new(WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), req).0)
        } else {
            let (res, _) = WasiResponse::from_http(
                wasmtime_wasi_http::default_hooks(),
                hyper::Response::new(body),
            );
            Box::new(crate::events::response::ContextualResponse {
                request: test_request_context(),
                response: res,
            })
        };
        let (event, mut store) = registry.handle_event(event).await?;
        assert_eq!(
            store.data().witmproxy_ctx.breaches.plugin_id(),
            "<event>",
            "{kind:?}: recovered"
        );
        let collected = match event {
            crate::wasm::bindgen::Event::Request(r) => {
                let req = store.data_mut().http().table.delete(r)?;
                let (req, _) = req
                    .into_http(&mut store, async { Ok(()) })
                    .map_err(|e| anyhow::anyhow!("{e:?}"))?;
                req.into_body()
                    .collect()
                    .await
                    .map(|_| ())
                    .map_err(|e| format!("{e:?}"))
            }
            crate::wasm::bindgen::Event::Response(r) => {
                let res = store.data_mut().http().table.delete(r.response)?;
                let res = res
                    .into_http(&mut store, async { Ok(()) })
                    .map_err(|e| anyhow::anyhow!("{e:?}"))?;
                res.into_body()
                    .collect()
                    .await
                    .map(|_| ())
                    .map_err(|e| format!("{e:?}"))
            }
            _ => anyhow::bail!("{kind:?} comes back as itself"),
        };
        assert!(collected.is_err(), "{kind:?}: the reset survives recovery");
    }

    // Two content plugins: one passes the body through, the other reads it
    // and fails. Whatever the order, the response ends in the error.
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    super::adversarial_tests::register_adversarial_named(
        &registry,
        "first",
        "passthrough",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;
    super::adversarial_tests::register_adversarial_named(
        &registry,
        "second",
        "panic-mid-body",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;
    let event = content_over(frames(Bytes::from_static(b"<html>half"), 3, true))?;
    let (body, _) = through(&registry, event).await?;
    assert!(
        body.is_err(),
        "a later plugin's recovery keeps the reset: {body:?}"
    );
    Ok(())
}

/// Finding 9: recovery from the last plugin of a chain does not hand the
/// failed plugin's store on. The store the registry returns (the one the
/// proxy drives until the client has read the body) is the host's own,
/// so the failed one is gone before the body ends.
#[tokio::test]
async fn recovery_drops_the_failed_plugins_store() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    register_adversarial_for(
        &registry,
        "panic-mid-body",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;
    let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 4, false))?;
    assert_plugin_will_run(&registry, &*event);

    let (body, store) = through(&registry, event).await?;
    assert_eq!(
        body.map_err(|e| anyhow::anyhow!("{e:?}"))?,
        Bytes::from("<p>page</p>".repeat(4)),
        "the original, rebuilt"
    );
    assert_eq!(
        store.data().witmproxy_ctx.breaches.plugin_id(),
        "<event>",
        "the store handed on is the host's, not the failed plugin's"
    );
    Ok(())
}

/// The 502 a refusal sends is one fixed body: neither the plugin's id nor
/// its error reaches the page.
#[tokio::test]
async fn a_refusal_carries_the_fixed_body() -> Result<()> {
    let error = anyhow::anyhow!("plugin {PLUGIN} failed: boom at <secret path>");
    let response = crate::proxy::plugin_refusal("content", &error);
    assert_eq!(response.status(), hyper::StatusCode::BAD_GATEWAY);
    let body = response
        .into_body()
        .collect()
        .await
        .map_err(|e| anyhow::anyhow!("{e:?}"))?
        .to_bytes();
    assert_eq!(body, crate::proxy::PLUGIN_REFUSAL_BODY.as_bytes());
    Ok(())
}

// ==============================================================================
// The policy per plugin (section 1)
// ==============================================================================

/// Two plugins on one event, both failing: the one set to fail open
/// recovers, the one that inherits fail-closed refuses. Whichever order the
/// chain takes them in, the refusal names the fail-closed one.
#[tokio::test]
async fn a_fail_open_override_on_one_plugin_and_not_another() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    super::adversarial_tests::register_adversarial_named(
        &registry,
        "lenient",
        "panic",
        LimitOverrides {
            recovery: Some(RecoveryPolicy::FailOpen),
            ..Default::default()
        },
        EventKind::InboundContent,
    )
    .await?;
    super::adversarial_tests::register_adversarial_named(
        &registry,
        "strict",
        "panic",
        LimitOverrides::default(),
        EventKind::InboundContent,
    )
    .await?;
    for _ in 0..4 {
        let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 1, false))?;
        let error = registry
            .handle_event(event)
            .await
            .err()
            .expect("the fail-closed plugin refuses");
        let text = format!("{error:#}");
        assert!(text.contains("test/strict"), "{text}");
        assert!(!text.contains("test/lenient"), "{text}");
    }

    // Alone, the fail-open one recovers.
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits::DEFAULTS);
    super::adversarial_tests::register_adversarial_named(
        &registry,
        "lenient",
        "panic",
        LimitOverrides {
            recovery: Some(RecoveryPolicy::FailOpen),
            ..Default::default()
        },
        EventKind::InboundContent,
    )
    .await?;
    let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 1, false))?;
    let (body, _) = through(&registry, event).await?;
    assert_eq!(
        body.map_err(|e| anyhow::anyhow!("{e:?}"))?,
        Bytes::from_static(b"<p>page</p>")
    );
    Ok(())
}

/// A returned error is a failure under the policy: under fail-open the
/// event goes on (it used to refuse whatever the policy), under
/// fail-closed it refuses.
#[tokio::test]
async fn a_returned_error_fails_open_under_fail_open() -> Result<()> {
    for mode in ["error-config", "error-capability", "error-internal"] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: RecoveryPolicy::FailOpen,
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial_for(
            &registry,
            mode,
            LimitOverrides::default(),
            EventKind::InboundContent,
        )
        .await?;
        let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 2, false))?;
        assert_plugin_will_run(&registry, &*event);
        let (body, store) = through(&registry, event).await?;
        assert_eq!(
            body.map_err(|e| anyhow::anyhow!("{e:?}"))?,
            Bytes::from("<p>page</p>".repeat(2)),
            "{mode}"
        );
        // The store handed back is the host's only after a recovery: the
        // plugin ran and failed, it did not pass the page through.
        assert_eq!(
            store.data().witmproxy_ctx.breaches.plugin_id(),
            "<event>",
            "{mode}: the plugin failed and was recovered"
        );

        // Its fail-closed half: the same error refuses.
        let (mut closed, _tmp) = create_plugin_registry().await?;
        closed.set_limits(ResolvedLimits::DEFAULTS);
        register_adversarial_for(
            &closed,
            mode,
            LimitOverrides::default(),
            EventKind::InboundContent,
        )
        .await?;
        let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 2, false))?;
        let error = closed.handle_event(event).await.err().expect("refused");
        assert!(
            format!("{error:#}").contains("could not handle"),
            "{mode}: {error:#}"
        );
    }
    Ok(())
}

/// A scope that cannot be evaluated for the event (here: it indexes a
/// header the request does not have) is the plugin's failure: fail-closed
/// refuses, fail-open goes on without the plugin. It used to read as "no
/// match", whatever the policy.
#[tokio::test]
async fn a_scope_that_errors_refuses_under_fail_closed_and_is_skipped_under_fail_open() -> Result<()>
{
    for (policy, refuses) in [
        (RecoveryPolicy::FailClosed, true),
        (RecoveryPolicy::FailOpen, false),
    ] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: policy,
            ..ResolvedLimits::DEFAULTS
        });
        super::adversarial_tests::register_adversarial_scoped(
            &registry,
            "adversarial",
            "passthrough",
            LimitOverrides::default(),
            EventKind::InboundContent,
            r#"request.headers()["x-filter-me"][0] == "yes""#,
        )
        .await?;
        let event = content_over(frames(Bytes::from_static(b"<p>page</p>"), 1, false))?;
        match registry.handle_event(event).await {
            Ok(_) => assert!(!refuses, "{policy:?}: must refuse"),
            Err(e) => {
                assert!(refuses, "{policy:?}: goes on: {e:#}");
                assert!(
                    format!("{e:#}").contains("scope could not be evaluated"),
                    "{e:#}"
                );
            }
        }
    }
    Ok(())
}

// ==============================================================================
// The recording's costs (section 2)
// ==============================================================================

/// The property, through the registry and the real component: a plugin that
/// reads k bytes of a content body and traps leaves the client with the
/// decoded original exactly, trailers included, for k across the frame
/// boundaries and the end, in three framings; and for a gzip body, whose
/// original (what the plugin was handed) is the decoded one.
#[tokio::test]
async fn a_plugin_that_reads_k_bytes_and_traps_leaves_the_decoded_original() -> Result<()> {
    let len = 10_000usize;
    let data: Vec<u8> = (b'a'..=b'z').cycle().take(len).collect();
    let mut trailers = hyper::HeaderMap::new();
    trailers.insert("x-digest", hyper::header::HeaderValue::from_static("d1"));
    let ks = [0, 1, 999, 1000, 1001, len - 1, len, len + 1];

    for k in ks {
        // One registry per k: the plugin's mode is its configuration.
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: RecoveryPolicy::FailOpen,
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial_for(
            &registry,
            &format!("panic-after:{k}"),
            LimitOverrides::default(),
            EventKind::InboundContent,
        )
        .await?;
        for chunk in [7usize, 1000, len] {
            let mut frames: Vec<std::result::Result<http_body::Frame<Bytes>, ErrorCode>> = data
                .chunks(chunk)
                .map(|c| Ok(http_body::Frame::data(Bytes::copy_from_slice(c))))
                .collect();
            frames.push(Ok(http_body::Frame::trailers(trailers.clone())));
            let body =
                http_body_util::StreamBody::new(futures::stream::iter(frames)).boxed_unsync();
            let (event, mut store) = registry.handle_event(content_over(body)?).await?;
            let crate::wasm::bindgen::Event::InboundContent(content) = event else {
                anyhow::bail!("content")
            };
            // The store handed back is the host's only after a recovery:
            // proof the plugin failed rather than passed the body through.
            assert_eq!(
                store.data().witmproxy_ctx.breaches.plugin_id(),
                "<event>",
                "k {k} chunk {chunk}: the plugin failed"
            );
            let content = store.data_mut().table.delete(content)?;
            let collected = content
                .into_response()?
                .into_body()
                .collect()
                .await
                .map_err(|e| anyhow::anyhow!("k {k} chunk {chunk}: {e:?}"))?;
            assert_eq!(collected.trailers(), Some(&trailers), "k {k} chunk {chunk}");
            assert_eq!(
                collected.to_bytes().as_ref(),
                data.as_slice(),
                "k {k} chunk {chunk}"
            );
        }

        // Gzip on the wire: the plugin is handed the decoded body, and that
        // is what recovery forwards (without `Content-Encoding`).
        let gzipped = {
            use tokio::io::AsyncReadExt as _;
            let mut out = Vec::new();
            async_compression::tokio::bufread::GzipEncoder::new(data.as_slice())
                .read_to_end(&mut out)
                .await?;
            out
        };
        let (mut parts, _) = hyper::Response::new(()).into_parts();
        parts.headers.insert(
            hyper::header::CONTENT_ENCODING,
            hyper::header::HeaderValue::from_static("gzip"),
        );
        let body = frames_of(Bytes::from(gzipped));
        let event: Box<dyn Event> = Box::new(InboundContent::new(
            parts,
            "text/html".to_string(),
            body,
            test_request_context(),
        )?);
        let (event, mut store) = registry.handle_event(event).await?;
        let crate::wasm::bindgen::Event::InboundContent(content) = event else {
            anyhow::bail!("content")
        };
        assert_eq!(store.data().witmproxy_ctx.breaches.plugin_id(), "<event>");
        let response = store.data_mut().table.delete(content)?.into_response()?;
        assert!(
            response
                .headers()
                .get(hyper::header::CONTENT_ENCODING)
                .is_none()
        );
        let body = response
            .into_body()
            .collect()
            .await
            .map_err(|e| anyhow::anyhow!("gzip k {k}: {e:?}"))?
            .to_bytes();
        assert_eq!(body.as_ref(), data.as_slice(), "gzip k {k}");
        // Per k, on the registry that ran it: every recording given back.
        assert_eq!(registry.recording_budget().held(), 0, "k {k}");
        assert!(
            registry.recording_budget().started() > 0,
            "k {k}: recorded at all"
        );
    }
    Ok(())
}

fn frames_of(bytes: Bytes) -> http_body_util::combinators::UnsyncBoxBody<Bytes, ErrorCode> {
    frames(bytes, 1, false)
}

/// Past the plugin's cap, and past the total for all recordings, a failure
/// refuses the request, and the error says which.
#[tokio::test]
async fn past_the_cap_or_the_total_a_failure_refuses_and_says_why() -> Result<()> {
    for (per_event, total, says) in [
        (1024, 0, "recording cap"),
        (0, 16 * 1024, "--plugin-recovery-total-bytes"),
    ] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: RecoveryPolicy::FailOpen,
            max_event_recovery_buffer_bytes: per_event,
            ..ResolvedLimits::DEFAULTS
        });
        registry.set_recovery_total_bytes(total);
        register_adversarial_for(
            &registry,
            "panic-mid-body",
            LimitOverrides::default(),
            EventKind::InboundContent,
        )
        .await?;
        let event = content_over(frames(Bytes::from(vec![b'x'; 4096]), 16, false))?;
        let error = registry
            .handle_event(event)
            .await
            .err()
            .expect("unrecoverable: refused");
        let text = format!("{error:#}");
        assert!(text.contains(says), "{text}");
        assert_eq!(registry.recording_budget().held(), 0, "nothing left held");
    }
    Ok(())
}

/// A fail-closed plugin's events start no recording at all, even when the
/// plugin reads the whole body; a fail-open one's start one, and hold
/// nothing once the event is over.
#[tokio::test]
async fn a_fail_closed_plugin_allocates_no_recording() -> Result<()> {
    for (policy, started) in [
        (RecoveryPolicy::FailClosed, 0),
        (RecoveryPolicy::FailOpen, 1),
    ] {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            recovery: policy,
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial_for(
            &registry,
            "panic-mid-body",
            LimitOverrides::default(),
            EventKind::InboundContent,
        )
        .await?;
        let event = content_over(frames(Bytes::from(vec![b'x'; 4096]), 8, false))?;
        let _ = registry.handle_event(event).await;
        assert_eq!(registry.recording_budget().started(), started, "{policy:?}");
        assert_eq!(registry.recording_budget().held(), 0, "{policy:?}");
    }
    Ok(())
}

// ==============================================================================
// The code critique of the first pass
// ==============================================================================

/// Critique 1: an update without `?recovery=` keeps the stored policy in
/// the running plugin, not only in the row (it used to run with none until
/// a restart: a fail-closed filter under a global fail-open failed open).
/// Another publisher's plugin under the id gets none of it, and is told.
#[tokio::test]
async fn an_update_keeps_its_policy_and_another_publisher_does_not() -> Result<()> {
    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
    let kept = LimitOverrides {
        recovery: Some(RecoveryPolicy::FailClosed),
        max_memory_mb: Some(256),
        ..Default::default()
    };
    super::adversarial_tests::register_adversarial_signed(&registry, vec![], kept).await?;
    // The same publisher's update, carrying nothing.
    let installed = super::adversarial_tests::register_adversarial_signed(
        &registry,
        vec![],
        LimitOverrides::default(),
    )
    .await?;
    assert!(!installed.dropped_overrides);
    let plugin = registry.plugins().get(PLUGIN).cloned().expect("installed");
    assert_eq!(
        registry.overrides_of(&plugin),
        kept,
        "the running plugin keeps them"
    );

    // Another publisher under the same id.
    let installed = super::adversarial_tests::register_adversarial_signed(
        &registry,
        vec![7; 32],
        LimitOverrides::default(),
    )
    .await?;
    assert!(installed.dropped_overrides, "the install says so");
    let plugin = registry.plugins().get(PLUGIN).cloned().expect("installed");
    assert_eq!(registry.overrides_of(&plugin), LimitOverrides::default());
    let stored = crate::plugins::registry::stored_overrides(&registry.db, "test", "adversarial")
        .await?
        .expect("a row");
    assert_eq!(stored, LimitOverrides::default(), "and the row has none");
    Ok(())
}

// ==============================================================================
// The breaker, wired (section 3), through the registry's chain
// ==============================================================================

mod breaker {
    use super::*;
    use crate::plugins::breaker::{RequestClass, RequestOrigin};
    use crate::proxy::tenant::TenantContext;

    fn origin(host: &str, class: RequestClass) -> RequestOrigin {
        RequestOrigin {
            host: Some(host.to_string()),
            class,
        }
    }

    fn tenant(id: Option<&str>) -> TenantContext {
        TenantContext {
            tenant_id: id.map(str::to_string),
            peer: None,
            unix: false,
            connect_errored: Default::default(),
        }
    }

    /// A content event whose request context names `ctx_host` (what a
    /// plugin could have rewritten), over a small page.
    fn page(ctx_host: &str) -> Result<Box<dyn Event>> {
        let (parts, _) = hyper::Response::new(()).into_parts();
        let mut ctx = test_request_context();
        ctx.host = ctx_host.to_string();
        Ok(Box::new(InboundContent::new(
            parts,
            "text/html".to_string(),
            frames(Bytes::from_static(b"<p>page</p>"), 1, false),
            ctx,
        )?))
    }

    fn runs(registry: &crate::PluginRegistry) -> u64 {
        registry
            .runs
            .lock()
            .map(|m| m.get(PLUGIN).copied().unwrap_or(0))
            .unwrap_or(0)
    }

    async fn panicking(
        limits: LimitOverrides,
    ) -> Result<(crate::PluginRegistry, tempfile::TempDir)> {
        let (mut registry, tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits::DEFAULTS);
        register_adversarial_for(&registry, "panic", limits, EventKind::InboundContent).await?;
        Ok((registry, tmp))
    }

    fn open_after(n: u64) -> LimitOverrides {
        LimitOverrides {
            recovery: Some(RecoveryPolicy::FailOpen),
            breaker_failures: Some(n),
            ..Default::default()
        }
    }

    /// Trips at exactly N recovered failures in sequence; covered traffic
    /// is skipped without a guest call, untouched; another host and another
    /// tenant still run the plugin; a reset runs it again.
    #[tokio::test]
    async fn trips_at_n_covers_without_a_guest_call_and_resets() -> Result<()> {
        let (registry, _tmp) = panicking(open_after(3)).await?;
        let victim = origin("www.youtube.com", RequestClass::Countable);
        let anon = tenant(None);
        for i in 1..=3 {
            registry
                .handle_event_from(page("www.youtube.com")?, &anon, Some(&victim))
                .await?;
            assert_eq!(runs(&registry), i);
        }
        let (event, mut store) = registry
            .handle_event_from(page("www.youtube.com")?, &anon, Some(&victim))
            .await?;
        assert_eq!(runs(&registry), 3, "covered: no guest call");
        let crate::wasm::bindgen::Event::InboundContent(c) = event else {
            anyhow::bail!("content")
        };
        let body = store
            .data_mut()
            .table
            .delete(c)?
            .into_response()?
            .into_body()
            .collect()
            .await
            .map_err(|e| anyhow::anyhow!("{e:?}"))?
            .to_bytes();
        assert_eq!(body, Bytes::from_static(b"<p>page</p>"), "untouched");

        let other_host = origin("m.youtube.com", RequestClass::Countable);
        registry
            .handle_event_from(page("m.youtube.com")?, &anon, Some(&other_host))
            .await?;
        assert_eq!(runs(&registry), 4, "another host still runs it");
        registry
            .handle_event_from(
                page("www.youtube.com")?,
                &tenant(Some("bob")),
                Some(&victim),
            )
            .await?;
        assert_eq!(runs(&registry), 5, "another tenant still runs it");

        let tripped = registry
            .breakers()
            .tripped(PLUGIN, std::time::Instant::now());
        assert_eq!(tripped.len(), 1);
        assert_eq!(tripped[0].host, "www.youtube.com");
        assert_eq!(
            registry.breakers().reset(PLUGIN, Some("www.youtube.com")),
            1
        );
        registry
            .handle_event_from(page("www.youtube.com")?, &anon, Some(&victim))
            .await?;
        assert_eq!(runs(&registry), 6, "reset: it runs again");
        Ok(())
    }

    /// Fail-closed with the breaker on: a tripped breaker refuses without
    /// running the plugin, and no sequence of failures lets a matching
    /// event through (every one is an error, which the proxy turns into
    /// the fixed 502).
    #[tokio::test]
    async fn fail_closed_with_the_breaker_on_refuses_and_never_forwards() -> Result<()> {
        let (registry, _tmp) = panicking(LimitOverrides {
            recovery: Some(RecoveryPolicy::FailClosed),
            breaker: Some(true),
            breaker_failures: Some(2),
            ..Default::default()
        })
        .await?;
        let victim = origin("bank.example", RequestClass::Countable);
        let cross = origin("bank.example", RequestClass::NotCountable);
        for i in 0..20 {
            let from = if i % 3 == 0 { &cross } else { &victim };
            let result = registry
                .handle_event_from(page("bank.example")?, &tenant(None), Some(from))
                .await;
            assert!(result.is_err(), "event {i} was forwarded");
        }
        assert!(
            runs(&registry) < 20,
            "the breaker tripped: {}",
            runs(&registry)
        );
        Ok(())
    }

    /// Cross-site and same-site failures are not evidence, and never trip.
    #[tokio::test]
    async fn cross_site_failures_do_not_count() -> Result<()> {
        let (registry, _tmp) = panicking(open_after(1)).await?;
        let cross = origin("www.youtube.com", RequestClass::NotCountable);
        for i in 1..=10 {
            registry
                .handle_event_from(page("www.youtube.com")?, &tenant(None), Some(&cross))
                .await?;
            assert_eq!(runs(&registry), i, "never covered");
        }
        assert!(
            registry
                .breakers()
                .tripped(PLUGIN, std::time::Instant::now())
                .is_empty()
        );
        Ok(())
    }

    /// The key is the origin the proxy read from the client's request, not
    /// the request context the event carries (which a plugin can rewrite).
    #[tokio::test]
    async fn a_rewritten_context_does_not_move_the_key() -> Result<()> {
        let (registry, _tmp) = panicking(open_after(2)).await?;
        let victim = origin("victim.example", RequestClass::Countable);
        for _ in 0..2 {
            registry
                .handle_event_from(page("decoy.example")?, &tenant(None), Some(&victim))
                .await?;
        }
        let tripped = registry
            .breakers()
            .tripped(PLUGIN, std::time::Instant::now());
        assert_eq!(tripped.len(), 1);
        assert_eq!(tripped[0].host, "victim.example", "{tripped:?}");
        let decoy = origin("decoy.example", RequestClass::Countable);
        let before = runs(&registry);
        registry
            .handle_event_from(page("decoy.example")?, &tenant(None), Some(&decoy))
            .await?;
        assert_eq!(
            runs(&registry),
            before + 1,
            "the decoy's own traffic still runs it"
        );
        Ok(())
    }

    /// Critique 5 and host review R2: a plugin that read a body to its end
    /// (the upstream paused between chunks) and then trapped has failed by
    /// itself. The "waiting on the upstream" mark, left set at the end of
    /// the body, used to excuse it, so the breaker never counted it.
    #[tokio::test]
    async fn a_trap_after_the_body_ended_is_counted() -> Result<()> {
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits::DEFAULTS);
        register_adversarial_for(
            &registry,
            "panic-after:100000",
            open_after(1),
            EventKind::InboundContent,
        )
        .await?;
        let victim = origin("slow.example", RequestClass::Countable);
        // Two chunks, then a pause, then the end: the guest's last read
        // waits, and the body ends while it does.
        let frames = futures::stream::unfold(0usize, |i| async move {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            (i < 2).then(|| {
                (
                    Ok::<_, ErrorCode>(http_body::Frame::data(Bytes::from_static(b"<p>x</p>"))),
                    i + 1,
                )
            })
        });
        let event = content_over(http_body_util::StreamBody::new(frames).boxed_unsync())?;
        registry
            .handle_event_from(event, &tenant(None), Some(&victim))
            .await?;
        assert_eq!(
            registry
                .breakers()
                .tripped(PLUGIN, std::time::Instant::now())
                .len(),
            1,
            "the trap counted (one failure trips it)"
        );
        Ok(())
    }

    /// Critique 9: a recovery PUT that changes nothing leaves the
    /// breakers as they are; one that changes a setting closes them.
    #[tokio::test]
    async fn only_a_real_change_resets_the_breakers() -> Result<()> {
        use crate::plugins::limits::{RecoveryChange, Setting};
        let (registry, _tmp) = panicking(open_after(1)).await?;
        let victim = origin("www.youtube.com", RequestClass::Countable);
        registry
            .handle_event_from(page("www.youtube.com")?, &tenant(None), Some(&victim))
            .await?;
        let now = || std::time::Instant::now();
        assert_eq!(registry.breakers().tripped(PLUGIN, now()).len(), 1);
        let same = RecoveryChange {
            mode: Setting::Set(RecoveryPolicy::FailOpen),
            ..Default::default()
        };
        registry
            .set_plugin_recovery("test", "adversarial", &same, false)
            .await?;
        assert_eq!(
            registry.breakers().tripped(PLUGIN, now()).len(),
            1,
            "nothing changed"
        );
        let changed = RecoveryChange {
            breaker_failures: Setting::Set(3),
            ..Default::default()
        };
        registry
            .set_plugin_recovery("test", "adversarial", &changed, false)
            .await?;
        assert!(
            registry.breakers().tripped(PLUGIN, now()).is_empty(),
            "a change resets"
        );
        Ok(())
    }

    /// Critique 11: half-open through the chain. After the cool-down the
    /// next countable event runs the plugin as the probe; a client that goes
    /// away during the probe (the event's future dropped) gives the slot
    /// back, so the next event probes again rather than staying covered.
    #[tokio::test]
    async fn a_probe_through_the_chain_and_an_abort_during_it() -> Result<()> {
        use crate::plugins::limits::Cooldown;
        let (mut registry, _tmp) = create_plugin_registry().await?;
        registry.set_limits(ResolvedLimits {
            timeout_ms: 1_000,
            ..ResolvedLimits::DEFAULTS
        });
        register_adversarial_for(
            &registry,
            // Holds its body's writer and yields for ever: cut (a recovered
            // failure) at the timeout, and abortable by a caller meanwhile.
            "stall-body",
            LimitOverrides {
                recovery: Some(RecoveryPolicy::FailOpen),
                breaker_failures: Some(1),
                breaker_cooldown: Some(Cooldown::Secs(1)),
                ..Default::default()
            },
            EventKind::InboundContent,
        )
        .await?;
        let victim = origin("www.youtube.com", RequestClass::Countable);
        let anon = tenant(None);
        // Trip it: one recovered failure (the relay cut at the timeout).
        registry
            .handle_event_from(page("www.youtube.com")?, &anon, Some(&victim))
            .await?;
        assert_eq!(
            registry
                .breakers()
                .tripped(PLUGIN, std::time::Instant::now())
                .len(),
            1
        );
        let ran = runs(&registry);
        // Wait out the cool-down: events are covered (no run) until it ends.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let probe_started = loop {
            let before = runs(&registry);
            // The client goes away 300 ms into whatever runs.
            let _ = tokio::time::timeout(
                std::time::Duration::from_millis(300),
                registry.handle_event_from(page("www.youtube.com")?, &anon, Some(&victim)),
            )
            .await;
            if runs(&registry) > before {
                break true;
            }
            if std::time::Instant::now() > deadline {
                break false;
            }
        };
        assert!(probe_started, "after the cool-down an event probes");
        assert_eq!(runs(&registry), ran + 1);
        // The aborted probe gave its slot back: the next event probes again.
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(300),
            registry.handle_event_from(page("www.youtube.com")?, &anon, Some(&victim)),
        )
        .await;
        assert_eq!(runs(&registry), ran + 2, "the slot came back");
        Ok(())
    }

    /// The default (fail-closed, `fail-open-only`) never trips.
    #[tokio::test]
    async fn the_fail_closed_default_never_trips() -> Result<()> {
        let (registry, _tmp) = panicking(LimitOverrides::default()).await?;
        let victim = origin("www.youtube.com", RequestClass::Countable);
        for i in 1..=8 {
            let _ = registry
                .handle_event_from(page("www.youtube.com")?, &tenant(None), Some(&victim))
                .await;
            assert_eq!(runs(&registry), i);
        }
        Ok(())
    }
}

/// Host review m85, R4: a recovery change that lands while an enable
/// toggle has read the plugin's row but not yet swapped the reloaded
/// plugin in is not wiped. The toggle is held at that point by a gate; the
/// change is sent then; both finish; the change is what runs.
#[tokio::test]
async fn a_recovery_change_racing_a_reload_is_not_lost() -> Result<()> {
    let (registry, _tmp) = create_plugin_registry().await?;
    let registry = std::sync::Arc::new(registry);
    crate::test_utils::register_test_component(&registry).await?;
    let id = "ezco/wasm-test-component";
    let gate = std::sync::Arc::new((tokio::sync::Notify::new(), tokio::sync::Notify::new()));
    *registry.reload_gate.lock().expect("unpoisoned") = Some(std::sync::Arc::clone(&gate));

    let toggle = tokio::spawn({
        let registry = std::sync::Arc::clone(&registry);
        async move {
            registry
                .set_plugin_enabled("ezco", "wasm-test-component", true)
                .await
        }
    });
    // The toggle has read the row and is about to swap.
    tokio::time::timeout(std::time::Duration::from_secs(30), gate.0.notified()).await?;
    *registry.reload_gate.lock().expect("unpoisoned") = None;
    let change = tokio::spawn({
        let registry = std::sync::Arc::clone(&registry);
        async move {
            registry
                .set_plugin_recovery(
                    "ezco",
                    "wasm-test-component",
                    &crate::plugins::limits::RecoveryChange {
                        mode: crate::plugins::limits::Setting::Set(RecoveryPolicy::FailOpen),
                        ..Default::default()
                    },
                    false,
                )
                .await
        }
    });
    // Let the change run as far as it can before the toggle goes on: without
    // the lock it writes and goes live within this second; with it, it
    // waits for the toggle.
    let mut change = change;
    let early = tokio::time::timeout(std::time::Duration::from_secs(1), &mut change).await;
    gate.1.notify_one();
    tokio::time::timeout(std::time::Duration::from_secs(30), toggle).await???;
    match early {
        Ok(done) => {
            done??;
        }
        Err(_waiting) => {
            tokio::time::timeout(std::time::Duration::from_secs(30), change).await???;
        }
    }
    let plugin = registry.plugins().get(id).cloned().expect("installed");
    assert_eq!(
        registry.overrides_of(&plugin).recovery,
        Some(RecoveryPolicy::FailOpen),
        "the change survives the reload"
    );
    Ok(())
}
