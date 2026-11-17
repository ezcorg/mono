// SPDX-License-Identifier: AGPL-3.0-only
//! Plugin pages, on the proxy's own origin (`docs/agent-2026-11-13/youtube.md`,
//! "Mission 7: plugin pages on the proxy's own origin").
//!
//! `GET /api/plugins/{namespace}/{name}/pages/{path}` is an admin resource
//! like any other, behind `jwt_auth` and `acl_check` (reading the plugin's
//! resource, `plugins:<namespace>/<name>`). The host builds a `request`
//! event for `GET https://pages.witm.invalid/<path>[?query]` with a fixed
//! header set and none of the caller's, delivers it to the named plugin
//! alone ([`PluginRegistry::deliver_page`]), and writes the response
//! itself: the plugin chooses the body and, from an allowlist, its type;
//! nothing else of its answer reaches the client.
//!
//! The proxy never carries the reserved name ([`crate::proxy::reserved`]),
//! so every page request a plugin sees is one of these.
//!
//! Why not a cookie session for browsers: the web server's CORS allows
//! every origin, which is sound only because no credential is ambient. A
//! page needs the bearer, which a browser never attaches by itself, so a
//! web page elsewhere that calls this route gets the 401 and nothing of the
//! page. (Tickets, below, are the browser's way in: the URL is the
//! credential.)

use bytes::Bytes;
use http_body_util::Full;
use salvo::http::header::{self, HeaderValue};
use salvo::http::{HeaderMap, StatusCode};
use salvo::oapi::endpoint;
use salvo::oapi::extract::PathParam;
use salvo::{Depot, Request, Response, Writer as _};
use wasmtime_wasi_http::p3::Request as WasiRequest;

use crate::plugins::registry::{PageDelivery, PluginRegistry};
use crate::proxy::reserved::PAGES_HOST;
use crate::web::AppState;

// ==============================================================================
// The bounds and the fixed answers
// ==============================================================================

/// The most a page's body may be: 1 MiB. Past it, the fixed 502.
pub const MAX_PAGE_BODY: usize = 1024 * 1024;

/// The longest page path (from its leading `/`) and query (after the
/// `?`), in bytes, as the caller sent them (percent-encoded). Longer is
/// the fixed 404: no plugin is asked.
pub const MAX_PAGE_PATH: usize = 1024;
pub const MAX_PAGE_QUERY: usize = 1024;

/// The body of every 404: no such plugin, a plugin with no grant that
/// admits the page, a page the plugin does not have, or a request out of
/// bounds. One sentence for all, so the caller learns nothing of which.
pub const PAGE_NOT_FOUND: &str = "witmproxy: there is no such plugin page.\n";

/// The body of every 502: the plugin failed or answered with something the
/// host does not pass on. Its id and error go to the log only.
pub const PAGE_FAILED: &str = "witmproxy: the plugin could not serve this page.\n";

/// The policy every answer of this route is sent under. `sandbox` with no
/// allowances gives the document an opaque origin: no script, no forms, no
/// storage, and not the web UI's origin, so Swagger's stored token and the
/// API are out of reach even if a script could run. The rest: nothing
/// loaded but inline style and `data:` images, nothing posted, no `<base>`,
/// never framed.
pub const PAGE_CSP: &str = "sandbox; default-src 'none'; style-src 'unsafe-inline'; \
     img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

/// The content types a page may have, each sent with `charset=utf-8`.
const ALLOWED_TYPES: [&str; 3] = ["text/html", "text/plain", "application/json"];

/// The headers the page request carries: these, and none of the caller's
/// (no `Authorization`, no cookie, no address, no user agent). Its host is
/// its URI's authority, [`PAGES_HOST`] (`wasi:http` carries no `Host`
/// header beside it).
const PAGE_REQUEST_HEADERS: [(&str, &str); 1] =
    [("accept", "text/html, text/plain, application/json")];

/// What the host sends for a page: everything but the security headers,
/// which [`write_answer`] adds to every answer alike.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageAnswer {
    pub status: StatusCode,
    pub content_type: String,
    pub body: Bytes,
}

impl PageAnswer {
    fn not_found() -> Self {
        Self::fixed(StatusCode::NOT_FOUND, PAGE_NOT_FOUND)
    }

    fn failed() -> Self {
        Self::fixed(StatusCode::BAD_GATEWAY, PAGE_FAILED)
    }

    fn fixed(status: StatusCode, body: &'static str) -> Self {
        Self {
            status,
            content_type: "text/plain; charset=utf-8".to_string(),
            body: Bytes::from_static(body.as_bytes()),
        }
    }
}

// ==============================================================================
// The request the plugin sees
// ==============================================================================

/// The page request for `path` (from its leading `/`) and `query`: `GET
/// https://pages.witm.invalid<path>[?query]`, the fixed headers, no body.
/// `None` when either is over its bound or is not a valid URI part.
pub fn page_request(path: &str, query: Option<&str>) -> Option<WasiRequest> {
    if !path.starts_with('/') || path.len() > MAX_PAGE_PATH {
        return None;
    }
    if query.is_some_and(|q| q.len() > MAX_PAGE_QUERY) {
        return None;
    }
    let path_and_query = match query {
        Some(q) => format!("{path}?{q}"),
        None => path.to_string(),
    };
    let uri = hyper::Uri::builder()
        .scheme("https")
        .authority(PAGES_HOST)
        .path_and_query(path_and_query)
        .build()
        .ok()?;
    let mut builder = hyper::Request::builder()
        .method(hyper::Method::GET)
        .uri(uri);
    for (name, value) in PAGE_REQUEST_HEADERS {
        builder = builder.header(name, value);
    }
    let request = builder.body(Full::new(Bytes::new())).ok()?;
    let (request, _io) = WasiRequest::from_http(wasmtime_wasi_http::default_hooks(), request);
    Some(request)
}

