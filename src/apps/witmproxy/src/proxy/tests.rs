// SPDX-License-Identifier: AGPL-3.0-only
use std::sync::Arc;

use crate::ProxyServer;
use crate::test_utils::{
    Protocol, create_ca_and_config, create_client, create_hello_server, create_plugin_registry,
    register_noop_plugin,
};

struct TestCase {
    client_proto: Protocol,
    server_proto: Protocol,
}

/// Both ends on ports the kernel picks: these tests named fixed ports
/// (2345-2348, 1234-1237), which another run of this suite on the machine
/// (another worktree's, the `remote` feature set's) or anything else
/// listening there takes, failing a test that is about protocols.
async fn run_test(test: TestCase) {
    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    let server_handle = create_hello_server("127.0.0.1", 0, ca.clone(), test.server_proto).await;
    let target_port = server_handle.listen_addr().port();
    let (registry, _temp_dir) = create_plugin_registry().await.unwrap();
    register_noop_plugin(&registry).await.unwrap();

    config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());

    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::new(registry)), config).unwrap();
    proxy.start().await.unwrap();
    let actual_proxy_addr = proxy.listen_addr().unwrap();
    let client = create_client(
        ca,
        &format!("http://{}", actual_proxy_addr),
        test.client_proto,
    )
    .await;
    let resp = client
        .get(format!("https://127.0.0.1:{target_port}"))
        .send()
        .await
        .unwrap();
    let text = resp.text().await.unwrap();
    assert_eq!(text, "hello world");
    proxy.shutdown().await;
    server_handle.shutdown().await;
}

#[tokio::test]
async fn test_http1_to_http1() {
    run_test(TestCase {
        client_proto: Protocol::Http1,
        server_proto: Protocol::Http1,
    })
    .await;
}

#[tokio::test]
async fn test_http2_to_http1() {
    run_test(TestCase {
        client_proto: Protocol::Http2,
        server_proto: Protocol::Http1,
    })
    .await;
}

#[tokio::test]
async fn test_http2_to_http2() {
    run_test(TestCase {
        client_proto: Protocol::Http2,
        server_proto: Protocol::Http2,
    })
    .await;
}

#[tokio::test]
async fn test_http1_to_http2() {
    run_test(TestCase {
        client_proto: Protocol::Http1,
        server_proto: Protocol::Http2,
    })
    .await;
}

/// A response whose headers pass 16 KiB arrives. An HTTP/2 client refuses a
/// header list over its limit by resetting the stream, and hyper's default
/// limit is 16 KiB: YouTube's documents (several content-security-policy,
/// origin-trial and reporting headers, six cookies) pass it on some loads,
/// which a browser behind the proxy saw as a 502 on a reload.
#[tokio::test]
async fn a_response_with_headers_over_16_kib_arrives_from_an_http2_upstream() {
    use crate::test_utils::{LARGE_HEADER_BYTES, LARGE_HEADERS_COUNT, LARGE_HEADERS_PATH};

    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    let server = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http2).await;
    let target = server.listen_addr();
    // With a plugin installed the proxy intercepts, so the request upstream
    // is its own client's and not the tunnelled bytes of the test's.
    let (registry, _temp_dir) = create_plugin_registry().await.unwrap();
    register_noop_plugin(&registry).await.unwrap();
    config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());
    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::new(registry)), config).unwrap();
    proxy.start().await.unwrap();

    // The client speaks HTTP/1.1 to the proxy, so the only HTTP/2 header
    // limit on the path is the proxy's own, towards the upstream.
    let client = create_client(
        ca,
        &format!("http://{}", proxy.listen_addr().unwrap()),
        Protocol::Http1,
    )
    .await;
    let response = client
        .get(format!("https://{target}{LARGE_HEADERS_PATH}"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let large: Vec<_> = response.headers().get_all("x-large").iter().collect();
    assert_eq!(large.len(), LARGE_HEADERS_COUNT);
    assert!(large.iter().all(|value| value.len() == LARGE_HEADER_BYTES));
    assert_eq!(response.text().await.unwrap(), "hello world");

    proxy.shutdown().await;
    server.shutdown().await;
}

/// A redirect reaches the client as the upstream sent it: the proxy does
/// not follow it.
#[tokio::test]
async fn a_redirect_is_the_clients_to_follow() {
    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    let server = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let target = server.listen_addr();
    let (registry, _temp_dir) = create_plugin_registry().await.unwrap();
    register_noop_plugin(&registry).await.unwrap();
    config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());
    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::new(registry)), config).unwrap();
    proxy.start().await.unwrap();

    let root = reqwest::Certificate::from_der(&ca.get_root_certificate_der().unwrap()).unwrap();
    let client = reqwest::Client::builder()
        .add_root_certificate(root)
        .proxy(reqwest::Proxy::all(format!("http://{}", proxy.listen_addr().unwrap())).unwrap())
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let response = client
        .get(format!(
            "https://{target}{}",
            crate::test_utils::REDIRECT_PATH
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 302);
    assert_eq!(response.headers()["location"], "/");
    assert_eq!(response.headers()["set-cookie"], "seen=1");

    proxy.shutdown().await;
    server.shutdown().await;
}

