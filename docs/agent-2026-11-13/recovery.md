# `recovery`: what happens when a plugin fails

Status: design (2026-11-16, mission 7), written before the code and
before its critique. The maintainer's decision, replacing question 8 of
mission 6: whether a failing plugin fails open or closed is **the
operator's policy**, not a manifest knob.

## Problem

A plugin fails when it traps, runs out of time or of a resource limit, or
returns an error. Today witmproxy then fails the request, unless the
operator made *every* plugin fail open (`--plugin-recovery fail-open`).
A per-plugin override exists in the database (`LimitOverrides.recovery`)
and no command sets it. Nothing stops a plugin that fails every time from
being run every time, at up to `--timeout-ms` (ten seconds) a request.

Three things are wanted: the policy per plugin; an honest account of what
"fail open" can restore once a plugin has read a body; and automatic
disabling that a hostile site cannot use as a switch.

## What exists (mission 5 and 6, kept)

- `RecoveryPolicy::{FailClosed, FailOpen}`, global default `fail-closed`.
- Under `fail-open` the host hands the plugin a `TeeBody`: the frames the
  guest pulls are kept (reference-counted, not copied) up to
  `--max-event-recovery-buffer-bytes` (16 MiB), with the event's metadata
  snapshotted. On failure the event is rebuilt (what was read, then what
  was not) and the chain goes on with it. Past the budget the record is
  dropped whole and a failure fails closed: a truncated event is worse
  than none.
- Under `fail-closed` no tee is installed and nothing is kept.

## Design

### 1. The policy is the operator's, per plugin

One default for all plugins and an override per plugin, stored with the
plugin (the existing `limits` column), never read from a manifest.

```
witm run --plugin-recovery fail-closed|fail-open            (default: fail-closed, as today)
         --max-event-recovery-buffer-bytes <n>              (default: 16 MiB, see 2)
         --plugin-breaker auto|on|off                       (default: auto, see 3)
         --plugin-breaker-failures <n>                      (default: 5)
         --plugin-breaker-window-secs <s>                   (default: 120)
         --plugin-breaker-cooldown-secs <s>                 (default: 600; 0: until reset by command)

witm plugin add <file> [--recovery fail-open|fail-closed]   set at install
witm plugin policy <id> [--recovery fail-open|fail-closed|default]
                        [--recovery-buffer-bytes <n>|default]
                        [--breaker on|off|default]
                        [--breaker-failures <n>|default] [--breaker-window-secs <s>|default]
                        [--breaker-cooldown-secs <s>|default]
witm plugin reset <id> [--host <host>]                      close a tripped breaker
witm plugin list                                            shows policy (and whether it is the default or
                                                            an override), and what is tripped
```

The admin API carries the same: the plugin resource gains `policy`
(resolved values, each marked `default` or `override`) and `breaker`
(what is tripped, since when, until when); `PUT …/plugins/{id}/policy`
and `POST …/plugins/{id}/breaker/reset`, behind the admin API's
authentication like plugin install. The admin UI's plugin page shows
both and has the reset.

A policy change takes effect at the plugin's next event; it needs no
restart and does not touch the plugin's grants.

**What counts as a failure**, for the policy and for the breaker: a trap;
the handler or its body relay cut for time (`--timeout-ms`, the relay's
idle bound and cap); a resource limit that ends the call (memory, fuel,
epoch); an error returned from `create` or `handle`. A returned error is
included, a change: today it fails closed whatever the policy. A plugin
that wants to block a request answers it (a response, or `none`); an
error says "I could not do my job", which is what the policy is about.
Not a failure: `none`; a capability call the plugin handled as a result;
an upstream body that failed under the plugin (host review 11, finding
6: the client's response fails because the upstream's did, under either
policy, and the plugin is not blamed).

### 2. Failing open after a plugin consumed a body

The body is a stream, read once. To forward the original after a plugin
read some of it, the host must still hold what was read.

- **Fail-closed plugin: nothing is kept.** No tee, no snapshot. This is
  the default, so the default costs nothing.
- **A plugin that does not read the body: nothing is kept** beyond the
  snapshot of the event's metadata (method, URI, status, headers). The
  tee keeps only frames the guest pulls.
