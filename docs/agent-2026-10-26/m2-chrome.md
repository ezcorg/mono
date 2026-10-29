# Mission 2, stream `chrome`: layout, the block menu, code blocks, the terminal

Claude Opus 5.5, as a subagent of the lead, worktree `wip/chrome`. Items
2a, 2b, 3a, 3b, 3c, 3d. Every item was reproduced in the demo before it
was fixed; 3c and 3d in Chromium and in Firefox 155 (the demo in
Playwright's Firefox with a persistent profile, `/work/wt/ff-demo.mjs`,
after the lead found it only slow to open).

Shots are `shots/m2-chrome-<item>-<before|after>-<light|dark>-<width>.png`
(50%).

## 2a. The note's right padding at narrow widths

**Reproduced** (Chromium, demo, 1400 to 400 wide): at every width at or
under 1000 the right edges of `.mac-body`, `.ezco-mde-body-host` and the
body were the window's (`padding-right: 0` on all three): 981 at 1000,
581 at 600. At 480 the window's right edge was 502 (the page's 20px
padding plus `min-width: 480px`), and at 400 the window also ran off the
left (-51).

**Fix.** `.ezco-mde-body-host:last-child { padding-right: 8px }` in
`styles.ts`. On the content box, so the measure stays the text's: in a
wide row the column is still 760 and the row 8px wider, which centring
takes up (4px shift). `:last-child`, because with comments on the
annotation column (32px) stands right of the note and is already the
inset. The gutter on the left is untouched, `comment-margin.ts` still
reads `max-width` (unchanged), and the demo's `App.css` never set the
host's horizontal padding. The demo's window is `min-width: min(480px,
100%)`, so it never exceeds the page.

After: 973 at 1000, 573 at 600 (8px), the window 20 to 462 at 480 and 20
to 382 at 400. The peer layout (`?peer`, 1400) is unchanged
(`m2-chrome-2a-after-peer-1400.png`).

**Alternatives.** A container query (`container-type: inline-size` on the
row) can tell "narrower than the measure" exactly, but containment on the
row changes how a host sizes it; `min()` on the width needs the gutter's
and the rail's widths in CSS. An always-on 8px that the centred case
does not see is the simplest honest form.

**Tests** (`layout.test.ts`, "The note's right inset", Chromium and
Firefox): at 1000, 800 and 600 wide the body stops 8px short of the row
where the column is under the measure (at least 8px where centred), the
code window and the paragraph's lines stop at the body, the gutter is at
the row's left edge and the body right of it; at 1400 the column keeps
the measure, centred with its inset; with comments on, no padding and
the annotation column against the body. Without the fix three fail.

## 2b. The block menu's placement