/// A request inside a tunnel to one host, for another host, is refused:
/// otherwise a client allowed to reach only the proxy reaches whatever the
/// proxy can, by writing a Host header.
/// With a policy in force, a CONNECT the rules forbid is answered 403 before
/// any tunnel exists, and one they permit is served as ever.
#[tokio::test]
async fn a_connect_the_policy_forbids_is_refused_before_the_tunnel() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    // Ports the kernel picks (see `run_test`), named in the policy below.
    let permitted = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let forbidden = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let permitted_port = permitted.listen_addr().port();
    let forbidden_port = forbidden.listen_addr().port();

    let dir = tempfile::tempdir().unwrap();
    let policy = dir.path().join("policy.toml");
    std::fs::write(
        &policy,
        format!(
            "default = \"forbid\"\n[[rules]]\neffect = \"permit\"\ndst = [\"127.0.0.1:{permitted_port}\"]\ncomment = \"the one server\"\n"
        ),
    )
    .unwrap();
    config.proxy.policy_file = Some(policy);
    config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());
    let (registry, _temp_dir) = create_plugin_registry().await.unwrap();
    register_noop_plugin(&registry).await.unwrap();

    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::new(registry)), config).unwrap();
    proxy.start().await.unwrap();
    let proxy_addr = proxy.listen_addr().unwrap();

    // Permitted: served.
    let client = create_client(ca, &format!("http://{}", proxy_addr), Protocol::Http1).await;
    let resp = client
        .get(format!("https://127.0.0.1:{permitted_port}"))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.text().await.unwrap(), "hello world");

    // Forbidden: a 403 with the rule, instead of a 200 and a dead tunnel.
    let mut raw = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
    raw.write_all(
        format!(
            "CONNECT 127.0.0.1:{forbidden_port} HTTP/1.1\r\nHost: 127.0.0.1:{forbidden_port}\r\n\r\n"
        )
        .as_bytes(),
    )
    .await
    .unwrap();
    let mut buf = vec![0u8; 4096];
    let n = raw.read(&mut buf).await.unwrap();
    let answer = String::from_utf8_lossy(&buf[..n]).to_string();
    assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
    assert!(answer.contains("forbid by default"), "{answer}");

    // A literal the floor forbids says which rule.
    let mut raw = tokio::net::TcpStream::connect(proxy_addr).await.unwrap();
    raw.write_all(b"CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n")
        .await
        .unwrap();
    let n = raw.read(&mut buf).await.unwrap();
    let answer = String::from_utf8_lossy(&buf[..n]).to_string();
    assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");

    proxy.shutdown().await;
    permitted.shutdown().await;
    forbidden.shutdown().await;
}

