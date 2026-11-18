// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's side of the shipped `annotate` capability
//! (`capabilities/annotate`, `docs/agent-2026-11-13/annotate.md`): the
//! rubric it declares, the name it ships the component under, and the wRPC
//! client the `icanhaz annotate` command and the tests speak.
//!
//! The component is a store component like any other (served through a
//! `component_router` for its interface), with two differences the daemon
//! gives it at start: its hash is recorded as **shipped** under [`NAME`], so
//! its state and settings belong to that name (an upgrade keeps them), and
//! as the **default provider** of [`INTERFACE`], so a `component` request
//! naming neither `via` nor `provider` resolves to it.

use crate::configuration::{Declared, Field, InputType, Value};
use annotate_core::rubric;

/// The name the daemon ships the component under: the owner of its state
/// and settings, and its declaration's `capability`.
pub const NAME: &str = "annotate";

/// The interface it provides.
pub const INTERFACE: &str = "icanhaz:annotate/annotate@0.1.0";

/// Where the component is under a capabilities directory laid out as the
/// source tree (the daemon embeds it otherwise: [`crate::shipped`]).
pub fn component_path(capabilities_dir: &std::path::Path) -> std::path::PathBuf {
    crate::shipped::path_in(capabilities_dir, NAME)
}

pub mod bindings {
    wit_bindgen_wrpc::generate!({
        world: "icanhaz:annotate/annotate-client",
        path: "../capabilities/annotate/wit",
    });
}

/// The generated wRPC client for `icanhaz:annotate/annotate`.
pub use bindings::icanhaz::annotate::annotate as client;
/// Its records.
pub use bindings::icanhaz::annotate::types;

/// The rubric, as a builtin declaration: one instance, edited in the tray
/// like the inference backends. No component code runs to produce it (a
/// component-exported schema would run untrusted code at `add`, before any
/// consent). The public criteria come first; then cost, the private
/// verdict, and the storage choice.
pub fn declared() -> Declared {
    let text = |s: &str| Value::Str(s.to_string());
    Declared::new(
        NAME,
        "rubric",
        vec![
            Field::new(
                "labels",
                InputType::Str,
                "Public criteria. One label per line, `name: what it means`. Every label is scored 0 to 1000 for every item.",
            )
            .multiline()
            .default(text(rubric::DEFAULT_LABELS)),
            Field::new(
                "heuristics",
                InputType::Str,
                "Public criteria. General guidance on what is worth attention, given to the model.",
            )
            .multiline()
            .default(text(rubric::DEFAULT_HEURISTICS)),
            Field::new(
                "rules",
                InputType::Str,
                "Public criteria. Optional, one per line, `label: phrase, phrase`: a case-insensitive match in the title or text sets that label to 1000 without asking a model.",
            )
            .multiline()
            .optional(),
            Field::new(
                "model",
                InputType::Str,
                &format!(
                    "Public criteria. The model to ask: one of the models inference's backends offer (and your inference grant allows). Blank: {}.",
                    rubric::DEFAULT_MODEL
                ),
            )
            .default(text(rubric::DEFAULT_MODEL)),
            Field::new(
                "batch",
                InputType::Number,
                "Cost. Items per model call (1 to 64). 1 keeps one item's text from steering another's labels.",
            )
            .default(Value::Number(rubric::DEFAULT_BATCH as f64)),
            Field::new(
                "policy",
                InputType::Str,
                "Your verdict, private. One per line, `not-worth-it: clickbait >= 700` or `worth-it: nourishing >= 800`; the first line that matches decides, else undecided. Never sent to a model or stored with an annotation.",
            )
            .multiline()
            .default(text(rubric::DEFAULT_POLICY))
            // The user's own (see `Field::private`): ordinary text in the
            // tray's form and to the component's `settings.get`, left out
            // of every wire reply, a `configuration` grant's included.
            .private(),
            Field::new(
                "goals",
                InputType::Str,
                "Private. Your goals and preferences, in your words. Kept here; not yet sent anywhere.",
            )
            .multiline()
            .optional()
            .private(),
            Field::new(
                "shared-store",
                InputType::Boolean,
                "Let every application with an annotate grant reuse every other's stored annotations (off: each reuses only what it paid for).",
            )
            .default(Value::Boolean(false)),
        ],
    )
    .single()
    .check(rubric_parses)
    .describe(
        "How content is labelled (the public criteria: labels, heuristics, rules, model) and how you decide from the labels (your private policy). Changing a criterion starts a fresh store; changing your policy or goals does not.",
    )
}