**Reproduced** (Chromium, demo, caret in the title, a press on each other
block's glyph at its top): the menu opened at the glyph's bottom plus
tippy's 10px, and the glyph is as tall as its block's first line: a
one-line paragraph's icon bottom 331, menu at 349; an H2's icon bottom
455, menu at 495. Also found: the indicator slides to the new block over
120ms (`top` transition), so anchoring to the icon right after
`reposition()` hung the menu by the *old* block (menu at 142 for an icon
at 318).

**Fix** (`block-actions.ts`): a glyph's press makes its block the active
one and opens the menu as `'icon'` (from the indicator's icon); the
icon's rect is its resting place (`iconRect()`: the drawn rect plus the
slide still to go, `style.top` less the drawn top). The menu stands
`MENU_GAP` = 6px under the icon (it was some 3px for a press on the
icon's middle: "could use a little more space"); a press low on a tall
block's indicator still opens it by the press; flipped above for want
of room, it stands 6px above the icon. The cursor path (⌘/) keeps
tippy's 10px under the caret.

After: menu top = icon bottom + 6 for the paragraph, both headings and
the list; flipped ones 6px above the icon.

**Decision for the lead.** With the anchor the icon, a menu under a tall
heading covers the lower half of the heading's line (as the indicator's
own press always did): `m2-chrome-2b-after-*`.

**Tests** (`block-actions.test.ts`, Chromium and Firefox): caret in the
title, a press on the glyph of an H2, a one-line paragraph, a long
paragraph and a list: gap 4 to 8px from the icon (below, or above when
flipped); the indicator pressed on its icon, the same; pressed 4px from
the bottom of a list's 60+px indicator, the menu by the press. The
existing glyph case's "below the glyph's bottom" became "below its top".
`context-menu.test.ts` green.

## 3a. The terminal tab's spacing without a gutter

**Reproduced** (Chromium, demo, a terminal and a `ts` fence apart): the
terminal's `--cm-gutter-width` was 0 (its scroller `display: none`), its
first icon column 22px (455 to 477 here; 459 to 481 in the lead's), the
`ts` fence's 39.6px; the field's text 17.6px apart. Its
`--cm-icon-col-width` was 22 against 28 too (CodeMirror's character width
is not measured with nothing laid out). A folded block had the same.

**Fix** (`styles.ts`): a terminal's scroller and a folded block's are laid
out with no height (`height`, `max-height`, padding and border 0 with
`!important`, `overflow: hidden`, `visibility: hidden`) instead of
`display: none`. The gutter keeps its width, codeblock measures it as for
any block, and the column is the one a one-to-two-digit gutter takes;
a folded long block keeps its own. Nothing changes in codeblock. Hidden,
the code still takes no focus.

**Alternatives.** Measuring the hidden gutter in codeblock (forcing the
scroller visible for a synchronous measure, or estimating from computed
paddings and a canvas `ch`): more code, and an estimate drifts from the
real gutter. A fixed `--ezco-mde-cb-gcol` for terminals: a guess at the
fence beside it.

**Tests** (`terminal.test.ts`, Chromium and Firefox): a terminal, a `ts`
fence and a 12-line `ts` fence folded: icon columns' left and width, and
the field's left, within 1px of the plain fence's; the fold does not move
its column; the scroller 0 high. `terminal.test.ts` and `code-tabs.test.ts`
now check a hidden scroller by height, not `display`. Without the fix
the case fails by 17.6px.

## 3b. "No terminal here" becomes a message in the terminal

**Before**: one muted line in the chrome's sans
(`m2-chrome-3b-before-*`).

**After** (`terminal.ts`, `noShell`): drawn in the terminal's box, on its
surface, in the code's face and size, muted
(`--ezco-mde-context-menu-item-color-muted`), the `$` prompt in the
note's ink, the link in the link colour:

    $ This editor can run a shell here once it is linked to a host.
      1. Install icanhaz: ezco.gg/icanhaz
      2. Open this note in eznote, or link the host.

The link is `ICANHAZ_URL = 'https://ezco.gg/icanhaz'`, a **placeholder**
(a TODO in the code) for the maintainer to set; it opens a new tab
(`noopener noreferrer`). Checked in the demo: a press opens a tab and
the note is unchanged.

**Height: compact** (its three lines), not the terminal's 16 rows: 16
mostly blank rows read as something that failed to draw. A note only
shown (`editable: false`) gets the first line alone, since nothing there
can be installed or linked. A host's refusal (`open` rejected) keeps the
old quiet line in the chrome's type. The fence round-trips (asserted).

**Tests**: `terminal.test.ts` (the three lines, the prompt, the link's
address and target, the code's face and size, the muted colour, the
terminal's surface, between 3 and 5 lines tall, inside the box, the
field still "terminal", the Markdown byte for byte; the read-only case's
one line, no link); `visible.test.ts` (prompt, line and link drawn and
painted). README's terminal row updated.

## 3c. Code blocks in lists not drawn as windows (Firefox)

**Reproduced, in Firefox, and found in Chromium too in a milder form.**
What I tried, in the demo in both browsers, light and dark: fences in a
bullet, numbered, task and lettered item, a quote, a callout and a
depth-two item, loaded (`setContent`, and from the file after a reload)
and typed in an item; measured each `.cm-editor[data-fence]`'s scroller
border and radius, the bar's `position`, the strip, ×, "+", the first
tab's glyph against the line numbers, and the theme classes.

- Settled, every fence was a window in both browsers (border 1px, radius
  8px, the bar static, strip, × and "+", the glyph within 1px of the
  numbers).
- **But in Firefox the unnamed `ts` fences were plain for seconds**: no
  bar shown, no line numbers, 20px text with the active line tinted
  (`m2-chrome-3c-ff-before-*`). Their `.cm-editor` carried only
  CodeMirror's base classes (`ͼ1 ͼ2`): the node view builds the block
  with codeblock only after writing the fence's stand-in file
  (`standIns: true`, as in the demo and eznote), and Firefox's OPFS
  writes queue at some 100ms each behind the filesystem's start. Time to
  the window after the note was set: Chromium 72ms for all eight; Firefox
  1279 to 2578ms, one after another; plain fences (no language, no
  stand-in) 112ms in Firefox. In the maintainer's demo (the top-level
  fences there are named by files, so need no stand-in) only the fences
  he wrote unnamed in lists were affected, and a write that never
  answers (the storage worker in Firefox, see common.md) leaves them
  plain until reload.
- **And the note's load deleted nested fences' stand-ins.**
  `removeStaleStandIns` counted a note's unnamed fences with
  `doc.forEach` (top level only), so on every load the stand-ins of
  fences in lists and quotes were removed as stale while the blocks were
  writing and opening them: after a reload the demo's folder held
  `.test.1.ts` and three of the other seven, and "Failed to open file"
  was logged (Chromium: `RangeError: Invalid typed array length` from the
  storage's wire format, a file read as it was deleted).

**Fix** (`codeblock.ts`): the block is built at once, with a filesystem
(`standInFs`, a Proxy) whose `readFile`/`readBytes` of the stand-in wait
for its write and `stat`/`exists` too; a failed write reads as the
fence's text (the block keeps its code; a warning, as before). So the
note stays the source of truth (an older file left there is never shown;
tested) and the window does not wait. `removeStaleStandIns` counts with
`descendants`, as `shadowPath` numbers.

After: Firefox 20ms to the window for all eight; after reloads all eight
stand-ins kept, no error, in both browsers
(`m2-chrome-3c-ff-after-{light,dark}-1400.png`).

**The mono-demo state.** Not a stale optimized-deps cache: two copies of
`@codemirror/state` would lose highlighting everywhere, top-level fences
too, while the window chrome is CSS keyed off `data-fence`. My server
with `node_modules/.vite` removed drew all eight fences as windows
(113ms). `/work/mono`'s codeblock `dist` is newer than its `src` (read
only, Oct 27 17:38 against 17:35).

**Tests**: `code-tabs.test.ts`, "The window at every depth, with
stand-ins" (Chromium and Firefox): over a vault with `standIns: true`,
seven fences at depth one and two in every list kind, a quote and a
callout are windows (the measures above, 16px code) within a second of
the note's text, light and dark, and still after their stand-ins open,
the note byte for byte; a fence typed in an item is one.
`codeblock-shadow.test.ts`: with a stand-in's write held, the block is
already a window (bar, tab, numbers, border, 16px) showing the fence's
text, and after the write it opens the fence's text over an older file's;
nested stand-ins survive the load and `removeStaleStandIns` removes only
those past them. Without the fix both fail.

## 3d. An anonymous fence's field shows its stand-in's name

**Reproduced in both browsers** (demo, `standIns: true`, a loaded
`javascript` fence): a click on the field, then Escape: the field read
`.test.1.js`, and kept it through clicks in the code, Escape, leaving,
Shift+Tab, typing and clicking outside, until reload. (The lead clicked
the field and left; Escape is what resets the field.)

**Cause** (codeblock `panels/toolbar.ts`): the field is told what to say
for a stand-in (`shownAs`, the language) only when the open path
changes; a stand-in opened with the block is the path from the start, so
the core never heard, and its `resetInputToCurrentFile` fell back to the
path. **Fix**: the toolbar calls `core.setFilePath(filepath, shownAs(…))`
right after making the core for an anonymous block. Typing in the field
still searches files (tested). Found on the way: `getLanguageIcon` looked
up `file.javascript`, which Seti does not know, so a block named by its
language showed the fallback page glyph; it maps the language to its
extension first (`javascript` → `.js`).

**Tests** (`codeblock-shadow.test.ts`, Chromium and Firefox): the field
reads `javascript` after a click, Escape, the code, the field again,
Escape in the code, away, typing and Escape, Escape twice, and away
again; at rest the icon is `.js`'s; typing `lib` lists `src/lib.ts`, and
Escape gives `javascript` back. Without the fix nine steps read
`.test.1.js`.

## What the review changed

A fresh reviewer read `9eba1c3..9b11de4`; each finding fixed with a test
driven by input, green in Chromium and Firefox.

- **A failed stand-in write emptied the fence (3c, blocker).** After a
  failed write `standInFs` answered `exists` false, so codeblock opened
  an empty file, wrote '' and forwarded it into the note. Now, while the
  store has not taken the stand-in, it exists and reads as the text last
  given to it; later saves go through and, failing, are said once (a
  warning), not as "Failed to save" on each. Tests
  (`codeblock-shadow.test.ts`): a store whose write fails once, and one
  where it always fails: the code kept, a typed `;` in the block and the
  note, the store holding it once it takes a write, one warning and no
  "Failed to save" otherwise. Both fail on the reviewed code (the block's
  text `''`).
- **The wrapper had its own change bus.** codeblock keys its file-change
  buses by filesystem object, and each stand-in block's Proxy was a new
  one, so its saves no longer reached other views of the file on the
  store. The Proxy names the store it wraps (`UNDERLYING_FS`, exported by
  codeblock) and codeblock keys buses by that. Test: a view subscribed on
  the store hears the block's save (fails with the key removed).
- **Firefox's caret in hidden code (3a, blocker).** Laid out with no
  height, a terminal's code and a fold's were somewhere Firefox put its
  caret on ArrowDown: a hostless terminal's `kept` became `keabcpt`, keys
  at a fold were lost. `inert` on the scroller alone did not stop it.
  While hidden the code is now not editable (`EditorView.editable` false
  in a compartment, `hiddenCode`, so its content is a
  `contenteditable="false"` island the caret steps over as it did over
  `display: none`) and the scroller `inert`; unfolded, both are given
  back. Tests (`terminal.test.ts`): ArrowDown from the line above and
  typing at a hostless terminal (the body stays `kept`, the text lands
  outside the fence) and at a block folded from its glyph's menu (now
  really pressed: glyph, then "Fold"; the code unchanged, nothing typed
  lost), then unfolded and typed into. The terminal case failed in
  Firefox with `inert` alone.
