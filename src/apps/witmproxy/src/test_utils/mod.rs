// SPDX-License-Identifier: AGPL-3.0-only
//! Test scaffolding shared by unit tests and the `e2e` integration crate.
//!
//! Exempt from the panic-adjacent lints the rest of the crate denies. These
//! run only under test, and a helper that cannot build its fixture should
//! abort the test at the point of failure rather than thread a `Result` that
//! every call site would immediately unwrap anyway. The lints stay in force
//! for the daemon and proxy paths, where a panic takes down live traffic.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic
)]

use crate::db::Migrate as _;
use std::net::SocketAddr;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::sync::OnceLock;

use anyhow::Result;
use http_body_util::BodyExt;
use hyper_util::rt::TokioExecutor;
use reqwest::Certificate;
use reqwest::Proxy;
use serde::Deserialize;
use serde::Serialize;
use serde_json;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio_rustls::TlsAcceptor;
use tracing::error;

use crate::Db;
use crate::PluginRegistry;
use crate::ProxyServer;
use crate::Runtime;
use crate::WitmProxy;
use crate::{AppConfig, CertificateAuthority};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    Http1,
    Http2,
}

pub struct ServerHandle {
    listen_addr: SocketAddr,
    shutdown_tx: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

impl ServerHandle {
    /// A server a test wrote itself: where it listens, what stops it, and
    /// its task.
    pub fn new(
        listen_addr: SocketAddr,
        shutdown_tx: oneshot::Sender<()>,
        task: tokio::task::JoinHandle<()>,
    ) -> Self {
        Self {
            listen_addr,
            shutdown_tx,
            task,
        }
    }

    pub fn listen_addr(&self) -> SocketAddr {
        self.listen_addr
    }

