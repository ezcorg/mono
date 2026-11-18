// SPDX-License-Identifier: AGPL-3.0-only
//! The shipped `annotate` capability (`docs/agent-2026-11-13/annotate.md`):
//! labels content under public criteria and gives the user's verdict over
//! the labels. A thin shell over `annotate-core`; this file is the glue.
//!
//! It imports three things and holds no authority of its own:
//!
//! - `icanhaz:nocap/inference`, opened with the token it was itself opened
//!   with: the daemon runs every completion under the inference grant the
//!   requester delegated to the annotate grant, so the requester's budget
//!   clauses hold and the tokens are charged there.
//! - `icanhaz:nocap/settings`: the rubric, the daemon's builtin `annotate`
//!   declaration as the user configured it.
//! - `icanhaz:nocap/state`: the store. The daemon decides whose state a
//!   call reaches from the grant; this component only chooses the space
//!   (`holder`, per principal, unless the user turned `shared-store` on).
//!
//! One call, in order: refuse what is over a hard limit; read the rubric;
//! if its version changed since this space last saw it, delete the old
//! version's rows; prepare every item (canonical subject, digest); answer
//! what the store holds; with `mode: stored`, the rest is `pending`.
//! Otherwise draft the rest from the rules, store what the rules decided
//! outright, claim the remainder (so a concurrent call does not pay for it
//! too), ask the model in batches, parse, store what the batches decided,
//! ask again alone about every answer from a batch whose verdict would act
//! (and every stored one; at most twenty a call, together:
//! `confirm::MAX_CONFIRMATIONS`), store those, and
//! release the claims. A verdict
//! that removes an item is never one another item's text can have steered
//! (annotate.md, "A title cannot steer its neighbours").

#[allow(warnings)]
mod bindings {
    wit_bindgen::generate!({
        world: "capability",
        generate_all,
    });
}

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use annotate_core::confirm::{MAX_CONFIRMATIONS, acts, join_all, must_confirm};
use annotate_core::frames::read_frames;
use annotate_core::prompt::{
    alone_line, decided_by_rules, draft, draft_line, max_tokens, system_prompt,
};
use annotate_core::record::{
    ANNOTATOR_KEY, Annotation, Label, Producer, VERSION_KEY, annotation_key, batch_extension,
    failed_key, pending_key, version_prefixes,
};
use annotate_core::refusal::{is_refusal, PROVIDER};
use annotate_core::reply::{Answer, parse_reply_cut};
use annotate_core::rubric::{Rubric, Setting, Verdict};
use annotate_core::{Prepared, check_limits, prepare};

use bindings::exports::icanhaz::annotate::annotate::{Guest, GuestSession, Session};
use bindings::exports::icanhaz::annotate::types as t;
use bindings::ezco::ezcap::forms::ActualInput;
use bindings::icanhaz::nocap::state::Space;
use bindings::icanhaz::nocap::{inference, settings, state};

/// How long an in-flight mark keeps a concurrent call from paying again.
const PENDING_TTL: u32 = 60;
/// How long an item the model gave no answer for stays failed.
const FAILED_TTL: u32 = 600;
/// The `pending` detail of a stored answer from a batch whose verdict would
/// act, when the call may not ask a model (`mode: stored`).
const AWAITING_CONFIRMATION: &str =
    "judged in a batch; it is judged alone before a verdict that acts is returned";

struct Component;

/// One open session: the grant it was opened with, which every import is
/// called with.
struct Annotator {
    grant: String,
}

impl Guest for Component {
    type Session = Annotator;

    fn open(grant: String) -> Result<Session, String> {
        // The router validated the grant before this ran; every import
        // validates it again on every call.
        Ok(Session::new(Annotator { grant }))
    }
}

// ==============================================================================
// Conversions at the edge
// ==============================================================================