- **Fail-open plugin that reads: the host keeps what it has read**, as
  shared references to the frames (no bytes are copied; the cost is that
  they are not freed until the plugin's run ends), up to the cap.
- **The cap: 16 MiB per event, per plugin** (`--max-event-recovery-buffer-bytes`,
  override per plugin). Why 16: what a content plugin rewrites is a
  document (HTML, JSON, a script). YouTube's largest are 1.5 to 3 MiB
  decoded; 16 MiB is five times that, while media segments and downloads
  are either outside a content plugin's scope or pass the cap harmlessly
  (below). The copy is not the dominant memory term for such an event:
  the plugin's own store may hold up to `--max-memory-mb` (1 GiB) and
  its output up to `--max-response-body-bytes` (128 MiB). The copy adds
  at most 16 MiB beside those, and lives only while that plugin runs on
  that event.
- **Past the cap** the plugin goes on running: the host drops the record,
  marks the event unrecoverable and logs it once (a limit breach). If the
  plugin then succeeds, nothing was lost. If it fails, **the request
  fails**, as under fail-closed, and the failure counts. The alternative
  was to stop the plugin at the cap and forward the original; rejected,
  because then sixteen megabytes of padding would switch off any
  fail-open filter that otherwise works, for free.
- **Once bytes have gone downstream** there is nothing to fail open *to*:
  the client already has a status line and part of a body.
  - A content plugin's output is not sent while the plugin runs: the host
    builds the client's response after the relay ends (mission 6,
    "Unfinished": a rewritten body arrives whole). So for `inbound-content`
    a failure at any point before the relay's end is recoverable under
    the cap. When the proxy learns to stream a rewritten body, the rule
    is already here: the record is dropped at the first byte sent
    downstream, and a later failure cuts the response.
  - A `wasi:http` body the guest itself streams after `handle` returned
    (a synthesised or wrapped response) is consumed by the client while
    the guest runs. A failure there cuts the response (the stream is
    reset; the client sees a failed transfer, never a clean short body),
    under either policy, and counts as a failure.
- **Side effects are not undone**: storage writes, log lines, tokens
  spent. Fail open restores the event, not the world.

Measured (to be filled by the build, in "As built"): requests a second
and peak resident memory through a body-reading plugin, for 64 KiB, 1 MiB
and 16 MiB bodies, fail-closed against fail-open; and through a plugin
that reads no body.

### 3. Automatic disabling: a breaker per plugin and host

**The rule.** A tripped breaker *predicts* failure: for the traffic it
covers, the host applies the plugin's own failure policy without running
the plugin.

| the plugin's policy | tripped means, for covered traffic |
|---|---|
| fail-open | the plugin is skipped; the event goes on as if the plugin were absent |
| fail-closed | the request is refused, with the same answer a failure gives; the plugin is not run |

So a breaker never changes *what* a failure does, only how far one
failure is taken to speak for the next. That is the answer to the hazard
in the brief: a hostile site that makes a fail-closed plugin fail on
purpose gets its own traffic refused faster, never passed.

**Why not plugin-wide.** If N failures anywhere disabled the plugin
everywhere, one site could switch a fail-open filter off for every other
site (and, with the breaker on, make a fail-closed plugin refuse every
other site). A failure is evidence about the traffic that caused it. So
the breaker's key is **(plugin, host)**: the host of the request the
event belongs to, as the plugin's own scope sees it; timer events, which
have none, share one key per plugin. A site can then trip the breaker
for its own host, where every one of its responses could fail the plugin
anyway.

**States.** Closed (the plugin runs; failures are counted in a sliding
window). Open after `failures` failures within `window`: covered events
get the policy without the plugin, for `cooldown`. Then half-open: one
event runs the plugin as a probe while the others are still covered; a
success closes the breaker, a failure opens it for another cool-down.
`cooldown = 0` keeps it open until `witm plugin reset`. A reset, a
policy change, a plugin update or a restart closes every breaker of the
plugin: the state is in memory only. That is safe in the direction that
matters: closing a breaker means the plugin *runs* again.

**Defaults, decided.** `--plugin-breaker auto`:

- **fail-open plugins: on**, 5 failures in 120 s, cool-down 600 s. The
  operator chose "the page matters more than the plugin"; a plugin that
  times out on a host costs ten seconds a request there, and skipping it
  is what each failure does anyway. 120 s because five timeouts in a row
  on one connection take fifty. A cool-down, not "until a human comes",
  because the common causes are transient (a site's bad deploy, a slow
  upstream) and a proxy is often headless; a persistent cause costs one
  probe per host every ten minutes.
- **fail-closed plugins: off.** The operator chose "no traffic without
  the plugin's say". There a failure is often about one response, and a
  breaker would turn it into ten minutes of refusals for the whole host:
  an outage amplifier, and a lever for whoever can make one response
  fail. Left off, each request still gets its own run. An operator whose
  fail-closed plugin burns the proxy's time can turn it on
  (`--breaker on`), and gets the row above: refusals without the run,
  never a bypass.