- **The menu with the icon pinned (2b).** `iconRect()` added the slide
  still to go to the icon's drawn rect, but a sticky icon does not move
  with the indicator: with the icon pinned in a tall block scrolled
  past, a press on the next glyph threw the menu some 1000px off and the
  page scrolled. The resting place is now worked out from the
  indicator's `top` and `height` as set, its paddings and the pin line.
  Test (`block-actions.test.ts`): a 500px scroller, the caret in a
  1000+px paragraph scrolled to its end (icon pinned 6px under the top),
  the next paragraph's glyph pressed: no scroll, the menu 4 to 8px from
  the icon (it was -1001 on the reviewed code).
- **A file shown as code got no inset with comments on (2a):** the
  annotation column is hidden there but still in the row, so the host was
  not `:last-child`. `.ezco-mde--code-file .ezco-mde-body-host` takes the
  8px too. Test (`layout.test.ts`): a `.ts` file opened from the
  toolbar's browse (`src/`, then `lib.ts`), comments on: padding 8px, the
  code view 8px off the row's edge.
- Comments put in the wrong place by the first round (`FOLD_ICON`'s,
  the `convertList` bug note in `block-actions.test.ts`) moved back.

The lead accepted the menu under a tall heading covering the lower half
of its line.

## Out of scope, in SESSION.md

Firefox's two caret cases in `code-tabs.test.ts` (fail on the base),
```` ```ts ```` + Enter never setting a language, the demo's rail at phone
widths, a nested loose list gaining a blank line, a "Failed to open
file" after replacing a note mid-open.

## Gates

After the review's fixes:

- markdown-editor `pnpm typecheck` and `pnpm build`: clean.
- The whole `pnpm test:run` (Chromium): 67 files passed, 2 skipped;
  875 tests passed, 5 expected failures, 135 skipped; the node project
  5 of 5 (the shared-surface suites and every touched suite in it).
- codeblock (`npx tsc` for `dist`): unit 59 of 59, browser 28 of 28.
- Firefox over `layout`, `block-actions`, `context-menu`, `terminal`,
  `code-tabs`, `codeblock-shadow`, `visible`, `list-alignment` together:
  82 of 86. Not this stream's (SESSION.md): `code-tabs`' two caret cases
  (fail on the base too, checked) and `visible`'s link card × (link cards
  untouched; the base not run for it); `layout`'s spinner case fails only
  in the eight-file run, and `layout.test.ts` alone is 8 of 8, twice.
  Every case this stream added passes in Firefox.

Before the review: the same gates, 869 tests in the Chromium run, 77 of
80 in Firefox.
