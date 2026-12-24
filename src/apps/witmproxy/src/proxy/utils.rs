// SPDX-License-Identifier: AGPL-3.0-only
use crate::cert::{CertError, CertificateAuthority};

use bytes::Bytes;
use futures::TryStreamExt;
use http_body_util::BodyExt;
use http_body_util::combinators::UnsyncBoxBody;
use hyper::body::{Body, Incoming};
use hyper::{Method, Request, Response, header};
use reqwest::Certificate;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio_rustls::rustls;
use wasmtime_wasi_http::p3::bindings::http::types::ErrorCode;

/// A body wrapper that sends a signal when the body is fully consumed or dropped.
/// Used to keep the WASM store alive (via `run_concurrent`) while plugin subtasks
/// stream body data through channels.
pub(crate) struct BodyWithSignal {
    inner: UnsyncBoxBody<Bytes, ErrorCode>,
    signal: Option<tokio::sync::oneshot::Sender<()>>,
}

impl BodyWithSignal {
    pub(crate) fn new(
        inner: UnsyncBoxBody<Bytes, ErrorCode>,
        signal: tokio::sync::oneshot::Sender<()>,
    ) -> Self {
        Self {
            inner,
            signal: Some(signal),
        }
    }
}

impl Drop for BodyWithSignal {
    fn drop(&mut self) {
        // Signal that the body is done (consumed or dropped)
        if let Some(signal) = self.signal.take() {
            let _ = signal.send(());
        }
    }
}

impl Body for BodyWithSignal {
    type Data = Bytes;
    type Error = ErrorCode;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
        Pin::new(&mut self.inner).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> http_body::SizeHint {
        self.inner.size_hint()
    }
}

/// Custom error type for proxy operations
#[derive(Debug)]
pub enum ProxyError {
    /// IO-related errors
    Io(std::io::Error),
    /// TLS/rustls-related errors
    Tls(rustls::Error),
    /// HTTP/Hyper-related errors
    Http(hyper::Error),
    /// Certificate authority errors
    Cert(Box<dyn std::error::Error + Send + Sync>),
    /// Generic errors with a message
    Generic(String),
}

impl std::fmt::Display for ProxyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProxyError::Io(e) => write!(f, "IO error: {}", e),
            ProxyError::Tls(e) => write!(f, "TLS error: {}", e),
            ProxyError::Http(e) => write!(f, "HTTP error: {}", e),
            ProxyError::Cert(e) => write!(f, "Certificate error: {}", e),
            ProxyError::Generic(msg) => write!(f, "Proxy error: {}", msg),
        }
    }
}

impl std::error::Error for ProxyError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            ProxyError::Io(e) => Some(e),
            ProxyError::Tls(e) => Some(e),
            ProxyError::Http(e) => Some(e),
            ProxyError::Cert(e) => Some(e.as_ref()),
            ProxyError::Generic(_) => None,
        }
    }
}

impl From<std::io::Error> for ProxyError {
    fn from(err: std::io::Error) -> Self {
        ProxyError::Io(err)
    }
}

impl From<rustls::Error> for ProxyError {
    fn from(err: rustls::Error) -> Self {
        ProxyError::Tls(err)
    }
}

impl From<hyper::Error> for ProxyError {
    fn from(err: hyper::Error) -> Self {
        ProxyError::Http(err)
    }
}

impl From<CertError> for ProxyError {
    fn from(err: CertError) -> Self {
        ProxyError::Cert(Box::new(err))
    }
}

impl From<hyper::http::Error> for ProxyError {
    fn from(err: hyper::http::Error) -> Self {
        ProxyError::Generic(format!("HTTP error: {}", err))
    }
}

impl From<reqwest::Error> for ProxyError {
    fn from(err: reqwest::Error) -> Self {
        ProxyError::Generic(format!("Reqwest error: {}", err))
    }
}

pub type UpstreamClient = reqwest::Client;
pub type ProxyResult<T> = Result<T, ProxyError>;

