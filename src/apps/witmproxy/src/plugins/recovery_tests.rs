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
        let (body, _) = through(&registry, event).await?;
        assert_eq!(
            body.map_err(|e| anyhow::anyhow!("{e:?}"))?,
            Bytes::from("<p>page</p>".repeat(2)),
            "{mode}"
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

    let (mut registry, _tmp) = create_plugin_registry().await?;
    registry.set_limits(ResolvedLimits {
        recovery: RecoveryPolicy::FailOpen,
        ..ResolvedLimits::DEFAULTS
    });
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
    }
    assert_eq!(registry.recording_budget().held(), 0);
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
