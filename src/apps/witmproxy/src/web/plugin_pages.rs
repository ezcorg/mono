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

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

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

/// The body of the 503 when the plugin is serving
/// [`crate::plugins::registry::MAX_PAGE_RUNS`] pages already.
pub const PAGE_BUSY: &str = "witmproxy: the plugin is serving too many pages at once; try again.\n";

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
    if !path.starts_with('/') || path.len() > MAX_PAGE_PATH || !plain_path(path) {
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

/// Whether a page path (from its leading `/`, still percent-encoded) has
/// only plain segments (critique A 14): none that is `.` or `..` (raw or
/// with `%2e` in any case), none holding an encoded slash or backslash
/// (`%2f`, `%5c`), a backslash, or an encoded NUL (`%00`), and no empty
/// segment but a trailing one (`//`). The plugin would otherwise get to
/// interpret dot segments and encoded separators itself; refused here,
/// before it sees the request, with the fixed 404.
fn plain_path(path: &str) -> bool {
    let rest = path.strip_prefix('/').unwrap_or(path);
    let segments: Vec<&str> = rest.split('/').collect();
    let last = segments.len().saturating_sub(1);
    segments.iter().enumerate().all(|(n, segment)| {
        let lower = segment.to_ascii_lowercase();
        let dots = lower.replace("%2e", ".");
        let empty_inside = segment.is_empty() && n != last;
        !(empty_inside
            || dots == "."
            || dots == ".."
            || lower.contains("%2f")
            || lower.contains("%5c")
            || lower.contains("%00")
            || segment.contains('\\'))
    })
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
        PageDelivery::Busy => PageAnswer::fixed(StatusCode::SERVICE_UNAVAILABLE, PAGE_BUSY),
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
    for (name, value) in [
        ("cross-origin-resource-policy", "same-origin"),
        // A page's `dns-prefetch` hints are not under CSP in every
        // browser (critique finding 7).
        ("x-dns-prefetch-control", "off"),
    ] {
        headers.insert(
            header::HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
    res.body(answer.body);
}

/// The registry, or the fixed 404 when the plugin system is off.
fn registry_of(depot: &Depot) -> Option<Arc<PluginRegistry>> {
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
#[endpoint(security(("bearer" = [])), status_codes(200, 401, 403, 404, 502, 503))]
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

// ==============================================================================
// Tickets: a page in a browser
// ==============================================================================
//
// A browser navigation carries no bearer token, and a cookie session would
// put an ambient credential on an origin whose CORS admits every origin. So
// an authenticated caller asks for a ticket, and the ticket's URL is the
// credential: for one page (path and query) of one plugin, for five
// minutes, any number of loads within them (a reload works). Each caller
// (the bearer's account) has at most 8 alive, its own oldest giving way to
// a new one, so one caller cannot use up the tickets of everyone else; 64
// in all is the backstop, past which a request is refused until some
// expire.
//
// A ticket is 256 random bits (hex). The store keeps only its SHA-256, and
// a presented ticket is looked up by its own digest, so how long a lookup
// takes says nothing about how close a guess came; and nothing here logs a
// ticket or a ticket's URL.

/// How long a ticket opens its page.
pub const TICKET_LIFETIME: Duration = Duration::from_secs(5 * 60);

/// The most tickets alive at once, all callers together.
pub const MAX_TICKETS: usize = 64;

/// The most tickets one caller has alive; its oldest gives way past it.
pub const MAX_TICKETS_PER_CALLER: usize = 8;

/// The path of a ticket's URL, before the ticket.
pub const TICKET_PREFIX: &str = "/plugin-pages/";

/// The tickets alive, by the SHA-256 of each.
#[derive(Default)]
pub struct Tickets {
    alive: std::sync::Mutex<HashMap<[u8; 32], Ticketed>>,
}

/// What a ticket opens, and until when.
struct Ticketed {
    /// Who asked for it (the bearer's account; empty with auth off).
    owner: String,
    issued: Instant,
    plugin_id: String,
    /// The plugin's subject when the ticket was issued: a ticket does not
    /// open the page of another plugin installed under the id since.
    subject: String,
    path: String,
    query: Option<String>,
    expires: Instant,
}

impl std::fmt::Debug for Tickets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never the digests either.
        f.debug_struct("Tickets").finish_non_exhaustive()
    }
}

fn digest(ticket: &str) -> [u8; 32] {
    use sha2::Digest as _;
    sha2::Sha256::digest(ticket.as_bytes()).into()
}

impl Tickets {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<[u8; 32], Ticketed>> {
        // No invariant spans entries; a poisoned lock is a panic elsewhere.
        match self.alive.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// A fresh ticket for `owner`, for `plugin_id`'s page at `path` and
    /// `query`, alive from `now` for [`TICKET_LIFETIME`]. `owner`'s oldest
    /// gives way when it has [`MAX_TICKETS_PER_CALLER`]; `None` when
    /// [`MAX_TICKETS`] are alive all the same.
    pub fn issue(
        &self,
        owner: &str,
        plugin_id: &str,
        subject: &str,
        path: &str,
        query: Option<&str>,
        now: Instant,
    ) -> Option<String> {
        use argon2::password_hash::rand_core::{OsRng, RngCore};
        let mut alive = self.lock();
        alive.retain(|_, t| t.expires > now);
        let mine: Vec<([u8; 32], Instant)> = alive
            .iter()
            .filter(|(_, t)| t.owner == owner)
            .map(|(k, t)| (*k, t.issued))
            .collect();
        if mine.len() >= MAX_TICKETS_PER_CALLER
            && let Some((oldest, _)) = mine.iter().min_by_key(|(_, issued)| *issued)
        {
            alive.remove(oldest);
        }
        if alive.len() >= MAX_TICKETS {
            return None;
        }
        let mut bytes = [0u8; 32];
        OsRng.fill_bytes(&mut bytes);
        let ticket = hex::encode(bytes);
        alive.insert(
            digest(&ticket),
            Ticketed {
                owner: owner.to_string(),
                issued: now,
                plugin_id: plugin_id.to_string(),
                subject: subject.to_string(),
                path: path.to_string(),
                query: query.map(str::to_string),
                expires: now + TICKET_LIFETIME,
            },
        );
        Some(ticket)
    }

    /// What `presented` opens at `now`: the plugin (its id and subject),
    /// the path and the query it was issued for. `None` for a ticket never
    /// issued or expired.
    pub fn redeem(&self, presented: &str, now: Instant) -> Option<Opened> {
        let mut alive = self.lock();
        alive.retain(|_, t| t.expires > now);
        alive.get(&digest(presented)).map(|t| Opened {
            plugin_id: t.plugin_id.clone(),
            subject: t.subject.clone(),
            path: t.path.clone(),
            query: t.query.clone(),
        })
    }
}

/// What a ticket opens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opened {
    pub plugin_id: String,
    pub subject: String,
    pub path: String,
    pub query: Option<String>,
}

/// What a ticket is asked for: the page's path, with its query if it takes
/// one (`review`, `review?since=2026-11-01`); the plugin's root page when
/// left out.
#[derive(Debug, serde::Deserialize, salvo::oapi::ToSchema)]
pub struct TicketRequest {
    pub path: Option<String>,
}

/// A ticket: the URL that opens the page (no header needed), and for how
/// long.
#[derive(Debug, serde::Serialize, serde::Deserialize, salvo::oapi::ToSchema)]
pub struct TicketReply {
    pub url: String,
    pub expires_in_secs: u64,
}

/// `path` (with its query, if any, and with or without its leading `/`)
/// as a page path and query.
pub fn split_page_path(path: Option<&str>) -> (String, Option<String>) {
    let path = path.unwrap_or_default().trim_start_matches('/');
    match path.split_once('?') {
        Some((p, q)) => (format!("/{p}"), Some(q.to_string())),
        None => (format!("/{path}"), None),
    }
}

/// POST /api/plugins/{namespace}/{name}/pages/tickets -- a ticket for one
/// page of the plugin: `https://<this origin>/plugin-pages/<ticket>`
/// opens it in a browser, with no header, for five minutes. 256 random
/// bits; 8 alive per caller (its oldest gives way), 64 in all (429 past
/// that). Needs the same permission as
/// reading the page.
#[endpoint(security(("bearer" = [])), status_codes(200, 400, 401, 403, 404, 429))]
pub async fn create_ticket(
    namespace: PathParam<String>,
    name: PathParam<String>,
    body: salvo::oapi::extract::JsonBody<TicketRequest>,
    req: &mut Request,
    depot: &mut Depot,
) -> Result<salvo::writing::Json<TicketReply>, salvo::http::StatusError> {
    use salvo::http::StatusError;
    let plugin_id = format!("{}/{}", namespace.into_inner(), name.into_inner());
    let subject = registry_of(depot).and_then(|r| r.plugins().get(&plugin_id).map(|p| p.subject()));
    let Some(subject) = subject else {
        return Err(StatusError::not_found().brief(PAGE_NOT_FOUND.trim_end()));
    };
    let (path, query) = split_page_path(body.into_inner().path.as_deref());
    if page_request(&path, query.as_deref()).is_none() {
        return Err(StatusError::bad_request().brief("the page path is out of bounds"));
    }
    let tickets = depot
        .obtain::<Arc<Tickets>>()
        .map_err(|e| crate::web::internal_error("Internal server error", e))?;
    // Whose ticket: the account `jwt_auth` put in the depot.
    let owner = depot
        .get::<String>("tenant_id")
        .cloned()
        .unwrap_or_default();
    let Some(ticket) = tickets.issue(
        &owner,
        &plugin_id,
        &subject,
        &path,
        query.as_deref(),
        Instant::now(),
    ) else {
        return Err(StatusError::too_many_requests()
            .brief("too many page tickets are alive; try again in five minutes"));
    };
    // The origin the caller reached this server by.
    let origin = req
        .uri()
        .authority()
        .map(|a| a.as_str().to_string())
        .or_else(|| {
            req.headers()
                .get(header::HOST)
                .and_then(|h| h.to_str().ok())
                .map(str::to_string)
        })
        .filter(|a| a.parse::<hyper::http::uri::Authority>().is_ok())
        .ok_or_else(|| StatusError::bad_request().brief("the request names no host"))?;
    Ok(salvo::writing::Json(TicketReply {
        url: format!("https://{origin}{TICKET_PREFIX}{ticket}"),
        expires_in_secs: TICKET_LIFETIME.as_secs(),
    }))
}

/// GET /plugin-pages/{ticket} -- the page a ticket opens, written as the
/// authenticated route writes it; a ticket never issued, expired, or past
/// the plugin's grant is the fixed 404.
#[endpoint(status_codes(200, 404, 502))]
pub async fn ticket_page(ticket: PathParam<String>, depot: &mut Depot, res: &mut Response) {
    let opened = depot
        .obtain::<Arc<Tickets>>()
        .ok()
        .and_then(|t| t.redeem(&ticket.into_inner(), Instant::now()));
    let answer = match (registry_of(depot), opened) {
        // The plugin under the id must still be the one the ticket was
        // issued for (critique finding 5): a reinstall by another
        // publisher does not inherit its tickets.
        (Some(registry), Some(opened))
            if registry
                .plugins()
                .get(&opened.plugin_id)
                .is_some_and(|p| p.subject() == opened.subject) =>
        {
            serve(
                &registry,
                &opened.plugin_id,
                &opened.path,
                opened.query.as_deref(),
            )
            .await
        }
        _ => PageAnswer::not_found(),
    };
    write_answer(res, answer);
}

/// The routes of plugin pages behind the API's authentication (the
/// caller adds `jwt_auth` and `acl_check`). The tickets route first: a
/// `POST` there is not a page.
pub fn authenticated_routes() -> salvo::Router {
    salvo::Router::new()
        .push(
            salvo::Router::with_path("/api/plugins/{namespace}/{name}/pages/tickets")
                .post(create_ticket)
                .options(crate::web::server::preflight),
        )
        .push(
            salvo::Router::with_path("/api/plugins/{namespace}/{name}/pages/{**path}")
                .get(plugin_page)
                .options(crate::web::server::preflight),
        )
}

/// The ticket route, which needs no header: the URL is the credential.
pub fn ticket_route() -> salvo::Router {
    salvo::Router::with_path("/plugin-pages/{ticket}").get(ticket_page)
}