/// The rubric a save would store parses (U4), checked where every save
/// goes through ([`Declared::set`]): the tray, the command line and a
/// `configuration` grant then show the parser's own line (one about
/// `policy` quotes none of it, as that field is private), and nothing is
/// stored. A rubric stored before this check (an older install) is not
/// touched: it still loads, and the tray still warns that it does not
/// parse ([`ModelResolution::unparsed`]).
fn rubric_parses(rows: &[(String, Value)]) -> Result<(), String> {
    let settings: Vec<(String, rubric::Setting)> = rows
        .iter()
        .filter_map(|(name, value)| {
            let setting = match value {
                Value::Str(t) => rubric::Setting::Text(t.clone()),
                Value::Boolean(b) => rubric::Setting::Flag(*b),
                Value::Number(n) => rubric::Setting::Number(*n),
                _ => return None,
            };
            Some((name.clone(), setting))
        })
        .collect();
    // The parser's own line. One about `policy` (private: never in an
    // error or a log, `Field::private`) quotes nothing of it: the parser's
    // `PolicyError` has no text to quote (host review H4).
    //
    // TODO: what a refusal still tells: a write grant's holder who saves
    // labels alone learns, from whether it is refused (and the line
    // number), that the stored policy names a label it dropped. Closing
    // it would mean saving labels that strand the policy; left open, as
    // the holder can already change the criteria the user decides by.
    rubric::Rubric::from_settings(&settings).map(|_| ())
}

// ==============================================================================
// Which model annotate will ask, and through which provider (B2)
// ==============================================================================

/// What annotate's questions go to, resolved as the annotator resolves it
/// now: the rubric's `model` ([`rubric::Rubric::from_settings`] over the
/// stored settings, the default when there are none), and the inference
/// provider serving that model ([`Providers::resolve`], the lookup the
/// daemon makes for every inference call). For the tray, which shows it
/// beside annotate's settings and links to inference's.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ModelResolution {
    /// The model annotate asks for.
    pub model: String,
    /// Whether that is from the stored rubric (else the default).
    pub configured: bool,
    /// The stored rubric does not parse (`model` is then the default,
    /// whatever `model` holds): the tray says so.
    pub unparsed: bool,
    /// The configured inference backend serving it, and its kind
    /// (`anthropic`): `None` when no backend lists the model, in which case
    /// every annotate call fails at inference.
    pub provider: Option<(String, String)>,
    /// Every model inference's backends offer, `(backend, model)`: what
    /// `model` may be set to.
    pub offered: Vec<(String, String)>,
}

/// See [`ModelResolution`]. `store` holds annotate's settings (none: the
/// default rubric); `providers` is the daemon's.
pub async fn resolve_model(
    store: Option<&crate::store::Store>,
    providers: &crate::providers::Providers,
) -> ModelResolution {
    let mut settings: Vec<(String, rubric::Setting)> = Vec::new();
    if let Some(store) = store {
        let owner = format!("{NAME}/{}", crate::configuration::SINGLE);
        if let Ok(rows) = store.configuration(&owner).await {
            for (name, value) in rows {
                if let Ok(Value::Str(text)) = serde_json::from_value::<Value>(value) {
                    settings.push((name, rubric::Setting::Text(text)));
                }
            }
        }
    }
    let parsed = rubric::Rubric::from_settings(&settings);
    // A rubric stored but not parsing leaves the annotator with none: what
    // is shown is the default, not the stored `model` (host B 5).
    let unparsed = !settings.is_empty() && parsed.is_err();
    let configured = parsed.is_ok()
        && settings.iter().any(|(n, v)| {
            n == "model" && matches!(v, rubric::Setting::Text(t) if !t.trim().is_empty())
        });
    let model = parsed
        .map(|r| r.model)
        .unwrap_or_else(|_| rubric::DEFAULT_MODEL.to_string());
    ModelResolution {
        provider: providers
            .resolve(&model)
            .map(|p| (p.name.clone(), p.kind.as_str().to_string())),
        offered: providers.models(),
        model,
        configured,
        unparsed,
    }
}

// ==============================================================================
// The second client: `icanhaz annotate`
// ==============================================================================

// The command line is a client like any application: it asks the broker
// for an inference grant and an annotate grant that is lent it (consent
// decides both), opens a session on the annotate grant, and prints one JSON
// line per outcome. It holds the grants for one run and revokes them after.
// The logic is here, not in the binary, so a test drives it against a
// daemon it starts.

