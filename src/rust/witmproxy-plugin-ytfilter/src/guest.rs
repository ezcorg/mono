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
    ANNOTATOR_BUDGET, Answer, Ask, Call, Input, Kept, Off, Outcome, Settings, annotate_wait, apply,
    ask_for, asks_that_fit, content_scope, distinct_items, is_slow, log_line, match_answers, off,
    pending_streak, relay_unparsed, request_scope, requested_by_user, serves_review, storage_scope,
    surface_of,
};
use crate::store::{
    self, ASKS_KEY, Asks, Decision, Label, REMOVALS_KEY, RUBRIC_KEY, SLOW_KEY, Verdict,
    decision_key, valid_rubric,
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
    CapabilityKind, ClockClient, Content, ContextualResponse, Event, EventKind, LocalStorageClient,
    Logger, RequestContext, ServiceError,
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
                name: "log-removals".to_string(),
                input_type: InputType::Select(vec![
                    "ids".to_string(),
                    "full".to_string(),
                    "off".to_string(),
                ]),
                optional: true,
                default: Some(ActualInput::Select("ids".to_string())),
                description: Some(
                    "What the log says of a removal. ids: the video's id, the labels and the surface. \
                     full: also its title and the annotator's reason. off: nothing."
                        .to_string(),
                ),
            },
            InputSchema {
                name: "fresh-asks-per-minute".to_string(),
                input_type: InputType::Number,
                optional: true,
                default: Some(ActualInput::Number(f64::from(
                    crate::filter::DEFAULT_FRESH_PER_MINUTE,
                ))),
                description: Some(format!(
                    "At most this many videos not seen before are sent to the annotator a minute \
                     (0 to {}); past it they are shown unfiltered. Bounds what a page looping \
                     requests at YouTube could spend.",
                    crate::filter::MAX_FRESH_PER_MINUTE
                )),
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
        let timer = Timer::start(&cap).await;
        let out = match ev {
            Event::Request(req) => self.on_request(req, &cap).await,
            Event::InboundContent(content) => self.on_content(content, &cap, &log, &timer).await,
            other => other,
        };
        Ok(Some(out))
    }
}

// ==============================================================================
// The event's time
// ==============================================================================

/// The event's clock, from the start of `handle`: witmproxy's ten seconds
/// bound `handle`, and so whatever of the body's download happens before
/// it returns (host review m73, finding 2; the relay after it is bounded
/// by the body's progress instead). Without a clock grant nothing has
/// elapsed, as far as the plugin can tell.
struct Timer {
    clock: Option<ClockClient>,
    started: u64,
}

impl Timer {
    async fn start(cap: &CapabilityProvider) -> Timer {
        let clock = cap.clock().await;
        let started = match &clock {
            Some(c) => c.now_millis().await.unwrap_or_default(),
            None => 0,
        };
        Timer { clock, started }
    }

    async fn elapsed_ms(&self) -> u64 {
        match &self.clock {
            Some(c) => c
                .now_millis()
                .await
                .unwrap_or_default()
                .saturating_sub(self.started),
            None => 0,
        }
    }

