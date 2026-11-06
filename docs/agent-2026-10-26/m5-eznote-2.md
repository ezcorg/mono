# Mission 5, stream `eznote-2`: the TypeScript worker stops, icon candidates

Branch `wip/eznote-2` from `a4b90929`. Two items, budget 4 h.

## 1. The TypeScript worker stops when its last fence is gone

### The problem

Mission 4 left it open (m4-eznote.md, fix round 2): the TypeScript
language server, started by a ```` ```ts ```` fence (on its first focus in
eznote, `languageServer: 'focus'`), lived as long as the page: 721 MiB PSS
in eznote with every tab closed. codeblock kept one client per language
for the page's life (`utils/lsp.ts`), and the server ran in a
`SharedWorker`, which a page cannot stop. The maintainer (answer 2): "Why
wouldn't these just be fixed?"

### Reproduced

There was nothing on the test surface to see a server by, so the
reproduction is the scenario below run against the base: it cannot see a
server stop (no `languageServers` in `state()`; codeblock had no count of
its users); in eznote the m4 acceptance pass measured the worker's process
staying (`accept-ez-mem-*` in m4-acceptance.md).

### The approach

codeblock (`src/utils/lsp.ts`, "The built-in server's lifetime"):

- **A reference per view.** `LSP.client` returns the client's plugin
  bundled with a small view plugin that counts the view while it is in it.
  It goes when the view is destroyed (a fence deleted, a note left, a tab
  closed) or when its file changes to another language (the compartment is
  reconfigured). Calls still waiting for the client to start count too, so
  a stop never races a file that asked a moment before.
- **A stop delay.** When the count reaches zero the server is stopped
  `setLanguageServerStopDelay(ms)` later (5000 by default; the demo's
  `?timing=fast` 500): the client disconnected, the worker terminated, the
  filesystem served to it hung up, the caches cleared. A reference that
  comes back within the delay keeps it: a fence is often re-made rather
  than kept (a node view re-drawn, a note left and come back to), and a
  restart costs the server's whole start (seconds of CPU). A new fence
  after the stop starts a new server.
- **A dedicated `Worker` per page**, not the `SharedWorker`. A page cannot
  end a SharedWorker (it ends only when no page holds it; closing a port
  does not tell it), so stopping one would need a protocol of releases
  counted inside the worker. The SharedWorker shared little: each page's
  connection already had its own server in it; only the compiler's code was
  loaded once for all tabs. The trade: a reader with several demo tabs
  showing TypeScript loads the compiler once per tab.
- **Remote servers** (a `RemoteLspProvider`'s, rust-analyzer over wRPC) are
  counted but not stopped: the connection is the host's (a TODO in the
  code for a `release()` on `LspConnection`).
- `languageServers()` and `onLanguageServersChange()` (exported) report
  what the page holds; the markdown editor's test surface gives it as
  `state().languageServers` (README, "The test surface").
- **The filesystem the server reads is always served from the page's
  thread** (fix round), and hung up at the stop. The first version handed a
  worker-served store (the demo's OPFS vault, `fs.connect()`) a direct port
  to the server's worker, expecting the store's side to hear a `close`
  event when the worker was terminated; neither Chromium nor Firefox fires
  it, so each start and stop left a peer and its port in the storage
  worker. The cost: the server's reads cross the page's thread on the way
  to such a store.

Alternatives weighed: the SharedWorker kept, with a release message
counted in the worker and `self.close()` at zero (the lead's first
option): more code on both sides, a page that crashes never releases, and
in WebKit the worker stays a process of its own (+25-37 MiB while it runs,
below). LSP `shutdown`/`exit` before terminating: the server keeps nothing
to write; terminating ends it at once.

### Measured in eznote (WebKitGTK 2.52.5, Xvfb :1)

A debug build (`tauri build --debug --no-bundle`: WebKit is the system's,
so the web process is the same as a release build's), a fresh `HOME`, a
vault with `fence.md` (a paragraph and one ```` ```ts ```` fence),
`scripts/memory.sh`, PSS in MiB, after 30-45 s at rest. The worker is now a
thread of the web process (`WebCore: Worker` in `/proc/<pid>/task/*/comm`),
not a fourth process; its coming and going was read from that thread.