use std::collections::BTreeMap;

use anyhow::{bail, Context as _};
use wit_bindgen_wrpc::bytes::Bytes;

/// One item as the command line takes it: from flags, or one JSON object per
/// line of an items file (`{"url": "…", "title": "…", "fields": {"channel":
/// "…"}, "context": {"views": "1.2M"}, "text": "…"}`).
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ItemInput {
    /// What is judged: a URL, or empty.
    #[serde(default, alias = "url")]
    pub subject: String,
    #[serde(default)]
    pub medium: String,
    /// The `title` metadata field.
    #[serde(default)]
    pub title: Option<String>,
    /// Other metadata (part of the digest).
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    /// What changes between loads (shown, not digested).
    #[serde(default)]
    pub context: BTreeMap<String, String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub transcript: Option<String>,
}

impl ItemInput {
    /// The wire item.
    pub fn to_wire(&self) -> types::Item {
        let field = |(name, value): (&String, &String)| types::Field {
            name: name.clone(),
            value: value.clone(),
        };
        let mut metadata: Vec<types::Field> = Vec::new();
        if let Some(title) = &self.title {
            metadata.push(types::Field {
                name: "title".to_string(),
                value: title.clone(),
            });
        }
        metadata.extend(self.fields.iter().map(field));
        let part = |role: &str, text: &str| types::Part {
            role: role.to_string(),
            media_type: "text/plain".to_string(),
            data: Bytes::from(text.as_bytes().to_vec()),
        };
        let mut parts = Vec::new();
        if let Some(text) = &self.text {
            parts.push(part("text", text));
        }
        if let Some(transcript) = &self.transcript {
            parts.push(part("transcript", transcript));
        }
        types::Item {
            subject: self.subject.clone(),
            medium: self.medium.clone(),
            metadata,
            context: self.context.iter().map(field).collect(),
            parts,
        }
    }
}

/// Items from a JSON-lines file's text: one object per line, blank lines
/// skipped.
pub fn read_items(text: &str) -> anyhow::Result<Vec<ItemInput>> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
        .map(|(n, line)| {
            serde_json::from_str(line).with_context(|| format!("parse item on line {}", n + 1))
        })
        .collect()
}

/// `key=value` pairs from flags.
pub fn parse_pairs(pairs: &[String]) -> anyhow::Result<BTreeMap<String, String>> {
    pairs
        .iter()
        .map(|p| {
            p.split_once('=')
                .map(|(k, v)| (k.trim().to_string(), v.to_string()))
                .with_context(|| format!("read `{p}` as key=value"))
        })
        .collect()
}

fn status_str(s: types::Status) -> &'static str {
    match s {
        types::Status::Annotated => "annotated",
        types::Status::Pending => "pending",
        types::Status::Denied => "denied",
        types::Status::Failed => "failed",
    }
}

fn source_str(s: types::Source) -> &'static str {
    match s {
        types::Source::Model => "model",
        types::Source::Rules => "rules",
        types::Source::Store => "store",
    }
}

fn verdict_str(v: types::Verdict) -> &'static str {
    match v {
        types::Verdict::WorthIt => "worth-it",
        types::Verdict::NotWorthIt => "not-worth-it",
        types::Verdict::Undecided => "undecided",
    }
}

/// One outcome as the JSON line the command prints.
pub fn outcome_json(o: &types::Outcome) -> serde_json::Value {
    let annotation = o.annotation.as_ref().map(|a| {
        serde_json::json!({
            "subject": a.subject,
            "content": a.content,
            "labels": a.labels.iter().map(|l| (l.name.clone(), serde_json::Value::from(l.score))).collect::<serde_json::Map<_, _>>(),
            "reason": a.reason,
            "producer": {
                "annotator": a.producer.annotator,
                "model": a.producer.model,
                "rubric": a.producer.rubric,
            },
            "created": a.created,
        })
    });
    serde_json::json!({
        "subject": o.subject,
        "status": status_str(o.status),
        "source": o.source.map(source_str),
        "verdict": o.verdict.map(verdict_str),
        "detail": o.detail,
        "annotation": annotation,
    })
}

fn error_text(e: &types::Error) -> String {
    match e {
        types::Error::Denied(s) => format!("denied: {s}"),
        types::Error::Invalid(s) => format!("invalid: {s}"),
        types::Error::Failed(s) => format!("failed: {s}"),
    }
}

