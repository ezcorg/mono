# `annotate`: labelling arbitrary content, as a capability

Status: design, before critique. Decision 8 of the brief.

## Problem

"Given my stated (and inferred) goals and preferences, and general
heuristics about what content is nourishing for humans to consume, is this
content worth my time and attention?" YouTube feed items now, any internet
content later; later still, annotations shared between people so the work
is not repeated. witmproxy's `annotator-client.annotate` is an empty stub.

The capability belongs in icanhaz and not in witmproxy because the answer
is the user's, not the proxy's: a reader app, a mail filter and a browser
extension should ask the same question of the same rubric and reuse each
other's answers.

## Design

### Shape

A store component, `capabilities/annotate`, authored as `icanhaz
capability new` scaffolds one, registered in the store at daemon start
like the shipped ones. It exports `icanhaz:annotate/annotate@0.1.0` and
imports `icanhaz:nocap/inference` (under a grant delegated by the
requester), plus two small host interfaces added for any component:
`icanhaz:nocap/state` and `icanhaz:nocap/settings`.

```wit
package icanhaz:annotate@0.1.0;

interface types {
  /// One piece of an item's content. More cases come later (a frame, an
  /// audio clip); a consumer ignores cases it does not know.
  variant part {
    text(string),
    /// A transcript or captions, kept apart from `text` so a rubric can
    /// weigh what is said against what is claimed.
    transcript(string),
    image(blob),
  }
  record blob { media-type: string, data: list<u8> }

  /// `title`, `channel`, `duration-seconds`, `published`, `views`, …
  /// Open-ended on purpose: the rubric reads what is there.
  record field { name: string, value: string }

  record item {
    /// The stable, host-independent name of what is annotated: a canonical
    /// URL (`https://www.youtube.com/watch?v=dQw4w9WgXcQ`) or, for content
    /// with no address, `sha256:<hex>` of its bytes. The annotation is
    /// keyed and exchanged by this; two hosts that see the same thing must
    /// derive the same key, so the *caller* canonicalises (it knows the
    /// site) and the capability only normalises (lowercased scheme and
    /// host, no fragment).
    subject: string,
    /// A hint for the rubric: `video`, `article`, `post`, `comment`.
    medium: string,
    metadata: list<field>,
    parts: list<part>,
  }

  record label {
    /// A name the rubric declares (`clickbait`, `low-effort`, `addictive`,
    /// `nourishing`).
    name: string,
    /// 0.0 (does not apply) to 1.0 (certainly applies).
    score: f32,
  }

  /// Who or what produced an annotation.
  record producer {
    /// The annotator's identity: the daemon's public key (base64url
    /// Ed25519), the same key that signs certificates.
    annotator: string,
    /// The model, as the provider names it; `rules` when no model ran.
    model: string,
    /// The rubric's version: a hash over everything that shapes the
    /// answer (see below). Two annotations with the same subject, rubric
    /// and model are the same judgement.
    rubric: string,
  }

  /// The record. Self-contained: everything needed to interpret, cache,
  /// sign and exchange it is in it.
  record annotation {
    subject: string,
    /// `sha256:<hex>` over the canonical encoding of the item that was
    /// judged (medium, metadata sorted by name, parts in order). An
    /// annotation is a statement about *this content* under that name: a
    /// reader holding different content for the same subject can tell.
    content: string,
    labels: list<label>,
    /// One or two sentences, for a human.
    reason: string,
    producer: producer,
    /// Unix seconds.
    created: u64,
    /// Ed25519 by `producer.annotator` over the canonical encoding of the
    /// fields above (defined in this note). Absent until sharing is built;
    /// present in the type now so adding it is not a new version.
    signature: option<list<u8>>,
  }

  variant outcome {
    /// `fresh` is false when it came from the store: no model was called.
    annotated(tuple<annotation, bool>),
    /// This item could not be annotated; the others in the batch stand.
    failed(string),
  }

  record rubric-info {
    version: string,
    labels: list<string>,
    model: string,
  }

  variant error {
    /// Inference is not granted to this session, or refused the call
    /// (a budget, a model the grant does not allow). The sentence is the
    /// gate's.
    denied(string),
    /// The model or the store failed.
    failed(string),
  }
}

interface annotate {
  use types.{item, outcome, annotation, rubric-info, error};