fn to_core(item: t::Item) -> annotate_core::Item {
    let field = |f: t::Field| annotate_core::Field {
        name: f.name,
        value: f.value,
    };
    annotate_core::Item {
        subject: item.subject,
        medium: item.medium,
        metadata: item.metadata.into_iter().map(field).collect(),
        context: item.context.into_iter().map(field).collect(),
        parts: item
            .parts
            .into_iter()
            .map(|p| annotate_core::Part {
                role: p.role,
                media_type: p.media_type,
                data: p.data,
            })
            .collect(),
    }
}

fn to_wire(a: &Annotation) -> t::Annotation {
    t::Annotation {
        subject: a.subject.clone(),
        content: a.content.clone(),
        labels: a
            .labels
            .iter()
            .map(|l| t::Label {
                name: l.name.clone(),
                score: l.score,
            })
            .collect(),
        reason: a.reason.clone(),
        producer: t::Producer {
            annotator: a.producer.annotator.clone(),
            model: a.producer.model.clone(),
            rubric: a.producer.rubric.clone(),
        },
        created: a.created,
        extensions: a
            .extensions
            .iter()
            .map(|f| t::Field {
                name: f.name.clone(),
                value: f.value.clone(),
            })
            .collect(),
    }
}

fn verdict_wire(v: Verdict) -> t::Verdict {
    match v {
        Verdict::WorthIt => t::Verdict::WorthIt,
        Verdict::NotWorthIt => t::Verdict::NotWorthIt,
        Verdict::Undecided => t::Verdict::Undecided,
    }
}

/// An error from `state` or `settings`: the daemon's refusal of the grant
/// (its own `state denied: `/`settings denied: ` words, from
/// `host/src/owned_state.rs`) is `denied`; anything else is `failed`.
fn error_of(e: String) -> t::Error {
    if e.starts_with("state denied: ") || e.starts_with("settings denied: ") {
        t::Error::Denied(e)
    } else {
        t::Error::Failed(e)
    }
}

fn outcome(subject: &str, status: t::Status, detail: Option<String>) -> t::Outcome {
    t::Outcome {
        subject: subject.to_string(),
        status,
        annotation: None,
        source: None,
        verdict: None,
        detail,
    }
}