    pub async fn shutdown(self) {
        let _ = self.shutdown_tx.send(());
        let _ = self.task.await;
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct EchoResponse {
    pub method: String,
    pub path: String,
    pub query: Option<String>,
    pub headers: std::collections::HashMap<String, String>,
    pub body: Option<String>,
    pub body_error: Option<String>,
}

// ==============================================================================
// Waiting for events on a loaded machine
// ==============================================================================

/// How long a test waits for an *event* it depends on but is not about: a
/// daemon's reply, a model call arriving at a stand-in, a grant feed's
/// change, a component's first instantiation. Real processes start and
/// wasm compiles slowly when the machine is busy (a release build beside
/// the suite takes a debug `icanhazd` past ten seconds for things it does
/// in milliseconds alone), so this is generous: it only turns a hang into a
/// failure. What a test is *about* gets its own tight bound, measured from
/// the event, not from the start of the test.
pub const EVENT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(60);

/// `fut`, or a failure naming `what` after [`EVENT_DEADLINE`]: a state the
/// test waits on that never comes fails the test rather than hanging it.
pub async fn within<T>(fut: impl std::future::Future<Output = T>, what: &str) -> T {
    tokio::time::timeout(EVENT_DEADLINE, fut)
        .await
        .unwrap_or_else(|_| panic!("never came within {EVENT_DEADLINE:?}: {what}"))
}

pub async fn create_plugin_registry() -> Result<(PluginRegistry, tempfile::TempDir)> {
    let (db, temp_dir) = create_db().await;
    let runtime = Runtime::try_default().unwrap();
    Ok((PluginRegistry::new(db, runtime)?, temp_dir))
}

/// Register the `wasm-test-component` WASM plugin for testing.
/// The component adds a `"witmproxy":"req"` header to requests
/// and a `"witmproxy":"res"` header to responses.
///
/// In conjunction with our echo server, we can verify that the target server
/// received the modified request, and that the client received the modified response.
pub async fn register_test_component(registry: &PluginRegistry) -> Result<(), anyhow::Error> {
    let wasm_path = test_component_path()?;
    let component_bytes = std::fs::read(&wasm_path)?;

    // Use the actual plugin_from_component method to test the real code path
    let plugin = registry.plugin_from_component(component_bytes).await?;
    registry.register_plugin(plugin).await
}

pub async fn register_noop_plugin(registry: &PluginRegistry) -> Result<(), anyhow::Error> {
    let wasm_path = noop_plugin_path()?;
    let component_bytes = std::fs::read(&wasm_path)?;

    // Use the actual plugin_from_component method to test the real code path
    let plugin = registry.plugin_from_component(component_bytes).await?;
    registry.register_plugin(plugin).await
}

/// Register the `noshorts` plugin as a body-rewriting fixture.
///
/// Its manifest scopes content events to YouTube hosts; here the scope is
/// widened to any HTML so the host's own streaming tests can drive it
/// against a loopback server. The request-level policy still only applies
/// to the plugin's configured hosts, so loopback requests pass through.
pub async fn register_noshorts_plugin(registry: &PluginRegistry) -> Result<(), anyhow::Error> {
    use crate::wasm::bindgen::witmproxy::plugin::capabilities::{CapabilityKind, EventKind};

    let wasm_path = noshorts_plugin_path()?;
    let component_bytes = std::fs::read(&wasm_path)?;

    // Use the actual plugin_from_component method to test the real code path
    let mut plugin = registry.plugin_from_component(component_bytes).await?;
    for cap in plugin.capabilities.iter_mut() {
        if cap.inner.kind == CapabilityKind::HandleEvent(EventKind::InboundContent) {
            cap.inner.scope.when =
                "content.content_type().startsWith('text/html') && !request.path().startsWith('/__witm/')"
                    .to_string();
        }
    }
    registry.register_plugin(plugin).await
}

pub async fn create_db() -> (Db, tempfile::TempDir) {
    let temp_dir = tempfile::tempdir().unwrap();
    let db_path = temp_dir.path().join("test.db");
    let db = Db::from_path(db_path, "test_password").await.unwrap();
    db.migrate().await.unwrap();
    (db, temp_dir)
}

pub async fn create_witmproxy() -> Result<(
    WitmProxy,
    Arc<PluginRegistry>,
    CertificateAuthority,
    AppConfig,
    tempfile::TempDir,
)> {
    let (ca, config) = create_ca_and_config().await;
    let (registry, temp_dir) = create_plugin_registry().await?;
    let registry = Arc::new(registry);
    let proxy = WitmProxy::new(ca.clone(), Some(registry.clone()), config.clone());
    Ok((proxy, registry, ca, config, temp_dir))
}

/// Capture this thread's log with `subscriber` until the guard goes, for a
/// test that reads what was logged.
///
/// `tracing` remembers for each log statement whether anyone wants it. While
/// a process has a single subscriber it asks the thread that gets to the
/// statement first, and another test's thread, which has none, answers no
/// for everyone. A second subscriber, kept here for good, makes it ask all of
/// them.
pub fn capture_log(
    subscriber: impl tracing::Subscriber + Send + Sync + 'static,
) -> tracing::subscriber::DefaultGuard {
    static SECOND: std::sync::OnceLock<tracing::Dispatch> = std::sync::OnceLock::new();
    SECOND.get_or_init(|| tracing::Dispatch::new(tracing_subscriber::registry()));
    tracing::subscriber::set_default(subscriber)
}

pub async fn create_proxy_server() -> (ProxyServer, CertificateAuthority, AppConfig) {
    crate::crypto::install_default();
    let (ca, config) = create_ca_and_config().await;
    let proxy = ProxyServer::new(ca.clone(), None, config.clone()).unwrap();
    (proxy, ca, config)
}

pub async fn create_ca_and_config() -> (CertificateAuthority, AppConfig) {
    let cert_dir = tempfile::tempdir().unwrap();
    let ca = CertificateAuthority::new(cert_dir).await.unwrap();
    let config = AppConfig::default();
    (ca, config)
}

/// Creates an echo server that converts the received request into a JSON response.
pub async fn create_json_echo_server(
    host: &str,
    port: Option<u16>,
    ca: CertificateAuthority,
    proto: Protocol,
) -> ServerHandle {
    let port = port.unwrap_or(0); // Use OS-assigned port if None

    let cert = ca
        .get_certificate_for_domain(host)
        .await
        .expect("CA mint failed");

    let cert_chain = vec![
        cert.cert_der.clone(),
        ca.get_root_certificate_der().unwrap().into(),
    ];

    let mut cfg = crate::crypto::server_config()
        .expect("suites for both versions")
        .with_no_client_auth()
        .with_single_cert(cert_chain, cert.key_der)
        .expect("server cert");
    cfg.alpn_protocols = match proto {
        Protocol::Http1 => vec![b"http/1.1".to_vec()],
        Protocol::Http2 => vec![b"h2".to_vec()],
    };

    let acceptor = TlsAcceptor::from(Arc::new(cfg));
    let listener = TcpListener::bind((host, port))
        .await
        .expect("bind target listener");
    let listen_addr = listener.local_addr().unwrap();
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel();

    let task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                result = listener.accept() => {
                    let (stream, _) = match result {
                        Ok(s) => s,
                        Err(e) => {
                            error!("accept error: {e}");
                            continue;
                        }
                    };

                    let acceptor = acceptor.clone();
                    tokio::spawn(async move {
                        match acceptor.accept(stream).await {
                            Ok(tls) => {
                                let io = hyper_util::rt::TokioIo::new(tls);

                                let svc = hyper::service::service_fn(|req| async move {
                                    // Extract request details
                                    let method = req.method().to_string();
                                    let uri = req.uri();
                                    let path = uri.path().to_string();
                                    let query = uri.query().map(|q| q.to_string());

                                    // Extract headers
                                    let mut headers = std::collections::HashMap::new();
                                    for (name, value) in req.headers() {
                                        headers.insert(
                                            name.to_string(),
                                            value.to_str().unwrap_or("").to_string(),
                                        );
                                    }

                                    // Extract body
                                    let (body, body_error) = match BodyExt::collect(req.into_body()).await {
                                        Ok(collected) => {
                                            let bytes = collected.to_bytes();
                                            let body_str = String::from_utf8_lossy(&bytes).to_string();
                                            (Some(body_str), None)
                                        },
                                        Err(e) => {
                                            (None, Some(format!("Failed to read body: {}", e)))
                                        }
                                    };

                                    let response = EchoResponse {
                                        method,
                                        path,
                                        query,
                                        headers,
                                        body,
                                        body_error: body_error.clone(),
                                    };

                                    // Create response JSON
                                    let mut response_data = serde_json::to_value(&response).unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize response"}));

                                    if let Some(error) = body_error {
                                        response_data["body_error"] = serde_json::Value::String(error);
                                    }

                                    let response_body = response_data.to_string();

                                    Ok::<_, hyper::Error>(
                                        hyper::Response::builder()
                                            .header("content-type", "application/json")
                                            .body(http_body_util::Full::new(bytes::Bytes::from(response_body)))
                                            .unwrap()
                                    )
                                });

                                match proto {
                                    Protocol::Http1 => {
                                        if let Err(e) = hyper::server::conn::http1::Builder::new()
                                            .serve_connection(io, svc)
                                            .await
                                        {
                                            error!("http1 error: {e}");
                                        }
                                    }
                                    Protocol::Http2 => {
                                        if let Err(e) = hyper::server::conn::http2::Builder::new(
                                            TokioExecutor::new(),
                                        )
                                        .serve_connection(io, svc)
                                        .await
                                        {
                                            error!("http2 error: {e}");
                                        }
                                    }
                                }
                            }
                            Err(e) => {
                                error!("tls accept error: {e}");
                            }
                        }
                    });
                }
            }
        }
    });

    ServerHandle {
        listen_addr,
        shutdown_tx,
        task,
    }
}

