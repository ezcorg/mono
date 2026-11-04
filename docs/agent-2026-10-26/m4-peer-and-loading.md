# Mission 4, stream peer-and-loading (B7)

Two items: several peers in one window (`?peer=N`), and a loading state
while the vault is first prepared from a snapshot. Budget 4 h; spent
about 0.7 h (21:31 to 22:15), roughly 0.25 h on item 1 (with the
Automerge fix it surfaced) and 0.45 h on item 2.

Matrix: `scenarios/accept-peer-and-loading.scenario.mjs` (12 runs: 6
scenarios in both engines).

## 1. `/?peer` with several peers

**Problem.** `?peer` gave the page one peer, and the pair was joined by
hand (share, paste the link into the peer).

**Decision.** `?peer=N` is N editors in all, the page's included (at
most 6, `MOST_EDITORS`); a bare `?peer` (or anything not a count ≥ 2)
still means two. With a count the page makes the room for the person:
the first editor shares its note for editing (`share.make`), each peer
opens the link in turn (`share.open`) and all go live (`liveByDefault`,
as the share dialog and the toolbar's join do). A bare `?peer` stays the
sharing note's walkthrough by hand, as `sharing.md` describes it. I chose
`?peer=3` over `?peer&peers=3`: one flag, and the number reads as what
it is. A room is made afresh on each load: it is neither kept
(`remember` off) nor reopened from kept shares.

**What was built.** `sharingMode` gains `editors` and `room`
(`src/demo/sharing.ts`). In `App.tsx`, the peer pane became a
`PeerPane` component per index (its own device key,
`ezco-demo-peer-device` for the first as before and `-2`, `-3`... for the
others; its own vault, store prefix, transport and window, with its title
bar, live status and a "Peer n ×" close). A small `room` coordinator,
once per page, starts when the host's note has loaded and every peer is
made. `window.editors` holds the editors in order, `window.peers` the
peers, `window.peer` the first (as before). `demoDriver.all()` joins
every peer. CSS: `.dev-panes` wraps, each window `flex: 1 1 400px`
(three across at 1400: 443 px each; at 1000 two of 472 px and the third
alone, 960 px wide), shorter windows (`min(60vh, 640px)`) from three on so
two rows fit.

**Found on the way, fixed (it blocked the scenario in Firefox).** About
one Firefox run in three, every live session of the page died: "index
out of bounds" in Automerge's finalizer (`__wbg_automerge_free`), then
"Module terminated" from every call. Cause: `initLive` checked
`isWasmInitialized()` and instantiated when false; two editors starting
at once each instantiated the wasm, the second instance replaced the
first, and the first's documents were later read and freed against the
second's memory. It shows with two editors (`?peer=2`) too. Fix:
`initLive` shares one instantiation (`initializing`). Before: 3 of 9
Firefox runs failed (`tmp/sc-pl5-*`, `tmp/sc-pl6-*`). After: 15 of 15
passed (`tmp/sc-pl7-*`), and the final run.

**Scenarios.** `pl-peer-3-type-in-the-third` (and `-dark`): `?peer=3`
in a fresh context; three windows, each with its field and its live
status ("synced with 2 peers · … · live · verified"), each editor hearing
two other devices; the second peer clicks into the note, the third types
a sentence at the end of the last paragraph; the words are once in every
editor, and two peers' carets are drawn in the first; the layout is
measured (one row at 1400, all ≥ 400 px; at 1000 two then the third
under them, wider) and shot. `pl-peer-2-room-of-two`: the room of two,
the peer types, the host sees it and the caret. `pl-peer-bare-is-the-
walkthrough`: a bare `?peer` has two windows, "Peer ×", nothing shared,
no note in the peer. No other scenario uses `?peer`; the vitest `demo/`
suite (`sharing.test.ts`, its `sharingMode` cases extended) passes.

The lib's helpers read `window.editor`; a step acting in a peer's window
points it there first (`lookAt`), noted in CLAUDE.md.

**Shots.** `shots/m4-peer-and-loading-1-peer3-{1400,1000}-{light,dark}-{chromium,firefox}.png`.
Seen: at 1400, three windows in one row, each with its title bar
(sharing.md, the two others' avatars, the save dot), "Peer 1 ×" and
"Peer 2 ×" on the peers, the theme switch on the first; in the first,
the second's caret in the first list item and (off screen, at the end)
the third's; the third's window scrolled to its typed words. At 1000,
two windows on the first row and the third across the second, the note
wider there. In dark the windows are dark; the page header stays light
(the demo's, SESSION.md).

## 2. A visible loading state for the snapshot restore

**Problem.** The demo's first open in a browser restores its snapshot
(323 files then, 339 at the acceptance pass: the package grows, and the count with it; 2.7 MB gzipped) into the store before anything is made: the
window stood empty for 2-5 s (minutes in Firefox's OPFS on disk) with
nothing said.

**Reproduced.** Not as a run before the change: there was no state to
wait on (no editor exists until the open ends, and nothing said a
restore). The scenario was written with the storage and editor pieces
and is the verification; the empty window it replaces is the demo's
old order in `App.tsx` (`await loadVault()` before `createEditor`).

**Approach.**

- Storage: `restoreSnapshot(fs, bytes, { onProgress })` reports `{ done,
  total, bytes, totalBytes }` before the first write, after each batch,
  and at the end. With a listener the batches are capped at a twentieth
  of the files (at least 25): 14 steps for 323 files, about a dozen more
  IndexedDB commits than the 500-file batches (still well under a
  second on IndexedDB here). `browserVfs(name, { snapshot, onProgress })`
  hears it from the worker that writes (the store, or the broker for a
  vault in memory) on a `MessagePort` handed along with the mount and
  passed on by the broker; the port is closed when the mount answers, so
  no report lands after the vault is open. A restore retried on a new
  store (the lending page closed) reports nothing more; its end is still
  the mount's answer. A snapshot already restored (304, same digest) says
  nothing: no loading state on later opens.
- `deferredVfs(opening)` (storage): a filesystem whose every call waits
  for the open. It lets a host make its UI before the vault is open,
  which is what a loading state needs; the alternative (drawing the line
  in the demo's own title bar, outside the editor) would have kept it off
  the editor's test surface and out of codeblock.
- Codeblock: `ToolbarCore.showProgress({ done, total, label? } | null)`
  draws one toolbar status line ("Preparing the vault… 120/323"),
  changes its text in place as the count moves (never drawn again: the
  vitest checks the element is the same), puts `data-progress` on the
  panel, and takes it down at null. Put away by the person (Escape, a
  click), it stays away for that preparation; over a list in use it is
  not drawn. `showToolbarProgress(view, p)` (a state effect) is the API
  for a code block on its own. Codeblock's demo (`example.ts`) now opens
  over `deferredVfs` and takes `?snapshot=<url>`.
- Editor: `showVaultProgress(editor, p)` (vault-progress.ts) keeps the
  count until the toolbar is made and draws it through the toolbar's core
  (again on a toolbar made anew, as live mode does). The test surface:
  `restore: { done, total, active, drawn }` (the last count, kept after
  the end), busy `restore` while active.
- Demo: the vault is made over `deferredVfs`, the editor at once. The
  seeds go into the store inside the open, before the promise resolves,
  so the editor's read of `test.md` finds it; only a cleared vault
  (nothing restored) is opened first, to ask whether the note exists.
  `keepStore.attach` waits for the open (it needs the store's name).
  `?tabs` panes get the count too.

**Threshold: none.** The line shows for the frames the restore lasts,
however short. A first open is once per browser, and while it runs the
window has nothing else in it: a line saying why is no flash. Measured
here, both engines show it for about 2 s and 12-14 counts (Chromium's
OPFS 2.7-5 s, Firefox's IndexedDB about 2 s, on tmpfs). Nothing is waited
on OPFS in Firefox.

**Scenario.** `pl-restore-shows-progress-then-the-note` (and `-dark`):
an init script records every distinct text the progress line showed,
frame by frame; the scenario waits on the test surface (`restore`), shoots
the line when the count has moved, waits for `ready`; then asserts every
text read "Preparing the vault… n/total", the total > 100, the count came
to the whole and ended, not busy, the line gone, `test.md` shown. A
reload restores nothing and draws nothing (`restore` null, no texts).
Codeblock alone: `editor.browser.test.ts`, "says how far the preparation
has come in its toolbar…": a fake slow restore over `deferredVfs`, three
files written one at a time as the test lets each, the line at 0/3, 1/3,
2/3 (the same element), gone, the file opened with the restored text.
Editor: `visible.test.ts`'s preparation case (the line drawn and
painted, the state, the same element on a new count, gone at null).
Storage: `snapshot.test.ts` (the reports, batch sizes, `deferredVfs`),
`browser.browser.test.ts` (`onProgress` through the workers, none on a
second open), both engines.

**Shots.** `shots/m4-peer-and-loading-2-preparing-{light,dark}-{chromium,firefox}.png`:
the title bar's field reads `test.md`, under it the one-line list
"Preparing the vault… 50/323" (Firefox) or "25/323" (Chromium), the note
empty beneath, the outline's "DOCUMENT" head. Dark the same on the dark
surface.

**Open.** Without a toolbar the count is drawn nowhere (the test surface
has it): a corner line at the chrome's end would do (TODO in
`vault-progress.ts`, SESSION.md). Bytes are reported by storage but not
shown (the file count reads better at this size).

## Gates

- typecheck (editor), build: editor (`tsc -p tsconfig.lib.json`),
  codeblock (`tsc`), storage: clean.
- storage `test:run`: 242 passed (9 files); its browser file in Firefox:
  65 passed.
- codeblock `pnpm test`: unit and browser pass (94 passed, 27 skipped);
  the e2e project fails without `CHROME_PATH` (puppeteer looks for
  `/usr/bin/google-chrome`), and with `CHROME_PATH=/work/bin/pw-chromium`
  `editor.spec.ts` fails 7 cases at the tip too (checked against the
  tip's `example.ts`; SESSION.md), the other e2e files pass.
- vitest `demo/` 5 passed; `visible` and `layout` 15 passed (and the
  new visible case).
- `pnpm test:run` once: 1238 passed, 3 failed under load
  (`sync-plugin` "under the gate", `link-preview` popover, `own-line-keys`
  preview); the three files alone: 121 passed.
- `--grep accept-peer-and-loading`, both, 2 workers: 12/12.
- The groups the demo's open path touches: `storage.scenario` 7/8 (the
  switch recipe in Chromium timed out on the Commands mode under the
  load of a parallel vitest run; alone it passes), `accept-idb` 10/10,
  `accept-tabs-splits` 56/58 and 2 open as before (two Chromium failures
  under the same load pass alone).

## Files

- `src/typescript/storage/src/snapshot.ts`, `deferred.ts` (new),
  `browser/{index,snapshots,store.worker,shared.worker}.ts`, `index.ts`,
  tests, README.
- `src/typescript/codeblock/src/panels/{toolbar-core,toolbar}.ts`,
  `src/index.ts`, `src/editor.browser.test.ts`, `example.ts`.
- `src/typescript/markdown-editor/src/lib/editor/extensions/vault-progress.ts`
  (new), `extensions/toolbar.ts`, `testing.ts`, `index.ts`,
  `live/sync-plugin.ts` (`initLive`), `visible.test.ts`; `src/App.tsx`,
  `src/App.css`, `src/demo/sharing.ts`, `sharing.test.ts`; README,
  CLAUDE.md; the matrix.

## Fix round (critic, about 0.5 h)

- **Typed while preparing, lost** (`pl-crit-typed-while-preparing-is-not-lost`,
  failing in both engines). Cause: the editor's *initial* load did not hold
  the input (only `loadFile`'s switches did), so during the restore the
  empty note took keys and the file replaced them. Decision: hold, not
  "not editable": the initial load now holds the input as a switch does
  (`filesystem.ts`), and the kept keys are typed into the loaded note as a
  paragraph of their own before its first block (`BLIND_PARAGRAPH`, the
  join's mechanism). A click into the empty note names no place in the
  file: mapped, it put the words inside the title ("@Typed while
  preparing. joinezco…"), so the click is dropped. Every host with a slow
  store gains it, not only the demo. The case now asserts the words once
  in the loaded note: passes in both engines.
- **A click put the progress line away.** `showProgress` drops the
  status line's click-outside rule (Escape and typing in the field still
  put it away); asserted in the critic case and in codeblock's test.
- **Last report droppable** (two channels, no order): `browserVfs` says
  the whole at the mount's answer when the last report heard fell short.
- **Unhandled rejections** of the demo's open promise: handled.
- Gates: matrix both engines, 2 workers: 16/16. vitest `demo/`, `visible`,
  `layout`, `autosave`: 33 passed; `code-files` 5 passed (a first run
  under the machine's memory pressure, 0 GB free, timed out in 4 files;
  A/B with the hold reverted and restored: 5/5 each, so load). Codeblock
  `editor.browser.test.ts` 21 passed.

## Fix round 2 (acceptance, about 0.4 h)

- **A snapshot that is not one** (`accept-pl-codeblock-bad-snapshot`,
  open until now): a missing `?snapshot=` file is answered by the dev
  server with its page (200), and the restore threw "CBOR: bad length 28"
  uncaught, nothing said. Now `restoreSnapshot` says "Not a snapshot: …"
  before writing anything (no stamp kept, so the next open tries again);
  the toolbar's progress line takes `{ error }` (`ToolbarProgress`,
  `showToolbarProgress`, the editor's `showVaultProgress`), drawn in the
  danger colour (`--ezco-mde-danger` where the editor gives it, else
  codeblock's own), put away by Escape or typing, not a click; the host
  opens the vault without the snapshot. Codeblock's demo and the editor
  demo both do (`pl-fix-demo-bad-snapshot-said`: a route answers HTML for
  `snapshot.bin`; the test surface's `restore.error`, the title bar's
  line, the seeds' note open, nothing thrown). The case's marker is gone.
- The matrix's codeblock server is `CODEBLOCK_URL` (default 5224) and its
  snapshot is the run's own server's.
- Recorded: stacked caret labels (SESSION.md); the snapshot's count is
  339 now (the note said 323).
- Gates: matrix both engines, 2 workers: 36/36 (with
  `CODEBLOCK_URL=http://127.0.0.1:5193/`, codeblock's vite there);
  storage node 156, codeblock `editor.browser.test.ts` 21; editor
  typecheck clean.
