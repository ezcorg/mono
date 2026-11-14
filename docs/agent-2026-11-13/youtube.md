# `youtube`: the plugin

Status: built (the `feed` layer and the plugin, 2026-11-14); fixtures
captured (2026-11-13, logged out, desktop and mobile); the live run in a
browser with a real model is next.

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
  `<` `>` `&` escaped as YouTube does (`\u003c` `\u003e` `\u0026`); mobile back into the `\x` string.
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
  as `\u003c` `\u003e` `\u0026`.
- Against `MANIFEST.json` every fixture's items match (ids in order,
  titles, channels, durations, views, ages, badges, kinds), except, as
  asserted: 12 collections skipped (6 + 4 in the rust search, 1 playlist
  in the live watch-next continuation, which REPORT.md counts as a video,
  1 in mobile watch-next), and the channel grid's items get the page's
  channel name where the manifest has none. Shorts posing as video
  renderers keep their duration (`0:31`); shelf Shorts and live have none.

## As built (the plugin)

`src/rust/witmproxy-plugin-ytfilter` (`ezco/ytfilter`, against
`witmproxy:plugin@0.0.9`), beside `feed`: `filter` (settings, the scopes,
what is asked about an item, what is done with a feed), `store` (keys and
records), `review` (the page), `text` (escaping), all pure and tested
natively; `guest` (wasm32 only) is the WIT around them. `Makefile` builds
and signs it; `src/scripts/check-ytfilter.sh` runs fmt, clippy (native and
`wasm32-wasip2`), the tests and the build. README.md says how to install it.

- **Manifest.** `handle-event(inbound-content)` on `www.`/`m.youtube.com`,
  the report's paths and content types; `handle-event(request)` for
  `/__witm/ytfilter/review` only; `annotator` with `allow:
  state.day_tokens < 500000` (the budget of the inference grant asked for
  on its behalf); `local-storage` with `allow` naming its prefixes `d/` and
  `s/`; `clock`; `logger`. Settings `mode` (a select, `remove` | `mark`) and
  `deadline-ms` (a number, default 1500, 0 to 6000). **Differs:** it also
  asks `handle-event(connect)` for the two hosts: witmproxy intercepts a
  connection only when some plugin's `connect` scope matches it, so
  without it no event for YouTube would arrive.
- **A response.** Buffered up to `feed::MAX_BODY_BYTES` (a larger one is
  relayed as it comes, unparsed); `Feed::parse`; no feed or no items: the
  original bytes. Each distinct id of YouTube's shape (11 characters of
  `[A-Za-z0-9_-]`; anything else is kept and never asked about) is looked
  up at `d/<rubric>/<id>`, the rubric being the version kept at
  `s/rubric`. The misses go in one `annotate(items, deadline-ms)` call, at
  most 64 (the annotate component refuses a larger call whole; the rest
  wait for the next load): subject `https://www.youtube.com/watch?v=<id>`,
  medium `video`/`short`/`live`, metadata `title`, `channel`,
  `duration-seconds`, `description` (the snippet), context `views`,
  `published`, `badges`, `surface`. Every `annotated` outcome is stored
  under the rubric version its annotation names, and that version becomes
  `s/rubric` when it changed; `pending`, `denied`, `failed`, `unavailable`
  and a `service-error` keep the item. `not-worth-it` is removed (or, in
  `mark`, its title prefixed `[clickbait 1000] `); then `encode`, checked
  by parsing it again, and set as the body.
- **The rubric version is learned from answers.** The plugin has no call
  that names the rubric in force without annotating, so after a change at
  the tray the old decisions are used until the next unseen item is
  annotated; from then on all are misses. Acceptable for a filter (one
  stale page), and costs no call on a fully decided page.
