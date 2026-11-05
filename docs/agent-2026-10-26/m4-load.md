# Mission 4, stream `load` (A5): the editor under load

Budget 3 h. Branch `wip/load`, matrix `scenarios/accept-load.scenario.mjs`.

## The problem

Under `--workers 4` (the whole VM loaded) the typing peer's own note lost
what it typed live (`accept-c-live-callout-fold`, `-embed-in-list`,
`-task-d2`, "the peer sees what it typed"), and menus opened late
(SESSION.md, m3-fast-suite.md). Mission 3 throttled the typing peer's CPU
alone (6x, 20x) and saw nothing, so there was no reproduction.

## The mechanisms tried

Each runs the live-components scenario unchanged, with the condition on
from the first page load (a wrapper around `t.host`/`t.peer`):

| mechanism | result on the tip |
|---|---|
| none (control) | 3/3 pass |
| CDP `setCPUThrottlingRate` 6x on BOTH pages | 3/3 pass |
| 20x on both pages | 2-3 of 3 fail (1 worker: 1 of 1 passed); the peer never live |
| 40x on both pages | harness timeouts (the share's `idle` 10 s) |
| `taskset -c 0,1` on the runner's browser tree | 3/3 pass |
| relay holds every page message 300 ms (`?relayDelay=300`) | 6/6 fail, both engines, deterministic |
| relay holds the host's live channel 6.5 s (`relayDelayOn=ezco/live/`) | 6/6 fail, both engines: the peer's OWN Markdown lacks what it typed |
| relay 1000 ms on every message | the joiner's note never opens in 30 s (see SESSION.md) |

The relay delay is new: `ws-relay.ts` reads `?delay=<ms>[&delayOn=<channel
prefix>]` from the socket's URL and takes that socket's messages that much
later, in order; the demo passes the page's `?relayDelay`/`?relayDelayOn`
on (`relayUrl`, `src/demo/ws.ts`). Dev server only, local pages only, as
the relay is.

## What reproduced, and the causes

Three timeouts and one keying bug, each shorter than a loaded machine's
answer:

1. **The toolbar's join window gave up on a slow host** (cpu20,
   relay300). `?timing=fast` sets `joinTimeout` 2 s. Past it the field said
   "Not opened: no peer answered within 2 s", but the share's open went on
   and opened the note later, not live (live mode is started only in the
   success branch). The peer then typed into a plain note: nothing reached
   the host (`the host's Markdown holds the peer's …` failed, the peer's
   `live.on` false at the end). Reproduced by the relay holding each
   message 300 ms (a join is a few round trips).
2. **Live mode's 6 s hold let keys go onto a note not editable yet**
   (livehost6500). `liveByDefault` holds a joiner's keys until its session
   is ready, or 6 s at most. A joiner's note is not editable until the
   document comes; keys let go before that went nowhere. This is exactly
   the reported symptom: `the peer's own Markdown holds …` failed in 6/6.
3. **Every heartbeat dialled the link's host again** (found reading the
   livehost6500 run in Firefox: the live connection's age stayed ~330 ms
   on both sides). `connectPeers` gathered holders by key (grants, sync
   sessions) and the link's peer addresses as they are written:
   `ws:<key>` was a holder no connection's `remote` ever equals, so each
   heartbeat (0.5 s fast, 10 s real) opened another connection; the host's
   `take` replaced the standing one when that was the one it had taken,
   dropping what was on its way. With a host answering slower than a
   heartbeat, the joiner's session never got its document. This is
   SESSION.md's "replaced about every 0.5 s" (cause not found before).
   The same with `iroh:<key>;relay=…`. The host also dialled its own
   `ws:<key>` each heartbeat (refused by the relay).
4. The `settled` wait (lib.mjs) did not notice either: it compared change
   counts of sides with a live session only, so a peer not live, or not
   ready, was "in step" (changed in the fix round).

## The fixes

- `toolbar.ts` `joinShare`: the window still says "Not opened…" when it
  passes, but the open is not dropped: if it resolves later, the same
  opened path runs (status cleared, kept keys typed, `liveByDefault`).
  Weighed: lengthening the fast `joinTimeout` (hides the race; the window's
  own scenario, `timing-*-expiry`, is about a host that never answers and
  still sees "Not opened"); cancelling the open (the share has no way to).
- `live.ts` `liveByDefault`: after 6 s the hold lets go only if no live
  connection stands; with one standing and the session not ready (the
  document is coming) it holds up to 30 s. Weighed: holding until ready
  with no bound (a host gone would hold keys for ever, `idle` busy for
  ever); a flat 30 s (a joiner whose host is not live, with no connection,
  would wait 30 s instead of 6 for nothing).