fn annotated(rubric: &Rubric, a: &Annotation, source: t::Source) -> t::Outcome {
    t::Outcome {
        subject: a.subject.clone(),
        status: t::Status::Annotated,
        annotation: Some(to_wire(a)),
        source: Some(source),
        verdict: Some(verdict_wire(rubric.verdict(&a.labels))),
        detail: None,
    }
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ==============================================================================
// The rubric and the annotator id
// ==============================================================================

impl Annotator {
    /// The rubric in force, from the owner's settings. A component the
    /// daemon did not ship has none and gets `failed`.
    fn rubric(&self) -> Result<Rubric, t::Error> {
        let values = settings::get(&self.grant).map_err(error_of)?;
        let settings: Vec<(String, Setting)> = values
            .into_iter()
            .filter_map(|input| {
                let value = match input.value {
                    ActualInput::Str(s)
                    | ActualInput::Select(s)
                    | ActualInput::Secret(s)
                    | ActualInput::Datetime(s) => Setting::Text(s),
                    ActualInput::Boolean(b) => Setting::Flag(b),
                    ActualInput::Number(n) => Setting::Number(n),
                    _ => return None,
                };
                Some((input.name, value))
            })
            .collect();
        Rubric::from_settings(&settings).map_err(t::Error::Failed)
    }

    /// The annotator id for `space`: minted once from `wasi:random` and kept
    /// in that space. Per holder unless the user turned `shared-store` on: one
    /// id for every principal would let two web origins compare it and
    /// learn they are talking to the same person. With sharing on, the
    /// provider space's id (the user chose to share). Never the daemon's
    /// broker identity, which is also its network address.
    fn annotator(&self, space: Space) -> Result<String, t::Error> {
        thread_local! {
            static CACHED: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
        }
        // A holder space is reached through a grant; a grant is one principal's.
        let slot = match space {
            Space::Provider => "provider".to_string(),
            Space::Holder => format!("holder|{}", self.grant),
        };
        if let Some(id) = CACHED.with(|c| c.borrow().get(&slot).cloned()) {
            return Ok(id);
        }
        let key = vec![ANNOTATOR_KEY.to_string()];
        let stored = state::get(&self.grant, space, &key).map_err(error_of)?;
        let id = match stored.into_iter().next().flatten() {
            Some(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            None => {
                let mut seed = [0u8; 16];
                getrandom::fill(&mut seed)
                    .map_err(|e| t::Error::Failed(format!("annotator id: {e}")))?;
                let id: String = std::iter::once("an-".to_string())
                    .chain(seed.iter().map(|b| format!("{b:02x}")))
                    .collect();
                // Best effort: a full space keeps the call working, with an id
                // that is minted again next time.
                let _ = state::set(
                    &self.grant,
                    space,
                    &[(ANNOTATOR_KEY.to_string(), id.clone().into_bytes())],
                    None,
                );
                id
            }
        };
        CACHED.with(|c| c.borrow_mut().insert(slot, id.clone()));
        Ok(id)
    }

    /// When the rubric version changed since `space` last saw it, delete
    /// the previous version's rows (annotations, failed and in-flight
    /// marks), then record the current one.
    fn rotate(&self, space: Space, version: &str) -> Result<(), t::Error> {
        let key = vec![VERSION_KEY.to_string()];
        let seen = state::get(&self.grant, space, &key)
            .map_err(error_of)?
            .into_iter()
            .next()
            .flatten();
        if seen.as_deref() == Some(version.as_bytes()) {
            return Ok(());
        }
        if let Some(old) = seen {
            let old = String::from_utf8_lossy(&old).into_owned();
            for prefix in version_prefixes(&old) {
                state::delete_prefix(&self.grant, space, &prefix).map_err(error_of)?;
            }
        }
        // Best effort: a full space still answers from what it holds.
        let _ = state::set(
            &self.grant,
            space,
            &[(VERSION_KEY.to_string(), version.as_bytes().to_vec())],
            None,
        );
        Ok(())
    }
}

// ==============================================================================
// Claims: one payer per item
// ==============================================================================

// Every concurrent call on a grant runs in this one instance, so a set of
// claimed keys in memory is checked and taken with no host call in between:
// two calls that both missed the store cannot both claim an item. The
// stored `p/` mark (sixty seconds) carries the same claim to calls this
// instance does not see (another grant of the same principal; after a
// restart). A claim is keyed by the space it is for: in the `holder` space
// by the grant, so one principal's work never shows as "pending" to another.

thread_local! {
    static CLAIMS: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
}

/// Claims held by one call, released when it ends however it ends.
struct Claims(Vec<String>);

impl Claims {
    /// Take `key` unless another call holds it.
    fn take(&mut self, key: String) -> bool {
        let fresh = CLAIMS.with(|c| c.borrow_mut().insert(key.clone()));
        if fresh {
            self.0.push(key);
        }
        fresh
    }

    fn release(&mut self, key: &str) {
        CLAIMS.with(|c| c.borrow_mut().remove(key));
        self.0.retain(|k| k != key);
    }
}

impl Drop for Claims {
    fn drop(&mut self) {
        CLAIMS.with(|c| {
            let mut c = c.borrow_mut();
            for k in &self.0 {
                c.remove(k);
            }
        });
    }
}

// ==============================================================================
// The model call
// ==============================================================================

/// Why a batch has no answers.
enum BatchError {
    /// Inference refused it (a budget clause, a model the grant does not
    /// allow, no inference grant): the gate's sentence.
    Denied(String),
    Failed(String),
}

impl BatchError {
    /// An `Err` from `inference.open`/`complete`: a refusal only in the
    /// gate's own words (see `annotate_core::refusal`).
    fn of(e: String) -> Self {
        if is_refusal(&e) {
            BatchError::Denied(e)
        } else {
            BatchError::Failed(e)
        }
    }
}

/// Ask the model about one batch of draft lines: one slot per line.
async fn ask(
    session: &inference::Session,
    rubric: &Rubric,
    lines: &[String],
) -> Result<Vec<Option<Answer>>, BatchError> {
    let request = inference::CompletionRequest {
        model: rubric.model.clone(),
        messages: vec![inference::Message {
            role: "user".to_string(),
            content: lines.join("\n"),
            tool_calls: Vec::new(),
            tool_call_id: None,
        }],
        tools: Vec::new(),
        max_tokens: max_tokens(lines.len()),
        // None: current Claude models refuse a non-default temperature; the
        // system prompt asks for determinism instead.
        temperature: None,
        system: Some(system_prompt(rubric)),
    };
    let bound = request.max_tokens;
    let reader = session.complete(request).await.map_err(BatchError::of)?;
    let reply = read_frames(&reader.collect().await);
    // An error frame is the provider's (an HTTP status, an overload, no
    // answer), never the gate's: a failure, whatever its words, tagged as
    // the provider's so a reader can tell it from a reply that came and
    // could not be used (`refusal::PROVIDER`).
    if let Some(e) = reply.error {
        return Err(BatchError::Failed(format!("{PROVIDER}{e}")));
    }
    // Stopped at the bound (the output reached `max_tokens`): the reply's
    // last line is not recovered (m102 H9, `reply::parse_reply_cut`).
    let cut = reply
        .usage
        .is_some_and(|(_, output)| output >= u64::from(bound));
    Ok(parse_reply_cut(
        &reply.text,
        lines.len(),
        &rubric.label_names(),
        cut,
    ))
}

// ==============================================================================
// The session
// ==============================================================================

impl GuestSession for Annotator {
    async fn rubric(&self) -> Result<t::RubricInfo, t::Error> {
        let rubric = Annotator::rubric(self)?;
        Ok(t::RubricInfo {
            version: rubric.version(),
            labels: rubric.label_names(),
            model: rubric.model.clone(),
        })
    }

    async fn annotate(
        &self,
        items: Vec<t::Item>,
        mode: t::Mode,
    ) -> Result<Vec<t::Outcome>, t::Error> {
        let items: Vec<annotate_core::Item> = items.into_iter().map(to_core).collect();
        check_limits(&items).map_err(t::Error::Invalid)?;
        let rubric = Annotator::rubric(self)?;
        let version = rubric.version();
        let space = if rubric.shared_store {
            Space::Provider
        } else {
            Space::Holder
        };
        self.rotate(space, &version)?;

        // What the store holds: the annotation, the failed mark, the
        // in-flight mark, for every item, in one read.
        let prepared: Vec<Prepared> = items.iter().map(prepare).collect();
        let keys = |f: fn(&str, &str, &str) -> String| -> Vec<String> {
            prepared
                .iter()
                .map(|p| f(&version, &p.subject, &p.content))
                .collect()
        };
        let (a_keys, f_keys, p_keys) = (keys(annotation_key), keys(failed_key), keys(pending_key));
        let all: Vec<String> = a_keys
            .iter()
            .chain(f_keys.iter())
            .chain(p_keys.iter())
            .cloned()
            .collect();
        let found = state::get(&self.grant, space, &all).map_err(error_of)?;
        let n = prepared.len();
        let at = |i: usize| found.get(i).cloned().flatten();

        let mut outcomes: Vec<Option<t::Outcome>> = vec![None; n];
        let mut misses = Vec::new();
        // Hits whose labels came from a batch and whose verdict would act:
        // judged alone before that verdict is returned (`complete`), or
        // `pending` when this call may not ask a model.
        let mut unconfirmed = Vec::new();
        // The same item twice in one call is one item: its first copy is
        // annotated (claimed, paid for once) and every later copy gets the
        // same outcome.
        let mut first: HashMap<&str, usize> = HashMap::new();
        let mut copies: Vec<(usize, usize)> = Vec::new();
        for (i, p) in prepared.iter().enumerate() {
            if let Some(&f) = first.get(a_keys[i].as_str()) {
                copies.push((i, f));
                continue;
            }
            first.insert(a_keys[i].as_str(), i);
            let hit = at(i)
                .and_then(|bytes| Annotation::decode(&bytes).ok())
                .filter(|a| a.content == p.content);
            // A hit that must be confirmed falls through to the marks: a
            // confirmation that had no answer, or one in flight, holds it
            // like a miss.
            let confirm = hit.as_ref().is_some_and(|a| must_confirm(&rubric, a));
            outcomes[i] = if let Some(a) = hit.as_ref().filter(|_| !confirm) {
                Some(annotated(&rubric, a, t::Source::Store))
            } else if at(n + i).is_some() {
                Some(outcome(
                    &p.subject,
                    t::Status::Failed,
                    Some("the model gave no answer for this item in the last ten minutes".into()),
                ))
            } else if at(2 * n + i).is_some() {
                Some(outcome(
                    &p.subject,
                    t::Status::Pending,
                    Some("another call is annotating this item".into()),
                ))
            } else if mode == t::Mode::Stored {
                Some(outcome(
                    &p.subject,
                    t::Status::Pending,
                    confirm.then(|| AWAITING_CONFIRMATION.to_string()),
                ))
            } else if confirm {
                unconfirmed.push(i);
                None
            } else {
                misses.push(i);
                None
            };
        }

        if !misses.is_empty() || !unconfirmed.is_empty() {
            self.complete(
                &rubric,
                &version,
                space,
                &prepared,
                Keys {
                    a: &a_keys,
                    f: &f_keys,
                    p: &p_keys,
                },
                misses,
                unconfirmed,
                &mut outcomes,
            )
            .await;
        }
        for (i, f) in copies {
            outcomes[i] = outcomes[f].clone();
        }
        Ok(outcomes
            .into_iter()
            .zip(prepared.iter())
            .map(|(o, p)| {
                o.unwrap_or_else(|| {
                    outcome(&p.subject, t::Status::Failed, Some("not annotated".into()))
                })
            })
            .collect())
    }
}

/// Every item's key, by kind (`annotate_core::record`): the annotation, the
/// failed mark, the in-flight mark.
struct Keys<'a> {
    a: &'a [String],
    f: &'a [String],
    p: &'a [String],
}

/// Where an item still to be answered by a model goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    /// Into a batch with the other misses.
    Batch,
    /// Straight to a call of its own: its stored labels came from a batch
    /// and their verdict would act.
    Alone,
}