/// A proxy on a Unix socket (`--proxy-bind-addr unix:<path>`) listens there
/// alone, and its clients are `unix` to the policy, whatever relays them: a
/// tunnel and an intercepted request the rules give `unix` are served, and
/// one they give only to loopback's address is refused, though the relay in
/// front of the socket is on loopback (as a VM's holder is for rig).
#[cfg(unix)]
#[tokio::test]
async fn a_unix_socket_client_is_judged_as_unix() {
    use std::os::unix::fs::PermissionsExt as _;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    let permitted = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let loopback_only = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let permitted_port = permitted.listen_addr().port();
    let loopback_port = loopback_only.listen_addr().port();

    let dir = tempfile::tempdir().unwrap();
    let policy = dir.path().join("policy.toml");
    std::fs::write(
        &policy,
        format!(
            "default = \"forbid\"\n\
             [[rules]]\neffect = \"permit\"\nsrc = [\"unix\"]\ndst = [\"127.0.0.1:{permitted_port}\"]\n\
             [[rules]]\neffect = \"permit\"\nsrc = [\"ip:127.0.0.1\"]\ndst = [\"127.0.0.1:{loopback_port}\"]\n"
        ),
    )
    .unwrap();
    config.proxy.policy_file = Some(policy);
    let socket = dir.path().join("witmproxy.sock");
    config.proxy.proxy_bind_addr = Some(format!("unix:{}", socket.display()));
    let (registry, _temp_dir) = create_plugin_registry().await.unwrap();
    register_noop_plugin(&registry).await.unwrap();

    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::new(registry)), config).unwrap();
    proxy.start().await.unwrap();
    assert_eq!(
        proxy.listen_addr(),
        None,
        "no TCP listener beside the socket"
    );
    assert_eq!(proxy.listen_path(), Some(socket.as_path()));
    assert_eq!(proxy.listener(), Some(format!("unix:{}", socket.display())));
    let mode = std::fs::metadata(&socket).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);

    // A relay on loopback in front of the socket, as a VM's holder is.
    let relay = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay_addr = relay.local_addr().unwrap();
    let to = socket.clone();
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = relay.accept().await {
            let to = to.clone();
            tokio::spawn(async move {
                if let Ok(mut unix) = tokio::net::UnixStream::connect(&to).await {
                    let _ = tokio::io::copy_bidirectional(&mut tcp, &mut unix).await;
                }
            });
        }
    });

    // Permitted to `unix`: intercepted (the noop plugin) and served, the
    // upstream dial judged as the socket's client's too.
    let client = create_client(ca, &format!("http://{relay_addr}"), Protocol::Http1).await;
    let resp = client
        .get(format!("https://127.0.0.1:{permitted_port}"))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.text().await.unwrap(), "hello world");

    // Permitted to loopback's address only: refused before any tunnel.
    let mut raw = tokio::net::UnixStream::connect(&socket).await.unwrap();
    raw.write_all(
        format!(
            "CONNECT 127.0.0.1:{loopback_port} HTTP/1.1\r\nHost: 127.0.0.1:{loopback_port}\r\n\r\n"
        )
        .as_bytes(),
    )
    .await
    .unwrap();
    let mut buf = vec![0u8; 4096];
    let n = raw.read(&mut buf).await.unwrap();
    let answer = String::from_utf8_lossy(&buf[..n]).to_string();
    assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");

    proxy.shutdown().await;
    permitted.shutdown().await;
    loopback_only.shutdown().await;
}

#[test]
fn a_request_for_another_host_is_misdirected() {
    use crate::proxy::misdirected;
    assert!(!misdirected(Some("api.example.com"), "api.example.com"));
    assert!(!misdirected(Some("API.Example.com."), "api.example.com"));
    assert!(!misdirected(None, "api.example.com"));
    assert!(misdirected(Some("192.168.1.1"), "api.example.com"));
    assert!(misdirected(Some("other.example.com"), "api.example.com"));
}

/// Critique 2: a plugin whose CONNECT scope cannot be evaluated for a host
/// has the connection intercepted (it used to read as "no match", so the
/// connection was tunnelled blind and the plugin never saw its traffic);
/// the chain then applies its policy, here fail-closed: the fixed 502.
#[tokio::test]
async fn a_connect_scope_that_errors_intercepts_and_the_policy_refuses() {
    use crate::plugins::limits::LimitOverrides;
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind;
    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    let server = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let (registry, _temp_dir) = create_plugin_registry().await.expect("a registry");
    // A lookup of the host in an empty map: an error for every host.
    let errs = r#"{"a": 1}[connect.host()] == 1"#;
    let errs_too = r#"{"a": 1}[request.host()] == 1"#;
    crate::plugins::adversarial_tests::register_adversarial_events(
        &registry,
        "adversarial",
        "passthrough",
        LimitOverrides::default(),
        &[(EventKind::Connect, errs), (EventKind::Request, errs_too)],
    )
    .await
    .expect("registered");
    config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());
    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::new(registry)), config)
        .expect("a proxy from a test config");
    proxy.start().await.expect("the proxy binds loopback");
    let client = create_client(
        ca,
        &format!("http://{}", proxy.listen_addr().expect("started")),
        Protocol::Http1,
    )
    .await;
    let resp = client
        .get(format!("https://127.0.0.1:{}", server.listen_addr().port()))
        .send()
        .await
        .expect("the proxy answers");
    let status = resp.status();
    let body = resp.text().await.expect("a body");
    assert_eq!(status, 502, "{body}");
    assert_eq!(body, crate::proxy::PLUGIN_REFUSAL_BODY);
    proxy.shutdown().await;
    server.shutdown().await;
}