/// What one run of `icanhaz annotate` does.
#[derive(Debug, Clone, Default)]
pub struct Run {
    pub items: Vec<ItemInput>,
    /// `mode: stored`: answers from the store only.
    pub stored: bool,
    /// Print the rubric in force instead of annotating.
    pub rubric: bool,
    /// The `allow` clause asked for on the inference grant (`true`: what
    /// consent grants).
    pub inference_allow: String,
}

/// Ask for the grants, run, revoke them; the JSON lines to print.
pub async fn run<C>(client: &C, run: &Run) -> anyhow::Result<Vec<serde_json::Value>>
where
    C: wrpc_transport::Invoke<Context = ()>,
{
    use crate::broker::bindings::ezco::ezcap::types::Scope as ScopeWire;
    use crate::broker::{client as broker, CapabilityKind, ComponentRequest, InferenceRequest};

    let scope = |allow: &str| ScopeWire {
        when: "true".to_string(),
        allow: allow.to_string(),
    };
    let denied = |what: &str, d| anyhow::anyhow!("{what} not granted: {d:?}");
    let inference = broker::request_scoped(
        client,
        (),
        &CapabilityKind::Inference(InferenceRequest { models: vec![] }),
        &scope(if run.inference_allow.is_empty() {
            "true"
        } else {
            &run.inference_allow
        }),
        "icanhaz annotate: label content under your rubric",
        None,
    )
    .await
    .context("ask the broker for an inference grant")?
    .map_err(|d| denied("inference", d))?
    .token;
    let granted = broker::request_scoped(
        client,
        (),
        &CapabilityKind::Component(ComponentRequest {
            provides: INTERFACE.to_string(),
            provider: None,
            delegated: vec![inference.clone()],
            source: None,
        }),
        &scope("true"),
        "icanhaz annotate: label content under your rubric",
        None,
    )
    .await
    .context("ask the broker for an annotate grant")
    .and_then(|r| r.map_err(|d| denied("annotate", d)));
    // Revoke both whatever happened, and only then report: a failed revoke
    // of the annotate grant must not leave the inference grant behind.
    let (outcome, revoked) = match granted {
        Ok(grant) => {
            let out = session(client, &grant.token, run).await;
            let revoked = broker::revoke(client, (), &grant.token)
                .await
                .context("revoke the annotate grant");
            (out, revoked)
        }
        Err(e) => (Err(e), Ok(())),
    };
    let revoked_inference = broker::revoke(client, (), &inference)
        .await
        .context("revoke the inference grant");
    let lines = outcome?;
    revoked?;
    revoked_inference?;
    Ok(lines)
}

async fn session<C>(client: &C, token: &str, run: &Run) -> anyhow::Result<Vec<serde_json::Value>>
where
    C: wrpc_transport::Invoke<Context = ()>,
{
    let session = client::open(client, (), token)
        .await
        .context("open an annotate session")?
        .map_err(|e| anyhow::anyhow!("annotate refused the session: {e}"))?;
    if run.rubric {
        let info = client::Session::rubric(client, (), &session.as_borrow())
            .await
            .context("read the rubric")?
            .map_err(|e| anyhow::anyhow!("{}", error_text(&e)))?;
        return Ok(vec![serde_json::json!({
            "version": info.version,
            "labels": info.labels,
            "model": info.model,
        })]);
    }
    if run.items.is_empty() {
        bail!("no items: give --url (with --title, --field, --text) or --items <file>");
    }
    let items: Vec<types::Item> = run.items.iter().map(ItemInput::to_wire).collect();
    let mode = if run.stored {
        types::Mode::Stored
    } else {
        types::Mode::Complete
    };
    let outcomes = client::Session::annotate(client, (), &session.as_borrow(), &items, mode)
        .await
        .context("annotate the items")?
        .map_err(|e| anyhow::anyhow!("{}", error_text(&e)))?;
    Ok(outcomes.iter().map(outcome_json).collect())
}

// ==============================================================================
// What an unusable model reply looked like
// ==============================================================================

