// SPDX-License-Identifier: AGPL-3.0-only
//! The component: WIT bindings, the manifest, and the two events.
//!
//! Everything that decides something is in [`crate::filter`],
//! [`crate::store`] and [`crate::review`], tested natively; this is the I/O
//! around them. Every path out of here hands the response on: an error in
//! locating, annotating, storing or re-encoding passes the original body
//! through and is logged once per kind per event.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use wit_bindgen::StreamResult;

use crate::feed::{Feed, Item, MAX_BODY_BYTES};
use crate::filter::{
    ANNOTATOR_BUDGET, Ask, Input, MAX_ASK, REVIEW_PATH, Settings, apply, ask_for, content_scope,
    distinct_items, log_line, request_scope, storage_scope, surface_of,
};
use crate::store::{
    self, Decision, Label, REMOVALS_KEY, RUBRIC_KEY, Verdict, decision_key, valid_rubric,
};
use crate::{review, text};

wit_bindgen::generate!({
    world: "witmproxy:plugin/plugin",
    path: "../../apps/witmproxy/wit",
    generate_all
});

use self::ezco::ezcap::types::{CapabilityError, Scope};

use exports::witmproxy::plugin::witm_plugin::{
    ActualInput, Capability, CapabilityProvider, ConfigureError, Guest, GuestPlugin, InputSchema,
    InputType, Plugin as PluginResource, PluginError, PluginManifest, UserInput,
};
use wasi::http::types::{Fields, Method, Request, Response, Scheme};
use witmproxy::plugin::capabilities::{
    AnnotationField, AnnotationItem, AnnotationOutcome, AnnotationStatus, AnnotationVerdict,
    CapabilityKind, Content, ContextualResponse, Event, EventKind, LocalStorageClient, Logger,
    RequestContext, ServiceError,
};

const PUBLIC_KEY_BYTES: &[u8] = include_bytes!("../key.public");

/// `connect`'s `when`: the proxy intercepts a connection only when some
/// plugin's `connect` scope matches it, so without this no request or
/// content event for YouTube would ever reach the plugin.
const CONNECT_SCOPE: &str =
    "connect.host() == 'www.youtube.com' || connect.host() == 'm.youtube.com'";

struct Component;

fn scope(when: &str, allow: &str) -> Scope {
    Scope {
        when: when.to_string(),
        allow: allow.to_string(),
    }
}

impl Guest for Component {
    type Plugin = Instance;

    async fn manifest() -> PluginManifest {
        let capabilities = vec![
            Capability {
                kind: CapabilityKind::HandleEvent(EventKind::Connect),
                scope: scope(CONNECT_SCOPE, "true"),
            },
            Capability {
                kind: CapabilityKind::HandleEvent(EventKind::InboundContent),
                scope: scope(&content_scope(), "true"),
            },
            Capability {
                kind: CapabilityKind::HandleEvent(EventKind::Request),
                scope: scope(&request_scope(), "true"),
            },
            // Its `allow` is the budget of the inference grant witmproxy
            // asks for on the plugin's behalf (the plugin asks for no
            // model of its own).
            Capability {
                kind: CapabilityKind::Annotator,
                scope: scope("true", ANNOTATOR_BUDGET),
            },
            Capability {
                kind: CapabilityKind::LocalStorage,
                scope: scope("true", &storage_scope()),
            },
            Capability {
                kind: CapabilityKind::Clock,
                scope: scope("true", "true"),
            },
            Capability {
                kind: CapabilityKind::Logger,
                scope: scope("true", "true"),
            },
        ];
        let configuration = vec![
            InputSchema {
                name: "mode".to_string(),
                input_type: InputType::Select(vec!["remove".to_string(), "mark".to_string()]),
                optional: true,
                default: Some(ActualInput::Select("remove".to_string())),
                description: Some(
                    "remove: items your rubric judges not worth it are taken out of the feed. \
                     mark: they stay, their titles prefixed with the labels that judged them (a dry run)."
                        .to_string(),
                ),
            },
            InputSchema {
                name: "deadline-ms".to_string(),
                input_type: InputType::Number,
                optional: true,
                default: Some(ActualInput::Number(f64::from(
                    crate::filter::DEFAULT_DEADLINE_MS,
                ))),
                description: Some(format!(
                    "How long a page waits for annotations it does not have yet, in milliseconds \
                     (0 to {}). What is not ready by then is shown unfiltered and decided in the \
                     background for the next load.",
                    crate::filter::MAX_DEADLINE_MS
                )),
            },
        ];
        PluginManifest {
            name: "ytfilter".to_string(),
            namespace: "ezco".to_string(),
            author: "Theodore Brockman".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            description: env!("CARGO_PKG_DESCRIPTION").to_string(),
            license: env!("CARGO_PKG_LICENSE").to_string(),
            url: "https://witmproxy.rs".to_string(),
            publickey: PUBLIC_KEY_BYTES.to_vec(),
            capabilities,
            metadata: vec![],
            configuration,
        }
    }
}

