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

/// Where the daemon finds the component under its capabilities directory.
pub fn component_path(capabilities_dir: &std::path::Path) -> std::path::PathBuf {
    capabilities_dir.join("annotate/target/wasm32-wasip2/release/annotate_capability.wasm")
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
            .default(text(rubric::DEFAULT_LABELS)),
            Field::new(
                "heuristics",
                InputType::Str,
                "Public criteria. General guidance on what is worth attention, given to the model.",
            )
            .default(text(rubric::DEFAULT_HEURISTICS)),
            Field::new(
                "rules",
                InputType::Str,
                "Public criteria. Optional, one per line, `label: phrase, phrase`: a case-insensitive match in the title or text sets that label to 1000 without asking a model.",
            )
            .optional(),
            Field::new(
                "model",
                InputType::Str,
                "Public criteria. The inference model to ask (one your inference grant allows).",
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
    .describe(
        "How content is labelled (the public criteria: labels, heuristics, rules, model) and how you decide from the labels (your private policy). Changing a criterion starts a fresh store; changing your policy or goals does not.",
    )
}

// ==============================================================================
// The second client: `icanhaz annotate`
// ==============================================================================

// The command line is a client like witmproxy will be: it asks the broker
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