/// Wrap a hyper Incoming body as a reqwest Body
pub(crate) fn wrap_body(incoming: Incoming) -> reqwest::Body {
    let stream = incoming.into_data_stream().map_err(|e| {
        let err: Box<dyn std::error::Error + Send + Sync> = Box::new(e);
        err
    });
    reqwest::Body::wrap_stream(stream)
}

pub(crate) fn wrap_box_body(body: UnsyncBoxBody<Bytes, ErrorCode>) -> reqwest::Body {
    let stream = body.into_data_stream().map_err(|e| {
        let err: Box<dyn std::error::Error + Send + Sync> = Box::new(e);
        err
    });
    reqwest::Body::wrap_stream(stream)
}

/// Shared conversion from a hyper `Request<B>` to a `reqwest::Request`.
///
/// The two public entry points differ only in their body type and in how that
/// body is wrapped into a `reqwest::Body`; that difference is supplied via the
/// `wrap` closure so the URL/method/header logic isn't duplicated.
fn convert_hyper_request_to_reqwest<B>(
    hyper_req: Request<B>,
    client: &reqwest::Client,
    wrap: impl FnOnce(B) -> reqwest::Body,
) -> ProxyResult<reqwest::Request>
where
    B: Body,
{
    let (parts, body) = hyper_req.into_parts();

    let method = match parts.method {
        Method::GET => reqwest::Method::GET,
        Method::POST => reqwest::Method::POST,
        Method::PUT => reqwest::Method::PUT,
        Method::DELETE => reqwest::Method::DELETE,
        Method::HEAD => reqwest::Method::HEAD,
        Method::OPTIONS => reqwest::Method::OPTIONS,
        Method::PATCH => reqwest::Method::PATCH,
        Method::TRACE => reqwest::Method::TRACE,
        _ => {
            return Err(ProxyError::Generic(format!(
                "Unsupported method: {}",
                parts.method
            )));
        }
    };

    // Build the URL properly - for TLS MITM, we need to construct the full URL
    let url = if parts.uri.scheme().is_some() {
        // Already has scheme (absolute URI)
        parts.uri.to_string()
    } else {
        // Origin form - need to construct full URL from Host header or URI authority
        let host = parts
            .headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .or_else(|| parts.uri.authority().map(|auth| auth.as_str()))
            .ok_or_else(|| {
                ProxyError::Generic("Missing Host header and URI authority".to_string())
            })?;

        // TODO: fixme this to handle http vs https properly
        let scheme = "https";
        let path = parts
            .uri
            .path_and_query()
            .map(|pq| pq.as_str())
            .unwrap_or("/");

        format!("{}://{}{}", scheme, host, path)
    };

    let mut req_builder = client.request(method, &url);

    // Copy headers, but filter out those that can cause HTTP/2 protocol errors
    for (name, value) in parts.headers.iter() {
        if should_forward_header(name)
            && let Ok(value_str) = value.to_str()
        {
            req_builder = req_builder.header(name.as_str(), value_str);
        }
    }

    // Add body if present
    if !body.is_end_stream() {
        req_builder = req_builder.body(wrap(body));
    }

    req_builder
        .build()
        .map_err(|e| ProxyError::Generic(format!("Failed to build reqwest request: {}", e)))
}

pub(crate) fn convert_hyper_boxed_body_to_reqwest_request(
    hyper_req: Request<UnsyncBoxBody<Bytes, ErrorCode>>,
    client: &reqwest::Client,
) -> ProxyResult<reqwest::Request> {
    convert_hyper_request_to_reqwest(hyper_req, client, wrap_box_body)
}

/// Convert a hyper Request to a reqwest Request
pub fn convert_hyper_incoming_to_reqwest_request(
    hyper_req: Request<Incoming>,
    client: &reqwest::Client,
) -> ProxyResult<reqwest::Request> {
    convert_hyper_request_to_reqwest(hyper_req, client, wrap_body)
}