struct Instance {
    settings: Settings,
}

impl GuestPlugin for Instance {
    async fn create(config: Vec<UserInput>) -> Result<PluginResource, ConfigureError> {
        let inputs: Vec<(String, Input)> = config
            .into_iter()
            .filter_map(|input| {
                let value = match input.value {
                    ActualInput::Str(s) | ActualInput::Select(s) => Input::Text(s),
                    ActualInput::Number(n) => Input::Number(n),
                    _ => return None,
                };
                Some((input.name, value))
            })
            .collect();
        let settings = Settings::from_inputs(&inputs).map_err(ConfigureError::Other)?;
        Ok(PluginResource::new(Instance { settings }))
    }

    async fn handle(
        &self,
        ev: Event,
        cap: CapabilityProvider,
    ) -> Result<Option<Event>, PluginError> {
        let log = Log::new(cap.logger().await);
        let out = match ev {
            Event::Request(req) => self.on_request(req, &cap).await,
            Event::InboundContent(content) => self.on_content(content, &cap, &log).await,
            other => other,
        };
        Ok(Some(out))
    }
}

// ==============================================================================
// Logging, once per kind
// ==============================================================================

/// The event's logger. A failure is logged once per kind per event, so a
/// feed of forty items whose storage is refused says so once, not forty
/// times. Without a logger grant nothing is said, and nothing else changes.
struct Log {
    logger: Option<Logger>,
    said: RefCell<HashSet<&'static str>>,
}

impl Log {
    fn new(logger: Option<Logger>) -> Log {
        Log {
            logger,
            said: RefCell::new(HashSet::new()),
        }
    }

    async fn info(&self, message: String) {
        if let Some(logger) = &self.logger {
            // A refused log line is not a reason to lose the page.
            let _ = logger.info(format!("[ytfilter] {message}")).await;
        }
    }

    async fn debug(&self, message: String) {
        if let Some(logger) = &self.logger {
            let _ = logger.debug(format!("[ytfilter] {message}")).await;
        }
    }

    async fn once(&self, kind: &'static str, message: String) {
        if !self.said.borrow_mut().insert(kind) {
            return;
        }
        if let Some(logger) = &self.logger {
            let _ = logger.warn(format!("[ytfilter] {kind}: {message}")).await;
        }
    }
}

fn capability_error(e: &CapabilityError) -> String {
    match e {
        CapabilityError::Denied(sentence) => format!("denied: {}", text::for_log(sentence, 200)),
        CapabilityError::Unavailable => "unavailable".to_string(),
    }
}

fn service_error(e: &ServiceError) -> String {
    match e {
        ServiceError::Capability(c) => capability_error(c),
        ServiceError::Unreachable(why) => format!("unreachable: {}", text::for_log(why, 200)),
        ServiceError::Failed(why) => format!("failed: {}", text::for_log(why, 200)),
    }
}

// ==============================================================================
// The feed: buffer, decide, rewrite
// ==============================================================================

impl Instance {
    async fn on_content(&self, content: Content, cap: &CapabilityProvider, log: &Log) -> Event {
        let ctx = content.request_context().await;
        let content_type = content.content_type().await;
        let surface = surface_of(&ctx.path);
        let (mut stream, content) = Content::consume_body(content).await;

        // Buffer the body, up to the feed layer's cap. A larger body is not
        // ours to parse: what was read goes out first, then the rest as it
        // comes.
        let mut body: Vec<u8> = Vec::new();
        let mut over_cap = false;
        loop {
            let (status, chunk) = stream.read(Vec::with_capacity(64 * 1024)).await;
            match status {
                StreamResult::Complete(n) => {
                    body.extend_from_slice(chunk.get(..n).unwrap_or_default());
                    if body.len() > MAX_BODY_BYTES {
                        over_cap = true;
                        break;
                    }
                }
                StreamResult::Dropped | StreamResult::Cancelled => break,
            }
        }
        if over_cap {
            log.debug(format!(
                "a {surface} response over {MAX_BODY_BYTES} bytes passed through"
            ))
            .await;
            content.set_body(relay(body, Some(stream))).await;
            return Event::InboundContent(content);
        }
        drop(stream);

        let out = self.filter(&content_type, surface, body, cap, log).await;
        content.set_body(relay(out, None)).await;
        Event::InboundContent(content)
    }

