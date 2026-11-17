# `recovery`: what happens when a plugin fails

Status: design (2026-11-16, mission 7), revised after its critique (the
table at the end says what changed), before the code. The maintainer's
decision, replacing question 8 of mission 6: whether a failing plugin
fails open or closed is **the operator's policy**, not a manifest knob.

## Problem

A plugin fails when it cannot be started, traps, runs out of time or of
a resource limit, or returns an error. Today witmproxy then fails the
request, unless the operator made *every* plugin fail open
(`--plugin-recovery fail-open`). A per-plugin override exists in the
database (`LimitOverrides.recovery`) and no command sets it. Nothing
stops a plugin that fails every time from being run every time, at up to
`--timeout-ms` (ten seconds) a request.

Three things are wanted: the policy per plugin; an honest account of
what "fail open" can restore once a plugin has read a body; and
automatic disabling that a hostile site cannot use as a switch.

## What exists (kept)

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
         --plugin-recovery-buffer-bytes <n>                 (default: 16 MiB; the old name
                                                             --max-event-recovery-buffer-bytes stays as an alias)
         --plugin-recovery-total-bytes <n>                  (default: 256 MiB, all recordings together)
         --plugin-breaker fail-open-only|all|off            (default: fail-open-only, see 3)
         --plugin-breaker-failures <n>                      (default: 5; at least 1)
         --plugin-breaker-window-secs <s>                   (default: 120; at least 1)
         --plugin-breaker-cooldown-secs <s>|manual          (default: 600)

witm plugin add <file> [--recovery fail-open|fail-closed] [--breaker on|off]
witm plugin recovery <id> [--mode fail-open|fail-closed|inherit]
                          [--buffer-bytes <n>|inherit]
                          [--breaker on|off|inherit]
                          [--breaker-failures <n>|inherit] [--breaker-window-secs <s>|inherit]
                          [--breaker-cooldown-secs <s>|manual|inherit]
witm plugin breaker reset <id> [--host <host as listed>]
witm plugin list                                            the policy (each value marked inherited or set
                                                            here) and what is tripped
