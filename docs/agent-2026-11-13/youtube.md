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
the next continuation or reload is filtered from the store. (A removal
takes one more, single-item round trip since mission 7, annotate.md "A
title cannot steer its neighbours": on a warm-ish store it is a little more
often `pending`, so kept, on the load that first sees it.) witmproxy's ten
seconds an event count from the start of `handle`, **the body's download
included** (host review m73, finding 2), and past them the page is lost.
So the plugin keeps its own time from the start of `handle`: a body still
arriving after 5 s is relayed unparsed (what was read, then the rest);
otherwise the call waits `min(deadline-ms, 10,000 − 1,500 margin − 2,000
stored-lookup allowance − elapsed)`, and is not made when that is under
100 ms. A page is so held at most the download, plus that wait, plus the
call's two-second allowance, plus the rewrite, within the ten seconds. Since
the host's half of finding 2, the relay of the rest is not counted in the
ten seconds: witmproxy cuts it only when no body chunk has moved for ten
seconds, or after ten minutes (`registry.rs`, `RELAY_CAP`), so a download
longer than ten seconds reaches the browser whole, when it ends. Errors in locating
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
  do). It cannot reach the plugin's storage or the user's policy. It
  **can** steer its neighbours' labels (host review m73, finding 3): items
  are labelled twenty to a model call, a title is text the model reads,
  so an uploader's title can raise a rival video's `clickbait` in the same
  batch and get it removed; and that verdict stays in icanhaz's store
  until the rubric changes. Fixed in annotate (mission 7; annotate.md, "A
  title cannot steer its neighbours"): an answer from a batch that would
  remove an item is asked again for that item alone, and that answer
  stands. What remains: a title can still lower its neighbours' labels (so
  one that deserved removal is kept: not observed in mission 9's hostile
  runs, and not excluded), and can spend up to twenty single-item calls
  an `annotate` call (eight until mission 9; annotate.md, "Bounded"),
  leaving the rest of that call's removals `pending`.
- **Another web page** can make the user's browser request YouTube (a
  cross-site `fetch`, `<img>`, `<iframe>`): its responses are not asked
  about (host review m73, finding 1). Only a request the user's own
  YouTube page made (`sec-fetch-site: same-origin`), the user made
  (`none`), or a link the user followed (a cross-site top-level
  navigation) is; at most `fresh-asks-per-minute` (256) videos not seen
  before are asked about a minute, so a loop of navigations is held to a
  person's browsing.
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

The design was not one of the three attacked before code (those were
grants, annotate and provided). The stream's one code critique was a
fresh Opus reviewer, read-only, on the plugin as landed (`e40d1c69`),
asked to attack the parser with hostile input, failing open and time,
decisions and storage, the review page, what leaves the plugin, the
manifest and the tests. It found nothing wrong in the parser's safety
(nesting capped, no panic path, arbitrary bytes property-tested), the
rewrite's byte fidelity, the payload boundary, the `mark` escaping, key
construction or the page's HTML escaping, and ten things that were
wrong:

| # | finding | kind |
|---|---|---|
| 1 | A policy change never reached a video already decided: the local store was keyed by a rubric version that leaves the policy out, and a decided item was never asked again. The README said the opposite. | correctness |
| 2 | Any script on youtube.com could `fetch` the review page: every removed title, label, reason and time. | security |
| 3 | The script-tag scan was quadratic on a crafted page (`<script ` a million times, one `>`): past the plugin's ten seconds, and witmproxy fails closed, so the page is lost. | page lost |
| 4 | Shelf lists were quadratic (270,000 one-item arrays). | page lost |
| 5 | Memory on a crafted body: the page's channel name cloned into every item; two path vectors per item. | page lost |
| 6 | One storage read per item with no cap, before the annotate wait; "never held longer than the deadline plus the rewrite" was false by two seconds and the storage time. | time |
| 7 | Outcomes matched to items by position: one missing outcome shifted every later decision onto the wrong video, stored for good. | correctness |
| 8 | Labels unbounded in count and size, into storage, the review page and the `mark` prefix. | security, small |
| 9 | The end-to-end test accepted "came back untouched, filtered next load" for every pass, so a plugin that never waited would pass. | tests |
| 10 | HEAD on the review path got a body; three doc comments with decoded escapes; a repeated JSON key read as its first where a browser takes the last; `mark` prefixing unrelated labels. | small |

What changed for each is under "After the code critique (the plugin)"
at the end of this note. The lead's two decisions: for 1, icanhaz is
asked on every response and the plugin's store is only for when the
daemon is unreachable (a refusal stops the filter), in place of a
time-to-live on local decisions, which would have made a policy edit
take effect "within ten minutes"; for 2, the page answers only a
navigation the user made, with the rest (a service worker; the proxy's
own origin) written down as unfinished.

## The live run

Chromium, driven through witmproxy in this VM, on the real site, logged
out, with `claude-haiku-5-5` behind icanhaz's `inference`. Run twice for
the record: first against a daemon started by hand (15:31Z, the branch at
`26163f1a`), then, after the maintainer's decision that in owned modes
the install is the consent (m70), in the default way: a daemon the proxy
owns, the default consent, the shipped rubric (17:28Z, at `6e74446d`).
The second is the one shown here. The scripts are
[`live/run.sh`](live/run.sh) and [`live/drive.js`](live/drive.js); the
records they wrote are [`live/record.json`](live/record.json) and, for
the first run, [`live/record-standalone.json`](live/record-standalone.json).

```sh
# after build-wasm.sh, cargo build of icanhazd, icanhaz and witm, and the plugin's make
ICANHAZ_ANTHROPIC_API_KEY=… docs/agent-2026-11-13/live/run.sh up     # or up-standalone
docs/agent-2026-11-13/live/run.sh drive "how to be productive" 6avJHaC3C2U
docs/agent-2026-11-13/live/run.sh down
```

**What ran.** `witm run --plugins-icanhaz child`, nothing else chosen:
the proxy starts its own `icanhazd`, which approves what the proxy's
installed plugins ask and nothing anyone else does. The model's key was
in the proxy's environment, which the child inherits by name. The rubric
was the shipped one, its policy included (`not-worth-it` when `clickbait`
or `addictive` is 700 or more, or `low-effort` 800 or more).
`witm plugin add` asked nobody and said what it granted:

```
Installed ezco/ytfilter 0.1.0:
  granted: handle_event_connect (when (connect.host() == "www.youtube.com") || (connect.host() == "m.youtube.com"))
  granted: handle_event_inbound_content (when ((request.host() == "www.youtube.com") || … "/youtubei/v1/next")))))
  granted: handle_event_request (when (… && (request.path() == "/__witm/ytfilter/review"))
  granted: annotator (allow state.day_tokens < 500000)
  granted: local_storage (allow (call.args.key.startsWith("d/")) || (call.args.key.startsWith("s/")))
  granted: clock (allow true)
  granted: logger (allow true)
```

The browser trusted the proxy's root and nothing else new
(`--ignore-certificate-errors-spki-list`).