  resource session {
    /// Annotate a batch: one outcome per item, in order. Items already
    /// annotated under the rubric in force come from the store; the rest
    /// go to the model in as few calls as the batch size allows.
    annotate: async func(items: list<item>) -> result<list<outcome>, error>;
    /// What this holder's earlier `annotate` calls stored for these
    /// subjects under the rubric in force, without calling a model and
    /// without the content in hand.
    lookup: async func(subjects: list<string>) -> result<list<option<annotation>>, error>;
    /// The rubric in force, so a caller can key its own memory by it.
    rubric: async func() -> result<rubric-info, error>;
  }
  open: func(grant: string) -> result<session, string>;
}
```

### The rubric

Declared configuration (`ezco:ezcap/forms`), one instance, edited in the
tray like the inference backends:

| field | type | meaning |
|---|---|---|
| `goals` | str | the user's stated goals and preferences, in their words |
| `heuristics` | str | general guidance on what is worth attention (a default ships) |
| `labels` | str | one per line, `name: what it means` (default: clickbait, low-effort, addictive, nourishing) |
| `rules` | str | optional, one per line, `label: phrase, phrase, …`; a case-insensitive match on title or text gives the label a prior of 1.0 |
| `model` | str | the inference model to ask |
| `batch` | number | items per model call (default 20) |

`rubric.version` is `r1-` plus the first 16 hex of SHA-256 over the prompt
template version, `goals`, `heuristics`, `labels`, `rules` and `model`.
Editing the rubric changes the version, so old annotations stop being hits
without being deleted.

How a component declares configuration: it exports
`icanhaz:nocap/configurable.schema: func() -> list<input-schema>`; the
daemon calls it once when the component enters the store and registers
the result as a `single` declaration named for the interface. The values
reach the component through `icanhaz:nocap/settings.get(grant)`.

"Inferred" preferences are not built; the note for later is that they are
another input to the same rubric (a second `goals`-like field a different
capability writes), which the version hash already covers.

### The model call

One call per batch of uncached items. System prompt: the template, the
goals, the heuristics, the labels. User turn: one JSON object per line,
`{"i": 0, "medium": …, "metadata": {…}, "text": …, "prior": {"clickbait": 1.0}}`
(`prior` only where a rule matched). The model is asked for one line per
item, `{"i": 0, "labels": {"clickbait": 0.9, …}, "reason": "…"}`. Parsing
is line by line and tolerant; an item with no usable line falls back to
its rule prior (reason: the rule that matched), and with no prior is
`failed`.

This is also what makes the default tests deterministic: the `echo`
backend returns the user turn, whose lines carry `prior` and no `labels`,
so every item resolves to its rule prior, through the real inference path
with real token accounting.

Text sent to the model is truncated per item (2,000 characters of text,
8,000 of transcript); images are accepted by the interface and ignored by
this version. `max-tokens` is bounded by the batch size.

### The store

`icanhaz:nocap/state` gives a component a key-value store in the daemon's
encrypted store, reached only with a live grant of the interface the
component provides. It has two spaces: `shared`, owned by the interface
(`component/icanhaz:annotate/annotate@0.1.0`), and `holder`, owned by the
interface and the host of the grant's holder. The component never learns
who the holder is; the daemon picks the row.

- An annotation is stored in `shared` under
  `a/<rubric version>/<sha256(subject)>/<content digest>`. `annotate` hits
  only when subject **and content** match, so the store is the **user's**:
  every holder of an annotate grant on this daemon reuses what any other
  paid for (the second client reuses the proxy's work; the seed of
  sharing), and a caller that lies about a subject's content only ever
  stores an answer to its own lie.
- `lookup` has no content to match, so it reads an index in `holder`
  (`s/<rubric version>/<sha256(subject)>` → the content digest this holder
  last supplied): a holder sees its own earlier judgements by subject, never
  another's claim about that subject.

Canonical encoding for signing and exchange (not used yet): JSON with keys
in the order of the record, labels sorted by name, scores as decimal
strings with three places, no whitespace.

### Through witmproxy

`witmproxy:plugin/capabilities.annotator-client` (plugin WIT 0.0.9)
becomes `annotate(items) -> result<list<outcome>, service-error>` and
`lookup`, mirroring the types above. The grant is a component grant held
at the daemon for the plugin (`hosts.request-for`), with an inference
grant the plugin also holds delegated to it; `allow` on the inference
grant carries the budget (`state.day_tokens < N`). witmproxy opens one
session per plugin and forwards; the plugin never sees a token or a key.

`service-error` is new in the plugin WIT and shared with inference:

```wit
variant service-error {
  /// Not granted, revoked, or outside the grant's scope.
  capability(capability-error),
  /// icanhaz could not be reached, or did not answer within the deadline.
  unreachable(string),
  /// The provider answered with an error.
  failed(string),
}
```

## Not precluded: sharing

- The subject is host-independent and derived by a documented rule.
- The record names its producer (annotator key, model, rubric version)
  and has a place for a signature over a defined encoding.
- `lookup` is the read half of an exchange; the write half is an `import`
  of signed annotations from another annotator, stored beside one's own
  and distinguishable by `producer.annotator`. A rubric version from
  someone else's rubric is theirs; whether to trust it is a policy over
  `producer`, which a scope clause can already express.

## Alternatives

- **In witmproxy.** One consumer; no reuse; the rubric would be a plugin's.
- **A native provider in the daemon (Rust, not a component).** Faster to
  write; but then "applications compose capabilities" is untested where it
  matters, and nothing exercises a component holding state and
  configuration.
- **One item per call.** Forty model round trips per feed.
- **Free-form labels from the model.** Not comparable across items or
  shareable; the rubric declares the label set.
- **A numeric "worth my time" score alone.** The plugin needs to know
  *why* to explain a removal; labels carry that, and a caller can fold
  them into a score.

## Hostile parties

- **A hostile plugin** controls item content, so it controls part of the
  prompt: it can make the model mislabel *its own* items. It cannot poison
  another reader's view of a subject: `annotate` hits on subject and
  content digest together, and `lookup` reads only the caller's own
  index. It cannot spend past the inference grant's budget, and it cannot
  reach the rubric's text or another component's state.
- **A hostile local client** needs an annotate grant (consent) and an
  inference grant to delegate; with neither, nothing.
- **A hostile remote peer** the same, behind the hosts allowlist.
- **A hostile model output** is data: parsed as JSON lines, label names
  outside the rubric dropped, scores clamped, reason truncated to 280
  characters.

## Proof

- `echo`, a rubric with rules: a batch of items resolves to the rule
  labels; `state.tokens` on the inference grant rises once per batch.
- the same batch again: every outcome is a store hit and `state.tokens`
  does not move.
- the rubric edited: the version changes and the batch is fresh again.
- a budget clause on the inference grant denies the batch as `denied`.
- the `icanhaz` CLI (`icanhaz annotate …`), not witmproxy, annotates an
  item the plugin's run already paid for and gets a store hit; with other
  content under the same subject it does not; its `lookup` of that subject
  is empty (it never supplied it).

## Critique

(to be filled in)
