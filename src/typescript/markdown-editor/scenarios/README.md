# Scenarios: the demo, driven as a person drives it

Playwright scenarios against a running demo that do what the maintainer
does (type, click, paste a share link into the other browser) and assert
what they would see, in Chromium and Firefox, from the host's side and
the peer's. Unit tests measure the logic; a scenario is the evidence that
an item works for a person.

## Running

Start the dev server (it carries the `?ws` relay), then:

    pnpm scenarios [--browser chromium|firefox|both] [--grep <name|tag>]
                   [--url http://127.0.0.1:5173/] [--keep] [--headed] [--dark]
                   [--ff-profile <dir>] [--ff-disk]

On this machine the browsers are the wrappers:

    CHROMIUM_BIN=/work/bin/pw-chromium FIREFOX_BIN=/work/bin/pw-firefox \
      dev pnpm scenarios --browser both --url http://127.0.0.1:5174/

- `--url` defaults to the demo's port, `http://127.0.0.1:5173/`; a
  worktree's dev server on another port needs it given. The runner
  prints the URL it uses.
- One browser at a time, scenarios in sequence, each in fresh contexts.
- Output: a table on stdout, `tmp/scenarios/report.json` (per scenario:
  steps, failed assertions, log, screenshots, the pages' console errors)
  and the screenshots, numbered in order, under
  `tmp/scenarios/<browser>[-dark]/<scenario>/NN-<side>-<name>.png`: a
  picture story per scenario. Exit code 1 on any failure.
- `--dark` clicks the title bar's ☾ (Firefox ignores Playwright's
  emulated colour scheme on the demo). `--keep` keeps earlier pictures.
  `SCENARIO_VERBOSE=1` prints each scenario's log as it runs.
- Firefox: the host runs in a persistent profile
  (`ff-profile-scn-host-<port>`, so worktrees on other ports never share
  a profile lock), warmed before the first scenario. The peer is a fresh
  context (`?join` restores nothing).
- A persistent host profile keeps what the server served it, headers
  included: after a change to the dev server's response headers (COOP,
  COEP) delete `/dev/shm/ff-profile-scn-host-<port>` or Firefox will go
  on treating the page as it was (a player card saying "this page
  blocks embedded players" after the COEP header was dropped).
- Firefox's profiles are on tmpfs (`/dev/shm`) where there is one.
  Firefox's OPFS syncs the disk several times per file; on this
  machine's disk (about 22 ms an fsync) the demo's first open took
  90-180 s and a scenario 15-30 s, on tmpfs 1.5 s and 6-7 s.
  `--ff-disk` puts them back on disk (`/work`, the system temp dir).
- Timeouts per scenario: 240 s in Chromium, 600 s in Firefox
  (`timeout` on a scenario overrides).
- A whole run takes about 25 minutes per browser. Run it in the
  background (the Bash tool's `run_in_background`), not under a
  `timeout` shorter than that: a `timeout` that expires signals the
  browsers and the runner together. The runner then stops, says
  `SIGTERM: the run stops here`, writes the report with the scenario of
  the moment `stopped` and the rest `not run`, and exits 143. (Before,
  Playwright's own signal handler closed the browsers and the run went
  on: the scenario of the moment failed with "Target page, context or
  browser has been closed" and every later one in 0 s, which read as a
  browser dying part-way.)
- A browser that goes away during a run for another reason (a crash, a
  kill from outside) costs only the scenario it went away in: the runner
  relaunches it before the next one, and the scenario's error says so.
- `tmp/scenarios/events.log`: every page, context and browser `crash`,
  `close` and `disconnected`, a signal, a relaunch, each scenario's
  start and end, with the scenario and step they happened in; and every
  ten seconds the free memory, `/dev/shm`'s use and each browser's
  process tree (RSS, threads, processes). Look there first when a run
  dies.

## The two sides

- `t.host()`: the demo on `?ws`, its vault (`sharing.md` open), a
  context of its own. Seeds are written afresh on each load, so a
  persistent profile starts every scenario from the seeded note.
- `t.peer()`: `?join&ws`, an empty vault in memory, another context.
- A reload of the host's page writes the seeds again (`sharing.md` as
  seeded); the share the host made is reopened from its store (the
  demo's kept share), so the shared copy is the share's, not the seed.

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
- `t.shot(page, name)`, `t.shots(name)` (every open side).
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

Reading, for assertions (reading `window.editor` is fine; acting through
it is not):

- `textOf`, `markdownOf`, `statusOf` (the live status's words),
  `caretsOf` (the others' carets drawn: name, key, visible),
  `caretPositionOf` (this page's caret), `drawnCaretPositionsOf` (where
  the others' carets are drawn), `suggestionBarsOf`, `suggestedTextOf`,
  `titleBarOf` (the field's text, the dropdown's rows), `waitFor`.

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
- Fresh text: type something no earlier run typed (`sentence(who)`), so
  a persistent profile's leftovers cannot pass an assertion.