/// Creates a static HTML server that returns a simple HTML document.
pub async fn create_html_server(
    host: &str,
    port: Option<u16>,
    ca: CertificateAuthority,
    proto: Protocol,
) -> ServerHandle {
    create_html_server_with_body(host, port, ca, proto, DEFAULT_TEST_HTML.to_string()).await
}

/// The page `create_html_server` serves by default.
pub const DEFAULT_TEST_HTML: &str = r#"<!DOCTYPE html>
<html>
<head>
    <title>Test Page</title>
</head>
<body>
    <h1>Hello from test server</h1>
</body>
</html>"#;

/// Like [`create_html_server`], but serves a caller-supplied page.
///
/// Exists so tests can serve a body large enough to span many stream chunks:
/// the default fixture fits in a single read, which hides size-dependent
/// behaviour in the content-rewriting pipeline.
pub async fn create_html_server_with_body(
    host: &str,
    port: Option<u16>,
    ca: CertificateAuthority,
    proto: Protocol,
    body: String,
) -> ServerHandle {
    use http_body_util::BodyExt as _;
    serve_html(
        host,
        port,
        ca,
        proto,
        Arc::new(move || {
            http_body_util::Full::new(bytes::Bytes::from(body.clone()))
                .map_err(|never| match never {})
                .boxed()
        }),
    )
    .await
}