**What happened.** The search page was loaded cold: the plugin had no
answers, waited its 1.5 s, and let the page through
([before](shots/youtube-search-before.jpg)) while the annotation went on
behind it (three model calls, the last answer 32 s after the page).
Reloaded a minute later, the feed came back without seven items
([after](shots/youtube-search-after.jpg)), and the plugin's page said
which and why ([review](shots/youtube-review.png)):

| removed | labels (of 1000) | the annotator's reason |
|---|---|---|
| How to Be So Productive it Feels ILLEGAL (Dan Martell) | clickbait 700 | Hyperbolic 'feels ILLEGAL' title and book and newsletter promotion, though the 18-minute long-form format and known author suggest some substantive content. Only the title and metadata are visible, so the nourishing score stays moderate. |
| #1 Productivity Hack (a Short) | clickbait 700, low-effort 700 | The title withholds the actual hack entirely, and the content is likely thin and mass-produced. |
| How to Be So Productive It Feels ILLEGAL (No Motivation Needed) (simple, actually) | clickbait 800 | Repeats the same 'feels ILLEGAL' hook as item 0, a curiosity-gap title with exaggerated framing. The 5-minute runtime and 'no motivation needed' angle add a little substance. |
| 🧅 The Secret To Unconventional Productivity (a Short) | clickbait 700 | Withholds the point behind a curiosity hook, and the emoji-led framing suggests the substance is unlikely to match. |
| The Secret to High Productivity (a Short) | clickbait 700 | A curiosity-gap title that withholds the point and implies a hidden trick the short likely doesn't offer. |
| The Smart Way to Get More Done in Less Time #productivity #lifehacks #mrbeast (a Short) | clickbait 700, low-effort 600 | The vague promise of 'the smart way' is padded with hashtags, including an unrelated celebrity tag. |
| how to STOP BEING LAZY and wasting your life away (no bs) + free schedule (fayefilms) | clickbait 700 | Sensational framing and a sponsor-heavy description suggest engagement bait over substantive insight. |

None of the seven was on the page after the reload
(`shown_after_although_removed` is empty in the record); the sponsored
results and everything else were untouched. The watch page of a
conference talk was loaded the same way: 21 recommendations (talks and
lectures), nothing judged not worth it, nothing removed. Each reload
brought a few results the first load had not, and one more model call
for them. No request failed at the proxy.

The first run, against a daemon started by hand with a policy of 700 on
all three labels, removed six of the same search (four of them among
these seven) and nothing from the watch page.

**A policy edit, live.** In the first run, with everything still
running, the policy was changed at the daemon to
`not-worth-it: clickbait >= 950` and the search loaded again: the five
of the six that YouTube offered again were all back on the page at the
first load
([`live/record-standalone-after-policy-edit.json`](live/record-standalone-after-policy-edit.json)),
decided from the stored labels. (The model was called again in that
pass, for results the earlier loads had not contained.)

**After the last review (m73), on the final plugin, 18:21Z to 18:36Z.**
Three checks in the default mode, with the daemon's logging on:

- *Another site's page.* From a page on example.com, three `no-cors`
  fetches of YouTube searches nobody had made
  ([`live/cross-site.js`](live/cross-site.js), `run.sh cross-site`): the
  browser got its opaque responses, the plugin was not woken (the scope
  refuses a request that does not say the user or YouTube's page made
  it), and the daemon made no model call: zero before, zero after.