// The component cannot log (its store has no stderr, and it imports
// capabilities only), so the daemon describes a reply the annotator could
// not use where that reply passes: the raw completion, for a call made under
// an annotate grant. It runs the component's own parser over the finished
// reply and, when fewer items have an answer than were asked, writes one
// debug line: the items asked, the answers parsed, the reply's length and at
// most its first 300 bytes with control characters escaped. Never the
// prompt, never at info or above: the reply is model output about content a
// plugin chose, so it stays out of an ordinary log. Mission 6's live run
// spent ten minutes unfiltered on replies no one could see; this is so the
// next one can be read (`RUST_LOG=icanhaz_host::annotate=debug`).

/// How much of an unusable reply the debug line shows.
const EXCERPT_BYTES: usize = 300;
/// How much of a reply is kept to parse when it ends; past it the reply is
/// described by its length alone. Far above what `max-tokens` lets a model
/// write for a full batch.
const KEPT_BYTES: usize = 1 << 20;

/// Whether `token` is an annotate grant: a completion under it is the
/// annotate component's, and its reply is watched ([`observe_reply`]).
pub(crate) fn is_annotate_grant(
    grants: &std::sync::Mutex<crate::broker::GrantStore>,
    token: &str,
) -> bool {
    let kind = grants
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .kind_of(token);
    matches!(kind, Some(crate::broker::CapabilityKind::Component(c)) if c.provides == INTERFACE)
}

/// The items a completion asks about: one draft line each in its user turn.
pub(crate) fn items_asked(request: &crate::raw::ClientRequest) -> usize {
    request
        .messages
        .last()
        .map(|m| m.content.lines().filter(|l| !l.trim().is_empty()).count())
        .unwrap_or(0)
}

