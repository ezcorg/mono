# Scenarios: the demo, driven as a person drives it

Playwright scenarios against a running demo that do what the maintainer
does (type, click, paste a share link into the other browser) and assert
what they would see, in Chromium and Firefox, from the host's side and
the peer's. Unit tests measure the logic; a scenario is the evidence that
an item works for a person.

## Running

Start the dev server (it carries the `?ws` relay), then:

    pnpm scenarios [--browser chromium|firefox|both] [--grep <name|tag|file>]
                   [--workers N] [--slow] [--acceptance] [--url http://127.0.0.1:5173/]
                   [--out <dir>] [--keep] [--headed] [--dark] [--ff-disk]
                   [--rerun <dir of an earlier run>]

On this machine the browsers are the wrappers:

    CHROMIUM_BIN=/work/bin/pw-chromium FIREFOX_BIN=/work/bin/pw-firefox \
      dev pnpm scenarios --url http://127.0.0.1:5184/

- Both engines by default, at once; within each, `--workers` workers (a
  sixth of the cores by default: 2 here, what this VM sustains), each a browser of its own taking
  scenarios off the engine's queue, the longest first (by the last
  report's times). `--workers 1` runs one at a time, for debugging.
- Scenarios are isolated by construction: fresh contexts, a device key per
  page (sessionStorage), and the relay (`ws-relay.ts`) joins only sockets
  that name each other's device key (from a share link), so two
  scenarios' shares never meet (a collision would need two random 32-byte
  keys to be equal).
- `slow: true` (or the tag `slow`): the one real-time proof of a timing
  window (`timing.scenario.mjs`); run only with `--slow` or when `--grep`
  names it exactly. `solo: true`: a scenario that needs the machine to
  itself, run after every pool has drained, alone. (None needs it today.)
- `open: '<why>'`: a scenario failing on an editor bug recorded for the
  stream that fixes it: it runs and is listed apart ("open"); its failure
  does not fail the run, and its passing is said, so the marker can go.
- No screenshots by default: `t.shot`/`t.shots` take pictures only with
  `--acceptance`; a failed scenario always leaves a last shot of each side.
- Output: a line per scenario as it ends (`(over 20 s)` marks one over the
  budget that is not `slow`), then a table, the ten slowest, the wall and
  CPU time (the runner's and its browsers'); `<out>/report.json` (per
  scenario: worker, steps, failed assertions, log, screenshots, console
  errors) and the screenshots under `<out>/<browser>[-dark]/<scenario>/`.
  `--out` defaults to `tmp/scenarios`; two runs at once need two. Exit
  code 1 on any failure.
- `--dark` clicks the title bar's ☾ (Firefox ignores Playwright's
  emulated colour scheme on the demo). `--keep` keeps earlier pictures.
  `SCENARIO_VERBOSE=1` prints each scenario's log as it runs.
- Firefox: every context is fresh, as in Chromium (no persistent profile
  any more). Its launched profile is in the system's temp directory, which
  the runner points at tmpfs (`/dev/shm`): Firefox's OPFS syncs the disk
  several times per file, and on this machine's disk the demo's first
  open took 90-180 s; on tmpfs a fresh context opens the host page in
  about 2 s. `--ff-disk` leaves the temp directory alone.
- Timing: the pages run `?timing=fast` (small flush pause, heartbeat,
  liveness and presence windows: `FAST_LIVE_TIMING`) unless a scenario
  says `timing: 'real'`.
- Timeouts per scenario: 90 s in Chromium, 120 s in Firefox, 300 s for a
  slow one (`timeout` on a scenario overrides). The budget is 20 s.
- A signal (a `timeout` expiring) stops the run: the scenarios of the
  moment end `stopped`, the rest `not run`, the report is written, exit
  143. A browser that goes away mid-run costs its worker only the scenario
  it went away in: the worker relaunches it.
- `--rerun <dir>` runs only what failed in `<dir>/report.json` (not the
  `open` ones), each in the engine it failed in and only in this run's
  `--browser`; "nothing to rerun" and exit 0 when nothing did. A report
  with a stray rejection outside any scenario exits 1: no rerun clears
  it.
- Stray rejections: a promise a scenario left pending (a `waitForEvent`
  before an action that threw) rejects when its context closes, with no
  one listening. The runner takes it rather than letting Node exit, and
  it counts: it is charged to every scenario running at that moment (a
  worker keeps its scenario one event-loop turn past closing its
  contexts, when such a rejection arrives), each of which fails with it
  among its failures, even if it had passed; with several workers a
  neighbour may be charged too (Node does not say whose it was), which
  a rerun alone settles. One with no scenario running fails the run.
  All are in `report.json` (`strays`: time, message, scenarios charged)
  and counted in the summary line. Handle a wait you may not reach
  (`wait.catch(() => {})`, then `await wait`).