```

One word for "use the global value": `inherit`. `manual` is a cool-down
that never ends by itself. Zero is refused for the breaker's numbers.
The admin API carries the same: the plugin resource gains `recovery`
(resolved values, each marked) and `breaker` (what is tripped, since
when, until when); `PUT …/plugins/{ns}/{name}/recovery` and `POST
…/plugins/{ns}/{name}/breaker/reset`, behind the admin API's
authentication like plugin install. (The word "policy" is taken: a
tenant has one.) The admin UI is that API and its Swagger page: there is
no other.

A change takes effect at the plugin's next event; it needs no restart
and does not touch the plugin's grants.

**What counts as a failure**: the plugin cannot be instantiated or its
component is missing (today the chain skips it under either policy: a
fail-closed plugin whose memory limit is set too low is silently
absent; that is a bug this fixes); a trap; the handler or its body
relay cut for time (`--timeout-ms`, the relay's idle bound and cap); a
resource limit that ends the call; an error returned from `create` or
`handle`; an error evaluating the plugin's scope for the event (today:
"no match").

A returned error is included, a change: today it fails closed whatever
the policy. A plugin that wants to block a request answers it (a
response, or `none`); an error says "I could not do my job". Setting a
plugin to fail-open prints that sentence, and the README carries it,
because a plugin that blocks by returning an error stops blocking.

**Not the plugin's failure**: `none`; a capability call the plugin
handled as a result; **an upstream body that failed under the plugin**.
For the last the shadow carries the event's upstream-failure slot and
the tee records the terminal error: a recovered event replays the error
where the upstream gave it, so the client's response fails as the
upstream's did (host review 11, finding 6, kept true under fail-open),
and nothing is counted against the plugin.

**What a refusal looks like**: a 502 with one fixed body. The plugin's
id and error text go to the log, not to the page (today the body
carries both).

### 2. Failing open after a plugin consumed a body

The body is a stream, read once. To forward the original after a plugin
read some of it, the host must still hold what was read.

- **Fail-closed plugin: nothing is kept.** No tee, no snapshot. This is
  the default, so the default costs nothing.
- **A plugin that does not read the body: nothing is kept** beyond the
  snapshot of the event's metadata. The tee keeps only frames the guest
  pulls, and **stops recording when the plugin's run ends**: on success
  the record is dropped and the tee becomes a pass-through (today it
  keeps recording whatever the next plugin or the client pulls: found by
  the critique), and after a rebuild likewise.
- **Fail-open plugin that reads: the host keeps what it has read**, as
  shared references to the frames (the cost is that they are not freed
  until the plugin's run ends), up to the cap. Each frame is charged its
  length plus a fixed overhead, so a body in one-byte frames cannot make
  the handles outweigh the bytes. Trailers are recorded too.
- **The cap: 16 MiB per event, per plugin**, override per plugin. Why
  16: what a content plugin rewrites is a document (HTML, JSON, a
  script). YouTube's largest are 1.5 to 3 MiB decoded; 16 MiB is five
  times that. The record is not the dominant memory term for such an
  event: the plugin's own store may hold up to `--max-memory-mb` (1 GiB)
  and its output up to `--max-response-body-bytes` (128 MiB).
- **All recordings together: 256 MiB** (`--plugin-recovery-total-bytes`).
  A recording that cannot grow within it becomes unrecoverable exactly
  as one past its own cap does. Sixteen events at the cap, or hundreds
  of ordinary documents.
- **How long**: for the plugin's run on that event. For a content
  plugin that is `handle` (`--timeout-ms`) and then its relay, which
  lives while the body moves and at most ten minutes (`RELAY_CAP`): a
  plugin that reads the cap and then moves a byte every nine seconds
  holds its record that long. The total budget bounds what that costs.
  The plugin's time does not run while the guest waits on the upstream
  for body bytes (fix round C, R1): neither `handle`'s `--timeout-ms` nor
  the relay's idle bound cuts a run that is waiting to read; such a wait
  is bounded by `RELAY_CAP` and by the upstream client's own read timeout
  (300 s), whose expiry is the upstream's failure. A stall therefore
  delays the page instead of unfiltering it. Idle while *not* waiting is
  the plugin's failure, as before.
- **Past the cap** the plugin goes on running: the host drops the
  record, marks the event unrecoverable and logs it once. If the plugin
  then succeeds, nothing was lost. If it fails, **the request fails**,
  as under fail-closed. The alternative was to stop the plugin at the
  cap and forward the original; rejected, because then sixteen megabytes
  of padding would switch off any fail-open filter, for free. (Section
  3 keeps this true with the breaker on.)
- **What is forwarded** is the event as the failed plugin received it:
  for a content plugin the *decoded* body the host handed it (the host
  had already removed `Content-Encoding` and `Content-Length`), byte for
  byte, not the upstream's wire bytes.
- **Recovery does not hand the failed plugin's store on.** The rebuilt
  body is the host's; the failed guest's store (up to 1 GiB, with
  whatever tasks it left) is dropped at the failure, not driven until
  the client has read the rest (today it is, when the failed plugin was
  the last in the chain: found by the critique).
- **Once bytes have gone downstream** there is nothing to fail open *to*.
  - A content plugin's output is not sent while the plugin runs: the
    host builds the client's response after the relay ends. So for
    `inbound-content` a failure at any point before the relay's end is
    recoverable under the cap. When the proxy learns to stream a
    rewritten body, the rule is already here: the record is dropped at
    the first byte sent downstream, and a later failure cuts the
    response.
  - A `wasi:http` body the guest itself streams after `handle` returned
    is consumed by the client while the guest runs. A failure there
    cuts the response (a reset, never a clean short body), under either
    policy. Today nobody observes that task's result: it is to be
    logged with the plugin's id, and a client that went away is told
    apart from a guest that failed.
- **Side effects are not undone**: storage writes, log lines, tokens
  spent.

Measured (to be filled by the build, in "As built"): requests a second
and peak resident memory through a body-reading plugin, for 64 KiB,
1 MiB and 16 MiB bodies, fail-closed against fail-open; and through a
plugin that reads no body.

### 3. Automatic disabling: a breaker per tenant, plugin and host

**The rule.** A tripped breaker *predicts* failure: for the traffic it
covers, the host applies the outcome the plugin's failures there have
been having, without running the plugin.

| the plugin's policy | tripped means, for covered traffic |
|---|---|
| fail-open | the plugin is skipped for the event (the connection is intercepted as before; other plugins run) |
| fail-closed | the request is refused with the fixed 502; the plugin is not run |

**Only failures whose outcome the breaker would repeat are counted.**
For a fail-open plugin that is a failure that *was recovered*. One that
could not be (past the cap, the total budget, a guest-streamed body)
failed the request, and counting it would let "pad, then fail five
times" buy ten minutes of skipping: the padding bypass again, for five
requests. Such failures are logged and never trip a fail-open plugin's
breaker. For a fail-closed plugin every failure refuses, and every
failure counts.

So a breaker never changes *what* a failure does, only how far one
failure is taken to speak for the next. A hostile site that makes a
fail-closed plugin fail on purpose gets its own traffic refused faster,
never passed.

**The key is (tenant or client, plugin, host).** If N failures anywhere disabled
the plugin everywhere, one site could switch a fail-open filter off for
every other site, and one tenant for every other tenant. The host is
the host of the client's request, taken **once, by the proxy, before
any plugin runs** (lower-cased, a trailing dot removed, the port kept
when it is not the scheme's default), never from an event a plugin
returned: a plugin can rewrite the request context later plugins see,
and must not be able to choose whose breaker a failure lands on. Timer
events and failures of `create` that belong to no request share one key
per tenant and plugin. (Fix round C, critique 4: traffic with no tenant is keyed by the
client's address, an IP without the port, at most 1,024 clients tracked
per plugin, the one that failed longest ago evicted: anonymous clients
are not one trusted party. A request with no host is answered 400 before
any plugin runs, so "no host" in a key only ever means "no request".)

**Which failures are evidence.** Three filters, each answering an
attack:

- *Whose request.* Only a request the browser marks as the site's own
  or the user's (`Sec-Fetch-Site: same-origin` or `none`), or one with
  no such header (a client that is not a browser), is counted, and only
  such a request can be the probe below. `cross-site` and `same-site`
  are not, navigations included: a page elsewhere can script five
  navigations to a slow URL of the victim's. The class is read from the
  client's request with the key, before any plugin could strip the
  header. A page cannot set these headers; a proxy client can, and is
  trusted with its own tenant's breakers.
- *One at a time.* A failure counts only if its event began after the
  last counted failure ended. Thirty requests of one page load failing
  together in a two-second outage of the plugin's backend are one piece
  of evidence, not thirty. Five counted failures are therefore five in
  sequence.
- *Whose stall.* The upstream's silence (a long poll, an event stream)
  is not the plugin's failure. Since fix round C (R1, R2) such a wait is
  not cut at all by the plugin's time; a run cut while a read on the
  upstream is pending (only `RELAY_CAP` can) is the upstream's, and so
  is a body that failed under the plugin, for request and response
  events too (their body is watched for both, under either policy). Any
  other failure while a read is pending, a trap or an error, is the
  plugin's and counts.

**States.** Closed (the plugin runs; counted failures in a sliding
window). Open after `failures` within `window`: covered events get the
row above, for `cooldown`. Then half-open: the next *countable* event
runs the plugin as the probe while the others are still covered;
success closes, a counted failure opens for another cool-down, and a
probe that ends with no outcome (the client went away) gives the slot
back without a new cool-down. `manual` keeps it open until
`witm plugin breaker reset`. A reset, a change of the plugin's recovery
settings, a plugin update or a restart closes the plugin's breakers:
the state is in memory. That is safe in the direction that matters:
closing a breaker means the plugin *runs* again.

**Defaults, decided.** `--plugin-breaker fail-open-only`:

- **fail-open plugins: on**, 5 failures in 120 s, cool-down 600 s. The
  operator chose "the page matters more than the plugin"; a plugin that
  times out on a host costs ten seconds a request there, and skipping it
  is what each recovered failure did anyway. 120 s because five timeouts
  in sequence take fifty. A cool-down, not "until a human comes",
  because the common causes are transient and a proxy is often
  headless; a persistent cause costs one probe per host every ten
  minutes.
- **fail-closed plugins: off.** The operator chose "no traffic without
  the plugin's say". There a failure is often about one response, and a
  breaker would turn it into ten minutes of refusals for the host: an
  outage amplifier, and a lever for whoever can make one response fail.
  Left off, each request still gets its own run. An operator whose
  fail-closed plugin burns the proxy's time can turn it on, and gets
  the row above: refusals without the run, never a bypass.

This is the operator's proposal in the brief, adopted, with the reason
for "off" being availability: with the tripped state defined as
"refuse", on would not be a bypass either, only an amplifier.

**Bounds.** At most 256 hosts tracked per tenant and plugin; the entry
evicted when full is the one that failed longest ago, a tripped one
only when all are tripped. Eviction forgets a prediction, so the plugin
runs again there. Host names are shown escaped and cut at 253 bytes
wherever they are printed, and `--host` takes them as listed.

**Visible.** One warning when a breaker opens (tenant, plugin, host,
the count, the window, what covered traffic now gets, how to reset),
one line when it closes; `witm plugin list`; the admin API. Covered
events are counted, not logged one by one.

### 4. ytfilter

The plugin keeps its own fail-open code as the first line. The README
tells the operator to install it with `--recovery fail-open`, which
covers what the plugin cannot catch itself (a trap, the host's
timeout). Its manifest says nothing.

## Alternatives

- **A manifest field.** Rejected by the maintainer: the plugin's author
  does not know whether the operator values the page or the filter.
- **Keep a full copy for every event.** The default would pay for it.
- **Stop the plugin at the cap and forward the original.** Padding
  bypass.
- **A plugin-wide breaker.** One site switches the plugin off for all.
- **A breaker that disables a fail-closed plugin.** The bypass the brief
  names.
- **Persist breaker state.** A persisted "skip this plugin" outlives its
  cause. In memory.

## Hostile parties

- **A hostile site** can make a plugin fail on its own responses, as it
  always could. New: against a fail-open plugin with the breaker on,
  five recoverable failures in sequence on the user's own requests to
  that site stop the plugin for that site for the cool-down. That is
  the price of fail-open, lowered from "a stall per response" to "five
  stalls per ten minutes": **fail-open is for plugins whose target is
  not their adversary.** It cannot trip another host's breaker from its
  own pages (the request classes above), cannot choose the key, cannot
  hold the half-open slot, cannot grow the table past 256 entries,
  cannot make the host hold more than the caps, and can never turn a
  fail-closed plugin's failure, or a fail-open plugin's unrecoverable
  one, into forwarded traffic.
- **What fail-closed does not cover, said plainly.** The policy governs
  a plugin that *was run and failed*. Whether a content plugin is run
  on a response is decided before that, by the content path's own
  conditions, and a site controls some of them: a response with no
  `Content-Type`, an error status, or a `Content-Encoding` the host
  does not decode is not offered to content plugins at all. Those gaps
  are older than this design and are in SESSION.md; this build closes
  the two that are failures by another name (a scope that errors, a
  plugin that cannot start). An operator who needs a content filter to
  hold against the site it filters should know the rest.
- **A hostile plugin** gains nothing by failing: under fail-open the
  original goes on (which it could have returned), its side effects are
  bounded by its grants, and a tripped breaker only stops it. It cannot
  read or set its own policy, cannot move a failure onto another
  plugin's or host's key, and cannot keep its store alive past its
  failure. It can hold a recording up to the cap for as long as its
  relay lives; the total budget bounds that.
- **A hostile proxy client** (a device of a tenant) can forge the
  request class and trip its own tenant's breakers. It is the user
  there. It cannot touch another tenant's.
- **A slow upstream** is not blamed for its own silence, and cannot use
  it: a pause before the last bytes used to cut a fail-open plugin and
  send the unfiltered page on (fix round C, R1); now the plugin waits
  with the client, up to `RELAY_CAP` or the upstream client's read
  timeout, after which the response fails.
- **A browser that sends no `Sec-Fetch-Site`** (older ones): its
  requests count, so for its users a site's cross-site navigations look
  like their own and can trip a fail-open plugin's breaker for a host the
  site does not own. `--plugin-breaker-count same-origin-only` stops
  counting headerless requests (R7), at the price of non-browser clients'
  failures not counting either.
- **A local process without the admin credential** cannot set a
  plugin's recovery or reset a breaker; both are admin API calls.

## What tests must show

Per plugin: a fail-open override on one plugin and not another, same
event, both failing (one recovers, one refuses); set by command line and
by the API, shown in `plugin list`, survives a restart; a plugin that
cannot be instantiated refuses under fail-closed (failing first) and is
skipped under fail-open; a scope that errors likewise. Body: a plugin
that reads k bytes and traps, the client gets the decoded original
exactly (property over k and chunking, trailers included); past the cap
and past the total the request fails and the log says why; a
fail-closed plugin's events allocate no recording; **after a fail-open
plugin succeeds without reading, a 32 MiB body flows and nothing is
recorded** (failing first); an upstream reset mid-body under a fail-open
plugin fails the client's response and is not counted (failing first);
a returned error fails open under fail-open; the 502 body is the fixed
one. The store: after recovery from the last plugin of a chain the
failed store is gone before the body ends. Breaker: trips at exactly N
counted failures within the window and not across it; thirty
overlapping failures count once; covered traffic gets the row without a
guest call (count calls); other hosts and other tenants still run the
plugin; a failure whose context a plugin rewrote lands on the client's
host; `cross-site` and `same-site` failures and navigations are not
counted and are never the probe; an idle cut while reading the upstream
is not counted; an unrecoverable failure of a fail-open plugin is not
counted; half-open both ways, and a dropped probe frees the slot; reset
by command; fail-closed default never trips; fail-closed with the
breaker on refuses and never forwards (the property: no sequence of
failures makes a fail-closed plugin's matching request reach the
upstream or the client unhandled); the table is bounded under 10,000
distinct hosts. Costs: the measurements of section 2.

## Critique

One fresh subagent on the lead's model attacked the first version of
this note as a hostile site, a hostile plugin, a slow upstream and a
streamed body, reading the code it stands on. Fourteen findings; what
each changed.

| # | finding | answer |
|---|---|---|
| 1 | The tee keeps recording after the plugin succeeded: a fail-open plugin that only reads headers pins up to the cap for every large body that follows, with no plugin running | accepted: the record is dropped and the tee passes through when the run ends (section 2); test failing first |
| 2 | A plugin that cannot be instantiated is skipped under either policy, so a fail-closed plugin's traffic is forwarded | accepted: a failure under the policy (section 1); existing bug, test failing first |
| 3 | A site bypasses a content plugin without any failure (no `Content-Type`, an error status, an odd `Content-Encoding`, a scope that errors, `host.`) | partly built: a scope error is a failure, the key's host is normalised; the rest said under "What fail-closed does not cover" and in SESSION.md |
| 4 | Fail-open recovery turns an upstream reset into a clean short 200 and blames the plugin | accepted: the shadow carries the upstream-failure slot, the tee replays the terminal error, nothing is counted (section 1) |
| 5 | Another site trips a victim's breaker with scripted top-level navigations; `same-site` siblings too | accepted: only `same-origin`, `none` or no header counts |
| 6 | The half-open probe: a cross-site request as the probe keeps it open for ever; a dropped probe leaves it half-open for ever | accepted: only a countable event probes; the slot is given back when the probe has no outcome |
| 7 | A plugin picks another plugin's breaker key by returning a forged request context, and can strip `Sec-Fetch-*` | accepted: key and class are computed once from the client's request before any plugin |
| 8 | The key has no tenant; any proxy client can forge the request class | accepted: the key gains the tenant; a tenant's clients are trusted with its breakers, said under hostile parties |
| 9 | Recovery hands the failed plugin's store onward and the proxy drives it until the client finishes | accepted: the store is dropped at the failure (section 2) |
| 10 | Blame is wrong for idle upstreams (a long poll is five "failures") and for bursts (one outage, thirty failures at once) | accepted: an idle cut while reading the upstream is not counted; a failure counts only if its event began after the last counted one ended |
| 11 | "A breaker never changes what a failure does" is false for failures that could not be recovered: padding plus five failures buys skipping | accepted: an unrecoverable failure never counts toward a fail-open plugin's breaker; the rule is restated |
| 12 | A recording lives for the relay's ten minutes, not `--timeout-ms`; one-byte frames undercount; nothing bounds recordings together | accepted: the text corrected, a per-frame overhead, a total budget of 256 MiB |
| 13 | A failure in a guest-streamed body after `handle` returned has no observer | accepted in part: the task's result is logged and a client's departure told apart; it is not counted for fail-open (11) and counts for a fail-closed breaker that is on |
| 14 | "The original bytes exactly" is the decoded body; trailers are not recorded; 206 goes through content plugins; chain order is a `HashMap`'s | wording corrected, trailers recorded; 206 and the chain order are older oddities, in SESSION.md |
| surface | `plugin reset` reads as "wipe"; "policy" is the tenant's word; three words for inherit; zero means three things; the 502 body carries the plugin's id and error; "as if absent" overstates; a returned error now failing open needs saying | the commands renamed (`plugin recovery`, `plugin breaker reset`), `inherit` and `manual`, zero refused, a fixed 502 body, the wording, a sentence printed when fail-open is set |

What it said holds: tying the breaker's effect to the plugin's own
policy; the per-host key and in-memory state; dropping the whole record
past the cap and letting the plugin run on.

## As built (mission 7, item 4)

Commits on `wip/m7a`: the four bugs and the fixed 502; the policy per
plugin; the recording's costs; the breaker as a state machine.

**Built as written.**

- The critique's findings 1, 2, 4 and 9, each with a test that failed
  first (`plugins/recovery_tests.rs`): the tee is released when the run
  ends; a plugin that cannot start (or has no component) fails under its
  policy; the tee records the error the body ended in and the rebuilt
  content keeps the upstream-failure slot; recovery returns a fresh store
  and drops the failed one. The 502 body is one fixed sentence
  (`proxy::PLUGIN_REFUSAL_BODY`).
- The policy per plugin: `witm plugin add --recovery --breaker`, `witm
  plugin recovery` (every flag takes `inherit`; zero is refused for the
  breaker's numbers; with no flags it shows), `witm plugin list` (each
  value set here or inherited). Through `ApiClient` when the proxy runs,
  the database when it does not. The plugin resource carries `recovery`;
  `PUT /api/plugins/{ns}/{name}/recovery`; `POST /api/plugins` takes
  `?recovery=&breaker=`. The global flags, with
  `--max-event-recovery-buffer-bytes` (and its env) kept as an alias.
- A returned error and a scope that cannot be evaluated are failures
  under the policy. Setting fail-open prints `FAIL_OPEN_NOTICE`.
- Costs: 64 bytes a frame on top of its length (`FRAME_OVERHEAD`),
  trailers recorded, `--plugin-recovery-total-bytes` shared by all
  recordings; past either bound the failure refuses and the error says
  which. "The decoded original" is tested exhaustively on the tee and
  swept through the registry (`panic-after:<bytes>`, a new adversarial
  mode), gzip included.
- `plugins/breaker.rs`: the state machine of section 3 over an injected
  clock, with the tests the note lists for it (trip at exactly N within
  the window, thirty overlapping failures once, other hosts and tenants
  unaffected, cross-site never counted nor the probe, uncounted failures
  never trip, half-open both ways, a dropped probe frees the slot,
  `manual`, reset, 10,000 hosts bounded at 256).

**What differs, and why.**

- Storage: every load path selected only `component, enabled`, so the
  `limits` column was never read and stored overrides had no effect at
  all; all three now select it. `deny_unknown_fields` was dropped from
  `LimitOverrides` (one field from a newer version discarded every
  override in the row); the new fields are omitted when unset, so a row
  that sets nothing new stays readable by older versions.
- A policy change does not reload the plugin: reloading revokes and
  reissues its grants. The registry keeps the changed overrides in a side
  map that wins over the loaded copy and is cleared when the plugin is
  replaced.
- The scope's error is a failure in the chain only. The CONNECT decision
  (whether to intercept) still reads an erroring scope as "no match".
- A failure past the cap is logged by the breach recorder (capped at 32
  warnings a plugin, as every breach) and named in the refusal's error.

**Second pass (the breaker wired, the code critique).**

- The breaker acts. The proxy reads the origin (normalised host,
  `Sec-Fetch-Site` class) once from the client's request and hands it
  to the request, response and content chains (`handle_event_from`); the
  key is (resolved tenant id, plugin, host), timers use the no-host key.
  Admission comes before the scope-error and start branches; covered
  traffic is skipped untouched (fail-open) or refused with the fixed 502
  (fail-closed). The probe's guard spans the run. Counted: a failure on
  a countable request that was not the upstream's (the body failed, or
  the relay was cut while the guest waited on the upstream: the body
  producer now stamps "waiting"), and under fail-open only a recovered
  one; under fail-closed a scope error and a failure to start count too.
  The brief's list says "any failure under fail-closed"; the design's
  "nothing is counted" for the upstream's failure and stall is kept for
  both policies, as it is the plugin's breaker, not the upstream's.
  Breakers close on a recovery change, an update and a restart.
- Views and reset: the plugin resource and `witm plugin list` show the
  tripped breakers of the tenants the caller may read (its own; others
  with `tenants:<id>:read`; the anonymous traffic's with `tenants:*:read`;
  everything with authentication off), escaped. `witm plugin breaker
  reset <id> [--host]` and `POST .../breaker/reset`, scoped the same way;
  with no proxy, a sentence.
- A scope error at CONNECT intercepts when a fail-closed plugin's scope
  errored, and those plugins are a scope error for every event of the
  connection (fix round C, critique 1); authority held but unavailable
  (a lapsed lease, a poisoned copy, an expired slot) is a scope error
  only where the plugin's own proposed scope matches or errors, a
  refused or revoked grant (no slot) a no-match (critique 2). So with
  `--plugins-icanhaz-lease` and the daemon away past it, a fail-closed
  plugin refuses the traffic it asked for, and nothing else.
- The lead's additions: a CONNECT to witm's own proxy port is refused
  (403, warned once per client); a proxy variable naming witm's own
  listener is not passed to the child daemon.

**Code critique (of the first pass).**

| # | finding | what changed |
|---|---|---|
| 1 | An update without `?recovery=` ran with no overrides until a restart | the install merges the stored row's overrides for the same publisher; another publisher's are dropped and the install says so; the `COALESCE` is gone |
| 2 | A CONNECT scope error tunnelled blind | it is in scope for interception; the chain applies the policy (proxy test: 502 where it was 200) |
| 3 | Authority held but unavailable read as "no match" | `ScopeVerdict::Error` for a lapsed lease, a poisoned copy, an expired slot; the mission-6 lease test checks fail-closed (502) and fail-open (skipped) |
| 4 | One recording budget for all tenants | a quarter of the total per tenant |
| 5 | A malformed row reset the policy; the next change wiped it | it loads fail-closed with one warning; a change refuses to write over it (409) and `--clear-limits` replaces it |
| 6 | No upper bound on the breaker's numbers | failures ≤ 1,000, window and cool-down ≤ 86,400 s, `checked_add`, the record trimmed to N |
| 7 | Fail-open exits that refused with the tee already released | the returned event is validated and taken back before the release; an error there is a failure under the policy (in the wiring commit; no test of its own) |
| 8, 9 | Tests that did not prove their claims | the budget per k; the returned error shown recovered and refused fail-closed; the reset for request, response and a later plugin |
| 10 | Error text reached the client | fixed texts, the error logged (no test: needs a host-side conversion failure) |
| 11 | The table leaked, logged under its lock, a stale failure in half-open | a table only on a counted failure; logs after the lock; a non-probe failure while tripped is ignored (the old "one at a time" rule already excluded it) |
| 12 | Races around the side map | inserted only for the plugin still in the map, cleared after `replace_plugin`'s swap; storage through `overrides_of` (no deterministic race test) |
| 13 | Conventions; a timeout read as unreachable; `--plugin-recovery` took any word | `.context()`; only a refused connection falls back to the database; the flag takes its two words |

**Measured** (release build, `src/scripts/measure-recovery.sh`; one
process per row; this VM, shared with another builder):

| plugin | body | fail-closed req/s | fail-open req/s | fail-closed peak RSS | fail-open peak RSS |
|---|---|---|---|---|---|
| reads and rewrites | 64 KiB | 4,180 | 4,222 | 65.6 MiB | 66.6 MiB |
| reads and rewrites | 1 MiB | 499 | 475 | 70.7 MiB | 68.5 MiB |
| reads and rewrites | 16 MiB | 25.1 | 25.1 | 144.2 MiB | 143.8 MiB |
| reads nothing | 64 KiB | 8,323 | 8,607 | 58.1 MiB | 58.6 MiB |
| reads nothing | 1 MiB | 1,656 | 1,656 | 59.5 MiB | 59.9 MiB |
| reads nothing | 16 MiB | 123 | 122 | 75.4 MiB | 74.6 MiB |

Through the registry (`perf_tests::measure_recovery_costs`: a content
event, the plugin, the client's body drained), one event at a time, for
three seconds a row. Fail-open costs nothing measurable here: the record
holds shared handles to frames the pipeline holds anyway while the
plugin reads them, and is released when the run ends (before the first
pass's fix it went on recording what the client pulled). The rows differ
from each other within the machine's noise (load 3 to 7 from another
builder). Not measured: many events in flight at once, where recordings
live side by side up to the total and the per-tenant share; the design's
"the record is not the dominant term" holds for one event, as here.

**Fix round C (the code critique of the wiring, and the host review m85).**

| # | finding | what changed |
|---|---|---|
| R1 | A pause of `--timeout-ms` before the last bytes unfiltered a fail-open content plugin's page | the plugin's time does not run while the guest waits on the upstream (handle deadline re-armed, relay not cut); bounded by `RELAY_CAP` and the upstream client's 300 s read timeout |
| R2 | Only content events told the upstream's failure apart | request and response bodies watched under either policy (error slot, waiting mark, no bytes kept); "waiting" excuses only a cut for time while a read is pending |
| R3 = 4 | Anonymous traffic shared one breaker party; a host-less request landed on the timers' key | the key's first part is the tenant, else the client's IP (1,024 tracked per plugin); a request with no host is a 400 before any plugin |
| R4 | A policy change lost to a racing reload or install | one async lock per plugin id around policy writes, installs, toggles, configuration changes |
| R5 = 7 | An update over a malformed row overwrote it | refused (409) unless `--clear-limits` / `?clear_limits=true` |
| R6 = 10 | `inherit` at install silently kept the stored override | refused at install (CLI and API) with the sentence naming `witm plugin recovery` |
| R7 | A request with no `Sec-Fetch-Site` counts | said under hostile parties; `--plugin-breaker-count same-origin-only\|headerless-too` |
| R8 | Bare `?` on two queries | `.context()` |
| 1 | A CONNECT scope error opened the host to the plugin's request scope | the plugins whose connect scope errored are carried into the connection and are a scope error for its every event; under fail-open an error alone does not intercept |
| 2 | A lapsed lease erred on every event of every plugin | the slot is looked up first: no slot is a no-match; unavailable authority is an error only where the plugin's own proposal matches or errors (the proposal is now kept compiled under a mirror) |
| 3 | The self-proxy 403 was bypassable by a re-resolving name, and the transparent path passed the proxy port | the blind tunnel checks the connected peer before relaying; the transparent path refuses the proxy port |
| 5 | The waiting flag stuck | cleared at end, trailers, error, and when the guest drops the stream |
| 6 | The child's proxy-variable check did nothing with the default bind | an unknown port (bind to 0) treats any address of this machine as ours |
| 8 | A run that failed before its outcome was a success | the report starts as a failure |
| 9 | A no-op recovery PUT reset every tenant's breakers | reset only when the resolved limits changed |
| 11 | Tests that could not fail | a half-open probe and an abort during it through the chain; `expect` reasons in the proxy tests |
| 12 | `measure-recovery.sh` hid failures | builds once, says which row failed, exits 1 |

**Open** (not done in fix round C, with the reason):

- The transparent proxy does not carry the plugins whose CONNECT scope
  errored into the connection (critique 1): its decision returns a bool
  through `transparent::should_intercept`; a fail-closed erroring scope
  there intercepts and the request scope decides. Time.
- `a_rewritten_context_does_not_move_the_key` with a plugin that really
  rewrites the context (critique 11): needs a new adversarial mode (a
  guest change and rebuild). Time.
- No end-to-end tests for: a lapsed lease leaving another host untouched
  through the proxy (critique 2, tested on the mirror); a name that
  changes its answer between two lookups (critique 3, the peer check is
  tested on the listener set); the 400 for a host-less request; a guest
  reading a request or response body (R2: no fixture does).
- A guest that spins without yielding cannot be cancelled by its caller
  dropping the future until the epoch deadline (found writing the probe
  test): a client that goes away then waits out `--timeout-ms`.
- Finding 13 of the design critique (the guest-streamed body's task
  result) and the lead's T3 (one proxy per instance): in SESSION.md.