/// The breaker through the proxy: the origin is read from the client's
/// request (`Sec-Fetch-Site: cross-site` is not evidence), a fail-closed
/// plugin with its breaker on trips at N, and a covered request gets the
/// fixed 502 without the plugin being run.
#[tokio::test]
async fn the_proxy_feeds_the_breaker_from_the_clients_request() {
    use crate::plugins::limits::{LimitOverrides, RecoveryPolicy};
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind;
    crate::crypto::install_default();
    let (ca, mut config) = create_ca_and_config().await;
    let server = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
    let (registry, _temp_dir) = create_plugin_registry().await.expect("a registry");
    crate::plugins::adversarial_tests::register_adversarial_events(
        &registry,
        "adversarial",
        "panic",
        LimitOverrides {
            recovery: Some(RecoveryPolicy::FailClosed),
            breaker: Some(true),
            breaker_failures: Some(2),
            ..Default::default()
        },
        &[(EventKind::Connect, "true"), (EventKind::Request, "true")],
    )
    .await
    .expect("registered");
    let registry = Arc::new(registry);
    config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());
    let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::clone(&registry)), config)
        .expect("a proxy from a test config");
    proxy.start().await.expect("the proxy binds loopback");
    let client = create_client(
        ca,
        &format!("http://{}", proxy.listen_addr().expect("started")),
        Protocol::Http1,
    )
    .await;
    let url = format!("https://127.0.0.1:{}", server.listen_addr().port());
    let runs = || {
        registry
            .runs
            .lock()
            .map(|m| m.get("test/adversarial").copied().unwrap_or(0))
            .unwrap_or(0)
    };
    for _ in 0..3 {
        let resp = client
            .get(&url)
            .header("sec-fetch-site", "cross-site")
            .send()
            .await
            .expect("the proxy answers");
        assert_eq!(resp.status(), 502);
    }
    assert_eq!(runs(), 3, "cross-site: run every time, never counted");
    for _ in 0..2 {
        assert_eq!(
            client
                .get(&url)
                .send()
                .await
                .expect("the proxy answers")
                .status(),
            502
        );
    }
    assert_eq!(runs(), 5);
    let resp = client.get(&url).send().await.expect("the proxy answers");
    assert_eq!(resp.status(), 502);
    assert_eq!(
        resp.text().await.expect("a body"),
        crate::proxy::PLUGIN_REFUSAL_BODY
    );
    assert_eq!(runs(), 5, "covered: refused without a guest call");
    proxy.shutdown().await;
    server.shutdown().await;
}

/// Critique 1 of item 4's second pass: a CONNECT scope that errors for a
/// host, paired with a request scope `true`, does not run the plugin on
/// that host under either policy. Fail-closed: the connection is
/// intercepted and every request refused (the fixed 502), the plugin never
/// run. Fail-open: an erroring scope alone does not intercept, so the
/// connection is tunnelled as before and the plugin sees nothing.
#[tokio::test]
async fn a_connect_scope_that_errors_never_runs_the_plugin_on_that_host() {
    use crate::plugins::limits::{LimitOverrides, RecoveryPolicy};
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::EventKind;
    crate::crypto::install_default();
    for (policy, status) in [
        (RecoveryPolicy::FailClosed, 502),
        (RecoveryPolicy::FailOpen, 200),
    ] {
        let (ca, mut config) = create_ca_and_config().await;
        let server = create_hello_server("127.0.0.1", 0, ca.clone(), Protocol::Http1).await;
        let (registry, _temp_dir) = create_plugin_registry().await.expect("a registry");
        crate::plugins::adversarial_tests::register_adversarial_events(
            &registry,
            "adversarial",
            "passthrough",
            LimitOverrides {
                recovery: Some(policy),
                ..Default::default()
            },
            &[
                (EventKind::Connect, r#"{"a": 1}[connect.host()] == 1"#),
                (EventKind::Request, "true"),
            ],
        )
        .await
        .expect("registered");
        let registry = Arc::new(registry);
        config.proxy.proxy_bind_addr = Some("127.0.0.1:0".to_string());
        let mut proxy = ProxyServer::new(ca.clone(), Some(Arc::clone(&registry)), config)
            .expect("a proxy from a test config");
        proxy.start().await.expect("the proxy binds loopback");
        let client = create_client(
            ca,
            &format!("http://{}", proxy.listen_addr().expect("started")),
            Protocol::Http1,
        )
        .await;
        let resp = client
            .get(format!("https://127.0.0.1:{}", server.listen_addr().port()))
            .send()
            .await
            .expect("the proxy answers");
        assert_eq!(resp.status(), status, "{policy:?}");
        let runs = registry
            .runs
            .lock()
            .map(|m| m.get("test/adversarial").copied().unwrap_or(0))
            .unwrap_or(0);
        assert_eq!(
            runs, 0,
            "{policy:?}: the plugin never ran on a host its connect scope did not match"
        );
        proxy.shutdown().await;
        server.shutdown().await;
    }
}
