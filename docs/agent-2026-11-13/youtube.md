# `youtube`: the plugin

Status: design; fixtures captured (2026-11-13, logged out, desktop and
mobile); not started (waits on `annotate` through witmproxy).

## Problem

Remove clickbait, low-effort and addictive items from YouTube's feeds, as
the user's rubric at icanhaz judges them, without breaking the page and
without holding it hostage to a model.

## What the responses are

From real captures (the method, the paths per renderer and the scrub are
in `src/rust/witmproxy-plugin-ytfilter/fixtures/REPORT.md`):

- Feeds arrive two ways: inline in the HTML document as `ytInitialData`,
  and as JSON from `POST /youtubei/v1/{search,next,browse}` for
  continuations and in-app navigation. Hosts `www.` and `m.`.
- Desktop's `ytInitialData` is a JSON object literal; mobile's is a
  single-quoted JS string with `\xHH` escapes that a later script
  `JSON.parse`s. The desktop watch page's player script continues after
  its JSON.
- Items are a zoo: `videoRenderer` (desktop search), `lockupViewModel`
  (desktop watch-next and channel grid; fields positional),
  `videoWithContextRenderer` and `compactVideoRenderer` (mobile),
  `shortsLockupViewModel` inside `gridShelfViewModel` shelves, sometimes
  wrapped in `richItemRenderer`. Shorts also pose as ordinary videos.
- `/youtubei/v1/next` carries related videos **and comments**; only
  `targetId` (`watch-next-feed` / `comments-section`) tells them apart.
- Removing an item is deleting its element from its array: tested in a
  real browser on search and a channel grid (133 items out, no errors, no
  gaps, the grid re-flows). The trailing `continuationItemRenderer` must
  stay. A thinner page asks for its continuation sooner.