- CI: `src/scripts/check-editor-scenarios.sh` (the workflow
  `.github/workflows/editor-scenarios.yml`) starts the dev server, runs
  the suite, then its failures again one engine at a time with one
  worker, then what failed there once more: a failure counts only if it
  fails both reruns. It stops the server; runnable at home in the
  dev shell (`PORT=5187 dev src/scripts/check-editor-scenarios.sh
  --grep <x>` for a part). The browsers there are
  `src/scripts/pw-chromium.sh` and `pw-firefox.sh`: Playwright's
  downloads through nix-ld with the dev shell's libraries.
- `<out>/events.log`: every page, context and browser `crash`, `close`
  and `disconnected`, a signal, a relaunch, each scenario's start and end,
  with the worker, scenario and step; every ten seconds the free memory,
  `/dev/shm`'s use and each browser's process tree. Look there first when
  a run dies.

## Waiting: never by the clock

No `waitForTimeout`, no sleep (operator message m8). A scenario waits for
the state that says what it needs, read from the editor's test surface
(`editor.storage.testing`, `src/lib/editor/testing.ts`):

- `idle(page)`: the editor has nothing under way (no load, no code block
  reading its file, no save scheduled or written, no typing waiting to be a
  live change, nothing being signed or applied, no caret waiting to be
  sent, no join, no preview fetch, no fence file waiting).
- `settled(pages)` / `t.settled(pages)`: every page idle and the live ones
  ready (their document in) and holding the same changes: what one side
  did has reached the others. The wait before asserting that something did
  *not* arrive. A side live but never ready (a joiner whose document never
  came) is a timeout here, naming it "(live, not ready)"; it once passed as
  in step and the scenario asserted on a side that would never receive
  (m4-load.md). A page not live at all is not compared.
- `stateOf(page)`: the whole state (`file`, `blocks`, `save`, `status`,
  `live`: people here or away, carets, pending, heads, `beats`, suggestions;
  `share`, `previews`, `busy`).
- `ready(page)` after a load or reload; `fileOpen(page, name)`;
  `selectionRead(page)` after a click or a caret key (Chromium reads the
  caret a task later); `drawn(page)` (that, and two frames); `frames(page)`;
  `menuShown`/`menuGone`, `rowShown`, `stillOf(page, selector)` (no
  animation running), `slash(page, name)`, `slashEmbed(page, url)`,
  `pasteIntoNote(page, text)`.
- A timing window is waited out by counting heartbeats (`live.beats`), and
  only in `timing.scenario.mjs`.
- `answered(page)`: the title bar's list answers the field's text (no
  search under way, the list drawn for it): before reading rows that may
  rightly be none.
- No person's pace either (operator message m12: "Every wait is on exposed
  state, never a sleep and never a person's pace"): keys are typed without
  a delay, and a click is `clickAt`/`clickOn` (pressed, until the press is
  seen, released, until the editor has read the caret), not a press held
  80 ms.

## The two sides

- The page a scenario asks for is the page it was written against: since
  mission 10 the demo's plain URL is a workspace whose editors share, so
  `t.address` pins a plain query to `?notabs&nopeer`, `?tabs` to
  `?tabs&nopeer` and `?ws` to `?ws&notabs` (`pinned` in `lib.mjs`). A
  scenario about the defaults themselves passes `DEFAULTS` (`?defaults`,
  which the demo does not read): its query is left as written
  (`accept-m10-defaults.scenario.mjs`). `t.plain` is the pinned plain
  page, for a scenario that opened the bare address; `t.url` stays the
  dev server's address (a base for the demo's files, not a page to open).
- `t.host()`: the demo on `?ws`, its vault (`sharing.md` open), a
  context of its own. Seeds are written afresh on each load (a reload's
  too).