/// One item on its way to a model: its index in the call, its draft (the
/// rules' labels and reason, the prior the model corrects) and where it
/// goes.
struct Asking {
    i: usize,
    labels: Vec<Label>,
    reason: String,
    next: Next,
}

impl Annotator {
    /// Annotate the items at `misses`, and confirm the stored ones at
    /// `unconfirmed`: rules first, then the model in batches, then alone for
    /// every answer from a batch whose verdict would act (at most
    /// [`MAX_CONFIRMATIONS`], together), storing every answer that stands.
    /// Never fails the call: what goes wrong is the affected items' outcome,
    /// and the stored hits already in `outcomes` stand. Every write here is
    /// best effort except the answers' (whose failure the outcome reports).
    #[allow(clippy::too_many_arguments)]
    async fn complete(
        &self,
        rubric: &Rubric,
        version: &str,
        space: Space,
        prepared: &[Prepared],
        keys: Keys<'_>,
        misses: Vec<usize>,
        unconfirmed: Vec<usize>,
        outcomes: &mut [Option<t::Outcome>],
    ) {
        let annotator = match self.annotator(space) {
            Ok(id) => id,
            Err(e) => {
                let why = match e {
                    t::Error::Denied(s) | t::Error::Invalid(s) | t::Error::Failed(s) => s,
                };
                for i in misses.into_iter().chain(unconfirmed) {
                    outcomes[i] = Some(outcome(
                        &prepared[i].subject,
                        t::Status::Failed,
                        Some(why.clone()),
                    ));
                }
                return;
            }
        };
        // Every record says how its labels were judged: `batch` is the number
        // of items in the model call they came from (0: the rules).
        let record =
            |i: usize, labels: Vec<Label>, reason: String, model: &str, batch: usize| Annotation {
                subject: prepared[i].subject.clone(),
                content: prepared[i].content.clone(),
                labels,
                reason,
                producer: Producer {
                    annotator: annotator.clone(),
                    model: model.to_string(),
                    rubric: version.to_string(),
                },
                created: now(),
                extensions: vec![batch_extension(batch)],
            };
        let mut store: Vec<(usize, Annotation)> = Vec::new();

        // Rules first: an item whose every label a rule decided needs no
        // model, and no neighbour can have steered it.
        let mut asking: Vec<Asking> = Vec::new();
        let wanted = misses
            .into_iter()
            .map(|i| (i, Next::Batch))
            .chain(unconfirmed.into_iter().map(|i| (i, Next::Alone)));
        for (i, next) in wanted {
            let (labels, reason) = draft(rubric, &prepared[i]);
            if decided_by_rules(rubric, &labels) {
                store.push((i, record(i, labels, reason, "rules", 0)));
            } else {
                asking.push(Asking {
                    i,
                    labels,
                    reason,
                    next,
                });
            }
        }

        // Claim what is left, then look again: a call that finished between
        // our read and our claim has stored its answer by now (and an answer
        // from a batch that would act is still to be confirmed).
        let mut claims = Claims(Vec::new());
        let claim_of = |i: usize| match space {
            Space::Provider => format!("provider|{}", keys.a[i]),
            Space::Holder => format!("{}|{}", self.grant, keys.a[i]),
        };
        let mut claimed: Vec<Asking> = Vec::new();
        for a in asking {
            if claims.take(claim_of(a.i)) {
                claimed.push(a);
            } else {
                outcomes[a.i] = Some(outcome(
                    &prepared[a.i].subject,
                    t::Status::Pending,
                    Some("another call is annotating this item".into()),
                ));
            }
        }
        if !claimed.is_empty() {
            let again: Vec<String> = claimed.iter().map(|a| keys.a[a.i].clone()).collect();
            // A failed read is no hit: the item is asked again, not lost.
            let found =
                state::get(&self.grant, space, &again).unwrap_or_else(|_| vec![None; again.len()]);
            let mut still = Vec::new();
            for (mut a, bytes) in claimed.into_iter().zip(found) {
                match bytes.and_then(|b| Annotation::decode(&b).ok()) {
                    Some(hit) if !must_confirm(rubric, &hit) => {
                        outcomes[a.i] = Some(annotated(rubric, &hit, t::Source::Store));
                        claims.release(&claim_of(a.i));
                    }
                    Some(_) => {
                        a.next = Next::Alone;
                        still.push(a);
                    }
                    None => still.push(a),
                }
            }
            claimed = still;
        }
        if !claimed.is_empty() {
            let marks: Vec<(String, Vec<u8>)> = claimed
                .iter()
                .map(|a| (keys.p[a.i].clone(), b"1".to_vec()))
                .collect();
            // Best effort, like the failed marks: a full space still pays
            // once per call (the in-memory claim), only not across grants.
            let _ = state::set(&self.grant, space, &marks, Some(PENDING_TTL));
        }

        // The model, one batch at a time. The inference session is opened
        // with this session's own grant; the daemon substitutes the delegated
        // inference grant.
        let mut failed_marks = Vec::new();
        // Batch answers that would act: stored, never an outcome.
        let mut held: Vec<(usize, Annotation)> = Vec::new();
        let mut session: Option<Result<inference::Session, String>> = None;
        let batched: Vec<&Asking> = claimed.iter().filter(|a| a.next == Next::Batch).collect();
        let mut alone: Vec<&Asking> = claimed.iter().filter(|a| a.next == Next::Alone).collect();
        for batch in batched.chunks(rubric.batch.max(1)) {
            // A batch of one is stored as judged alone, so it is asked as a
            // confirmation is: without `context` (`alone_line`, critique
            // item 5).
            let lines: Vec<String> = match batch {
                [a] => vec![alone_line(&a.labels, &a.reason, &prepared[a.i])],
                _ => batch
                    .iter()
                    .enumerate()
                    .map(|(j, a)| draft_line(j, &a.labels, &a.reason, &prepared[a.i]))
                    .collect(),
            };
            let answers = match session.get_or_insert_with(|| inference::open(&self.grant)) {
                Ok(s) => ask(s, rubric, &lines).await,
                Err(e) => Err(BatchError::of(e.clone())),
            };
            match answers {
                Ok(answers) => {
                    for (a, answer) in batch.iter().zip(answers) {
                        match answer {
                            // Labels other items' text was beside, whose
                            // verdict would act: never returned, and the item
                            // asked again alone. The second answer replaces
                            // this one entirely, whatever it says. Until then
                            // it is stored as what it is, a batch answer
                            // (host review 12, H4): `must_confirm` holds such
                            // a row back as `pending`, so an item past the
                            // bound, or whose confirmation fails or is
                            // refused, costs one solo call next time instead
                            // of a batch slot and then a solo call.
                            Some(answer) if batch.len() > 1 && acts(rubric, &answer.labels) => {
                                held.push((
                                    a.i,
                                    record(
                                        a.i,
                                        answer.labels,
                                        answer.reason,
                                        &rubric.model,
                                        batch.len(),
                                    ),
                                ));
                                alone.push(a)
                            }
                            Some(answer) => store.push((
                                a.i,
                                record(
                                    a.i,
                                    answer.labels,
                                    answer.reason,
                                    &rubric.model,
                                    batch.len(),
                                ),
                            )),
                            None => {
                                outcomes[a.i] = Some(outcome(
                                    &prepared[a.i].subject,
                                    t::Status::Failed,
                                    Some("the model gave no answer for this item".into()),
                                ));
                                failed_marks.push((keys.f[a.i].clone(), b"1".to_vec()));
                            }
                        }
                    }
                }
                Err(BatchError::Denied(e)) => {
                    for a in batch {
                        outcomes[a.i] = Some(outcome(
                            &prepared[a.i].subject,
                            t::Status::Denied,
                            Some(e.clone()),
                        ));
                    }
                }
                Err(BatchError::Failed(e)) => {
                    for a in batch {
                        outcomes[a.i] = Some(outcome(
                            &prepared[a.i].subject,
                            t::Status::Failed,
                            Some(e.clone()),
                        ));
                    }
                }
            }
        }

        // Store what the rules and the batches decided before any
        // confirmation runs (host review 12, H3). A caller with a deadline
        // (an application's background call may allow sixty seconds) drops a call
        // whose confirmations are slow, and that ends this handler where it
        // stands: the batches were paid for, and answers stored only after
        // the solo round would be lost with it and paid again next load.
        // Two writes instead of one is the price.
        let decided = std::mem::take(&mut store);
        self.save(rubric, space, keys.a, &decided, &held, outcomes);
        if !failed_marks.is_empty() {
            // Best effort: without the mark the item is merely asked again.
            let _ = state::set(
                &self.grant,
                space,
                &std::mem::take(&mut failed_marks),
                Some(FAILED_TTL),
            );
        }

        // Alone: each item a verdict would act on, in a call of its own, all
        // of them at once (one more model round trip for the call, not one
        // per item). In feed order, so past the bound it is the items lowest
        // on the page that wait; they are `pending` (kept), their batch
        // answer is stored as one, and a later call judges them alone.
        // Whatever goes wrong here (no answer, a refusal, a failure) is that
        // item's outcome, never a verdict: the failure direction is keeping
        // the item.
        alone.sort_by_key(|a| a.i);
        let later = alone.split_off(alone.len().min(MAX_CONFIRMATIONS));
        for a in later {
            outcomes[a.i] = Some(outcome(
                &prepared[a.i].subject,
                t::Status::Pending,
                Some(format!(
                    "over this call's {MAX_CONFIRMATIONS} confirmations; a later call judges it alone"
                )),
            ));
        }
        if !alone.is_empty() {
            let results: Vec<Result<Vec<Option<Answer>>, BatchError>> =
                match session.get_or_insert_with(|| inference::open(&self.grant)) {
                    Ok(s) => {
                        let s: &inference::Session = s;
                        let calls = alone.iter().map(|a| {
                            let line = [alone_line(&a.labels, &a.reason, &prepared[a.i])];
                            async move { ask(s, rubric, &line).await }
                        });
                        join_all(calls.collect()).await
                    }
                    Err(e) => alone
                        .iter()
                        .map(|_| Err(BatchError::of(e.clone())))
                        .collect(),
                };
            for (a, result) in alone.iter().zip(results) {
                let subject = &prepared[a.i].subject;
                match result.map(|answers| answers.into_iter().next().flatten()) {
                    Ok(Some(answer)) => store.push((
                        a.i,
                        record(a.i, answer.labels, answer.reason, &rubric.model, 1),
                    )),
                    Ok(None) => {
                        outcomes[a.i] = Some(outcome(
                            subject,
                            t::Status::Failed,
                            Some("the model gave no answer for this item alone".into()),
                        ));
                        failed_marks.push((keys.f[a.i].clone(), b"1".to_vec()));
                    }
                    Err(BatchError::Denied(e)) => {
                        outcomes[a.i] = Some(outcome(subject, t::Status::Denied, Some(e)));
                    }
                    Err(BatchError::Failed(e)) => {
                        outcomes[a.i] = Some(outcome(subject, t::Status::Failed, Some(e)));
                    }
                }
            }
        }

        // Store the confirmations' answers and their failed marks.
        self.save(rubric, space, keys.a, &store, &[], outcomes);
        if !failed_marks.is_empty() {
            // Best effort: without the mark the item is merely asked again.
            let _ = state::set(&self.grant, space, &failed_marks, Some(FAILED_TTL));
        }
        // The in-flight marks go now that the answers are stored (each key is
        // fixed-length, so as a prefix it names itself alone).
        for a in &claimed {
            let _ = state::delete_prefix(&self.grant, space, &keys.p[a.i]);
        }
        drop(claims);
    }

    /// Store `answers` and `held` in one write and make each answer its
    /// item's outcome; a `held` row (a batch answer still to be judged
    /// alone) is stored only. An answer stands even when storing it does not
    /// (the outcome says so).
    fn save(
        &self,
        rubric: &Rubric,
        space: Space,
        a_keys: &[String],
        answers: &[(usize, Annotation)],
        held: &[(usize, Annotation)],
        outcomes: &mut [Option<t::Outcome>],
    ) {
        if answers.is_empty() && held.is_empty() {
            return;
        }
        let entries: Vec<(String, Vec<u8>)> = answers
            .iter()
            .chain(held)
            .map(|(i, a)| (a_keys[*i].clone(), a.encode()))
            .collect();
        let stored = state::set(&self.grant, space, &entries, None);
        for (i, a) in answers {
            let source = if a.producer.model == "rules" {
                t::Source::Rules
            } else {
                t::Source::Model
            };
            let mut o = annotated(rubric, a, source);
            if let Err(e) = &stored {
                o.detail = Some(format!("not stored: {e}"));
            }
            outcomes[*i] = Some(o);
        }
    }
}

bindings::export!(Component with_types_in bindings);
