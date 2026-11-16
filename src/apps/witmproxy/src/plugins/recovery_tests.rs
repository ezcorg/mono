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