- **Logged out, the home feed is empty** ("Try searching to get
  started"). The surfaces that work logged out are search, watch-next and
  a channel's Videos tab; the live run uses search and watch-next.
- noshorts is prior art for matching and for serving a plugin's own page,
  not for this: it never edits the JSON (it injects CSS and a DOM agent).

## Design

A new crate beside noshorts, `src/rust/witmproxy-plugin-ytfilter`
(`@ezco/ytfilter`), in two layers.

### `feed`: pure, tested natively against the fixtures

- **Locate** the payload: the body itself for JSON; for HTML, the
  `ytInitialData` assignment in either form, by scanning for the
  assignment and reading exactly one JSON value (or one JS string) from
  there, never to `</script>`. The rest of the document is not parsed and
  is passed through byte for byte.
- **Walk** the tree generically rather than by surface path: any array
  whose elements are objects keyed by a known item renderer (directly, or
  under `richItemRenderer.content`) is a feed list. Paths have changed
  under noshorts before; renderer names change less. Subtrees that are
  not feeds are skipped by name: anything under a continuation whose
  `targetId` is `comments-section`, `adSlotRenderer` (not this plugin's
  business), playlists and courses (TODO: annotate as collections).
- **Extract** per item: video id, title, channel, duration (text to
  seconds), description snippet, whether it is a Short or live; and,
  apart, what changes between loads: views, age, badges. One function per
  renderer type, each a table of paths from the report.
- **Remove** by id: delete from the array; a Shorts shelf left empty goes
  too; continuations and wrappers stay.
- **Re-encode** in the form it came in: desktop as compact JSON with
  `<` `>` `&` escaped as YouTube does; mobile back into the `\x` string.
  A payload nothing was removed from is returned as the original bytes,
  untouched.

### The plugin

For each matching response (`inbound-content`, scoped to the hosts, paths
and content types above):

1. Buffer the body; locate and extract. No items: pass through.
2. For each item, look in the plugin's own storage for a decision made
   under the rubric in force (`d/<rubric version>/<video id>`). A reload
   costs nothing, not even a call to icanhaz.
3. Annotate the rest in one batch: `annotator.annotate(items, wait-ms)`.
   The subject is `https://www.youtube.com/watch?v=<id>`; `metadata` is
   title, channel, duration and snippet; `context` is views, age, badges,
   Short/live and the surface.
4. Remove the items whose verdict is `not-worth-it`; remember every
   decision that came back; log one line per removal (title, labels,
   reason) and append it to a bounded list in storage.
5. Re-encode and send.

**Fail open, on a deadline.** `wait-ms` is the plugin's `deadline-ms`
setting, default **1500**. Anything not decided by then (`pending`, or
any `service-error`: icanhaz down, the grant revoked, the budget spent)
is kept, and the response goes out. A model takes a few seconds for a
batch of twenty, so on a cold store the first page of a feed passes
through untouched while witmproxy finishes the work in the background;
the next continuation or reload is filtered from the store. A page is
never held longer than the deadline plus the rewrite. Errors in locating
or re-encoding (YouTube changed something) pass the original bytes
through and log once per kind.

**Seeing what it did.** Besides the log: `GET
https://www.youtube.com/__witm/ytfilter/review` (a request event the
plugin answers itself, as noshorts answers its score endpoint) renders
the last removals: title, channel, labels with scores, the reason, when,
and a link to the video. Setting `mode` to `mark` keeps every item and
prefixes the title of what would have been removed with its labels: a dry
run, and the "before" of a before-and-after.

Settings (the manifest's declared configuration, edited at the tray when
witmproxy is on icanhaz): `mode` (`remove` | `mark`), `deadline-ms`.
What counts as not worth it is **not** a plugin setting: it is the user's
rubric and policy at icanhaz, the same for every consumer.

Capabilities asked for: `handle-event` for `inbound-content` (the scope
above) and for `request` (its own review path only); `annotator`;
`local-storage` scoped to its two key prefixes; `clock`; `logger`.

## Alternatives

- **Hide in the DOM, as noshorts does.** The item still arrives, renders,
  and is hidden by a script the page can race; and it needs an injected
  agent. Editing the data is cleaner and works for in-app navigation the
  same way.
- **Hold the page until the model answers.** Seconds of blank page on
  every cold feed. The deadline and the background fill give the same
  result one load later.
- **Per-surface JSON paths.** Exact, and broken by the next layout
  experiment.
- **Thresholds in the plugin.** Then two consumers of the same rubric
  disagree about the same video.

## Hostile parties

- **A hostile video title** is content, and goes to the model as data in
  a batch with its neighbours (annotate.md says what it can and cannot
  do). It cannot reach the plugin's storage or the user's policy.
- **A hostile plugin** in this plugin's place: its grants are an
  annotator grant and its delegated inference grant (budgeted), its own
  storage and its event scope, each visible and revocable at icanhaz.
- **YouTube** changing its markup: the plugin fails open.
- **The review page** is served only for the plugin's own path on
  YouTube's origin, to the user's browser; titles are HTML-escaped.

## Proof

- `feed`, native, on every fixture: the items extracted equal the
  fixture manifest's (ids, titles, channels, counts); removing a chosen
  set yields a payload that parses, lacks exactly those ids and keeps its
  continuation; with nothing removed the bytes are identical; comments
  are never touched.
- the fixtures through the plugin in witmproxy, `echo` backend, a rubric
  whose rules name phrases present in the fixtures: the expected ids are
  gone on the second pass and present (fail open) on the first when the
  deadline is zero; with icanhaz stopped everything passes through.
- live, in Chromium through witmproxy in this VM, real model: search and
  watch-next, a before and after screenshot, the labels given, the
  tokens in the ledger.

## Critique

(the code critique, when built)

## As built (feed)

`src/rust/witmproxy-plugin-ytfilter`, module `feed` (no run-time
dependencies; `quickcheck` and `serde_json` for tests only):

- `Feed::parse(content_type, body) -> Result<Option<Feed>, FeedError>`;
  `items() -> &[Item]`; `remove(&HashSet<String, S>) -> usize` (items
  removed; an emptied Shorts shelf goes too, uncounted);
  `mark(id, prefix) -> bool`; `encode(self) -> Vec<u8>`.
  `Item { id, title, channel, duration_seconds, snippet, kind, views, age,
  badges, renderer }`, `ItemKind { Video, Short, Live }`,
  `FeedError { Syntax, TooDeep, InvalidUtf8 }` (each with a byte offset),
  `MAX_BODY_BYTES` (8 MiB).
- **Numbers and key order: a raw representation.** The parser
  (`feed/json.rs`) keeps every value's source span; `encode` copies every
  untouched subtree verbatim and rewrites only the containers on the path
  to an edit, compactly. Numbers, key order and string escapes therefore
  come back as YouTube wrote them, without `serde_json`'s
  `preserve_order`/`arbitrary_precision`, which Cargo would unify into
  every workspace member's `serde_json` (and `arbitrary_precision` breaks
  numbers under `#[serde(flatten)]`, used in witmproxy's CLI).
- Locate: only an assignment that opens a `<script>` counts
  (`var ytInitialData =`, and the older `window["ytInitialData"] =`), so
  text inside a payload cannot fake one. Mobile's `\x` literal is decoded
  and re-encoded by `feed/js_string.rs`, byte-identical on every mobile
  fixture.
- Walk: any array element keyed by an item renderer (directly or under
  `richItemRenderer.content`) is an item; shelves are
  `gridShelfViewModel`, `reelShelfRenderer`, `richShelfRenderer` (also
  under `richSectionRenderer.content`). Skipped: any object whose
  `targetId` is `comments-section`; ads (`adSlotRenderer`,
  `searchPyvRenderer`); collections (non-video lockups, playlist, mix and
  channel renderers; TODO); `engagementPanels`, `frameworkUpdates`,
  `responseContext`, `topbar`.
- `mark` prefixes the title's first string and every `label` /
  `accessibilityText` in the renderer that begins with the title (2 places
  per item on desktop, 3 on mobile); the prefix is JSON-escaped with `<>&`
  as `<>&`.
- Against `MANIFEST.json` every fixture's items match (ids in order,
  titles, channels, durations, views, ages, badges, kinds), except, as
  asserted: 12 collections skipped (6 + 4 in the rust search, 1 playlist
  in the live watch-next continuation, which REPORT.md counts as a video,
  1 in mobile watch-next), and the channel grid's items get the page's
  channel name where the manifest has none. Shorts posing as video
  renderers keep their duration (`0:31`); shelf Shorts and live have none.