/// Convert a reqwest Response to a hyper Response with streaming body
pub async fn convert_reqwest_to_hyper_response(
    reqwest_resp: reqwest::Response,
) -> ProxyResult<Response<UnsyncBoxBody<Bytes, ErrorCode>>> {
    let status = reqwest_resp.status();
    let headers = reqwest_resp.headers().clone();

    // Convert reqwest bytes stream to a body stream
    let stream = reqwest_resp
        .bytes_stream()
        .map_err(|e| ErrorCode::InternalError(Some(format!("Stream error: {}", e))));

    // Create a streaming body from the stream
    let body = http_body_util::StreamBody::new(stream.map_ok(hyper::body::Frame::data));
    let boxed = body.boxed_unsync();

    let mut response = Response::builder().status(status);

    // Copy headers
    for (name, value) in headers.iter() {
        response = response.header(name, value);
    }

    response
        .body(boxed)
        .map_err(|e| ProxyError::Generic(format!("Failed to build hyper response: {}", e)))
}

/// Create a configured reqwest client for upstream requests, one that
/// connects anywhere its host can: the system resolver, no policy.
pub fn client(ca: CertificateAuthority) -> ProxyResult<UpstreamClient> {
    build_upstream_client(&ca, None)
}

/// The largest header list the proxy accepts on an upstream HTTP/2 response:
/// what Chromium accepts.
pub(crate) const UPSTREAM_MAX_HEADER_LIST_SIZE: u32 = 256 * 1024;

/// The upstream client with `resolver` deciding what each name is: the
/// policy's [`crate::proxy::egress::FilteringResolver`] for a client the
/// proxy fronts, the system's (`None`) for one it does not judge.
pub fn build_upstream_client(
    ca: &CertificateAuthority,
    resolver: Option<std::sync::Arc<dyn reqwest::dns::Resolve>>,
) -> ProxyResult<UpstreamClient> {
    let ca_cert = Certificate::from_der(&ca.get_root_certificate_der()?)
        .map_err(|e| ProxyError::Cert(e.to_string().into()))?;

    let mut builder = reqwest::Client::builder();
    if let Some(resolver) = resolver {
        builder = builder.dns_resolver(resolver);
    }
    let client = builder
        // A redirect is the client's to follow: followed here, a browser gets
        // the target's page under the old URL and never sees the 3xx's
        // `Location` or cookies.
        .redirect(reqwest::redirect::Policy::none())
        // HTTP/2 compatible connection pooling
        .pool_idle_timeout(std::time::Duration::from_secs(90))
        .pool_max_idle_per_host(10) // Allow more connections for HTTP/2 multiplexing
        .connect_timeout(std::time::Duration::from_secs(30))
        // Idle, not total: a streamed response (an LLM API's SSE, a large download)
        // can rightly take far longer than any fixed limit, and a total timeout cuts
        // it off mid-stream. This only ends an upstream that has gone silent.
        .read_timeout(std::time::Duration::from_secs(300))
        // Certificate setup
        .add_root_certificate(ca_cert)
        // HTTP/2 specific configuration to avoid protocol errors
        .http2_initial_stream_window_size(Some(1024 * 1024)) // 1MB stream window
        .http2_initial_connection_window_size(Some(4 * 1024 * 1024)) // 4MB connection window
        .http2_adaptive_window(true) // Let the client adapt window sizes
        .http2_max_frame_size(Some(16384)) // Standard 16KB frame size
        // A response's header list may be far larger than hyper's default of
        // 16 KiB: a site that sends several content-security-policy,
        // origin-trial and reporting headers and a handful of cookies passes
        // it (YouTube does), and the client then resets the stream with
        // PROTOCOL_ERROR, which the browser sees as a 502 on some loads and
        // not others. Browsers accept 256 KiB; so does the proxy.
        .http2_max_header_list_size(UPSTREAM_MAX_HEADER_LIST_SIZE)
        .http2_keep_alive_interval(Some(std::time::Duration::from_secs(60)))
        .http2_keep_alive_timeout(std::time::Duration::from_secs(20))
        .http2_keep_alive_while_idle(true)
        .build()
        .map_err(|e| ProxyError::Generic(format!("Failed to build reqwest client: {}", e)))?;
    Ok(client)
}