- **Escaping.** `text::clean` (drop C0/C1 controls, DEL, bidi embeddings,
  overrides and isolates, the marks, zero-width characters and the BOM;
  fold whitespace; cap the length) before the annotate call and every
  stored string; `text::for_log` (the same characters as `\u{…}`, quotes
  escaped) for log lines; `text::html` on the review page, which also sends
  `content-security-policy: default-src 'none'; style-src 'unsafe-inline'; …`.
  Keys are built only from a checked id and a checked rubric version.
- **Seeing it.** One `info` line per removal (`removed <id> "<title>"
  (clickbait=1000) on search: <reason>`), a `debug` summary per response,
  and a `warn` once per kind per event for each failure (`locate`,
  `annotator`, `annotate`, `storage`, `encode`, `denied`, `failed`,
  `unavailable`). The last 200 removals at `s/removals`, newest first, one
  entry per video (a reload moves it up instead of repeating it), shown by
  the review page. "The labels that made the verdict" are those scored 500
  or more, else the highest: the policy is private to icanhaz, so the
  plugin cannot know which clause fired.
- **Never panics.** The crate opts into the workspace's lints (no
  `unwrap`, `expect`, indexing or truncating casts; the feed layer's
  `as u32` became a saturating `json::index`). Every error path returns the
  event with the original body.
- **A8** (the feed review): a shelf is deleted only when the arrays its
  items sit in have no element left (`Shelf::lists`, recorded at parse from
  every item found in it, extracted or not), not when no extracted item is
  left; test `a_shelf_goes_only_when_its_array_is_empty`, written first.
- **The proof** is in witmproxy's suite, `plugins/ytfilter_tests.rs` (a
  child of `modes_tests`, beside `inference_tests.rs`), not beside
  noshorts' tests: the owned daemon, the `test-yes` consent that approves
  an annotator grant and the operator's hand on the rubric are that
  crate's private test scaffolding. witmproxy gains a dev-dependency on the
  plugin crate (its `feed` reader, which has no dependencies of its own, to
  read what the proxy sent), `test_utils::ytfilter_plugin_path`,
  `ServerHandle::new`, and a test-only `Served::annotate_calls`;
  `check-witmproxy.sh` builds the plugin. Under `child` (it passed under
`embedded` too, but that variant's load made the suite's other daemon
tests miss their control deadlines on a busy machine, so it is not kept): a
  stand-in YouTube on loopback serves the fixtures by name, the plugin's
  host clause is swapped for the stand-in's, the rubric is rules
  (`clickbait: caught on camera, disturbing, hip hop, dull`, model `echo`)
  and the policy `not-worth-it: clickbait >= 700`. Removed:
  `desktop-search-shocking.html` qIO-yiSFkHs, rBT6mAM3Y-Q, 7MLi9tH9YOI,
  FPagvrUAdPU, HL3aFl45HYY, uZPXSEz2Q1I (one annotate call; the reload makes
  none and is byte-identical); its JSON continuation 7MLi9tH9YOI,
  JV01lwh8whc, BJvOi5GshTA, NtwIzDAvW_U, 3SnSzbb4jo8;
  `mobile-search-knife.continuation.json` with `deadline-ms` 0 the fixture
  byte for byte, then after the background work KenhqQig9-o, eHzjPGSrMiY,
  84546w6UlP0; `mobile-search-knife.html` h6faatE8b9Q, Wk3scs5FqCY,
  84546w6UlP0; a synthetic continuation with `<script>`, `\u0007` and
  `\u202e` in a title, removed and shown escaped and cleaned on the review
  page (with `Love &amp; Hip Hop`); `mark` keeps all 45 items and prefixes
  the six; the daemon stopped, an unseen continuation passes through byte
  for byte (in 4 ms). A warm-up item comes first (the daemon's first call
  instantiates its component). A pass needing fresh answers that a loaded
  machine's daemon cannot give within its wait is checked to have failed
  open (the fixture byte for byte) and then filtered on the next load,
  and the test prints that it happened: alone it never does; under the
  whole suite on a load of 18 it did one run in four with a 5 s daemon
  deadline (now 8 s, `deadline-ms` 6000).