- `t.peer()`: `?join&ws`, an empty vault in memory, another context.
- A reload of the host's page writes the seeds again (`sharing.md` as
  seeded); the share the host made is reopened from its store (the
  demo's kept share), so the shared copy is the share's, not the seed.
- A reload of a peer's page (`?join` or `?ws`) joins its share again by
  the kept link (sessionStorage), live as before; a joined note is the
  share's copy in the share's own store, never the vault's file of the
  same name.

Both reach each other through the dev server's relay (`ws-relay.ts`), as
two browsers side by side do. Each page is its own device.

## Writing one

A file `scenarios/<topic>.scenario.mjs`:

```js
import { sharedPair, typeAt, textOf } from './lib.mjs'

export const scenarios = [{
    name: 'peer-types-in-a-list',
    tags: ['live'],
    // browsers: ['chromium'],   // only with a reason, written here
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the peer types in the list')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), ' and more')
        await t.within(host, async () => (await textOf(host)).includes('and more'), 3000, 'the host to show it')
        await t.shots('typed')
    },
}]
```

`t`:

- `t.host()`, `t.peer()`: the pages (made on first call).
- `t.step(name)`: names what follows (in the log, the report, failures).
- `t.shot(page, name)`, `t.shots(name)` (every open side): with
  `--acceptance` only.
- `t.side(name, query)`: another person's page (`?join&ws` by default) in a
  context of its own; `t.newContext()` and `t.openIn(context, query, side)`
  for a page in a context the scenario holds (a second host).
- `t.address(query)`: the demo's URL with the scenario's timing.
- `t.settled(pages, ms)`: `settled`, a timeout recorded as a failure.
- `t.expect(cond, message)`, `t.eq(actual, expected, message)`: record a
  failure and go on, so later steps still show what they show.
- `t.within(page, fn, ms, message)`: wait for `fn(page)`; a timeout is a
  recorded failure, not an exception.
- `t.log(...)`.

A thrown error (a helper that could not do its part, a timeout) ends
the scenario; a last screenshot of each side is taken either way.

## Helpers (`lib.mjs`)

Acting, with real input only:

- `openPalette(page)`: the commands key per engine (Ctrl+Shift+P in
  Chromium, Ctrl+Alt+P in Firefox; `keys.ts`), clicking into the note
  first if it does not hold the focus.
- `runCommand(page, name)`: palette, type, wait for the row, Enter.
- `shareNote(page, rights)`: *Share this note…*, Tab, ↓ to `rights`
  (`read`, `comment`, `edit`), Enter; returns the link read off the
  dialog field's selection, and presses Ctrl+C.
- `joinByToolbar(page, link)`: click the title bar's field, paste
  (`pasteText`), wait for the selected "Open share link" prompt, Enter,
  wait for the note. Returns `'paste'` or `'insertText'`.
- `pasteText(page, text)`: the clipboard written by the page itself,
  then Ctrl+V (granted in Chromium; allowed after the click in Firefox);
  when the paste does not arrive, Ctrl+A, Backspace and
  `keyboard.insertText`. The peer writes the link to its own clipboard:
  this proves a real paste, not a copy carried from the host's browser.
- `openFile(page, name)`: the title bar's file search, type, Enter.
- `typeAt(page, locator, text)`: click at the end of the element's text,
  End, type with a delay per key.
- `sharedPair(t, rights)`: host shares, peer joins by the title bar,
  shots after each.
- `warmPreview(page, url)`: setup for a page whose card is fetched: the
  dev server's `/__preview` asked until it answers (a cold fetch through
  the proxy can outlast the route's 8 s and answer no preview).

Reading, for assertions (reading `window.editor` is fine; acting through
it is not):

- `textOf`, `markdownOf`, `statusOf` (the live status's words),
  `caretsOf` (the others' carets drawn: name, key, visible),
  `caretPositionOf` (this page's caret), `drawnCaretPositionsOf` (where
  the others' carets are drawn), `suggestionBarsOf`, `suggestedTextOf`,
  `titleBarOf` (the field's text, the dropdown's rows), `waitFor`.

The layout-shift check:

- `columnOf(page)`: the shown note's column (`.ezco-mde-body-host`): its
  left edge, width, and whether it is at its max width (the measure).
- `layoutShifts(t, page, table, { threshold = 2 })`: for each row
  `{ name, act, moves }` of the table, the column before and after
  `act(page)` (which waits for its own end); a move of the left edge or
  the width over the threshold fails, named, unless the row says it
  `moves`; so does a row where the column is not at its max width (the
  check would say nothing there). `accept-chrome-2` keeps the table: a
  note with and without an outline, the file tree, the rail's fold, the
  comments panel, tabs switched under `?tabs`. Add a row for any new
  transition that could move the note.

## What a scenario must and must not do

- Real input: `page.keyboard`, `page.mouse`, `locator.click`, a paste.
  Never `window.editor.commands`, `window.demo` or a dispatched event to
  act.
- Both sides: whatever is live, shared or suggested is checked on the
  host and on the peer, a shot of each per step.
- Assert what the person should see, even where the editor does not do
  it yet: a scenario that fails honestly is the item's open record.
- Both browsers. A scenario limited by `browsers` says why in a comment,
  and the reason must be the harness, not the editor.
- Fresh text: type something no other scenario types (`sentence(who)`).
- Never wait by the clock: see "Waiting". Where no state says what a step
  needs, expose it on the test surface (testing.ts) rather than sleep.
- One acceptance matrix per stream (`accept-<stream>.scenario.mjs`); the
  earlier passes' files are in git history.