/// Strip hop-by-hop headers from HTTP requests/responses
pub fn strip_proxy_headers(h: &mut hyper::HeaderMap) {
    // hop-by-hop headers (RFC 7230 6.1)
    const HOPS: &[&str] = &[
        "connection",
        "proxy-connection",
        "keep-alive",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
    ];
    for k in HOPS {
        h.remove(*k);
    }
}

/// Parse authority string into host and port components
pub fn parse_authority_host_port(authority: &str, default_port: u16) -> ProxyResult<(String, u16)> {
    match authority.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => {
            Ok((h.to_string(), p.parse().unwrap_or(default_port)))
        }
        _ => Ok((authority.to_string(), default_port)),
    }
}

/// Build a TLS server configuration for the given host using the CA
pub async fn build_server_tls_for_host(
    ca: &CertificateAuthority,
    host: &str,
) -> ProxyResult<rustls::ServerConfig> {
    // Use your CA to mint a leaf cert for `host`
    let cert = ca
        .get_certificate_for_domain(host)
        .await
        .map_err(|e| ProxyError::Cert(e.into()))?;

    let root_cert_der = ca
        .get_root_certificate_der()
        .map_err(|e| ProxyError::Cert(e.into()))?;
    let cert_chain = vec![cert.cert_der.clone(), root_cert_der.into()];

    // Minimal rustls server config
    let mut cfg = crate::crypto::server_config()
        .map_err(ProxyError::Tls)?
        .with_no_client_auth()
        .with_single_cert(cert_chain, cert.key_der)
        .map_err(|e| ProxyError::Tls(rustls::Error::General(e.to_string())))?;
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(cfg)
}

/// Check if a header should be forwarded to avoid HTTP/2 protocol errors
fn should_forward_header(name: &hyper::header::HeaderName) -> bool {
    // `HeaderName::as_str()` is already lowercase, so match on it directly to
    // avoid allocating a `String` per header on this hot path.
    match name.as_str() {
        // Skip pseudo-headers (HTTP/2 specific, start with :)
        h if h.starts_with(':') => false,
        // Skip connection-specific headers that are invalid in HTTP/2
        "host" => false, // reqwest sets this from URL
        "connection" => false,
        "proxy-connection" => false,
        "keep-alive" => false,
        "upgrade" => false,
        "transfer-encoding" => false, // HTTP/2 doesn't use chunked encoding
        "te" => false,                // Only valid value in HTTP/2 is "trailers"
        "http2-settings" => false,    // HTTP/2 upgrade header
        // Allow all other headers
        _ => true,
    }
}

/// Check if an error indicates a closed connection
pub fn is_closed<E: std::fmt::Display>(e: &E) -> bool {
    let s = e.to_string().to_lowercase();
    s.contains("broken pipe")
        || s.contains("connection reset")
        || s.contains("connection aborted")
        || s.contains("unexpected eof")
        || s.contains("close_notify")
}

/// Map a `wasmtime_wasi_http::Error` onto the `ErrorCode` our event pipeline
/// carries.
///
/// wasmtime 48 relaxed `Request::from_http`/`Response::into_http` to the
/// embedder-facing `Error`, which is a superset of the guest-visible
/// `ErrorCode` (it adds `Hyper`, `Connect` and `Tls` cases). No conversion is
/// provided upstream. Body-stream failures on this path originate from hyper
/// I/O rather than from connection establishment, so the structured cases
/// cannot arise here and the detail is preserved as text instead.
pub(crate) fn wasi_error_to_code(err: wasmtime_wasi_http::Error) -> ErrorCode {
    ErrorCode::InternalError(Some(err.to_string()))
}