/// A server whose page is `first`, then a failure: the response's body
/// ends in an error mid-way (an HTTP/2 reset of the stream; on HTTP/1 the
/// connection closes short of the end), as an upstream that fails while
/// sending does.
pub async fn create_html_server_failing_mid_body(
    host: &str,
    ca: CertificateAuthority,
    proto: Protocol,
    first: &'static str,
) -> ServerHandle {
    use http_body_util::BodyExt as _;
    serve_html(
        host,
        None,
        ca,
        proto,
        Arc::new(move || {
            // The first part, then (once the response is well under way)
            // the failure.
            let frames = futures::stream::unfold(0u8, move |step| async move {
                match step {
                    0 => Some((
                        Ok(http_body::Frame::data(bytes::Bytes::from_static(
                            first.as_bytes(),
                        ))),
                        1,
                    )),
                    1 => {
                        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                        Some((
                            Err(std::io::Error::other("the upstream failed mid-body")),
                            2,
                        ))
                    }
                    _ => None,
                }
            });
            http_body_util::StreamBody::new(frames).boxed()
        }),
    )
    .await
}

/// What a test page server answers every request with.
type PageBody = http_body_util::combinators::BoxBody<bytes::Bytes, std::io::Error>;

async fn serve_html(
    host: &str,
    port: Option<u16>,
    ca: CertificateAuthority,
    proto: Protocol,
    body: Arc<dyn Fn() -> PageBody + Send + Sync>,
) -> ServerHandle {
    let port = port.unwrap_or(0); // Use OS-assigned port if None

    let cert = ca
        .get_certificate_for_domain(host)
        .await
        .expect("CA mint failed");

    let cert_chain = vec![
        cert.cert_der.clone(),
        ca.get_root_certificate_der().unwrap().into(),
    ];

    let mut cfg = crate::crypto::server_config()
        .expect("suites for both versions")
        .with_no_client_auth()
        .with_single_cert(cert_chain, cert.key_der)
        .expect("server cert");
    cfg.alpn_protocols = match proto {
        Protocol::Http1 => vec![b"http/1.1".to_vec()],
        Protocol::Http2 => vec![b"h2".to_vec()],
    };

    let acceptor = TlsAcceptor::from(Arc::new(cfg));
    let listener = TcpListener::bind((host, port))
        .await
        .expect("bind target listener");
    let listen_addr = listener.local_addr().unwrap();
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel();

    let task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                result = listener.accept() => {
                    let (stream, _) = match result {
                        Ok(s) => s,
                        Err(e) => {
                            error!("accept error: {e}");
                            continue;
                        }
                    };

                    let acceptor = acceptor.clone();
                    let body = body.clone();
                    tokio::spawn(async move {
                        match acceptor.accept(stream).await {
                            Ok(tls) => {
                                let io = hyper_util::rt::TokioIo::new(tls);

                                let body = body.clone();
                                let svc = hyper::service::service_fn(move |_req| {
                                    let page = body();
                                    async move {
                                        Ok::<_, hyper::Error>(
                                            hyper::Response::builder()
                                                .header("content-type", "text/html")
                                                .body(page)
                                                .unwrap(),
                                        )
                                    }
                                });

                                match proto {
                                    Protocol::Http1 => {
                                        if let Err(e) = hyper::server::conn::http1::Builder::new()
                                            .serve_connection(io, svc)
                                            .await
                                        {
                                            error!("http1 error: {e}");
                                        }
                                    }
                                    Protocol::Http2 => {
                                        if let Err(e) = hyper::server::conn::http2::Builder::new(
                                            TokioExecutor::new(),
                                        )
                                        .serve_connection(io, svc)
                                        .await
                                        {
                                            error!("http2 error: {e}");
                                        }
                                    }
                                }
                            }
                            Err(e) => {
                                error!("tls accept error: {e}");
                            }
                        }
                    });
                }
            }
        }
    });

    ServerHandle {
        listen_addr,
        shutdown_tx,
        task,
    }
}

/// The hello server's path whose response carries `LARGE_HEADERS_COUNT`
/// `x-large` headers of `LARGE_HEADER_BYTES` each: 24 KiB of headers.
pub const LARGE_HEADERS_PATH: &str = "/large-headers";
/// The hello server's path that answers 302 with a `Location` (`/`) and a
/// cookie.
pub const REDIRECT_PATH: &str = "/redirect";
pub const LARGE_HEADERS_COUNT: usize = 12;
pub const LARGE_HEADER_BYTES: usize = 2048;

