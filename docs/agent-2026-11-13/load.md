# Load-sensitive tests (mission 7, item 8)

What they waited for, and what changed. Outer waits on an event a test is
not about are `test_utils::EVENT_DEADLINE` (60 s, `within`); tight bounds
run from the event.

- Log flood: a 5 s event timeout on 100k host calls. Timeout 60 s; asserts the breach is recorded.
- Saved copy aged 5 s under a 6 s lease (1 s for two loads): 60 s lease.
- Four-task cap: counted `min(answered, 4)`. An `unreachable` lookup (it starts nothing) is asked again; exactly 4 asserted; held work under a 30 s deadline so no slot frees mid-count.
- `two_plugins_…`, flood test: model call within 10 s; held calls past a 5 s deadline. Outer 60 s, held deadline 30 s, twin warmed first.
- Tray's revoke/narrow: `Deadline(5s)` on the tray's own call. 60 s; delays run from the daemon's acknowledgement.
- `under_a_child_daemon`: "promptly" span included compiling noop (5.3 s). Compiled before the stop.
- Short lease: polled 100 ms up to 5 s. Waits until `lease.holds()` is false, then one call must be refused.
- Registration under a snapshot: timed against 400 ms (430 ms seen). Clock-free: it must return while the snapshot is held.
- `test_http*`, CONNECT policy: fixed ports. Port 0.
- Child `icanhazd` ready: 30 s (`START_DEADLINE`). 60 s under `cfg(test)` only.
- Broker persistence: fixed 200 ms sleep. Waits for the row.

## Three gate runs beside a release build of witmproxy

Load average sampled every 30 s across the run; other builders were working too.

| run | commit | check-witmproxy (lib, remote, fresh, packaged) | check-icanhaz | check-ytfilter | failures | load mean / max |
|---|---|---|---|---|---|---|
| 1 | `ed7305c5` | 493 + 7 failed (stopped) | 136 + 1 failed (stopped) | 57, 15, 1 | 4 ytfilter e2e, 3 `provided_tests` (daemon ready > 30 s), broker persistence: last two fixed | 28 / 65 |
| 2 | `2d3066ba` | 500, 507, 8, ok | 42, 27, 137, 26, 190; 21, 8, 5, 3, 3 | 57, 15, 1 | none | 18 / 37 |
| 3 | `15877de6` (docs only since 2) | 500, 507, 8, ok | 42, 27, 137, 26, 190; 21, 8, 5, 3, 3 | 57, 15, 1 | none | 24 / 52 |

## The ytfilter end-to-end tests (`16b27ad1`)

What run 1's four failures waited on, and what they wait on now
(`plugins/ytfilter_tests.rs`):

- The file's own `within` (10 s): `test_utils::within`; the settings and rubric calls: `EVENT_DEADLINE`.
- `DAEMON_DEADLINE` 8 s (a 45-item batch was cut under load and never decided): 60 s, with the plugin's event timeout raised to match (`witmproxy_over_limited`).
- `Fallbacks` (a pass that fell back passed): gone. A filtering pass is `settled`: one load to ask (filtered, or failing open with only what should go gone and no notice), the served work waited on, the next load asserted outright. The plugin's own wait (six seconds at most) is its own; the fail-open path is one test, `an_answer_not_ready_within_the_wait_fails_open`, certain at `deadline-ms` 0.
- The cap test slept to the next minute and expected four ids gone: it reads the minute's count (`s/asks`) at the cap and the cap's notice on each load, whichever minute; a seen video is asked at a cap of 0.
- The spent budget looped three loads: one load, the work waited on, one assertion.
- "the warm-up's rubric is kept": the warm-up's first load could be `pending`; `set_up` loads it again once decided.

Proof: the ytfilter tests five times in a row beside a release build of
witmproxy looping in its own target directory, load sampled every 30 s:
8 passed each time (27, 16, 17, 17, 38 s); load 5.7 to 26.9, mean 12
(lighter than run 1's 28 to 65: the other builders were quiet). Then
`check-witmproxy.sh`: 517 and 524 (1 ignored each), 8, packaged ok.

Left: under heavy load a stored lookup queued behind a busy daemon can
outlast the plugin's two-second allowance and read as `unreachable`
(SESSION.md); the slow-answers test, at `deadline-ms` 1, is the one most
exposed to it.
