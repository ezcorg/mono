# witmproxy-plugin-ytfilter

A [witmproxy](../../apps/witmproxy) plugin that removes the clickbait,
low-effort and addictive items from YouTube's feeds, as **your rubric at
[icanhaz](../../apps/icanhaz/README.md)** judges them. It edits the feed data
YouTube sends (the page's `ytInitialData`, and the `youtubei/v1/{search,next,browse}`
continuations), so a removed item never reaches the page: no injected script,
no hiding after the fact, and in-app navigation is filtered the same way.

- **What counts as not worth it is not a plugin setting.** The plugin asks
  icanhaz's `annotate` capability; the labels come from the rubric's public
  criteria (labels, heuristics, rules, the model), the verdict from your
  private policy (`not-worth-it: clickbait >= 700`). Every application that
  asks icanhaz gets the same answer for the same video.
- **It fails open, on a deadline.** A response waits at most `deadline-ms`
  (default 1500) for annotations it does not have. What is not ready by then
  (or icanhaz down, the grant revoked, the budget spent, YouTube's markup
  changed) passes through unfiltered, and the annotation goes on in the
  background, so the next load (a reload, the next continuation) is
  filtered. A cold feed's first page usually passes through. When the
  filter is off for a reason you would want to know, the page says so
  ([the notice](#the-notice)).
- **icanhaz decides every response; a reload costs no model call.** Every
  item of a response is asked about, decided before or not: what icanhaz
  has stored comes back at once, with the verdict your policy gives it
  *now*, so a policy edited at the tray reaches the next load both ways
  (a removed item comes back, a kept one goes). **The plugin keeps no
  verdict of its own**: with icanhaz away, refusing (the annotator denied
  or revoked) or failing, the response passes through unfiltered, with
  the notice that says which. Revoking the annotator stops the filter at
  the next response. An item `pending` passes through.
- **You can see what it did.** One log line per removal, and
  `witm plugin page ezco/ytfilter review` prints the review page: the
  last 200 removals, with title, channel, labels, the reason, when, and a
  link. witmproxy serves it on its own origin, through its admin API
  (the CLI's credential: the local operator token or a login), as a
  request for `https://pages.witm.invalid/review` delivered to this plugin
  alone; the proxy never carries that name for a client, and nothing is
  answered on YouTube's origin, so neither YouTube's scripts nor its
  service worker see the page. witmproxy writes the response under its
  own sandboxing CSP (`src/apps/witmproxy/README.md`, "Plugin pages").

## The notice

A response the filter could not act on carries one line of text at the
head of its list of videos, which YouTube's own page draws (a
`messageRenderer` entry put into the feed data, the same way removals are
made: no script and no markup of ours runs in the page). It speaks for the
items of that response only: a notice in a continuation sits where those
items begin, and a response that was filtered carries none. The
sentences, fixed in the plugin (no text of icanhaz, the model or the page
is ever part of one), the first that holds:

| when | the page says |
|---|---|
| icanhaz could not be reached | `ytfilter is off: icanhaz is not reachable.` |
| no annotator or no local storage is granted (without storage nothing new is ever asked), or the call was denied or revoked, or every item that came back was | `ytfilter is off: its grant at icanhaz was refused or revoked.` |
| the budget is spent, for every item that came back | `ytfilter is off: its budget at icanhaz is spent.` |
| the provider answered an error or nothing, for every item that came back | `ytfilter is off: the model cannot be reached.` |
| the model's replies could not be used, for every item that came back | `ytfilter is off: the model's replies could not be used.` |
| every video asked about was still being checked, on the third response in a row (`deadline-ms` above 0) | `ytfilter: videos here have not been checked yet (answers are slow).` |
| some videos were filtered, others denied or revoked | `ytfilter: some videos here were not checked (its grant at icanhaz was refused or revoked).` |
| some videos were filtered, the budget spent for others | `ytfilter: some videos here were not checked (its budget at icanhaz is spent).` |
| some videos were filtered, the model unreachable for others | `ytfilter: some videos here were not checked (the model cannot be reached).` |
| some videos were filtered, the model's replies for others could not be used | `ytfilter: some videos here were not checked (the model's replies could not be used).` |
| new videos were left unasked by `fresh-asks-per-minute` | `ytfilter: some new videos here were not checked (too many this minute).` |

The budget and the model's reach are the plugin WIT's own cases
(`witmproxy:plugin@0.0.10`): the plugin parses no wording of icanhaz's. A
whole call refused for its budget (rather than per item) still reads as
the second sentence.
No notice for an answer still coming (`pending`) on its first two
responses in a row, a response that took
so long to arrive that the event had no time left to ask (the next load
asks as usual), another site's request,
a response with no feed, or `mode: mark` as such. The notice goes on
search pages and their continuations, the watch page's related videos and
their continuations, and channel grids (a full-width row above the
videos), desktop and mobile. When the host does not run the plugin at all (its breaker
tripped), nothing is filtered and nothing is shown: `witm plugin list`
says so.

Surfaces: search, watch-next and a channel's Videos tab, on desktop
(`www.`) and mobile (`m.`), the pages and their continuations. Logged out,
YouTube's home feed is empty. Comments, ads and playlists are never touched.
The capture behind all of this is in [`fixtures/REPORT.md`](fixtures/REPORT.md).

## Building

```sh
make            # generates a signing key on first run, builds, signs
```

The signed component is
`target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm` (the
Makefile copies it to `src/wasm/`). `src/scripts/check-ytfilter.sh` is what
CI checks.

## Installing it with witmproxy on icanhaz

The plugin's annotator is served by an icanhaz daemon, so witmproxy must run
with one. By default (`--plugins-icanhaz auto`) witm uses your own daemon
(the tray app or `icanhazd`) when it runs, and otherwise starts `icanhazd`
as a child when it finds one beside `witm` or on `PATH`; the start log says
which. With a child witmproxy owns, its consent is the install (the
maintainer's decision, m70), so
`witm plugin add` grants the annotator and the inference grant asked for on
its behalf, as the manifest asks, and prints what it granted. The model's
key is witm's environment, which the child inherits by name; the annotator
labels under the daemon's default rubric (model `claude-haiku-5-5`):

```sh
src/apps/icanhaz/scripts/build-wasm.sh
cargo build -p icanhaz-host --bin icanhazd   # the shipped components are built into it
make -C src/rust/witmproxy-plugin-ytfilter
export ICANHAZ_ANTHROPIC_API_KEY=…        # no key: the plugin installs, and passes everything
witm plugin add --plugins-icanhaz child \
  target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm
witm run --plugins-icanhaz child
```

(`child` says it outright; `auto`, the default, picks the same when no
daemon of yours runs. `icanhazd` is found beside `witm`, else on `PATH`;
`--plugins-icanhaz-bin` names it. It is one file: copied anywhere, it needs
nothing of the source tree.) The owned install chooses its rubric (or gives the key) on the
child's own socket while the proxy runs:

```sh
icanhaz capability configure annotate default policy='not-worth-it: clickbait >= 700' \
  --daemon unix:<instance root>/icanhaz/icanhazd.sock
# <instance root>: /var/lib/witmproxy (Linux), ~/.local/state/witmproxy
# (Linux, --user), ~/.witmproxy (macOS); see witmproxy's README
```

The alternative, a daemon you run yourself (the tray app, which asks you,
or a headless `icanhazd`):

```sh
# The daemon (its data in ~/.icanhaz, its socket ~/.icanhaz/icanhazd.sock).
src/apps/icanhaz/scripts/build-wasm.sh
cargo build -p icanhaz-host --bin icanhazd --bin icanhaz
ICANHAZ_CONSENT=auto target/debug/icanhazd     # or the tray app, which asks you

# A model for the annotator, and the rubric.
target/debug/icanhaz capability configure inference anthropic \
  kind:select=anthropic base_url=https://api.anthropic.com api_key:secret="$ANTHROPIC_API_KEY" models=claude-haiku-5-5
target/debug/icanhaz capability configure annotate default model=claude-haiku-5-5

# The plugin, decided at that daemon; then the proxy. `auto` (no flag)
# finds the daemon at ~/.icanhaz/icanhazd.sock and, once bound, stays with
# it; `unix:` names it outright.
make -C src/rust/witmproxy-plugin-ytfilter
witm plugin add target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm
witm run
```

A bare `kind=anthropic` is enough: a bare value takes the field's declared
type (`kind:select=…` still works). Either order of
`witm plugin add` and `witm run` works, on a fresh install too: with the
proxy running, `plugin add` (as the uid that runs it) adds through it
without `witm auth login`.

(`ICANHAZ_CONSENT=auto` approves everything anyone who reaches the daemon
asks for: for a machine of your own, or tests.)

What it asks for, each listed (and narrowable, revocable) at the tray:

| capability | scope |
|---|---|
| `handle-event(connect)` | `www.youtube.com`, `m.youtube.com` (so the proxy intercepts them) |
| `handle-event(inbound-content)` | those hosts; HTML at `/`, `/results`, `/watch`, channel pages; JSON at `/youtubei/v1/{browse,search,next}` |
| `handle-event(request)` | `pages.witm.invalid`, `/review` only: the review page on witmproxy's own origin, never a request of YouTube's |
| `annotator` | `allow: state.day_tokens < 500000`: the budget of the inference grant held for it (it never gets a model of its own) |
| `local-storage` | keys under `d2/` and `s/` only, and `delete` alone under `d/` (to give back the slots of the rows versions before mission 7 kept there) |
| `clock`, `logger` | |

Upgrading from a version before mission 7's plugin pages: the
`handle-event(request)` scope changed (from YouTube's hosts and
`/__witm/ytfilter/review` to the reserved host and `/review`), so the
upgrade asks for its grants again, at the tray or under the daemon's
consent mode, as any manifest change does.

## Settings

Edited at the tray (or `witm plugin configure ezco/ytfilter --set …`):

| setting | default | meaning |
|---|---|---|
| `mode` | `remove` | `remove` takes items judged not worth it out of the feed; `mark` keeps them and prefixes their titles with the labels that judged them (`[clickbait 1000] …`): a dry run |
| `log-removals` | `ids` | what the log says of a removal: `ids` the video's id, its labels and the surface; `full` also its title and the annotator's reason; `off` nothing |
| `fresh-asks-per-minute` | `256` | at most this many videos not seen before are sent to the annotator a minute (0 to 10,000: `witm plugin configure` stores a larger value, since a declared number carries no maximum, and the plugin then refuses its configuration with `fresh-asks-per-minute: … is not between 0 and 10000`, which witm handles as the plugin failing); past it they are shown unfiltered. A search page and its continuations are 20 to 45 videos each |
| `deadline-ms` | `1500` | how long a response waits for annotations (0 to 6000: witmproxy gives a plugin ten seconds an event, and a call may take two seconds more than its wait to read what is stored) |

## What it stores, and who can read it

In the plugin's local storage at witmproxy:

- `d2/<rubric version>/<video id>`: one byte, the mark that icanhaz has
  decided that video, so **the id of every feed item decided**. Only the
  cap on fresh asks reads it, to tell a video seen before (answered from
  icanhaz's store, free) from a new one. Kept until witmproxy's key budget
  for the plugin (4,096 keys by default) is full; nothing deletes it but
  removing the plugin. (Versions before mission 7 kept the verdict, labels
  and reason under `d/`; those rows are never read again, and each is
  deleted when its video is next decided; a video never seen again keeps
  its row until the plugin is removed.)
- `s/removals`: the last 200 removals, newest first, each with the title,
  channel, labels, reason, surface and time: what the review page shows.
- `s/rubric`, `s/asks`, `s/slow`: the rubric version last seen, this
  minute's count of fresh asks, and how many responses in a row were
  still being checked (one byte).

Who can read it: the operator of witmproxy (it is in witmproxy's
database), and any program the operator granted `plugin-storage` for this
plugin at icanhaz. The log is the operator's too: with `log-removals` at
its default (`ids`) a removal is logged by id, labels and surface, without
the title or the reason.

## The rubric

At the tray (annotate's settings) or from the command line:

```sh
icanhaz capability configure annotate default \
  rules='clickbait: you won'"'"'t believe, shocking' \
  policy='not-worth-it: clickbait >= 700'
icanhaz capability settings annotate      # what is in force (private values left out)
```

`labels`, `heuristics`, `rules` and `model` are the public criteria (a
change starts a fresh store, and the plugin asks again); `policy` and
`goals` are yours and private (a change re-decides from the stored labels).
`rules` are phrases that draft a label at 1000 with no model at all.

## Who asks

Only a request the user's own YouTube page made (`sec-fetch-site:
same-origin`: its continuations), the user made (`none`: typed, a
bookmark), or a link the user followed from another site (a top-level
navigation) is asked about. Another web page making your browser request
YouTube (a cross-site `fetch`, `<img>`, `<iframe>`) gets YouTube's
response untouched, and spends none of your annotate budget. A client that
does not send `sec-fetch-site` at all (an old browser, `curl`) gets YouTube
as it is: the plugin fails open, and every browser of the last five years
sends the header. And at most `fresh-asks-per-minute` (256) videos not seen
before are asked about a minute; past that they are shown unfiltered, the
page says some were not checked, and the log says so once a minute.

## What it does with YouTube's text

A title is hostile text. Titles and channel names keep the control
characters YouTube's JSON escapes, so before they go anywhere but back into
the page the plugin strips control and bidi characters (the annotate call,
storage values, the review page), escapes them visibly (a log line), and
HTML-escapes the review page, which also carries a
`content-security-policy` forbidding script. Storage keys are built only
from video ids of YouTube's shape and the rubric version, never from a
title.

A title can also steer the model about other videos: items are labelled
twenty to a model call, a title is text the model reads, and an uploader's
title can raise a rival video's labels in the same batch and get it
removed; that verdict stays in icanhaz's store until the rubric changes.
What bounds it: the review page shows every removal with its labels and
reason, and what is removed is your policy. Re-judging a removal alone is
on icanhaz's list (`src/apps/icanhaz/docs/next.md`).

## Limits

- **Install it with `--recovery fail-open`**:

  ```sh
  witm plugin add --recovery fail-open \
    target/wasm32-wasip2/release/witmproxy_plugin_ytfilter.signed.wasm
  # or, once installed: witm plugin recovery ezco/ytfilter --mode fail-open
  ```

  witmproxy fails closed by default: a plugin that traps, runs out of
  memory or takes more than ten seconds loses the page, not just the
  filter. The plugin's own fail-open code is the first line (it bounds
  what a crafted response can cost: 8 MiB a body, 2,000 items, 1 KiB a
  string, 64 items asked about, linear scans; and it passes a page it
  cannot judge in time); the policy covers what it cannot catch itself, a
  trap or the host's timeout, and the page then passes through as it came
  (witmproxy keeps up to 16 MiB of a body it read for that,
  `--plugin-recovery-buffer-bytes`). The filter's target is a feed, not an
  adversary of the plugin, which is what fail-open is for. Its manifest
  says nothing about this: the choice is the operator's.
- witmproxy's ten seconds an event are the plugin's `handle`, and the
  body's download until `handle` returns. The plugin keeps its own time
  from the event's start: a body still arriving after 5 s is relayed
  unread, and the annotate call waits `deadline-ms` or what is left of the
  ten seconds (after 1.5 s of margin and the call's own two-second
  allowance), whichever is less, and is not made at all under 100 ms. The
  relay of the rest goes at the upstream's pace: witmproxy cuts it only
  when no chunk has moved for ten seconds (or after ten minutes), so a
  slow download is no longer lost. The page reaches the browser when the
  relay ends.
- At most 64 items are asked about per response (one annotate call's
  worth); the rest pass through, on every load. YouTube's responses hold
  20 to 45.
- Seen marks of an old rubric are never deleted (local storage has no
  listing), and witmproxy limits a plugin to 4,096 keys by default: past
  that every new video counts as fresh, so the cap on fresh asks holds
  them back sooner. TODO: bucket the marks by id.
- The labels a `mark` prefix and the review page name are those scored 500
  or more (else the highest): the policy that made the verdict is private to
  icanhaz.
- `mark` also prefixes every accessibility label of the item that begins
  with its title, so a very short title (`OK`) prefixes an unrelated label
  that happens to begin with it.
- Two responses filtered at once may each append to the review list and one
  append can be lost.