- *The policy, edited on the owned daemon.* With the proxy running,
  `icanhaz capability configure annotate default policy='not-worth-it:
  clickbait >= 650' --daemon unix:<the child's socket>` (the operator's
  connection: the answer to the lead's question after m70). The next
  loads removed items scored 650 that the shipped policy would have
  kept, on both surfaces, with no model call for them.
- *A reply the daemon could not use.* On the first search of this
  session the model's replies carried no usable answer for most of the
  items (three calls, 13,279 tokens; why is not known: the daemon does
  not log a reply). The annotator marks such an item failed for ten
  minutes, the plugin keeps it, and the page was unfiltered for those
  ten minutes; at the eleventh the items were asked again, answered, and
  removed as in the earlier runs. This is the designed degradation and
  it held, but for ten minutes a user would have seen an unfiltered
  search and one warning in the proxy's log. A count of parsed lines per
  reply in the daemon's debug log would have said what happened
  (SESSION.md).

And one defect, found because the daemon was logging: every model call's
settle ended with `could not persist token spend … database is locked`.
The settle's correction of the provider's day figure was never written
while a persisted grant's counters were, so the stored day stayed at
the sum of the reservations (several times the real spend) and, after
a restart of the daemon, a `state.day_tokens` budget would run out
early: closed, not open. Fixed after this run (`8eb2e2ec`); inference.md,
"Found by the live run".

**The last run, on the final tree (20:39Z, with every fix above in).**
The default mode again, from clean state: five of the search's items
removed (logged by id, labels and surface only, the new default), none
shown after the reload, nothing judged on the watch page; five model
calls, 21,638 tokens; no failed write in the daemon's log and no error
in the proxy's.

**What it cost.** The default-mode run: six model calls for the two
surfaces, each loaded twice: 27,040 tokens settled against 63,614
reserved at admission (the daemon's debug line per call). The first run:
six calls and 28,097 tokens, ten and 41,966 with its policy pass. The checks after m73: 21 calls and 67,347
tokens, and 4,686 for an experiment beside them; the last run 21,638.
At claude-haiku-5-5's output price for every token, which overstates
it, 0.08 USD for all of it.

**What the runs found.**

- *The proxy.* On the first attempt the first search rendered and every
  reload, the watch page and the service worker script were 502s:
  YouTube's response headers pass 16 KiB, the HTTP/2 client's default
  limit, on all but the barest load. Fixed in witmproxy (`9f0bb3d0`,
  with a test that failed first); nothing to do with the plugin, and it
  would have broken YouTube under noshorts too.
- *The install.* The README's commands failed twice as first written (a
  select field written as text; `witm plugin add` before the proxy's
  first start). Corrected there; the underlying oddities are in
  SESSION.md.
- *A before/after difference proves nothing by itself.* Of some 35
  results, six or seven were not offered again a minute later with no
  proxy involved. The script therefore settles the page against the
  plugin's own list: what it says it removed must be absent, and is.
- *The model is not a ruler.* Across four runs of the same search the
  same day, Dan Martell's video scored under the threshold twice, 750
  once and 700 once; an earlier run removed a Gamers Nexus video from
  watch-next (clickbait 700, for a title with "Greed & Corruption" in
  it), which a person who knows the channel would not call clickbait. A
  threshold at 700 over scores the model gives in fifties is coarse, the
  annotator sees no thumbnail, and it judges the title more than the
  video. The review page is how a user finds such a call, the policy is
  how they move the line, and neither makes the judgement good: that is
  the rubric's work, and personal fit's (not built).
- *Not exercised live:* the tray (in the default mode there is no prompt
  by design; in the first run consent was `auto`; listing, narrowing and
  revoking at the tray are shown by its tests and screenshots, and "the
  annotator revoked at the daemon, the next response untouched" by the
  plugin's end-to-end test); mobile; a logged-in home feed.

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
  relayed as it comes, unparsed); `Feed::parse` (more than 2,000 items:
  not a feed; every string cut to 1 KiB); no feed or no items: the
  original bytes. The distinct ids of YouTube's shape (11 characters of
  `[A-Za-z0-9_-]`; anything else is kept and never asked about), at most
  64 (one annotate call's worth; the rest pass through), are **all** asked
  about in one `annotate(items, deadline-ms)` call: subject
  `https://www.youtube.com/watch?v=<id>`, medium `video`/`short`/`live`,
  metadata `title`, `channel`, `duration-seconds`, `description` (the
  snippet), context `views`, `published`, `badges`, `surface`. Outcomes
  are matched to items by subject (`filter::match_answers`); a count
  that differs, a subject not asked about or one answered twice drops the
  batch (passed through, nothing stored). `not-worth-it` is removed (or,
  in `mark`, its title prefixed `[clickbait 1000] `); then `encode`,
  checked by parsing it again, and set as the body.
- **icanhaz is the authority on the verdict, on every response** (fix
  round, finding 1, which replaced looking in the plugin's store first: a
  verdict kept there outlived a policy edit, since the rubric version
  leaves the policy out by design). A stored answer comes back from
  icanhaz at once and costs no model call. Every `annotated` outcome is
  kept at `d/<rubric>/<id>` (the version its annotation names, also kept
  at `s/rubric`), and used only when the call is `unreachable`: then the
  feed is filtered from memory. A refusal (`capability(…)`: denied or
  revoked), the provider's `failed`, or no annotator handed out: the
  response passes through untouched, nothing remembered is used.
  `pending`, `denied`, `failed`, `unavailable` for an item: it passes
  through, whatever was remembered.
- **The review page** answers only `GET` with `sec-fetch-site: none`,
  `sec-fetch-mode: navigate`, `sec-fetch-dest: document` (a navigation
  the user made; page scripts cannot set them), else the request goes on
  to YouTube unhandled (fix round, finding 2; `HEAD` too). Left: a
  service worker of the site sees the navigation's response. Next: serve
  it from the proxy's own origin.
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
  FPagvrUAdPU, HL3aFl45HYY, uZPXSEz2Q1I (the reload is asked about and
  answered from icanhaz's store: no model call, byte-identical); its JSON continuation 7MLi9tH9YOI,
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

### After the code critique (the plugin)

One round, ten findings (`m6-youtube-fix.md`), each with a test:

1. icanhaz decides every response (above); tests: a policy edit at the
   daemon (`clickbait >= 700` to `low-effort >= 700`) brings the six back
   and removes the `tankers` Short with no model call
   (`annotate_tasks_started` unchanged); the daemon stopped, the page
   decided before is filtered from the plugin's store; the annotator
   revoked at the daemon, the next response is the fixture byte for byte.
2. The review page for a navigation only; tests: a fetch without the
   headers, `same-origin`, a POST and a HEAD go on to the stand-in (its
   404); the page's headers; `serves_review` natively.
3. `locate` continues past each tag's `>`: an 8 MiB page of `<script `
   is linear.
4. A shelf's item arrays are a set: 40,000 one-item arrays are linear.
5. At most 2,000 items; every extracted string at most 1 KiB.
6. At most 64 items asked about, before any storage or annotate call;
   storage is read only when icanhaz is unreachable.
7. Outcomes matched by subject; a missing, extra, reordered, foreign or
   repeated one tested natively.
8. At most 16 labels of 64 bytes a decision.
9. The end-to-end tests fail when every pass (of several) that needed
   fresh answers fell back. Failing at two was tried and failed under the
   whole suite on a busy machine (two of six fell back).
10. A repeated JSON key reads as its last (a browser's `JSON.parse`), in
    lookups and in the walk; the decoded escapes in the docs; `mark` and
    short titles recorded as a limit. Also tested: a body over 8 MiB
    passes through untouched; seventy items, the match past 64 kept.

### After host review m73 (the plugin)

- **Who asks** (finding 1): `filter::requested_by_user` and the same
  condition in the content scope (`USER_CLAUSE`, over
  `request.headers()`, which an `inbound-content` scope sees: the cheapest
  refusal is not waking the plugin); the guest checks it again, as a scope
  can be widened at the tray. A missing `sec-fetch-site` is not asked
  about. The cap: `store::Asks`, a fixed window on the clock's minute at
  `s/asks` (at most twice the cap across a minute's boundary), setting
  `fresh-asks-per-minute` (default 256); "fresh" is "no decision stored",
  so seen videos are always asked; without storage nothing fresh is.
  Tests: another site's `<img>` of a search page and a request with no
  header come back as the fixture with no annotate call (the image failed
  first, with the condition switched off); a cross-site navigation is
  filtered; with the scope widened the guest still refuses; with a cap of
  five (the warm-up one), four of five fresh items go, the fifth stays,
  and stays on the reload while the four are answered again.
- **The event's time** (finding 2): `filter::annotate_wait`,
  `relay_unparsed` (pure, tested over the edges) and a `Timer` in the
  guest from the start of `handle`. Test: a body dribbled over 7 s comes
  back whole. The host's half followed (`wip/m73-host`): the event's
  timeout bounds `handle` alone, and a content plugin's relay after it is
  bounded by the body's progress (cut after ten seconds with no chunk
  moved, or ten minutes in all).
- **Finding 3** documented (above, and the README); the re-judge is in
  `src/apps/icanhaz/docs/next.md`.
- **Finding 7**: shelves count toward `MAX_ITEMS` with the items.
- **Privacy**: `log-removals` (`ids` by default: id, labels, surface;
  `full`; `off`); the README says what is stored, how long and who reads
  it.

## Mission 7: unreachable means unfiltered, and the page says so

Status: design (2026-11-16), then built ("As built", below). The
maintainer's answer to question 7 of mission 6.

### What changes in the plugin

- **icanhaz unreachable: the feed passes untouched.** The plugin no
  longer filters from its own store. `d/<rubric>/<id>` stays only as the
  "seen before" mark the fresh-asks cap needs; nothing reads a verdict
  from it.
- **Every response whose filter was not in force for a reason the user
  would want to know carries a notice**, one fixed sentence chosen by an
  enum in the plugin. Never text from the daemon, the model or the page.

| reason (`filter::Off`) | when | the sentence |
|---|---|---|
| `Unreachable` | the annotate call could not reach icanhaz | `ytfilter is off: icanhaz is not reachable.` |
| `Refused` | no annotator or no local storage was handed out (without storage nothing new is asked), or the call or an item was denied or revoked | `ytfilter is off: its grant at icanhaz was refused or revoked.` |
| `Budget` | an item `budget` (plugin WIT 0.0.10, mission 8): the grant's budget is spent | `ytfilter is off: its budget at icanhaz is spent.` |
| `ModelUnreachable` | an item `unreachable` (0.0.10, mission 8): the provider answered an error or none, or the host lost icanhaz mid-task | `ytfilter is off: the model cannot be reached.` |
| `Unusable` | the model's replies could not be used (`failed`) | `ytfilter is off: the model's replies could not be used.` |
| `AsksCap` | fresh items were left unasked by `fresh-asks-per-minute` | `ytfilter: some new videos here were not checked (too many this minute).` |

  Precedence in that order when several hold. **Not a reason:** `pending`
  (the answer is still coming and the next load has it; a notice on every
  cold page would be noise), no time left in the event to ask (a body that
  took most of it to arrive; the next load asks as usual), a response with
  no feed in it, a request the
  plugin does not act on (another site's), and `mode: mark`.
- What the plugin cannot say: when the host did not run it at all (its
  breaker tripped, or the host recovered from its failure: recovery.md).
  Then nothing is filtered and nothing is shown; the proxy's log and
  `witm plugin list` say it.

### How a sentence gets into YouTube's page

Checked live in Chromium against the real site before any plugin code
([live/notice-probe.md](live/notice-probe.md), `live/notice-probe.mjs`:
Playwright's `page.route` rewriting YouTube's own responses, no proxy).

What an injected element or script would meet: the search document
enforces three policies, a host-allowlist `script-src`,
`require-trusted-types-for 'script'`, and `script-src 'nonce-…'
'strict-dynamic'` with `base-uri 'self'` and `object-src 'none'`; no
`style-src`. And after the first document nearly every feed arrives as a
JSON continuation (`youtubei/v1/search|browse|next`), which nothing
injected into the document learns about without wrapping the page's
`fetch`.

**Chosen: the notice is data, not markup.** The plugin already rewrites
the feed's JSON, in the document (`ytInitialData`) and in continuations.
It inserts one entry at index 0 of the list it filtered:

```json
{"messageRenderer":{"text":{"simpleText":"ytfilter is off: icanhaz is not reachable."}}}
```

YouTube's own client draws it as a line of text on every surface tried:

| surface | response | drawn | screenshot |
|---|---|---|---|
| desktop search | the document, a typed second search, a continuation | yes | [search](shots/notice-probe-desktop-search.jpg), [continuation](shots/notice-probe-desktop-continuation.jpg) |
| desktop watch-next | the document, `/next` | yes | [watch](shots/notice-probe-watch-next.jpg) |
| mobile search | the document (re-encoded as its `\xHH` string), a continuation | yes | [mobile](shots/notice-probe-mobile-search.png) |

Four other
renderers drew too (`backgroundPromoRenderer`,
`infoPanelContainerRenderer`, and on desktop `clarificationRenderer` and
`showingResultsForRenderer`); `messageRenderer` is the plainest and the
only one tried that drew everywhere.

- No script and no style of ours runs in the page, so CSP and trusted
  types have nothing to refuse.
- Single-page navigation needs nothing: each response says for itself
  whether it was filtered. A notice in a continuation is drawn where
  that response's items begin, mid-page, above exactly the items it
  speaks for. A response that was filtered carries none ("gone when the
  filter is back"); what an earlier response drew stays above its own
  items, which is true of them.
- **Fail to nothing**, shown live: an entry with a made-up renderer name
  was skipped on all seven responses, results intact, no error overlay,
  no page exception. The insertion goes through the same
  encode-then-parse-again check as a removal, and any doubt returns the
  original bytes. A list shape the plugin does not recognise gets no
  notice.

Rejected: an element injected into the document (stale after the first
navigation; needs script to update); a script with the page's nonce
(runs our code in YouTube's origin, and lasts until trusted types or the
page's `fetch` change); prefixing the first video's title (always draws,
but lies about a video).

Still to do with the plugin built, through witmproxy: each reason
provoked (daemon stopped; annotator revoked with `icanhaz grants
revoke`; a `state.day_tokens` budget of one; `fresh-asks-per-minute` of
1; the rubric's model pointed at a backend that answers nonsense), a
screenshot of each in `shots/`.

### Hostile parties

- **YouTube's page** can read the notice, as it can see that items are
  missing: nothing new is disclosed beyond which of five states holds.
- **Another site** cannot cause a notice: the plugin does not act on
  cross-site requests (m73), so nothing it requests is annotated, and
  the cap it could once exhaust is counted on the user's own requests.
- **A hostile daemon or model** chooses among five fixed sentences at
  most; no byte of theirs reaches the page.
- **A hostile uploader** cannot make a notice disappear by a title, and
  can make one appear only one way: a title that makes the model skip
  its line gets that item `failed`, and every page the video is on then
  says `ytfilter: some videos here were not checked (the model's replies
  could not be used).`, for as long as icanhaz keeps the failure (ten
  minutes). Never an "is off" sentence while other items are decided
  (fix round B, code critique 1; this line said "cannot make a notice
  appear" until then).

### As built (the plugin, mission 7)

- **No verdict in the plugin's store.** `d/<rubric>/<id>` became
  `d2/<rubric>/<id>` holding `store::SEEN`, one byte: the "seen before"
  mark the fresh-asks cap needs, nothing more. Still keyed by rubric (a
  new rubric costs icanhaz a model call per video, which is what the cap
  counts); written for each `annotated` outcome, again only under a
  rubric other than the one looked up. **H7** (host review, finding 7):
  the `d/` rows predate annotate's solo re-judge of a batch's removals,
  so the prefix moved to `d2/` and the manifest's `local-storage` scope
  names `d2/` and `s/` only: an old row is never read, not even as seen.
  The old rows stay until the plugin is removed (no listing; TODO).
- **Outcomes to reasons** (`filter::off`, over `filter::Call`, which the
  guest maps from the WIT without any text; precedence is `Off`'s `Ord`):

| what came back (`witmproxy:plugin@0.0.9`) | `filter::Off` |
|---|---|
| `annotator()` is `none` (not granted, revoked) | `Refused` |
| `service-error.unreachable` | `Unreachable` |
| `service-error.capability(denied)` or `capability(unavailable)` | `Refused` |
| `service-error.failed` | `Unusable` |
| outcomes not matching the items asked (`match_answers`) | `Unusable` |
| an item `denied` or `unavailable`, no item decided | `Refused` |
| an item `budget`, no item decided (0.0.10) | `Budget` |
| an item `unreachable`, no item decided (0.0.10) | `ModelUnreachable` |
| an item `failed`, or `annotated` without an annotation, no item decided | `Unusable` |
| the same beside a decided item (fix round B; mission 8 for the middle two) | `PartlyRefused`, `PartlyBudget`, `PartlyModelUnreachable`, `PartlyUnusable` |
| every asked item `pending`, the third response in a row or later, `deadline-ms` above 0 (fix round B) | `Slow` |
| an item `pending` (but see `Slow`), or every item decided | none |
| a fresh item left unasked by the cap (also when no call was made) | `AsksCap` |

- **What could not be told apart (until mission 8): `Budget` from `Refused`.** A spent
  budget arrives as `denied` with the gate's sentence (per item, in the
  end-to-end test), the same as a revoked inference grant or a model the
  grant does not allow; the sentence is daemon text, which the plugin
  does not parse. So `off` never returns `Budget`, and a spent budget
  says the `Refused` sentence. The variant and its sentence exist for the
  day the WIT has a structured case (TODO in `filter::Off`).
- **No notice** besides the design's list: no time left in the event to
  ask (a body that took most of the event to arrive), and no
  local-storage grant (nothing fresh is asked, but not by the cap).
- **The insertion.** `Feed::insert_notice(&'static str)` (only compiled-in
  text can be a notice); kept beside the tree and written by
  `Node::emit_inserting`, so no node grows and no kept path shifts. The
  list: the array of the first item outside a Shorts shelf and not
  wrapped in `richItemRenderer`, chosen at parse (removals do not move
  it), when it is `itemSectionRenderer.contents` or
  `appendContinuationItemsAction.continuationItems`. On the fixtures that
  is 13 of 20: both search pages and continuations on desktop and mobile,
  `desktop-watch.html`, `mobile-watch.html`, and the three watch-next
  continuations; none on the home pages, the channel grids (pages and
  continuations: not probed; TODO) or the player response. An identical
  entry already in the list: none added. Every rewrite (removal, mark,
  notice) goes through `Feed::encode_checked`: it must parse back to the
  same items, else the original bytes go out.
- **Tests.** Native: the notice on every fixture with a list (the first
  element, the items unchanged, the rest byte-identical once the entry,
  escaped as the form needs, is taken out), none on the others or a
  made-up shape or a shelf alone, never twice, with every item removed
  (`[entry]`), and a quickcheck over any sentence and fixture; the five
  sentences and their order; `off` over 25 combinations. Witmproxy's
  suite, child daemon: the daemon stopped, the page decided before keeps
  every item and says `Unreachable` once (failed first: it was filtered
  from the store), as does an unseen continuation, and another site's
  `<img>` gets the fixture; revoked: `Refused`; a budget of
  `state.day_tokens < 1`: `Refused` (failed first); the cap: `AsksCap` on
  the response with an unasked item, and at 0 with no call; every
  filtered response: no `ytfilter` byte; H7: an old `d/` row with
  `not-worth-it` changes nothing (failed first: it read as seen).

## Mission 7: plugin pages on the proxy's own origin

Status: design (2026-11-16); built (2026-11-17, item 7): "As built
(plugin pages)" below.

### Problem

A plugin can only answer requests in its own scope, so ytfilter's review
page is `https://www.youtube.com/__witm/ytfilter/review`: on the origin
of the site it filters, readable by that site's service worker, and
authenticated by nothing but "came through the proxy".

### What "the admin UI" is

witmproxy's web server (`src/web`) is an API under bearer tokens (a JWT
from `/api/auth/login`, checked by `jwt_auth` and `acl_check`), Swagger,
a landing page and the certificate download. There is no browser
session and no cookie, and its CORS allows any origin, which is sound
only because no credential is ambient. Plugin pages must not change
that.

### Design

**Asked for like any admin resource.**
`GET /api/plugins/{namespace}/{name}/pages/{*path}` behind `jwt_auth`
and `acl_check`, as plugin management is. `witm plugin page <id>
[<path>]` fetches it with the CLI's credential and prints it.

**Opened in a browser by a ticket.** A browser navigation carries no
bearer token, and adding a cookie session would add an ambient
credential to an origin that allows every origin to call it. So
`witm plugin page <id> <path> --open` asks the API (authenticated) for
a ticket: `POST /api/plugins/{namespace}/{name}/pages/tickets
{path}` returns `https://<web origin>/plugin-pages/<ticket>`, 256 random
bits, bound to that plugin and path, good for five minutes, at most 64
alive. `GET /plugin-pages/<ticket>` needs no header: the URL is the
credential, for one page of one plugin for five minutes.

**Delivered to exactly one plugin, as a request event.** No WIT change.
The host builds a `request` event for `GET
https://pages.witm.invalid/<path>` (`.invalid` can never be a site:
RFC 6761) with a fixed header set and none of the caller's (no
`Authorization`, no cookie, no address), and calls `handle` on the
named plugin only: not the chain, so no other plugin sees another's
page or its request. The plugin must hold a `handle-event(request)`
grant whose scope admits that request, so serving pages is something a
manifest asks for, an install consents to and icanhaz can revoke, like
every other event. The plugin answers with a response, as it answers a
request in its scope today. Anything else (the request handed back,
`none`, an error, a timeout) is a 404 or 502 with a fixed body.

**The proxy never carries that name.** A client's `CONNECT` or request
for `*.witm.invalid` is refused by the proxy before any plugin's scope
is consulted, so a web page cannot make the user's browser produce a
page request, and a plugin cannot tell a forged one from a real one
because there are none.

**Confined.** The host, not the plugin, writes the response:

- status 200 only (else the fixed 404/502); body at most 1 MiB;
- `content-type` from an allowlist (`text/html`, `text/plain`,
  `application/json`, each `charset=utf-8`); every other header of the
  plugin's dropped (no `Set-Cookie`, no `Location`, no CSP of its own);
- `Content-Security-Policy: sandbox; default-src 'none'; style-src
  'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none';
  frame-ancestors 'none'`. `sandbox` with no allowances gives the
  document an opaque origin: no script, no forms, no storage, and not
  the web UI's origin, so Swagger's stored token and the API are out of
  reach even if a script could run;
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `Cache-Control: no-store`, `Cross-Origin-Resource-Policy: same-origin`.

**What a hostile plugin's page can do:** show text, inline-styled
markup, `data:` images and links (a link the user clicks leaves the
page, with no referrer); so it can lie and it can phish, as its log
lines can. **What it cannot:** run script; load, post or frame
anything; read or set cookies or storage of the web UI's origin; see
the caller's token or address; see or answer another plugin's page;
redirect; serve more than 1 MiB or hold the request past `--timeout-ms`;
be reached by a web page through the proxy.

### What moves

ytfilter's review page: the `request` scope becomes the reserved host
and `/review`, the `sec-fetch` checks go (there is no site to hide
from), and nothing is answered on YouTube's origin any more (test: the
old path reaches the upstream). noshorts: the design first said here
that it answers nothing on YouTube's origin. That was wrong (the lead's
search missed it; the builder found it): it serves
`/__witm/noshorts/{agent,tick,score,blocked,status}` to an agent script
in a same-origin iframe of YouTube's page. That is a script talking to
its plugin from inside the page, which a plugin page cannot be (a page is
sandboxed and needs the admin's bearer), so it does not fit and stays
where it is; "As built" and the code critique say what that leaves.

### Not in this design

Pages that link to each other or load their own assets (each needs a
ticket; a per-plugin page session would be a cookie); `POST` to a
plugin page (the review page is read-only); a page event kind of its own
in the plugin WIT (cleaner than a reserved host, and a WIT bump that
would stop every held `witmproxy:host` grant: W2).

### As built (plugin pages)

All five steps, tickets included. Where it differs from the design, and
the bounds:

- **The reserved name** (`proxy/reserved.rs`): a CONNECT, a plain
  request (its target or its `Host`) or a transparent connection (its
  SNI or `Host`) for `witm.invalid` or a name under it, in any case,
  with a port or a trailing dot, is refused first: the explicit proxy
  answers a fixed 403, the transparent one closes the connection. Inside
  an intercepted connection the misdirected-request check (421) already
  refuses any other host.
- **Delivery** (`PluginRegistry::deliver_page`, `plugins/registry/page.rs`):
  the named plugin alone, installed and enabled, its `request` grant's
  scope admitting the event (through the mirror under icanhaz: no grant
  and a grant held but unavailable are both the 404). Its limits and
  `--timeout-ms` bound the whole answer, body included (60 s when the
  timeout is `0`); always fail-closed; no breaker fed or consulted;
  tenants do not apply (global configuration).
- **The request**: one fixed header, `accept`; the host is the URI's
  authority (`wasi:http` carries no `Host` header beside it), so the
  design's "fixed header set" is that one.
- **The answer**: as "Confined" says. A plugin's own 404, the request
  handed back and `none` are the 404; any other status, a type or
  charset outside the list, more than 1 MiB, a body that does not end in
  time, an error, a trap or the timeout are the 502. Path and query: at
  most 1024 bytes each (else the 404, no plugin asked).
- **Tickets**: as designed. Reusable within their five minutes (a
  reload), stored as SHA-256 digests and looked up by the presented
  ticket's digest; the 65th alive is a 429 (not an eviction); the URL's
  origin is the one the caller reached the server by. The ACL reads a
  ticket request as reading the plugin, like the page.
- **What moved**: ytfilter's `request` scope is `request.host() ==
  'pages.witm.invalid' && request.path() == '/review'`, the guest checks
  the host too (a scope widened at the tray still never answers on
  YouTube's origin), the `sec-fetch` gate is gone; `witm plugin page
  ezco/ytfilter review`. No log line named the page; none was added.
- **noshorts is not "nothing to move"**: it answers
  `/__witm/noshorts/{agent,tick,score,blocked,status}` on YouTube's
  origin (its request scope is the managed hosts), by design: its agent
  is a same-origin iframe in YouTube's page that posts to them. That
  cannot become a plugin page (a page needs the bearer, and `sandbox`
  forbids the agent's script). Left as it is; a finding for the lead.

**Code critique (fix round D).**

| finding | what changed |
|---|---|
| 1 a chain plugin forges a page request | no plugin in the chain matches an event naming the reserved host (`verdict_for`); a run returning one outside a page run is the plugin's failure under its policy |
| 2 userinfo bypasses the reserved check | the host is read after the last `@` |
| 3 `plugins:*:read` reads pages | pages and tickets need the ACL action `pages` |
| 8 ACL raw path vs router decoded path | a percent sign in a plugin, tenant or group segment makes the resource `Unknown` |
| 4 one caller uses up the tickets | 8 alive per caller, its own oldest evicted; 64 in all |
| 5 a leaked ticket is readable cross-origin, outlives its plugin | no CORS on `/plugin-pages/…`; a ticket records the plugin's subject and opens nothing for another publisher's plugin |
| 12 no concurrency bound | 4 page runs per plugin at once; a fixed 503 past it |
| 6 CLI prints plugin bytes to a terminal | controls but newline and tab shown as `\x..` on a terminal; `--raw` |
| 7 the sandbox allows more than said | `X-DNS-Prefetch-Control: off`; the list below corrected |
| 13 | `.context()`, `expect()` |
| 9, 10, 11 (tests) | not done in rounds D and D2; written in mission 8 (A4), with the non-reserved SNI: below |
| N1 noshorts answers any site | (D2) its agent endpoints need `sec-fetch-site: same-origin`, in the request scope and the guest |
| H7-2 (host review) pages show other tenants' data | a page and a ticket need, besides `pages`, `tenants:*:read` or the local operator token: a page is plugin-wide, so it is the whole proxy's operator's to read |
| H7-4 (host review) the deadline does not cover `handle` | one timeout around the whole page run; with `--timeout-ms 0` the 60 s page deadline is also the run's own, so the epoch deadline cuts a guest that never yields |
| H7-c | `.context()` on the page command's `?` |

**What a hostile plugin's page can do (corrected):** show text,
inline-styled markup, `data:` images and links; so it can lie and phish.
In browsers that do not put them under CSP, `dns-prefetch`/`preconnect`
hints may leak a lookup despite `X-DNS-Prefetch-Control: off`, and a
`<meta http-equiv=refresh>` may navigate without a click where the
browser honours it under `sandbox`. **What it cannot:** run script; load,
post or frame anything; set or read cookies or storage of the web UI's
origin; see the caller's token or headers; see or answer another
plugin's page, or be handed one forged by a plugin in the chain; *send* a
redirect; serve more than 1 MiB or hold the request past its time; run
more than four at once; be reached through the proxy.

Tested (`plugins/pages_tests.rs`, `proxy/reserved.rs`, the ytfilter
end-to-end test): the adversarial component's `page-*` modes, each
asserting what reaches the client, and the reserved name refused
through the explicit and the transparent proxy.

**The four tests the critique asked for (mission 8, A4).** All passed
on first run; no product code changed.

- `proxy/reserved.rs`, the transparent test: on the same proxy, a
  connection whose SNI is `www.example.com` is intercepted (a session
  under a certificate the CA minted for it) before the reserved name's
  is dropped.
- `the_content_type_allowlist_as_a_table`: the rule is one
  `Content-Type`, its media type trimmed and without regard to case one
  of the three, every parameter `charset=utf-8` (quoted or not; a repeat
  of it passes); sent as the lowercase type with `; charset=utf-8`.
  Everything else (another charset, `utf8`, `text/html;`, script, SVG,
  multipart, empty, missing, two headers, a comma) is the fixed 502; a
  404 is the 404 whatever its type. A CR, LF or NUL cannot be in a field
  value at all, so it never reaches the check.
- `a_true_scoped_plugin_is_not_run_for_another_plugins_page`: a plugin
  scoped `true` for requests and responses runs once for each through
  the chain (the control) and not at all for another plugin's page.
- `dot_segments_and_encoded_slashes_in_a_page_path`: sent raw (no
  client-side URL parsing). Corrected in mission 8's fix round (critique
  A 14): A4 had found the host passing `..`, `%2e%2e`, `%2f`, `//` and
  `%00` through to the plugin and wrote that down instead of fixing it.
  The host now refuses, with the fixed 404 and no plugin asked, a dot
  segment (raw or `%2e` in any case), `%2f`, `%5c`, a backslash, `%00`
  and an empty segment (`//`); a trailing slash and anything else reach
  the plugin as sent. A 4 KiB path is the fixed 404. Every answer
  carries the page route's CSP, and the other plugin never ran.

### The live run of the notice (2026-11-16, 23:20 to 23:30Z)

Chromium through witmproxy against the real site, logged out, the real
model (`claude-haiku-5-5`), on the tree at `f7ffec8b` less item 4 (the
binaries were item 6's own build). `live/notice.sh` and
`live/notice-drive.mjs`; a fresh, empty data directory each time:
`witm plugin add` first, then `witm run` with no icanhaz flag (`auto`
found no daemon of the user's and started a child: the log's one line
says so), no login anywhere.

| state | how it was provoked | what the page drew | screenshot |
|---|---|---|---|
| in force | nothing; a search, then a reload after 45 s | no notice (a second search: 19 results, 14 after the reload, five removed with labels in the log) | [in force](shots/notice-live-in-force.jpg) |
| fresh-asks cap | `fresh-asks-per-minute=1`, proxy restarted | `ytfilter: some new videos here were not checked (too many this minute).` | [cap](shots/notice-live-asks-cap.jpg) |
| replies unusable | the rubric's model pointed at a stand-in provider that answers 501 (`icanhaz capability configure inference broken kind=anthropic base_url=http://127.0.0.1:18999 …`, then `annotate default model=broken-model`), a search and its reload | first load nothing (pending), reload: `ytfilter is off: the model's replies could not be used.` | [unusable](shots/notice-live-unusable.jpg) |
| budget spent | `icanhaz grants narrow <inference handle> 'state.day_tokens < 1'` on the child's socket | `ytfilter is off: its grant at icanhaz was refused or revoked.` (a spent budget cannot be told from a refusal with the plugin WIT as it is) | [budget](shots/notice-live-budget.jpg) |
| annotator revoked | `icanhaz grants revoke <annotator handle>` | the same sentence | [revoked](shots/notice-live-revoked.jpg) |
| unreachable | the child daemon killed, the proxy left running | `ytfilter is off: icanhaz is not reachable.`, all 20 results present | [unreachable](shots/notice-live-unreachable.jpg) |

The notice is one centred grey line above the results, in YouTube's own
type. Nothing broke a page.

What the run found, each sent to a fix round:

- **A removal's solo confirmation was cut by the output bound.** The
  annotator sized a one-item call at 1,280 output tokens, thinking
  included; a reply was cut inside its `reason`, the strict parser
  dropped the unterminated line, and the item read as `failed`. The
  daemon's new debug line (item 5) showed it at once: `asked=1 parsed=0
  reply_bytes=364 … excerpt={"i":0,"labels":{…},"reason":"The title and
  description are generic superlatives …`. This is very likely also what
  left a search unfiltered for ten minutes in mission 6's live session.
- **One failed item made a filtered page say "ytfilter is off"**
  ([the page](shots/notice-live-partial.jpg): five videos removed, and
  the sentence above them). The code critique found the same from the
  other side: an uploader whose title makes the model skip its line can
  put that sentence on every page the video is on, for ten minutes. A
  response where some items were decided needs a sentence that says
  "some", not "off".
- **With the budget spent, the reload showed no notice**: the first load
  said "refused", the second read the items as pending.
- In the same search (44 items, "woodworking joints") the batch calls
  would have removed nine videos and all nine solo confirmations kept
  them: judged alone the model is milder than in a batch of twenty. On a
  clickbait-heavy search five of five-plus confirmations removed. The
  confirmation is doing what it was built for; how much a batch's
  context inflates labels is now visible and may deserve a look at the
  rubric's prompt.
- `witm plugin configure --set` on a running proxy says "restart the
  daemon"; the setting is not live.

Cost: 36 model calls, 66,551 tokens in and out together, at most 0.034
USD (the daemon's settled figures, priced as output). `icanhaz grants
list` on the child's socket showed the same spend against the grant:
`day_tokens 37039` at the time it was read.

### Fix round B on the notice (item 6)

#### The embedded player, seen live (H6-1, 2026-11-17)

`live/embed-probe.mjs`: headless Chromium, no proxy, a stand-in for a
hostile site (`https://embedder.example/`, fulfilled by `page.route`)
with three `www.youtube.com/embed/<id>` iframes, each player clicked;
the headers as sent read from Chromium's net log (Playwright's own view
lacks `sec-fetch-*`). Each embed made, besides `log_event`:

| request | `sec-fetch-site` / `-mode` / `-dest` | `referer` | `x-youtube-client-name` | a feed? |
|---|---|---|---|---|
| `GET /embed/<id>` (the frame) | `cross-site` / `navigate` / `iframe` | the embedder | none | no |
| `POST /youtubei/v1/navigation/resolve_url` | `same-origin` / `same-origin` / `empty` | `https://www.youtube.com/embed/<id>` | `56` | no |
| `POST /youtubei/v1/player` | the same | the same | `56` | no |
| `POST /youtubei/v1/next` | the same | the same | `56` | no item the plugin reads: 12 `endScreenVideoRenderer`s, chapters, overlays (97 KB) |

So the reviewer was right on the headers: the embed's `/next` is
`same-origin` and passed `requested_by_user`, and its path is in the
content scope. Today its response holds no `ITEM_RENDERERS`, so it parsed
as a feed of no items and cost nothing; one renderer added to that list,
or YouTube moving the end screen to `lockupViewModel`, and every embed on
any site would have spent the cap and the budget. Fixed: neither the
scope (`USER_CLAUSE`) nor the guest (`requested_by_user`) acts on a
request whose `referer` path starts with `/embed/`, whose
`x-youtube-client-name` is `56`, or whose `sec-fetch-dest` is `iframe`
(either sign suffices: a referrer policy can strip the path, a page the
client name). Tests: natively, the recorded headers and each sign alone;
end to end, the embed's request for a watch-next continuation comes back
as the fixture with no annotate call, under the declared scope and under
a scope widened past it.

#### The rich grid, seen live (H6-2)

The home feed and a channel's Videos tab are a `richGridRenderer` whose
every element is a `richItemRenderer` cell, and so is a grid's `browse`
continuation; they took no notice. Probed live like the other surfaces
(`live/notice-probe.md`, "The rich grid"): no bare entry and no cell
draws; a full-width `richSectionRenderer` row does, and of the rows only
one holding a `backgroundPromoRenderer` draws on desktop and mobile
alike (a `messageRenderer` row draws on desktop only). The feed layer
now chooses the entry by the list: a `messageRenderer` beside items, that
row in a grid (`NoticeShape`). On the fixtures, 17 of 20 take a notice
(the four channel-grid responses added); the home pages (logged out: no
items) and the player response take none.

#### What fix round B changed

| finding | what changed | commit |
|---|---|---|
| H6-1 (embedded player passes `requested_by_user`) | seen live (above); referer under `/embed/`, client name `56` and `sec-fetch-dest: iframe` refused in the scope and the guest | `808126da` |
| H6-2 (no notice on grids) | probed live; a `richSectionRenderer` row with a `backgroundPromoRenderer` title in a rich grid and its continuations | `76df26e8` |
| H6-3 (slow or hung provider silent forever) | the host tells the next lookup how a background task ended (`denied`, `unavailable`, `failed`; two minutes, 1,024 entries a plugin); the plugin counts all-`pending` responses (`s/slow`) and says `ytfilter: videos here have not been checked yet (answers are slow).` from the third | `79ea5871`, `da9e172a` |
| H6-4 (wrong reason) | a background task that lost icanhaz is `pending`, not `failed`; the WIT cases are in `src/apps/icanhaz/docs/next.md`, waiting on W2 | `f76ad7d9`, `d9670a3f` |
| H6-5 (old `d/` rows hold quota) | the scope admits `delete` alone under `d/` (`call.method`); an old row is deleted when its video is next marked under `d2/` | `fa2a7490` |
| critique 1 ("off" on a partly filtered page) | `PartlyRefused`, `PartlyUnusable`: `ytfilter: some videos here were not checked (…).` when an item was decided; the hostile-parties line on uploaders corrected | `5e6aae7b` |
| critique 2 (losing icanhaz mid-call reads as unusable) | as H6-4 | `f76ad7d9` |
| critique 4 (answers that never come) | as H6-3; why a denial was not remembered: icanhaz stores annotations, not refusals, so the next stored lookup said `pending` | `79ea5871`, `da9e172a` |
| critique 5 (the budget test passed broken) | it was: admission charges the reservation before reading the clause, so an install-time budget of 1 refused the warm-up too. The test narrows the lent grant after the warm-up is annotated, and asserts both | `1d113089` |
| critique 7 (`insert_notice(&'static str)`) | takes `Off`; a `compile_fail` doctest | `436af696` |
| critique 8 (two mislabelled fail-opens) | asks cut to icanhaz's 256 KiB a call; a marked title capped as parsing caps it | `e137256f` |
| live run: `configure --set` not live | the CLI uses the proxy's config route when one answers | `2327a57c` |

The sentences are now eight, in this precedence: `Unreachable`,
`Refused`, `Budget` (never chosen), `Unusable`, `Slow`,
`PartlyRefused`, `PartlyUnusable`, `AsksCap`. What each party can do
that it could not before: an uploader can cause the partial sentence
(above), nothing more; a page embedding YouTube can no longer get its
player's requests annotated; a slow provider is now said, not silent.

### The last live run (2026-11-17, 04:27 to 04:31Z)

On the merged tree at `4423168f` (every item and every fix round but the
last one on plugin pages), the gate's own binaries, `live/notice.sh` from
an empty directory: `witm plugin add --user <plugin> --recovery fail-open`,
then `witm run --user` with no icanhaz flag (`auto` resolved to a child),
no login.

- A clickbait-heavy search: 19 results on the cold load, 11 after the
  reload, **eight removed**, each confirmed alone, no notice
  ([the page](shots/notice-final-in-force.jpg)). Thirteen model calls;
  no reply was unusable (the one-item bound of L1 holds).
- `witm plugin page --user ezco/ytfilter review` printed the review page
  from the proxy's own origin: the eight removals with their labels and
  reasons. `--open` printed a ticket URL.
- `witm icanhaz --user grants list` showed the plugin's grants at the
  child with what they had spent: `inference … calls 13, day_tokens
  19556`, the figure the daemon's log settles at.
- `witm plugin list --user`: `recovery: fail-open (set here)`, `breaker:
  on (inherited)`, `breakers: none tripped`.
- The child stopped, the proxy left running: `ytfilter is off: icanhaz is
  not reachable.`, all 20 results present
  ([the page](shots/notice-final-unreachable.jpg)).

Cost: 13 calls, 19,556 tokens, at most 0.01 USD.

### Mission 8: `budget` and `unreachable` (A5)

Plugin WIT `witmproxy:plugin@0.0.10` (annotate.md, "Mission 8"). The
plugin's reasons are now eleven, in this precedence (`Off`'s `Ord`):

| reason (`filter::Off`) | when | the sentence |
|---|---|---|
| `Unreachable` | the annotate call could not reach icanhaz | `ytfilter is off: icanhaz is not reachable.` |
| `Refused` | no annotator or storage, the call refused, or an item `denied` / `unavailable` | `ytfilter is off: its grant at icanhaz was refused or revoked.` |
| `Budget` | an item `budget` | `ytfilter is off: its budget at icanhaz is spent.` |
| `ModelUnreachable` | an item `unreachable` | `ytfilter is off: the model cannot be reached.` |
| `Unusable` | an item `failed`, the call failed, or outcomes not about the items | `ytfilter is off: the model's replies could not be used.` |
| `Slow` | every asked item `pending`, the third response in a row | `ytfilter: videos here have not been checked yet (answers are slow).` |
| `PartlyRefused` | `Refused`'s items beside a decided one | `ytfilter: some videos here were not checked (its grant at icanhaz was refused or revoked).` |
| `PartlyBudget` | `budget` items beside a decided one | `ytfilter: some videos here were not checked (its budget at icanhaz is spent).` |
| `PartlyModelUnreachable` | `unreachable` items beside a decided one | `ytfilter: some videos here were not checked (the model cannot be reached).` |
| `PartlyUnusable` | `failed` items beside a decided one | `ytfilter: some videos here were not checked (the model's replies could not be used).` |
| `AsksCap` | fresh items left unasked by the cap | `ytfilter: some new videos here were not checked (too many this minute).` |

The budget's sentence names no day (critique A5 4): the daemon's tag
does not say whether a `state.day_tokens` or a lifetime `state.tokens`
clause refused, so "its budget at icanhaz is spent" fits both, and promises no tomorrow (host A5 3: a lifetime cap, or a budget smaller than one request, has none).

A ytfilter built for `witmproxy:plugin@0.0.9` is not loaded by a 0.0.10
proxy (host A5 4): YouTube is then unfiltered and the page says nothing,
since the plugin that would say it is not running. The proxy says so at
start, at warn, naming the plugin and the WIT it was built for, and
`witm plugin list` shows `not loaded: built for witmproxy:plugin@0.0.9`.

The order keeps the table's rule: every whole reason before every
partial one, and within each, a refusal, then the budget, then the
model, then its replies. A whole call refused for its budget (not per
item) still says `Refused`: the call's error is the gate's sentence,
which the plugin does not parse. Tests: `filter.rs`
`the_sentences_are_the_designs_table`,
`the_reason_from_every_combination_of_outcomes` (the two new kinds,
whole and partial, and their precedence); `plugins/ytfilter_tests.rs`
`a_spent_budget_says_so_under_a_child_daemon` (the budget sentence) and
`a_provider_answering_500_says_the_model_cannot_be_reached_under_a_child_daemon`,
each with the feed otherwise YouTube's bytes. The live check on the
real site is the lead's.