pub async fn create_hello_server(
    host: &str,
    port: u16,
    ca: CertificateAuthority,
    proto: Protocol,
) -> ServerHandle {
    let cert = ca
        .get_certificate_for_domain(host)
        .await
        .expect("CA mint failed");

    let cert_chain = vec![
        cert.cert_der.clone(),
        ca.get_root_certificate_der().unwrap().into(),
    ];

    let mut cfg = crate::crypto::server_config()
        .expect("suites for both versions")
        .with_no_client_auth()
        .with_single_cert(cert_chain, cert.key_der)
        .expect("server cert");
    cfg.alpn_protocols = match proto {
        Protocol::Http1 => vec![b"http/1.1".to_vec()],
        Protocol::Http2 => vec![b"h2".to_vec()],
    };

    let acceptor = TlsAcceptor::from(Arc::new(cfg));
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("bind target listener");
    let listen_addr = listener.local_addr().unwrap();
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel();

    let task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                result = listener.accept() => {
                    let (stream, _) = match result {
                        Ok(s) => s,
                        Err(e) => {
                            error!("accept error: {e}");
                            continue;
                        }
                    };

                    let acceptor = acceptor.clone();
                    tokio::spawn(async move {
                        match acceptor.accept(stream).await {
                            Ok(tls) => {
                                let io = hyper_util::rt::TokioIo::new(tls);

                                let svc = hyper::service::service_fn(|req: hyper::Request<hyper::body::Incoming>| async move {
                                    let mut response = hyper::Response::new(
                                        http_body_util::Full::new(bytes::Bytes::from("hello world")),
                                    );
                                    // What a large site's response looks like to the
                                    // proxy's upstream client: more header bytes
                                    // than an HTTP/2 client accepts by default.
                                    if req.uri().path() == LARGE_HEADERS_PATH {
                                        for _ in 0..LARGE_HEADERS_COUNT {
                                            response.headers_mut().append(
                                                "x-large",
                                                hyper::header::HeaderValue::from_bytes(
                                                    &[b'a'; LARGE_HEADER_BYTES],
                                                )
                                                .expect("ASCII letters are a header value"),
                                            );
                                        }
                                    }
                                    if req.uri().path() == REDIRECT_PATH {
                                        *response.status_mut() = hyper::StatusCode::FOUND;
                                        for (name, value) in
                                            [("location", "/"), ("set-cookie", "seen=1")]
                                        {
                                            response.headers_mut().insert(
                                                name,
                                                hyper::header::HeaderValue::from_static(value),
                                            );
                                        }
                                    }
                                    Ok::<_, hyper::Error>(response)
                                });

                                match proto {
                                    Protocol::Http1 => {
                                        if let Err(e) = hyper::server::conn::http1::Builder::new()
                                            .serve_connection(io, svc)
                                            .await
                                        {
                                            error!("http1 error: {e}");
                                        }
                                    }
                                    Protocol::Http2 => {
                                        if let Err(e) = hyper::server::conn::http2::Builder::new(
                                            TokioExecutor::new(),
                                        )
                                        .serve_connection(io, svc)
                                        .await
                                        {
                                            error!("http2 error: {e}");
                                        }
                                    }
                                }
                            }
                            Err(e) => {
                                error!("tls accept error: {e}");
                            }
                        }
                    });
                }
            }
        }
    });

    ServerHandle {
        listen_addr,
        shutdown_tx,
        task,
    }
}

