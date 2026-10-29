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
- **The demo does not boot in headless Firefox**: the React shell
  renders, `createEditor` never runs, because `browserVfs('codeblock',
  { snapshot })` never resolves. Traced with Worker/SharedWorker
  shims: the page's `hello` and two `mount` calls reach the module
  SharedWorker (`shared.worker.js?worker_file&type=module`, served
  200), the broker asks the page to host a store, the page starts the
  module `store.worker.js` and answers with its port, and then nothing
  comes back for `mount`. Module SharedWorkers and Workers from a blob
  work in this Firefox; `crossOriginIsolated` is true; OPFS
  `getDirectory` resolves. What hangs is inside the store worker (OPFS
  sync access handles, the snapshot fetch, or the port handed through
  two workers): not pursued further this mission, since the maintainer's
  Zen does run the demo (the reports came from it) and Firefox repros
  can go through the harness, where files are in memory. Left as a
  finding; in SESSION.md.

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
