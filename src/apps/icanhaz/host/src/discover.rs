// SPDX-License-Identifier: AGPL-3.0-only
//! Model discovery (B5): asking a configured inference backend which
//! models its account can use, so the operator can tick them into the
//! backend's `models` instead of typing them.
//!
//! ```text
//! tray "discover" ─▶ discover_models(backend) ─▶ GET <base>/v1/models (Anthropic, paginated)
//!                                              └▶ GET <base>/models    (OpenAI-compatible, one list)
//! ```
//!
//! It stores nothing and changes no setting: the tray shows the list and
//! the operator merges what they tick into the field, which saves as any
//! edit does. Only the operator reaches it (the tray, in process; the
//! command line's `icanhaz capability models` through
//! `icanhaz:nocap/operator`, refused on every connection but the daemon's
//! own socket): it spends nothing, but it uses the backend's key and tells
//! what the account can see, so no page, plugin or application has a
//! route to it.
//!
//! Both providers' shapes were read from their documentation on
//! 2026-11-17: Anthropic's `GET /v1/models` (`data[].id`, `has_more`,
//! `last_id`, the next page by `after_id`, `limit` 1 to 1000; the messages
//! call's `x-api-key` and `anthropic-version`), OpenAI's `GET /models`
//! under its `/v1` base (`{"object": "list", "data": [{"id": …}]}`, one
//! list, `Authorization: Bearer`). The parsing is tolerant: unknown
//! fields are ignored and a missing `has_more` means one page.
//!
//! Called against the real Anthropic endpoint on 2026-11-18 (U2): each
//! model object also carries `display_name` and `"lifecycle": "active" |
//! "deprecated"`. A model keeps its lifecycle ([`Model::lifecycle`]);
//! a deprecated one is listed like any other, and the tray and `--long`
//! say so beside its id. `display_name` is not kept: the id is what a
//! backend's `models` names.

use std::time::Duration;

use serde::Deserialize;

use crate::providers::{ProviderConfig, ProviderKind};

// ==============================================================================
// The bounds
// ==============================================================================

// A backend that stalls, pages for ever, or answers with megabytes must
// cost the operator a line under the field, not a hung form or the
// daemon's memory. Every bound is a constant, each asserted by a test.

/// The whole discovery, every page included.
pub const DEADLINE: Duration = Duration::from_secs(10);
/// Pages followed (Anthropic's), at most.
pub const MAX_PAGES: usize = 5;
/// Model ids kept, at most; the rest are dropped.
pub const MAX_IDS: usize = 500;
/// One page's body, at most.
pub const MAX_PAGE_BYTES: usize = 1024 * 1024;
/// The longest model id shown.
pub const MAX_ID_LEN: usize = 128;
/// Ids asked for per Anthropic page.
const PAGE_LIMIT: usize = 100;

/// Why discovery gave no list, in one line the tray can show.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub enum DiscoverError {
    /// The backend's kind has no models listing (the `echo` loopback).
    NoListing,
    /// No backend of that name is configured (one being added, unsaved).
    NoBackend(String),
    /// Refused (401, 403), and the backend has no key stored: what to do
    /// is to give it one, not to check the key.
    NoKey,
    /// Refused (401, 403) with the backend's key.
    KeyRefused,
    /// The endpoint does not exist there (404).
    NotFound,
    /// Not done within [`DEADLINE`].
    Timeout,
    /// The answer was not a models list, or was too large.
    Malformed(String),
    /// A redirect (any 3xx), not followed: the status and the host only.
    Redirected(u16, String),
    /// Another HTTP status.
    Status(u16),
    /// The request did not reach the backend (refused, DNS, TLS).
    Unreachable(String),
}

/// The most characters of the one line the tray shows (host B 6).
pub const MAX_LINE: usize = 200;

impl std::fmt::Display for DiscoverError {
    /// One line of at most [`MAX_LINE`] characters: a host name or a
    /// transport error can be long, and none of it is the provider's own
    /// text.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let line = self.line();
        match line.char_indices().nth(MAX_LINE - 1) {
            Some((at, _)) => write!(f, "{}…", &line[..at]),
            None => f.write_str(&line),
        }
    }
}