pub async fn create_client(
    ca: CertificateAuthority,
    proxy: &str,
    proto: Protocol,
) -> reqwest::Client {
    let mut builder = reqwest::Client::builder();

    builder = match proto {
        Protocol::Http1 => builder.http1_only(),
        Protocol::Http2 => builder.http2_prior_knowledge(),
    };

    // Configure proxy to ensure Host header is properly handled
    let proxy_config = Proxy::all(proxy).unwrap();

    builder
        .add_root_certificate(
            Certificate::from_der(&ca.get_root_certificate_der().unwrap().clone()).unwrap(),
        )
        .proxy(proxy_config)
        .default_headers({
            let mut headers = reqwest::header::HeaderMap::new();
            // Ensure we always have standard headers that might be expected
            headers.insert(
                reqwest::header::USER_AGENT,
                "witmproxy-test/1.0".parse().unwrap(),
            );
            headers
        })
        .build()
        .unwrap()
}
/// Path to the deliberately hostile test component, building it on demand.
///
/// Unsigned on purpose: the fixture declares an empty public key so the host
/// skips signature verification, which keeps `wasmsign2` out of the test path.
pub fn adversarial_component_path() -> Result<String> {
    static PATH: OnceLock<Result<String, String>> = OnceLock::new();
    memoized(&PATH, || {
        let component = build_component(
            "witmproxy-plugin-adversarial",
            "witmproxy_plugin_adversarial",
        )?;
        Ok(component.to_string_lossy().into_owned())
    })
}

pub fn test_component_path() -> Result<String> {
    static PATH: OnceLock<Result<String, String>> = OnceLock::new();
    memoized(&PATH, || {
        signed_component(
            "wasm-test-component",
            "wasm_test_component",
            "src/rust/wasm-test-component",
        )
    })
}

/// The test component under another name (`ezco/wasm-test-twinplugn`) and
/// the same key: a second plugin with the same probes, for the tests that
/// need two plugins apart. Its manifest's name is the one string patched
/// (same length, so the component stays valid), then it is signed afresh.
pub fn twin_component_path() -> Result<String> {
    static PATH: OnceLock<Result<String, String>> = OnceLock::new();
    memoized(&PATH, || {
        let component = build_component("wasm-test-component", "wasm_test_component")?;
        let mut bytes = std::fs::read(&component)?;
        // The plugin's name is one literal (`NAME`), used by its manifest
        // and its `x-witm-only` check: the one occurrence that is neither
        // its source path (`…/src`) nor its HTML marker (`… plugin`).
        let name = b"wasm-test-component";
        let at: Vec<usize> = bytes
            .windows(name.len())
            .enumerate()
            .filter(|(_, w)| w == name)
            .map(|(i, _)| i)
            .filter(|&i| {
                let next = bytes.get(i + name.len()).copied();
                next != Some(b'/') && next != Some(b'`')
            })
            .collect();
        let [at] = at[..] else {
            anyhow::bail!("the test component's name is not one literal: {at:?}");
        };
        bytes
            .get_mut(at..at + name.len())
            .ok_or_else(|| anyhow::anyhow!("in range"))?
            .copy_from_slice(b"wasm-test-twinplugn");
        let twin = component.with_file_name("wasm_test_component_twin.wasm");
        std::fs::write(&twin, &bytes)?;
        let signed = component.with_file_name("wasm_test_component_twin.signed.wasm");
        let secret_key = workspace_root().join("src/rust/wasm-test-component/key.secret");
        let module = wasmsign2::Module::deserialize_from_file(&twin)?;
        wasmsign2::SecretKey::from_file(&secret_key)?
            .sign(module, None)?
            .serialize_to_file(&signed)?;
        Ok(signed.to_string_lossy().into_owned())
    })
}

pub fn noshorts_plugin_path() -> Result<String> {
    static PATH: OnceLock<Result<String, String>> = OnceLock::new();
    memoized(&PATH, || {
        signed_component(
            "witmproxy-plugin-noshorts",
            "witmproxy_plugin_noshorts",
            "src/rust/witmproxy-plugin-noshorts",
        )
    })
}

/// The ytfilter plugin (`src/rust/witmproxy-plugin-ytfilter`), signed with
/// its own key (`make -C src/rust/witmproxy-plugin-ytfilter` makes one).
pub fn ytfilter_plugin_path() -> Result<String> {
    static PATH: OnceLock<Result<String, String>> = OnceLock::new();
    memoized(&PATH, || {
        signed_component(
            "witmproxy-plugin-ytfilter",
            "witmproxy_plugin_ytfilter",
            "src/rust/witmproxy-plugin-ytfilter",
        )
    })
}

pub fn noop_plugin_path() -> Result<String> {
    static PATH: OnceLock<Result<String, String>> = OnceLock::new();
    memoized(&PATH, || {
        signed_component(
            "witmproxy-plugin-noop",
            "witmproxy_plugin_noop",
            "src/rust/witmproxy-plugin-noop",
        )
    })
}