| state | web process | total |
|---|---|---|
| a note with no fence (baseline) | 157 | 269 |
| `fence.md`, the worker running | 223 | 339 |
| the fence deleted, the worker gone (two runs) | 122 / 180 | 205 / 294 |
| m4, the SharedWorker running, the same tiny fence | 170 + 103 | 367 |

So the running server costs 66 MiB in the web process against m4's 103 in
a process of its own (the SharedWorker's process baseline is saved), and
stopping it returns 43-113 MiB of it at once. **Not all of it**: six
start/stop cycles in one window (`src/apps/eznote/scripts/worker-cycle.sh`, a fence typed, focused,
then deleted) left the web process at 211, 234, 245, 228, 256, 256 after
each stop (running: 263-306): WebKit's allocator keeps part of a
terminated worker's pages as the process's high-water, levelling off near
250. It is not the page's JavaScript: in Chromium the main thread's heap
after a forced GC grew 44.9 to 46.8 MiB over eight cycles of test.md and a
note with no code (the notes' own caches included). A SharedWorker that
closes itself would return its process whole in WebKit (if WebKit ends an
empty SharedWorker process: untested), at +37 MiB while it runs: a
decision below.

Shots: `shots/m5-eznote-2-worker-diagnostics-light-webkitgtk.png` (eznote,
the fence typed again after a stop: the new server's diagnostic drawn
under `t again`, the first two keys lost to the known focus race) and
`-fence-deleted-light-webkitgtk.png` (the note after the fence was
deleted, the worker's thread gone).

### Verified

- codeblock `src/editor.browser.test.ts`, "The TypeScript language
  server's lifetime" (2 cases, the real server in its worker, Chromium):
  two views, one changed to Markdown, the other destroyed: the worker
  terminated once; a TypeScript file again starts a new one, stopped again
  with its view. With a 60 s delay, a view destroyed and a new one made
  keep the same server (no terminate); the delay set to 0 and the views
  gone, it stops. A store with `connect` (as the demo's vault) is served
  from the page's thread: `connect` never called, the server runs and
  stops (3 cases now).
- Scenarios, `scenarios/accept-eznote-2.scenario.mjs`, both browsers:
  - `accept-eznote-2-ts-server-stops-with-last-fence`: a new note, a
    paragraph, a ```` ```ts ```` fence typed (running, one view); the
    paragraph to the end selected and Backspace (the note holds no fence;
    the server stops); a fence typed again (a new server runs).
  - `accept-eznote-2-ts-server-stops-when-notes-change`: a note with a
    ```` ```ts ```` fence (running); test.md (its ```` ```javascript ````
    fence and file windows keep a server, two views); a new note with no
    code (stopped); back to the first note (running again).
  Shots (`--acceptance`, light and `--dark`):
  `shots/m5-eznote-2-worker-fence-typed-{light,dark}-{chromium,firefox}.png`
  (the note with its fence, the code typed, both themes as the demo draws
  them) and `-fence-deleted-…` (the paragraph alone, nothing left of the
  fence).

## 2. Icon candidates

`shots/m5-icon/index.html` (the contact sheet: open it from disk) with
`png/` (96 PNGs: six candidates × app icon and bare × light and dark × 16,
32, 128, 512), `svg/` (each PNG's source), and `make.py`, which writes
both from one table of bars per candidate (Python's standard library;
`rsvg-convert` renders). `contact-sheet.png` is the page as Chromium draws
it, at half size. The app's icon is unchanged.

| | what the lines stand for | at 16 px |
|---|---|---|
| A. Note | three lines of text, the last short where the paragraph ends | bars 8, 8, 4 px, flush left, 2 px thick and apart; the short last line keeps it from a menu's ≡ |
| B. Heading | a short heavy bar over two light lines: a heading and its paragraph, Markdown's shape | a 5 × 3 px block over two 8 px hairlines: the faintest at 16 |
| C. The e | long, shorter, long, flush left and close: the e of "ez" without its spine (branding only for who looks) | bars 8, 5, 8 px flush left: the short middle reads as an E |
| D. Three strokes | brush strokes, middle shortest, bottom longest, as 三 (three) is written | plain bars 6, 4, 10 px centred: the long bottom keeps 三 |
| E. The line being written | two lines and a short third in the accent blue: the line being written now, alone or live | A's bars: only the colour tells it from A; monochrome, it is A |
| F. Haiku | three centred lines, 5 : 7 : 5 | bars 6, 10, 6 px centred: the long middle sets it apart from D |

Decisions:

- **16 px drawn by hand** (fix round): the first sheet rounded the design
  at 16 px, and five of the six came out as near-identical three-bar
  stacks (C's line even claimed 9/6/9 px where the tile drew 6/5/6). Now
  each candidate's bar spans at 16 px are whole pixels chosen per
  candidate, the same in the tile and bare, so each keeps its own
  silhouette (above); E alone differs from A only by colour, and the sheet
  says so.
- **Every size on its own pixel grid** (the optimized small-size variant):
  bar ends, thicknesses and gaps are whole pixels at each size, from a
  per-candidate table at 16 and 32 px; round ends and brush shapes only
  from 6 px of thickness (128 and 512), below which a bar is a rectangle
  (a 3 px round end is a blur). The tile at 16 px is 14 px with a 3 px
  corner, at 32 px 28 px (macOS's small icons give the tile almost the whole
  square); at 128 and 512 macOS's grid (412 of 512).
- **The renderer**: librsvg (`rsvg-convert`), checked against Chromium on
  six of the SVGs (16 to 512, app and bare, light and dark): with a 10 %
  fuzz, 0 to 14 pixels differ (of 256 to 262 144), all on anti-aliased
  edges. ImageMagick's own SVG renderer was not used.
- Light: a warm paper tile (`#f6f5f1`) with ink (`#1d1d1f`) and a hairline
  edge so it shows on a pale page; dark: `#1f1f22` with `#ededed`. The
  accent is the editor's blue. Bare: the lines alone at 76 % of the square
  (wider, the bars turn into a ≡).
- Sizes: the directory is about 490 KB (each PNG under 15 KB; the sheet's shot
  160 KB).

Seen on the sheet: A and F are the calmest; C is the strongest at 16 and
32 px and the one with branding; D is the most "made by hand" at 512 and
the plainest at 16; B loses its lines at 16; E depends on colour.

## Decisions for the lead

- **Dedicated Worker or a SharedWorker that closes itself** (item 1): the
  dedicated Worker is in (simpler, 37 MiB less while running in WebKit,
  stopped for certain), but WebKit keeps 20-100 MiB of a stopped worker as
  its process's high-water. If returning everything after a stop matters
  more than the cost while running, the SharedWorker with counted releases
  is the alternative (about an hour, and a measurement of whether WebKit
  ends its process).
- **The stop delay**: 5 s by default. Longer keeps a server through quick
  note switches (each restart is seconds of CPU and the project's load);
  shorter frees memory sooner. eznote uses the default.

## Open

From the critique (recorded, not done):
- Untested: a file that changes language while its server is still
  starting (the stale ticket: its reference never taken, the stop goes
  ahead), a start that fails (not cached, retried by the next file), and
  the remote provider's path with the counting.
- `?peer=2` (two editors in one page over a memory network): the second
  editor's fences get no server. Not looked into here.
- `typescript` and `javascript` would be two entries and two workers if
  both names were asked for; codeblock asks only for `javascript` (every
  TypeScript extension maps to it), so one server serves both today.

- A remote provider's connection is not released with its last view (a
  TODO; out of this item).
- eznote starts the worker at launch with no click when the note's only
  block is a ```` ```ts ```` fence (SESSION.md): something gives the fence
  the focus at load. Not looked into.

## Gates

- codeblock `tsc` clean; vitest browser project (Chromium): 41 passed
  (4 files; 2 new); after the fix round `editor.browser.test.ts` 27 passed
  (3 new).
- markdown-editor `typecheck` clean. vitest, the codeblock suites and
  `visible` (`codeblock`, `-shadow`, `-refresh`, `-focus`, `visible`):
  Chromium 51 passed; Firefox 48 passed, 3 failed, the same 3 on the base
  `a4b90929` (two named in m4, and "writes a fence typed with ``` and no
  language as a plain one": SESSION.md).
- Scenarios `--grep accept-eznote-2`, both browsers, 2 workers: 4/4
  passed (light and dark runs).
- markdown-editor `pnpm test:run` (under `flock /work/wt/vitest.lock`):
  1262 passed, 8 failed in 8 files (one each: `editor`, `link-menu`,
  `link-preview`, `live/boundary`, `components`, `presence`,
  `suggestions`, `sync-plugin`); each file re-run alone passes (27, 11,
  37, 13, 62, 8, 18, 76): load. (A first run during the VM's OOM, before
  the lock, failed 150 in 24 files.)
- eznote: `tauri build --debug --no-bundle` built; no eznote code changed
  (`scripts/worker-cycle.sh` added, shellcheck clean).

## Fix round

The filesystem hung up at the stop (above, and a third vitest case);
the icons' 16 px drawn by hand, the sheet's 16 px lines corrected; the
critique's untested cases recorded under Open. 0.3 h.

## Fix round 2 (after the acceptance pass)

- **``` in a new empty list item** (`accept-eznote-2-fence-in-list-item`)
  left an empty bullet above the fence (`- an item\n-  \n\n  ```ts`).
  A list item's schema wants a paragraph first, so the fence cannot
  replace the empty item's paragraph in place; the input rule
  (`codeblock.ts`, `applyCodeblock`) now removes the empty item and puts
  the fence as the last block of the item before it:
  `- an item\n\n  ```ts`, still in the list at its indent. The first item
  of a list keeps the old behaviour (no item before it to take the code;
  a TODO). vitest `code-tabs.test.ts` "puts a fence typed in a new empty
  item under the item before it" (the list's items, the item's blocks,
  the Markdown); the scenario asserts no empty bullet. CSS untouched.
- **Firefox drew the note's selection over the code window's chrome**
  after Undo (`accept-eznote-2-undo-brings-fence-back`): Undo restores
  the deletion's selection (end of "Before." to the end); Firefox drew it
  blue over the tab, ×, + and the line number and put them in the DOM
  selection ("×\n+\n1\nconst …"). codeblock's theme now gives the
  toolbar and the gutters `user-select: none` (the field keeps `text`):
  the selection holds the code only, drawn nowhere on the chrome. The
  "···" below is the selection menu, right for a selection; Chromium
  collapses the restored selection, so shows neither (SESSION.md). The
  scenario asserts no chrome in the selection.
- **The sheet**: each picture links to its full-size PNG; it says a 16 px
  icon on a Retina screen is drawn from the 32 px picture; "三" is gone
  from its text (tofu where no CJK font is installed).
- Gates: list-alignment, the codeblock suites, code-tabs, visible and
  corpus-known-failures: Chromium 96 passed, 5 expected fail; Firefox 66
  passed, 4 failed, each failing with the base's `codeblock.ts` too (two
  of `codeblock.test.ts`'s, and two caret cases in `code-tabs.test.ts`:
  SESSION.md). codeblock browser suite 42 passed. 0.6 h.

## Hours

About 0.9 h of the 4: item 1 0.5 h (the code and its tests 0.15, the
scenarios 0.1, the eznote build and measurements 0.25), item 2 0.25 h, the
note and the gates 0.15 h.