    /// The body to send for `body`: rewritten when an item went, else the
    /// original bytes.
    async fn filter(
        &self,
        content_type: &str,
        surface: &'static str,
        body: Vec<u8>,
        cap: &CapabilityProvider,
        log: &Log,
    ) -> Vec<u8> {
        let mut feed = match Feed::parse(content_type, &body) {
            Ok(Some(feed)) => feed,
            Ok(None) => return body,
            Err(e) => {
                log.once(
                    "locate",
                    format!("the {surface} feed could not be read ({e}); passed through"),
                )
                .await;
                return body;
            }
        };
        if feed.items().is_empty() {
            return body;
        }
        let wanted: Vec<Item> = distinct_items(feed.items()).into_iter().cloned().collect();
        let storage = cap.local_storage().await;

        // 1. What is already decided, under the rubric last seen.
        let rubric = match &storage {
            Some(s) => get(s, RUBRIC_KEY, log)
                .await
                .and_then(|b| String::from_utf8(b).ok())
                .filter(|v| valid_rubric(v)),
            None => None,
        };
        let mut decisions: HashMap<String, Decision> = HashMap::new();
        if let (Some(s), Some(rubric)) = (&storage, &rubric) {
            for item in &wanted {
                let Some(key) = decision_key(rubric, &item.id) else {
                    continue;
                };
                if let Some(decision) = get(s, &key, log).await.and_then(|b| Decision::decode(&b)) {
                    decisions.insert(item.id.clone(), decision);
                }
            }
        }
        let stored = decisions.len();

        // 2. The rest, in one call, within the deadline.
        let misses: Vec<&Item> = wanted
            .iter()
            .filter(|item| !decisions.contains_key(&item.id))
            .take(MAX_ASK)
            .collect();
        let mut kept: HashMap<&'static str, usize> = HashMap::new();
        if !misses.is_empty() {
            match cap.annotator().await {
                None => {
                    log.once(
                        "annotator",
                        "no annotator is granted; passed through".to_string(),
                    )
                    .await;
                }
                Some(annotator) => {
                    let items: Vec<AnnotationItem> = misses
                        .iter()
                        .map(|item| annotation_item(ask_for(item, surface)))
                        .collect();
                    match annotator.annotate(items, self.settings.deadline_ms).await {
                        Err(e) => {
                            log.once(
                                "annotate",
                                format!(
                                    "{}; {} items passed through",
                                    service_error(&e),
                                    misses.len()
                                ),
                            )
                            .await;
                        }
                        Ok(outcomes) => {
                            if outcomes.len() != misses.len() {
                                log.once(
                                    "annotate",
                                    format!(
                                        "{} outcomes for {} items; the unmatched passed through",
                                        outcomes.len(),
                                        misses.len()
                                    ),
                                )
                                .await;
                            }
                            let mut seen_rubric: Option<String> = None;
                            for (item, outcome) in misses.iter().zip(outcomes) {
                                match remember(outcome) {
                                    Remembered::Decided(version, decision) => {
                                        if let (Some(s), Some(key)) =
                                            (&storage, decision_key(&version, &item.id))
                                        {
                                            set(s, &key, decision.encode(), log).await;
                                        }
                                        if valid_rubric(&version) {
                                            seen_rubric = Some(version);
                                        }
                                        decisions.insert(item.id.clone(), decision);
                                    }
                                    Remembered::Kept(status, detail) => {
                                        *kept.entry(status).or_default() += 1;
                                        if let Some(detail) = detail {
                                            log.once(status, text::for_log(&detail, 200)).await;
                                        }
                                    }
                                }
                            }
                            // A fresh answer names the rubric in force: from
                            // the next response on, decisions of any other
                            // are misses.
                            if let (Some(s), Some(version)) = (&storage, seen_rubric)
                                && rubric.as_deref() != Some(version.as_str())
                            {
                                set(s, RUBRIC_KEY, version.into_bytes(), log).await;
                            }
                        }
                    }
                }
            }
        }
        log.debug(format!(
            "{surface}: {} items, {stored} decided from storage, {} asked, kept undecided: {kept:?}",
            wanted.len(),
            misses.len()
        ))
        .await;

        // 3. Act on the verdicts, say what went, and keep it for review.
        let now = match cap.clock().await {
            Some(clock) => clock.now_seconds().await.unwrap_or_default(),
            None => 0,
        };
        let applied = apply(&mut feed, &decisions, self.settings.mode, surface, now);
        for removal in &applied.removals {
            log.info(log_line(removal)).await;
        }
        if !applied.removals.is_empty()
            && let Some(s) = &storage
        {
            let mut list = get(s, REMOVALS_KEY, log)
                .await
                .map(|b| store::decode_removals(&b))
                .unwrap_or_default();
            store::push_removals(&mut list, applied.removals);
            set(s, REMOVALS_KEY, store::encode_removals(&list), log).await;
        }
        if !applied.changed {
            return body;
        }
        // `encode` cannot fail (it writes a tree it parsed); a payload that
        // does not read back is still caught, rather than sent broken.
        let out = feed.encode();
        match Feed::parse(content_type, &out) {
            Ok(Some(_)) => out,
            _ => {
                log.once(
                    "encode",
                    format!("the rewritten {surface} feed did not read back; passed through"),
                )
                .await;
                body
            }
        }
    }

