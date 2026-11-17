// SPDX-License-Identifier: AGPL-3.0-only
use anyhow::Result;
use tracing::debug;

use crate::test_utils::{
    EchoResponse, Protocol, create_client, create_html_server, create_json_echo_server,
    create_witmproxy, register_noshorts_plugin, register_test_component,
};

#[tokio::test]
async fn e2e_simple_json_test() -> Result<()> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(format!("witmproxy={},{}", "debug", "info"))
        .try_init();
    let (mut proxy, registry, ca, _config, _temp_dir) = create_witmproxy().await?;
    proxy.start().await.unwrap();

    register_test_component(&registry).await.unwrap();

    let target = create_json_echo_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().unwrap()),
        Protocol::Http2,
    )
    .await;
    let resp = client
        .get(format!(
            "https://127.0.0.1:{}/example",
            target.listen_addr().port()
        ))
        .send()
        .await
        .unwrap();
    let headers = resp.headers().clone();
    let response_text = resp.text().await.unwrap();

    // Try to parse the response as JSON
    let json: EchoResponse = serde_json::from_str(&response_text)
        .map_err(|e| {
            panic!(
                "Failed to parse JSON response: {}. Response body was: '{}'",
                e, response_text
            );
        })
        .unwrap();
    assert_eq!(json.path, "/example");
    assert_eq!(json.method, "GET");

    debug!("Response JSON: {:?}", json);
    // Expect the request header added by the WASM plugin
    assert!(json.headers.contains_key("witmproxy"));
    assert!(json.headers["witmproxy"].contains("req"));
    // Expect the response header added by the WASM plugin
    assert!(headers.contains_key("witmproxy"));
    assert!(headers["witmproxy"].to_str().unwrap().contains("res"));
    Ok(())
}

#[tokio::test]
async fn e2e_simple_html_test() -> Result<()> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(format!("witmproxy={},{}", "debug", "info"))
        .try_init();
    let (mut proxy, registry, ca, _config, _temp_dir) = create_witmproxy().await?;
    proxy.start().await.unwrap();

    register_test_component(&registry).await.unwrap();

    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().unwrap()),
        Protocol::Http2,
    )
    .await;
    let resp = client
        .get(format!(
            "https://127.0.0.1:{}/",
            target.listen_addr().port()
        ))
        .send()
        .await
        .unwrap();
    let response_text = resp.text().await.unwrap();

    // Verify that the original HTML content is still present
    assert!(
        response_text.contains("<h1>Hello from test server</h1>"),
        "Expected original HTML content to be present. Response was: '{}'",
        response_text
    );

    // Verify that the WASM plugin injected the expected comment
    assert!(
        response_text.contains("<!-- Processed by `wasm-test-component` plugin -->"),
        "Expected HTML to contain injected comment. Response was: '{}'",
        response_text
    );

    // Verify the injected comment comes before the DOCTYPE
    let comment_pos = response_text
        .find("<!-- Processed by `wasm-test-component` plugin -->")
        .expect("Comment should be present");
    let doctype_pos = response_text
        .find("<!DOCTYPE html>")
        .expect("DOCTYPE should be present");
    assert!(
        comment_pos < doctype_pos,
        "Expected comment to be prepended before DOCTYPE"
    );

    Ok(())
}