/// Workspace root, reached from this crate's manifest directory.
fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// Builds `package` for `wasm32-wasip2` and returns the component cargo produced.
///
/// Cargo owns the staleness decision, so an untouched crate costs a no-op build
/// and a source edit rebuilds. These helpers used to build only when the
/// artifact was *missing*, which silently kept pre-wasmtime-48 fixtures across
/// the upgrade until every plugin test failed parsing a component the new host
/// no longer accepted.
fn build_component(package: &str, artifact: &str) -> Result<PathBuf> {
    let root = workspace_root();
    // Reuse the cargo running the tests, so the pinned toolchain carries over.
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
    let output = Command::new(cargo)
        .current_dir(&root)
        .args([
            "build",
            "--release",
            "--target",
            "wasm32-wasip2",
            "-p",
            package,
        ])
        .output()
        .map_err(|e| anyhow::anyhow!("failed to run cargo for {package}: {e}"))?;

    if !output.status.success() {
        return Err(anyhow::anyhow!(
            "building {package} failed with status {}:\n{}",
            output.status,
            String::from_utf8_lossy(&output.stderr),
        ));
    }

    // Ask cargo where it put the artifact: a machine-local `[build] target-dir`
    // (or CARGO_TARGET_DIR) moves it out of `<workspace>/target`, and reading
    // from there would silently keep a stale component from an earlier build.
    let component = cargo_target_dir(&root).join(format!("wasm32-wasip2/release/{artifact}.wasm"));
    if !component.exists() {
        return Err(anyhow::anyhow!(
            "building {package} succeeded but {} is missing",
            component.display()
        ));
    }

    Ok(component)
}

/// The target directory the tests' cargo actually writes to.
fn cargo_target_dir(root: &Path) -> PathBuf {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
    let fallback = root.join("target");
    let Ok(output) = Command::new(cargo)
        .current_dir(root)
        .args(["metadata", "--format-version", "1", "--no-deps"])
        .output()
    else {
        return fallback;
    };
    if !output.status.success() {
        return fallback;
    }
    serde_json::from_slice::<serde_json::Value>(&output.stdout)
        .ok()
        .and_then(|v| v.get("target_directory")?.as_str().map(PathBuf::from))
        .unwrap_or(fallback)
}

/// Builds `package` and returns the path to its signed component.
///
/// `wasmsign2` has no staleness logic of its own, so the signature is redone
/// whenever cargo produced a component newer than it. The keypair in `key_dir`
/// is generated when absent: the host checks a component against the public key
/// the plugin itself declares, never against one specific key.
fn signed_component(package: &str, artifact: &str, key_dir: &str) -> Result<String> {
    let component = build_component(package, artifact)?;
    let signed = component.with_file_name(format!("{artifact}.signed.wasm"));

    if !signature_is_current(&signed, &component)? {
        let key_dir = workspace_root().join(key_dir);
        let secret_key = key_dir.join("key.secret");
        if !secret_key.exists() {
            // SLH-DSA, as the plugin Makefiles make: post-quantum, and the
            // host verifies it as it does Ed25519.
            let keypair =
                wasmsign2::KeyPair::generate(wasmsign2::SignatureAlgorithm::SlhDsaSha2_128s);
            keypair.pk.to_file(key_dir.join("key.public"))?;
            keypair.sk.to_file(&secret_key)?;
        }

        let module = wasmsign2::Module::deserialize_from_file(&component)?;
        wasmsign2::SecretKey::from_file(&secret_key)?
            .sign(module, None)?
            .serialize_to_file(&signed)?;
    }

    Ok(signed.to_string_lossy().into_owned())
}

/// Whether `signed` exists and is no older than the component it was made from.
fn signature_is_current(signed: &Path, component: &Path) -> Result<bool> {
    let Ok(signed) = std::fs::metadata(signed) else {
        return Ok(false);
    };

    Ok(signed.modified()? >= std::fs::metadata(component)?.modified()?)
}

/// Runs `build` once per process, so a fixture shared by tests running in
/// parallel costs a single cargo invocation rather than one per test.
fn memoized(
    cell: &'static OnceLock<Result<String, String>>,
    build: impl FnOnce() -> Result<String>,
) -> Result<String> {
    cell.get_or_init(|| build().map_err(|e| format!("{e:#}")))
        .clone()
        .map_err(|e| anyhow::anyhow!(e))
}