    // ==========================================================================
    // The review page
    // ==========================================================================

    async fn on_request(&self, req: Request, cap: &CapabilityProvider) -> Event {
        let path_with_query = req.get_path_with_query().unwrap_or_default();
        let path = path_with_query
            .split_once('?')
            .map_or(path_with_query.as_str(), |(p, _)| p);
        // The scope names only this path; a user-edited scope must not make
        // the plugin answer for anything else.
        let is_get = matches!(req.get_method(), Method::Get | Method::Head);
        if path != REVIEW_PATH || !is_get {
            return Event::Request(req);
        }
        let log = Log::new(None);
        let removals = match cap.local_storage().await {
            Some(s) => get(&s, REMOVALS_KEY, &log)
                .await
                .map(|b| store::decode_removals(&b))
                .unwrap_or_default(),
            None => Vec::new(),
        };
        let now = match cap.clock().await {
            Some(clock) => clock.now_seconds().await.unwrap_or_default(),
            None => 0,
        };
        let page = review::page(&removals, now);
        let request = request_context(&req, path);
        Event::Response(ContextualResponse {
            response: html_response(page),
            request,
        })
    }
}

/// What one outcome leaves: a decision to remember (under its rubric
/// version), or a reason the item was kept.
enum Remembered {
    Decided(String, Decision),
    /// The status, and the outcome's detail when it has one.
    Kept(&'static str, Option<String>),
}

fn remember(outcome: AnnotationOutcome) -> Remembered {
    let status = match outcome.status {
        AnnotationStatus::Annotated => None,
        AnnotationStatus::Pending => Some("pending"),
        AnnotationStatus::Denied => Some("denied"),
        AnnotationStatus::Failed => Some("failed"),
        AnnotationStatus::Unavailable => Some("unavailable"),
    };
    if let Some(status) = status {
        // Pending is the deadline doing its job: not worth a warning.
        let detail = outcome.detail.filter(|_| status != "pending");
        return Remembered::Kept(status, detail);
    }
    let Some(annotation) = outcome.annotation else {
        return Remembered::Kept("failed", Some("annotated without an annotation".into()));
    };
    let verdict = match outcome.verdict {
        Some(AnnotationVerdict::NotWorthIt) => Verdict::NotWorthIt,
        Some(AnnotationVerdict::WorthIt) => Verdict::WorthIt,
        Some(AnnotationVerdict::Undecided) | None => Verdict::Undecided,
    };
    let labels = annotation
        .labels
        .into_iter()
        .map(|l| Label {
            name: l.name,
            score: l.score,
        })
        .collect();
    Remembered::Decided(
        annotation.producer.rubric,
        Decision::new(verdict, labels, &annotation.reason),
    )
}

fn annotation_item(ask: Ask) -> AnnotationItem {
    let fields = |pairs: Vec<(&'static str, String)>| {
        pairs
            .into_iter()
            .map(|(name, value)| AnnotationField {
                name: name.to_string(),
                value,
            })
            .collect()
    };
    AnnotationItem {
        subject: ask.subject,
        medium: ask.medium.to_string(),
        metadata: fields(ask.metadata),
        context: fields(ask.context),
        parts: vec![],
    }
}

// ==============================================================================
// Storage, failing open
// ==============================================================================

async fn get(storage: &LocalStorageClient, key: &str, log: &Log) -> Option<Vec<u8>> {
    match storage.get(key.to_string()).await {
        Ok(value) => value,
        Err(e) => {
            log.once(
                "storage",
                format!("a read was refused: {}", capability_error(&e)),
            )
            .await;
            None
        }
    }
}

async fn set(storage: &LocalStorageClient, key: &str, value: Vec<u8>, log: &Log) {
    if let Err(e) = storage.set(key.to_string(), value).await {
        // Over the quota, or narrowed at the tray: the plugin forgets, and
        // icanhaz's own store answers the next time.
        log.once(
            "storage",
            format!("a write was refused: {}", capability_error(&e)),
        )
        .await;
    }
}

// ==============================================================================
// Bodies and responses
// ==============================================================================

/// A stream carrying `bytes`, then whatever `rest` still holds.
fn relay(
    bytes: Vec<u8>,
    rest: Option<wit_bindgen::StreamReader<u8>>,
) -> wit_bindgen::StreamReader<u8> {
    let (mut tx, rx) = wit_stream::new();
    wit_bindgen::spawn_local(async move {
        if !write_all(&mut tx, bytes).await {
            return;
        }
        let Some(mut rest) = rest else {
            return;
        };
        loop {
            let (status, chunk) = rest.read(Vec::with_capacity(64 * 1024)).await;
            match status {
                StreamResult::Complete(n) => {
                    let chunk = chunk.get(..n).unwrap_or_default().to_vec();
                    if !write_all(&mut tx, chunk).await {
                        return;
                    }
                }
                StreamResult::Dropped | StreamResult::Cancelled => return,
            }
        }
    });
    rx
}

/// `false` when the reader has gone away.
async fn write_all(tx: &mut wit_bindgen::StreamWriter<u8>, bytes: Vec<u8>) -> bool {
    let mut remaining = bytes;
    while !remaining.is_empty() {
        let before = remaining.len();
        remaining = tx.write_all(remaining).await;
        if remaining.len() == before {
            return false;
        }
    }
    true
}

fn html_response(page: String) -> Response {
    let body = page.into_bytes();
    let headers = Fields::new();
    for (name, value) in [
        ("content-type", "text/html; charset=utf-8".to_string()),
        ("content-length", body.len().to_string()),
        ("cache-control", "no-store".to_string()),
        ("x-content-type-options", "nosniff".to_string()),
        ("content-security-policy", review::CSP.to_string()),
        ("referrer-policy", "no-referrer".to_string()),
    ] {
        let _ = headers.set(name, &[value.into_bytes()]);
    }
    let (_trailers_tx, trailers_rx) = wit_future::new(|| Ok(None));
    let (response, _done) = Response::new(headers, Some(relay(body, None)), trailers_rx);
    let _ = response.set_status_code(200);
    response
}

/// The request's context, for the response the plugin answers with. The
/// query is left out: the review page takes none.
fn request_context(req: &Request, path: &str) -> RequestContext {
    let method = match req.get_method() {
        Method::Head => "HEAD",
        _ => "GET",
    };
    let scheme = match req.get_scheme() {
        Some(Scheme::Http) => "http".to_string(),
        Some(Scheme::Https) | None => "https".to_string(),
        Some(Scheme::Other(s)) => s,
    };
    let mut headers: Vec<(String, Vec<String>)> = Vec::new();
    for (name, value) in req.get_headers().copy_all() {
        let name = name.to_ascii_lowercase();
        let value = String::from_utf8_lossy(&value).into_owned();
        match headers.iter_mut().find(|(n, _)| *n == name) {
            Some((_, values)) => values.push(value),
            None => headers.push((name, vec![value])),
        }
    }
    RequestContext {
        scheme,
        host: req.get_authority().unwrap_or_default(),
        path: path.to_string(),
        query: vec![],
        method: method.to_string(),
        headers,
    }
}

export!(Component);