/// Tests that a plugin using body-streaming subtasks (wit_bindgen::spawn)
/// correctly produces response body data through the proxy.
///
/// This is a regression test for the wasmtime TaskExit removal (PR #12570).
/// Plugins that spawn WASM subtasks to read/transform/write body streams
/// require the store's run_concurrent context to remain alive while the
/// response body is being consumed by the client.
#[tokio::test]
async fn e2e_plugin_body_streaming_subtask() -> Result<()> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(format!("witmproxy={},{}", "debug", "info"))
        .try_init();
    let (mut proxy, registry, ca, _config, _temp_dir) = create_witmproxy().await?;
    proxy.start().await.unwrap();

    // Register both plugins:
    // - test component: has Connect scope "true" so MITM is triggered for 127.0.0.1
    // - noshorts: has InboundContent scope matching text/html, uses spawn for body streaming
    register_test_component(&registry).await.unwrap();
    register_noshorts_plugin(&registry).await.unwrap();

    let target = create_html_server("127.0.0.1", None, ca.clone(), Protocol::Http2).await;
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().unwrap()),
        Protocol::Http2,
    )
    .await;
    let resp = client
        .get(format!(
            "https://127.0.0.1:{}/",
            target.listen_addr().port()
        ))
        .send()
        .await
        .unwrap();

    assert!(
        resp.status().is_success(),
        "Expected successful response, got: {}",
        resp.status()
    );

    let response_text = resp.text().await.unwrap();

    // The noshorts plugin reads the entire body via a spawned subtask,
    // processes it through lol_html, and writes it back via a stream.
    // If the store's concurrent context isn't kept alive, the body will
    // be empty because the subtask can't make progress.
    assert!(
        !response_text.is_empty(),
        "Response body should not be empty (plugin subtask must be driven to completion)"
    );

    // Verify the original HTML content survived the streaming pipeline
    assert!(
        response_text.contains("<h1>Hello from test server</h1>"),
        "Expected original HTML content after plugin processing. Response was: '{}'",
        response_text
    );

    // Verify the noshorts plugin injected its styles via the body-streaming subtask
    assert!(
        response_text.contains(r#"id="witm-noshorts-css""#),
        "Expected noshorts CSS to be injected. Response was: '{}'",
        response_text
    );

    assert!(
        response_text.contains(r#"id="witm-noshorts-agent""#),
        "Expected the agent frame injected by noshorts plugin. Response was: '{}'",
        response_text
    );

    Ok(())
}

/// A large HTML body survives a content-rewriting plugin intact.
///
/// Regression test for three separate causes of body truncation, all of which
/// only showed up above a few KB -- the pre-existing fixture is a single chunk,
/// which is why this went unnoticed:
///
///  1. `BodyStreamProducer` paired `Destination::set_buffer` with
///     `as_direct`, which discards the buffer in wasmtime 48 (43 only resized
///     an empty one), losing everything past the first chunk of a frame.
///  2. The guest's spawned body-streaming task was torn down when the
///     `run_concurrent` driving `handle` returned. Wasmtime 48 requires the
///     host to keep the event loop alive via `poll_no_interesting_tasks`.
///  3. The default fuel budget of 1,000,000 could not parse a 400 KB page, so
///     the guest trapped mid-parse.
#[tokio::test]
async fn large_body_through_content_plugin_is_not_truncated() -> anyhow::Result<()> {
    use crate::test_utils::*;

    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .try_init();

    let (mut proxy, registry, ca, _config, _tmp) = create_witmproxy().await?;
    proxy.start().await.unwrap();
    // test_component supplies the Connect scope that triggers MITM for
    // 127.0.0.1; noshorts alone only intercepts youtube.com.
    register_test_component(&registry).await.unwrap();
    register_noshorts_plugin(&registry).await.unwrap();

    // Realistic markup rather than one huge comment or script, which would
    // exercise lol_html's token buffer instead of the streaming path.
    let padding = 400_000;
    let body = format!(
        "<!DOCTYPE html><html><head><title>Big</title></head><body><h1>Hello from test server</h1>{}</body></html>",
        "<div class=\"row\"><span>cell</span></div>".repeat(padding / 40)
    );
    let expected_min = body.len();

    let target =
        create_html_server_with_body("127.0.0.1", None, ca.clone(), Protocol::Http2, body).await;
    let client = create_client(
        ca,
        &format!("http://{}", proxy.proxy_listen_addr().unwrap()),
        Protocol::Http2,
    )
    .await;
    let text = client
        .get(format!(
            "https://127.0.0.1:{}/",
            target.listen_addr().port()
        ))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();

    assert!(
        text.len() >= expected_min,
        "body truncated: received {} bytes, expected at least {}",
        text.len(),
        expected_min
    );
    assert!(
        text.contains(r#"id="witm-noshorts-css""#),
        "noshorts CSS was not injected into a large page"
    );
    Ok(())
}

/// Host review 11, finding 6: an upstream that fails mid-body behind a
/// plugin that buffers and rewrites the page. The plugin's own stream ends
/// cleanly (it saw the end of what it could read), but the client must not
/// get a clean, truncated 200: its read fails, as it does with no plugin.
#[tokio::test]
async fn an_upstream_failing_mid_body_fails_the_clients_read_behind_a_rewriting_plugin()
-> anyhow::Result<()> {
    use crate::test_utils::*;
    let first = "<!DOCTYPE html><html><body><h1>Hello from test server</h1><p>half";
    for with_plugin in [true, false] {
        let (mut proxy, registry, ca, _config, _tmp) = create_witmproxy().await?;
        proxy.start().await.expect("proxy starts");
        if with_plugin {
            register_test_component(&registry)
                .await
                .expect("registered");
        }
        let target =
            create_html_server_failing_mid_body("127.0.0.1", ca.clone(), Protocol::Http2, first)
                .await;
        let client = create_client(
            ca,
            &format!("http://{}", proxy.proxy_listen_addr().expect("bound")),
            Protocol::Http2,
        )
        .await;
        // With the plugin the proxy may not have sent the head yet when the
        // upstream fails (the plugin buffers): the request fails, or the
        // body does; either is a failure, never a clean page. Without one,
        // as before: the head (a 200), then the body fails.
        let read = async {
            let response = client
                .get(format!(
                    "https://127.0.0.1:{}/",
                    target.listen_addr().port()
                ))
                .send()
                .await;
            let response = match response {
                Ok(response) => response,
                Err(err) if with_plugin => return Err(err),
                Err(err) => panic!("without a plugin the head arrives: {err}"),
            };
            assert!(
                response.status().is_success(),
                "with_plugin={with_plugin}: the failure is mid-body, after a 200: {}",
                response.status()
            );
            response.text().await
        };
        let read = tokio::time::timeout(std::time::Duration::from_secs(20), read)
            .await
            .expect("the read ends");
        assert!(
            read.is_err(),
            "with_plugin={with_plugin}: a failed upstream is a failed read, not {read:?}"
        );
        target.shutdown().await;
    }
    Ok(())
}

/// Traffic to the proxy's own listeners is tunnelled blind (host review 12,
/// H1): a plugin scoped to every host (`connect`, `request`, `response`,
/// `inbound-content`: the test component marks every request and response
/// it sees with a `witmproxy` header, and every HTML body with a comment)
/// sees nothing of a request through the proxy to its web port, and the
/// request still succeeds. Nor is a tunnel to the proxy port intercepted.
#[tokio::test]
async fn traffic_to_the_proxys_own_listeners_is_never_shown_to_a_plugin() -> Result<()> {
    let (mut proxy, registry, ca, _config, _temp_dir) = create_witmproxy().await?;
    proxy.start().await?;
    register_test_component(&registry).await?;
    let proxy_addr = proxy.proxy_listen_addr().expect("the proxy has started");
    let web = proxy.web_listen_addr().expect("the web server has started");
    let client = create_client(ca.clone(), &format!("http://{proxy_addr}"), Protocol::Http1).await;

    // The plugin is live: an ordinary destination gets its marks.
    let target = create_json_echo_server("127.0.0.1", None, ca, Protocol::Http1).await;
    let control = client
        .get(format!(
            "https://127.0.0.1:{}/x",
            target.listen_addr().port()
        ))
        .send()
        .await?;
    assert!(
        control.headers().contains_key("witmproxy"),
        "the test component marks what it intercepts"
    );

    for path in ["/", "/api/health"] {
        let resp = client
            .get(format!("https://127.0.0.1:{}{path}", web.port()))
            .send()
            .await?;
        assert!(resp.status().is_success(), "{path}: {}", resp.status());
        assert!(
            !resp.headers().contains_key("witmproxy"),
            "{path}: a plugin saw the response"
        );
        let body = resp.text().await?;
        assert!(
            !body.contains("Processed by `wasm-test-component`"),
            "{path}: a plugin saw the body"
        );
    }

    // A tunnel to the proxy's own proxy port is refused (it is never
    // intercepted either): see the next test.
    if let Ok(resp) = client
        .get(format!("https://127.0.0.1:{}/", proxy_addr.port()))
        .send()
        .await
    {
        assert!(
            !resp.headers().contains_key("witmproxy"),
            "a tunnel to the proxy port was intercepted: {}",
            resp.status()
        );
    }
    target.shutdown().await;
    Ok(())
}

/// A CONNECT to the proxy's own proxy port is refused with a fixed 403
/// (lead's T1): the tunnel's inner connection would arrive from loopback,
/// so a tenant's client could reach an upstream as "loopback", outside its
/// tenant's plugins and egress policy. Raw bytes, so nothing in between
/// decides for us.
#[tokio::test]
async fn a_connect_to_the_proxys_own_proxy_port_is_refused() -> Result<()> {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let (mut proxy, _registry, _ca, _config, _temp_dir) = create_witmproxy().await?;
    proxy.start().await?;
    let proxy_addr = proxy.proxy_listen_addr().expect("the proxy has started");
    for target in [
        format!("127.0.0.1:{}", proxy_addr.port()),
        format!("localhost:{}", proxy_addr.port()),
    ] {
        let mut conn = tokio::net::TcpStream::connect(proxy_addr).await?;
        conn.write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes())
            .await?;
        let mut reply = vec![0u8; 512];
        let n = tokio::time::timeout(std::time::Duration::from_secs(30), conn.read(&mut reply))
            .await??;
        let reply = String::from_utf8_lossy(reply.get(..n).unwrap_or_default()).into_owned();
        assert!(reply.starts_with("HTTP/1.1 403"), "{target}: {reply}");
        assert!(
            reply.contains(crate::proxy::SELF_PROXY_REFUSAL.trim_end()),
            "{reply}"
        );
    }
    Ok(())
}