**What a hostile site still gains, said plainly.** Against a *fail-open*
plugin, a site that can make the plugin fail (a stall of `--timeout-ms`
on each response is enough) already passes unfiltered at ten seconds a
response; with the breaker it pays five stalls and then passes at full
speed for the cool-down. Fail-open is for plugins whose target is not
their adversary; a filter that must hold against the site it filters is
fail-closed, and its breaker stays off. A page on another site can trip
a host's breaker only by making *that host's* responses fail the plugin
(a reflected search term, say). To make that visible rather than silent,
failures of requests the browser marks as another site's
(`Sec-Fetch-Site: cross-site` and not a top-level navigation) are logged
and **not counted**: a page cannot set that header, so a breaker trips
on the user's own requests and navigations only.

**Bounds.** At most 256 hosts tracked per plugin; the entry evicted when
full is the one that failed longest ago, a tripped one only when all are
tripped. Eviction forgets a prediction, so the plugin runs again there.
Host names are shown escaped and cut at 253 bytes wherever they are
printed.

**Visible.** One warning when a breaker opens (plugin, host, the count,
the window, what covered traffic now gets, how to reset), one line when
it closes; `witm plugin list`; the admin API and UI. Covered events are
counted, not logged one by one.

### 4. ytfilter

The plugin keeps its own fail-open code as the first line (it relays a
body unparsed after five seconds, and treats every annotate failure as
"keep"). The README tells the operator to install it with
`--recovery fail-open`, which covers what the plugin cannot catch itself
(a trap, the host's timeout). Its manifest says nothing.

## Alternatives

- **A manifest field** ("this plugin is fail-open"). Rejected by the
  maintainer: the plugin's author does not know whether the operator
  values the page or the filter.
- **Keep a full copy for every event.** Simple, and the default would
  pay for it.
- **Stop the plugin at the cap and forward the original.** Padding
  bypass, above.
- **A plugin-wide breaker.** One site switches the plugin off for all.
- **A breaker that disables a fail-closed plugin.** The bypass the brief
  names.
- **Persist breaker state.** A restart then cannot be used to retry a
  plugin; but persisted "skip this plugin" for a fail-open plugin
  outlives its cause. In memory.

## Hostile parties

- **A hostile site** can make a plugin fail on its own responses (as it
  always could). New: for a fail-open plugin with the breaker on it
  thereby stops the plugin for its own host for the cool-down; it cannot
  affect another host's breaker except through that host's own responses
  to the user's own requests; it cannot grow the breaker table past 256
  entries a plugin; it cannot make the host hold more than the cap per
  in-flight event of a fail-open plugin; it can never turn a fail-closed
  plugin's failure into forwarded traffic.
- **A hostile plugin** gains nothing by failing: under fail-open the
  original goes on (which it could have returned), its side effects are
  already bounded by its grants, and a tripped breaker only stops it. It
  cannot read or set its own policy (no capability exposes it). It can
  make the host hold up to the cap per event by reading a body and then
  stalling: bounded by the cap and `--timeout-ms`.
- **A slow upstream** stalls a relay; the idle bound cuts it and under
  fail-open the client gets the original body at the upstream's pace.
  That counts toward the breaker of the upstream's own host only.
- **A local process without the admin credential** cannot set a policy
  or reset a breaker; both are admin API calls.

## What tests must show

Per plugin: a fail-open override on one plugin and not another, same
event, both failing (one recovers, one refuses); set by command line and
by the API, shown in `plugin list`, survives a restart. Body: a plugin
that reads k bytes and traps, the client gets the original bytes exactly
(property over k and chunking); past the cap the request fails and the
log says why; a fail-closed plugin's events allocate no recording; a
returned error fails open under fail-open. Mid-stream: a guest-streamed
body whose guest traps cuts the response, never a clean short body.
Breaker: trips at exactly N within the window and not across it; covered
traffic gets the policy without a guest call (count calls); other hosts
still run the plugin; half-open probe both ways; reset by command;
fail-closed default never trips; fail-closed with the breaker on refuses
and never forwards (the property: no sequence of failures makes a
fail-closed plugin's matching request reach the upstream or the client
unhandled); cross-site failures are not counted; the table is bounded
under 10,000 distinct hosts. Costs: the measurements of section 2.

## Critique

(to be filled in after the design attack)
