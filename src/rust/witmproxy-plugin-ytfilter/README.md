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
  filtered. A cold feed's first page usually passes through.
- **icanhaz decides every response; a reload costs no model call.** Every
  item of a response is asked about, decided before or not: what icanhaz
  has stored comes back at once, with the verdict your policy gives it
  *now*, so a policy edited at the tray reaches the next load both ways
  (a removed item comes back, a kept one goes). The plugin keeps each
  answer (`d/<rubric version>/<video id>`) and uses it only when icanhaz
  cannot be reached at all: then the feed is filtered from what was
  decided before. When icanhaz answers with a refusal (the annotator
  denied or revoked) the response passes through untouched and nothing
  remembered is used: revoking the annotator stops the filter at the next
  response. An item `pending` passes through whatever was remembered (its
  rubric is no longer the one in force).
- **You can see what it did.** One log line per removal, and
  <https://www.youtube.com/__witm/ytfilter/review> (also on `m.`) lists the
  last 200 removals: title, channel, labels, the reason, when, and a link.
  It answers only a navigation you make (typed, or a bookmark: the
  browser's `sec-fetch-site: none`, `sec-fetch-mode: navigate`,
  `sec-fetch-dest: document`, which a page's scripts cannot set), so
  YouTube's scripts cannot read it with `fetch`; anything else goes on to
  YouTube as if the plugin were not there. What remains: a service worker
  of the site sees that navigation's response. TODO: serve the page from
  the proxy's own origin instead.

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

`kind` is a select, so it is given as `kind:select=…`. Either order of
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
| `handle-event(request)` | those hosts, `/__witm/ytfilter/review` only |
| `annotator` | `allow: state.day_tokens < 500000`: the budget of the inference grant held for it (it never gets a model of its own) |
| `local-storage` | keys under `d/` and `s/` only |
| `clock`, `logger` | |

## Settings

Edited at the tray (or `witm plugin configure ezco/ytfilter --set …`):

| setting | default | meaning |
|---|---|---|
| `mode` | `remove` | `remove` takes items judged not worth it out of the feed; `mark` keeps them and prefixes their titles with the labels that judged them (`[clickbait 1000] …`): a dry run |
| `log-removals` | `ids` | what the log says of a removal: `ids` the video's id, its labels and the surface; `full` also its title and the annotator's reason; `off` nothing |
| `fresh-asks-per-minute` | `256` | at most this many videos not seen before are sent to the annotator a minute (0 to 10,000); past it they are shown unfiltered. A search page and its continuations are 20 to 45 videos each |
| `deadline-ms` | `1500` | how long a response waits for annotations (0 to 6000: witmproxy gives a plugin ten seconds an event, and a call may take two seconds more than its wait to read what is stored) |

## What it stores, and who can read it

In the plugin's local storage at witmproxy:

- `d/<rubric version>/<video id>`: what icanhaz said about each video it
  was asked about (verdict, labels, reason), so **the id of every feed
  item seen**. With icanhaz deciding every response, this is only the
  fallback for a daemon that cannot be reached (and, for the cap on fresh
  asks, how the plugin tells a video it has seen from a new one). Kept
  until witmproxy's key budget for the plugin (4,096 keys by default) is
  full; nothing deletes it but removing the plugin.
- `s/removals`: the last 200 removals, newest first, each with the title,
  channel, labels, reason, surface and time: what the review page shows.
- `s/rubric`, `s/asks`: the rubric version last seen, and this minute's
  count of fresh asks.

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
before are asked about a minute; past that they are shown unfiltered and
the log says so once a minute.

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
- Decisions of an old rubric are never deleted (local storage has no
  listing), and witmproxy limits a plugin to 4,096 keys by default: past
  that the plugin stops remembering, which matters only while icanhaz is
  unreachable. TODO: bucket decisions by id.
- The labels a `mark` prefix and the review page name are those scored 500
  or more (else the highest): the policy that made the verdict is private to
  icanhaz.
- `mark` also prefixes every accessibility label of the item that begins
  with its title, so a very short title (`OK`) prefixes an unrelated label
  that happens to begin with it.
- Two responses filtered at once may each append to the review list and one
  append can be lost.