/// At most the first [`EXCERPT_BYTES`] bytes of `reply` (cut at a character
/// boundary), every character that would make the line show other than as
/// written escaped ([`shown_escaped`]), so it stays one line and reads as
/// what the model sent.
pub(crate) fn excerpt(reply: &str) -> String {
    let mut end = reply.len().min(EXCERPT_BYTES);
    while !reply.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = String::with_capacity(end);
    for c in reply[..end].chars() {
        if c.is_control() {
            out.extend(c.escape_default());
        } else if shown_escaped(c) {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

/// Whether `c`, not a control character, is escaped in an excerpt
/// (critique item 9): the line and paragraph separators (a new line to some
/// viewers), the bidi embeddings, overrides and isolates (U+202A to U+202E,
/// U+2066 to U+2069: text that reads in another order than it is), the
/// zero-width characters (U+200B to U+200D, U+2060, U+FEFF: text that is not
/// seen), and every whitespace but a plain space (one that looks like a
/// space and is not).
fn shown_escaped(c: char) -> bool {
    matches!(
        c,
        '\u{2028}'
            | '\u{2029}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2066}'..='\u{2069}'
            | '\u{200B}'..='\u{200D}'
            | '\u{2060}'
            | '\u{FEFF}'
    ) || (c.is_whitespace() && c != ' ')
}

/// The debug line for a finished reply to a call of `asked` items under the
/// output bound `bound`, when the component's parser finds an answer for
/// fewer of them.
///
/// `stopped_at_bound` says whether the provider stopped because the bound
/// was spent (L1: a thinking model cut a solo reply inside its `reason`).
/// The provider's stop reason does not reach this layer (the stream's
/// frames carry text, usage, errors and tool calls), so it is read from the
/// usage frame: output tokens at or over the bound the component asked. A
/// backend whose `max-output` is lower clamps the bound below what was
/// asked, and then this says `false`. Not `cut`, which says the reply was
/// longer than this recorder keeps.
fn describe(asked: usize, bound: u32, frames: &[u8], cut: bool) {
    let reply = annotate_core::frames::read_frames(frames);
    // No label names: a line the parser accepts is an answer whatever it
    // scored, exactly as the component counts it.
    let parsed = annotate_core::reply::parse_reply(&reply.text, asked, &[])
        .iter()
        .filter(|a| a.is_some())
        .count();
    if parsed < asked || reply.error.is_some() {
        let output_tokens = reply.usage.map(|(_, output)| output);
        let stopped_at_bound = bound > 0 && output_tokens.is_some_and(|n| n >= u64::from(bound));
        tracing::debug!(
            asked,
            parsed,
            reply_bytes = reply.text.len(),
            bound,
            output_tokens = output_tokens.unwrap_or(0),
            stopped_at_bound,
            provider_error = reply.error.is_some(),
            cut,
            excerpt = %excerpt(&reply.text),
            "annotate could not use a model reply: fewer answers than items asked"
        );
    }
}

/// `frames` (a completion stream for the annotate component, asking about
/// `asked` items under the output bound `bound`), passed on unchanged and
/// described at debug when it has ended ([`describe`]). A stream dropped
/// before its end (the caller gone) is not described: what it would have
/// said is unknown.
pub(crate) fn observe_reply(
    asked: usize,
    bound: u32,
    frames: wrpc_wasmtime::stream::BoxStream,
) -> wrpc_wasmtime::stream::BoxStream {
    struct Observed {
        inner: wrpc_wasmtime::stream::BoxStream,
        asked: usize,
        bound: u32,
        kept: Vec<u8>,
        cut: bool,
        ended: bool,
    }
    impl futures::Stream for Observed {
        type Item = bytes::Bytes;
        fn poll_next(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<bytes::Bytes>> {
            let this = &mut *self;
            let next = this.inner.as_mut().poll_next(cx);
            match &next {
                std::task::Poll::Ready(Some(chunk)) => {
                    if this.kept.len() + chunk.len() <= KEPT_BYTES {
                        this.kept.extend_from_slice(chunk);
                    } else {
                        this.cut = true;
                    }
                }
                std::task::Poll::Ready(None) if !this.ended => {
                    this.ended = true;
                    describe(this.asked, this.bound, &this.kept, this.cut);
                }
                _ => {}
            }
            next
        }
    }
    Box::pin(Observed {
        inner: frames,
        asked,
        bound,
        kept: Vec::new(),
        cut: false,
        ended: false,
    })
}

#[cfg(test)]
mod tests {
    use super::excerpt;

    #[test]
    fn the_excerpt_is_bounded_and_one_line() {
        assert_eq!(excerpt("ok\n{\"i\":0}\u{7}"), "ok\\n{\"i\":0}\\u{7}");
        let long = "é".repeat(400);
        let cut = excerpt(&long);
        assert!(cut.len() <= 300, "{}", cut.len());
        assert_eq!(cut.chars().count(), 150);
        assert_eq!(excerpt(&"x".repeat(1000)).len(), 300);

        // Critique item 9: what makes a terminal or a log viewer show the
        // line other than as written is escaped too: line and paragraph
        // separators, the bidi controls, zero-width characters, and every
        // whitespace but a space. A plain space and ordinary text stay.
        for c in [
            '\u{2028}', '\u{2029}', '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}',
            '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}', '\u{200B}', '\u{200C}', '\u{200D}',
            '\u{2060}', '\u{FEFF}', '\u{00A0}', '\u{2003}', '\u{3000}', '\u{0085}',
        ] {
            let shown = excerpt(&format!("a{c}b"));
            assert!(!shown.contains(c), "{c:?} shown as itself: {shown:?}");
            assert_eq!(shown, format!("a{}b", c.escape_unicode()), "{c:?}");
        }
        assert_eq!(excerpt("a b é ü 中"), "a b é ü 中");
    }
}

#[cfg(test)]
mod model_tests {
    use super::*;
    use crate::providers::{ProviderConfig, ProviderKind, Providers};

    fn backend(name: &str, models: &[&str]) -> ProviderConfig {
        ProviderConfig {
            name: name.to_string(),
            kind: ProviderKind::Echo,
            base_url: String::new(),
            api_key: String::new(),
            models: models.iter().map(|m| m.to_string()).collect(),
            max_output: 1024,
        }
    }

    /// B2: with no rubric stored, annotate asks the default model; the
    /// backend is the one `Providers::resolve` finds for it, or none.
    #[tokio::test]
    async fn annotate_resolves_its_model_through_inference() {
        let none = resolve_model(None, &Providers::new(Vec::new(), None)).await;
        assert_eq!(none.model, rubric::DEFAULT_MODEL);
        assert!(!none.configured);
        assert_eq!(none.provider, None);
        assert!(none.offered.is_empty());

        let providers = Providers::new(
            vec![
                backend("local", &["echo"]),
                backend("work", &[rubric::DEFAULT_MODEL]),
            ],
            None,
        );
        let served = resolve_model(None, &providers).await;
        assert_eq!(served.model, rubric::DEFAULT_MODEL);
        assert_eq!(
            served.provider,
            Some(("work".to_string(), "echo".to_string()))
        );
        assert_eq!(served.offered.len(), 2);
    }

    /// Critique of B 7: a model stored in annotate's settings is the one
    /// asked, and the backend serving it is found.
    #[tokio::test]
    async fn a_stored_model_is_the_one_annotate_asks() {
        let dir = tempfile::tempdir().expect("tempdir");
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("a store");
        declared()
            .set(
                &store,
                crate::configuration::SINGLE,
                &[crate::configuration::UserInput {
                    name: "model".into(),
                    value: Value::Str("echo-large".into()),
                }],
            )
            .await
            .expect("saved");
        let providers = Providers::new(vec![backend("local", &["echo", "echo-large"])], None);
        let got = resolve_model(Some(&store), &providers).await;
        assert_eq!(got.model, "echo-large");
        assert!(got.configured);
        assert_eq!(
            got.provider,
            Some(("local".to_string(), "echo".to_string()))
        );
    }

    /// Host B 5: a stored rubric that does not parse leaves the default
    /// model in force; it is not "its `model` setting".
    #[tokio::test]
    async fn an_unparsable_rubric_is_not_its_model_setting() {
        let dir = tempfile::tempdir().expect("tempdir");
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("a store");
        let text = |name: &str, v: &str| crate::configuration::UserInput {
            name: name.into(),
            value: Value::Str(v.into()),
        };
        // Written as an older install did, before saving checked the rubric
        // (U4): straight to the store, which still loads it.
        let _ = text;
        let owner = format!("{NAME}/{}", crate::configuration::SINGLE);
        for (name, value) in [
            ("model", "echo-large"),
            ("labels", "no colon on this line\n"),
        ] {
            store
                .set_configuration(
                    &owner,
                    name,
                    &serde_json::to_value(Value::Str(value.into())).expect("a value"),
                )
                .await
                .expect("stored");
        }
        let providers = Providers::new(vec![backend("local", &["echo-large"])], None);
        let got = resolve_model(Some(&store), &providers).await;
        assert_eq!(got.model, rubric::DEFAULT_MODEL);
        assert!(!got.configured);
        assert!(got.unparsed);
    }

    /// Host B 7: three labels typed one per line reach the annotator
    /// through annotate's own declaration. Without B1's multi-line field
    /// the daemon refuses the value (a line break in a single-line field).
    #[tokio::test]
    async fn three_lines_stored_are_three_labels_to_the_annotator() {
        let dir = tempfile::tempdir().expect("tempdir");
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = crate::store::Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .expect("a store");
        let three = "clickbait: promises more\nnourishing: worth it\nrage: angers on purpose\n";
        declared()
            .set(
                &store,
                crate::configuration::SINGLE,
                &[
                    crate::configuration::UserInput {
                        name: "labels".into(),
                        value: Value::Str(three.into()),
                    },
                    // The default policy names labels these three are not.
                    crate::configuration::UserInput {
                        name: "policy".into(),
                        value: Value::Str(
                            "not-worth-it: clickbait >= 700\nworth-it: nourishing >= 800\n".into(),
                        ),
                    },
                ],
            )
            .await
            .expect("labels and policy are multi-line");
        let rows = store
            .configuration(&format!("{NAME}/{}", crate::configuration::SINGLE))
            .await
            .expect("stored");
        let settings: Vec<(String, rubric::Setting)> = rows
            .into_iter()
            .filter_map(|(n, v)| match serde_json::from_value::<Value>(v) {
                Ok(Value::Str(t)) => Some((n, rubric::Setting::Text(t))),
                _ => None,
            })
            .collect();
        let rubric = rubric::Rubric::from_settings(&settings).expect("a rubric");
        assert_eq!(rubric.label_names(), ["clickbait", "nourishing", "rage"]);
    }
    // ==========================================================================
    // U4: saving checks the rubric
    // ==========================================================================

    async fn scratch_store(dir: &std::path::Path) -> crate::store::Store {
        let source = ezdb::KeySource::File(dir.join("k"));
        crate::store::Store::open_with(dir.join("icanhaz.db"), &source)
            .await
            .expect("a store")
    }

    fn text_input(name: &str, v: &str) -> crate::configuration::UserInput {
        crate::configuration::UserInput {
            name: name.into(),
            value: Value::Str(v.into()),
        }
    }

    /// U4 (a): three labels with the default policy, which names a label
    /// they lack, are refused with the parser's own line, and nothing is
    /// stored (an existing rubric stays as it was).
    #[tokio::test]
    async fn a_rubric_that_does_not_parse_is_refused_and_nothing_is_stored() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = scratch_store(dir.path()).await;
        let owner = format!("{NAME}/{}", crate::configuration::SINGLE);
        let three = "clickbait: promises more\nnourishing: worth it\nrage: angers on purpose\n";
        let err = declared()
            .set(
                &store,
                crate::configuration::SINGLE,
                &[text_input("labels", three)],
            )
            .await
            .expect_err("the default policy names `addictive`");
        // The parser's line, quoting nothing: `policy` is private, and the
        // label it names may be from the user's stored policy.
        assert_eq!(
            err.to_string(),
            "policy, line 2: the label is not one of the declared labels"
        );
        assert!(store.configuration(&owner).await.expect("read").is_empty());

        // Over a stored rubric that parses: refused, and the old one kept.
        declared()
            .set(
                &store,
                crate::configuration::SINGLE,
                &[text_input("model", "echo-large")],
            )
            .await
            .expect("the shipped default parses");
        let before = store.configuration(&owner).await.expect("read");
        declared()
            .set(
                &store,
                crate::configuration::SINGLE,
                &[text_input("rules", "rage: \n")],
            )
            .await
            .expect_err("a rule with no phrase");
        assert_eq!(store.configuration(&owner).await.expect("read"), before);
    }

    /// Host review H4: a policy error quotes none of the policy's text,
    /// whatever it holds. A backtick in the user's own line used to end
    /// the withheld part early, so "note" here was said.
    #[tokio::test]
    async fn a_policy_error_quotes_none_of_the_policy() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = scratch_store(dir.path()).await;
        for (policy, said) in [
            (
                "worth-it: clickbait >= 5`note",
                "policy, line 1: the score is not a whole number 0 to 1000",
            ),
            (
                "worth-it: rage`note >= 5",
                "policy, line 1: the label is not one of the declared labels",
            ),
            (
                "maybe`note: clickbait >= 5",
                "policy, line 1: the verdict is not `worth-it` or `not-worth-it`",
            ),
        ] {
            let err = declared()
                .set(
                    &store,
                    crate::configuration::SINGLE,
                    &[text_input("policy", policy)],
                )
                .await
                .expect_err("a policy that does not parse");
            let line = format!("{err:#}");
            assert!(!line.contains("note"), "{policy}: {line}");
            assert_eq!(line, said, "{policy}");
        }
    }

    /// U4 (a): the shipped default (no inputs at all) saves and parses.
    #[tokio::test]
    async fn the_shipped_default_rubric_saves() {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = scratch_store(dir.path()).await;
        declared()
            .set(&store, crate::configuration::SINGLE, &[])
            .await
            .expect("the shipped default parses");
    }

    /// U4 (a): each multi-line field at its edges saves: empty (the
    /// default, or none), a trailing newline, and exactly 64 KiB (the
    /// field's limit; a `#` line pads where the field is lines). One byte
    /// more is refused by the size limit, before the parser.
    #[tokio::test]
    async fn each_multi_line_field_saves_at_its_edges() {
        let valid = [
            ("labels", rubric::DEFAULT_LABELS.to_string()),
            ("heuristics", "Prefer depth over noise.".to_string()),
            ("rules", "clickbait: you won't believe".to_string()),
            ("policy", rubric::DEFAULT_POLICY.to_string()),
            ("goals", "Learn to cook.".to_string()),
        ];
        let limit = crate::configuration::MAX_MULTILINE;
        for (field, value) in valid {
            let padded = {
                let head = format!("{value}\n# ");
                format!("{head}{}", "x".repeat(limit - head.len()))
            };
            assert_eq!(padded.len(), limit);
            for (case, given) in [
                ("empty", String::new()),
                ("a trailing newline", format!("{value}\n")),
                ("64 KiB", padded.clone()),
            ] {
                let dir = tempfile::tempdir().expect("tempdir");
                let store = scratch_store(dir.path()).await;
                declared()
                    .set(
                        &store,
                        crate::configuration::SINGLE,
                        &[text_input(field, &given)],
                    )
                    .await
                    .unwrap_or_else(|e| panic!("{field}, {case}: {e}"));
            }
            let dir = tempfile::tempdir().expect("tempdir");
            let store = scratch_store(dir.path()).await;
            let err = declared()
                .set(
                    &store,
                    crate::configuration::SINGLE,
                    &[text_input(field, &format!("{padded}x"))],
                )
                .await
                .expect_err("one byte over");
            assert!(
                err.to_string().contains("longer than 64 KiB"),
                "{field}: {err}"
            );
        }
    }
}