- `live.ts` `connectPeers`: holders keyed by key (`keyOfAddress`: the
  transport prefix and `;` parameters off), each with the address to dial
  (its key, or the link's address when only the link names it). The
  non-eager order check now compares keys (it compared `ws:<key>`, which
  sorts above almost every key, so the joiner always dialled).
- Test surface: `live.connections` (`{ key, since }` per connection) and
  `live.connects` (connections given to the session since it started);
  README "The test surface".

## Verification

- `accept-load-relay300-{callout-fold,embed-in-list,task-d2}`: 6/6 fail
  on the tip (both engines), 6/6 pass with the toolbar fix.
- `accept-load-livehost6500-*`: 6/6 fail with the 6 s hold (the peer's
  own Markdown; the keying fix in, the tip's hold), 6/6 pass with both;
  with the hold fix but the old keying, 4 of 6 failed (connection churn:
  the joiner never ready). On the bare tip (7 s then) Chromium failed the
  same way.
- `accept-load-steady-connection`: the connection stands over eight
  heartbeats and none is made meanwhile; fails on the old keying in both
  engines (10 connections in 8 heartbeats), passes with the fix.
- `accept-load-cpu20-task-d2` (Chromium, `slow`): the load as the
  machine made it; passes with the fixes (about a minute).
- vitest `live.test.ts` "A peer address" (`keyOfAddress`).

## Gates

- typecheck, `pnpm build`: clean.
- Matrix `--grep accept-load`, both engines, 2 workers: 14/14.
  `accept-load-cpu20-task-d2` (slow, Chromium): 1/1.
- `--grep accept-c-live`, both engines, 2 workers: 72/72 (twice, before
  and after the last toolbar change).
- Touched groups: `accept-presence-selection` 36/36; `timing-fast-join-given-up`
  2/2; `accept-peer-and-loading` 32/36, the four failing being the
  `accept-pl-codeblock-*` ones that load codeblock's own demo on port
  5224, which was not running (connection refused; not this stream's).
- vitest `live/`: Chromium 302/302 (135 skipped); Firefox 298 + 3 failing
  in the one run (`boundary`, `components`, `sync-plugin`), each file
  passing alone (13/13, 61/61, 76/76). toolbar + palette both engines
  28/28; ws-relay and the node suite 20/20.
- `pnpm test:run` once: 1252 passed, 4 failed under load
  (`components` "a fence named by a file", `presence`, `embed-keys`,
  `emoji-picker`), each passing alone.

## Open

- Menus opening late under load: not looked at (out of the budget).
- The joiner's note never opening with every relay message held 1 s
  (SESSION.md). Probably the share's many round trips; not traced.
- "A second share's peer sometimes never went live" (m4-finish.md, open):
  the join window and the connection churn are both candidates; not
  reproduced as that scenario, so not claimed.

## Hours

About 1.2 h of the 3 h budget (22:52 to 00:02).

## Fix round

The critic confirmed the three causes (base files swapped in one at a
time) and found four things; all fixed:

1. **A late answer took the field** (`accept-load-critic-late-answer-keeps-field`,
   the critic's, 2/2 failing both engines): after "Not opened" the person
   typed `plan` in the field; the late answer set it to `sharing.md` and
   moved the focus. Now the late branch skips the field steps (status,
   focus, file name, "Opened, not live") unless the field still holds the
   link and has not the focus, and claims the field for the person
   (`fieldClaimed`) so live mode's start, which redraws the toolbar,
   carries their text and focus over. Live start and kept keys stay.
2. **iroh**: link addresses are `iroh:<hex endpoint id>;relay=…` and
   iroh-web names remotes in base64url (`keyOfEndpoint`), so stripping the
   prefix fixed nothing there. `keyOfAddress` decodes the hex (the editor
   does not import iroh-web: it knows no transport). Unit test with a real
   address shape; CLAUDE.md corrected.
3. **The 30 s hold was silent** under "synced … live": past 6 s the live
   status says "waiting for the note from <name>…" (`waitingForNote` on
   live storage, `statusText`), gone once the session is ready
   (`accept-load-livehost-wait-said`, host's live channel held 9 s). The
   held keys name their note (`persistence.heldFor`); `loadFileNow`
   drops them when another note opens, so they are never typed there (not
   covered by a scenario: read, and the matrix's joins pass through it).
4. **`settled` stricter**: every `live.on` side must also be `ready`
   (lib.mjs; scenarios/README.md); a timeout names "(live, not ready)".

Gates: matrix 18/18 both engines (twice); `--grep accept-c-live` 72/72;
`--grep boundary` 84/84; vitest `live/` Chromium 302 passed, 1 failing
(`live.test.ts` "a reader's live note takes no typing"), which fails on
the base tip `30a552ff` too (SESSION.md); `status.test.ts` passes.

Hours: about 0.4 h (00:30 to 00:53).