/// The page path of a request to this route: what follows
/// `/api/plugins/<namespace>/<name>/pages`, as sent (still
/// percent-encoded), with its leading `/`.
fn page_path_of(uri_path: &str) -> Option<String> {
    let rest = uri_path.strip_prefix("/api/plugins/")?;
    let mut segments = rest.splitn(4, '/');
    let (_namespace, _name, pages) = (segments.next()?, segments.next()?, segments.next()?);
    if pages != "pages" {
        return None;
    }
    Some(format!("/{}", segments.next().unwrap_or_default()))
}

// ==============================================================================
// What the client gets
// ==============================================================================

/// A page request for `plugin_id`, answered as the host writes it.
pub async fn serve(
    registry: &PluginRegistry,
    plugin_id: &str,
    path: &str,
    query: Option<&str>,
) -> PageAnswer {
    let Some(request) = page_request(path, query) else {
        return PageAnswer::not_found();
    };
    confine(
        registry
            .deliver_page(plugin_id, request, MAX_PAGE_BODY)
            .await,
    )
}

/// What of the plugin's answer reaches the client: a 200 with an allowed
/// type and its body, or the fixed 404 or 502. Every header of the
/// plugin's is dropped here, its content type read and rewritten.
pub fn confine(delivery: PageDelivery) -> PageAnswer {
    match delivery {
        PageDelivery::NotServed | PageDelivery::NoPage => PageAnswer::not_found(),
        PageDelivery::Failed => PageAnswer::failed(),
        PageDelivery::Answered {
            status,
            headers,
            body,
        } => match (status, allowed_type(&headers)) {
            (200, Some(content_type)) => PageAnswer {
                status: StatusCode::OK,
                content_type,
                body,
            },
            // The plugin says it has no such page.
            (404, _) => PageAnswer::not_found(),
            // A redirect, an error of its own, a type outside the list.
            _ => PageAnswer::failed(),
        },
    }
}

/// The content type the host sends for the plugin's: one `Content-Type`,
/// whose media type is in [`ALLOWED_TYPES`] and whose only parameter, if
/// any, is `charset=utf-8`. `None` otherwise.
fn allowed_type(headers: &HeaderMap) -> Option<String> {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    let mut parts = value.split(';');
    let media = parts.next()?.trim().to_ascii_lowercase();
    let media = ALLOWED_TYPES.into_iter().find(|t| *t == media)?;
    for param in parts {
        let (name, value) = param.split_once('=')?;
        let utf8 = name.trim().eq_ignore_ascii_case("charset")
            && value.trim().trim_matches('"').eq_ignore_ascii_case("utf-8");
        if !utf8 {
            return None;
        }
    }
    Some(format!("{media}; charset=utf-8"))
}

/// Write `answer` with the headers every answer of this route carries.
pub fn write_answer(res: &mut Response, answer: PageAnswer) {
    res.status_code(answer.status);
    let headers = res.headers_mut();
    match HeaderValue::from_str(&answer.content_type) {
        Ok(v) => {
            headers.insert(header::CONTENT_TYPE, v);
        }
        // Unreachable: the type is one of ours.
        Err(_) => {
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            );
        }
    }
    for (name, value) in [
        (header::CONTENT_SECURITY_POLICY, PAGE_CSP),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "no-store"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers.insert(
        header::HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    res.body(answer.body);
}

/// The registry, or the fixed 404 when the plugin system is off.
fn registry_of(depot: &Depot) -> Option<std::sync::Arc<PluginRegistry>> {
    depot
        .obtain::<AppState>()
        .ok()
        .and_then(|s| s.plugin_registry.clone())
}

/// GET /api/plugins/{namespace}/{name}/pages/{path} -- a page the plugin
/// serves: `GET https://pages.witm.invalid/<path>[?query]` delivered to
/// it alone. A 200 carries `text/html`, `text/plain` or `application/json`
/// (UTF-8) of at most 1 MiB, under a sandboxing CSP; anything else is a
/// fixed 404 or 502. Path and query: at most 1024 bytes each.
#[endpoint(security(("bearer" = [])), status_codes(200, 401, 403, 404, 502))]
pub async fn plugin_page(
    namespace: PathParam<String>,
    name: PathParam<String>,
    req: &mut Request,
    depot: &mut Depot,
    res: &mut Response,
) {
    let plugin_id = format!("{}/{}", namespace.into_inner(), name.into_inner());
    let answer = match (registry_of(depot), page_path_of(req.uri().path())) {
        (Some(registry), Some(path)) => {
            serve(&registry, &plugin_id, &path, req.uri().query()).await
        }
        _ => PageAnswer::not_found(),
    };
    write_answer(res, answer);
}

/// The routes of plugin pages behind the API's authentication (the
/// caller adds `jwt_auth` and `acl_check`).
pub fn authenticated_routes() -> salvo::Router {
    salvo::Router::with_path("/api/plugins/{namespace}/{name}/pages/{**path}")
        .get(plugin_page)
        .options(crate::web::server::preflight)
}