impl DiscoverError {
    fn line(&self) -> String {
        use std::fmt::Write as _;
        let mut out = String::new();
        let f = &mut out;
        let _ = match self {
            Self::NoListing => f.write_str("this kind of backend has no models listing"),
            Self::NoBackend(name) => write!(
                f,
                "there is no inference backend `{}`: save the backend first",
                name.escape_debug()
            ),
            Self::NoKey => f.write_str("this backend has no API key"),
            Self::KeyRefused => f.write_str("the provider refused the key"),
            Self::NotFound => f.write_str("this provider has no models listing"),
            Self::Timeout => write!(f, "no answer within {} s", DEADLINE.as_secs()),
            Self::Malformed(why) => write!(f, "the answer was not a models list ({why})"),
            Self::Redirected(code, host) => write!(
                f,
                "the backend redirected to {host} (HTTP {code}), and icanhaz does not follow redirects: check base_url"
            ),
            Self::Status(code) => write!(f, "the backend answered HTTP {code}"),
            Self::Unreachable(why) => write!(f, "could not reach the backend ({why})"),
        };
        out
    }
}

/// Whether `id` may be shown as a model id: 1 to [`MAX_ID_LEN`] bytes of
/// letters, digits and `.` `_` `-` `:` `/` `@` `+`. Everything a provider
/// names a model with today, and nothing a terminal or a page would
/// interpret (no control characters, spaces, quotes or markup).
pub fn valid_model_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_:/@+".contains(&b))
}

// ==============================================================================
// The call
// ==============================================================================

/// One page as both providers shape it; unknown fields are ignored.
#[derive(Deserialize)]
struct Page {
    data: Vec<Entry>,
    #[serde(default)]
    has_more: bool,
    #[serde(default)]
    last_id: Option<String>,
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    /// Any JSON: a value that is not a string is dropped, not a failed page.
    #[serde(default)]
    lifecycle: Option<serde_json::Value>,
}

/// One model a backend lists.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Model {
    /// What a backend's `models` names it by ([`valid_model_id`]).
    pub id: String,
    /// Where the provider says the model is in its life (Anthropic's
    /// `active`, `deprecated`), as given; none when it says nothing, or
    /// something that is not a string or would not pass as an id (the same
    /// characters and length: it is shown beside the id, in a terminal and
    /// a page alike). Kept, not interpreted, so a value the provider adds
    /// later shows as it is.
    pub lifecycle: Option<String>,
}

impl Model {
    /// Whether the provider marks it deprecated (to be retired): the tray
    /// leaves it unticked and says so; it is still listed and tickable.
    pub fn deprecated(&self) -> bool {
        self.lifecycle.as_deref() == Some("deprecated")
    }
}

/// What is said beside a model's id about its lifecycle (the tray's list,
/// `icanhaz capability models --long`): the value as given, except
/// `active`, the norm, which says nothing. One rule for both.
pub fn lifecycle_note(lifecycle: Option<&str>) -> Option<&str> {
    lifecycle.filter(|l| *l != "active")
}

/// The models `backend`'s account can use, as its provider lists them:
/// valid ids only, each once, at most [`MAX_IDS`], within [`DEADLINE`],
/// each with its lifecycle when the provider gives one.
/// `http` is the daemon's client (the proxy and CA handling every
/// inference call has).
pub async fn discover_models(
    http: &reqwest::Client,
    backend: &ProviderConfig,
) -> Result<Vec<Model>, DiscoverError> {
    if matches!(backend.kind, ProviderKind::Echo) {
        return Err(DiscoverError::NoListing);
    }
    tokio::time::timeout(DEADLINE, list(http, backend))
        .await
        .unwrap_or(Err(DiscoverError::Timeout))
}