    async fn now_seconds(&self) -> u64 {
        match &self.clock {
            Some(c) => c.now_seconds().await.unwrap_or_default(),
            None => 0,
        }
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
    async fn on_content(
        &self,
        content: Content,
        cap: &CapabilityProvider,
        log: &Log,
        timer: &Timer,
    ) -> Event {
        let ctx = content.request_context().await;
        // Who asked (host review m73, finding 1): a response to a request
        // another site made (a cross-site `fetch`, `<img>`, `<iframe>`), or
        // one that does not say, is not ours to spend the user's budget
        // on. Not read, not asked about, nothing stored. The scope says the
        // same; it can be widened at the tray, so it is checked here too.
        let header = |name: &str| {
            ctx.headers
                .iter()
                .find(|(n, _)| n.eq_ignore_ascii_case(name))
                .and_then(|(_, values)| values.first().cloned())
        };
        if !requested_by_user(header) {
            return Event::InboundContent(content);
        }
        let content_type = content.content_type().await;
        let surface = surface_of(&ctx.path);
        let (mut stream, content) = Content::consume_body(content).await;

        // Buffer the body, up to the feed layer's cap and for at most
        // `BUFFER_CUTOFF_MS` of the event. A larger or slower body is not
        // ours to parse: what was read goes out first, then the rest as it
        // comes. (A body that stalls between two chunks is only noticed at
        // the next: the guest has no timer to race the read with.)
        let mut body: Vec<u8> = Vec::new();
        let mut cut = None;
        loop {
            let (status, chunk) = stream.read(Vec::with_capacity(64 * 1024)).await;
            match status {
                StreamResult::Complete(n) => {
                    body.extend_from_slice(chunk.get(..n).unwrap_or_default());
                    if body.len() > MAX_BODY_BYTES {
                        cut = Some(format!("over {MAX_BODY_BYTES} bytes"));
                        break;
                    }
                    let elapsed = timer.elapsed_ms().await;
                    if relay_unparsed(elapsed) {
                        cut = Some(format!("still arriving after {elapsed} ms"));
                        break;
                    }
                }
                StreamResult::Dropped | StreamResult::Cancelled => break,
            }
        }
        if let Some(why) = cut {
            log.debug(format!("a {surface} response {why} passed through unread"))
                .await;
            content.set_body(relay(body, Some(stream))).await;
            return Event::InboundContent(content);
        }
        drop(stream);

        let out = self
            .filter(&content_type, surface, body, cap, log, timer)
            .await;
        content.set_body(relay(out, None)).await;
        Event::InboundContent(content)
    }

    /// The body to send for `body`: rewritten when an item went or a notice
    /// is due (mission 7), else the original bytes.
    async fn filter(
        &self,
        content_type: &str,
        surface: &'static str,
        body: Vec<u8>,
        cap: &CapabilityProvider,
        log: &Log,
        timer: &Timer,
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
        // No feed items: nothing to filter, and nothing to say (not a
        // reason for a notice).
        if feed.items().is_empty() {
            return body;
        }
        let wanted: Vec<Item> = distinct_items(feed.items()).into_iter().cloned().collect();
        let storage = cap.local_storage().await;

        // icanhaz decides the verdict on every response (fix round, finding
        // 1): every wanted item is asked about, decided before or not. What
        // it has stored comes back at once and costs no model call, so a
        // reload is still free; and a policy edited at the tray reaches the
        // next load. The plugin keeps no verdict of its own (mission 7):
        // when icanhaz cannot answer, the feed passes through unfiltered
        // and says why, rather than filtering from what was decided before.
        let Some(annotator) = cap.annotator().await else {
            // Not granted, or revoked: the filter stops, and the page says
            // so (the case the user most wants to know about).
            log.once(
                "annotator",
                "no annotator is granted; passed through".to_string(),
            )
            .await;
            let off = off(Call::NoAnnotator, [], false, false);
            return finish(feed, false, off, content_type, surface, body, log).await;
        };

        // Seen before: a mark at `d2/<rubric>/<id>` (`store::SEEN`), kept
        // only to tell a video icanhaz has decided from a fresh one for
        // the cap below.
        let mut seen: HashSet<String> = HashSet::new();
        let looked_up = match &storage {
            Some(s) => get(s, RUBRIC_KEY, log)
                .await
                .and_then(|b| String::from_utf8(b).ok())
                .filter(|v| valid_rubric(v)),
            None => None,
        };
        if let (Some(s), Some(rubric)) = (&storage, &looked_up) {
            for item in &wanted {
                let Some(key) = decision_key(rubric, &item.id) else {
                    continue;
                };
                if get(s, &key, log).await.is_some() {
                    seen.insert(item.id.clone());
                }
            }
        }

        // The cap on fresh asks (m73, finding 1): items not seen before
        // cost tokens, so at most `fresh-asks-per-minute` of them a minute
        // are asked about; seen ones always are (icanhaz answers them from
        // its store). Without storage the cap cannot be kept, and nothing
        // fresh is asked; nothing is seen either, so nothing is asked at all
        // and the page says the grant was refused (`Call::NoStorage`).
        let now = timer.now_seconds().await;
        let fresh = wanted
            .iter()
            .filter(|item| !seen.contains(&item.id))
            .count();
        let admitted = match &storage {
            Some(s) => {
                let mut asks = get(s, ASKS_KEY, log)
                    .await
                    .map(|b| Asks::decode(&b))
                    .unwrap_or_default();
                let (admitted, warn) = asks.admit(now, fresh, self.settings.fresh_per_minute);
                if fresh > 0 {
                    set(s, ASKS_KEY, asks.encode(), log).await;
                }
                if warn {
                    log.once(
                        "cap",
                        format!(
                            "{} fresh items a minute asked about already; the rest pass through unasked this minute",
                            self.settings.fresh_per_minute
                        ),
                    )
                    .await;
                }
                admitted
            }
            None => 0,
        };
        let capped = storage.is_some() && admitted < fresh;
        let mut fresh_left = admitted;
        let mut asked: Vec<&Item> = wanted
            .iter()
            .filter(|item| {
                if seen.contains(&item.id) {
                    return true;
                }
                let take = fresh_left > 0;
                fresh_left = fresh_left.saturating_sub(1);
                take
            })
            .collect();
        if asked.is_empty() {
            let call = if storage.is_none() {
                log.once(
                    "no-storage",
                    "no local storage is granted; nothing fresh is asked, passed through"
                        .to_string(),
                )
                .await;
                Call::NoStorage
            } else {
                Call::NotMade
            };
            let off = off(call, [], capped, false);
            return finish(feed, false, off, content_type, surface, body, log).await;
        }

        // The wait: the setting, or what is left of the event's ten
        // seconds after the download, a margin and the call's own
        // allowance (m73, finding 2). No time left is not one of the
        // notice's reasons: it is a body that took most of the event to
        // arrive, and the next load is asked as usual.
        let Some(wait) = annotate_wait(timer.elapsed_ms().await, self.settings.deadline_ms) else {
            log.debug(format!(
                "{surface}: no time left in the event to ask; passed through"
            ))
            .await;
            let off = off(Call::NotMade, [], capped, false);
            return finish(feed, false, off, content_type, surface, body, log).await;
        };
        // One call's bytes at most (code critique 8): what does not fit
        // passes unasked, as past `MAX_ASK`.
        let mut asks: Vec<Ask> = asked.iter().map(|item| ask_for(item, surface)).collect();
        let fit = asks_that_fit(&asks);
        if fit < asks.len() {
            log.once(
                "size",
                format!(
                    "{} of {} items fit in one annotate call; the rest pass through unasked",
                    fit,
                    asks.len()
                ),
            )
            .await;
            asks.truncate(fit);
            asked.truncate(fit);
        }
        let items: Vec<AnnotationItem> = asks.into_iter().map(annotation_item).collect();
        let mut decisions: HashMap<String, Decision> = HashMap::new();
        let mut kept: HashMap<&'static str, usize> = HashMap::new();
        let reason = match annotator.annotate(items, wait).await {
            Err(e) => {
                // icanhaz away, a refusal (the grant denied or revoked), or
                // the provider's error: no verdict, so the response passes
                // through, with the notice that says which.
                log.once(
                    "annotate",
                    format!(
                        "{}; {} items passed through",
                        service_error(&e),
                        asked.len()
                    ),
                )
                .await;
                let call = match e {
                    ServiceError::Unreachable(_) => Call::Unreachable,
                    ServiceError::Capability(_) => Call::Refused,
                    ServiceError::Failed(_) => Call::Failed,
                };
                let off = off(call, [], capped, false);
                return finish(feed, false, off, content_type, surface, body, log).await;
            }
            Ok(outcomes) => {
                let answers = outcomes.into_iter().map(answer_of).collect();
                let matched = match match_answers(&asked, answers) {
                    Ok(matched) => matched,
                    Err(why) => {
                        log.once("annotate", format!("{why}; the batch passed through"))
                            .await;
                        let off = off(Call::Unmatched, [], capped, false);
                        return finish(feed, false, off, content_type, surface, body, log).await;
                    }
                };
                let mut seen_rubric: Option<String> = None;
                for item in &asked {
                    match matched.get(&item.id) {
                        Some(Outcome::Decided { rubric, decision }) => {
                            // Marked once: again only under a rubric
                            // other than the one looked up.
                            let marked = seen.contains(&item.id)
                                && looked_up.as_deref() == Some(rubric.as_str());
                            if !marked
                                && let (Some(s), Some(key)) =
                                    (&storage, decision_key(rubric, &item.id))
                            {
                                set(s, &key, store::SEEN.to_vec(), log).await;
                                // The row of before `d2/`, if any (H6-5).
                                if let Some(old) = store::legacy_decision_key(rubric, &item.id)
                                    && let Err(e) = s.delete(old).await
                                {
                                    log.once(
                                        "storage",
                                        format!("a delete was refused: {}", capability_error(&e)),
                                    )
                                    .await;
                                }
                            }
                            if valid_rubric(rubric) {
                                seen_rubric = Some(rubric.clone());
                            }
                            decisions.insert(item.id.clone(), decision.clone());
                        }
                        Some(Outcome::Pending) => *kept.entry("pending").or_default() += 1,
                        Some(Outcome::Kept(status, detail)) => {
                            *kept.entry(status.name()).or_default() += 1;
                            if let Some(detail) = detail {
                                log.once(status.name(), text::for_log(detail, 200)).await;
                            }
                        }
                        None => {}
                    }
                }
                // The rubric in force: the seen marks are kept under it.
                if let (Some(s), Some(version)) = (&storage, seen_rubric) {
                    let known = get(s, RUBRIC_KEY, log).await;
                    if known.as_deref() != Some(version.as_bytes()) {
                        set(s, RUBRIC_KEY, version.into_bytes(), log).await;
                    }
                }
                // Answers that never come (H6-3): the streak of responses
                // whose every asked item was `pending`, one byte at
                // `s/slow`, written only when it changes.
                let streak = match &storage {
                    Some(s) => {
                        let before = get(s, SLOW_KEY, log)
                            .await
                            .and_then(|b| b.first().copied())
                            .unwrap_or(0);
                        let after = pending_streak(before, wait, Call::Answered, matched.values());
                        if after != before {
                            set(s, SLOW_KEY, vec![after], log).await;
                        }
                        after
                    }
                    None => 0,
                };
                off(Call::Answered, matched.values(), capped, is_slow(streak))
            }
        };
        log.debug(format!(
            "{surface}: {} items, {} asked, {} decided, kept undecided: {kept:?}, notice: {reason:?}",
            feed.items().len(),
            asked.len(),
            decisions.len()
        ))
        .await;

        // Act on the verdicts, say what went, and keep it for review.
        let applied = apply(&mut feed, &decisions, self.settings.mode, surface, now);
        for removal in &applied.removals {
            if let Some(line) = log_line(removal, self.settings.log_removals) {
                log.info(line).await;
            }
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
        finish(
            feed,
            applied.changed,
            reason,
            content_type,
            surface,
            body,
            log,
        )
        .await
    }

    // ==========================================================================
    // The review page
    // ==========================================================================

    async fn on_request(&self, req: Request, cap: &CapabilityProvider) -> Event {
        let path_with_query = req.get_path_with_query().unwrap_or_default();
        let path = path_with_query
            .split_once('?')
            .map_or(path_with_query.as_str(), |(p, _)| p);
        // Only a top-level navigation the user made (`filter::serves_review`);
        // anything else goes on to YouTube as if the plugin were not here.
        let method = match req.get_method() {
            Method::Get => "GET",
            _ => "other",
        };
        let headers = req.get_headers();
        let header = |name: &str| {
            headers
                .get(name)
                .first()
                .map(|v| String::from_utf8_lossy(v).into_owned())
        };
        if !serves_review(method, path, header) {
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

/// A WIT outcome as [`crate::filter`] matches and acts on it.
fn answer_of(outcome: AnnotationOutcome) -> Answer {
    let status = match outcome.status {
        AnnotationStatus::Annotated => None,
        AnnotationStatus::Pending => {
            return Answer {
                subject: outcome.subject,
                outcome: Outcome::Pending,
            };
        }
        AnnotationStatus::Denied => Some(Kept::Denied),
        AnnotationStatus::Failed => Some(Kept::Failed),
        AnnotationStatus::Unavailable => Some(Kept::Unavailable),
    };
    let outcome_of = match (status, outcome.annotation) {
        (Some(status), _) => Outcome::Kept(status, outcome.detail),
        (None, None) => Outcome::Kept(Kept::Failed, Some("annotated without an annotation".into())),
        (None, Some(annotation)) => {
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
            Outcome::Decided {
                rubric: annotation.producer.rubric,
                decision: Decision::new(verdict, labels, &annotation.reason),
            }
        }
    };
    Answer {
        subject: outcome.subject,
        outcome: outcome_of,
    }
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

/// The body to send: `feed` with the notice for `off` at the head of its
/// list (when there is one, and a list to put it in), written back and
/// read again (`Feed::encode_checked`: the same items, or the original
/// bytes); `body`, the original, when nothing changed or on any doubt.
async fn finish(
    mut feed: Feed,
    changed: bool,
    off: Option<Off>,
    content_type: &str,
    surface: &str,
    body: Vec<u8>,
    log: &Log,
) -> Vec<u8> {
    let noticed = off.is_some_and(|off| feed.insert_notice(off));
    if !changed && !noticed {
        return body;
    }
    match feed.encode_checked(content_type) {
        Some(out) => out,
        None => {
            log.once(
                "encode",
                format!("the rewritten {surface} feed did not read back; passed through"),
            )
            .await;
            body
        }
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
    let method = "GET";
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
