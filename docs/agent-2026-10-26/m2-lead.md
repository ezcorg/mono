# Mission 2 (2026-10-29): the lead's triage and Firefox

The second brief is a list of what the maintainer found trying the
branch (tip 43b276c) in Zen (Firefox) and through the `mono-demo` unit.
Before splitting it into streams, the lead reproduced what it could in
the demo with Playwright, the way a person would (click, type, arrow),
so that each stream's brief says what is known and what is not. This
note records those measurements, and how Firefox was made to run here.

## Firefox here

Playwright's Firefox (155, `pnpm exec playwright install firefox`)
downloads but, like Chromium, cannot load on this image: the login
`LD_LIBRARY_PATH` carries an alsa built against a newer glibc
(`GLIBC_2.43 not found`), and nix-ld's library dir lacks GTK 3, X11,
NSS, Pango, cairo and friends. `/work/bin/pw-firefox` (outside the
repository, like `pw-chromium`) unsets `LD_LIBRARY_PATH` and extends
`NIX_LD_LIBRARY_PATH` with those libraries from the store
(`/work/bin/ff-libs.txt` lists the 52 directories); `FIREFOX_BIN`
names it.

- **The vitest harness runs in Firefox**: `vitest.firefox.config.ts`
  (11974bb) replaces the instance list (a `mergeConfig` would
  concatenate, and launched the Chromium instance with the Firefox
  binary and Chromium's flags, which hung). `hard-break.test.ts`:
  11 passed in 2.8 s.
- **The demo opens in Firefox, slowly**: the React shell renders and
  `createEditor` waits on `browserVfs('codeblock', { snapshot })` for
  about 140 s. Traced with Worker/SharedWorker shims: the page's `hello`
  and `mount` reach the module SharedWorker, the page hosts the store
  worker, and the store restores the snapshot (about 240 files) into
  OPFS at roughly 1.7 files a second in Firefox (Chromium: a second or
  two for all of them); a plain mount without a snapshot resolves in
  47 ms, and storage's own browser suite passes in Firefox (28 tests).
  So nothing is broken in Firefox; the first open is slow, which is in
  SESSION.md as a storage finding. For repros, `/work/wt/ff-demo.mjs`
  opens the demo with a persistent Firefox profile so the restore is
  paid once per origin.

## What reproduced in Chromium, with numbers

Scripts under `src/typescript/markdown-editor/tmp/` (untracked);
`repro.mjs` is the shared driver.

- **2a** Right padding. `.ezco-mde-body-host`, `.ezco-mde-body` and the
  demo's `.mac-body` all have `padding-right: 0`. At 1400 wide the
  760px measure is centred (host right edge 1215, window 1381); at
  1000, 820, 700, 600, 480 and 400 the host's right edge equals the
  window's (981, 801, 681, 581, 501, 430): paragraphs, code windows
  and cards touch the edge. At 480 the demo window overflows the
  viewport (right edge 502): `MIN_WIDTH` plus the page padding.
- **2b** Block menu placement. Two paths open it. The indicator (as tall
  as its block) anchors at the click's y: a click on the icon opens the
  menu right under it (menu top 169 for an icon ending at 166). A soft
  glyph of another block (`iconClicked`) passes the glyph's
  `rect.bottom`, and the glyph is as tall as its block: a 91px-tall
  heading's glyph clicked near its top gave a menu at 134 with the
  indicator's icon at 153–166; a one-line paragraph's gave 496 against
  an icon bottom of 478. For a long paragraph, list or code window the
  menu opens at the block's bottom: "much further below".
- **3a** Terminal tab spacing. A terminal block's first-tab icon column
  measured 459–481 (22px, the `2em` floor of `--ezco-mde-cb-gcol`
  because its scroller, and so its gutter, is hidden), its field at 482;
  a `ts` fence beside it 459–493 (34px) and 494.
- **5** Settings file. Opened through `persistenceOf(editor).loadFile`
  of `settings.config.ensure('global')`: the code view appears in
  `.ezco-mde-code-host`; with a clean YAML `frontMatter:\n  summary:
  bogus` typed, one `.cm-lintRange` is drawn (validation works) and
  hovering `summary` shows the schema's description (hover works);
  typing `fr` on a new line opens no completion (none). In the plain
  demo the save goes through `fs` and lands. In the `?peer` demo (the
  editor has `versions`) every save logs `Failed to save
  .settings/theo/global.yaml Error: The version log keeps no hidden
  path` from codeblock's `store` → `VersionLog.put` → `loggable`, and the
  file on disk stays `{}`: the maintainer's trace, reproduced.

## What did not reproduce in Chromium (handed to Firefox)

- **1a** Caret over a preview card. With a real click into the paragraph
  above `https://ogp.me/` then ArrowDown four times: above → the URL
  line → the card (focus on `.ezco-mde-link-card-link`) → the paragraph
  below → on; ArrowUp mirrors it. (A first attempt that set the selection
  by command without a click saw no movement at all: the DOM selection
  was not where ProseMirror's was. Not the bug; a lesson for repros.)
- **3c** Nested fences. Markdown loaded with fences in a bullet item, an
  ordered item, a task item, a quote and a depth-two item, light and
  dark, and a fence typed inside an item: every `.cm-editor[data-fence]`
  had the window (scroller border 1px, radius 8px, static bar, tabs,
  "+"). codeblock's `dist` was newer than its last source change.
- **3d** The anonymous fence's field. Clicking the `javascript` field,
  the code, Escape, away: the field read `javascript` throughout (the
  click opened the dropdown without focusing the input).

Each of these goes to its stream with the instruction to reproduce in
Firefox through the harness first.

## Found on the way: a note's refresh writes a fence's empty body over its file

Looking at the demo on the mission-2 tip, the "Virtual filesystem"
section's two blocks (```` ```src/App.tsx ```` and ```` ```example.ts#L9-L11 ````)
showed one empty line. The vault's `src/App.tsx` was 0 bytes; a fresh
mount of the same snapshot gives 19,570. A trace of the vault's port
(every `writeFile` with its stack, and the blocks' shown text over
time): the blocks load their files (474 lines at 3.5 s), then at 4.0 s
both blocks' documents become empty at once, and at 4.5 s codeblock's
`store` writes `src/App.tsx` with 0 bytes and `example.ts` with the
region's lines removed (234 of 336 bytes). What empties them is the
code block node view's `update(node)`, which syncs the ProseMirror
node's text (the fence body, empty for a file-named fence) into
CodeMirror with a plain `cm.dispatch({ changes })` whenever the note is
set again (the demo's seed writes fire the vault's watch and the
persistence refreshes the note); codeblock's editor takes that change
for a user's edit, marks the file dirty, and autosave writes it. The
same trace on the mission-1 tip (43b276c, a throwaway worktree on
port 5178) shows the same writes, so the bug predates this mission.
Given to the live stream's fix round as one more write-on-open path
(6a): a file-backed block must never take the fence body as its text,
and a sync from the note must not count as an edit.