async fn list(
    http: &reqwest::Client,
    backend: &ProviderConfig,
) -> Result<Vec<Model>, DiscoverError> {
    let base = backend.base_url.trim_end_matches('/');
    let mut ids: Vec<Model> = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..MAX_PAGES {
        // The same base URL and headers as the backend's own calls:
        // Anthropic's base has no `/v1` (`<base>/v1/messages`), an
        // OpenAI-compatible one does (`<base>/chat/completions`).
        let request = match backend.kind {
            ProviderKind::Anthropic => {
                let mut query = vec![("limit", PAGE_LIMIT.to_string())];
                if let Some(after) = &after {
                    query.push(("after_id", after.clone()));
                }
                http.get(format!("{base}/v1/models"))
                    .query(&query)
                    .header("x-api-key", &backend.api_key)
                    .header("anthropic-version", "2023-06-01")
            }
            ProviderKind::OpenAi => {
                let request = http.get(format!("{base}/models"));
                if backend.api_key.is_empty() {
                    request
                } else {
                    request.bearer_auth(&backend.api_key)
                }
            }
            ProviderKind::Echo => return Err(DiscoverError::NoListing),
        };
        let mut response = request
            .send()
            .await
            .map_err(|e| DiscoverError::Unreachable(e.without_url().to_string()))?;
        match response.status().as_u16() {
            200..=299 => {}
            // Which of the two is the daemon's to say, not the tray's to
            // guess: only here is it known that the backend sent no key.
            401 | 403 if backend.api_key.is_empty() => return Err(DiscoverError::NoKey),
            401 | 403 => return Err(DiscoverError::KeyRefused),
            404 => return Err(DiscoverError::NotFound),
            // Not followed (the daemon's client never does): the key would go
            // along to wherever it points.
            300..=399 => {
                return Err(DiscoverError::Redirected(
                    response.status().as_u16(),
                    crate::providers::redirect_host(&response),
                ))
            }
            code => return Err(DiscoverError::Status(code)),
        }
        // The body, read a chunk at a time and refused past the cap: a
        // declared length is not trusted, and a body without one is read
        // only as far as the cap.
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| DiscoverError::Unreachable(e.without_url().to_string()))?
        {
            if body.len() + chunk.len() > MAX_PAGE_BYTES {
                return Err(DiscoverError::Malformed(format!(
                    "a page over {} KiB",
                    MAX_PAGE_BYTES / 1024
                )));
            }
            body.extend_from_slice(&chunk);
        }
        let page: Page = serde_json::from_slice(&body).map_err(|e| {
            // Where it went wrong, never what the provider wrote there
            // (serde's message quotes the value: a key echoed back, or
            // megabytes of it).
            DiscoverError::Malformed(format!(
                "{} at line {}, column {}",
                match e.classify() {
                    serde_json::error::Category::Data => "unexpected shape",
                    serde_json::error::Category::Eof => "cut short",
                    serde_json::error::Category::Syntax | serde_json::error::Category::Io => {
                        "not JSON"
                    }
                },
                e.line(),
                e.column()
            ))
        })?;
        for entry in page.data {
            if ids.len() >= MAX_IDS {
                return Ok(ids);
            }
            if valid_model_id(&entry.id) && !ids.iter().any(|m| m.id == entry.id) {
                let lifecycle = entry
                    .lifecycle
                    .as_ref()
                    .and_then(serde_json::Value::as_str)
                    .filter(|l| valid_model_id(l))
                    .map(str::to_string);
                ids.push(Model {
                    id: entry.id,
                    lifecycle,
                });
            }
        }
        // OpenAI's list is one page; Anthropic's says whether another
        // follows and from where.
        match (&backend.kind, page.has_more, page.last_id) {
            (ProviderKind::Anthropic, true, Some(last)) => after = Some(last),
            _ => return Ok(ids),
        }
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    /// What the fake answers one request with.
    enum Reply {
        Json(u16, String),
        /// Headers, then nothing: a backend that stalls.
        Stall,
    }

    /// A local fake of a models endpoint: answers each request (its first
    /// line and headers, lowercased) with `reply`, and records them. The
    /// backend's base URL is its address, so no request leaves the machine.
    async fn fake(
        reply: impl Fn(&str) -> Reply + Send + Sync + 'static,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a free port");
        let base = format!("http://{}", listener.local_addr().expect("bound"));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let reply = Arc::new(reply);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let reply = reply.clone();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") {
                        if socket.read(&mut byte).await.unwrap_or(0) == 0 {
                            return;
                        }
                        head.push(byte[0]);
                    }
                    let request = String::from_utf8_lossy(&head).to_ascii_lowercase();
                    log.lock().expect("not poisoned").push(request.clone());
                    match reply(&request) {
                        Reply::Json(status, body) => {
                            let response = format!(
                                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            let _ = socket.write_all(response.as_bytes()).await;
                        }
                        Reply::Stall => {
                            let _ = socket
                                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n")
                                .await;
                            tokio::time::sleep(Duration::from_secs(60)).await;
                        }
                    }
                });
            }
        });
        (base, seen)
    }

    fn backend(kind: ProviderKind, base: &str) -> ProviderConfig {
        ProviderConfig {
            name: "fake".into(),
            kind,
            base_url: base.into(),
            api_key: "stand-in-key".into(),
            models: Vec::new(),
            max_output: 1024,
        }
    }

    /// The ids of a discovery's answer, in its order.
    fn ids_of(got: &[Model]) -> Vec<&str> {
        got.iter().map(|m| m.id.as_str()).collect()
    }

    fn ids(ids: &[&str]) -> String {
        let data: Vec<String> = ids
            .iter()
            .map(|id| format!(r#"{{"id":"{id}","type":"model"}}"#))
            .collect();
        data.join(",")
    }

    #[tokio::test]
    async fn anthropic_pages_by_after_id_with_its_headers() {
        let (base, seen) = fake(|req| {
            if req.contains("after_id=b") {
                Reply::Json(
                    200,
                    format!(
                        r#"{{"data":[{}],"has_more":false,"last_id":"c"}}"#,
                        ids(&["c"])
                    ),
                )
            } else {
                Reply::Json(
                    200,
                    format!(
                        r#"{{"data":[{}],"has_more":true,"first_id":"a","last_id":"b","extra":1}}"#,
                        ids(&["a", "b"])
                    ),
                )
            }
        })
        .await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::Anthropic, &base),
        )
        .await
        .expect("two pages");
        assert_eq!(ids_of(&got), ["a", "b", "c"]);
        let seen = seen.lock().expect("not poisoned");
        assert_eq!(seen.len(), 2);
        assert!(
            seen[0].starts_with("get /v1/models?limit=100 "),
            "{}",
            seen[0]
        );
        assert!(seen[0].contains("x-api-key: stand-in-key"));
        assert!(seen[0].contains("anthropic-version: 2023-06-01"));
    }

    #[tokio::test]
    async fn openai_is_one_list_with_a_bearer_key() {
        let (base, seen) = fake(|_| {
            Reply::Json(
                200,
                format!(
                    r#"{{"object":"list","data":[{}],"has_more":true}}"#,
                    ids(&["gpt-x", "o9"])
                ),
            )
        })
        .await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &format!("{base}/v1")),
        )
        .await
        .expect("one list");
        assert_eq!(ids_of(&got), ["gpt-x", "o9"]);
        let seen = seen.lock().expect("not poisoned");
        assert_eq!(seen.len(), 1, "an OpenAI list is one page whatever it says");
        assert!(seen[0].starts_with("get /v1/models "));
        assert!(seen[0].contains("authorization: bearer stand-in-key"));
    }

    #[tokio::test]
    async fn refusals_and_absences_are_one_line_each() {
        for (status, want) in [
            (401, DiscoverError::KeyRefused),
            (403, DiscoverError::KeyRefused),
            (404, DiscoverError::NotFound),
            (500, DiscoverError::Status(500)),
        ] {
            let (base, _) = fake(move |_| Reply::Json(status, "{}".into())).await;
            let got = discover_models(
                &reqwest::Client::new(),
                &backend(ProviderKind::OpenAi, &base),
            )
            .await;
            assert_eq!(got, Err(want), "HTTP {status}");
        }
        let echo = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::Echo, "http://127.0.0.1:9"),
        )
        .await;
        assert_eq!(echo, Err(DiscoverError::NoListing));
        assert_eq!(
            DiscoverError::NotFound.to_string(),
            "this provider has no models listing"
        );
    }

    #[tokio::test]
    async fn a_stall_ends_at_the_deadline() {
        let (base, _) = fake(|_| Reply::Stall).await;
        let started = std::time::Instant::now();
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await;
        assert_eq!(got, Err(DiscoverError::Timeout));
        let took = started.elapsed();
        assert!(
            // Ends at the deadline, not long after (critique of B 7).
            took >= DEADLINE && took < DEADLINE + Duration::from_secs(3),
            "{took:?}"
        );
    }

    #[tokio::test]
    async fn a_body_past_the_cap_is_refused() {
        let five_mib = format!(r#"{{"data":[{{"id":"{}"}}]}}"#, "m".repeat(5 * 1024 * 1024));
        let (base, _) = fake(move |_| Reply::Json(200, five_mib.clone())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await;
        assert!(
            matches!(got, Err(DiscoverError::Malformed(ref why)) if why.contains("1024 KiB")),
            "{got:?}"
        );
    }

    /// Critique of B 7: just past the cap (1.5 MiB against 1 MiB) is
    /// refused too, not only a body five times it.
    #[tokio::test]
    async fn a_body_just_past_the_cap_is_refused() {
        let over = format!(
            r#"{{"data":[{{"id":"{}"}}]}}"#,
            "m".repeat(MAX_PAGE_BYTES / 2 * 3)
        );
        let (base, _) = fake(move |_| Reply::Json(200, over.clone())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await;
        assert!(
            matches!(got, Err(DiscoverError::Malformed(ref why)) if why.contains("1024 KiB")),
            "{got:?}"
        );
    }

    #[tokio::test]
    async fn ids_are_capped_validated_and_pages_bounded() {
        // 10,000 ids in one list: the first 500 are kept.
        let many: Vec<String> = (0..10_000).map(|i| format!("m-{i}")).collect();
        let refs: Vec<&str> = many.iter().map(String::as_str).collect();
        let body = format!(r#"{{"object":"list","data":[{}]}}"#, ids(&refs));
        let (base, _) = fake(move |_| Reply::Json(200, body.clone())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await
        .expect("a list");
        assert_eq!(got.len(), MAX_IDS);
        assert_eq!(got[0].id, "m-0");

        // Hostile ids: control characters, markup, spaces, too long, and a
        // repeat; only the plain ones are shown.
        let long = "x".repeat(MAX_ID_LEN + 1);
        let hostile = format!(
            r#"{{"data":[{{"id":"ok-1"}},{{"id":"bad\u001b[31m"}},{{"id":"<img src=x>"}},{{"id":"a b"}},{{"id":"{long}"}},{{"id":"ok-1"}},{{"id":"claude-x@2026"}}]}}"#
        );
        let (base, _) = fake(move |_| Reply::Json(200, hostile.clone())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await
        .expect("a list");
        assert_eq!(ids_of(&got), ["ok-1", "claude-x@2026"]);

        // A backend that always has more: at most MAX_PAGES requests.
        let (base, seen) = fake(|_| {
            Reply::Json(
                200,
                r#"{"data":[{"id":"p"}],"has_more":true,"last_id":"p"}"#.into(),
            )
        })
        .await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::Anthropic, &base),
        )
        .await
        .expect("bounded pages");
        assert_eq!(ids_of(&got), ["p"]);
        assert_eq!(seen.lock().expect("not poisoned").len(), MAX_PAGES);
    }

    /// Who may call it: the operator only. The tray calls it in process;
    /// on the wire only `icanhaz:nocap/operator` names it, whose every
    /// function is refused to a page, a peer, an application and a
    /// loopback caller (`operator::discovery_tests` in the broker).
    #[test]
    fn only_the_operator_interface_reaches_discovery() {
        let wit = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../wit");
        for entry in std::fs::read_dir(&wit).expect("the daemon's WIT") {
            let path = entry.expect("a WIT entry").path();
            if path.extension().is_some_and(|e| e == "wit") {
                let text = std::fs::read_to_string(&path).expect("readable WIT");
                let operator = path.file_name().is_some_and(|n| n == "operator.wit");
                assert_eq!(
                    text.contains("discover-models"),
                    operator,
                    "{} and discovery",
                    path.display()
                );
            }
        }
    }

    #[tokio::test]
    async fn a_malformed_answer_is_said() {
        let (base, _) = fake(|_| Reply::Json(200, r#"{"models":["a"]}"#.into())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await;
        assert!(matches!(got, Err(DiscoverError::Malformed(_))), "{got:?}");
    }

    /// Host B 6: the line is cut at 200 characters, whatever it holds.
    #[test]
    fn the_line_is_at_most_two_hundred_characters() {
        let long = DiscoverError::Unreachable("x".repeat(5_000)).to_string();
        assert_eq!(long.chars().count(), MAX_LINE);
        assert!(long.ends_with('…'));
        assert_eq!(DiscoverError::Timeout.to_string(), "no answer within 10 s");
    }

    /// Critique of B 6: the one line never carries the provider's own
    /// strings (a key it echoes back, a 900 KB value): at most where in
    /// the JSON it went wrong, in 80 characters.
    #[tokio::test]
    async fn a_malformed_answer_never_repeats_the_provider() {
        let echoed = format!(r#"{{"data":"sk-echoed-key-{}"}}"#, "x".repeat(900_000));
        let (base, _) = fake(move |_| Reply::Json(200, echoed.clone())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::OpenAi, &base),
        )
        .await;
        let line = got.expect_err("not a list").to_string();
        assert!(
            !line.contains("sk-echoed"),
            "{}",
            &line[..line.len().min(200)]
        );
        assert!(
            line.chars().count() <= MAX_LINE,
            "{} characters",
            line.chars().count()
        );
    }

    /// U2: a page in the shape Anthropic's `GET /v1/models` answers with on
    /// 2026-11-18 (ids as the real list had them; `display_name`,
    /// `created_at` and `lifecycle` on every object, one of the fifteen
    /// deprecated). Each model keeps the lifecycle its provider gave,
    /// listed like any other; an unknown value is kept as given when it
    /// passes the id check, and dropped (none) when it does not, or is not
    /// a string; a model without one has none.
    #[tokio::test]
    async fn each_model_keeps_the_lifecycle_its_provider_gives() {
        let page = r#"{"data":[
            {"type":"model","id":"claude-opus-4-6","display_name":"Claude Opus 4.6","created_at":"2026-02-05T00:00:00Z","lifecycle":"active"},
            {"type":"model","id":"claude-sonnet-4-5-20250929","display_name":"Claude Sonnet 4.5","created_at":"2025-09-29T00:00:00Z","lifecycle":"deprecated"},
            {"type":"model","id":"claude-next","display_name":"Claude Next","created_at":"2026-11-01T00:00:00Z","lifecycle":"preview"},
            {"type":"model","id":"claude-odd","lifecycle":"<b>gone</b>"},
            {"type":"model","id":"claude-number","lifecycle":3},
            {"type":"model","id":"claude-plain"}
        ],"has_more":false,"first_id":"claude-opus-4-6","last_id":"claude-plain"}"#;
        let (base, _) = fake(move |_| Reply::Json(200, page.into())).await;
        let got = discover_models(
            &reqwest::Client::new(),
            &backend(ProviderKind::Anthropic, &base),
        )
        .await
        .expect("one page");
        let lifecycle: Vec<(&str, Option<&str>)> = got
            .iter()
            .map(|m| (m.id.as_str(), m.lifecycle.as_deref()))
            .collect();
        assert_eq!(
            lifecycle,
            [
                ("claude-opus-4-6", Some("active")),
                ("claude-sonnet-4-5-20250929", Some("deprecated")),
                ("claude-next", Some("preview")),
                ("claude-odd", None),
                ("claude-number", None),
                ("claude-plain", None),
            ]
        );
        assert!(got[1].deprecated());
        assert!(!got[0].deprecated() && !got[2].deprecated());
        let notes: Vec<Option<&str>> = got
            .iter()
            .map(|m| lifecycle_note(m.lifecycle.as_deref()))
            .collect();
        assert_eq!(
            notes,
            [None, Some("deprecated"), Some("preview"), None, None, None]
        );
    }

    /// U2 (m93 H10): a 401 or 403 reads by whether the backend has a key
    /// stored: none is "this backend has no API key", one the provider
    /// refused is "the provider refused the key" (both providers).
    #[tokio::test]
    async fn a_refusal_says_whether_a_key_was_stored() {
        for kind in [ProviderKind::Anthropic, ProviderKind::OpenAi] {
            for status in [401, 403] {
                let (base, _) = fake(move |_| Reply::Json(status, "{}".into())).await;
                let mut keyless = backend(kind, &base);
                keyless.api_key = String::new();
                let got = discover_models(&reqwest::Client::new(), &keyless).await;
                assert_eq!(got, Err(DiscoverError::NoKey), "{kind:?} {status}");
                let got = discover_models(&reqwest::Client::new(), &backend(kind, &base)).await;
                assert_eq!(got, Err(DiscoverError::KeyRefused), "{kind:?} {status}");
            }
        }
        assert_eq!(
            DiscoverError::NoKey.to_string(),
            "this backend has no API key"
        );
        assert_eq!(
            DiscoverError::KeyRefused.to_string(),
            "the provider refused the key"
        );
        assert_eq!(
            DiscoverError::NoBackend("work".into()).to_string(),
            "there is no inference backend `work`: save the backend first"
        );
    }
}
