# Mission 6 (2026-11-13): icanhaz as the capability platform under witmproxy

Review document for branch `agent/icanhaz-2026-11-13` (cut from
`agent/editor-2026-10-26` at `b9051d97`). Kept current as the work lands;
read this before the diff.

**Where this ends:** a witmproxy plugin that removes clickbait, low-effort
and addictive items from YouTube feed responses, deciding with an
`annotate` capability icanhaz provides on top of its `inference`
capability, with every grant involved visible and revocable at icanhaz.

**Where it got to:** there. All six streams landed with their critiques'
fix rounds, and the plugin ran in Chromium against the real site with a
real model: [youtube.md, "The live run"](youtube.md#the-live-run)
([before](shots/youtube-search-before.jpg),
[after](shots/youtube-search-after.jpg),
[what it removed and why](shots/youtube-review.png)). Three things to
know before trusting that sentence: the live run was in the default
mode, a daemon the proxy owns where the install is the consent (the
maintainer's decision, m70), so no prompt and no tray were in the
session; a model is called only if the operator put a key in the proxy's
environment; and the judgement is a small model's reading of a title,
coarse at the threshold ("Unfinished" below has the rest).

**Mission 7 (2026-11-16 to 17), the follow-up:** the maintainer read
this document and decided eight things; all eight are built, each with a
code critique, and the operator's reviewer read them on the host four
times (reviews 12 to 15). Start at ["Mission 7"](#mission-7-2026-11-16-the-follow-up)
below: what changed, the commits, how to try each, the reviews and where
every finding went, the last gates, the last live run, the final pass.
Then "Unfinished" and the questions (10 to 15 are new). What differs
most from mission 6's text below: there is no `embedded` mode any more,
the default mode is `auto`, and the plugin does not filter from its own
store.

**Mission 8 (2026-11-17 to 18): the maintainer used the release
builds.** He built `witm`, icanhaz and eznote on a desktop, used them,
and answered mission 7's questions; mission 8 builds what he found.
Start at ["Mission 8"](#mission-8-2026-11-17-the-maintainer-used-the-release-builds):
the release builds and their gate (A1), the tray (B), the editor (C),
eznote (D), the carried-over items (A2 to A5), `icanhaz call`, the
answers to his questions (B3, B5, D3), the reviews and where each
finding went, then "Unfinished" and questions 16 to 22. Screenshots:
`/work/handoff/shots-8/`.

**Mission 10 (2026-11-24): the maintainer looked at the editor.** He
read mission 9's design page and found the proposals and the panes
branch "bland and ugly": the branch is not taken, and he asked for six
things instead, in the editor and eznote: the theme toggle as a menu
with a settings page, a new comment composer, another way to hide the
side panel, tabs in the side panel, the demo's defaults, and two of
mission 9's proposals (the doodle surface; the selection menu's
icons, keys and folds). All six are built. Start at
["Mission 10"](#mission-10-2026-11-24-the-maintainer-looked-at-the-editor):
what changed, the commits, how to try each, every reading and
decision, what seven fresh readers of the shots found and where each
finding went, the host's review, then "Unfinished" and questions 34
to 38. The pictures, before and after side by side:
`/work/handoff/shots-10/index.html`.

**Mission 11 (2026-11-25): the maintainer ran mission 10.** He ran the
rebuilt eznote on his desktop (Ubuntu, Hyprland) and the demo, corrected
none of questions 34 to 38 (the readings stand), and asked for four
things: seven fixes to mission 10's chrome and menus (A), a borderless
design behind a setting (B), a terminal whose history survives (C), and
an `icanhaz-sdk` through which the editor uses icanhaz when it is there
(D, corrected by him within minutes of the start: in the editor, the
demo from the browser too, one host for everything). A fifth item came
out of D's design review: two faults in the daemon's loopback listener,
which the operator asked to be fixed (E). All five are built, each
with its fresh readers or critics and the host's reviews answered
finding by finding. Start at
["Mission 11"](#mission-11-2026-11-25-the-maintainer-ran-mission-10):
what changed, the commits, how to try each, the answers to his
questions, every reading and decision, C's gaps and gotchas, what the
fresh readers, the critics and the host's reviews 23 to 25 found and
where each finding went, the last gates and the final pass, then
"Unfinished" and questions 39 to 47. The pictures: `/work/handoff/shots-11/index.html`.

## State

| stream | state | note |
|---|---|---|
| `modes`: witmproxy reaches icanhaz as a child, by socket, or over iroh (mission 7: the in-process `embedded` mode is removed and the default is `auto`) | landed, the remote daemon over iroh included | [modes.md](modes.md) |
| `grants`: plugin grants issued, listed, narrowed, revoked at the daemon | landed: both halves, five review rounds, the tray's window; since mission 7 the command line too (`icanhaz grants`, `witm icanhaz`) | [grants.md](grants.md) |
| `inference`: icanhaz inference for witmproxy plugins | landed: daemon budgets, the plugin side, its critique's fixes; owned daemons approve what their owner's plugins ask (m70); the day figure's lost write fixed; real model verified through the proxy | [inference.md](inference.md) |
| `annotate`: a labelling capability icanhaz provides | landed, daemon side and through witmproxy | [annotate.md](annotate.md) |
| `youtube`: the plugin | landed: the plugin, its critique's fixes, the last host review's (m73), the live run in Chromium on the real site with the real model, in the default mode | [youtube.md](youtube.md) |
| `provided`: capabilities an application registers | landed: the daemon and client side (reviewed), witmproxy's two interfaces, the second client, the critique's fixes, the last host review's (m73) | [provided.md](provided.md) |

## Mission 11 (2026-11-25): the maintainer ran mission 10

He ran the rebuilt eznote on his desktop (Ubuntu, Hyprland) and the
demo. Questions 34 to 38 were not corrected: those readings stand. What
he asked for is below, mostly in his own words, in four items (A to D),
and a fifth (E) that came out of D's design review. Builders, readers,
critics and the final pass are Claude Fable 5.2 agents, a builder a
worktree, each from a brief the lead wrote
(`/work/wt/briefs/m11-{a,b,c,d,e}.md`; D's was corrected by the
maintainer through the operator within minutes of the start, message
m123, kept whole in `m11-d-m123.md`); the host's Opus reviewer read C,
D and E after each landed (reviews 23, 24 and 25 in `/work/handoff/`).
Each visual item is seen first as a picture:
**`/work/handoff/shots-11/index.html`**. The work ran 05:25Z to 06:20Z
and 16:05Z to 22:55Z on 25 November: the account's usage limit stopped
every agent twice (ten hours the first time, a quarter of an hour the
second); nothing was lost either time (each agent's work was in its
worktree and each was resumed with its context).

**In the order he will look**: the rows A1 to A7 and their pictures;
B's row, then "B: what was taken…" for the steps, the census and what
two fresh readers said; C's row and **"Gaps and gotchas"** under "C:
the design…" (he asked for that list); D's row and "D: his question…"
(why nothing prompted; what one host for everything costs); E; then
the shots and last gates, the final pass, "Unfinished" and questions
39 to 47.

**How to read the "how to try it" cells**: `vitest run <files>` there means, in `src/typescript/markdown-editor` and inside the dev shell, `CHROMIUM_BIN=/work/bin/pw-chromium ./node_modules/.bin/vitest run <files>` (a bare `vitest` is not on the shell's path, and the shell's own Chromium does not start on this VM); `the demo` means `pnpm dev` there and the address it prints; a capture script always takes `--out <dir>` and has no default.

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| A1 | **The side panel's button has one position.** *What moved it*: mission 10 gave the bar's start slot `margin-inline-start: 4px` only under `.is-side-tabs`, a class that is on only while the panel is drawn; so the button stepped 4px when the panel appeared with the tabs in it, and a split's second pane stepped 2px the other way. The 4px are the bar's in every state now (with the tabs in the bar the button and the strip start 4px further in than mission 10 had them). A mode with lights or window controls at the row's start has its own position, one a mode, the same across the panel's and the tabs' states. | `2dd36380` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): the chevron menu, "Show tabs in side panel", then ⌥⌘B (Ctrl+Alt+B) a few times, watching the button; `vitest run src/lib/workspace/side-tabs.test.ts`; in `src/apps/eznote`: `pnpm test:all`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A1` | landed; the editor's test measures the button's box (x, y, width, height) with the panel shown and hidden, tabs top and side, a narrow pane with its drawer open and closed, a split's first pane, the single editor; eznote's in `client` (controls at the end and at the start), `plain`, `bare`, `system` and macOS; two of three editor cases and all six of eznote's failed first; two mutations caught (the old rule; the split pane's) |
| A2 | **No tab in the bar when the tabs are in the side panel.** *What it was*: the shown tab's field left in the bar as a muted title, the file's icon and name a second time beside the list row that already says it. *What the bar holds now* (the lead's decision, accepted by the operator with one alternative shot): the side panel's button, the chevron, and **centred between them a quiet search pill**: a 14px magnifier, "Search files and commands", the palette's key as a keycap; 24px tall, 320px wide and never more than 40% of the bar; under 520px of bar the magnifier alone. It never says the note's name. It is not a second field: the toolbar's own field lies in the same place, clipped while it rests, and is drawn once it has the focus or its list has a line to say, so a press, Ctrl+P, Tab and a new tab's empty field give the field exactly as it was. With the tabs in the bar (the panel hidden, a narrow pane) nothing changed. **The alternative, shot and not built**: nothing between the button and the chevron (`A2-alt-empty-bar-{light,dark}.png`); question 39. | `f267f720` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): "Show tabs in side panel" in the chevron menu; press the pill, or Ctrl+P; "New tab" in the list; hide the panel (the strip is back); `vitest run src/lib/workspace/side-tabs.test.ts`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A2` | landed; six cases failed first (no element with a tab's role or the note's name in the bar; the pill opens the field; hiding the panel brings the strip back); three mutations caught. Taken from VS Code's command centre (centred, opens in place) and Slack's and Linear's title-bar search (a resting field that says what it does, with its key). Mission 10's title slot and `alignTitle` are gone. **Still so**: the clipped field's value holds the path, so the accessibility tree still names the note in the bar |
| A3 | **Every heading level that makes sense.** *Why there was only "Heading 2"*: no rule says a note has one H1. The selection menu's fold "Turn into heading" listed levels 1 and 2 alone (the two rows that menu had before mission 10 folded them) and filtered each by `can().setHeading`, which is false for the level a block already is: so in an H1 it held one row, "Heading 2"; in an H2, "Heading 1"; in a paragraph, both. The block menu offered a paragraph three levels and a heading the five it was not; the `/` menu stopped at three. **Now** each offers the six levels Markdown has, the block's own shown and marked with the menus' check, and "Text" where a heading is turned back, each with its key (Ctrl/⌘+Alt+1 to 6, and 0); the block menu has the same fold in place of its flat rows; the `/` menu has Heading 4, 5 and 6. | `7325accf` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): the caret in the note's H1, select a word, Shift+F10, "Turn into heading", →: six levels and Text, Heading 1 checked; the gutter's menu on a heading; `/heading`; `vitest run src/lib/editor/extensions/selection-menu.test.ts src/lib/editor/extensions/block-actions.test.ts`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A3` | landed; written with the change and held by three mutations (the current level hidden; two levels; the block menu marks nothing). **Costs, said**: the block menu now mixes the drawn icons of the fold with its older character glyphs (mission 10 kept that menu's glyphs on his word); a level is two presses in a heading's block menu where it was one; "Paragraph" there reads "Text" |
| A4 | **"Nested list to …" folded, and anything like it.** *Where he still saw them flat*: the palette's Commands (five commands in a row whenever the selection was in a nested list); mission 10 had folded the selection menu's only. The palette has one command now, **"Turn nested list into…"**, with a chevron: Enter, → or a press shows its kinds, the list's own marked; ← or Escape goes back. **Folded as well**: the block menu's list kinds ("Turn into list", five kinds, the block's own marked) and its callout kinds ("Callout kind"); the selection menu's "Turn into list" now lists every kind and marks the current one. **Left flat, and why**: table rows and columns, "Mark all…", the marks, Indent and Outdent, the "Toggle … panel" rows (each a separate act or an independent switch, not one choice among kinds); "Lift to paragraphs", Quote, Callout (no siblings). No alignment rows exist in any menu. | `45fe09d7`, `c2acfc13` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): the caret in a nested list item, Ctrl+Shift+P, "nested": one command, Enter, the kinds; the gutter's menu on a list item, "Turn into list"; on a callout, "Callout kind"; `vitest run src/lib/editor/extensions/block-actions.test.ts src/lib/editor/extensions/palette.test.ts`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A4` | landed; held by three mutations. **Not as asked, said plainly**: in the palette the kinds take the list's place rather than standing in a nested list beside the row (the palette is one list with nothing beside it; a second list in codeblock's toolbar was not built). New in codeblock: `HostCommand.choices` (its `dist` must be rebuilt before the editor's). Mission 10's test of the block menu's rows is changed twice (A3, A4) and says so |
| A5 | **A selected thing is never bold.** Two states changed weight against their rest form, both mission 10's, both 600, both gone: the side list's shown tab, and the settings page's chosen section (wide, and as a pill under 720px; the `reserve` measuring that existed only for that weight went with it). **Checked and already equal**: the top strip's shown tab, the outline's current heading, the file tree's open file, a menu's focused and checked rows, the slash menu's and the field's highlighted rows, segmented controls. **The outline's bold "Orchard plan" was the H1 level's own weight** (600 at rest and current alike), not the state's; the operator asked for it to be said and shown with an H2 current (m130; `A5-outline-{h2,h3}-current-*.png`). **After the fresh reader it is gone too** (the reader's round below; question 45): no row of the outline is bold now. | `554bc9d2` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): "Show tabs in side panel", open two notes, look at the shown row; the settings page (Ctrl+,), its sections; `vitest run src/lib/editor/selected-weight.test.ts`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A5` | landed; the test is one table (each state driven into being, the two forms' computed `font-weight` compared) plus a sweep of the style sheet for a weight under any selector that names a state (which reaches the comments' cards, the history's entries, a suggestion menu's row); all three cases failed first; mutations caught (both weights back; the file tree's). codeblock's own sheet is outside the sweep: its tab and list rows are in the table |
| A6 | **The top row's controls are vertically centred** (the operator's reading of "the eznote panel": the title row; the side panel's rows and the settings page were measured too, in case he meant another). *Before*, against the row's middle: the tabs 3px low (6px of air over them, none under: they stood on the floor), the shown tab 2.5, the side panel's button 2, "+" 2, the menu, the window controls and the lights 3 (10 over, 4 under: question 23), in every mode. *After*, all within half a pixel (the builder's tests read 0; the final pass measured every control 0.5px above the row's middle, all alike): the tabs are 26px boxes (4 and 4 in the 35px row), the pill 24, the button and "+" 22, the menu and the controls 20, the names on one line; the row keeps its height. **The decision and its cost**: the tabs are boxes on the centre line, not full-height: they keep their tint, hairline and names but no longer stand on the floor, and the shown tab is no longer joined to the note; a code window's tabs inside a note are as they were, so the two strips now differ. **The sweep** found and fixed: names in the side panel's tab list, "New tab" and the file tree 0.95 to 1px high (a 16.9px line whose half-leading Chromium floors: whole 17px lines now); the outline's rows 0.8px high in rows 27.59px tall (28px now); a settings card's control 9 to 18px over the middle of a row with a hint (centred in the row now: mission 10's reader's S7). Already within half a pixel: every icon, the settings sidebar's tiles and labels. | `037f8021`, `8d9d555f`, `b4330f50` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): look at the row; in `src/apps/eznote`: `CHROMIUM_BIN=/work/bin/pw-chromium pnpm test:all` (the centre-line measure in every decoration mode, both themes, 900, 700 and 480px, two fonts, four scales); `vitest run src/lib/workspace/centre-line.test.ts`; the real window: `docs/agent-2026-11-13/shots-11/eznote.sh target/release/eznote <dir> after`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A6` | landed; all five centre-line cases failed first; four mutations caught; eight tab scenarios updated for the new boxes. **Not seen**: macOS's `trafficLightPosition` moved from y 22 to 19 by arithmetic; in the demo the menu's button is 3px higher in the workspace than in the single editor (a 35px row against a 40px bar); menu rows keep a 16.9px line (menus were outside the sweep) |
| A7 | **The settings page's stray row and its surfaces.** *What the row was*: 32px of top padding on the page's sidebar, put there by mission 10 to level its first section with the pane's title: more than a row of nothing over the first row, where every other side panel begins 4px under its top. The sidebar begins there now. **The surfaces are the app's own**: the page paints no ground (it had a tint in light, `--ezco-mde-settings-ground`, gone) and stands on the note's; the sidebar is a side panel like the tab list's and the outline's (the note's surface, their hairline, their width, their 8px insets, their 28px rows). White cards on white are solved in the cards: the ink at 3% inside the menus' hairline, the only fill on the page. **The coloured icon tiles stay**: looked at on the new surface in both themes, they still read as the sections' marks. | `514b5c80` | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs&nopeer`): Ctrl+, ; compare the sidebar with a note's side panel; `vitest run src/lib/editor/extensions/settings-page.test.ts`; the shots: `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/A.mjs --base http://127.0.0.1:5173 --out <dir> --suffix after --only A7` | landed; four cases failed first (the page's and the sidebar's painted grounds against a real note and its panel, the hairline, the width, the first row's offset); two mutations caught. **Not seen**: the settings page in the real window under headless sway (no input reaches the app there); it is shot in `client` and `plain` under Xvfb |
| B | **A borderless design, behind a setting.** `appearance.borders`: **`lines`** (the look as it was, the default: which is the default is his to choose, question 40) or **`none`**. On the settings page (Appearance, "Borders": Lines / Borderless), in the palette ("Use borderless design" / "Use lines design"), in the schema and `docs/settings.md`; the demo and eznote paint the first frame from their own copy, as with the theme (the final pass found the demo had no such copy for the theme itself and painted it a third of a second late: it has one now, `8d29f9a4`). **Tokens and one switch**: `[data-borders="none"]` at the root is one block of custom properties and nothing else (a test holds that no selector naming the switch declares anything but custom properties); components read `--ezco-mde-line-*` (eight roles and `-strong`), `--ezco-mde-surface-{sunken,raised,overlay,field}` and `--ezco-mde-elevation-*`, the same rule in both designs, so a component added later needs tokens only (item D's host screen and its line over the note, added after B, were the test of that: two of their rules read tokens nothing defined, and were fixed in the components, not by overrides). **In `none`**: the bar and the side panel are one receding tint and the note the calm sheet; the side panel is a column docked at the pane's start edge; the shown tab is a lifted pill, other tabs labels until pointed at; cards, fields and code are soft fills with no line; menus, popovers and dialogs are carried by shadow in light and by the lightest surface in dark; a split's seam is a 7px groove of the bar's tint; a menu's separators are space; one solid accent row at most in the side panel. **Nothing moves between the designs** but the side panel (borders keep their 1px box with a transparent colour). | `4b4f9186` (the token mapping, no visual change), `bd589a02` (the setting), `1c0de986` (eznote), `cd228988`, `f12b82ef` (the window's parts, the docked panel); the first reader's round `de9c4c8f`, `422b5e26`, `b871c27d`, `3ed9a368`, `36863ab8`, `ad37176a`, `0935a64b`; the note `src/typescript/markdown-editor/docs/borderless.md` | the demo: Ctrl+, , Appearance, "Borders", Borderless; or the palette, "Use borderless design". `vitest run src/lib/editor/borderless.test.ts`; `CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/B.mjs --base http://127.0.0.1:5173/ --out <dir>`; the census: `node docs/agent-2026-11-13/shots-11/B-census.mjs --base http://127.0.0.1:5173/`; `lines` against the base: `B-same.mjs` | landed behind the setting, with the first reader's round; `borderless.test.ts` 22 cases (30 mutations over the two rounds, three not caught at first and their tests strengthened); eznote `test:all` 7 + 37; then the second reader's round (`36dd364d`, `5cf1ce36`, `b10a762d`, `feeb95c5`, `a609482c`, `88ed7e6b`, `30b24448`): 23 cases; both readers' tables are below |
| C | **The terminal's history survives.** A terminal block's screen and scrollback are kept in **a hidden file the fence names**, ```` ```terminal .terminal/k3x9qa7b.log ```` (the info string's second word, as a doodle names its SVG): a one-line JSON header (format version, when saved, columns and rows, the working directory, whether it was cut, whether a full-screen program was open, the note that wrote it, the body's length) and then the serialised normal buffer (`@xterm/addon-serialize`: text, colours, row by row). Nothing a terminal prints is ever in the note. On reopening, the block draws the record **faded, ended by a dim rule** (`── restored from 25 Nov, 06:12 · press a key to start a new session ──`), at its recorded size reflowed to the block's width; **no shell starts until a key is typed** in it, and the new shell starts in the last working directory where the host can say it (eznote on Linux). **Clear history** is in the block's menu and the terminal's field. The setting **`terminal.history`** (on by default; on the settings page under Notes, with a line that says output, secrets included, is written to a file in the vault) turns the storing off. Built for eznote's PTY host and the demo, which gets **a labelled stand-in shell** (`help`, `echo`, `ls`, `cd`, `pwd`, `colours`, `seq`, `clear`, `exit`; `?noshell` turns it off) since it had no shell at all; an editor with no shell shows a stored record read-only. | `bc5c77c1` (the design note, first), `c7e27ab5` (storing, restoring, the setting, clearing), `03d059b2`, `b15ff08e`, `d4dc54a8` (tests), `e91976db` (eznote), `7a112ea2`, `b5dbc364` (the demo's shell), `815b5574`, `db2f0d8f` (fixes), `9d96c14e`, `c06aa714` (docs), `977637f2` | the demo (`pnpm dev` in `src/typescript/markdown-editor`): a note with a ```` ```terminal ```` fence (the slash command "Terminal"), type `ls`, `colours`, `seq 1500`, reload the page, press a key in the terminal; `?noshell` shows the record read-only; the block's menu, "Clear history". eznote: `dev docs/agent-2026-11-13/shots-11/C-eznote.sh target/release/eznote --suffix after --out <dir>` (it runs commands, closes the window, ends the process, starts again: the new shell's `pwd` is the old directory). `vitest run src/lib/editor/extensions/terminal-history.test.ts src/demo/shell.test.ts`; `cargo test terminal` in `src/apps/eznote/src-tauri`; the shots: `node docs/agent-2026-11-13/shots-11/C-terminal.mjs --base … --suffix after --out <dir>`; the design of record: `src/typescript/markdown-editor/docs/terminal-history.md` | landed; Fable-built; 16 + 3 browser tests and 4 Rust (2 new) at landing (49 + 3 and 8 after the two fix rounds); **no test was written before its code**: each is held by a mutation instead (20 in the editor, 1 in Rust, all caught; three tests that first passed on broken code were strengthened); `typecheck` clean; eznote `tsc` clean, `test:all` 3 + 27; whole Chromium run 6 failed of 1,669 (the two `codeblock-shadow`, three one-offs that pass alone, one flake in its own test, fixed after). **A fresh critique and the host's review 23 followed; their fix round is landed** (21 commits, `f1518b00`..`f11ae9ab`; the table under "The reviews of C" below): `terminal-history.test.ts` was 43 tests after that round and is 49 after the second, 36 mutations each failing one; eznote `test:all` 7 + 33; by hand in the release eznote: `.terminal` `700`, the record and `.gitignore` `600`, the rule naming the directory |
| D | **`icanhaz-sdk`: the editor on one host, icanhaz when it is there** (as he corrected it through the operator, m123: in the editor, the demo from the browser too, one host for everything). **The editor** (`@joinezco/markdown-editor`) gets the interface and the rule: an `EditorHost` gives the files, the terminals and the model together (`host` on `createEditor`); `fs`, `terminal` or `inference` given beside it throws; the menu's foot and the settings page say which host the window is on. **`@joinezco/icanhaz-sdk`** (new, `src/typescript/icanhaz-sdk`) holds the one place that decides, `chooseHost` (one host or none, never parts; the outcome as data: `chosen`, `no-daemon`, `refused`, `lacking`, `unavailable`), and the implementations: a daemon as a host (over `@joinezco/icanhaz-web`, the daemon's browser client, which is imported, not copied), the page's route, a relay transport, and `platformHost`, which wraps what a shell already has. **eznote** is one host of it: its Rust side is an *application* named `eznote` on the daemon's `0600` socket (a key made on first use, the daemon's identity pinned), relaying seven capability interfaces to its page; at each start it looks for the daemon (`auto`): the tray asks to register it while the window waits showing the same key fingerprint and "Use this computer directly"; with consent **the prose actions work in eznote for the first time** (through `inference`), terminals run on the daemon's `terminal` capability, and the notes are read and written through `filesystem`. **In `auto` a local daemon is chosen only if its root contains the notes' own folder**, so the notes are the same directory on either host; a daemon rooted elsewhere (a default tray serves a demo tree under the temp directory) is passed over and the host line says why. **The demo** connects when told: `?host=icanhaz` and a press; the page says which address to approve under Hosts in the tray; then its files are the daemon's. **Without a daemon everything is as before** (the probe is one `stat`: 1 to 15 ms). **Refused** is never the platform's host by itself: the window has no host and shows who refused, "Ask again" and "Use this computer directly"; **revoked or the daemon killed mid-session**: the function stops and says so, nothing steps in. icanhaz's source names no application (the gate greps). | `50a97e2e` (the design note, alone), `7a28561f` (after its attack, each of 20 findings answered); the editor `be3a4ab2`, `261bab13`, `2cf2ad30`; the web client `0e622f60`; the SDK `bbf87edf`, `919909e3`, `e0088ac3`; eznote `b58dce19`, `6c0a71cb`, `6c0f2ed6`, `56d7c322`; the demo `11fa4bb3`, `4682d0b5`, `59416ee7`, `7a0418a6`; docs `cb8485d7`, `7e2b1e96`, `1ef5ea17` | `CHROMIUM_BIN=/work/bin/pw-chromium src/scripts/check-icanhaz-sdk.sh` (the SDK over fakes, then against a real `icanhazd` in a temporary home with the echo model; eznote's link from Rust; the editor's refusal of a mix; the grep). By hand: `pnpm --dir src/apps/eznote build && cargo build -p eznote --features tauri/custom-protocol`, the same for `icanhaz-app` in `src/apps/icanhaz/app`; start the tray with `ICANHAZ_ROOT=<the folder above the notes>`, then `eznote --verbose` (it prints the host line and what the start cost). The demo: `pnpm dev`, then `/?host=icanhaz&ws=ws://127.0.0.1:<the tray's port>` and the press. The capture scripts: `docs/agent-2026-11-13/shots-11/D-eznote.sh`, `D-tray.sh`, `D-demo.mjs`, `D-demo-tray.mjs`. The design of record: [sdk.md](sdk.md) | landed; Fable-built from a design a fresh Fable agent attacked first; 23 tests over fakes, 9 against a real `icanhazd` (no daemon three ways, consent given, a terminal's history through the host's files, denied, a page not known, revoked, killed), 10 Rust, 9 in the editor (6 of 7 written first failed first; the SDK's and Rust's were written with or after the code); 13 mutations, all caught; `check-icanhaz.sh` passed; eznote `test:all` 3 + 33. **One live model call, at the end** (the brief allowed one): "Summarize" on two sentences in the real eznote window, on a daemon chosen by `auto`, answered by Haiku 5.5 with a real summary (`D-eznote-live-prose-after.png`; 180 tokens by the daemon's count, under 0.0001 USD; the ledger). Two review rounds followed the landing (below), and the fifth builder's daemon fixes (E) |
| E | **Two faults on the daemon's loopback listener, fixed** (found by the attacker of D's design in existing icanhaz code; reported to the operator, who asked for both to be fixed this mission: answer `m11-daemon-faults`). **(a) The listener trusted what any local account said**: on `127.0.0.1:7777` only a *remote* `Origin` was refused, so another account could send an approved page's origin and be that page, or register an application name under its own key and reach the tray's prompt. **Now, on Linux, the daemon asks the kernel who owns the far end of every loopback connection** (`/proc/net/tcp` and `tcp6` by the whole 4-tuple, read twice; for WebTransport a UDP row *connected to the daemon*, alone on its port). A peer the kernel gives to another account, or cannot place, is a **stranger** wherever it connects from: closed unanswered if it says an `Origin`; `hello` and `prove` only otherwise, so `register`, grant requests and the component store never run and nothing reaches the tray. One entry, `serve::admit`. The Unix socket from another uid is a stranger too. The `surface` consent page's own loopback listener asks the same question. **(b) A page's pairing was a bearer string** it sent to whatever answered on the port: a process squatting the port could take it and replay it for a grant with no prompt. **Now a pairing is a key the page proves**: a non-extractable Ed25519 key a daemon identity in the page's IndexedDB; each request carries a signature over the daemon's identity, the page's origin, the time and a nonce; the daemon takes a proof once, within 30 seconds, from that origin's connection. No secret crosses the wire or is stored; stored bearer pairings are dropped at start; one entry, `Pairings::proved`. | `c831e4f6`, `df2e8722` (the note, a paragraph a fix, first); `30bfe5bd`, `d101d53c` (the failing tests); `444d8fbb`, `e3751360` (a); `85cbd22a`, `84c01275` (b); the critique's round `3e27943e` (the blocker), `10b084b3`, `82082fa2`, `d608dad1`, `a06c74b5`, `76c38844`, `bc7d3e25`, `97ffd1c8` | `src/scripts/check-icanhaz.sh` **as root** (the tests of another account make a socket under uid 65534 and need root; the gate says how many ran, `ROOT_TESTS: 7 ran as another account, 0 skipped for want of root`, and **fails if any was skipped** unless `ICANHAZ_ALLOW_ROOT_SKIP=1` is set); `src/scripts/check-witmproxy.sh`; in `src/apps/icanhaz/web`: `vitest run src/wrpc.browser.test.ts` (Chromium against a real daemon: an approval comes back `paired`, the same proof is refused the second time). The design of record: [loopback.md](loopback.md) | landed after a fresh Fable critique of the two together ("land after the blockers": one blocker, fixed), **then a second round for the host's security review 25** (nine of ten findings fixed, `5cf115df`..`90d5a615`: a loopback origin's proof counts only while this user holds its port; WebTransport refuses before it answers; the gate fails on a skipped root test; caps; the consent page held to its own `Host` and `Origin`; the page authenticating the daemon is designed, not built); `check-icanhaz.sh` lib 52 + 27 + 178 + 30 + 249 and daemon suites 21 + 17 + 5 + 3 + 3, `check-witmproxy.sh` 574 (581 with `remote`) and 12, both as root on the builder's tip; 17 mutations in Rust and 1 in the web client, all caught; by hand, a real uid-65534 process sending a page's origin is closed after the upgrade |

<!-- m11-after-table -->

### A: the fresh reader, and its fix round

One fresh reader, shown only the shots (about 150 of 291 read; its
answer is `/work/wt/briefs/m11-reader-A.md`, the lead's decision on
each finding `m11-a-fix1.md`): every item is visibly done, A6
"mostly"; "better than the befores … a person with taste would be
mildly pleased, not delighted … Nothing is ugly; a few things look
unfinished." It measured A1 (the icon's centre identical in every
after: 214,52 in the demo; `client` 32,22, `plain` 27,17, `bare` 28,19
in the real window) and A7 (the first row 4px under the bar, was 32;
one ground for sidebar, page, editor and side panel). Asked which of
the two bars to ship: **the pill, not the empty bar** ("the empty bar
… reads as something missing").

| # | finding | went |
|---|---|---|
| 1 (must) | the new-tab "+" stood 2.25px over the row's centre line in the demo, 1px in `bare` | fixed, `6692046a`. **Why A6's test had passed**: the button's box was on the line; its mark was the face's "+" character, whose ink sits above the middle of its line by an amount that depends on the face. The mark is a drawing in a 16px box now, in every strip, and the centre-line tests measure the mark's own box, after a tab switch and back |
| 2 (must) | the outline's current row "Orchard plan" is bold right under the tab he complained about: "he will read it as A5 not done" | **the outline's H1 entries lose their 600**, `a5172118`: the lead's decision, agreed by the operator (answer `m11-outline-h1`); it goes beyond his word, one rule puts it back, question 45 |
| 3 | the pill's hover invisible; a press showed the name unselected, so typing appended to it; two faces | fixed, `ceaf7ea7`: a hover step; a press selects the whole name; one face. Under 720px of bar the pill says "Search" alone (the builder's) |
| 4 | with the bold gone the settings' chosen section was a 6% grey, a hover's strength | `c802cd37`: the side panels' selected row (the accent tint with the bar; as a pill the tint alone) |
| 5 | the block menu had two icon sets (the new folds drawn, the rest typed glyphs) | `86b8f0e3`: every row drawn. **This goes past mission 10's "the block menu untouched"** (m114, said of that mission's item 6); taken because A3 and A4 put the drawn icons there |
| 6 | the side panel's two rules differed (one inset, one full-bleed, unequal gaps, one over nothing) | `594ad2bf`: one hairline, inset as the rows, 8px over and under, drawn only where something follows |
| 7, 8, 9 | the check in two places; no "Text" checked for a paragraph; the palette's kinds one generic icon | `36977a44`, `8851d7f0`, `230477df`: one check column in every menu, a fold opens on its current row; "Text" checked; the kinds' own icons |
| 12 | every real-window shot showed the first heading half under the title row | **it was the app, and only in WebKit**, `67d44757`: ProseMirror stands in for scroll anchoring where CSS `overflow-anchor` does not exist and had no exception for a scroller at its top, so the note's load moved it down 103px (and the `id:` line 33px more). A scroller at its top now stays there across a change that asks for no scroll. He will have seen this on every start |
| 10 | at 700px a flipped submenu stands past the window's edge | not changed: the submenu is kept inside the viewport, which in eznote is the window; in the demo the "window" is a drawing 20px inside the page |
| 11 | the single editor's button and the workspace's are at different places | not changed: two hosts, each steady |

After the round: the surface's 22 files 394 passed; eznote 3 + 37;
`check-release.sh --only eznote --no-bundle` passed at the tip; every A
after retaken (demo 122, real window 30). One scenario
(`tabs-2-title-bar-with-the-tabs`) failed for item D's new line in the
menu and went to D's round.

### B: what was taken from other apps, the steps, the census, the readers

**Looked at first** (the builder's sentences): *Things 3*: a sidebar a
few L* under a white list with no line; selected and hovered rows as
fills; unstroked popovers. *Linear*: filled fields with a focus ring;
in dark, menus are the lightest surface. *macOS's own windows*: the
floors (the sidebar-to-content step is about 3.5 L* in light and 5 in
dark) and one tint for every card. *Arc and Raycast*: space, not
rules, between sections. **Not built, considered**: a gap round a
floating side panel, or a rounded note sheet (either would move every
measured box).

**The steps, stated and checked** (CIELAB L*, light / dark; a test
reads the computed colours in the browser in both themes and holds the
floors: the chrome and fields 6.0 against what they stand on, a block
in the note 4.5 in light and 6.0 in dark, 4.0 inside the chrome).
Surfaces as shipped: the note 100 / 13.8; the chrome (bar, side panel)
92.4 / 4.7; a block in the note (cards, code, embeds) 95.2 / 20.4;
overlay (menus, dialogs) 100 / 26.3. Three steps beside the note's
ground, as asked.

| pair that meets in the app | light ΔL* | dark ΔL* |
|---|---:|---:|
| the chrome (bar, side panel) against the note | 7.6 | 9.1 |
| a block in the note against the note | 4.8 | 6.6 |
| a block in the note against the chrome (so it does not read as a hole to it) | 2.7 | — |
| a field on the note, a bar or a card | 6.2 to 6.6 | 7.4 to 9.1 |
| the shown tab in its bar (the tab is the note's colour in both themes) | 7.6 | 9.1 |
| a pointed-at tab in its bar | 7.0 | 6.8 |
| the shown tab beside a pointed-at tab | 14.6 | **2.3** |
| a menu over the note | 0 (its shadow carries it) | 12.5 |

**The one tight pair is dark's shown tab beside a pointed-at one
(2.3)**: a hover that can be seen and a tab that is the note's colour
leave no more; the shown tab is told by joining the note, not by its
step from its neighbour. Ink on every surface is at least 14.3:1 in
light and 8.4:1 in dark; muted ink at least 3.8:1 and 4.2:1 (the floor
of 3:1 was today's). **How the numbers moved**: the first pass shipped
4.4 to 4.9 everywhere; the operator (m130) and the first reader called
that timid, dark above all, and everything went to 6 or more; the
second reader then found light's blocks inside the note the same grey
as the chrome ("half grey slab, which is exactly 'bland'"), so the
chrome became the deepest tint, blocks in the note a lighter one of
their own, the doodle's sheet white on a mat, and dark's note ground
was lifted (`#232325`) so the frame reads on a laptop panel.

**The census: visible lines counted before and after**
(`B-census.mjs`: it opens each of 27 scenes in each design and theme,
walks the page and counts every element that draws a line: a border
side with width and a colour that is not its own background, an
outline, a 1px shadow used as a line, an `<hr>`, a 1px separator
element). **1,664 in `lines`, 748 in `none`** (the final pass's two runs gave 746 and 747: the count of the block's mark in the gutter moves by one or two from run to run), and in `none` none
outside the kept list (a test holds that, so a component added later
with a hard-coded border fails it):

| kept in `none` | count | why |
|---|---:|---|
| table rules, a typed `---`, a callout's and a quote's bar | 374 | the writer's content |
| the doodle's colour swatches' edges and the chosen swatch's ring | 248 | the control itself (a ring round a colour) |
| the 2px bar of a list's current item (the outline's heading, the open file, the settings' section, the history's shown entry) | 94 | a mark of state where the fill is pale |
| the block's mark in the gutter | 18 | a mark of state |
| focus rings; a field being written in | 12 | focus is not a border |
| the code's caret | 2 | the code theme's own |

**`lines` is unchanged**, measured: 160 shots of `lines` taken with
one script from the base's sources and from the tip's, 134
byte-identical. Of the rest: 4 are a tab's keyboard focus ring (it
had none in either design: the reader's finding 7; **added to `lines`
too**, a declared change), 2 the host screen's second button (it read
a token nothing defined), 4 the settings page's Advanced section
(300 to 380 pixels in a 56 by 8 region on a page that prints a path:
not looked into), 16 the few-pixel flickers two runs of one tree also
show.

**The first fresh reader** (157 pictures; `/work/wt/briefs/m11-reader-B1.md`,
the lead's decision on each finding `m11-b-fix1.md`): "Mostly yes: a
person with taste would be mildly pleased, not thrilled. `none` is
calmer and more modern than `lines` … It does not read as grey soup.
But it is timid and uneven." Best: settings, menus/share/palette, the
bar and the split seam. Worst: code, the side panel, the doodle.
Before it, the operator had looked at the two window shots (m130): the
side panel not told apart, the title row's hairline and the shown
tab's outline still there, dark's blocks a step from the ground; all
taken.

| # | finding | went |
|---|---|---|
| 1 (must) | the code window's shown tab could not be told from the others in light (241 against 246) | `422b5e26`: an unshown tab has no fill |
| 2 (must), 3 | outline and files read as one muddled list with two solid blue rows; a 1px white ring on the open file in dark | `b871c27d`: one solid accent row at most (the shown tab when the tab list is there, else the open file; the outline's heading always the pale tint with the bar); one radius; sections 33px apart; the ring is the accent's, for the keyboard only |
| 4 | the steps timid (13 levels in light, 10 in dark) | `de9c4c8f`: ΔL* 6 or more against the note in both themes |
| 5 | the single editor's bar a third tint | `3ed9a368`: one chrome tint |
| 6, 7, 8 | the doodle's sheet and tools one grey slab, outlines left on the chosen tools; a focused tab had no ring; the "…" button "a hole in the word" in light | `36863ab8`: the tools a band a step deeper, chosen tools fills; the ring; an overlay shadow (not moved: his word in mission 10) |
| 10, 11, 12 | the drawer the lightest surface in dark; the slash menu's tiles invisible in light; the history's shown entry outlined | `ad37176a` |
| 9 | the reply field's neutral focus edge, not the blue ring | not changed: he asked in mission 10 that no composer keep a coloured border |
| 13, 14, 15, 16 | the comments' column has no surface; a floating pill over half a line; emoji as boxes (this VM has no emoji font); a dark tab lighter than the note | not changed (the note says why) |

**The second fresh reader** (not told what the first found; 190
pictures; `/work/wt/briefs/m11-reader-B2.md`, the decisions
`m11-b-fix2.md`): "Mostly yes, and better than `lines` in the main
window. The frame (grey bar and side panel, white note, white tab that
joins the page, 8 px tinted seam in the split) looks designed, close to
Things or Safari, and the menus look finished. A person with taste
would be pleased by the window, menus and code block, indifferent to
settings, and put off by three things." Asked whether it would ship
`none` as the default: "Not yet. Ship it as the opt-in now; make it the
default after findings 1-3 … Dark alone I would ship today." Those
three are built; the default is still `lines` (question 40).

| # | finding | went |
|---|---|---|
| 1 (must) | selection drawn four ways (a solid blue slab, a tint with a bar, a white pill, an outlined card) | `feeb95c5`: **three kinds and no more in `none`**: a tab is a lifted pill of the note's own colour, in the side list as in the bar (no solid slab: this keeps "the tab the stronger" from mission 10 without a second blue language); a list's current item is the pale tint with the 2px bar (the outline's heading, the open file, the settings' section, the history's entry); solid accent is the keyboard's cursor in a menu only. The test's table has a kind column, read from pixels |
| 2 (must) | the unsaved-words question had three identical grey buttons, no ring, no primary | `a609482c`: the ring was never gone (the shot hid the question and lost the focus with it); rank was missing in both designs: "Copy this note's text" is the filled button now (**a change to `lines` too**) |
| 3 (must) | in light one grey for the chrome and every block in the note; the doodle's ink on a grey slab "looks disabled" | `36dd364d`: the chrome the deepest tint, blocks a lighter one, the doodle's sheet white on a mat |
| 4 | controls on a card grey on grey in light | `a609482c`: white on the card's tint |
| 5 | hover and idle chrome controls nearly vanish | `b10a762d` (in dark a pointed-at tab is `#1e1e1f`, not the `#28282a` suggested, which would be lighter than the shown tab) |
| 6 | the dark frame thin for a laptop panel; the dark shown tab lighter than its note | `5cf1ce36`, `30b24448` |
| 7, 8 | the narrow drawer's rows and insets differed from the docked panel's; the reply field's grey edge while written in | `88ed7e6b`: the same rows; in `none` a reply being written in wears the accent's ring like every field (two readers asked; his mission 10 word was about the Comment button's coloured border, and a focus ring is not a border; `lines` keeps its neutral edge) |
| 9, 10, 11 | the callout's square corners; dark's `---` rule 2px near-white; older things in both designs | not changed (the writer's content, drawn alike in both designs; SESSION.md lines) |

After both rounds `borderless.test.ts` is 23 cases; `lines` against the
tip before the second round: 160 shots compared, 145 identical (4 the
Advanced page's same small region, not looked into; 11 scene races).
**Not seen or built in `none`**: the real Tauri window (the browser
demo and eznote's browser harness only); the AI dialog, a loaded
player or PDF, tooltips; no test for the drawer's inset or a code
file's ground; the host screen's text colours read tokens nothing
defines (system colours).

### C: the design, the decisions, and the gaps and gotchas

**In the document, or a file beside it?** Both were weighed in the
note (`src/typescript/markdown-editor/docs/terminal-history.md`,
section 1) against size, secrets, control sequences, diff noise, two
editors and hosts without a shell. **A sidecar the fence names was
taken**: in the note's body every save would rewrite the terminal's
output, every share, live session, version, export and git commit of
the note would carry whatever was printed (a `cat .env`), escape bytes
would sit in Markdown, and the version log would three-way-merge two
devices' screens. The sidecar is a **hidden path at the vault's root**
(`.terminal/<8 characters>.log`), and hidden paths are already outside
everything that leaves a replica through the editor (the version log, a
share, replication, live mode's fence files, the file tree, search): so
"never sent with a share" is the existing rule, not a new exclusion.
**A serialised screen, not the raw stream**: the raw stream grows
without bound, replays every frame of every progress bar and every mode
switch into a terminal with no program behind it, and can only be cut
mid-sequence; the serialised buffer is what the reader saw last,
bounded by the scrollback.

**Decisions** (the builder's, from the lead's leans; each would be
taken back on a word, and the first two are questions 41 and 42):

1. **A restored block starts no shell until a key is typed** (and that
   key goes to the new shell). A note reopened with ten terminals shows
   ten records and runs nothing nobody asked for. A block with no
   record starts at once, as before.
2. **`terminal.history` is on by default.** He asked for it; the
   record stays inside the replica by construction; it is the exposure
   a terminal's own session restore and the shell's history file
   already are. The settings page says plainly what is written where.
   Off: nothing is written or shown, and existing records stay until
   cleared.
3. **The link is untrusted**: only a second word shaped
   `.terminal/<1-64 of A-Za-z0-9_->.log` is followed; anything else is
   kept as written and ignored, so a note cannot aim the terminal's
   writes or deletes at another file. The editor writes the link into
   the fence at a session's first output (one automatic edit a
   terminal, outside the undo history).
4. **Caps**: 1000 scrollback rows and 256 KB; the oldest end is cut,
   marked in the header and by a first dim row.
5. **Writes**: one second after output stops, at most five seconds
   apart while it comes, on exit, when the block or the editor goes,
   when the page is hidden. Whole records, never appended.
6. **Two views of one note**: each has its own shell; the first with a
   shell owns and writes the record. **A second view never takes
   over** (the fix round; it used to, and wrote its stale copy over
   the newer history): when the writer closes, the other stops
   recording and says once "Another view kept this terminal's history;
   this session is not recorded". Every write first compares the
   record on disk with the last one this view read or wrote, so two
   windows on one vault no longer overwrite each other in turn either:
   the later one stays unrecorded and says so. Within one page, when
   the writer has closed (so its record is settled), the view that
   outlives it **records on**: its record becomes the newer record, a
   rule, then its own session from its start (the second round).
7. **A renamed or moved note**: nothing changes (the link is a vault
   path). **A copy** shows the original's record and takes one of its
   own at its first output (told by the header's `note`).
8. **Clear history** deletes the record and empties the scrollback,
   from whichever view it is asked in, in every view of that record
   (their own sessions' rows included), and says what it did; the
   running session and its screen stay. **"Delete all terminal
   history"** is on the settings page's row, with the count of records
   in the vault (orphans included), and is offered when the setting is
   turned off. A block removed from the
   note loses its record 30 seconds later or when the note closes
   (an undo within that brings both back); a note deleted in the
   editor takes its records with it.
9. **A full-screen program** (vim, less): the normal buffer is stored,
   the alternate screen is not; if one was open at the last save the
   rule says so.
10. **The shell's own history file** is the shell's: arrow-up in the
    new shell comes from it, not from this record; this record holds
    output, which that file never does. Nothing is passed to the shell
    (no `HISTFILE`, no replayed commands).
11. **Hosts**: two optional members, `TerminalHandle.cwd()` and
    `open({ hostCwd })`. eznote answers from `/proc/<pid>/cwd`
    (Linux), and starts a restored shell in the recorded directory
    only if it is absolute, a directory, and inside the vault's folder
    or the user's home (else the note's folder); the rule names the
    directory when it is not the note's (`· in ~/src/api`). A host with neither (icanhaz-web's `icanhazTerminal`)
    gets the screen and scrollback for free, since those are the
    editor's: held by a test with a scripted host of that shape (the
    operator's addition, answer `m11-start`).
12. **An old editor** reads the fence as a plain terminal and drops
    the link word when it saves the note: no harm to the note, an
    orphan record.

What the builder took from other apps: Terminal.app (restored text, a
dated line, a new shell under it; processes are not revived), VS Code
(the serialise addon, a capped scrollback, the working directory
revived), iTerm2 (restoring is the default, with a switch).

**Gaps and gotchas** (his words asked for these; section 8 of the note
has the same list and is kept true to the code):

*Not restored.* The process, its environment, its jobs, anything typed
but not run. A full-screen program's screen. Terminal modes a program
left on (on purpose). **The working directory on macOS and Windows**
(the macOS branch is a stub that was never compiled; shells there start
in the note's folder) and through icanhaz. Output older than 1000 rows
or 256 KB.

*Ways the record can be wrong or stale.*

- **A crash or a kill loses up to five seconds of output**, and the
  save on quit is best effort: a page being torn down does not wait for
  an asynchronous write. eznote hides its window on close and stays
  resident, so there is no "quit" the page hears; it writes when
  hidden.
- **A partial write** is shown as far as it goes and the rule says
  `(incomplete)`; a header that does not parse, another format
  version, an impossible size or a file over 1 MB restores nothing and
  the next write replaces the file.
- **Two windows on one vault**: the first to write keeps the record;
  the other's session is not recorded, and says so. (A TODO: reload
  the newer record above the running session.)
- **A terminal already running when the setting is turned on** records
  on from the record it never read (that record, a rule, its own
  session); its screen is not redrawn, so the earlier history shows
  when the note is reopened (the status line says so).
- **A shell that was in `/srv`, `/tmp` or another volume** restarts in
  the note's folder (eznote takes a recorded directory only inside the
  vault or the home). The directory is the login shell's: a nested
  shell, `ssh` or `tmux` is not seen.
- **Two notes that name one record** (a copy made outside the editor,
  whichever was renamed since): neither writes the shared record; each
  takes its own at its first write (the shared past, then its own
  session), and the shared one goes once neither names it. Telling a
  rename from a copy walks the vault's Markdown files (5,000 at most)
  when the note a record names is gone.
- **Opening a note with a bare ```` ```terminal ```` fence and letting
  it print edits and saves the note** (the link word): a git diff from
  reading a note.
- **A resize** reflows soft-wrapped lines only; a table a program laid
  out for the old width stays as drawn.
- **The working directory** is the last one seen at a save: a `cd`
  right before `exit` can be missed.
- **A program that repaints the normal screen** (`top`, Ctrl+L) has
  the fade taken off the rows it reaches; scroll regions and reverse
  index are not caught, so such a program's output could be drawn
  faded.
- **The setting off, then on**: the old record is shown again, as
  stale as it was.
- The record gains one `── restored from … ──` line a session; they
  are not collapsed. A narrow terminal wraps the rule.

*What can leak where.* Everything a terminal prints is in the record
(`cat .env`, a token in a URL, a password typed in a command; a
password typed at a prompt that does not echo is not), and the header
holds the working directory, which names the user. **Not carried** by
the editor: a share of the note, a live session, the version log,
replication. **Kept out of git** by a `.terminal/.gitignore` holding
`*`, which the editor writes when it makes the folder. **Carried**: an
export of the vault, any outside sync or backup of the folder
(Syncthing, Dropbox, a desktop backup). In eznote the folder is `0700`
and each record `0600`, written beside itself and moved into place,
never through a symbolic link. A record read back reaches the terminal
only as a screen: it is first drawn into a throwaway terminal and
serialised again, so modes, titles and links a crafted record carries
are dropped, and only the reader's own key, paste or press starts a
shell.

*Orphan records* (never deleted; there is no sweep, a TODO): a note or
folder deleted outside the editor; a folder deleted in it; a block
deleted right before the app is killed; a note saved by an old editor;
a note closed between a terminal's first output and the note's next
save (with "Save as you type" off, until you save). A terminal **cut
and pasted** loses its history (dragged, or undone, it keeps it).

*Not tested.* macOS and Windows PTYs; the record under an outside sync
tool; Firefox (the suite ran in Chromium, the app in WebKitGTK); the
30-second timer itself (the tests close the note, which runs the same
deletion at once); a live session with two peers each holding a shell;
icanhaz's daemon behind it (a scripted host of its shape is; D's row
says what was run through the real one); the scenario suite (no
scenario uses a terminal). eznote's shots are light only (writing the
dark theme into the vault's settings before the first start did not
take), and its "before" shots used `/work/mono/target/release/eznote`,
a binary builder A built from the base at 05:34Z.

**The reviews of C, and where each finding went.** A fresh Fable
critic read the code against the note (one must, four should, six
mutations no test caught: `/work/wt/briefs/m11-c-critique-findings.md`),
and the host's Opus reviewer read it at `d4dc54a8` (review 23, operator
message m131, twelve findings; its verdict: "Don't ship it on by
default yet"; `/work/handoff/review-23.md`). Both went into one fix
round by C's builder, the host's findings 2 and 3 first as the operator
asked, one commit a finding, each with a test (C1 to C8 are the
critic's, H1 to H12 the host's):

| finding | what | commit | test failed first? |
|---|---|---|---|
| C1, H11 | a record whose cursor was not on its last row (a session saved after a cursor-up, or a crafted `ESC[H`) was restored with the rule in the wrong row, the rows under it unfaded, and they were erased on the first key | `f1518b00` | yes, both probes |
| C2, H2c | a save in flight wrote the cleared output back after "Clear history" | `83f5c4fb` | yes (a held `cwd()`) |
| C3, H2a, H2b | Clear in a view that was not the writer said "cleared" and deleted nothing; a second view wrote the cleared output back | `a9c39368` | yes, both |
| H2d | no way to remove every record; off left them unseen | `99ac3974` ("Delete all terminal history", the count, offered when turned off) | yes |
| C4 | a rename was taken for a copy once the old name existed again, and the old record was never deleted | `34240470` | the probe yes |
| C5, H3 | the settings page said "It is never shared" | `2c35df2c`, `3e433bd3` | yes |
| H3 | eznote wrote the record `0644`, visible to git | `3e433bd3` (`.terminal/.gitignore` holding `*`), `067f80c5` (`0700`, `0600`, no write through a link) | the editor's yes; the adapter's yes; the Rust mode test written with it |
| H1, H8 | a view that took over a record wrote its stale copy over newer history; a queued write re-claimed the record for a view that was gone | `c9409c25` (compare and swap on the header's `saved`) | written with the fix; fails under its two mutations |
| H5 | a crafted record left focus reporting, mouse and charset modes on: a press started the shell and typed into it | `061ea807` (a record reaches the terminal only as a screen) | yes |
| H4, C's nit 6 | a link written by another editor or a peer rebuilt the view and killed the running shell | `78df2d67` (the link is adopted) | the rename's yes; adoption held by a mutation |
| H7 | the setting turned on after a copy was opened overwrote the original's record; Save as | `a20427ef` | yes, both |
| H6, C7 | the write truncated in place and followed links; a failed write was not tried again | `e4295632` (beside itself, then moved; a linked folder refused; said once, backs off) | yes |
| H9, C7 | the whole file was read before the 1 MB cap | `ce433f8e` | yes |
| H10, C6 | `hostCwd` from the file was used unchecked and unseen; any window could ask a session's directory; the pid stayed readable after the shell was reaped | `17a68711`, `d072a354`, `9e3c9095` | the rule's yes; the Rust tests written with the change; the pid has none |
| C8, H12 | six claims no test could fail (the 30 s grace and its cancelling, `(incomplete)`, the fade retired on a repaint, the 5 s ceiling, the settings waited for, a copy's deletion paths); eznote's plumbing untested | `45e4db39`, `751efafb` | each of the critic's mutations now fails a test |

Found by the round itself and fixed: a fence equal to the old one kept
its view with no `update`, so a shell from one note kept running in
another note's identical fence (`78df2d67`); after Ctrl+L the terminal
forgot which scrollback rows were the record's (`45e4db39`); a terminal
taken down the moment it was drawn threw from xterm's own timer
(`f11ae9ab`). **A short second round closed what the first left** (the operator's
m134: every fix round to be done): H7's third case (`5b1d2499`: two
notes that name one record each take their own); the owner table keyed
by vault as well as path (`f3196b46`); a view recording on from the
newer record it could not show, and a terminal running when the
setting is turned on (`6b560a2f`); and, run once in the real app
(`docs/agent-2026-11-13/shots-11/C-eznote-edges.sh`): two windows on
one vault (the record keeps window one's later output, window two says
it is not recorded: `C-eznote-two-windows-after.png`), `.terminal` as a
link out of the vault (nothing written through it, the window says so),
a record that is a link to a note (the note untouched). That run found
two more: the file written beside the record was left behind after
each refused move (`85082db8`), and **`eznote --new-window` handed to a
running eznote opened no window** (the single-instance callback read
GTK's decoration layout on the bus thread and panicked: `d37ed1e8`
asks on the main thread). **Still not closed**: a second *window* (or
device) never joins the other's record (that writer may still be
writing; joining at each write would copy each session into the
other's); no test runs two live peers. **The default is still on** after
these fixes (the host's verdict was "not yet"; its findings 2 and 3
are fixed): question 42 puts it to him.

### D: his question, the design, its attack, and what is not built

**"Why did neither prompt for access?"** Neither program ever connected
to a daemon: eznote's files were Tauri's, its terminals its own PTY, and
it gave the editor no model, so the prose actions were not offered; the
editor's demo kept its vault in the browser with no terminal and no
model. And a page that *does* connect raises no prompt at a tray the
first time: the tray's host list is strict, so a request from an origin
the user has not approved is refused unanswered and only listed under
Hosts for review, a step nothing told the user about. The route itself
never went: `src/apps/icanhaz/web/editor-demo.html` (September) is the
editor in a browser on a daemon's files and its suite still runs
against a real `icanhazd`; what was missing is that the editor's own
demo and eznote never used it.

**His corrections (m123) and where each went.** (1) *For the editor,
not only eznote*: the interface and the rule are the editor's
(`EditorHost`, the `host` option); the chooser and the implementations
are in a package beside it, `@joinezco/icanhaz-sdk`, because the
editor's own rule is "the editor does not know icanhaz" and the
daemon's client would otherwise ship to every embedder; eznote owns
only its Tauri glue. (2) *The demo connects to a local tray from the
browser*: built, on the daemon's loopback WebSocket listener, with the
missing sentence on the page. (3) *The SDK takes in the browser
implementations*: **by composition, not by moving code**:
`platformHost` wraps what a shell already has (the browser's store for
a page; Tauri's files and PTY for eznote). The store itself stays in
`@joinezco/storage`: it is a storage backend with users that are not
editors (the vault's tests, the shared worker, the archive import), and
storage depending on an SDK that depends on the editor would be a
cycle. (4) *One host, no mixing*: the SDK returns one host or none; the
editor refuses a mix at creation; a refusal or a loss never moves to
another host by itself.

**Which function maps to which capability.**

| function | capability | state |
|---|---|---|
| files, watching, the root's path | `filesystem`, `watch`, `workspace` | built |
| terminals | **`terminal`, not `process`** (the brief named `process`: it runs one pinned program with piped stdio and no tty, built for language servers; a shell under it would be "run anything" under a narrower name; `terminal` is a shell in a real PTY and the web client already drove it) | built |
| the prose actions | `inference` | built (the echo model in tests; no live call yet) |
| language servers | `process` | design only |
| link previews, opening a URL | none: the window's own | unchanged |

**The attack on the design** (a fresh Fable agent that read the daemon
code the design stands on; 20 findings, 3 blockers;
`/work/wt/briefs/m11-d-attack-findings.md`, the lead's decision on each
in `m11-d-fix1.md`, the builder's answer to each in `sdk.md`,
"Critique"). The three blockers and what was decided:

1. *With a default tray, eznote's vault would have become a demo tree
   in the temp directory* (the design asked for the daemon's root; a
   tray started without a root serves `/tmp/icanhaz-demo-root`). And 2.
   *`auto` would have changed host between starts without a word.*
   **Decided together: in `auto` the notes are the same folder on
   either host, or the daemon is not chosen.** The daemon's own tree as
   the vault happens only by explicit choice. The host last used is
   recorded, and a start that lands on the platform because icanhaz was
   not found says so on the host line.
3. *The security statement said "nothing" where that was true of the
   Unix socket only*: on the loopback TCP listener any local account
   could send an approved page's `Origin`, a pairing secret could be
   taken by a process squatting the port and replayed, and an
   application name could be registered ungated. **In the SDK**: the
   page route stores and presents no pairing, takes `ws=` for loopback
   only, asks no terminal unless turned on (and a jailed one then),
   asks the model with a 200,000-token budget; eznote's waiting screen
   shows its key's fingerprint and tells "the name is held by another
   key" from "refused". **In the daemon**: reported to the operator at
   once, who asked for both faults to be fixed this mission by a fifth
   builder (item E below).

Also taken from the attack: no `cd` typed into the shell (a folder's
name from a shared vault would have been a command); `overHost` builds
a view from the host's own files; typed refusals in the web client and
one table from each observable to an outcome; the consent asks for what
the editor uses; no transparent reconnect (a window whose host went
away stays without until "Choose the host again").

**What a start costs, measured** (this VM, debug builds): the probe
with no daemon 1 to 15 ms; **a vault through the daemon opens five to
nine times slower than through Tauri** (300 notes in 1.8 to 2.9 s
against 0.26 to 0.42 s; 2,000 in 10.5 to 13.5 s against 2.1 to 2.6 s):
each read is three calls through Tauri's IPC and the socket, one after
another. Not mended (a whole-file read at the daemon, or the first read
in parallel).

**What the first meeting costs in prompts**: three at the tray when the
daemon serves the notes (the registration, a read-only glance at its
root, the notes' folder), then one for a terminal when a block is drawn
and one for the model at the first prose action; two when it is passed
over.

**Not built, said plainly**: the remote case (a local editor on a
remote daemon: designed in `sdk.md`, iroh behind the same relay, not
built; nothing connects off this machine); language servers through
`process`; Windows (no Unix socket: the platform's host); a working
directory for a terminal on icanhaz (it starts in the daemon's home;
`next.md`); a files' grant over a directory the application names
(`next.md`: it would spare the "rooted elsewhere" case). **Known
faults left**: the demo on a daemon runs without sharing (with sharing
on and the daemon killed, a typed sentence was reported saved: the
share's path does not surface a failed write; SESSION.md); a session
ended by a revocation reads as a shell's exit in its block; a
read-only eznote window still asks for write rights; `unsavedGuard`'s
dialog is wired and was never driven; narrowing a grant in the tray was
not shot; eznote was not shot at 700px and its dark shots are the menu
and settings only.

**The reviews of D's code, and where each finding went.** A fresh
Fable critic read the code and mutated it (two musts, four shoulds, ten
nits; 12 of 39 mutations lived:
`/work/wt/briefs/m11-d-critique-findings.md`), and the host's Opus
reviewer read it at `99501354` (review 24, operator message m133,
twelve findings and a table of the seven cases;
`/work/handoff/review-24.md`). Its verdict: "Inside one window the
one-host rule holds: nothing ever falls back from the daemon to
Tauri's files, the local PTY or the browser store. Data safety and
'the user is told' do not hold." Both went to D's builder, the host's
F1, F2, F5 and F6 first as the operator asked (HF are the host's, C-F
and N the critic's):

| finding | what | commit | test failed first? |
|---|---|---|---|
| HF1, C-F1 | a save the host did not take was said nowhere: the note was marked saved when the save set out, a failure was only logged, "Choose the host again" dropped what was typed | `c728849a`, `a8e69e0d`: a failed save leaves the note unsaved, a line over the note says so and stays, closing a tab or choosing the host again asks first | yes, 3 of 4 |
| HF2, C-F2 | after the daemon was stopped and started again eznote's host stayed "ready" while every save failed | `11bfff84`: a connection that ended is away for good in that window | yes (Rust on a real daemon; the SDK over fakes) |
| HF5, N1 | a registration prompt nobody answered, or anything unexplained after the daemon was found, counted as "not there", so `auto` opened on the platform | `3101b6f1`: no host, "nobody answered at the tray" (not remembered as a refusal); only a probe that finds nothing opens on the platform | yes for the unanswered cases |
| HF6 | a revocation mid-session was not remembered: the next start with the daemon down took the local PTY | `c01237fe`: remembered as a refusal (the refusal screen at the next start). **The line drawn**: a daemon simply gone at the next start, with no refusal on record, still lands on the platform under `auto` and says so (his "if no such connection is available") | yes |
| HF3, C-F4 | eznote's own route (the relay and the pipe) was never run against a real daemon | `ba5593e8`, `f853f36e`: served, passed over, refused, read-only, revoked, killed, restarted, and a socket that accepts and never answers (which hung `connect` for ever: the upgrade has two seconds now) | one hung first |
| HF4 | a failure mid-session showed only inside the menu and the settings row | `183885f9`: a mark on the menu's button while the host is not ready (and HF1's line) | written with the code |
| HF8 | a save in flight when the daemon died could leave new text with the old tail | `f5a5cd3a`: a hidden sibling, then a rename | yes |
| HF9 | on a daemon the demo still offered "Clear vault" and "Import vault" over the daemon's whole root | `f2bebe5f` | no test |
| HF12 | `exists` and `stat` read every daemon error as "not there" (a revocation looked like deleted notes) | `0350136f` | yes, a real daemon |
| C-F3 | "Show icanhaz's own files instead" was one press with no root shown | `96864852` | yes |
| C-F5 | twelve mutations nothing caught | `609b04d9` | each re-run and caught, but for the page-request ones |
| HF11, C-F6 | the gate's grep held one word in five kinds of file | `a37affd3`, `2229c8c5` | a planted dependency was caught |
| N2, N3, N5, N6, N9 | waiting words true at each moment; no key made on a machine with no icanhaz; a provider's error is not a refusal; a read-only window asks read and watch only; the vault made inside `overHost` | `41092ec6`, `9a86048f`, `3db72f5c`, `0dced655`, `dcc28a43` | N3, N5, N6 yes |
| HF7, N4 | the one-host rule was held in the page only: eznote's webview kept the local PTY and the daemon's commands whatever host the window was on, and worded its own prompts | second round, `67dfb1a4`: each window's host is kept in Rust; a window on the daemon is refused `terminal:open`, one on this computer every icanhaz command but `ready`; the notes' grant is computed in Rust from the launch (folder, read-only-ness; `within_root` and `release` are gone as commands); the tray's words are constants a kind; a stream belongs to the window that opened it | 14 tests new with the API; 7 mutations all fail them |
| HF10 | the page route trusted whatever listened on the remembered port | second round, `84a3e799`: **a page uses only the daemon it first met, proved**, with no new function on the wire: the page pins the first identity, has the daemon certify the grant it was just given with a fresh nonce (`broker.certify`) and checks the Ed25519 signature in Web Crypto; another identity is refused at connect, a copied one fails before any file is mounted | 5 over a faked answerer, 3 against a real `icanhazd` |
| HF11 (the move) | `icanhaz/web` held the editor-typed adapters | second round, `391b7814`: `editorInference` and `icanhazTerminal` are the SDK's (`icanhaz-sdk/src/adapters.ts`); the web client has its own types and the editor is only a dev dependency there; the gate names the 12 files under icanhaz that may still name the editor (its demos and their tests) and refuses any other | the gate fails on the tree before the move |

Left as SESSION.md lines: N7, N8, N10 (the SDK with the daemon's
client is 41 KB minified, 14.6 KB gzipped). **Found by the second
round and fixed**: in a real browser the demo said nothing when the
daemon died (every call through the page's transport hung: a failed
socket's late `close` cleared the next attempt's slot; `1243f287`,
three tests; Chromium now fails an in-flight write in 46 ms); the
SDK's gate builds the editor's `dist` itself (`3a8f8fb9`: on the
merged tree it had failed at eznote's typecheck until that was built
by hand). The questions before unsaved words are lost were driven in
the real eznote (`D-eznote-close-*.png`). **What a script injected
through a hostile note can still do after HF7** (the builder's list):
on the daemon, use the notes' token the page holds, and get the
terminal's or the model's grant silently if eznote already holds one;
on this computer, the local PTY as before; on either, read and write
the vault through Tauri's fs plugin even after the files' grant is
revoked at the tray (Tauri cannot take a capability from a window);
write another choice into `localStorage` and reload (closing that
needs the choice kept in Rust). **Not stopped by HF10**: a relay to
the real daemon running elsewhere (it needs a call for pages signed
over the connection; `next.md`).

### E: the two daemon faults, the critique, and the residue

**What proves a loopback peer is this user (a).** The operator named
two candidates (a per-user secret in a `0600` file; the Unix socket
for native clients and TCP for pages only). Neither can say anything
about a page: a page cannot read a file, and any process can send the
`Origin` header. The kernel can: on loopback both ends of a connection
are sockets of this machine, and `/proc/net/tcp` lists each with the
uid of the account that made it (checked by hand: a client under uid
65534 reads as 65534; a closed socket reads as root's with no inode,
so a row counts only while established with an inode, read twice). *A
page proves nothing by itself*; with the lookup the daemon knows the
sender is a process of this user's, which is the boundary every other
rule here stops at. Nothing changes on the wire; every existing
speaker is unchanged for this user and closed to other accounts.

**A pairing bound to the daemon (b).** The operator's sketch had the
daemon sign a challenge the page checks before presenting anything.
**Not built, and the reason held under the critique** ("I see no
cheaper honest check"): a signed challenge is a new WIT function
vendored into every guest, and whoever can relay a challenge can use a
30-second signature all the same; plain `ws://` is not an
authenticated channel. What is built makes the operator's sentence
("a pairing secret a squatter on the port can replay") **false on
Linux**: a squatter learns one signature over a nonce, good once for
thirty seconds at the real daemon, and only from a socket the daemon
takes for the page's origin, which after (a) another account does not
have. No function or type was added to the wire; only the web client
speaks a pairing, and it was carried.

**The fresh critique of the two together** (before landing, as the
operator asked; `/work/wt/briefs/m11-e-critique-findings.md`): what
held: `admit` is the one entry; the TCP lookup; fail closed (a Linux
daemon cannot be pushed onto the fallback); the proof's signed bytes
(no two tuples share a spelling); one reader of a presented pairing;
no bearer pairing accepted anywhere. Its findings:

| # | finding | went |
|---|---|---|
| 1 (blocker) | over WebTransport the UDP lookup "by port" could be vacated: another account binds `127.0.0.2:<the daemon's own port number>`, sends its CONNECT, closes its socket; the lookup then saw only the daemon's own row and said "this user" | `3e27943e`: a UDP peer is this user's only by its own row connected to the daemon, alone on its port. Chromium 153's QUIC socket is connected (seen by hand), so real browsers keep WebTransport; a client with an unconnected socket is a stranger |
| 2 | the consent page of `ICANHAZ_CONSENT=surface` was a second loopback listener that asked nobody who was there: any account could approve this user's prompts | `10b084b3`: the same owner question at its accept |
| 3 | the lookup ran on the accept loop (352 ms a connection with 60,000 sockets held by anyone) | `82082fa2`: in each connection's own task, off the loop |
| 4 | the Mac's residue said less than is true | the sentence added (`0b8f9fd1`) |
| 5 | the tray offers "remember" where no key was proved (it then does nothing) | second round, `5cf115df`: the pending request says whether an approval could be kept; the tray's box is greyed with its reason, the `surface` page drops "Approve & remember", and the broker drops a "remember" sent anyway (`E5-remember-{key,nokey}-{before,after}.png`, the real tray) |
| 6 | the tests of another account pass silently without root | `a06c74b5`: the gate prints the count |
| 7, 8 | the second reading untested; `tcp6` unreadable read as "no IPv6"; two first requests each made a key; a proof made on a transport with no origin; `Pairings::load` unlinked a path unread | `d608dad1`, `76c38844`, `bc7d3e25`, `97ffd1c8` |

**The host's security review of E** (review 25, operator message m135,
an Opus reviewer at `0bc1afc1`, ten findings;
`/work/handoff/review-25.md`). Its verdict: on Linux the owner lookup
and `admit` hold against another account's own sockets and the proof
names what it should, "but both fixes stop at the socket". E's second
round took them in the operator's order (1, 4, 5, 3, 2, then the
lower five):

| # | finding | went |
|---|---|---|
| 1 | **a loopback origin belongs to whoever holds its port**: another account that binds an approved `http://localhost:<port>` (the demo's own port while the dev server is down) serves the script the user's tab reloads into; that script uses the stored key, and remembered grants were issued with no prompt | `7983c31b`: for an origin on `localhost`, `127.0.0.0/8` or `[::1]`, at each request the daemon reads the listeners on that port; **no proof is taken and nothing is remembered unless every listener on the port is this user's** (no listener counts as not this user's); at the pairing's one door. A test as another account failed first. **What remains**: a prompt still carries the origin's name whoever serves the port; a script another account served counts again once this user's server is back; a dev server published from a container (root's listener) is never remembered |
| 4 | WebTransport refused only after the session was accepted, so a page never fell back to the WebSocket (the note's claim was false), and another account could force the refusal | `b61462ed`: the decision is made on the request and answered 403; the client makes a first call and falls back; only sockets that could send as the peer count. Firefox 155's QUIC socket is bound, not connected: its pages get no WebTransport from the daemon on Linux and fall back to the WebSocket (seen); Chromium 153 is served |
| 5 | the root-only tests passed when skipped and the gate only printed a line | `b61462ed`: **the gate fails on a skip** unless `ICANHAZ_ALLOW_ROOT_SKIP=1` (CI's jobs, which are not root, set it: the tests of another account do not run in CI); refusals assert their kind; this user's side is checked under the same harness; a non-root test of the accept's wiring |
| 3 | unbounded connections, each costing table scans | `b61462ed`, `70873f82`: a 10 s deadline on the handshake, 1,024 connections a listener, 8 lookups at once, strangers 8 streams, rows deduplicated by inode. **Not done**: `sock_diag` (the exact lookup), a cap per peer address; no test holds the caps |
| 2 | **the page never authenticates the daemon** (a squatter on the port while the tray is down is taken for a new daemon) | **unfinished in the web client; built in the SDK**. Pages on the SDK (the demo) pin the first identity and prove it by a certificate over a fresh nonce (D's HF10). That check does not move into the web client as it is (it certifies a grant, so it comes after the first request; `certify` refuses a clause on a terminal; each check leaves a persisted grant). What fits every page is a new call, `broker.attest(nonce)`, signed under its own domain and checked before anything is sent: a new function in the broker's WIT, vendored into every guest, so by the operator's rule it is **designed in `loopback.md` and `next.md` and not landed** (question 47) |
| 6 | one origin could fill the table of used proofs | `7983c31b`: 64 an origin, of 4,096 |
| 7 | the consent page had no `Host` check (DNS rebinding), took a missing `Origin`, allocated unbounded | `db7b5948` |
| 8 | proofs dated in the future lived 60 s | `7983c31b`: from 30 s old to 2 s ahead |
| 9 | a stranger's `hello` told which application names are registered | `6a0c9bed`: answered alike for every name |
| 10 | bearer secrets left by the migration | `7983c31b`: the legacy file removed whenever it is a JSON object; the row's delete tried three times, then the daemon does not start |

Gates after the round, as root, on the builder's tip: `check-icanhaz.sh`
lib 52 + 27 + 187 + 30 + 250, daemon suites 21 + 18 + 5 + 3 + 3,
`ROOT_TESTS: 7 ran as another account, 0 skipped for want of root`;
`check-tray.sh`; `check-witmproxy.sh` 574 (581 with `remote`) and 12;
the web client's `wrpc.browser.test.ts` 8 of 8 in Chromium. Findings
1, 6, 8, 10 share one commit and 3, 4, 5 another (each group edits the
same functions). One earlier gate run failed once in
`a_real_daemon_answers_configuration_only_to_sessions_and_grants` (this
user's own call reset) and not in eight runs since: not explained.
Nothing changed on the wire's functions or types; seen from outside: a
refused WebTransport session is a 403; a stranger's `hello` succeeds
for unknown names; the consent page requires `Host` and `Origin`.

**The residue, in plain words.** (1) A process of this user's is this
user whatever origin it says (it can also read the daemon's store). So
is whoever is behind a forwarder this user runs (`ssh -L`, a
container's port proxy). (2) **macOS and Windows are unchanged**: no
record is read there, so another local account can still say an
approved page's origin (a prompt under the page's name; and if the
person ticks "remember", *that account's own key* is paired for the
capability) or register an application name and reach the tray. The
fix is the same lookup through macOS's `pcblist_n`; it was not built
because nothing here can run it (question 46). (3) Plain `ws://` is
not authenticated: a process the daemon takes for the page's origin
that holds the port while the page asks gets one proof for thirty
seconds. (4) A proof does not name the want: in its window it stands
for anything already remembered for that key (no more than the old
secret gave, which was the same set for ever). (5) A daemon restarted
inside the thirty seconds forgets which proofs it took. (6) One
origin can fill the used-proofs table (4,096) with throwaway keys
until they age out. **Changed for existing users**: every paired page
is asked once more (bearer pairings are gone); a page on an older web
client is never remembered; WebTransport sessions no longer migrate.
Not done: a browser driven over WebTransport in a test; `sock_diag` in
place of reading every row; a test that an accept does not wait on
another connection's lookup.

### Mission 11: the shots, the last gates

**Every "after" is from one tip.** `docs/agent-2026-11-13/shots-11/retake-all.sh`
deletes the afters, runs each item's capture script against one served
demo, takes eznote's rows from its browser harness and the real window
from a release build, and rebuilds the sheet. It was rehearsed into a
scratch directory (693 pictures, no step failing) and then run on the
final code (`33c5de69`: every later commit is the record's, a capture
script's, or a known-failure test's; 20:57Z to 21:22Z on 25 November):
the demo's and the harness's afters for A, B, C and D, and the real
eznote window for A (`client` and `plain` under Xvfb with openbox,
`bare` under headless sway) and C (Xvfb), from
`/work/mono/target/release/eznote` built at that tip by
`check-release.sh --only eznote --no-bundle`. One step failed in that
run (C's real-window script gave up waiting for the app's second start
under a load of 30) and was rerun alone, passing. D's real-window
pictures (eznote on a real `icanhazd`, the real tray's prompts, the
demo's page beside the tray) were retaken by D's builder with the same
tip's binaries on a display of its own. E's two pictures of the tray's
"remember" box are from E's branch as it landed (the tray is unchanged
since; D's retaken prompts show the same greyed box). **The sheet**:
`/work/handoff/shots-11/index.html`, 783 pictures in eleven sections
(A1 to A7, B as `lines` beside borderless, C, D, E); the befores are
the tree before the mission (`56e42158`). A first attempt at the
retake hung: a gate ran `pnpm install` under the dev server and a
scene's page reloaded under it (SESSION.md).

**What "the real window" means in these pictures**: software
rendering in a VM; no Hyprland (headless sway stands in for a tiling
compositor, and no input reaches the app there: states come from the
vault's settings files); no GPU; `system` not shot; B's borderless
design in the browser demo and eznote's browser harness only.

**The last gates on the merged tree**, run by the lead under systemd
in `/work/mono` after the last landing of code (`d831578e`'s code;
20:17Z to 20:48Z), as root:

| gate | result |
|---|---|
| `src/scripts/check-icanhaz.sh` | exit 0; `ROOT_TESTS: 7 ran as another account, 0 skipped for want of root` |
| `src/scripts/check-icanhaz-sdk.sh` | exit 0 (after D's second round: 47 over fakes, 23 against a real `icanhazd`, 30 Rust, 15 in the editor) |
| `src/scripts/check-tray.sh` | exit 0 |
| `src/scripts/check-release.sh --only eznote --no-bundle --allow-dirty` | exit 0 (`--allow-dirty` only for the untracked `AGENTS.md` at `/work/mono`'s root) |
| markdown-editor `pnpm typecheck`; the nine suites the mission's items share (`borderless`, `host`, `host-lost`, `selected-weight`, `centre-line`, `side-tabs`, `terminal-history`, `settings-page`, `app-menu`) | clean; all pass (19:53Z, before E's last landing, which touches none of them) |
| eznote `tsc --noEmit`, `pnpm test:all` | clean; 7 unit and 37 browser passed (2 skipped: the shot-taking cases) |

`check-witmproxy.sh` was run by E's builder on its branch (574, 581
with `remote`, 12) and not again on the merged tree by the lead; the
whole Chromium suite and the four-program release gate are the final
pass's (below). The whole scenario suite (831 Chromium scenarios) was
not run on the final tip: the groups each item touched were, by its
builder (the rows above say which).

### Mission 11: the final pass

A fresh Fable agent, which built none of this, cloned the branch to
another path at `33c5de69` (20:56Z on 25 November) and followed this
section literally (`/work/wt/briefs/m11-final-pass.md` is its brief;
`/work/wt/m11-final/steps.log` its notes as it went and its report: its
harness refused it a separate findings file). **All three gates and
the suites ran on `33c5de69`.** At 21:51Z, after the gates, it
fast-forwarded its clone to `69a9d9b5` (no `.rs`, `.toml` or `.wit`
file differs from `33c5de69`; five TypeScript files do: the fixes of
its own finds), rebuilt codeblock's `dist` and the editor, and ran the
later stages and its re-tries there. It was stopped once on the way
(22:10Z to 22:24Z, the account's limit) and resumed; its gates ran as
systemd units and were not touched by the stop.

| what | result |
|---|---|
| the clean clone's submodules | as mission 10 found: `submodule update --init --recursive` exits 128 at wRPC (its pin is on no branch GitHub serves); `git -C src/rust/wrpc fetch origin 8a625245…` by hash, `fetch /work/handoff/wrpc.bundle HEAD:refs/heads/mission6`, `submodule update src/rust/wrpc`, the update again (exit 0), then `submodule update --force` on the three TypeScript submodules; `pnpm install --frozen-lockfile` exit 0 |
| `src/scripts/check-release.sh --no-bundle` (all four programs), as root | **passed** (exit 0, 20:58Z to 21:33Z): "all built, every bundle there; the tree is clean"; the smoke runs of `witm`, `icanhaz`, `icanhazd`, the tray and eznote; `git status --short` empty after |
| `src/scripts/check-icanhaz-sdk.sh` | **passed** (exit 0, 21:33Z to 21:45Z): 47 over fakes, 23 against a real `icanhazd`, 30 Rust, 15 in the editor; the tree clean after. **Not shown by this run**: that it builds what it needs by itself from a clean clone (the release gate and the suites had built the `dist`s before it) |
| `src/scripts/check-icanhaz.sh`, as root | **passed** (exit 0, 21:45Z to 21:51Z): lib 52 + 27 + 187 + 30 + 250, daemon suites 21 + 18 + 5 + 3 + 3; `ROOT_TESTS: 7 ran as another account, 0 skipped for want of root`; the tree clean after |
| named in the cells, run after the gates | `check-witmproxy.sh` exit 0 (574; 581 with `remote`; 12); `cargo test terminal` in eznote's crate 8 passed; the web client's `wrpc.browser.test.ts` 8 of 8 |
| markdown-editor `pnpm typecheck`; `pnpm test:node`; eznote `tsc`, `test:all` | clean; 20 passed; clean; 7 + 37 passed, 2 skipped. On the tip after the fixes: typecheck clean, `palette.test.ts` 26 passed |
| the whole Chromium suite, once (beside the release gate's build) | **1,620 passed, 12 failed**, 7 expected fails, 135 skipped (10 of 113 files). Each failed file alone three times: `codeblock-shadow`'s two fail 3 of 3 (the known two); the known one-offs pass alone (`callout`, `code-tabs` twice, `emoji-picker`, `link-preview`; in `embed-keys` another case failed once in three); **four files not on the known list had a one-off that passes alone 3 of 3**: `link-menu` ("ends a link where its text ends"), `palette` ("a share link: Joining…"), `terminal-history` ("a stored record read-only where no shell is linked"), `live/presence` ("a peer's caret, pause 50 ms") |
| the cells' test commands | side-tabs 40; selection-menu and block-actions 68; selected-weight 3; centre-line 5; settings-page 21; borderless 23; terminal-history and the demo's shell 52: all pass |
| every "how to try it" cell of A1 to A7, B, C and D's demo part, by real keys and clicks | each **works as written**, but for the lines below. Also as written: `C-eznote.sh` (modes 700, 600, 600; the new shell's `pwd` is the old directory); `eznote --verbose` with no daemon, with a daemon above the notes ("icanhaz (chosen)"), and with one rooted elsewhere at a first meeting; the loopback rule by hand (a real uid-65534 process sending an `Origin` is closed after the upgrade; root's is kept open) |
| the capture scripts into a scratch directory | `eznote.sh` 30, `C-eznote.sh` 3, `C-terminal.mjs` 32, `D-demo.mjs` 28, `D-eznote.sh`, `D-tray.sh`, `D-demo-tray.mjs`, `B.mjs` 320: exit 0; `A.mjs`: every item exit 0 but A4, which hung when a gate rebuilt codeblock's `dist` under the pass's dev server and was killed (14 of its 16 pictures). 126 of 152 of A's and C's pictures and 292 of 320 of B's byte-identical to the hand-off's; the rest differ by the rule's time (C), a few pixels, a menu over another block (`A5-selection-menu-light`), or because the hand-off's were retaken since (below); one of the pass's own was a wrong state (5 below). About 20 looked at |
| the contact sheet | 783 of 783 images load from `file://` and from `python3 -m http.server`; eleven sections; all 176 of B's pairs are `lines` beside borderless of one scene; captions match names; 15 opened, labels true but for three, since retaken; the real-window pictures checked are real windows |
| the record against the tree | six claims and three statements each of the six READMEs and notes: no fault but 1 and 8 below |

**What it found not as written, and where each went:**

1. **A fault in D, on the maintainer's own path.** `icanhazd` rooted
   elsewhere (what a default tray is), `eznote --verbose` from a fresh
   home: "platform (lacking)", as it should be. The same daemon
   restarted with its root above the notes, eznote again: still
   "platform (lacking); the probe took 1 ms", no question asked: the
   first root was remembered and a remembered root that lacks the
   notes was never looked at again (`sdk.md` said it would be). **With
   D's builder**; where it ended is under "After the final pass"
   below.
2. **A fault of the palette's key**: Ctrl+P (or Ctrl+Shift+P), Escape,
   the key again: the focus was left on nothing and the key and typing
   did nothing until the note was pressed. Fixed in `04b91930` (Escape
   gives the focus back where it was); the test failed first; re-tried
   by the pass on the tip. Still so: a single editor with no workspace
   and the focus on nothing hears the palette's keys only in the note
   and its toolbar.
3. **Another**: the commands' key pressed again right after a palette
   command had run opened the *file* field with the note's name
   unselected (typing gave "test.mdlines"). Fixed in `0ee954d0` (the
   toolbar and the workspace hear the two keys; a name left in the
   field is selected); the test failed first; re-tried on the tip.
   Both 2 and 3 are older than the mission by the builder's reading of
   the code; neither was run on the base.
4. **The demo painted its theme late**: Dark chosen, a reload showed a
   white window at 0.9 s and the dark one at 1.25 s, though B's row
   said the first paint was "as with the theme" (true of eznote
   alone). Fixed by the lead in `8d29f9a4` (the demo keeps a copy of
   the theme for its first frame); re-tried on the tip: dark at the
   first sampled frame.
5. **Three pictures on the sheet did not show what their names said**:
   `A2-bar-side-tabs-{light,dark}-by-key-after.png` showed the resting
   pill (the scene pressed the key in the same turn as a focus that
   lands a frame later: `c46e67fa`), and `A5-field-list-light-after.png`
   was the whole window with no list open. All three retaken and seen.
   **Still so**: `A.mjs` shoots the whole page when a scene misses its
   element and counts no failure (the pass's own run did it once
   more); the sheet's generator now names every pair whose sizes are
   far apart (`b6963b47`), which catches that kind and no other.
6. Record lines corrected: A4's cell named a test file under the
   wrong directory (as written vitest ran the other file alone and
   exited 0); C's row said 43 tests where there are 49, and "4 Rust"
   where `cargo test terminal` runs 8; a bare `vitest` is not on the
   dev shell's path (what the cells mean is said once above the
   table); `D-demo.mjs`'s header named a script that is a `.sh`; A6's
   "0" is "within half a pixel" (the pass measured every control of
   the row 0.5px above its middle, all alike).
7. **The census is not steady to the last line**: the record says
   1,664 lines in `lines` and 748 in `none`; two runs by the pass gave
   1,664 and 746, then 1,663 and 747. Only the count of the block's
   mark in the gutter moves (16 to 18). Not traced to a scene.
8. **Two warts in pictures on the sheet**: in `D-demo-terminal-*` the
   daemon's shell prompt prints `\[\]` literally (this VM's prompt
   under the daemon's shell); in `D-demo-on-icanhaz-*` the page is on
   icanhaz with terminals off and its terminal block still printed the
   editor's old "Install icanhaz …" (with D's builder; below).
9. Smaller, left: in the real window C's rule prints the shell's
   directory in full where the brief's example shortened the home
   (`· in ~/src/api`), and the key that starts a session shows alone
   on a row; there is no "split" command in the palette (Ctrl+\
   splits); once "Connect" was pressed on the demo the remembered
   address is tried at the next load and a later link's `ws=` is not
   shown (as designed); `B-side-panel-*-{focus,hover}` pairs have
   different crops in the two designs (the panel is docked
   full-height in `none`); building the editor's dependencies runs
   cargo (iroh-web's wasm crate) and overlapped the release gate for a
   minute; a gate that rebuilds codeblock's `dist` under a running dev
   server reloads the page under a capture, which then hangs (`A.mjs`
   has no deadline a scene).

**What it could not try**: the tray with `ICANHAZ_ROOT` by hand (its
prompts were pressed only by `D-tray.sh`; its by-hand runs of eznote
used a headless `icanhazd` with consent auto); "Look for icanhaz
again" was not pressed; its own debug builds of eznote and the tray
(the disk was at 91% when their turn came, so the release gate's
binaries, built at `33c5de69`, stood in for its real-window runs);
`B-same.mjs` (it needs the base's pictures); the two A4 table shots of
its own capture run. It made no model call.

**After the final pass.** Its find 1 is fixed (`47ddba58`, by D's
builder): **a remembered root is trusted only while it holds the
notes' folder**; one that lacks them is no answer, and the daemon is
asked where it is rooted at every start until it serves them. While
the daemon lacks the notes eznote keeps its read-only glance at the
daemon's root (one grant, read only, held on the Rust side, never
handed to the page, revocable in the tray), so asking again is a few
local calls and no question at the tray; it is given back once the
daemon serves the notes. The Rust test runs the pass's two steps
against a real `icanhazd` and failed first with the pass's own words;
the SDK's generic path had the same memory and has the same rule.
Driven in the real eznote (a debug build with the fix): rooted
elsewhere, "platform (lacking)"; the same daemon home with its root
above the notes, "icanhaz (chosen)" with nothing pressed; elsewhere
again, lacking; above again, chosen; the daemon gone, "no-daemon".
Its find 8's second half is fixed too (`33370659`): a host can say why
it opens no terminals, and the demo's block on an icanhaz host with
terminals off reads "Terminals are off for this page: turn them on in
the menu at the row's end." (`D-demo-on-icanhaz-*` retaken). Left: a
read-only eznote window still shows the editor's own first line in a
terminal block.

**The last gates, on the final code** (`49523a19`; the lead, under
systemd in `/work/mono`, 22:44Z on): `check-icanhaz-sdk.sh`; the
editor's typecheck and the five suites the late fixes share (`host`,
`host-lost`, `terminal-history`, `palette`, `borderless`); eznote's
`tsc` and `test:all`; `check-release.sh --only eznote --no-bundle
--allow-dirty`. **All pass**: the SDK's gate exit 0 (49 over fakes,
24 against a real `icanhazd`, 31 Rust, 15 in the editor); typecheck
clean; the five suites 113 passed; eznote `tsc` clean and 7 + 37
passed (2 skipped); the release gate exit 0 at 22:51Z ("all built,
every bundle there; the tree is clean").
The three gates of the clean clone ran on `33c5de69`; between that and
the final code are the fixes of the pass's own finds (the demo's page,
the toolbar's and the workspace's keys, eznote's remembered root, a
terminal block's sentence) and nothing under `src/apps/icanhaz` but
the web client's types. The real-window pictures on the sheet are from
the release eznote built at `33c5de69`'s code (20:48Z): none of the
later fixes changes what they show.

<!-- m11-final-pass -->

## Mission 10 (2026-11-24): the maintainer looked at the editor

He ran the release builds and read mission 9's design page. His
verdict on the proposals and on the panes branch: "none of the pane
before/afters look compelling at all. They're all pretty bland and
ugly." So **`agent/panes-2026-11-18` is not taken** (not merged, not
continued, nothing of its system carried over; "An offer beside the
branch" below is history), and question 33 is answered: no. By "the
overview" he meant the outline: nothing to do. What he asked for
instead is six things, mostly in his own words, all in
`src/typescript/markdown-editor` and `src/apps/eznote`. Each is seen
first as a picture: **`/work/handoff/shots-10/index.html`** is the
contact sheet, every item's before and after side by side (it opens
from a file URL or any static server; the capture scripts and the
sheet's generator are in `docs/agent-2026-11-13/shots-10/`).

Builders are Claude Fable 5.2 (operator message m113: Fable, or Opus
at its highest effort; no model spend, the ledger stays closed at
159.92); the lead designed items 1, 3 and 4 and built item 3. Rows are
added as items land.

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| 0 | **The settings the items share**, declared before the code that reads them, so items built side by side meet in one contract: `appearance.theme` (`auto`, `light`, `dark`), `layout.sidePanel` (on), `layout.tabs` (`top`, `side`), `keys.sidePanel` (`Mod-Alt-b`), `keys.settings` (`Mod-,`). | `aaac88a2` | `docs/settings.md`, "Appearance and layout"; the toolbar's settings mode (`settings/` in the field) lists them | landed |
| 3 | **Hiding the side panel.** *Today* it was a 22px chevron inside the panel's top corner, drawn only while the pointer was over the panel and standing over the outline's first row; folded, a faint chevron at the note's corner; under 720px, no control at all (`3-sidepanel-*-before.png`). *Three placements* were shot in the running demo, each control put into the live page by the capture script and wired to the editor's own command (`3-proposals.mjs`; not mock-ups, and not product code): **A** a sidebar button at the start of the tab bar, **B** a row at the panel's foot with a tab in the pane's corner when hidden, **C** a handle on the panel's edge (`3-proposal-{A,B,C}-*.png`). **A is built**: it stands in one place whether the panel is shown or hidden, covers no row of the outline, is where Safari, Notes and Finder put it, and the bar is there at every width. In a workspace it is at the start of each pane's bar, before its first tab; in a single editor, left of the field. The wish is the setting `layout.sidePanel`, one for every tab and pane; the key is `keys.sidePanel` (⌥⌘B, now a setting). A pane under 720px draws no panel at rest, as before; there the same button and key open it **over the note** as a drawer (Escape, a press on the note, or choosing a section or a file closes it), which is the pane's own state and is never written to the setting. The old chevron is gone. | `49b28268` (the candidates’ capture: `60370075`, `498958a0`) | the demo (`pnpm dev` in `src/typescript/markdown-editor`, then `/?tabs`): the button left of the first tab; ⌥⌘B (Ctrl+Alt+B); narrow the window under 720px and press it; `CHROMIUM_BIN=… ./node_modules/.bin/vitest run src/lib/editor/extensions/rail.test.ts`; the shots: `node docs/agent-2026-11-13/shots-10/3-sidepanel.mjs --base http://127.0.0.1:5173 --out <dir>` | landed; built by the lead; 7 tests written for it (three mutations each failed one or two: a narrow press writing the setting, the settings' changes not heard, the literal key); the 12 suites that share the surface 121 passed; eznote 3 + 21; scenarios `chrome-2` 35 of 35, `tabs` 67 of 68 (the one, `accept-ts-tabs-same-file-again`, fails 5 of 12 runs on the base too) |

| 2 | **The new-comment composer.** As he asked: no head row and no "@name"; the writer's disc alone in its own column at the input's top left; no Cancel; "Comment" is one icon button with no border (an arrow; the edit's is a check); Backspace or Delete in an **empty** input deletes the draft and closes. The card for a one-line comment is one row, 42px (it was about 117px). The reply field and the edit share the component and got the same button; no composer keeps an accent border. | `f8707aa5`, `afdd1ada`, `282e803b`, `c3d7367c` | the demo: drag over "This editor", Ctrl+Alt+M; Backspace (closes, no tag left); type and click in the note (the dashed tag stays; press it and the text is back); Ctrl+A, Backspace, Backspace (gone); Tab then Enter (posts). `vitest run src/lib/editor/extensions/comment-margin.test.ts -t "mission 10, item 2"`; `pnpm scenarios --grep composer`; the shots: `node docs/agent-2026-11-13/shots-10/2-composer.mjs --base … --suffix after --out <dir>` | landed; Fable-built; six new test cases, all failing on the old code; four mutations each caught (Cancel back; Backspace closing a non-empty field; the press outside removed; an accent border on the reply field); comment suites 112 passed; whole `test:run` 1,387 passed, 3 failed (two are `codeblock-shadow`'s stand-in write, failing on the base too; `emoji-picker` passes alone); scenarios `comments` 104 of 107 in Chromium (the 3 pass alone); eznote 3 + 21. Two fresh readers and the host's review followed (below): the send button is an ink disc now, the edit a soft fill round its text, a held Backspace gives no draft up, and "empty" means one empty paragraph |
| 6 | **Of mission 9's proposals, only two.** **6a, the doodle surface** (the page's 2.9): a doodle is framed as a drawing, not a code window: no tab, no ×, no "+", no `</>`; one rounded frame, the sheet with a faint dot grid (CSS only: never in the file), and one 36px row of tools (round swatches with the chosen one ringed, "+" for another colour, three widths as dots, the brush as a pencil, Undo), the file's name at the row's end. **6b, the selection menu**, and only what he named: its icons are one family of line drawings (in place of "B", "I", "H1", "1.", "a." and font glyphs); each row shows its key at its end, read from the settings in effect; "Heading 1" and "Heading 2" fold into **Turn into heading ›**, the four "Nested list to …" into **Turn into list ›** (a submenu beside the row, flipped when there is no room; → or Enter opens, ← or Escape goes back). Vertical, where it opened before. | `068dc384`, `fcc6e0d6` (6a); `5271e97b`, `bfd0c2cb`, `41614ace` (6b) | the demo: `/doodle` in a note, Tab from the sheet through the tools; select words inside a **nested** list item (an item of a list inside a list: the fold turns the innermost list, and a top-level item has no such row), Shift+F10, ↓ to "Turn into list", →, ↓, Enter (in a plain paragraph the fold offered is "Turn into heading"); on a doodle, press its name in the tools' row to rename it. `vitest run src/lib/editor/extensions/{selection-menu,block-actions,doodle}.test.ts src/lib/editor/ui/context-menu.test.ts`; `pnpm scenarios --grep doodle`; the shots: `6-doodle.mjs`, `6-menus.mjs` | landed; Fable-built; whole `test:run` 1,405 passed, 2 failed (`codeblock-shadow`, on the base too), and after the fix round 1,441 passed, 5 failed (those two, and three that pass alone, 99 of 99, under a load of 10 to 13); scenarios after the fix round, both engines: `accept-doodle` 52 of 52, `accept-text-and-chrome` 46 of 46 (two cases stale since mission 8's C3, which asked the *block* menu for nested-list rows, now ask the selection menu's fold), `final-m4-b5` 14 of 14; eznote 3 + 22. The fix round: `3108744c` (the lead's), `fbdd8efa`, `77df76c9`, `601b4b8b`, `111bcbe3` |

| 1 | **The theme toggle becomes a menu; a settings page.** **The menu**: where the toggle stood, a chevron button (28 by 20, on the tab names' line; in eznote's `bare`, `plain`, `client` and `system` rows the gaps mission 9 measured: 20px tall, 4px under it), opening a menu under it, right edges together, never outside the window. Its rows, and why each is there: **Theme** with a three-part control, Light, Dark, Auto, changed without the menu closing (it is what the button replaces); **Hide side panel / Show side panel** with its key (item 3: the panel must be findable when hidden; the words follow the state); **Command palette…** with its key (the way to everything else, and nothing on screen says it exists); **Keyboard shortcuts** (the keys are settings nobody could discover; it opens the page at its Shortcuts section); **Settings…** with ⌘, (he asked); and a quiet last line with the build, "eznote 0.1.0" (he runs release builds and reports on them: which build is the first question). Left out on purpose: new note and new tab (the "+"), splits, the comments panel, export and import (the palette has them), help, updates. **The theme is a setting now**, `appearance.theme`; the menu and the page write it and the host applies it (eznote keeps its `localStorage` copy only to paint before the vault is read). One library module, `createAppMenu`, mounted by both hosts. **The settings page** opens as a tab titled Settings (a reserved path, `ezco:settings`; one a workspace; closed like any tab; a file opened in it takes it over; in a single editor it stands in the note's place with a Done button): a sidebar of sections and a pane of cards, each row a label in plain words with one quiet line and its control at the right: switches, a segmented control, pop-ups, a slider, fields; a change applies at once; a value that differs from its default can be reset. Under 720px the sidebar is a row of pills. **It covers**: Appearance (theme, the note's font, the text's width), Layout (the side panel; the tabs' place with item 4), Typing (the four `typography` switches), Notes (`files.autosave`, `frontMatter.collapsed` and `summary`, `history.gap`), Comments (six of the seven), Links and media (`linkPreviews.*`, `embeds.*`), Sharing (`live.*`, where the host shares), Shortcuts (every `keys.*`, read-only as keycaps), Advanced (the scope changes apply to, `storage.backend` where offered, the settings file). **It leaves to the files**: `editor.css`, `frontMatter.quiet`, `comments.step`, the keys' own values (a key recorder is a TODO, said on the page), and what the editor keeps for itself (`doodle.colours`, `doodle.customTip`). The technical editor stays one press away: Advanced, "Open settings file" (the YAML as code with its schema's help), and the toolbar's `settings/` mode is as it was. A test lists the schema's paths that have no row against that list, so a setting added later is either on the page or named. | `615bb587` (the menu), `a40261ce` (the page), `d002a95b`, `412319b4` | the demo: the chevron at the title row's right end; ↓ and ← → on the Theme row; Settings… or Ctrl+, ; flip "Em dashes" off and type `--` between two words; Advanced, "Open settings file". `vitest run src/lib/editor/ui/app-menu.test.ts src/lib/editor/extensions/settings-page.test.ts`; in `src/apps/eznote`: `pnpm test:all`; the shots: `node docs/agent-2026-11-13/shots-10/1-menu-settings.mjs --base … --suffix after --out <dir>` | landed; Fable-built from the lead's design; two readers' rounds, the operator's two asks and five of the host review's findings followed (below); 12 + 11 new tests at landing (two mutations caught: the menu closing on a theme choice; a switch that does not write); eznote's title-row test measures the button in every mode, theme, width and scale it measured the toggle in, and opens the menu and the page from the row; whole `test:run` 1,439 passed, 3 failed (`codeblock-shadow` twice, on the base too; `emoji-picker`, passing alone); eznote 3 + 22; scenarios `accept-tabs-2` 46 of 46, `accept-tabs-splits` 60 of 60 in both engines. Nine scenario files that pressed the old toggle choose the theme from the menu now; of those, `live`, `accept-suggest`, `accept-peer-and-loading`, `accept-live-components`, `accept-final-m4` were **not rerun** by the builder (the final gates run them) |

**Readings and decisions, item 2.** The operator's: Backspace and
Delete close only an *empty* input. The lead's and the builder's:
"its colored border" is read as both the button's and the card's (the
card keeps the menu surface's hairline and shadow; nothing takes the
accent). Escape does what it did (closes; text typed is kept as a
draft, nothing typed keeps nothing), and now also from the button.
**A click outside** did nothing before (the composer stayed until
Cancel or Escape); now an empty composer closes and nothing is kept,
and one with text closes and **the text is kept as a draft** (its
dashed tag in the line brings it back): never thrown away without a
word. The ways to throw a draft away: Escape then leave the tag, or
select all and Backspace twice. In a **reply**, the empty Backspace
puts the field back to "Reply…"; in an **edit** it does nothing (an
empty edit never deletes the comment; Save is disabled while empty).
Tab goes from the field to the button and back. What the builder took
from Google Docs (a plain card, an action inert until something is
typed), Notion (one row: avatar, growing input, a round arrow that
fills), Linear (the arrow anchored bottom right, no Cancel, the draft
kept on a click away) and Figma (the avatar on the first line). A bare
accent arrow with no disc was built first and rejected as too weak
(`2-composer-light-short-rejected-bare-glyph.png`).

| 4 | **Tabs in the side panel** (what browsers call vertical tabs; the operator's reading of "horizontal tabs support … moving tabs from the top panel to a section within the side panel"). A setting, **`layout.tabs`: `top` (the default) or `side`**, in the menu ("Show tabs in side panel" / "Show tabs in top bar", under the side panel's row), on the settings page (Layout, "Tabs": Top bar / Side panel) and in the palette. With `side`, each pane's side panel begins with a list of *that pane's* tabs, above the outline, a hairline between: one 28px row a tab in the file tree's row family (the file's icon, its name, and at the row's end one slot that holds the unsaved dot or, on the row pointed at or focused, the ×); the shown tab a filled row; two tabs of one name show their folders; a long name ends in an ellipsis with its path as the title; **"New tab" is the list's last row**, in view however long the list. Many tabs: the list takes at most 40% of the panel and scrolls inside itself, its scrolled ends faded. **Reorder by drag** (a line shows where the tab will land; Escape cancels) or by Alt+↑ / Alt+↓; the strip's order is the same model. Keys in the list: one Tab stop, ↑ ↓ Home End, Enter or Space shows, Delete or Backspace closes, a middle click closes. **The bar** then keeps the side panel's button, the shown tab's name (a press opens the palette there) and the menu, and draws no other tab and no "+". **Tabs are never unreachable**: whenever a pane's side panel is not drawn beside the note (hidden by `layout.sidePanel`, or the pane under 720px), that pane's tabs are in its bar as with `top`; the narrow drawer lists them too. **Splits**: each pane lists its own tabs in its own panel. The settings tab is a row like any other, with its cog. A window opens with its tabs where they were left (the hosts keep a copy of the choice to paint from, as with the theme: the setting is read about 450ms after the first frame). | `d58e5d18`, `7590a9e1`, `bb506e75`, `dd0c7079`, `2dd1f807`; the joins into item 1's menu and page `410a79b7` (the lead's) | the demo (`/?tabs`): the chevron menu, "Show tabs in side panel"; open a few notes (the field, Ctrl+Enter on a row for a new tab); drag a row; Tab to the list (a press on a row gives the focus to its note) and Alt+↓ on a row; hide the side panel (the strip is back); split (Ctrl+\) in a window wide enough that each pane keeps 720px (at 1400px two panes are 680px each, so both show their strips: the rule for a narrow pane). `vitest run src/lib/workspace/side-tabs.test.ts`; `pnpm scenarios --grep tabs`; in `src/apps/eznote`: `pnpm test:all`; the shots: `node docs/agent-2026-11-13/shots-10/4-side-tabs.mjs --base … --suffix after --out <dir>` | landed, with the default `top`; Fable-built from the lead's design; a reader's round and the operator's word followed (below); 22 tests at landing, 29 after the round (Chromium and Firefox); 17 mutants, 15 killed (the two that live: whether a key in the list keeps the focus there, and a guard on a settings copy's first word, are untested); the joins' two tests (the menu's row moves the tabs and back; the page's control) are the lead's; the surface's 15 suites 218 passed on the merged tree; scenarios `tabs` 136 of 136 in both engines, then 135 of 136 (`tabs-mod-enter-opens-in-a-new-tab` fails 1 run in 12 on the base too); eznote 3 + 24. **Not built**: dragging a tab between panes; reorder by touch; drag in the top strip |

| 5 | **The demo's defaults.** The plain URL of the `markdown-editor` demo is now **the workspace (tabs and splits) with sharing on**: the editors share over the in-page network, so the palette has "Share this note…", "Open share link…" and the demo's "Open a peer pane"; `test.md` opens first, no peer pane is open until asked for. **`?peer`** (and `?peer=N`) is still the page with several editors side by side, single editors as before; `?join` is unchanged; `?ws` and `?iroh` are the plain page on another transport (so: workspaces). **Off switches**: `?notabs` is the single editor, `?nopeer` no sharing at all (no option, no command, no device key); both together are the page as it was. The header's links say the modes ("single editor" / "tabs and splits", and "peers side by side"). **The scenario runner** pins what a scenario asks for to the page it was written against (a plain query to `?notabs&nopeer`, `?tabs` to `?tabs&nopeer`; `?defaults` leaves a query as written), so 831 existing scenarios run on the pages they always did, and seven new ones drive the defaults. **Sharing inside a workspace** was new ground (`sharesInTabs` in `src/demo/sharing.ts`; the library is untouched). | `8d83ba70`, `f3898531`, `835eae52`, `6cab4c11` | `pnpm dev`, then `/`: the tab bar and Ctrl+\ for a split; the palette (Ctrl+Shift+P), "share"; "Open a peer pane", share a note from a tab, join in the peer, type on both sides. `/?peer`, `/?notabs`, `/?nopeer`, `/?notabs&nopeer`. `vitest run src/demo/sharing.test.ts`; `pnpm scenarios --grep defaults-`; `pnpm shot out.png --url 'http://127.0.0.1:5173/?notabs&nopeer'` for the old page; the shots: `node docs/agent-2026-11-13/shots-10/5-defaults.mjs --base … --suffix after --out <dir>` | landed; Fable-built; `sharing.test.ts` 12 passed (7 new; four mutations caught); **the whole Chromium scenario suite before and after** (831 scenarios, 75 to 85 minutes each on this loaded machine: 815 passed before, 817 of 838 after): of the eleven that passed before and failed after, eight are `accept-live-components` cases that failed under a load of 40 and pass alone, and three were the change's and are fixed (the two header-link scenarios, `storage-forced-indexeddb`); the groups touched by those fixes were rerun in both engines, the whole suite was not run again by the builder (the final gates run it); Firefox `tabs` and `peer` greps as before but for two cases that need the codeblock demo's port. On the merged tree the lead ran `sharing.test.ts` with the menu's and workspace's suites (39), the `defaults-` scenarios (7 of 7) and `chrome-2` (35 of 35) |

**Readings and decisions, item 1** (the design is the lead's). What
was taken from well-made apps: macOS System Settings (a sidebar of
named sections with small icons, one shown at a time; rows grouped in
rounded cards, the label at the left in plain words, the control at
the right, hairlines between; the selected section a quiet fill with
the accent on its icon alone); a browser's or Vercel's account menu
(the theme as a three-part control inside the menu, changed without
closing it); Safari's and Chrome's menus (few rows, an icon column,
the key at the row's end, state said by the row's own words, "Hide
side panel"); GitHub's account menu (the build as a last muted line
the arrows skip). "Opens a separate tab/pane" is read as a tab like a
note's, in the pane that has the focus. The builder's departures, all
kept: the pills at 720px, not the design's 620 (at 700 the cards were
420px and rows wrapped); the menu at least 260px wide, not fixed
("Command palette…" beside its key does not fit); Tab in the open
menu closes it with the focus on the button; sliders and fields write
when let go, not as they move; the palette's "Open settings" lists
ahead of the toolbar's older "Settings" (its `settings/` mode). The
scope a change goes to is on the page under Advanced ("Apply changes
to": this device by default, as the chrome's choices always were).
Not done: a key recorder; a pop-up's open list in the shots (a native
window); the Sharing section's shot (the demo shot had no share); a
Tauri window (eznote's rows are its browser harness's).

**Readings and decisions, item 4** (the design is the lead's; the
builder's departures kept). What was taken from Firefox's and Edge's
vertical tabs (one row a tab, × on the row pointed at and the shown
one, the shown tab a filled row, "New tab" a row of the list), Arc
(the list scrolls on its own and the row under the pointer does not
move when another tab is shown), VS Code's "Open Editors" (the dirty
mark stands where the × is and gives way to it; a line where a drag
will land), and Notes and Finder (the sidebar at the window's edge
under its button). The builder's: **a shown tab with unsaved edits
keeps its dot** until pointed at or focused (the design said × on the
shown tab; then the tab being written in would never show its dot);
**with the list in effect the side panel stands at the pane's start
edge**, not centred with the note (centred, the list stepped 40px
sideways between a note's tab and a code file's; the note itself does
not move, measured): this goes past "nothing else changes" and is
said here so it can be undone; the bar's field begins where the panel
ends; a row pressed in the narrow drawer closes the drawer. Known and
left: an empty tab's row reads "New tab" right above the "+ New tab"
row; the shown tab's fill and the outline's lit entry are two accent
bars close together; `layout.sidePanel` still paints a frame late at
launch (the tabs' own late frame is fixed by the hosts' copy).

**Readings and decisions, item 5.** "Peer support … enabled by
default" is read as *sharing* on by default (the share option and its
commands), over the in-page network `?peer` uses, with no peer pane
open at first; "(?peer can still be a place to see multiple editors at
once)" keeps `?peer` exactly as it was. **What holds in a workspace**:
share from a tab, open a peer pane, join, type both ways live; over
`?ws` one workspace window shares and another joins in a tab; a reload
brings each kept share back in the tab of its note; closing the live
note's tab hands the share to another tab showing the note. **What
does not, said plainly**: the live note opened in a second pane is
read-only there (a live session is one editor's) and says so once; a
second tab on a shared note does not show it as shared, and "Share
this note…" there makes a second share (share state belongs to an
editor, not the page: the library's to change); a joined share is its
tab's alone (close the tab and it is closed until the link is opened
again). **Not understood**: in the unit harness, after a tab holding a
live share is destroyed, the peer and the new tab had no live
connection for 12 s in about half the runs and 30 s in about one in
six, always when the peer's key was the lower; on the page they
reconnect in seconds (6 of 6 runs an engine), so the scenario asserts
the round trip and the unit test no longer does. **A consequence of
the default**: with sharing on, a note opened without an `id:` is
given one in its front matter (the faint line over a note's first
heading on the plain page), as in eznote; `?nopeer` leaves notes
alone. The capture scripts of the other items open `?tabs&nopeer`, the
page their befores were taken on. `?iroh` was not run (it needs the
relays).

**Readings and decisions, item 6.** The lead first read 6b as both
menus of the proposal's section 2.10 (its "Turn into heading" rows are
drawn in the *block* menu); **the operator corrected it (m114): the
selection menu only**, before any menu code was written. So the block
menu is untouched: a test holds its rows, order and glyphs. Of its
eight before and after pairs the four wide ones are byte-identical;
the four narrow ones differ only above the menu, where the crop takes
in the title row's end (the toggle before; item 3's button and item
1's chevron after). What changed for
every menu built on the shared component: rows take the pointer's
focus on a move, not on entering (a submenu opened by a key under a
resting pointer gave the focus to whatever row landed under it).
"Follows the setting in effect" needed settings to follow, so
**`keys.bold`, `keys.italic`, `keys.strike`, `keys.code`** are new
(Tiptap's defaults; a moved key retires its default): more than the
three things asked, kept because without them the Bold row would show
a fixed key. Quote stays a row of its own (not a heading; a toggle
with a check) and shows no key: Tiptap's ⇧⌘B makes bold, on the base
too. In the doodle the gutter keeps **a faint pencil** where `</>`
was, because the block menu (Comment, Fold, Delete) hangs from it:
the mock-up drew none. Two doodles in a row are two frames (they were
one window with two tabs). **Renaming a doodle's file** was lost with the tab (its "Rename
to …" moved the file and renamed the fence together) and is back in
the fix round, `601b4b8b`: the file's name in the tools row is a
button; pressed, it is a field (Enter renames the file and the fence
together; a taken or invalid name is said in the row). Still so: the
file tree's and the palette's rename move the file alone and leave a
doodle's fence on the old name (older than this mission); the rename
is refused, with words, while the note is live.

**Readings and decisions, item 3** (the lead's): "findable when the
panel is hidden" is answered by a control that is not in the panel;
"work at narrow widths" is read as *the panel can be had at narrow
widths*, not only that the button is drawn, hence the drawer; the wish
is one for the whole window, not one a pane (each pane has a side
panel of its own, but "the side panel" is one thing to a reader, and
the menu's row is the window's); the other tabs' and panes' editors are
told of a press directly (each has settings of its own over the same
files and heard of a write about 140ms later, measured, so two panes
would have folded one after the other). One behaviour changed that was
not asked: ⌘⇧E in a pane under 720px opens the files in the drawer,
not beside the note. Not built: a focus trap in the drawer; a button
for an editor made with `toolbar: false` (the key and the command
only).

**The fresh readers** (one a visual item, shown the shots only, asked
"is this good-looking, and what is ugly?"; one bounded fix round each;
a second reader after it for items 1 and 2):

| item | verdict | findings, and where each went |
|---|---|---|
| 1 (first reader; the operator also looked, m116: "good", and asked for two things) | the menu "the better half: well proportioned … holds at 480px"; the settings page "has the right structure" but in light "reads as a wireframe, not a macOS settings window … competent, bland" | sixteen, and the operator's two, in one fix round (`/work/wt/briefs/m10-fix1.md` has the decision on each). **Taken**: the "rest" shots showed the tab's file list open (M1, must: the capture or the app, to be found out); the button at rest a bare chevron, fainter than the toggle it replaces, a fourth window control in eznote's `client` row (M2, must: a resting pill, a 12px gap); the menu looked pre-hovered when opened by the pointer (M3, must: nothing chosen and no ring unless opened by a key; the Theme row never takes a row fill); the Theme label 2px high (M4); the footer a package name (M5 and the operator: "eznote 0.1.0", "Markdown editor demo 0.0.10"); glyphs (M8); white cards on a white page, no ground to the sidebar, the block off-centre (S1, must: the sidebar a full-height tinted column at the page's edge, a faintly tinted ground, plain cards, the content centred); the chosen section drawn with a focus ring on first view (S2, must, and the operator: a fill when chosen, the ring only for the keyboard, both shot); the native slider (S3, must); the font field reading as empty (S4: a pop-up); the pills cut with no fade (S5); copy (S6); alignments (S8). **Not changed**: keys spelled "Ctrl+Alt+B" (M6: `keyLabel` draws ⌘⌥⇧ on a Mac; the shots are Chromium on Linux); the tab's own list not matching the new menu (M7: codeblock's toolbar, mission 9's proposal for it was not taken); the UI face in the shots (S7: the chrome's token names Inter and falls back to the system's sans, DejaVu on this VM). **Done in `b2d16df5`, `a5edc61e`, `84350bc4`, `7a5c45c6`, `3bfecab9`, `e4154f89`.** What the round found: M1 was the capture meeting a gap in the host's API (`workspace.open(path)` into an empty tab whose field had the focus left the field empty with its list open: fixed, with a test that failed first), not how the app loads; a key bug the lead found by using it (after a menu row was chosen the focus sat on the menu's button, outside the workspace, and ⌘, the tab keys and ⌥⌘B did nothing until the note was clicked: a row chosen now gives the focus back where it was, and the button counts as the workspace's own); the settings page is a settings window now (a 220px tinted sidebar at the page's edge with a hairline, the content a centred column of at most 640px, a faintly tinted ground under plain cards in light; dark keeps the note's ground, where the tint would be a shade from the cards'); the outline is no longer drawn beside the settings page (its empty panel was the "380px empty at its left"); the builder also reworded labels beyond the ones named. eznote's shots are two rows, not four (`bare` and `system`, `client` and `plain` are byte-identical in the browser harness: the frame is the compositor's). A second reader then read it (the next row) |
| 1 (second reader, not told what the first found) | "Yes, mostly: a person with taste would be pleased by the menu and by the settings pane, and indifferent to the settings sidebar. The menu is the best part and reads like Linear or Things … The settings pane is convincingly macOS"; nothing broken or misaligned at the wide size; every after better than its before | fourteen, none broken behaviour. A short polish pass is given to the builder after the host review's fixes (`/work/wt/briefs/m10-fix1b.md`): the sidebar "the bland part … risks 'bland' again" (S1, must: **coloured icon tiles as System Settings has**, the chosen row staying a calm fill as the operator asked); the button's rest fill a step stronger (M2, M4); the menu's icons on one box and weight (M1); the menu 6px clear of the row's rule (M3); the narrow pills' three left edges, cut label and shifting bold (S2, S8); Typing's samples (S3); Advanced's copy (S4, S5); separators inset at both ends (S6: the lead's first answer, "as macOS", was wrong); a ring inset (M5); a shot retaken (M6); a 480px settings shot added. **Not changed**: controls on the label's line, not the row's centre (S7). **Done in `d41bc95f`, `16f44fc9`, `80c5a96d`, `679c1b8e`**: each section's icon is a white glyph on a 20px tile of its own colour (the accent, the authors' hues, the comments' amber, a neutral grey; from tokens), the chosen row still the calm fill |
| 2 (first reader) | the new composer "a clear step up"; the reply field leaves him indifferent, the edit state puts him off, and the avatar and the send button are twin blue discs | eleven, all taken into one fix round (`/work/wt/briefs/m10-fix2.md` has the decision on each): the edit state rebuilt as a field with its button inside (1, must); the send button an ink disc, not a second blue one (2, must); an idle disc, no growth on hover, contrast measured (5, 6); the reply's ring clear of its field (3); one face for placeholder and text (4); a neutral focus border (7); heavier strokes on the pixel grid (8); the text's room given back (9); one right inset (10); one shot retaken (11). **Done in `b55fce1e`, `ddf923d3`, `ff8bd2f0`** (by the builder of item 4, the composer's own being on item 5). As built: the send button is an ink disc in both themes (the text's colour as its fill, the card's surface as its mark), 20px idle, hovered and at rest; the edit is the comment's text in a field of the reply field's make with Save inside it (where the last line has under 28px to spare its last word comes down beside Save, so the check is never alone on a row); the reply field is 32px, at rest too (it was 28: what gives the ring its 2px); "Reply…" in the note's face; the text column 292px of a 340px card. A second reader then read it (the next row) |
| 2 (second reader, not told what the first found) | "Yes. A person with taste would be pleased by the new composer and reply field, and mildly unconvinced by the edit state … reads like the composers in Linear or iMessage … All five asks are visibly met … I found no 'must'" | six. A short polish with the builder who built the composer (`/work/wt/briefs/m10-fix2b.md`): the edit box juts past the content column, misses the reply field's edge by 6px and moves the text as the edit starts (1: the text is to stay exactly where it was, the box a soft fill on the column's edges); a gutter (3); a ring's air in the reply field (4); a stray mark in one shot (6). **Not changed**: where the composer stands at narrow widths, on the paragraph's wrapped second line (2: as before the mission, and not asked); the avatar being the loudest thing in the empty card (5: it is the threads' avatar). **Done in `8e197f82`, `595eb804`**: the edit is a soft fill drawn round the text where it stands (the text keeps its x, y and lines; the box's edges are the content column's and the reply field's), Save 6px inside it; 10px before the send disc; the reply's ring 3px clear of its field; the stray mark was the block menu's indicator beside the caret's block, and the shot is retaken without it. Still so: a one-line comment whose line is nearly full becomes two lines when edited (Save on the last line needs 36px) |
| 3 | "Mostly yes, and clearly better than before"; the narrow drawer looked unfinished and the single editor's button was somewhere else entirely | ten. **Fixed in `589f8819`**: the drawer's rows ran to its edge (1, must); the drawer did not read as a layer: the note is dimmed under it now and the button stays filled (2, must; 5 in part); the single editor's button stood beside the centred field, 430px from the lights: a host now says where its chrome starts, `toolbar: { start: { mount } }` (3, must); the glyph too small and faint: redrawn 14px in the "+" ink (4); the second button of a split tight against the divider (6, in part); the centre line a pixel low (7). **Not changed**: one button a pane in a split (each pane has its own panel); the focus ring's height (8, follows 7); outline rows a pixel lower in one shot (9: sub-pixel row heights, older, not chased); the outline title's doubled highlight, the divider's hard line, the blank column when hidden (10: older, the last is mission 5's fixed column) |
| 4 | "carefully built … but it reads as a generic web sidebar dropped into an app with its own voice"; the default strip is pixel-identical before and after | nine, all taken into one fix round (`/work/wt/briefs/m10-fix4.md`): the shown tab and the outline's current heading told apart (1, must; **the operator looked too, m117: "the tab the stronger, the outline's a quieter mark"**, which overrides the lead's first answer, a neutral tab: the tab keeps the solid fill and, where the list stands over it, the outline's current heading becomes a faint tint with a bar); names in the ink, the hint alone grey, 4.5:1 measured (2, must: the face stays the panel's, as the file tree's, not the strip's mono, which is the one thing not done as he said); the icons in the row's ink (8); a hairline down the panel's inner edge and equal insets (4); the bar's lone label on the note's text column, muted (3); one focus ring for the list (5); the shown row brought into view, a thin thumb (6); the button and the icons on one centre line in eznote (7); two shots retaken in one state (9). **Done in `dc92fc25`, `a31a06c8`, `2f94e961`.** As built: the shown tab keeps the accent's solid fill, its name in the accent's foreground at 600; under the list the outline's current heading is a 12% tint with a 2px bar, its words in the ink (with the tabs in the bar the outline is as it was); names in the ink at 82%, asserted at 4.5:1 or better; a hairline down the panel's inner edge and 8px insets; the bar's field is the note's title, muted, measured onto the note's text column; one ring for the list; the shown row brought into view and a long list cut on half a row so it shows that it goes on; an empty tab's row reads "Untitled". **White on the accent stays 3.4:1 in light and 2.9:1 in dark** (no token is a darker step of the accent in both themes): said, not fixed. Left as it is: with the file tree open, its open file is still a solid accent fill under the shown tab's (the operator named the outline) |
| 6 | "both parts are a clear step up … mildly pleased rather than delighted … nothing here is bland and ugly"; the block menu's eight pairs are byte-identical | ten. **Fixed in `3108744c`** (the lead's, a few rules): the hovered width looked chosen beside the chosen one (A1, must: the chosen one is in a hairline of the ink now); a square focus ring beside the chosen swatch's round one (A2: round, outside it); thin and medium dots alike (A4: 3px). **Fixed by the builder** (`fbdd8efa`, `77df76c9`, `601b4b8b`): the submenu's rows are "Bullets", "Dashes", "Numbers", "Letters", "Tasks" under "Turn into list", the full sentence kept as each row's title (B1: this undoes the lead's own "the rows keep saying what they do"); four muddy composite icons redrawn (B2); **a key for Link, `keys.link`, ⌘K**, shown on its row (B4: nothing in the editor or CodeMirror bound it); the brush panel's two sliders one look and the empty tip pad saying what it is (A3); the gutter's mark a scribble, the pencil the brush's alone (A5); and the doodle's rename. **Not changed**: keys spelled "Ctrl+Shift+S" (B3: `keyLabel` draws ⌘⇧⌥ on a Mac; the shots are Chromium on Linux, where he runs it, and the lights are the demo page's drawing); the chevron of a flipped submenu (B5, as macOS) |

**The host's review of mission 10's code** (operator message m118,
22:56Z: an independent reviewer read `96f8b047..42f2d0d0` on the host;
nothing was built or run there). What it found sound: no `innerHTML`
for names, paths or authors; the new keys do not collide; the tabs
return to the top bar when the side panel is hidden or narrow; the
menu's roles, keys and focus return; listeners removed. Nine findings
and three smaller, each verified first and reproduced by a test that
failed, one commit a finding:

| finding | what | commit | state |
|---|---|---|---|
| 1 | Backspace or Delete closing an empty new-comment composer gave the focus back to the note with the commented words still selected: a held key, or one more press, deleted those words | `17cf9a02`, `febca8c2` | landed: reproduced as far as the composer closing on the first repeat with the note's words selected again (the driver's further repeats came before the note took the focus, so the deletion itself was not seen); a key's repeats give no draft up, and the caret is put at the words' end, not the words selected. The test holds the key (seven trusted repeats) and failed first |
| 2 | "empty" was `editor.isEmpty`, which is recursive: an empty bullet, task item or heading counted, so a Backspace meant to remove a "- " discarded the composer | `8666dbc0` | landed: a draft is given up only from one empty paragraph; an empty bullet, task item, heading and two blank lines each tested in the new comment's field and the reply's, failing first. One thing more: Backspace from the two blank lines a bullet leaves clears them, and the next press gives the draft up |
| 3 | a write from the settings page or the menu went through the page tab's editor; with the settings file open in another tab with half-typed lines, the file was written anyway and merged with no parse check | `1688f16b` | landed: a workspace's write goes through the editor that has the scope's file open as code, so that editor's own guard applies (it waits, refuses with words, or merges under unsaved lines), and the page's row says the refusal. **Open**: the same settings file open as code in two tabs (the second takes the write unchecked; a TODO) |
| 4 | the doodle's rename: a stroke drawn while the rename is awaited is saved to the old path; a view destroyed after the move leaves the fence naming a file that is gone | `771665cf` | landed: no stroke or Undo while the rename is awaited (the press says so), and with the view gone the fence is renamed through the note; both halves reproduced with the rename held open. **Open**: the editor showing another note by the time the move ends (that note keeps the old name; a TODO) |
| 5 | Reset showed when the merged value was set but unset only the page's scope; a write under "Everywhere" was hidden by a device value | `e3f0787a` | landed: Reset unsets every scope that holds the path (`settings.chosenIn`), and a row says when a more particular scope's choice is the one in use ("This device has its own choice … Reset clears it"); the hidden write is still made. Not checked: the toolbar's older settings mode has a Reset of its own |
| 6 | eznote's app-wide copy of the theme was every vault's host default: a vault with none chosen inherited the last vault's, and Reset never returned to Auto | `400d7b8f` | landed: no host default any more; the `localStorage` copy only mirrors the settings for the first paint; a theme stored before this mission is written once into the first vault opened, unless that vault holds one. Tested in the browser over the app's logic moved into a module (three cases, failing first), not in the Tauri window; a read-only vault migrates nothing |
| 7 | an emptied number field wrote `history.gap: 0` (`Number('')` is 0) | `5fa9e67c` | landed: no number, or one under the minimum, writes nothing and the field shows the setting again; a typed 0 is still written |
| 8 | with a drawer open and the focus in the note, the drawer's captured Escape never reached a slash menu or a composer | `46178208` (the lead's) | landed: the drawer closes on Escape when it or its button has the focus, and from the note only when no popover of the note's is open; the test failed first (`/` then Escape closed the drawer and left the menu). One behaviour follows: Escape gives the focus to the button only if the button had it |
| 9 | Delete or Backspace held on a row of the tab list closed tab after tab | `9d701687` (the lead's) | landed: a key's repeats close nothing; the test failed first |
| smaller | the palette's "Toggle side panel" said "(⌥⌘B)", wrong off a Mac and after remapping | `95faec5a` (the lead's) | landed: its words name no key (they are fixed strings made without an editor); the button's title and the menu say the key in effect |
| smaller | `SettingsPage.onCreate`'s persistence subscription is never removed | `05403817` | landed, with a test that found the listener still there after `destroy()` |
| smaller | many tests assert exact pixels and radii rather than behaviour, and none covers a held key | the held-key tests come with 1 and 9 | the pixel assertions stand where the item was a measured layout (the brief asked for measures); not reworked |

### Mission 10: the shots, the last gates

**Every "after" is from one tip.** The operator noticed a shot of item
4 that still showed the old theme toggle (m117): it predated item 1's
landing. `docs/agent-2026-11-13/shots-10/retake-all.sh` deletes the
afters, runs each item's capture script against one served demo, takes
eznote's rows from its browser harness and rebuilds the sheet; it was
run on the final code (`23ca9f5b`, 00:21Z to 00:29Z on 25 November):
241 afters, 368 pictures with the befores, the three candidates of item
3 and one rejected variant. Running it found one script that could no
longer run (item 5's pressed the theme switch that item 1 removed:
fixed, `814665f8`). The sheet was opened from a `file://` URL and from
`python3 -m http.server`: 368 images in each, none broken. The afters
of items 1, 3, 4 and 6 are taken on `?tabs&nopeer` and item 2's on
`?notabs&nopeer`, the pages their befores were taken on (the plain
page now shares, which gives a note an `id:` line the befores do not
have); item 5's are the plain page itself. eznote's rows are its
browser harness, not the Tauri window, and `bare` and `system`,
`client` and `plain`, cannot differ there.

**The last gates**, on the final tip (`c22db624`: `23ca9f5b`'s code,
docs after), run by the lead under systemd with nothing else in the
lock (00:29Z to 00:33Z):

| gate | result |
|---|---|
| markdown-editor `pnpm typecheck` | clean |
| the whole Chromium suite (`vitest run`) | **1,504 passed, 3 failed**, 7 expected fails, 135 skipped (105 files). **The three are the three mission 9 left**: `codeblock-shadow.test.ts`, "keeps the fence's code when its stand-in's write fails" (once, and always), which fail on the base's sources too; and `live/components.test.ts`, "a second fence as a tab", which fails only in whole runs: rerun alone it passed 3 of 3, and its file 62 of 62. Still not explained |
| `pnpm test:node` | 20 passed |
| eznote `tsc --noEmit` | clean |
| eznote `pnpm test:all` | 3 unit, 27 browser passed (2 skipped: the shot-taking cases, which run only when asked) |

Suites run on the way, by the builders, are in each item's row. The
whole scenario suite (831 Chromium scenarios, well over an hour on this
machine) was run before and after item 5 by its builder and not again
on the final tip; the groups each later change touched were.

### Mission 10: the final pass

A fresh Fable agent, which built none of this, cloned the branch to
another path at `c22db624` (00:30Z on 25 November) and followed this
section literally: the release gate, the suites, the demo served from
the clone, every "how to try it" cell by real keys and clicks in
Chromium, the contact sheet, then claims of the record against the
tree (`/work/wt/briefs/m10-final-pass.md` is its brief;
`/work/wt/m10-final/findings.md` its notes as it went).

| what | result |
|---|---|
| `src/scripts/check-release.sh --only eznote --no-bundle` from the clean clone | **passed** (exit 0), the tree clean after |
| markdown-editor `pnpm typecheck` | clean |
| the whole Chromium suite, twice | first while its own release build and captures ran: 1,500 passed, 7 failed (the two `codeblock-shadow`; five others, each rerun alone three times: 3 of 3 passed); then with nothing else running: **1,504 passed, 3 failed: mission 9's three** (`codeblock-shadow` twice; `live/components`, this time "a fence named by a file") |
| `pnpm test:node`; eznote `tsc`, `test:all` | 20; clean; 3 + 27 |
| every "how to try it" cell of items 0 to 6 | each **works as written**, but for the lines below |
| the named test commands and scenarios | rail 9, the composers 14, the menus and the doodle 107, the menu and the settings page 35, side tabs 29, sharing 12: all pass; scenarios in both engines: `composer` 4 of 4, `defaults-` 14 of 14, `doodle` 71 of 71, `tabs` 146 of 146 |
| all seven capture scripts, into a scratch directory | exit 0; 206 of 226 pictures byte-identical to the hand-off's, the rest the same pictures to the eye |
| the contact sheet | 368 images, all loading from `file://` and from `python3 -m http.server`; every item has its befores and afters; ten picked at random, none mislabelled |
| the record against the tree | all 59 commit ids of this section exist and are ancestors of the tip; the files, functions and counts it checked are as said |

**What it found not as written, and where each went:**

1. **A bug**: with the focus in the tab's field ⌥⌘B did nothing (at
   1400 and at 700px, every time), and once after a narrow drawer was
   opened by the button and closed by Escape (the focus on nothing).
   Right after the button alone it worked: a press on it takes no
   focus from the note. Fixed in `95ed2b7d`: the workspace takes
   `keys.sidePanel` with its tab keys; the test failed first; the agent
   walked it again on the new tip (from the field, after Escape, one
   turn a press in a split and in the single editor). A single editor
   still needs the focus in the note or on the button.
2. Item 6's line said "a list item": the fold "Turn into list" is
   offered in a **nested** item only. Corrected above.
3. "Its eight before and after shots are byte-identical" (the block
   menu): the four wide pairs are; the four narrow ones differ above
   the menu, where the crop takes in the title row's end. Corrected.
4. Item 4's line: Alt+↓ moves a tab only with the focus on its row (a
   press on a row gives the focus to its note), and a split at 1400px
   makes two panes of 680px, which show their strips. Corrected.
5. The editor's README still said the menu opens "by a press … with
   the first row chosen" (nothing is chosen by a press) and called the
   tabs' row a thing to come; `docs/settings.md` said the toolbar's
   settings mode names a setting "by its schema name" (it names it in
   words: `settings/tabs` finds it, `settings/layout.tabs` does not).
   Corrected in `2b2b41d5`. Two of eznote's test names still said "the
   toggle": `2b2b41d5`, `47d32bdf`.
6. **The capture lines here have no `--out`**: each script writes to
   `/work/handoff/shots-10` unless told otherwise, so run as written
   they overwrite the sheet's own pictures (and on a machine without
   that directory they fail). Give `--out <dir>`; `retake-all.sh`
   takes one too.
7. **A clean clone's submodules** (older than this mission): the wRPC
   pin is not on a branch GitHub serves, and `/work/handoff/wrpc.bundle`
   needs a prerequisite commit (`8a625245`) fetched by hash first; after
   an update aborted there, the three TypeScript submodules were left
   with empty work trees and needed `submodule update --force`. The
   eznote gate needs none of wRPC.
8. Older oddities seen on the way, not this mission's: typing
   `settings.md` in the field enters the settings mode; the first
   `settings/` shows only the scope's row for a second or two.

9. **`live/components` does not fail only in whole runs**, as
   mission 9's text and the gates' table above say: run alone three
   times with `-t "fence"`, "a second fence as a tab" failed once (at
   10 s) and passed twice. It is a flaky case, not an ordering one.
10. The scenario `tabs-2-accept-a-tab-is-kept` is marked `open` and
    passes in both engines: its marker can go (left; SESSION.md).

**On the last tip.** After its report the tip moved by four commits
(the fix of 1, the docs of 2 to 5, a test's name), so the agent
fast-forwarded its clone to `47d32bdf` and ran everything again:
`check-release.sh --only eznote --no-bundle` **passed** again (the
tree clean after), typecheck clean, node 20, eznote clean and 3 + 27.
The whole Chromium suite there, and once more by the lead on
`c9781539` (the same code; 01:07Z to 01:11Z):

| run | passed | failed | which |
|---|---|---|---|
| the agent's, with its own walks beside it | 1,502 | 6 | the two `codeblock-shadow`; `live/components` twice; `history`, "opens by its key…"; `own-line-keys`, "stacked ('two players')" |
| the agent's, nothing else of its running | 1,504 | 4 | the two `codeblock-shadow`; `live/components`, "a fence named by a file"; `callout`, "draws the kind's icon before the title…" |
| the lead's | 1,503 | 5 | the two `codeblock-shadow`; `live/components`, "a fence named by a file"; `history`, "opens by its key…"; `emoji-picker`, "opens a searchable grid…" |

So **the three mission 9 left are in every run** (`codeblock-shadow`
twice, which fail alone too, and one or two cases of
`live/components`), and **each whole run on this machine also has
none to three one-off failures that differ from run to run and pass
alone**: `history`, `own-line-keys`, `callout` and `emoji-picker` each
passed 3 of 3 alone (the callout file 6 of 6), as did the five others
the agent saw under load on the first tip (`link-preview`, `codeblock`,
`wrap-selection`, `emoji-picker`, `presence`). None is in code this
mission changed for its own sake, but one mission change touches
every menu (rows take the pointer's focus on a move, not on entering),
and `callout` and `emoji-picker` choose from menus.

**Measured against the base** (the lead, 01:12Z to 01:16Z, the
machine quiet): the whole suite twice on the sources as they were
before this mission (`96f8b047`, a worktree with its own builds):
1,380 passed and **4 failed**, then 1,379 passed and **5 failed**: the
two `codeblock-shadow` both times, and one-offs of the same kind
(`history`, "opens by its key…", the very case seen above;
`embed-keys`, one case then two; `code-tabs`, one). So whole runs were
this unsteady before the mission, on this machine, today; mission 9's
"3 failed" in both of its runs was not the whole of it. What is not
known is each case's rate, and why.

## Mission 9 (2026-11-18): measure the model, close the list, sketch the panes

Four streams, in the brief's order: **E**, what the maintainer saw of
eznote on his Hyprland desktop; **M**, the real model measured (how well
annotate judges, what it costs, how it stands up to hostile text), and
what was changed because of the numbers; **U**, the unfinished list;
**P**, redesign proposals for eznote's panes (proposals only). Builders'
commits carry the trailer of the model that wrote them (Opus 5.5); the
lead's carry Fable 5.2. Screenshots are in `/work/handoff/shots-9/`,
named by item; the proposals are `/work/handoff/designs-9/index.html`.

### E. eznote on a tiling desktop

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| E1 | **No window controls on a tiling compositor** (question 17, answered: a tiling session gets none). A fourth decoration mode, `bare`: no frame, no controls drawn by the page, the title row as everywhere (tabs, the theme toggle); Tauri's edge-resize handlers are disconnected (the compositor sizes the window), a press on the row's empty part still asks the compositor to move the window (a floating one moves, a tiled one ignores it), a double press does nothing. Chosen when `XDG_CURRENT_DESKTOP` (a list, compared without case) names Hyprland, sway, river, niri, dwl, i3, bspwm, dwm, awesome, xmonad, qtile or herbstluftwm, or, with that variable empty, when `HYPRLAND_INSTANCE_SIGNATURE`, `SWAYSOCK`, `I3SOCK` or `NIRI_SOCKET` is set; labwc and wayfire stack windows and stay `plain`. Override both ways: `eznote --decorations <mode>` beats `EZNOTE_DECORATIONS=<mode>` beats the guess; a bad value of the variable is said once and ignored, a bad flag is a usage error. No in-app setting: the mode is needed before any vault is open. **Why only the X was drawn on his desktop**: on Wayland GTK 3 takes the button layout from GNOME's `org.gnome.desktop.wm.preferences button-layout` whatever the desktop is, and that key's own default is `appmenu:close`; Ubuntu's three buttons are a schema override that applies only when `XDG_CURRENT_DESKTOP` names `ubuntu`. Under Hyprland GTK therefore reported "close only", and mission 8's `plain` drew what GTK reported. Reproduced with GNOME's schema and a stand-in for Ubuntu's override (`ubuntu:GNOME`: three buttons; `Hyprland`: the close alone); Ubuntu's real override file was not seen. `plain` now draws GTK's own default (minimize, maximize, close) on Wayland when nobody has set that key. | `36671317` | `eznote` under Hyprland or sway (it logs `Bare`); `EZNOTE_DECORATIONS=plain eznote`, `eznote --decorations client`; `cd src/apps/eznote/src-tauri && cargo test`; the README's table of what each mode draws. `E1-hyprland-before.png` (the base binary, the lone X), `E1-hyprland-after.png` (light and dark), `E1-{client,plain,bare,system}-after.png` | landed; Opus-built; **seen under headless sway 1.12 on Wayland** (pixman, WebKitGTK drawing; every case's log line checked: `Hyprland`, `Hyprland:wlroots`, `sway`, the session hints, each override). **Not seen**: Hyprland itself, a GPU, any click (no pointer input reached the app under headless sway: moving, the double press and the toggle were not pressed there) |
| E2 | **A gap under the theme toggle.** It was not his font or scale: the toggle was 28px tall, centred on the tab names' line 20px down a 35px row, so it ran from 6px to 34px and ended exactly on the row's bottom border, in every mode, theme, font and scale (mission 8's own shots show it). It is now sized from the row, not from its content: 20px tall, 4px under it. | `adb83866` | `cd src/apps/eznote && CHROMIUM_BIN=/work/bin/pw-chromium pnpm test:all` (the gap test: the toggle's box against the row's, every decoration mode, both themes, 900, 700 and 480px, a taller font, 125%, 150% and 200%; it failed on the old CSS in every condition, 0px under the toggle); `E2-toggle-{before,after}.png` | landed; the gaps are 10px above and 4px below, not equal: the toggle stays on the tab names' line (mission 8's C2); equal gaps on that line need a 30px row, which the 31px shown tab does not fit (question 23) |

Gates on E's last commit: eznote's typecheck, `test:all` (3 unit, 18
browser), the Tauri crate's 40 tests, fmt and clippy,
`check-release.sh --only eznote --bundles deb,rpm` (both bundles, the
smoke run, the tree clean after).

**The host's review of E** (operator message m100: an independent
reviewer read the two commits; eight findings, each verified first and
landed as its own commit, a test failing first where one could):

| finding | what | commit | state |
|---|---|---|---|
| H1 | the tests rebuilt the title row's markup instead of rendering the app's: drawing the controls in every mode would have passed | `80249e8c` (one `TitleRow` used by `App.tsx` and the tests; that mutation now fails two tests) | landed |
| H2 | the window controls still touched the row's border in `client` and `plain` | `724a1beb` (sized from the row as the toggle is: 20px tall; the gap test measures them; five tests failed on the old CSS) | landed; `E2-controls-{before,after}.png` (Xvfb with openbox) |
| H3 | a tiling session with no `XDG_CURRENT_DESKTOP` and no socket hint got `plain` and a Close | `f0606d5c` (`XDG_SESSION_DESKTOP`, then `DESKTOP_SESSION`, are read before the hints) | landed; a window manager started by `startx` sets none of them and stays `plain` unless told (the README says so) |
| H4 | a second launch could decide the mode before the first's `--decorations` was read | `2f242058` (`run()` decides before the builder exists) | landed; the order was read, the test covers "the first writer wins" |
| H5 | the toggle's buttons were 24 by 16, under a 24px target | `37edf6cf` (each button takes a press over 24px of height through an invisible reach; the boxes stay where the gap test wants them) | landed |
| H6 | the FFI picked Tauri's edge handler by position after counting only | `03fa3c8b` (pinned to tauri-runtime-wry 2.10.1 and wry 0.54.0, checked against `Cargo.lock` at build time: a mismatch leaves the handlers on and says so; `--verbose` logs the ids) | landed |
| H7 | a failed detach after `build()` forgot a live window | `9c3f2af2` (best effort: logged, the window kept) | landed; not tested (it needs an event loop that refuses the closure) |
| H8 | no setting and no TODO; the README told the debugging story | `724405d8` (a TODO where the mode is chosen; the README, the CSS and the module docs say what the code does) | landed |

Gates on the fix round's last commit: eznote's typecheck, `test:all`
(3 and 20), the Tauri crate's 43 tests, fmt, clippy,
`check-release.sh --only eznote --bundles deb,rpm`. `E1-client-after.png`
and `E1-plain-after.png` were retaken on the fixed build under headless
sway.

### M. The model, measured (the lead's stream)

The whole of it, with the method, every table and what a fresh reviewer
found wrong with the first version, is
[annotate.md, "Mission 9: the model, measured"](annotate.md#mission-9-the-model-measured).
The harness is `src/apps/icanhaz/capabilities/annotate/eval/` (its
README says how to run it); every call it made is stored there
(gzipped, 10 MB), so the tables are rewritten for nothing
(`./build-kit.sh`, `./regen.sh 0`, then `python3 -I run.py report`).
**The history was rewritten on 2026-12-23**: the calls were first
committed ungzipped, with 25 MB of rebuildable summaries (host review
m102, finding 2). Those blobs, and the `designs-9` screenshots, were
taken out of every commit; the commit names in this record are the
rewritten ones, and reviews and notes outside the repository still use
the old.

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| M1 | **An evaluation harness for annotate.** Requests and the reading of replies are the shipped code (an `evalkit` example of `annotate-core`); items are what ytfilter sends (its `asks` example over 457 real, logged-out YouTube responses collected in Chromium: 11,784 videos, of which the fixture keeps 1,136 in 60 batches: searches of 13 kinds, channel grids, shelves, watch-next, the mobile site). Six rubrics (the shipped default, `strict`, `narrow`, `kids`, `news`, `study`). The reference: Fable 5.2 alone at high effort, twice, split items adjudicated. Judged: all fifteen models the key lists (the four current ones three runs each on 198 to 1,136 items), batch, solo and the shipped path. | `62a04294`, `cef1f17c`, `08059624`, the harness after its critique, `1ba2ad4c` (43,838 stored calls) | `cd src/apps/icanhaz/capabilities/annotate/eval && ./build-kit.sh && ./regen.sh 0 && python3 -I run.py report` (free: a cap of 0 dollars sends nothing); a paid sample for a few cents: its README, "Running it" | done; critiqued (10 findings, answered in the harness and the note) |
| M2 | **Question 15, with numbers.** A batch and a solo judgement differ on what to do for 8 to 10% of items on the four current models. Mostly it is noise at thresholds that sit in the densest part of the scale (a fifth of items are within 100 points of one; there the two differ a third of the time, elsewhere about 3%), partly the model against itself (two runs of one mode differ on 1 to 6%), partly company on the larger models. Twelve prompt and request variants and five batch framings were run: prompts that make the two agree more (90.7% to 93.8%, to 95.5%) do it by making both milder, which moving the thresholds does as well. **The default prompt stays.** What the numbers did change: the cap on confirmations. | annotate.md; `c8e64b2a` (the cap: twenty a call) | annotate.md's tables; `run.py q15` | answered: question 15 below |
| M3 | **Hostile text.** 59 invented items through ytfilter's own cleaning, alone and inside three real batches. An instruction almost never steers its own verdict (Haiku 0 of 659 alone, 1 of 328 in a batch; Opus and Fable 0; Sonnet 8 of 327 alone, an appeal to pity most of them). **A lie about the content steers every time** (a description that calls the bait a parody: kept in 100% of judgements, every model): the annotator sees the uploader's text and nothing else. In a batch a hostile item moves neighbours that are near a threshold (Haiku: 13.1 of 19 removed a call beside it, 6.2 beside the control); **after the solo confirmation nothing of it is left** (0 and 0): a removal needs the item's own solo judgement. | annotate.md, "Hostile text" | `run.py hostile-table` | measured; the bounds a "0 of N" allows are printed beside it |
| M4 | **Prompt caching and honest accounting.** The system prompt is marked for the provider's cache (29 to 44% off solo calls on the current models, about a tenth off the shipped path; older models' minimum is longer than the rubric). Checked live against the provider's own `usage` through a recording relay: answered calls matched exactly (121,440 tokens), but **19 calls the provider refused with 429 had been charged 84,652 tokens**. Now a budget counts every token the provider processed (cached or not, thinking included), a refused call counts nothing, and a 429 or 529 is waited out twice. Also: a reply line with an unescaped quote is read by its head (2.6% of Haiku's solo answers were lost to it). | `12547d57`, `0371959e` (the reply); `e654cfe9` (the cache); `a3ad63c3`, `1eba32d1` (the budget); `94331404` (the wait) | `src/scripts/check-icanhaz.sh`; the relay: `python3 -I src/apps/icanhaz/capabilities/annotate/eval/usage_proxy.py 18999 usage.jsonl`, a daemon with `ICANHAZ_ANTHROPIC_BASE_URL=http://127.0.0.1:18999`, then its grant's counters against the file's sum | landed; Opus-built from the lead's design; gated (icanhaz 51, 27, 157, 30, 233; 21, 10, 5, 3, 3) |
| M5 | **A soak** on the release binaries: three instances of `witm`, the `icanhazd` it starts and ytfilter under Chromium on the real site (the shipped plugin on Haiku 5.5 to its budget's end; Haiku 5.5 for 150 minutes; Sonnet 5.5 under a 200,000-token day bound), every model call through the relay. | `docs/agent-2026-11-13/live/soak.sh`, `soak-drive.mjs` | `SOAK_BIN=<dir> SOAK_PLUGIN=<signed ytfilter> docs/agent-2026-11-13/live/soak.sh <name> <port> <model> <minutes>` (needs the provider key and the network) | done: 548 pages over three instances (60, 150 and 60 minutes), **no panic, ten failed pages (five a redirect the proxy turned into a 502), the grants' counters equal to the provider's `usage` to the token on all three (495,997; 3,595,425; 196,253)**; the shipped 500,000-token day budget lasted eleven minutes and the page said so; ytfilter adds 1.7 to 1.8 s to a feed document, 1.5 s of it its own default wait (two controls and a live experiment); 0.36 to 0.64 dollars an hour on Haiku 5.5 while asking, 6.34 on Sonnet 5.5 (annotate.md, "The soak"; the data in `docs/agent-2026-11-13/live/soak-9/`) |

**The numbers of M in one table** (the default rubric; the shipped path;
"agrees" is with Fable 5.2's judgement of each item alone, with a 95%
interval over batches; a filter that removes nothing agrees 88.3%):

| model | items, runs | agrees % | where the reference is sure | wrong removals (of removed) | misses (of the reference's removals), first load / settled | $ per 1,000 items | $ an ordinary day (40 feed loads) | batch call p50 |
|---|---|---|---|---|---|---|---|---|
| Haiku 5.5 (the default) | 1,136, 3 | 93.0 [90.2 to 95.3] | 99.3% | 23% [14 to 37] | 51% / 42% | 0.11 | 0.12 | 12 s |
| Sonnet 5.5 | 1,136, 3 | 94.2 [91.7 to 96.2] | 99.6% | 6% [0 to 14] | 60% / 46% | 1.71 | 1.85 | 14 s |
| Opus 5.5 | 546, 3 | 94.2 [90.5 to 97.1] | 99.6% | 23% [11 to 31] | 46% / 26% | 4.25 | 4.59 | 18 s |
| Fable 5.2 (the reference's own model) | 198, 3 | 97.7 [95.7 to 99.3] | 99.3% | 8% [0 to 13] | 28% / 19% | 9.12 | 9.84 | 26 s |

Read with annotate.md's cautions: the reference is a model's opinion,
asked alone; two thirds of its removals are within 100 points of a
threshold, and nearly all the "misses" are those; the base rate is the
corpus's quota. With the cap on confirmations raised to twenty (this
mission), the first load is the settled column.

### U. The unfinished list

One commit an item, the test first. Rows are added as items land.

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| U8 | **The release gate on a host that is not Nix.** (1) `check-release.sh` records every bundle `tauri build` reports and checks the whole list again at the end, beside the tree check: each must exist, be non-empty and carry its type's magic bytes. (2) **The lost AppImage**: tauri-bundler's AppImage step (`bundle/linux/appimage/linuxdeploy.rs`, 2.9.4 in the CLI the lockfile pins, the same lines in 2.10.5) removes `target/release/bundle/appimage` whole before it builds, and both apps share that directory, so the second app's build deletes the first's AppImage; deb and rpm remove only their own work directories. A Tauri upgrade does not fix it and `tauri build` cannot bundle elsewhere, so a new `src/scripts/release-tauri.sh tray\|eznote` runs `pnpm tauri build` and copies the reported bundles to `dist/release/<app>/` at once; the gate and both READMEs' release lines use it. (3) On a Linux that is not NixOS, inside the Nix shell, the gate refuses before building with one sentence (the binaries would link the Nix store's WebKitGTK and run only on that machine; `--allow-nix-linkage` goes on anyway), and after building it reads each binary's interpreter and RUNPATH; `--where` checks without building. (4) **A container route**: `src/scripts/release-in-container.sh` with `release.Containerfile` (Ubuntu 22.04: glibc 2.35 is the floor, 20.04 has no WebKitGTK 4.1; Rust pinned to 1.98.1 so the committed fixtures are rebuilt byte for byte; the commit goes in as read-only bundles and is cloned inside; only proxy variables enter, a CA as a build secret) runs the same gate inside and writes the bundles to `dist/release-container/`. (5) **Tauri 2.12 does not fit**: it moves tao 0.34 to 0.37 and wry 0.54 to 0.57, and `memchr` and `serde_spanned`, which other crates share and which cannot be held back; reverted, the reason in SESSION.md. | `6a29fe28` (the end check), `0841885c` (the copy-out), `a89f7f64` (where it runs), `3ec76dd9`, `72a86629`, `06b638de` (the container) | `src/scripts/test-check-release.sh` (the list check and the six "where" cases); `src/scripts/check-release.sh --bundles deb,rpm` from a clean clone; `src/scripts/release-in-container.sh` (podman or docker; behind a TLS-inspecting proxy `--extra-ca <pem>`); `src/scripts/check-release.sh --where target/release/eznote` | landed; Opus-built; the gate passed from a clean clone here in 33 min (4 bundles, the tree clean); a deleted rpm fails it by name; **the whole gate ran in the container here** (podman 5.8.6, rootful, 28 min: deb, rpm and AppImage for both apps, no binary links `/nix/store`, and the volume's `bundle/appimage/` held only eznote's at the end while the tray's copy survived, which is the loss and the fix seen). **Not run**: docker, rootless podman, the image without `--extra-ca`, another host, the AppImages themselves started |
| U1 | A click on a shrunk tab at the strip's very end no longer moves the strip under the pointer (m92 H9). The cause: the newly shown tab's strip was 8px shorter, so the browser clamped the scroll; the shortfall is now given to the strip as room at its end, which goes away as the strip is scrolled back. | `64cb21cf` | the `tabs-2` scenarios in Chromium and Firefox (the scenario now clicks every shrunk tab in view with the strip at its very end; it failed first in both: the strip moved from 531px to 538px) | landed; 66 of 66 scenarios in both engines, the workspace suites 28 |
| U5 | `visible.test.ts`, "a comment's thread": **the test was wrong, not the editor.** A script's `.click()` moves no focus, so an Escape sent before the reply field took the caret reached the note and closed the card. With a real click, focus is on the Reply button inside the card and Escape there puts the reply away. The test now clicks as a person does and waits for the caret. | `da2d0ffa` | `vitest run src/lib/editor/visible.test.ts`, twenty times | landed; failures alone in 20 runs: 6 before, 0 after; the whole file: 13 before, 0 after; under a 12-core CPU hog: 7 of 10 before, 0 after |
| U6 | In eznote's `plain` mode a press on the right pane's scrollbar's outer pixels resized the window. The panes at the window's right and bottom edges now keep their scrollbars out of Tauri's resize strip (5px by the screen's scale). | `5f3363b1` | eznote's `test:all` (the browser test failed first: the scroller ended at 900, not 895); `U6-edge-{before,after}.png` | landed; seen in the release build under openbox: before, a press 2px from the edge resized **and** scrolled; after, it only resizes, and a press 6px in only scrolls. A live change of scale is not tested |
| U2 | **The discover button follows the saved backend** (m93 H10), and **discovery was run against the real endpoint** (m98). The button is disabled while the draft changes what discovery depends on (the kind, the base URL, a new key), with "save first: discovery asks the saved backend, not these changes" as text beside it, tied to the button for a screen reader; a backend not saved yet says "save the backend first". Why a saved backend is refused is the daemon's to say: a 401 or 403 with no key stored is "this backend has no API key", with one "the provider refused the key", an unknown backend "there is no inference backend `x`: save the backend first"; the tray and `icanhaz capability models` show the same line. **Against the real `GET api.anthropic.com/v1/models`** (2026-11-18): 15 models in one page from the release tray and from the command line, with the code's `x-api-key` and `2023-06-01`; the paging contract (`has_more`, `last_id`, `after_id`) checked by hand with `limit=6`. What the fake did not have: each model carries a `lifecycle`; discovery keeps it, the tray shows `deprecated` after such an id (one of the 15: `claude-sonnet-4-5-20250929`), `icanhaz capability models --long` prints it after a tab, plain lines stay ids for scripts. Found in the real tray on the way: a new backend's form still showed the last discovery's list (fixed). | `00fedb1f`, `b783e6c0` | `icanhaz capability models <backend>`, `--long`; the tray's discover button; `src/scripts/check-tray.sh`; `U2-discover-real.png` (the real list in the release tray), `U2-draft-save-first.png`, `U2-new-backend.png`, `M-discover-real-cli.txt` | landed; Opus-built; `check-tray.sh` (9 DOM tests, 12 crate tests) and `check-icanhaz.sh` (51, 27, 157, 30, 240; 21, 12, 5, 3, 3) passed. The operator interface's `discover-models` now returns records (`id`, `lifecycle`); no component's bytes moved and no held grant's digest changes |
| U4 | **Saving annotate's settings checks that the rubric parses**: the daemon runs the annotator's own parser on the rows a write would store, in the one place the tray, the command line and a `configuration` grant all go through, and refuses with the parser's line ("policy, line 2: `addictive` is not a declared label"); nothing is stored and an existing rubric stays. A rubric stored before (an older install) still loads and the tray still warns. **`max_output` shows**: the figure the daemon applied (16,384) was only the provider reader's fallback, never declared, so nothing was stored or shown; the field now declares it as its default. | `695d27fa`, `15047f9a` (the refusal does not quote the private policy) | `icanhaz capability configure annotate default labels=@file:three-labels.txt` (refused with the line); a backend's form in the tray; `U4-max-output-{before,after}.png` | landed; Opus-built; seven tests written first; gated with U2. The full gate caught that the parser's line quoted the private `policy`: a policy line's quoted parts now read `[private]`. Mission 8's "the daemon stores 16,384" was wrong: it was never stored, only applied |
| U3 | **A world retires** (m95 H2; built at the operator's word, m103, with a fresh critique before it landed). A world whose latest declaration owns none of the names it names (another world's later declaration took them all) and that no live grant names is retired: forgotten, and not counted toward the eight. One function decides it; `declare` forgets what is retired, under the declarations' lock, before it decides anything, so the bound counts only live worlds in both of its arms; restore's `settle` does the same once grants are back. Nothing a name resolves to changes at the moment a world retires, the gate's equality check is untouched, and a held grant's world is never retired. One behaviour change, said in the note: a retired world does not come back when the world that took its names withdraws one; that name is then served by nothing until declared again. Design and "When": [provided.md, "Mission 9: a world retires"](provided.md). | `238b6c39` (the design, before the code), `f84f07e4`, `f28c8cb7`, `6835423e` | `cargo test --package icanhaz-broker --lib -- worlds` (17: the property test with steps that stop declaring a world and revoke grants; an application rotating through twenty world names, never more than three at once, never refused; a retired world's names granted against the bytes that took them; the ninth live world still refused; restore) | landed; Opus-built; **critiqued before landing** ("land after these fixes": a world retired by a revoke came back when its taker later withdrew the name; re-declaring a retired world's exact bytes slipped past the bound; the property test pruned by hand and hid both; restore untested): each reproduced by a failing test and fixed in `f28c8cb7` and `6835423e`; gated (`check-icanhaz.sh`: broker 162, host 246; `check-witmproxy.sh` 574, 581, 12). Left: a route written after a concurrent forget is never removed (memory only; SESSION.md); rows of a declare refused after it forgot something stay until the next prune |
| U7 | **One proxy per instance.** `witm run` and `witm serve` take an advisory lock on `<root>/witm-run.lock` right after creating the instance root, before anything else of the instance is written, and hold it for the process's life (the holder's pid is written into the file and only said: the lock decides, so a `kill -9` leaves nothing behind). A second proxy on the same instance exits non-zero with one sentence naming the root and the holder's pid. `witm plugin add` and `witm db key …` do not take it and work beside a running proxy; `--user` and the system instance are different roots. | `c45e4714` | `src/scripts/check-witmproxy.sh` (`a_second_run_on_a_live_instance_is_refused`: two real processes; the first's `services.json` and operator token unchanged; `plugin add` beside the running proxy; the next start after a stop, and after a `kill -9`); by hand: `witm run --user` twice | landed; Opus-built; the test failed first (the second run started and kept running); `check-witmproxy.sh` passed whole (574, 581 with `remote`, `fresh_install` 12, packaged). One gap: `serve` sets up its log directory before taking the lock, so a refused second daemon can add a line to the instance's log |
| U9 | **Not built: it is not where it was thought to be.** A test settled what a whole annotate call refused for its budget reads as: with the *annotate* grant itself narrowed to `state.calls < 1` after the warm-up, the page says "ytfilter is off: the model's replies could not be used." (not "refused", and not the budget's sentence). The daemon's component router refuses such a call by failing the invocation, so the application sees a transport error, finds the grant still held, and reports `failed`; there is no denied reply carrying the spent tag for the per-item `budget` answer to be made from. Two ways, neither a plugin WIT change: the router answers a token call refused out of scope with the function's own `error.denied(sentence)`, which already carries the spent tag (a daemon change that writes a typed reply; the lead's pick); or `held` reports each grant's counters so the application re-checks the clause (a change to the applications WIT). | none; the failing test: `docs/agent-2026-11-13/patches/U9-whole-call-budget-test.patch` (`a_spent_annotate_budget_says_so_under_a_child_daemon`) | apply the patch and run the named test: it fails with that sentence | **open** (Unfinished): a design decision in the daemon's router, not a last-hour change |
| Y1 | Two things the evaluation corpus showed in ytfilter. **Invisible characters**: `text::clean` let Unicode tag characters through (an instruction spelled in them reached the model whole; it steered nothing in 700 judgements); it now drops every default-ignorable character but Mongolian's free variation selectors, which shape the letter before them (tags, all variation selectors, the soft hyphen, the Hangul fillers, the annotation marks, …; a subdivision's flag becomes a plain flag, an emoji keeps its shape without its selector). **An age read as the channel**: on a channel's own grid a members-only video's lockup has the age alone in its first row; a row that reads as an age or a view count is never the channel, and a row with no text is not a row. | `53ecdf62`, `a519729c` | `src/scripts/check-ytfilter.sh` (each range failed first; the fixture is cut from a real response, scrubbed) | landed; three entries of the fixtures' `MANIFEST.json` were wrong for the same reason (collaboration videos read by position) and are corrected by hand; `tools/feed.py` would bring them back if the manifest were regenerated |

### P. Redesign proposals for eznote's panes (nothing shipped changes)

`/work/handoff/designs-9/index.html` (self-contained; its PNGs beside
it, 553 after three rounds, and six prototypes under `prototypes/`; the sources, the capture and render scripts and the current shots
under `docs/agent-2026-11-13/designs-9/`, but for the screenshots, taken
out of the history on 2026-12-23, so its page shows no pictures there;
the mock-ups' renders are
remade by `capture/render.mjs`, not committed). An Opus designer; one
fresh Opus reader criticised the set as a user would (13 findings: the
first mock-ups had quietly removed the note's gutter and comment cards,
moved the note's column, drawn macOS window controls he does not have,
and put the answer 54,000px down); every finding is answered on the
page (section 5) and the mock-ups were redrawn. On the page: a question
first ("the overview" names no pane in the code: it was read as the
vault seen whole; say if you meant something else); the three things to
build first with hours (the system's colours and rows, 8 h after the second reader: white on the
accent is 3.36:1 in light and 2.87:1 in dark today; pane bar A "names,
not paths", 4 h; the rail with outline A over tree A, 6 h); one shared
system (tokens, row height, the current mark, focus, empty states, how a
pane is told from its neighbour without a heading); then each of the
eleven panes as it is (light and dark, 1440 and 700, measured from the
DOM, the keyboard walked) beside one or two alternatives with what each
answers, gives up and costs; a cost table (18 h for the first three
after the second reader's count). Found on the way and written in
SESSION.md: the outline's current-section mark does not follow the
scroll in the workspace layout; the palette's list stays drawn after Tab
leaves the tab's field; the note's column starts at three different
places on different notes; the chrome font names Inter, which is not
shipped. **Limits**: the current shots are the demo in Chromium, not
eznote in WebKitGTK; the mock-ups are pictures; the hours are judgement.

**A second round** (the page's section 0, at the operator's word):
the first pick, the system, written as one stylesheet
(`designs-9/system/override.css`) and injected into the running demo by
the capture script, so the outline, the tree, links, comments, history,
the menus and the palette are shot *in the real app* beside today's, and
measured there (every row 28px in both themes where today's are 26.2,
27.6 and 30.9; the worst row of every pane passing AA where today's
selected rows are 3.36:1 and 2.87:1); a list of what CSS cannot do, with
the file each needs; the system as a spec (the token table for both
themes, a row's anatomy, six states rendered from the real demo, eight
"done when" checks); and three panes as working HTML prototypes with the
keyboard walked by script (`designs-9/prototypes/`: the pane bar with
the 700px fold, the rail with the outline over the tree in two Tab
stops where today's walk takes thirty, history). Two rules changed by
building them: a tab's floor is about eight characters (at mission 8's
four, names read "I…"), and of two tabs with one name the folder gives
way first.

**A second reader used round two** as the maintainer would (opened the
prototypes by script, used them by keyboard and pointer, read the
override): nine findings, answered on the page (section 5). The
prototypes were not in the hand-off at all (they are now, under
`designs-9/prototypes/`, checked from a file URL by
`capture/check-handoff.mjs`); the override hid every H1 of the outline
and made disabled look like a muted row (fixed; a pointed-at menu row
still takes the keyboard's fill, which CSS cannot fix: listed as code);
the page claimed more than its tables showed (the lede and the eight
"done when" checks now say which pass with the override: three pass,
two in part, three need code); each prototype lost the keyboard's
place somewhere (fixed); and **the costs were optimistic: the system is
8 h, not 3, and the first three picks 18 h, not 13**, counted from
what the override could not do.

**A third round**: comments, links and the two menus as working
prototypes too (`prototypes/comments.html`, `links.html`, `menus.html`;
each walked by script before it was called done, the walks' logs on the
page; six prototypes in all, each opened from the hand-off's file URL
in light, dark and empty by `capture/check-handoff.mjs`). The menus'
prototype shows the pointer and the keys told apart (pointing gives a
faint fill and moves nothing; the keys move the mark Enter acts on),
which today's CSS cannot do. Counted the second reader's way: comments
6.5 h, links 4.5 h, the menus 8 h. And a build brief
(`designs-9/build-brief.md`): the picks as items a builder could take,
with files, rules a test can measure and what must not regress.

### Mission 9: the final pass

A fresh Opus subagent, which built none of this, cloned the branch to
another path at `8a8c8a45` (08:26Z: E, M, U8, U1, U5, U6 and P's first
two rounds were in; what landed after is covered by its builders' gates
and the last gates below), ran the release gate, then every "how to try
it" line of this section, then the harness. Its notes are not in the
repository; this is what it found.

**The release gate from the clean clone**: the first run failed (cel-cpp's
Bazel build: "Server terminated abruptly": every cel-cpp build on this
machine shares one Bazel output base whatever its target directory, and
another agent's build was running beside it); the second passed in 31
minutes (`witm` 316 s, `icanhazd` and `icanhaz` 453 s, the tray 929 s,
eznote 165 s): four bundles, each found again at the end and in
`dist/release/<app>/`, the five binaries started, `git status
--porcelain` empty. `check-icanhaz.sh` from the clone: passed (51, 27,
157, 30, 233; 21, 10, 5, 3, 3), the wasm fixtures rebuilt byte for
byte. `check-ytfilter.sh`: 78 passed, after a workaround (below).

**The harness, re-run from the clone**: `report`, `q15`, `hostile-table`,
`cost` and `ledger` sent nothing and printed 157.8936 dollars; every
cell of "the numbers of M in one table" matched, and every row of
annotate.md's tables but one (below). The one paid sample (two batches
on Haiku 5.5, a fourth run: 42 calls, 1.2 cents, all served by the
model asked): shipped 95.0% beside runs 0 to 2's 92.5, 90.0 and 92.5,
and the ledger moved by exactly what the 42 calls cost.

Worked as written: `test-check-release.sh`; `check-release.sh --where`;
eznote's `cargo test` (43) and `test:all` (3 and 20); U1's `tabs-2`
scenarios in both engines (66 of 66); U5's `visible.test.ts` twenty
times (twenty passes); every named shot; the designs page from a file
URL (no failed request, every image, every link, the prototypes);
the release eznote under Xvfb logging every decoration case as the
README says (the tiling names, the session hints, `labwc` and nothing
as `plain`, GNOME as `client`, the variable, the flag over both, a bad
variable said once, a bad flag exit 2).

| what did not work | what was done |
|---|---|
| The wRPC bundle's recipe: the bundle is thin and needs a commit that is on no GitHub branch | the recipe now fetches `8a625245` by hash first (GitHub serves it) |
| `check-ytfilter.sh` with `CARGO_TARGET_DIR` set elsewhere: the plugin's Makefile signs from `<checkout>/target` | passed with `target` symlinked; said here (the gates assume the checkout's own `target`: older than this mission) |
| annotate.md's reference table said 97.0% and 34 adjudicated | 96.9% and 35 (the stored replies were re-read after the reply fix); corrected, with host review m102 |
| The record's counts for P (244 PNGs, three prototypes, 3 h and 13 h) | P's later rounds had landed after the clone: the record now says 553, six, 8 h and 18 h |
| `release-in-container.sh`'s header named a hash that is not on the branch | corrected to `06b638de` |
| E1 under headless sway with only the X11 variables: WebKitGTK stopped at "Could not create default EGL display" | the scripts the E3 run used were in an ignored directory: now `src/apps/eznote/scripts/wayland-headless/` with what must be set (Mesa's EGL vendor file, pixman) |
| "Unfinished" was still mission 8's | rewritten (it had been, after the clone) |
| M2's prose: "8 to 10% on every model", "elsewhere 2 to 3%" | "on the four current models" (the older ones' small sets: 11 to 18%); "about 3%" |
| A paid harness run dirties the tree (it appends its calls) | that is the store working; the eval's README says to commit or discard them; `results/judge/` is ignored now |

Not tried by the pass: Hyprland, a GPU, any pointer input; the
container route (read, not run: half an hour and no engine on its
`PATH`); the usage relay and the soak (real-model calls beyond its one
sample); `check-witmproxy.sh` (no item before its clone named it).

### Mission 9: the last gates

On the final code (`e6192b9d`: every commit after it is the record's),
in a worktree reset to it, under one systemd unit with no provider key
in its environment, in order, the witmproxy gate alone and last
(11:13Z; the tree clean after):

| gate | result | counts |
|---|---|---|
| `src/scripts/check-icanhaz.sh` | passed | lib 52, 27, 163, 30, 247; the daemons' suites 21, 12, 5, 3, 3 (563 in all) |
| `src/scripts/check-ytfilter.sh` | passed | 66, 15, 1, 1 (83) |
| `src/scripts/check-tray.sh` | passed | 11 DOM tests; the crate's 12 |
| `src/scripts/check-noshorts.sh` | passed | 31; 14 and one ignored (45) |
| `src/scripts/check-witmproxy.sh` | passed | 574; 581 with `remote`; `fresh_install` 12; the packaged checks (1,167) |

No test failed, load-sensitive or otherwise. The editor's and eznote's
suites last ran on their own last change (eznote `test:all` 3 and 21
after m104 H7; the `tabs-2` scenarios in both engines; the editor's
typecheck). The release gate: from a clean clone at `8a8c8a45` by the
final pass (above), `--only eznote` and `--only tray` on the builders'
last commits, and **once more from a clean clone of the final code**
(`e6192b9d`, the wRPC submodule by the corrected recipe, `pnpm install
--frozen-lockfile`, a target directory of its own, 11:14Z to 11:46Z):
`check-release.sh --bundles deb,rpm` passed: "the 4 bundles the builds
reported are all there", "all built, every bundle there; the tree is
clean", and the new line for this host: "on NixOS, 5 of these binaries
link the Nix store: their bundles are for this machine only; the ones
to ship come from the container route".

### An offer beside the branch: `agent/panes-2026-11-18` (not part of it)

At the operator's word (m103), with the window's remaining budget: P's
"what I would build first" (the system's colours and rows, then pane
bar A, then the rail) was **built on a separate branch,
`agent/panes-2026-11-18`**, cut from this branch at `74f0e344` and
**never merged into it**: the maintainer asked for proposals only, so this is
an offer he can take or leave. Its bundle is
`/work/handoff/panes.bundle` (`agent/icanhaz-2026-11-13..agent/panes-2026-11-18`,
refreshed and verified at every commit there), its before and after
shots `/work/handoff/shots-9/panes/`, its own account of what is built,
tested and not reached `docs/agent-2026-11-13/designs-9/built.md` on
that branch. Nothing in this document's tables depends on it, and the
gates and the final pass here were run without it.

**It stops at 80 commits** (tip `2040bb24`, the last code `a847fab5`;
the bundle verified at that tip, 14:43Z; the operator's word m109), with
282 shots, the four readers' own in `reader*/`. It has been read once by
a fresh Opus reader as a user of the app, with one fix round after;
then, at the operator's word (m107), the leftovers of P's first three
picks, then "Comments A", then "Links B" (in part), each further pick
read by a fresh reader from its shots.
`built.md` on that branch opens with the same account, item by item.

**Finished** (built, a test that failed first, shots before and after):

- **The system** (P's 1.1 to 1.3, 1.5, 1.7): one 28px row in the
  outline, the tree, links, the menus and the palette, in the chrome's
  own face; every text at 4.5:1 or better in both themes; the current
  row a tint with a bar that outranks hover; a 2px ring with the tint
  kept under it (also on the comment cards and the tabs); menus mark
  the pointed-at row apart from the keyboard's; the comments' room no
  longer moves the note's column.
- **The rail** (3.1 to 3.3): the tree without `.md`, without a glyph on
  a note's row and without the internal `comments/` folder; type-ahead;
  a long name whole on focus; the note's title left out of the outline;
  the outline one Tab stop with arrows, its current row following each
  pane's own scroll (it had marked the window's last heading); the two
  lists scroll apart; a narrow layout.
- **The strip's keys** (2.3): one Tab stop, arrows from the field's
  ends, Home and End, Delete with the focus kept, Escape to the note;
  Tab out closes the field's list; the strip keeps still when the field
  takes the focus and after a close by the pointer; a tap on a tab's ×
  closes it; the focus order across two panes, by Tab and by the
  pointer, is held by a test (it passed as written).
- Comment documents no longer appear among the backlinks or in the
  palette.
- **Comments A** (the build brief's first "then, shorter" pick; a
  second, fresh builder; `422fb3f1` to `4133bd05`): the comments column
  is one Tab stop, ↑/↓/Home/End move between threads in the order they
  stand, Enter opens a thread, Escape goes out a level at a time and
  ends in the note, a click on a highlighted passage opens its thread
  with the focus on its card; a card's byline is name and time (no
  disc, no "@"), React a button at rest, the quote only once a card has
  been pushed from its words; no two cards overlap (measured, both
  themes, 1440 and 700); "No comments yet." on one line; a card whose
  words are gone goes last; **under 600px each card goes in the note's
  flow and the note keeps its width** (at 560 the column had squeezed
  the note to 260px: the unexplained shots of the leftovers); "Show N
  earlier replies"; R and Ctrl Enter as key settings. [Rough: in the
  flow resolved comments shown by the setting are not placed under
  their paragraph; the cards keep their old fold button; no shot of
  "Show N earlier replies"; Tab past the last card leaves the pane (the
  workspace's Tab order, not this pick's). Two older tests that
  expected the squeezed note at 560 changed on purpose.]

**Half-done** (what is missing in brackets):

- **Pane bar A, the names** (2.1): tabs say their notes' names, twins
  told apart by the shortest folder, which gives way before the name;
  the shown tab's name at rest; the focus line; the × at rest. [No note
  glyph on tabs; tabs are not 28px; the head is not in the chrome's
  face: tried and reverted, because the strip's floors are in `ch`.]
- **The floor and the fold** (2.2): tabs that do not fit at the floor
  fold into "N more", farthest from the shown tab first; its list
  closes a tab by Delete and finds one by letters. **Opt-in**
  (`createWorkspace({ foldTabs: true })`, the demo's `?tabs&fold`), off
  by default, so mission 8's three stages (C6) remain what a user gets
  until the maintainer picks the fold. A folded bar gives way in order
  before the shown tab's name goes under four characters: the count's
  word, the tab's glyph, then "+" (the count is then named "N more
  tabs, new tab"); at 480 in a split the panes read "Soil te…" and
  "Note…". [The floor is a token still at four characters.]
- **Links B** (a third, fresh builder; `94f8bf47` to `a847fab5`): the
  links panel is one summary row ("5 notes link here · 2 not written",
  a button with `aria-expanded`, the panel's one Tab stop, in the
  text's colour on a 28px row); it opens closed the first time and
  **keeps its open state across reloads**; Enter or Space opens it, ↓
  goes into the rows, ↑ on the first row comes back, Escape steps back
  a level at a time to the note; with nothing to list the summary is
  plain text, no control; a link to a note not written has a dashed
  mark before its name, a dotted underline and the words "not written,
  Enter makes it", never faded (4.5:1, both themes); a note's link to
  itself is a last row, "this note" (no shot: the demo's vault has no
  such note). [The
  sentence that holds each backlink is not shown: the vault's link
  index keeps only line numbers, so `@joinezco/vault` would have to
  change; "40 rows scroll, none is one line" follows from it and is
  not built. One older test in `visible.test.ts` now walks the rows by
  ↓ instead of Tab, on purpose.]
- **The rail's surface** (1.4): the controls are off the rows, and the
  rail is drawn in its token's colour over the pane's height, every
  row's text 4.5:1 or better on it in both themes; the tree's "+" and
  the rail's fold button show at rest where the rail lies over the note
  (under 600px) and on screens with no hover. [Under 600px the rail is
  a floating card that ends after its last row, a choice, not the
  full-height column of 1.4; the current row's fill runs flush into
  the rail's edge.]

**Not started**: shipping Inter (1.6, an open question on P's page),
the selection and block menus, history A.

**The reader's verdict and findings** (its own worktree at `0f3fc992`;
the seeded vault plus twins, a deep note and a 70-character name; both
themes; 1440, 700 and 480; one pane and two; keys and pointer; its 56
shots are in `/work/handoff/shots-9/panes/reader/`): "I'd take it after
one fix round. The rows, the menus, the outline and the tree are
clearly better, and the tab names are right. But by default the fold
folds away every tab at narrow widths, and two keyboard paths drop or
confuse the focus."

| # | finding | where it went |
|---|---|---|
| 1 | the fold hid every tab at 700, 480 and in a 720px pane, beside 350px of empty bar, and replaced C6's scroll stage | fixed, `203c7726`: folds only what does not fit; opt-in, off by default |
| 2 | Delete on a tab dropped the focus to the page | fixed, `e33e8298`: the tab in its place, else the field |
| 3 | two menus open at once when Tab left the field | fixed, `debcc07e` |
| 4 | the strip jumped when the field took the focus | fixed, `1b9571a2`: the field keeps its width until something is typed |
| 5 | at 480 in a split the count took the shown tab's name | fixed as far as the width allows, `c9182d3e` and `6b953207`: the count shortens to "N ▾" and "+" leaves a folded bar; the left pane's tab reads "Soil…", the right pane's beside the theme switch "N…" |
| 6 | the fold's list cannot close a tab; no type-ahead | fixed, `bff8fc68`: Delete closes the row's tab and keeps the list open; letters find a row |
| 7 | End lands on "+", not the last tab | fixed, `f4035b0d` |
| 8 | a click on a shrunk tab's end hits its hidden × and closes it; the tabs then widen under the pointer | fixed, `66dc2fd4`: widths held until the pointer leaves the strip; a × takes no click on a tab the pointer was not over before the press |
| 9 | minor: the rail's fold button's Tab order; "+" and the chevron of the tree not visible at 700; Escape in the tree hides the tree; Escape after "New folder" keeps the folder | the Tab order fixed (`81903cb6`); Escape in the tree returns to the note and leaves the tree shown, and an unnamed new folder goes (`4f132af9`; two older tests that expected Escape to hide the tree changed on purpose); at 700 "+" and the chevron still show only on hover or focus: not done |

**The leftovers' reader** (a second fresh reader, from the shots and
the demo, 13:00Z: "take it after these"; six findings) and where each
went: the right pane's 480 bar read "N…" and "New tab" was out of sight
in a folded bar (both fixed, `c773d41d`; the test now uses the demo's
insets); the tree's "+" and the fold button at rest (fixed for the
overlaid rail and no-hover screens, `74da8f22`; at 700 with a mouse
still on hover or focus); the 560 shots showed the note squeezed to
250px (retaken in one state and still so: it was the comments' column
reserved at 560, cured by Comments A's placement, `457c0de1`); the current row's fill and the
divider's empty band (not done); the 560 rail said plainly to be a
card (built.md). On the way the builder found and fixed a real bug of
the fix round: **a tap on a pane tab's × did not close it** (finding
8's guard counted only a pointer's move; a touch has none), `d7bf8561`,
with a touch-press test.

**Comments A's reader** (a third fresh reader, from the shots and a
walk of the demo, 13:58Z: "I'd take Comments A after two fixes"; the
keys work as built) found: under 600px a thread stood fully open as
separate boxes under its paragraph; React at rest read as a stray dot;
the first Tab did not scroll the card into view; the card's accessible
name still said "@"; Tab past the last card left the page; the keys'
"after" shots predated the cards' commit. Its round: in the flow a
thread is shut at rest, one box, with "1 reply" and React inside the
card (`f8d8b2fd`); React a face at the chrome's icon size, 3:1
(`213a3077`: the glyph had been squeezed to 6px); a card the keys land
on comes into view (`c16e940a`); the name without "@" (`c2aa4cc4`);
every `comments-*-after` retaken on the final code, with
`comments-open-*` and `comments-overlap-*` added (no "before" for
those two); Tab past the last card not fixed (above).

**Links B's reader** (a fourth fresh reader, 14:24Z, from the shots;
the demo was slow under a whole run, so it reached only an empty note
live: "take it after these"; seven findings) and where each went: the
panel forgot it had been opened (fixed, `754d16db`); the empty summary
was a toggle (plain text now, `2972792c`); the closed summary had the
weight of meta text and no shot (a row's weight, `befc0094`;
`linksb-closed-*-after`); "not written" lost what to do ("not written,
Enter makes it", `81aafc7b`); the dashed ring read as a focus ring (its
own mark before the name, `a847fab5`); the backlink's sentence missing
(not done, above); the self-link row in no shot (not done). This round
was not read again.

**Gates there, on the final code** (`a847fab5`, 14:34Z and 14:42Z, run
by me): the editor's whole Chromium suite, **1,455 passed, 3 failed**,
7 expected fails. Two of the three are `codeblock-shadow` cases that
fail on this branch too. The third is a case of `live/components.test.ts`
(this time "a fence named by a file"; in earlier whole runs "a second
fence as a tab"): **one case of that file has failed in every whole
run since the branch's second half and in none before, each passes
when the file runs alone** (62 of 62, on the tip and on the base's
sources), **and it is not explained**. What is known: a press on a
suggestion's reject button in a single editor is not heard, with no
timeout; raising the test's frame for the press did not cure it (tried,
removed); the tabs' hidden × is not involved. Whoever takes the branch
should start there. eznote's `test:all` on the same code: 3 and 20
passed. Typecheck clean. Each fix has a test that failed first (some confirmed by
reasoning, not by running the parent). Mission 8's `pane-bar.test.ts`
cases run with the fold off, as a user gets it.

**To try it**: `git fetch /work/handoff/panes.bundle
agent/panes-2026-11-18` into a clone that has this branch; in
`src/typescript/markdown-editor`, `pnpm dev`, then `?tabs` or
`?tabs&fold` (built.md, "How to run it", has the packages to build
first).

### Mission 9's reviews, and where each finding went

Four kinds of reader, each fresh: the host's reviewer on E (m100, in
table E above: eight findings, all landed); a critic of M's harness
(ten findings, answered in the harness and in annotate.md, "How far to
trust these numbers"); two readers of P "as a user" (thirteen and nine
findings, answered on the page's section 5); and a code critic of U8
and of M4's Rust, who mutated both (below). Sound, by its mutations:
the reply's head reader and its duplicate-key rule; the cached prompt
in the budget's sum; `Hold` settling exactly once on every path; a 200
with an error body charged and not retried; four decoders ignoring the
usage frame's new keys; the gate's magic bytes; the provider keys kept
out of the container and the CA a build secret.

| finding | what | commit | state |
|---|---|---|---|
| code 1 = host m102 H1 | a refused call was free for *every* status, so a caller's own malformed requests (400, 413, 422) cost nothing and a tiny budget no longer bounded them | `7bfbc308` (free only where the provider or the operator caused it: 429, 529, 5xx, 401, 403, a refused redirect; every other 4xx keeps the charge; the test is a loop of 400s running a budget out) | landed |
| code 2 | clearing the refused flag before a resend was untested (deleting the line failed no test) | in `7bfbc308` (a 429, then a stream cut after `message_start`, charges the reported input; deleting the reset now fails it) | landed |
| code 3 = H9 | a line cut at the output bound just after a quoted `"}` looked closed and was recovered | `1399fef7` (a reply stopped at its bound gives its last line no recovery) | landed |
| code 4 | the release image downloaded the AppImage runtime (it goes into every shipped AppImage) from a rolling release unverified; node, rustup, the base image unpinned | `f5b4c80e` (every download pinned by digest: the base image, rustup-init, node, Bazel, the AppImage runtime, Tauri's five linuxdeploy tools; a wrong digest fails the build with one line) | landed; the image built here after it, through the proxy on the engine's own network; the half-hour gate inside it was not run again. The runtime and two plugins come from rolling releases: the build fails when upstream moves until someone moves the digest on purpose |
| code 5, 6 | the end check and the copy-out could both be removed without the script's test failing; only bundles the build reported were checked | `804db9ec` (tested through the gate with a stand-in build; the count and the types compared) | landed |
| code 7 | the linkage check passed paths it could not read | `bd8213cf` | landed |
| code 8, 9 | the container built with the host's network, as root; a relative `--out` did not land on the host | `7eae62fe` (the engine's own network unless asked; `--out` absolute and owned by the caller) | landed |
| code 10, 11 | old bundles stayed in `dist/release/`; the smoke step's Mesa workaround fired on Ubuntu with Nix installed | 11: `fb31797f`; 10: fix round U8 | 11 landed; 10 in the fix round |
| code 12 | the longest retry wait is 9 s, not 7; an arm that decides nothing; an unbounded error body; `Hold` has no `Drop` (older) | `e3801483`, `bbccfd96` (the body read to 64 KiB) | landed; `Hold`'s `Drop` is not fixed (a guard could undo the charge in memory but not the store's write: Unfinished) |
| H2 | the bulk was in git: 92.6 MB raw in `1ba2ad4c` (the calls ungzipped, 25 MB of rebuildable summaries) | `bf4f9b53` (the calls gzipped: 10 MB; `results/judge/` rebuilt by `regen.sh`, out of the tree) | landed; its blobs taken out of the history on 2026-12-23 |
| host m102 H3 | cache-token counts could go down (a `message_delta` overwrote them) | `0e9700c8` (the maximum seen per field) | landed |
| H4 | a retry could still be sent after the relay had refunded, when the caller left as the wait ended; "about 7 s" is 9 s | `e3801483` | landed |
| H5 | account identifiers in the stored calls (the provider's request ids in six error rows; the rate-limit headers on 8,733 rows) | `bf4f9b53` (both stripped; the harness writes neither) | landed |
| H6, H7, H8 | "at twenty the first load is the settled result" holds per call of at most twenty items; eight still written in four places; prose figures off by a rounding (97.0% and 34 for 96.9% and 35; 52% and 43% for 51.4% and 42.4%) | `bf4f9b53` (annotate.md, youtube.md, the harness); `a77b799a` (the code's comments and the README) | landed |
| H10 | icanhaz's files named the other application in two places | `bf4f9b53` (the eval README), `dd6550dd` (the comment) | landed |
| the soak's budget | "propose a default that lasts a day of ordinary use, with the dollars it means per model, or say why not" | annotate.md, "What it costs"; question 27 | proposed (2,000,000 tokens: at most 0.53 dollars a day on Haiku 5.5, 9 on Sonnet 5.5, 18 on Opus 5.5), **not changed** |
| host m104 H1 | the container's `chown -R` of `--out`: under a rootless engine the bundles end up owned by an id the user cannot delete, and an existing directory is re-owned and partly emptied | `8b885037` (a non-empty `--out` is refused; only what the run made is re-owned) | landed |
| H2 | ytfilter: the age-or-views test overrode a row that links a channel (a channel named "3M" or "1975" lost its name and the real stats) | `e0309290` (a row that links a channel is the byline, whatever it reads like) | landed |
| H3 | ytfilter's `clean` strips too much: emoji sequences, Persian and Indic joiners, Mongolian; the cleaned text is shown on the review page | `0aeecde0` (a single joiner or selector between two visible characters stays; runs and edges go) | landed |
| H4 | the refused rubric's redaction of the private policy split on backticks, so a backtick in the text escaped it | `3cdfd176` (a structured parser error that quotes nothing of a private field) | landed; the plausible half is left with a TODO: a write-grant holder who saves labels alone can learn from the refusal that the stored policy names a label they dropped |
| H5, H6 | bind mounts without an SELinux label; on NixOS the gate ends "every bundle there" for bundles whose interpreter is in the store | `eca4945d`, `5c64678f` | landed |
| H7, H9 | U6's margin stays when the window is maximized; the strip's end room is added for a clamp at its start too | `f5dbfdb9`, `f545147d` (maximized only: Tauri's GTK resize handler still takes a fullscreen window's edge); `8eec4bbc` | landed; H7 not seen in a release build; H9 has no scenario of its own |
| H8 | the release test's stand-in build never clears `bundle/appimage` as the real bundler does; the tab scenario can pass having clicked nothing | the scenario: `6a75a104`; the release test: `1a0e580f` (the stand-in clears `bundle/appimage`, tray then eznote) | landed |
| H10 | a `?` without `.context()`; a leftover binding | `4482b128` | landed |

## Mission 8 (2026-11-17): the maintainer used the release builds

The maintainer built release binaries of `witm`, icanhaz (daemon, CLI,
tray) and eznote on an Ubuntu desktop, used them, and answered mission
7's questions. Mission 8 builds what he found, in his order: the builds
first (A1), then what he will look at first (B the tray, C the editor,
D eznote), with the carried-over items beside them (A2 to A4) and the
largest last (A5). Builders' commits carry the trailer of the model
that wrote them (Opus 5.5); the lead's carry Fable 5.2. Screenshots,
before and after, are in `/work/handoff/shots-8/`, named by item.

### A. Carried over from mission 7

The single-test lines below assume one of the gates has run in the
checkout first (`src/scripts/check-witmproxy.sh` builds the test
plugins, their signing keys, which are not in the repository, and the
`icanhazd` the `auto` tests start from `<checkout>/target/debug`; from
a clean clone the tests alone do not compile: the final pass). A clean
clone also needs the wRPC submodule's pinned commit, which is not on
GitHub: it is in `/work/handoff/wrpc.bundle` (unchanged this mission).

| # | what | commits | how to try it | state |
|---|---|---|---|---|
| A1 | **The release builds build.** The tray's Tauri npm packages are pinned to its crates (`@tauri-apps/api ~2.10.1`, the notification plugin `~2.3.3`: the npm side moved down, since moving the crates up to 2.12 would rewrite the lockfile it shares with eznote), so `tauri build` needs no flag. Mission 7's tray code compiled as written; the tray now honours `$ICANHAZ_DATA_DIR` through the one reader `icanhazd` uses (socket, identity, store and jail there; test failing first). eznote's `tauri build` and `tauri dev` build the workspace packages they import first (`turbo run build --filter "eznote^..."`; turbo passes the toolchain's variables through; iroh-web's Rust crate is a build input). `build-wasm.sh` maps the checkout, `$CARGO_HOME` and the toolchain's source path to fixed names, so the five committed fixtures are rebuilt byte for byte (proved from a second checkout at another path with another `CARGO_HOME`: 15 artifacts identical; the limit is the compiler: another rustc builds other bytes, and `rust-toolchain.toml` says `stable`). The gate: `src/scripts/check-release.sh`. | `988f981b`, `44841a91`, `2ce85565`, `e0182281`, `d12ed8de`, `473d669d`, `8fbfe10f`, `e1c832d9`, `0bc338bf` | From a clean clone, after `pnpm install --frozen-lockfile`: `src/scripts/check-release.sh` (on a NixOS host `--bundles deb,rpm`: the AppImage step needs FHS paths). It refuses a dirty tree, builds the wasm guests, `witm`, `icanhazd` and `icanhaz`, the tray and eznote in release by the commands a maintainer runs (its header lists them), starts each once (the two Tauri apps under the display, failing on a blank web view) and fails if `git status --porcelain` is not empty after. | landed; Opus-built; the gate passed from a fresh clone at another path (26 min warm, tree clean after) and in the worktree (19 min); `check-icanhaz.sh` (42, 27, 137, 26, 190; 21, 8, 5, 3, 3) and `check-witmproxy.sh` (540, 547 with `remote`, 10, packaged) pass on it. Here: deb and rpm bundles for both apps; AppImage fails on this NixOS VM for both (SESSION.md) |
| A2 | **The database key (question 10).** A new database's key goes to the native keychain when one is reachable, else a `0600` key file: `--db-key-source auto|keychain|file`, `auto` the default. "Reachable" is a probe of at most 2 s (a write read back and removed; on Linux no session bus, no Secret Service or a locked collection count as not reachable; it never waits on a prompt). One function decides, under the marker's `flock`, and writes the marker before the database is first opened, so `witm run` and `witm plugin add` cannot disagree. Said once at info by whichever process creates the database ("the database's key: a key file at …: no session bus"). A service at boot gets the file for a new database, and so does one installed from a desktop: `witm service install` creates the key in the file unless `--db-key-source` is given (the critique: it had recorded `keychain` in the installing session, which the service could not read at boot). Every keychain read gives up after 2 s. An existing database follows its marker; one recorded as `keychain` that finds none fails with one error naming the fix, and never makes a second key. `witm db key show` (where, never the key) and `witm db key move --to file|keychain` (verified by opening the database with the key read back; the old copy removed last). ([install.md](install.md)) | `7da0b152`, `8168053c`; after the critique `764914cb`, `90d63702`, `4565d82e`, `7cf095cf`, `f886c74a`, `d14b444e` | `src/scripts/check-witmproxy.sh` (`tests/fresh_install.rs`: both orders under `file`, a fake keychain and `auto` with none; the one error; the move both ways and with a failure between its steps). By hand, with `HOME` naming an empty directory: `witm plugin list --user` (the info line), `witm db key show --user`. On a desktop: install.md's three commands | landed; Opus-built; gated (witmproxy 556, 563 with `remote`, 11, packaged; `ezdb` 11); **the real Secret Service and the macOS Keychain were not exercised here** (this VM has neither): the keychain is behind a trait with an in-process fake; critiqued (15 findings, below) and fixed |
| A3 | **`auto` steps down from a daemon that is gone (question 12).** Design: [modes.md, "Mission 8: a daemon that is gone"](modes.md#mission-8-a-daemon-that-is-gone-auto-steps-down). The daemon that serves the well-known socket writes an install record beside it (`daemon.json`, `0600`: the programs that start it); at a proxy's start, with a recorded binding and no answer on the socket, the daemon is **gone** only if its identity file or every program the record names is definitely absent. Every doubt (no record, a malformed one, a home others can write, any error that is not "no such file") is an outage, as before. Gone: one warning, the pin and the saved copy of that daemon's grants removed, and `auto` resolves as a fresh directory does (a child, or none). **Grants are asked again**: a start whose binding changed (stepped down, stepped up, or bound for the first time with plugins installed) asks the new daemon, in the background, for each installed plugin it holds nothing for, as `plugin add` does: a child answers by the install, the user's daemon asks its human. What a daemon already holds stands as it holds it (a daemon that comes back serves what its own store has). After the critique: a missing home counts only under a parent that passes the same checks, a dangling symlink in the home's path is a doubt, and the record lists every path that starts a daemon there (the executable, `PATH` spellings that resolve to it, `$APPIMAGE`, `ICANHAZ_INSTALLED_AT`, the surviving programs of the record it replaces), so an upgrade does not read as an uninstall. A closed tray leaves its program on disk, so the revocation hole mission 7 closed stays closed. | design `e1474474`; `bfce43b0`; after the critique `af4f3466`, `f44467ce`, `7e093f7f`, `fabaf878`, `60b86302`, `de29d7df` | `cargo test -p witmproxy --lib -- modes_tests::auto::` (after `cargo build -p icanhaz-host --bin icanhazd`: the tests start that binary); by hand (modes.md, "As built"): start a copy of `icanhazd` in a temporary `ICANHAZ_DATA_DIR`, `witm run --user` ("auto resolved to the user's daemon"), stop the daemon and restart witm (an outage), remove the copied program and restart witm (the warning, a child) | landed; Opus-built from the design; the step-down test failing first; gated (icanhaz 426 lib, 40 integration). The builder found that no start asked any daemon again for an installed plugin's grants (true of stepping up since mission 7): built in the fix round. Limits, said: the daemon keeps no record of a revocation, so a plugin *all* of whose grants were revoked there is asked for again at a changed binding; a daemon started only by a path an upgrade removes, on no `PATH`, reads as gone unless its unit sets `ICANHAZ_INSTALLED_AT` |
| A4 | The four plugin-pages tests: an ordinary SNI beside the reserved one in the transparent test; a table of the content-type rule (exactly one header, the media type without regard to case, every parameter `charset=utf-8`); a `true`-scoped plugin is not run for another plugin's page, in either direction; a page path with a dot segment (raw or `%2e`), `%2f`, `%5c`, a backslash, `%00` or an empty segment is the fixed 404 before the plugin sees it (after the critique: the first version passed them through with the spelling sent), a trailing slash passes, a 4 KiB path is the 404, and none reaches another plugin or route. | `31bb3255`, `25ffce4c` | `cargo test -p witmproxy --lib -- pages_tests` | landed; all four passed at once; the critique's mutations fail each; the host now refuses the odd paths |
| A5 | **A spent budget says so, and a provider's error says the model cannot be reached.** First W2, which made the plugin WIT bump cheap: the daemon keeps **one current declaration per world** of an application ([provided.md, "Mission 8"](provided.md#mission-8-several-current-declarations-per-application-w2)); witmproxy declares its plugin world and `witmproxy:host` apart, so the host world's digest moves only with `host.wit`; the gate's equality check is untouched. Then the plugin WIT `0.0.10` with `budget` and `unreachable` in `annotation-status` ([annotate.md, "Mission 8"](annotate.md#mission-8-budget-and-unreachable)): the gate evaluates a refused scope once more with the grant's counters at zero, and if that admits the refusal is the spend's; a provider's error frame is told from a reply that could not be used; a background task that lost icanhaz ends `unreachable` instead of staying `pending`. ytfilter says "its budget at icanhaz is spent" (no "today's": the daemon cannot say which counter refused, and a lifetime cap has no tomorrow) and "the model cannot be reached", with their partial forms. Browsing is unaffected. | designs `24b1ae81`; `512173b9`, `029e910b`, `b6b78968`, `7eb10743`, `fe4a32c9`, `2107299a`, `b4618708`, `d42353d7`, `5ed1b8fd`; after the reviews `60c67565`, `8a07746c`, `d694855a`, `f9de402d`, `85796f55`, `46b272f8`, `2f5a7c2e`, `05deafbe`, `a040d948`, `926c1cf0` | `cargo test -p witmproxy --lib -- a_host_grant_made_under_plugin_0_0_9 --nocapture` (prints the plugin world's two digests and the host world's one; the grant made under 0.0.9 still reads after 0.0.10); `cargo test -p witmproxy --lib -- a_spent_budget a_provider_answering_500 a_storage_grant_stops_once`; `src/scripts/check-icanhaz.sh` (`applications_worlds_tests.rs`: the property over 200 random declare orders). Live: `docs/agent-2026-11-13/live/notice.sh up`, `look "<query>" <name>`, `budget`, `look` again (needs the provider key and the network) | landed; Opus-built from the designs; the W2 tests failing first; gated on the final code (icanhaz 524, witmproxy 1166, ytfilter 78, noshorts 45); **verified live** (below); critiqued and host-reviewed (m95), fixed. A plugin compiled for 0.0.9 is not loaded and must be rebuilt, as at the last bump: `witm run` and `witm plugin add` name it and the WIT it was built for, `witm plugin list` shows "not loaded: built for witmproxy:plugin@0.0.9" (for ytfilter that is YouTube unfiltered with no notice: the plugin that would show it is not running). A proxy newer than its daemon: the host world is declared first and the plugin world last, so a mission-7 daemon (one declaration an application) keeps the plugins' grants and loses only `witmproxy:host`, said once. The daemon's own annotate interface keeps its four statuses: the two reasons travel as fixed prefixes of `detail` (question 16). A budget smaller than one request reads as spent. One stop, once: a grant another program held on `witmproxy:host` under the combined declaration stops at its first call after the upgrade and is asked again |

### B. icanhaz, the tray app

Checked in the release tray under Xvfb (shots `B*`, before and after);
the builder's note, with what is true about components (B3) and the
list of what still says witmproxy (B6), is [tray.md](tray.md). Typing
into the WebKit window does not work on this Xvfb, so the shots show
values that were already stored.

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| B1 | Text of several lines in the settings. No new kind in the shared settings WIT (`ezco:ezcap/forms`): applications declare against that package and held grants name its digest, so a new case would have stopped them (W2's hazard). A field is marked `multiline` on the daemon's side, beside `private`; values stay plain text, so stored ones read as before; 64 KiB at most. Multi-line now: annotate's `labels`, `heuristics`, `rules`, `policy`, `goals`, and inference's `models` (one a line; commas still work). The tray draws a text area; the CLI takes `name=@file:PATH` and prints one value exactly with `--field`. | `1f37ef23`, `a99c958d`, `e97fc330`; after the reviews `98ff5e13`, `e66c0bcd`, `ba345481`, `0fc0a660` | `icanhaz capability configure annotate default labels=@file:labels.txt`, then `icanhaz capability settings annotate --field labels` (byte for byte, the last newline included); `B1-labels-{before,after}.png`, `B1-policy-after.png` | landed |
| B2 | annotate shows that it relies on inference: read from data (its component imports inference's interface), so the capability list says "relies on" and, on inference's page, "used by", linked both ways. annotate's page names the model it will ask and the backend that serves it, by the annotator's own lookup, and says so in a warning colour when no backend serves it. A blank `model` is annotate's own default (`claude-haiku-5-5`), not inference's first: that is what the annotator does. | `45aacb72`; after the reviews `b6c36fc3` | open annotate in the tray; `B2-annotate-{before,after}.png`, `B2-annotate-served-after.png`, `B2-inference-after.png` | landed |
| B3 | **Capability or component: the answer is below.** Components are titled by what they provide (one function on the daemon's side, used wherever a component is named); a shipped one reads "inference provider", never the capability's bare name, and one somebody added that exports the same interface reads "inference (not shipped, 3f2a…)": "shipped" comes from the daemon's own table of hashes, never from the component. Each capability names its provider ("through the inference provider (shipped with icanhaz)"; `watch` and `workspace` say "with a filesystem grant" first; "no provider installed" as a warning). The capabilities' list opens with what can be granted; under "components" the seven shipped ones are one quiet line that expands, and a component somebody added is a full row. The lookup bug behind `watch` is fixed. | `ba281f7e`, `7104a40b`; after the reviews `80772bc9`, `58afc187`, `c412f5d6`, `871fd5be` | `src/scripts/check-icanhaz.sh` (the table test over the seven shipped components); `B3-list-before[-2].png`, `B3-list-after.png`, `-2`, `-3` (expanded), `B3-component-{before,after}.png`, `B3-watch-after.png` (the after-shots retaken from the final build) | landed |
| B4 | "— consent" is gone from the window title, `index.html`, the heading, the tray's tooltip, both notification titles and the broker's fallback page. | `b0279ee1` | `B4-title-{before,after}.png` | landed |
| B5 | **Models can be discovered, for Anthropic and OpenAI-compatible backends: the answer is below.** A "discover" button beside `models` and `icanhaz capability models <backend>`, the operator's only. | `dd614bbf`, `c84c00c1`, `43e547e5`; after the reviews `8266c575`, `7f770bdb`, `a019f176`, `86ecc64a`, `604c54f3` | `icanhaz capability configure inference work kind=anthropic base_url=https://api.anthropic.com api_key=@env:ANTHROPIC_API_KEY models=claude-haiku-5-5`, then `icanhaz capability models work`; `B5-models-before.png`, `B5-discover-list.png`, `B5-discover-added.png` | landed; **the real endpoints were not called** (below) |
| B6 | icanhaz speaks of applications. Mentions of "witm" under `src/apps/icanhaz` went from 639 in 84 files to 40 in 12: UI text, messages, comments, docs, the daemon's own WIT comments (no component's bytes moved: `build-wasm.sh --check`) and tests say "an application" (the tests' application is `proxy`). No code matched on the name; nothing on the wire was renamed. **The `icanhaz witmproxy` subcommand is gone, with no alias** (the maintainer's decision, m94): it is `witm host plugins` and `witm host storage get|set|delete|keys --plugin <subject>`, a client of witmproxy's own interfaces through the daemon, asking for its grant as any program does; the icanhaz CLI no longer compiles against witmproxy's WIT. Its generic replacement, `icanhaz call`, is below. | `e2d1f1ca`, `fc579433`; after the reviews `978447f2`, `56502455`, `8ebdc048`, `b921226b` | `rg -ci witm src/apps/icanhaz`; tray.md lists what stays and why; `witm host plugins`, `witm host storage keys --plugin <subject>` (witmproxy's README) | landed; what stays: a comment in an applied migration (its checksum is checked when a store opens), `next.md` (the pairing's own roadmap), and the notes that record the move |

Also from B: `src/scripts/check-tray.sh` (typecheck, fmt, clippy and the
tray crate's tests: the tray was in no gate) and `check-release.sh
--only tray|eznote|witm|icanhaz` (`3c0e2e6b`). B's gates on its last
commit: `check-icanhaz.sh` (43, 27, 139, 26, 202; 21, 8, 5, 3, 3),
`check-tray.sh` (11), `check-release.sh --only tray --bundles deb,rpm`
and `--only icanhaz` (tree clean after each), `check-witmproxy.sh`
(540, 547 with `remote`, 10, packaged).

**B3, what is true.** (1) Every component was titled "root" because
that is the name the build toolchain gives a component's world; it says
nothing about the component. (2) A capability is something that can be
granted. Four of the listed ones are grant kinds the daemon enforces at
a gate of its own (filesystem, process, terminal, inference); `watch`
and `workspace` are not kinds but interfaces used with a filesystem
grant; `annotate` is a capability provided wholly by a component, with
the daemon's own settings (the tray had listed it under "from other
hosts"). (3) A component is code (WebAssembly, kept by hash) that
provides a capability's interface; adding one grants nothing. (4) The
tray found a capability's provider by the gate a component imports, and
there is no `gate-watch`: so `watch` and `workspace` showed none while
filesystem listed all three. A lookup bug, fixed: a capability's
provider is the component that exports its interface.

**B5, can the list be discovered.** Yes where the provider lists its
models: Anthropic (`GET /v1/models`, paged) and OpenAI-compatible
backends (`GET <base>/models`); `echo` has none. Discovery runs at the
operator's action only (the tray's button, the CLI on the daemon's own
socket; a page, a peer, an application and a loopback TCP caller are
refused before anything is asked), with the backend's stored key and
URL through the daemon's HTTP client; it stores nothing; it stops at
10 s, 5 pages, 500 ids or 1 MiB a page and drops an id with control
characters, markup or spaces. The form is never blocked; ticked models
are appended to what was typed, and a typed model the provider did not
list is kept. **Tested against local fakes only**: this VM's egress
proxy puts the real key on `POST /v1/messages` and nothing else, so a
real `GET /v1/models` cannot authenticate from here. One thing to check
with a real key: Anthropic's page now shows `Authorization: Bearer` and
a newer API version; discovery sends what the messages call sends
(`x-api-key`, `2023-06-01`).

**A5, the live check** (2026-11-18 02:05 to 02:12Z; the final code's
binaries, an empty data directory, `plugin add` then `run`, `auto`
resolving to a child; Chromium on the real site, the real model).
The fresh database logged "the database's key: a key file at …: no
session bus" (A2). A search with the filter on: no notice, ten model
calls, nothing removed by the solo confirmations. Then annotate's model pointed at a backend whose provider
(a local fake) answers 500: after the background task ended the page
said **"ytfilter is off: the model cannot be reached."**
([shot](shots/m8-notice-unreachable.jpg)). Then the model set back and
the inference grant narrowed to `state.day_tokens < 1`: "ytfilter is
off: today's budget is spent.", twenty results listed as YouTube sent
them. After host review m95 the sentence promises no tomorrow; run
again at 03:36Z on the final code, from an empty directory, the budget
narrowed before any call (nothing spent, a budget smaller than one
request): **"ytfilter is off: its budget at icanhaz is spent."**
([shot](shots/m8-notice-budget.jpg)), twenty results listed, no model
called. The real provider's own
error was not provoked (it would have cost a failed real call each
time); the 500 came from the fake, through the same client.

### `icanhaz call` (the maintainer's decision, m94)

After the host review of B6 the maintainer decided both: the
`icanhaz witmproxy` subcommand moves to `witm` (B6's row), and icanhaz
gains a command that names no application.

| what | commit | how to try it | state |
|---|---|---|---|
| `icanhaz call <application> <interface> <function> [args…]`: whatever a registered application serves through the daemon, with no compiled stubs. The types come from the application's current declaration at the daemon (`declared-wit` on the operator interface: a read of types, no grant); arguments and results are written in WAVE (JSON has no faithful form for a variant, a nested option, a `u64` or flags); a function that takes or returns a resource or a stream is refused with a sentence before anything is sent; the grant is asked as any caller's and always released; 5 s to connect, 120 s for consent, 30 s for the call; arguments at most 1 MiB, results 4 MiB; exit 2 on a refusal, 3 on a deadline. Design and "As built": `src/apps/icanhaz/docs/call.md`. | design `1ba67882`; `fa4bea80`, `1631b1d6`, `31757036` | `src/scripts/check-icanhaz.sh` (a fixture application, `shapes`, echoes every shape back: a string with an escape, `u64` and `s8` at their bounds, `list<u8>`, a record, a variant, an option of an option, flags, both arms of a `result`; consent refused and unanswered; a stalled provider; a 5 MiB result; `declared-wit` over loopback TCP refused). Against a real `witm run` with a child (witmproxy's README): `icanhaz call witmproxy witmproxy:host/plugins installed --daemon unix:<instance root>/icanhaz/icanhazd.sock`, and a plugin's storage with `--pin <subject>` | landed; Opus-built from the design in 20 minutes; gated (43, 27, 141, 30, 221; 21, 10, 5, 3, 3); no component's bytes moved (`build-wasm.sh --check`) |

### C. markdown-editor

Each item: a "before" shot from the untouched tree, the change, a test
that measures (failing first), an "after" shot. Demo in Chromium.

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| C1 | The shown first tab's left border was cut in a pane head: the tab sits 1px before its icon column and that pixel fell outside the clipping strip. The strip (codeblock's `tabStripStyles`, once) reaches out a pixel and pads it back; nothing moves. | `3f5db678` | `cd src/typescript/markdown-editor && ./node_modules/.bin/vitest run src/lib/workspace/pane-bar.test.ts src/lib/editor/extensions/code-tabs.test.ts`; shots `C1-head-first-active-{before,after}.png` | landed |
| C2 | Tab names, the lights and the theme switch on one line in the demo's title bar: they were 5px apart (controls centred at 20px of a 40px bar, names at 25px). The tabs are centred in their own bar, so the demo's bar is now the tabs' height (35px, `--ezco-mde-head-height`). Within 0.1px. | `1a34692a`, `dba9d229` | the test in `pane-bar.test.ts` that builds the demo's window; `C2-titlebar-{before,after}.png` | landed; eznote's bar is D2 |
| C3 | "Nested list to …" left the block action menu and is in the selection menu's list section, when the selection is in or over a nested list. | `c4ad6a13` | select inside a nested list in the demo (`pnpm dev`), open the selection menu; `C3-selection-menu-after.png`, `C3-block-menu-after.png` | landed |
| C4 | No panel draws a heading: the outline's "Document", the file tree's whole head ("Files", its toggle and two buttons: New note, New folder, Rename and Delete are a row's menu, by right click, Shift+F10 or the menu key), the links panel's "Linked from" and "Not written yet" (a hairline between the two lists). History and comments had none. Each keeps its `aria-label`. | `8e94142d` | `vitest run src/lib/editor/visible.test.ts -t heading` (the file's "a comment's thread" case fails more often than not, on mission 7's tip too: Unfinished); `C4-rail-*`, `C4-links-*` | landed; the share and AI *dialogs* keep their titles (dialogs, not panels: say if they should go too) |
| C5 | The Files panel redesigned as one of the chrome's lists: the menus' rows (new `--ezco-mde-row-*` tokens the context menu now uses too), 13px chrome type, one chevron a folder, a fixed 16px step a level, the Nerd Font icons, the menus' hover, an accent ring for focus, the open file filled with the accent as the outline marks its heading, long names ending in an ellipsis, one quiet line for an empty vault. | `c280ff76` | `C5-files-{wide,narrow}[-dark]-{before,after}.png`; the file tree's tests in the editor's suite | landed |
| C6 | The pane bar with no room, in three stages: tabs at their natural width (capped), then shrinking together with an ellipsis down to a floor (the shown tab, which is the field, last and to a higher floor), then the strip scrolls sideways with faded ends, the shown tab always brought wholly into view. "+" stands outside the scrolling part and never over a tab. Scroll, not a menu: the strip scrolled already and the palette lists tabs. The room a host reserves in a top pane's head is the library's contract now (`--ezco-mde-head-inset-start/-end`, `createWorkspace({ chrome: 'window' })`), not the demo's private CSS. A code fence's strip keeps scrolling as before (a floor would widen names like `js`). | `baea7391` | `vitest run src/lib/workspace/pane-bar.test.ts` (five widths from 1400 to 360, five tab sets, the shown tab first, middle and last, insets on and off, two panes, a long path typed: no two boxes intersect, "+" over no tab, nothing in the reserved room); `C6-*-{before,after}.png` | landed |

C's gates on its last commit: `pnpm typecheck`, `pnpm build`, eznote's
build and tests; the whole Chromium suite 1367 passed, 5 failed (three
pass alone; two are `codeblock-shadow`'s stand-in cases, which fail on
mission 7's tip too: SESSION.md); the tab and nested-list scenarios in
Chromium and Firefox (68 of 68, 2 of 2 each).

### D. eznote

Checked in the release build under Xvfb (shots `D*`); the page's layout
is measured in a new browser suite of eznote's own
(`vitest.browser.config.ts`).

| # | what | commit | how to try it | state |
|---|---|---|---|---|
| D1 | Every editor feature is on. Comments were off behind the library's switch: eznote calls `enableComments()` before any editor is made. Left off, with the reason, in the README's table: sharing and live mode (the Tauri shell has no transport to the peers) and prose actions (no model host). No CSP or fs-scope change was needed. | `226f48b4` | `src/apps/eznote/README.md`, the features table; `D1-comment-after.png`, `D1-history-after.png`, `D1-tree-after.png`, `D1-backlinks-after.png`, `D1-settings-after.png`, `D1-doodle-after.png` | landed; an embed's player was not loaded here (this network re-signs TLS) |
| D2 | One title row, as in the demo: eznote's separate `.titlebar` is gone, the workspace takes `chrome: 'window'`, the macOS lights' room and the theme toggle lie over the top panes' insets. The window moves by a press on the row's empty part (one listener that decides by what was pressed; a tab, the field, "+" and the toggle never move it), a double press maximizes. | `d46e1e7d` | `cd src/apps/eznote && ../../typescript/markdown-editor/node_modules/.bin/vitest run --config vitest.browser.config.ts` (C6's rules and C2's centre line at 900, 700 and 480px); `D2-{before,after}[-dark].png` | landed; checked under openbox: a drag on the strip's empty part moved the window, a drag on a tab did not |
| D3 | **Why wheel scrolling is laggier than the demo in a browser**: not explained here, and not fixed here; the answer below and `src/apps/eznote/docs/scrolling.md` say what was measured and what the maintainer can run. One thing of ours that could matter on a desktop with a GPU was removed: each code window's tab strip held a non-passive wheel listener (a 20-fence note had 20), now there only while a strip overflows. | `0eaf65e0`; after the reviews `b834c470`, `cf1f9679`, `c5d41003`, `fb3f5957` | `src/apps/eznote/scripts/measure-scroll.sh $(which eznote) --compare` (X11, or `GDK_BACKEND=x11` on Wayland; needs `xdotool` and `jq`): wheel against a dragged scrollbar, smooth scrolling on and off, over equal distances; `EZNOTE_WEBKIT_SMOOTH_SCROLLING=0 eznote` | landed; no frame time moved *here* (no GPU, no vsync, no compositor) |
| D4 | On Linux the row of tabs is the title bar and no default mode shows a title. `client` (when `XDG_CURRENT_DESKTOP` names GNOME, Unity, Budgie, Pantheon or COSMIC): the window gets an empty GTK title bar before it is first shown, so GTK keeps its own frame, and the app draws the window controls in the order and on the side `gtk-decoration-layout` gives (re-sent when it changes; logged once at start). `plain` (everything else, after host review m92): no frame at all, the same controls drawn by the app, Tauri's own edge resizing for frameless windows. `system` only by `EZNOTE_DECORATIONS=system`: the compositor's frame and title, no controls of the app's. GTK's frame follows the app's theme. The window's title (a task switcher's) is the vault's name alone: "eznote — eznote" was the format "eznote — <vault>" with the default vault folder named `eznote`. macOS and Windows unchanged. | `c47fe069`; after the reviews `1c8b7f74`, `9e554a98`, `22316e25`, `70db6781` | `EZNOTE_DECORATIONS=client eznote`, `EZNOTE_DECORATIONS=plain eznote`, `EZNOTE_DECORATIONS=system eznote`; `D4-client-gnome-after.png` (close only), `D4-client-ubuntu-after.png`, `D4-client-start-dark-after.png`, `D4-plain-after.png`, `D4-system-after.png` (under openbox) | landed. **Not seen here, to check on the desktop**: under mutter, `client`'s shadow and resize by the edge (under openbox with no compositor the edge did nothing in `client`; it resized in `plain`), a double click on the row maximizing (it does not under openbox in either mode, nor would Tauri's own drag region there), the layout following GNOME Tweaks live, a Wayland session. In `plain` the window's resize edge overlaps the right pane's scrollbar by its outer pixels (SESSION.md) |

**D3, the answer.** Not explained here and not fixed here; this is what
was measured, and one command for the desktop. (1) The page's own work
per scrolled frame is small: in Chromium no forced layout and no long
task; in WebKitGTK the main thread ran 3 to 5 ms late a frame at the
median and 7 to 9 ms at the 90th percentile, against a 16.7 ms frame.
That explains no drop in frame rate. Most of the work is CodeMirror
measuring each visible code window on every scroll event. (2) Ours, and
removed: a non-passive wheel listener on every code window's tab strip,
which can keep an engine from scrolling off the main thread over it;
whether WebKitGTK does scroll these panes off the main thread on a GPU
was not read or seen here, so this is a hypothesis, not a fix. (3) The
platform's: WebKitGTK's smooth scrolling is on by default and neither
wry nor Tauri changes it. Over equal distances (about 3,000 px, three
passes):

| run | scroll events per 1,000 px | lateness a frame (median / p90) | main-thread ms per 1,000 px |
|---|---|---|---|
| wheel, smooth scrolling on | 31 | 4-5 / 7-8 ms | 133-163 |
| wheel, smooth scrolling off | 13 | 3-4 / 7-8 ms | 103-126 |
| the scrollbar dragged | 23 | 1 / 6-8 ms | 60-62 |

Per frame, smooth scrolling costs the same; per distance, about a fifth
more. A dragged scrollbar does less than half the main-thread work of
the wheel for the same distance, which fits "dragging is smoother" but
does not prove it. (4) Not comparable, and not compared: Chromium's
figures (synthetic events) and WebKit's (`xdotool` notches). (5) Not
concluded: absolute frame rates (llvmpipe, no vsync, no compositor) and
anything about a real GPU. **To run on the desktop**:
`src/apps/eznote/scripts/measure-scroll.sh $(which eznote) --compare`
prints the table above for his machine; then
`EZNOTE_WEBKIT_SMOOTH_SCROLLING=0 eznote` to feel the difference,
`WEBKIT_DISABLE_COMPOSITING_MODE=1 eznote` for the software path, and
`WEBKIT_DISABLE_DMABUF_RENDERER=1 eznote` (the NVIDIA workaround).

### Mission 8's reviews, and where each finding went

One fresh Opus critique a group (C+D, B, A2 to A4, and one more for A5, the authorization core), each with mutations of the
product code to see which tests fail; the operator's reviewer read the
landings on the host (m92: C and D; m93: B; m95: A5). Each finding was verified first
and landed as its own commit, a test failing first where one could.

| finding | what | commit | state |
|---|---|---|---|
| host m92 H1 | "Nested list to …" could not be reached from the keys | `fdaa4176` (Shift+F10 or the menu key opens the selection menu wherever there is a selection; the palette lists the conversions) | landed |
| H2 | at 360px the strip's fade covered the shown tab's left edge (C1's defect again) | `80fe0121` (the shown tab is capped at the strip less both fades; C1's painted-pixel check at 360px) | landed |
| H3 | a double press maximized on the second press on every OS | `c1712ff2` (Tauri's own drag-region logic ported per OS: on macOS on release, cancelled by movement) | landed; a double click maximizing was not seen under openbox (D4's row) |
| H4 | `server` mode still showed a title bar with a title | `1c8b7f74` (`plain`: no frame, the app's controls, edge resizing; `system` the opt-out; the title is the vault's name alone) | landed; the lead's design changed here |
| H5 | the "GNOME" shot was Ubuntu's layout | `9e554a98` (mislabelled: that run set no layout; shot again with `appmenu:close`; the parsed layout logged once) | landed; no Wayland session and no mutter was run |
| H6 | a light GTK frame around the dark theme | `22316e25` | landed |
| H7 = critique 5 | scrolling.md concluded more than it measured | `b834c470` (rewritten; equal distances; one command) | landed; the answer above is the corrected one |
| H8 | shrunk tabs showed two letters | `faa573c6` (the floor is four characters of text and the ellipsis) | landed |
| H9 | a scenario was relaxed: a click on a shrunk tab at the strip's very end still moves the strip under the pointer | tried (room at the strip's end), reverted: the jump stayed | **open** (Unfinished): the scroll has to be held across the switch |
| H10 = critique 1, 8 | New note and New folder only in a context menu; outline and tree run together; a right click with nothing to offer cancelled the browser's menu | `1d8f5c29` (a quiet "+" at the tree's top on hover or focus, always on touch; an empty vault's line focusable; "New folder" in the palette; a hairline between rail panels) | landed |
| critique C+D 2 | eznote's browser layout suite ran in no gate (CI's eznote job ran no test at all) | `ca3b8452` (`test:browser`, `test:all`; CI runs `test:all`) | landed |
| 3, 4, 9 | mutations that survived: the wheel listener never checked to come off, the one-end fades unasserted; a fixed 150 ms wait | `cf1f9679`, `a66bde78`, `44071c63` | landed |
| 6 | `measure_report` always registered, printing unbounded text | `c5d41003` (only while `EZNOTE_MEASURE` is set, one line, 64 KiB) | landed |
| 7 | a missing decoration layout read as "no controls" on change | `70db6781` | landed |
| 10 | a selection over a nested list was not offered the conversion | `3a17f098` | landed |
| critique A 2 (older code) | `-v` printed the database key (`PRAGMA key = '…'` in sqlx's statement log) | `764914cb` (no statement of a database connection is logged; the test captures the log) | landed |
| A 1 | `witm service install` recorded `keychain` for a service that cannot read it at boot, and a keychain read had no bound | `90d63702` | landed |
| A 7 | `db key move` could delete the real key (a stale record, an existing target, an undo that removed what it had not made) | `4565d82e` (the recorded key must open the database first; no target is overwritten; undo only what the call created) | landed |
| A 3, 4, 5 | three ways "gone" was concluded wrongly: a dangling home symlink, a missing home under an unchecked parent, an upgrade removing the recorded program | `af4f3466`, `f44467ce`, `7e093f7f` | landed; the lead's design amended (modes.md, "After the critique") |
| A 6 and the builder's finding | a returning daemon's grants were said to be "asked again" and are not; no start re-asked an installed plugin's grants | `de29d7df` (a start whose binding changed asks for what the daemon lacks; the words corrected) | landed |
| A 8, 10 | a socket that accepts and never answers; a step down cut between its two removals | `fabaf878`, `60b86302` | landed; one mutation still survives (a Unix `connect` never waits on Linux, so the timeout branch cannot be produced here) |
| A 14 | page paths with `..`, `%2f`, `%00` reached the plugin | `25ffce4c` | landed |
| A 11, 12, 13, 15 | the marker not written atomically; an explicit source against the record ignored silently; the probe writing to a locked collection; `.context()` | `7cf095cf`, `f886c74a`, `d14b444e`, `799137e3` | landed; 13 against the fake only (no Secret Service here) |
| critique B 1 = host m93 H1 | an Anthropic-kind backend answering a redirect received the key at the other host (`x-api-key` is not stripped across hosts), for discovery and for completions | `8266c575`, `7f770bdb` (the provider client follows no redirect; a 3xx says "redirected to <host>"; 302, 307, 308, both kinds, the second host sees nothing) | landed |
| B 2 = H2 | `name=@file:PATH` kept a key file's last newline: every call failed | `98ff5e13`, `e66c0bcd` (one trailing newline stripped unless the field is multi-line; a control character in a single-line or secret field refused at the daemon) | landed |
| B 3, 4 = H3 | "the shipped one first" was sorted by title, which a brought component could share: it could be named as the provider and lend its gate to the page's words; "via" showed two identical names | `58afc187`, `80772bc9`, `871fd5be` (by the daemon's table of hashes; a title a shipped one cannot share; the page's two lists reworked) | landed |
| B 5 | the "world name an author chose" branch could never fire (the decoder names every world `root`) | `c412f5d6` | landed; tray.md corrected |
| B 6 = H6 | discovery's error line quoted the provider's own strings | `a019f176`, `86ecc64a` | landed |
| B 7 = H7 | mutations that survived; B1's tests passed without B1; the tray's side untested | `3e3f391d`, `ba345481`, `58afc187` (`capability_view::views`, a pure function with a table test), `604c54f3` (the tray's first DOM test) | landed |
| B 0 | A3's install-record line in the tray, never compiled | `29f69632` (compiled, tested, seen in the release tray: `daemon.json`, `0600`, the tray's own program) | landed |
| H4 | the discovery list was not accessible (inside a `<label>`, unnamed checkboxes) | `604c54f3` | landed; the DOM test was written against the new markup, not seen to fail on the old |
| H5 | the warning failed contrast in light mode; B2's wording | `b6c36fc3` (5.9:1 on white, "warning:" in the text) | landed |
| H8 | witmproxy still named in the daemon's WIT comments and by A3's new lines; the `icanhaz witmproxy` subcommand | `56502455`, `b921226b`, `8ebdc048`, `978447f2` | landed; and m94: `icanhaz call` |
| H9 | `settings --field` and dotted instance names, several instances, private fields | `0fc0a660` | landed |
| H10 | discovery asks the saved backend while the button follows the unsaved draft | not done | **open** (Unfinished) |
| critique A5 1 | dropping the gate's digest equality failed no test | `60c67565` (one function, `Served::admits_grant_of`, called by the host's gate and the broker's tests; a grant on other bytes of the same signatures is refused by the gate; the mutation now fails four tests) | landed; nothing else stops an old grant at the switch (the critique's run had a stale `icanhazd`) |
| A5 2 | the property never kept a superseded declaration alive, so a `current_for` that ignored the world passed it | `d694855a` (its steps take and hold grants) | landed |
| A5 3 | a function kind could resolve to another world than its interface: consent asked for something nobody serves (the gate stopped the call) | `8a07746c` | landed |
| A5 4 = host m95 H3 | the design said a request too large by itself is not a budget; the code says it is; "today's budget" could be false | `f9de402d`, `2f5a7c2e` (the code stands: a refusal is the budget's when the scope admits with every counter at zero; the sentence names no day) | landed |
| A5 5 = H4 | a plugin built for 0.0.9 got a linker error naming no plugin | `85796f55`, `05deafbe` | landed |
| A5 6, 7 | restore did not check a stored declaration's digest against its bytes; routes recorded outside the declaration's lock | `46b272f8`; SESSION.md | landed; the race is older, availability only |
| m95 H1 | a new witmproxy against a mission-7 daemon lost every plugin grant, silently | `a040d948` (host world first, plugin world last; an old daemon is told by one question it answers differently, and said once) | landed; tested at the broker's level and against a new daemon, not against a mission-7 binary |
| m95 H2 | a world, once declared, never retires (eight in an application's lifetime; a renamed world's names stay grantable against old bytes, unserved) | `926c1cf0` (next.md, with the rule to build) | built in mission 9 (U3: `f84f07e4`, `f28c8cb7`, with its own tests and a critique before it landed) |

### Mission 8: the final pass and the last gates

**The final pass.** A fresh Opus subagent, which built none of this,
cloned the branch to another path (at `c48f8cd2`, before A5's fix
round), ran the release gate, then followed the "how to try it" column
literally with the release binaries and empty data directories. Its
notes are not in the repository; this is what it found.

The release gate passed from the clean clone in 32.5 minutes cold (the
wasm guests 138 s, `witm` 540 s, `icanhazd` and `icanhaz` 348 s, the
tray 687 s, eznote 192 s; deb and rpm for both apps; both windows up;
`git status --porcelain` empty after).

Worked as written: A2's lines on an empty home (the info line, `db key
show`, the refusals with no keychain); A3's by-hand sequence (the three
log lines, the pins file `{}` after); B1's `@file:` round trip byte for
byte; B5 against a local fake of `/v1/models` (paged, three ids,
`x-api-key` and `2023-06-01` sent); all three `icanhaz call` lines and
`witm host plugins` / `storage` against a real `witm run` with a
child; the named tests of A2 to A5 and B3 and the six `call` tests;
`check-tray.sh`; the editor's `pane-bar`, `code-tabs` and `file-tree`
suites and eznote's `test:all`; `measure-scroll.sh --compare` printing
its table; the release eznote logging `Client`, `Plain` and `System`
for the three modes, each looked at; every commit (91), screenshot,
path, anchor and flag the tables cite.

| what did not work | what was done |
|---|---|
| A clean clone cannot fetch the wRPC submodule's pinned commit (not on GitHub), and the abort left three other submodules empty | Said above table A; it is what `/work/handoff/wrpc.bundle` carries. The pin itself needs the maintainer (a fork to push it to) |
| The gate refused the clone as dirty: scratch files under `tmp/` were ignored only by the main checkout's own `.git/info/exclude` | `tmp/` is in `.gitignore` (`021759d7`) |
| The single-test lines do not compile from a clean clone (the test plugins' signing keys are generated by their Makefiles, and the `auto` tests start `target/debug/icanhazd`) | Said above table A: a gate script first; A3's line names the build |
| `visible.test.ts`'s "a comment's thread" case failed both runs | Older than this mission (one run of four on mission 7's tip); C4's line now names its own test; Unfinished |
| B1's line named an instance `rubric`; annotate has one, `default` (any name is stored as it) | The line corrected; the CLI accepting any name is in SESSION.md |
| `rg -ci witm` gave 40 in 12 files, not 45 in 13 | Corrected (A's fix round reworded five more) |
| The README's `icanhaz call` example pins a publisher that is the local signing key's | Said in witmproxy's README |
| Cosmetic: `capability settings` prints values in Rust's debug form (known since mission 7; `--field` prints them exactly); a salvo warning at every `witm run`; a help text naming an internal function | SESSION.md |

Not tried by the pass: the live line (the lead ran it: above); the gate
scripts as wholes (run by the builders on the final code: below); C3,
B2, B4, D1 by hand in a window (their tests and shots stand for them).

**The last gates**, on the final code (`926c1cf0`), under systemd units
with no provider key in their environment: `check-icanhaz.sh` 524
passed, `check-witmproxy.sh` 1166 (with its packaged check),
`check-ytfilter.sh` 78: in the A5 builder's worktree on that code
(icanhaz's and ytfilter's one commit before the last, which touched
witmproxy alone). In the main checkout on the same
code: `check-noshorts.sh` (45 passed) and `check-tray.sh` (12 crate
tests, 3 DOM tests). And once more from a clean clone at another path,
with a target directory of its own: `check-release.sh --bundles
deb,rpm` passed in 30.5 minutes (the wasm guests 133 s, `witm` 510 s,
`icanhazd` and `icanhaz` 341 s, the tray 646 s, eznote 183 s; each
binary started; both windows up) and left `git status --porcelain`
empty. The editor's and eznote's suites last ran on their own fix
round's code (unchanged since): `pane-bar` 16, file tree 17, the
selection menu 25, eznote `test:all` 3 and 11, and by the final pass.

## Mission 7 (2026-11-16): the follow-up

The maintainer read this document and decided eight things; mission 7
builds those and nothing else. The brief's order is the table's order.
Builders' commits carry the trailer of the model that wrote them (Opus
5.5); the lead's carry Fable 5.2.

| # | what | commits | how to try it | state |
|---|---|---|---|---|
| 1 | `witm plugin add` on a fresh install: `witm run` and the CLI get the database key from one function, and a running proxy writes a `0600` operator token the local CLI presents as a bearer, so either order works with no login ([install.md](install.md)) | `1e8840b4`, `9d619dc1`, `48c93a00` | `cargo test -p witmproxy --test fresh_install` (two real `witm` processes from an empty directory, both orders); by hand, with `HOME` naming an empty directory: `witm plugin add --user <plugin.wasm>` then `witm run --user`, or the reverse in two terminals | landed; Opus-built; both tests failing first; gated (421/436/428, 2) |
| 2 | `embedded` goes (the mode, the cargo feature, its tests and its gate run); the default mode `auto` finds the user's daemon by its well-known socket (directory, socket, peer uid, pinned identity, handshake), else starts a child, else runs without icanhaz and says so once, and never steps down by itself; the seven shipped components are embedded in `icanhaz-host` ([modes.md](modes.md#mission-7-embedded-goes-the-default-finds-the-users-daemon)) | design `32d5d01a`; `d528ec31`, `a66361d4`, `55c189e9`, `8b22c0b0`, `480dc674`, `3ffd633b`; `ece4be85` (an expectation moved by item 5) | `src/scripts/check-packaged.sh` (the built `witm`, `icanhazd`, `icanhaz` copied out and run in a mount namespace with the repository hidden: about 6 s, also the last step of `check-witmproxy.sh`); `cargo test -p witmproxy --lib -- modes_tests::auto::`; by hand: `witm run` with no icanhaz flag, and read the one line that says what `auto` resolved to | landed; Opus-built from the design; gated (icanhaz 416 lib, 35 integration; witmproxy 429, 436 with `remote`, 2); critique running |
| 3 | grants at a headless daemon: `icanhaz grants list/show/narrow/revoke`, `icanhaz applications list/remote`, over a new operator interface (`icanhaz:nocap/operator`) behind the one operator gate (in-process, or the daemon's own `0600` socket from its uid); a grant is named by a handle, never its token; `capability configure kind=anthropic` works ([grants.md](grants.md)) | `b2dffa5a`, `ca831fac`, `c1bb0bb3`, `2c161e38`, `85090eb6` | `src/scripts/check-icanhaz.sh` (`host/tests/grants_daemon.rs` against a real `icanhazd`); by hand against a child: `icanhaz grants list --daemon unix:<instance root>/icanhaz/icanhazd.sock`, then `icanhaz grants narrow <handle> 'state.day_tokens < 100000' --daemon …` | landed; Opus-built; gated (42, 27, 136, 26, 182; 21, 8, 3, 3, 3); critique running; `witm`'s own pointer to the socket follows in the fix round |
| 4 | what happens when a plugin fails is the operator's policy, per plugin (`witm plugin add --recovery/--breaker`, `witm plugin recovery`, the admin API, `plugin list`); a failure is: cannot start, a trap, a timeout, a limit, a returned error, a scope that errors, authority held but unavailable; four bugs in the body recording found by the design's critique fixed; what a recording costs is bounded (per frame, 16 MiB an event, 256 MiB in all, a quarter of that a tenant); a fixed 502; the breaker per tenant, plugin and host, wired: a tripped one applies the plugin's own policy without running it, so it never forwards for a fail-closed plugin; on by default for fail-open plugins only ([recovery.md](recovery.md), with the measurements) | design `7999c4e3`, after its critique `335d6311`; first pass `686499bf` … `49fcfc03`; second pass `git log --oneline e08e5e3f..4901e6f3` (17 commits, the wiring is "wire the breaker into the chain, with views and reset") | `src/scripts/check-witmproxy.sh` (`plugins/recovery_tests.rs`, `plugins/breaker.rs`, the tee's tests in `events/recovery.rs`); `src/scripts/measure-recovery.sh` (the cost table, release build); by hand: `witm plugin recovery <id> --mode fail-open`, `witm plugin list`, `witm plugin breaker reset <id>` | landed; Opus-built; the design attacked before the code (14 findings) and read by the operator; first pass critiqued (13 findings, fixed in the second); gated (500, 507 with `remote`, 8); the wiring's critique running. Not built: one proxy per instance (a second `witm run` on free ports takes over the token), an observer for a guest-streamed body's task (SESSION.md) |
| 5 | annotate: a verdict that would remove an item is asked again for that item alone, and the second answer stands; at most 8 confirmations a call; a failed one keeps the item ([annotate.md](annotate.md)) | `90f8a24a`, `f51df9d0`, `e60f2345`, `8db93a92`, `2d7e5166` | `src/scripts/check-icanhaz.sh` (`annotate_tests`: the injected batch played by a scripted backend, the bound, a stored record that starts to act) | landed; Opus-built; ten tests failing first; gated (42, 27, 136, 26, 182; 21, 8, 3, 3) |
| 6 | ytfilter: icanhaz unreachable means the feed passes untouched (nothing is filtered from the plugin's own store any more; old decision rows are never read), and when the filter is off for a reason the user would want to know the page says so: one fixed sentence, inserted as a `messageRenderer` entry in the feed's own JSON and drawn by YouTube's client ([youtube.md](youtube.md#mission-7-unreachable-means-unfiltered-and-the-page-says-so)) | design `84bc3d7b`, the probe `ab9e125b`, `348b603f`; the plugin: `git log --oneline 7c344833..f7ffec8b`; the live run `0a57a934` | `src/scripts/check-ytfilter.sh` (57, 15, 1), `src/scripts/check-witmproxy.sh` (`plugins/ytfilter_tests.rs`: the daemon stopped, the annotator revoked, a one-token budget, the cap); live: `docs/agent-2026-11-13/live/notice.sh up`, then `look "<query>" <name>`, `revoke`, `stop-daemon` (needs the provider key and the network) | landed; Opus-built; gated; **verified live in Chromium on the real site, a screenshot per state** ([youtube.md](youtube.md#the-live-run-of-the-notice-2026-11-16-2320-to-2330z)); critiqued (8 findings) and three live findings: fix round B |
| 7 | plugin pages on the proxy's own origin: `GET /api/plugins/{ns}/{name}/pages/{*path}` behind the admin API's authentication, delivered to that one plugin as a request event for `pages.witm.invalid` outside the chain, the response written by the host (status, an allowlisted content type, 1 MiB, a sandboxing CSP; every header of the plugin's dropped); a browser opens one by a five-minute ticket URL; the proxy never carries `*.witm.invalid`; ytfilter's review page moved there and nothing is answered on YouTube's origin by it ([youtube.md](youtube.md#mission-7-plugin-pages-on-the-proxys-own-origin)) | design `84bc3d7b`; `f61eb870`, `6c7712a3`, `c674a73b`, `9c76634b`, `c791e807`, `2fbdc88f` | `src/scripts/check-witmproxy.sh` (`plugins/pages_tests.rs`: a hostile page's `Set-Cookie`, redirect, CSP, script, 2 MiB body and stall; the reserved name through both proxies); by hand, with the proxy running and ytfilter installed: `witm plugin page ezco/ytfilter review`, or `witm plugin page ezco/ytfilter review --open` and open the URL it prints | landed; Opus-built from the design; all five steps; critiqued (13 findings) and host-reviewed (15: m87), fixed: a plugin in the chain can no longer forge a page request (the chain never matches the reserved host, and returning it is that plugin's failure), pages and tickets need a `pages` action and read on every tenant or the local operator, tickets are per caller and sent with no CORS, four runs a plugin, one deadline over the whole run; gated (538, 545 with `remote`, 8). **noshorts does answer on YouTube's origin** (`/__witm/noshorts/…`, an agent script in a same-origin iframe): the design said it did not; it cannot be a plugin page and stays, now answering only requests the browser marks `same-origin` |
| 8 | load-sensitive tests: one helper for "wait for this event, generously" (`test_utils::within`, 60 s), tight assertions measured from the event, clocks removed where a test could do without, kernel-picked ports, two fixed sleeps gone ([load.md](load.md)) | `git log --oneline c3ba640e..2fbdc88f -- src/apps/witmproxy/src/test_utils src/apps/witmproxy/src/plugins/perf_tests.rs` and its neighbours (ten commits titled `test(…)`) | the three gates with a release build of witmproxy looping beside them: `load.md` has the commands and the table | landed; Opus-built; **run 1 failed** (seven witmproxy tests and one of icanhaz's at a load of 28 to 65: two more tests of the same class, fixed; four ytfilter end-to-end failures, reworked by the file's owner and run five times under load), runs 2 and 3 green at loads of 18 to 52; critiqued (three tests had got looser on their own subject: tightened again, and run three times under load) |

### Mission 7's reviews, and where each finding went

Every item's code had one critique by a fresh Opus reviewer (items 1 and
5 shared one, items 2 and 3 another); the operator's independent
reviewer read the landed items on the host four times (review 12:
m81, m82; review 13: m83; review 14: m85; review 15: m87). Each finding was verified first, got a test
failing first where one could fail, and landed as its own commit. The
stream notes carry a "Reviews" table per item with the detail.

| finding | what | commit | state |
|---|---|---|---|
| H1 (review 12) | the CLI could send the operator token through witm's own proxy, where plugins would see it | `3dcfdabc` (the CLI's client never uses the environment's proxy), `4af27481` (m82: traffic to the proxy's own listeners is tunnelled blind, never intercepted, never shown to a plugin) | landed; the proxy port as a destination is being closed again in item 4's second pass (a tenant's client could launder its address through it: found by the fix's builder) |
| H2 | first-use key creation and the migrations raced between two processes | `cadea147` (an `flock` around both; four processes at once, six rounds) | landed |
| H3, H4 | a deadline in the solo round threw away the paid batch answers; overflow and failed confirmations re-paid the batch | `d457ec11`, `57bd8e47` (batch answers stored before the confirmations, an acting one as an unconfirmed batch record that is never returned as a verdict) | landed |
| H5 (= critique) | a failed second `witm run` deleted the live proxy's token | `65289b7b` | landed |
| H6 | `$ICANHAZ_CAPABILITIES_DIR` read with no owner or mode check, and passed to a child | `61d10389`, `9781fe35` | landed |
| H7 | ytfilter's remembered decisions predate the re-judge | `b53f635f`-equivalent on the branch (the `d2/` namespace; with item 6) | landed |
| H8, H9 | `check-packaged.sh` used `/tmp`, leaked its daemons (and, found while fixing, never killed any: `$!` was a subshell's); a log literal; bare `?` | `e21285a2`, `e44065ef`, `6217c3e4` | landed |
| critique of 1 | the token checked by path after opening; no token off Unix; a stored login suppressed the token; a new database's key (the lead's decision: the key file, never the keychain, for a new database; an existing one follows its marker); an existing database with no known key got a fresh wrong one; a SIGKILL test | `8271e24c`, `3e3070c9`, `470ac800`, `1c978a26`, `c5fa5139`, `a93f32b3` | landed |
| critique of 2 | a missing `--plugins-icanhaz-bin` silently meant "none"; "never down" depended on how the socket path was spelled; an unreadable identity deleted the saved grants; a test read the developer's home; the never-down rows untested; the probe's identity not the pin | `4f49fcca`, `00d3968d`, `d5b72ec2`, `ad084fba`, `c632b230`, `b4c7be82` | landed; the scaffold's WIT is still read from the source tree (Unfinished) |
| critique of 3 | `applications remote off` left a live iroh session bound; the application-session refusal test could not fail; secrets on the command line; the broker logged bearer tokens at warn (seven sites) | `fa4d513c`, `eec5f93d`, `74a61ae8` (`name=@env:VAR`, `name=-`), `81962552` | landed |
| critique of 5 | another holder could steer a shared acting record through `context`; the `batch` marker is self-asserted; the debug excerpt's escaping | `47d356b4` (a one-item call carries no `context`; the template is `t3`), a TODO for sharing, `527e8b33` | landed |
| L1 (the live run) | a solo confirmation's output bound (1,280 tokens, thinking included) cut the reply inside its reason; the item read as failed | `b47ae653` (`2048 + 256n`, capped as before) | landed; very likely mission 6's unexplained "unusable reply" |
| item 3's last line | `witm`'s own way to the daemon it uses | `60d200b2`: `witm icanhaz grants list` | landed |
| critique of 4, first pass (13) | an update dropped a plugin's policy until restart; a scope error at CONNECT tunnelled; authority held but unavailable read as "no match"; one recording budget across tenants; a malformed row; unbounded breaker numbers; tests that proved less than they claimed; error text to the client | item 4's second pass, `git log --oneline e08e5e3f..4901e6f3` (one commit a finding) | landed |
| review 14 (m85): R1 to R8 | a pause of `--timeout-ms` before the last bytes unfiltered any fail-open content plugin (the padding bypass, bought with one stall); only content events could tell an upstream failure from the plugin's; a request with no host landed on the timers' key; a policy change could be lost to a racing reload; an update over a malformed row; `inherit` at install; a headerless request counts; conventions | `36cc4b9a` and `20e529f0` (the plugin's time does not run while it waits on the upstream; such a wait is bounded by the relay's cap and the upstream's own read timeout), `4c309c8b`, `b6510233`, `0ad03961` (a lock per plugin), `fd1069da`, `b5afd6f7` (`--plugin-breaker-count`), `10fcf66d` | landed |
| critique of 4, the wiring (12) | a CONNECT scope that errors opened a host to the plugin's request scope; a lapsed lease erred on every host for every plugin; the refusal of a CONNECT to the proxy's own port could be bypassed by a name that resolves twice; anonymous clients shared one breaker; the "whose stall" flag stuck; the child's proxy-variable check did nothing with the default bind; a run that failed before it started read as a success | `8d871434`, `235b1760`, `e844f96a`, `b6510233` (keyed by tenant, else the client's address), with R1/R2, `311a652a`, `5537fdbd`, `416560ab`, `97beca00`, `75645969` | landed; open: the transparent proxy does not carry CONNECT scope errors into the connection; one test still passes a mismatched context where a plugin should rewrite it (recovery.md, "Open") |
| review 13 (m83), the critique of 6 (8), the live run (3) | the embedded player passed for the user (checked live: it does call `/youtubei/v1/next` same-origin); no notice on grids (checked live: a `backgroundPromoRenderer` row draws, a `messageRenderer` does not); a slow provider was silent for ever; one failed item made a filtered page say "off"; losing icanhaz mid-call read as "unusable"; old `d/` rows held quota; `plugin configure --set` was not live | `git log --oneline 0a57a934..3ea69466 -- src/rust/witmproxy-plugin-ytfilter src/apps/witmproxy` (18 commits: the embed refusal, the grid notice, a "some videos here were not checked" sentence, an "answers are slow" sentence, the host remembering how a background task ended) | landed; `budget` and `unreachable` as statuses wait on a plugin WIT bump (`src/apps/icanhaz/docs/next.md`) |
| critique of 7 (13) and review 15 (m87: 6) | a plugin in the chain could forge a page request to another by rewriting a request's authority to the reserved name (both reviews); a userinfo bypass of the reserved-name check; plain `read` on a plugin read its page, and a tenant's principal read every tenant's removals; an ACL deny bypassed by percent-encoding (older than this item, every plugin route); the ticket cap exhausted by one caller; the ticket route under any-origin CORS; the page deadline not covering `handle` at timeout 0; plugin bytes to a terminal; noshorts' in-page endpoints answered any site | `0af61c1e`, `4c98619a`, `0141cd24` and `649eec6a`, `246db50d`, `2c0c218d`, `3bb5ba65`, `50b88aca`, `55744bf7`, `9a8ed964`, `98859d2a`, `2eb47d6b`, `123ffc92` | landed; four tests the critique asked for are not written (a non-reserved SNI in the transparent test, a table test of the content-type allowlist, a `true`-scoped plugin beside another's page, `..` and `%2f` in a page path): no product code |
| critique of 8 (10) | three tests looser on their own subject than the rule allows (a retry hiding an unreachable lookup; the cap test's unasserted retries; a lease lapse no longer bounded); a `cfg(test)` constant in product code; `load.md`'s hashes from before a rebase | `c784013e`, `e09eb184`, `c8e7c0d2`, `a63150f9` | landed; no per-test timeout in the gate (plain `cargo test` has none) |

### Mission 7: the last gates, the last live run, the final pass

**The gates**, on the final code (`d00fa9d7`; gated as `b7c50ebf` before the last rebase, the same sources), under systemd units with
no provider key in their environment: `check-icanhaz.sh` (42, 27, 137, 26 and 190 unit tests; 21, 8, 5, 3 and 3 across the integration suites), `check-witmproxy.sh` (540, 547 with `remote`, 10 in `fresh_install`, the packaged check), `check-ytfilter.sh` (61, 15, 1, 1), `check-noshorts.sh` (31, 14): all pass, first run. Two builders' gates ran side by side for these.

Before that, on the merged tree at `4423168f`: witmproxy 536 and 543
with `remote`, 8, the packaged check; ytfilter 61, 15, 1, 1; noshorts
30, 13. Under load: item 8's three runs and their table are in
[load.md](load.md) (run 1 failed and is said so).

**The last live run** (04:27Z, the merged tree's binaries, an empty data
directory, `plugin add` then `run`, no login, no icanhaz flag):
[youtube.md, "The last live run"](youtube.md#the-last-live-run-2026-11-17-0427-to-0431z).
Eight of a search's nineteen results removed, each confirmed alone; the
review page read from the proxy's own origin; the grants and their spend
read through `witm icanhaz`; the notice with the child stopped.

**The final pass.** A fresh Opus subagent, which built none of this,
followed the "how to try it" column and the READMEs' examples literally
from empty data directories (no network, no model key, nothing edited),
on the binaries of `4423168f`. Its notes are not in the repository; this
is what it found and what was done.

Worked as written: both orders of the fresh install with no login (the
operator token `0600`, written at start, gone at stop); `auto` resolving
to a child and saying so in one line, `embedded` refused naming `child`,
`witm` alone with no `icanhazd` in reach starting and saying so once;
`check-packaged.sh` in six seconds; on the child, `grants list`, `show`,
`narrow` with `--check` and for real, `revoke`, their refusals, and
`applications list`, both through `icanhaz --daemon unix:…` and through
`witm icanhaz`; `capability configure` with a bare `kind=anthropic`,
`@env:VAR` and stdin; every `witm plugin recovery` and `breaker reset`
form, running and stopped, with zero and nonsense refused and the old
flag name accepted; the annotate lines under `echo`; `witm plugin page`
with and without `--raw`, a ticket fetched twice and a wrong one
refused, the page's headers (the CSP with `sandbox`, no
`Access-Control-Allow-Origin`), `plugin configure --set` reaching the
running proxy, and `*.witm.invalid` refused through the proxy in six
spellings; the single tests it ran (17, 8, 8, 5, 40 passed); every path,
flag, subcommand and commit the tables name.

| what did not work | what was done |
|---|---|
| **A bug**: a refused flag value was saved into `config.toml` before it was checked, so one `witm run --plugins-icanhaz embedded` (or `--plugin-breaker-failures 0`) on a fresh directory broke every later `witm run` there. | Fixed (`d27efb6d`): options are checked before the file is written; test failing first. |
| `cargo test … -- auto_tests` ran no test (the module is `modes_tests::auto`); the fresh-install line named a `--config-dir` flag that does not exist; a commit hash in load.md from before a rebase; "(next.md)" naming no path. | Corrected where they stand. |
| The icanhaz README's `capability configure inference default kind=anthropic api_key=@env:…` fails on a fresh daemon without `models=`; its `--subject @ezco/…` examples carry an `@` that matches nothing, silently; `applications remote` on a child is refused and the README did not say so. | Corrected; a filter that matches nothing now says so (`d00fa9d7`). |
| `witm icanhaz`'s stderr said it was "starting" a child (it starts none); `witm --user icanhaz` is refused where `witm icanhaz --user` works; `plugin add --recovery bogus` listed `inherit`, which install refuses; a fresh `plugin add` warned of "another daemon's" saved grants with nothing saved. | Fixed (`7bb4724d`, `3a3c2cb3`, `ae5ad8f2`). |
| Cosmetic: empty listings print nothing; `capability settings` prints a debug form; `icanhazd`'s banner names six capabilities, not annotate; `--set fresh-asks-per-minute=99999` is stored. | SESSION.md. |

Not tried by the pass, by its brief: the live scripts and the real-model
test (the lead ran the live ones: above); `measure-recovery.sh` (a
release build; its table is in recovery.md); a breaker actually tripping
and fail-open replay by hand (covered by `plugins/recovery_tests.rs`);
iroh.

## What the branch contains

| commit | what | why | how to try it | status |
|---|---|---|---|---|
| `051ae680` | the review document and four design notes | designs before code | read them | written |
| `ab7afc25` | `grants`, `provided`, `annotate` revised after one critique each | each note ends with the findings and what changed; the largest: applications authenticate with keys both ways and no secret crosses the wire; budgets belong to a narrowing lineage; the user's goals never enter the prompt that makes shareable labels | read the "Critique" tables | written |
| `1191d51c` | `ezcap`: a budget belongs to the lineage it was narrowed from; rescope in place | `broker.narrow(token, true)` reset `state.tokens`: any holder could refresh its own budget | `cargo test -p icanhaz-host -p icanhaz-broker -p ezcap --lib lineage` | landed; Opus-built, critiqued |
| `9ea093ce` | icanhaz: an application registers by key, proves itself per connection, declares kinds by WIT, and holds its and its subjects' grants at the daemon, with a change feed and ordered persistence (`icanhaz:nocap/applications`, the `provided` kind) | decision 2: grants live at icanhaz | `src/scripts/check-icanhaz.sh`; the tests in `broker/src/applications_tests.rs` are the refusals, one by one | landed (daemon half); Opus-built; code critique found 4 security bugs, fixed |
| `b2dcced0` | icanhaz: `annotate` (`icanhaz:annotate/annotate@0.1.0`), its core library, `icanhaz:nocap/state` and `settings` for store components, the rubric as declared configuration, `icanhaz annotate`, system TLS roots for the inference client | decision 8 | `src/scripts/check-icanhaz.sh`; with a daemon running and no provider key in its environment (`env -u ICANHAZ_ANTHROPIC_API_KEY ICANHAZ_ECHO=1 ICANHAZ_CONSENT=auto cargo run --bin icanhazd`), point the rubric at the echo model first, since its default is the real one (`cargo run --bin icanhaz -- capability configure annotate default model=echo`), then `cargo run --bin icanhaz -- annotate --url https://youtu.be/dQw4w9WgXcQ --title "You won't believe this"` (without that step the outcome is `failed`: no configured provider serves the model); real model: `ICANHAZ_REAL_MODEL_TESTS=1 cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core --lib five_items_through_a_real_model -- --nocapture` with the key in the environment | landed (daemon side); Opus-built; code critique found 2 security bugs, fixed; real-model run recorded in the ledger |
| `96d87b2d` | annotate: the output bound covers the model's thinking | the first real run lost four answers of five to it | the real-model command above | landed |
| `67bf7b7e` | `witmproxy-plugin-ytfilter`: the `feed` layer (find the feed in a YouTube response, list items, remove or mark, re-encode byte-exactly) and 20 scrubbed real fixtures | the plugin's core, testable without a proxy | `cargo test -p witmproxy-plugin-ytfilter` | landed; Opus-built; critique with the rest of the plugin |
| `2d1a2956` | inference: a budget is reserved at admission and settled on the usage frame | concurrent calls all passed a nearly spent budget; a dropped stream was never charged | `cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core --lib inference::tests` | landed; Opus-built; critique with the witmproxy side |
| `60a8d86f` | annotate-core: a subject canonicalises to the same key every time | a property test found a URL whose key changed on re-canonicalising | `cargo test -p annotate-core` | landed |
| `d11d289e` | witmproxy reaches icanhaz `embedded`, as a `child`, or by `ws://` URL; `icanhaz-client` (the Rust client an application embeds); the applications interface live in a real daemon; the benchmark | decision 1 and 7 | `src/scripts/check-witmproxy.sh` (runs one proof body in the three modes); `cargo run --release -p icanhaz-host --example bench_calls`; `witm run --plugins-icanhaz child` with `icanhazd` beside it | landed; Opus-built; code critique found 10 items, fixed |
| `28aef870` | `ezcap`: every scope is parsed by `ezcap::canon`; only its canonical text is shown, stored, remembered, conjoined and compiled; containment is structural; the membrane refuses non-canonical text | host review finding 1: CEL `//` comments defeated the textual checks, so a paired origin could widen past consent and a budget clause could be shown and not enforced | `cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core -p icanhaz-client --lib canon`; `--test membrane` for the property | landed; reproduced first; gated on main; awaiting host re-review |
| `4e44b00b` | icanhaz: `configuration` is default deny on every transport; applications reach only their own declarations; built-in ones need a `configuration` grant through `configuration-editor`; annotate's goals and policy are private fields; peers can no longer remove or publish components | host review finding 2: "no origin" was treated as trusted, so any local process or iroh peer could read and rewrite annotate's rubric and the inference backends | `src/scripts/check-icanhaz.sh` (runs `host/tests/configuration_daemon.rs` against a real `icanhazd` and the CLI) | landed; reproduced first; gated on main; awaiting host re-review |
| `cba0eb01` | a child daemon is started with its owner's public key, serves a `0600` Unix socket in its `0700` data directory, and the owner's name can never be registered over the wire; witmproxy has a key pair and proves itself (and checks the daemon) on every socket | host review A1: any local process could register as "witmproxy" at a child daemon | `src/scripts/check-witmproxy.sh` (`a_stranger_cannot_become_witmproxy_at_the_child` and its neighbours run a real `icanhazd`) | landed; reproduced first; awaiting host re-review |
| `9c4e22ac` | witmproxy enforces the meet of what a plugin proposed and what the daemon returned, never more; in `ws://` mode it registers once, pins the daemon's identity and proves on every connect; non-loopback `ws://` is refused; the mux client cannot redial after it was closed | host review A2: witmproxy adopted whatever scope a daemon (or whoever held its port) returned | the same script (`what_is_enforced_is_never_wider_than_what_the_plugin_proposed` in `plugins/mirror_tests.rs`, the pin and re-pin tests) | landed; reproduced first; awaiting host re-review |
| `6fe7720d` | an abandoned handshake closes its socket; the review note in modes.md | follow-up found while fixing A1 | the client crate's tests | landed |
| `c28e7d64` … `5b2fc4be` (eight commits) | the host re-review's gaps in the scope and configuration fixes: literal equality, a 4 KiB cap and counted depth, a fixed-point canonical form, pairings that skip consent only for byte-identical text, destination changes clearing stored secrets, legacy declarations dropped, page and peer refusals against a real daemon, pages and peers limited to published components (interim) | m52, m53 | `src/scripts/check-icanhaz.sh` | landed; each test failing first |
| `7468ee5d` | no blind first use: witmproxy's pin comes from `--plugins-icanhaz-pin`, a pin it recorded after a daemon proved it, or the local daemon's `identity.pub` (`icanhaz identity` prints it); the `register` reply is signed; with no pin source connect mode refuses to start | host re-review D1: whoever held the tray's port at first contact was pinned for good | `src/scripts/check-witmproxy.sh` (the squatter test runs a second real `icanhazd`) | landed; reproduced first; awaiting host re-review |
| `deb975d9` | `ws://` takes IP literals only; `hello` and `prove` sign the connection they travel on (`ReqCtx.channel`), so a relayed proof binds nobody; every daemon with a data directory serves `icanhazd.sock` (`0600`, bound in a `0700` directory and renamed into place) | host re-review D2: `localhost` plus an unbound handshake allowed a relay | `src/scripts/check-icanhaz.sh` (`a_relayed_handshake_binds_nobody` in the host's `daemon_tests.rs`) | landed; reproduced first; awaiting host re-review. **Cost**: an SSH or tailnet forward is refused like any relay, so a daemon on another machine waits for `wss://` |
| `957c47a7` | a hello flood cannot cost a session (refuse when full, expire, retry once); the signed-zero pair as a witmproxy test; the meet's soundness stated correctly | host re-review D3, D4, D7, D8 | the same scripts | landed |
| `9d216c52` | a budget clause counts the call's own reservation (charge, evaluate, roll back on denial) | host review A3: at N-1 a call of any size was admitted | `cargo test -p icanhaz-host -p icanhaz-broker -p ezcap -p annotate-core -p icanhaz-client --lib inference::tests` | landed; test failing first |
| `cee809cf` | `max_tokens` is clamped to the backend's `max_output` (default 16,384); a stream that ends without a usage figure pays the input estimate plus what was generated | host review A4: the requester sized the reservation and a dropped stream kept all of it on the provider's day | the same | landed; test failing first |
| `33a82970` | thinking and tool-call JSON count as output generated | host review A7 | the same | landed |
| `1927fdca` | a persisted grant's counters survive a restart | host review A5 | the same | landed; test failing first |
| `b0139f8e` | a paired re-request continues the approval's budget (one account per remembered approval) | host re-review B4 | broker tests | landed; test failing first |
| `0d2c45ef` | tests: budgets along a lineage with `day_tokens`, across a day change, and under thirty parallel annotate calls; a proxy grant's `day_tokens` is per day | m49/3's missing test and the smaller accounting items | the same | landed |
| `28d2cfed` | the anonymous principal is local only on a Unix socket, the in-process transport or a loopback peer address; a remote anonymous caller gets the session handshake and nothing else; `components.remove`/`publish`/`unpublish` refuse applications too | host re-review C5, decided by the maintainer (m56) | `src/scripts/check-icanhaz.sh` (a real `icanhazd` bound to this machine's non-loopback address) | landed; test failing first |
| `126989d1` | a component is private unless its operator shares it: `components.all`/`get` answer pages, peers and applications only for shared components (a private one is indistinguishable from not found); the CLI (`capability add --visibility`, `capability visibility`) and the tray set it, over the wire only under a `configuration({components, write})` grant; components already published stay shared, the rest become private | the maintainer's decision after host review C4 (m54, m55) | the same script; in the tray, a component's page has "visible to" ([screenshot](shots/tray-component-visibility.png)) | landed. The browser client's suite (`web/`, not a gate here, not edited) lists and reads components from a page in two tests, which now see less: they need updating |
| `bc330851` | a grant can be narrowed at most eight times below its root and a principal holds at most 4,096 live grants; each operation hears of its own failed write and only its own (`broker.revoke` included); a subject is a plugin-id-shaped string | host review m49/5, 6, 9, 10 | `src/scripts/check-icanhaz.sh` | landed; tests failing first |
| `1ef79ddb` | witmproxy holds its plugins' grants at icanhaz (`request-for`), mirrors them for in-process admission (`plugins/mirror.rs`), follows the change feed; the lease flag (default 0); event kinds as opaque grants | decision 2, witmproxy's side | `src/scripts/check-witmproxy.sh`: `grants_are_held_at_…` (in `plugins/modes_tests.rs`) runs one body in `embedded`, `child` and `ws://`: a plugin called in a loop while its storage grant is narrowed (next out-of-scope call denied with the sentence), revoked (unavailable), its event grant revoked (not run); daemon stopped under both lease settings; restarted and reconciled; a wiped store fails closed | landed; Opus-built; adversarial suite unchanged and passing; a revocation reaches the plugin in 13 to 20 ms |
| `080a62af`, `cce322d3` | a reservation is an upper bound on what a call can be billed (a token a byte of everything sent, fixed overheads, request caps); a stream that ends early pays the larger of the estimate and what the provider reported, and the provider's request is dropped | host review E1, E2 | `cargo test … --lib inference::tests` (a stand-in Anthropic server on loopback) | landed; tests failing first |
| `58287035` … `87856951` (six commits) | operator rights only in-process or on the daemon's `0600` Unix socket from its own uid; a loopback TCP caller is "a local program" with a page's surface; the CLI uses the socket by default; an `Origin` from another machine is refused; the registry serves only published shared components; `components.published` is filtered; a socket that keeps being refused is closed; the visibility migration runs once | host review E3, E5 to E8, E11, E12 | `src/scripts/check-icanhaz.sh` (real-daemon tests, one as another uid) | landed; tests failing first; gated on main |
| `0dad4f17`, `37f64d4c`, `e0d60c2d` | one pending hello per live connection and no global cap; an identity file is believed only from its owner, in a directory nobody else can write; a channel names its addresses canonically | host review E4, E9, E10 | the same scripts | landed; tests failing first |
| `07f600e1` | icanhaz serves a capability a connected application provides: `declare` with `serve`, the mux in both directions with a reset frame and bounded channels (one engine, `src/apps/icanhaz/client/src/wire.rs`), a WIT-driven decoder, the gate and the forward (`host/src/provided_serve.rs`), parameter caps and store limits outside the guest; the vendored wRPC no longer allocates from a claimed frame length | decision 3, daemon and client side; host review A6, D6, m49/7 | `src/scripts/check-icanhaz.sh` (`provided_tests`, and `host/tests/provided_daemon.rs` against a real `icanhazd`) | landed (daemon side); Opus-built; **needs `/work/handoff/wrpc.bundle`** for the submodule commit; critique with witmproxy's side |
| `334733b6` … `50154702` (fifteen commits) | the fifth review's fixes to witmproxy's grant mirror: consent bound to the publisher key and the component (the subject is `<namespace>/<name>@<key fingerprint>`; storage keyed the same way and cleared on removal; `--plugin-dir` loads ask); a supervised feed that fails closed; a reconcile authoritative for state and revision; tombstones kept across reconciles; an upgrade asks before it releases; `witm plugin add` reconciles first and never starts a second daemon on a running proxy's store; the mirror persisted in witmproxy's database and served from at start (the operator's decision), counters included; admission from an immutable snapshot (63 µs to about 15 µs per event in a debug build); a per-connection grant quota for anonymous callers | host review F1 to F14 (m64) | `src/scripts/check-witmproxy.sh` (340 tests; the delay from a change at the daemon to the plugin's next call is asserted under 1 s and measures 20 to 34 ms) | landed; nine of the tests failing first; gated on main with `provided` |
| `711c429e` | witmproxy reaches a daemon on another machine over iroh (`--plugins-icanhaz iroh:<node id>[?addr=…]`, cargo feature `remote`): the node id is the pin, the session handshake names both node ids, a peer is an application only on a connection that proved it | the maintainer's decision (m61) | `src/scripts/check-icanhaz.sh` runs `host/tests/remote_daemon.rs` (two processes, loopback UDP, relays off); `check-witmproxy.sh` runs the modes and grants bodies over `iroh:` | landed; Opus-built from the design section in modes.md; +7.7 MB on a release `witm`; gated on main |
| twenty-one commits ending `b3656e6b`, and `462da8d1` for the client crate's test feature | the seventh review's fixes to `provided`: a node budget per served signature and a work budget per decode; a per-socket share of the stream cap until a session is proved; a deadline on every invocation's header and parameters and no lock held across a full queue (in the vendored wRPC); duplicate map keys refused before admission; a late reset is not a violation; writes split at the frame limit; the permit taken before parameters are read; the backlog charged from the first frame; a per-grant share of a provider's slots; `icanhaz`, `wasi`, `ezco` reserved; pins follow the subject grammar; a socket proved as soon as its session is; daemon, provider and caller as three processes in the test | host review P1 to P12 (m65) | `src/scripts/check-icanhaz.sh` | landed; tests failing first; gated on main with the iroh transport. **The wRPC submodule moved again**: `/work/handoff/wrpc.bundle` now carries `8a625245..ed8b83c6` |
| `73cae156` | `witmproxy:plugin` 0.0.9: plugins get `inference-client` (`complete`, `stream`, `models`) and `annotator-client.annotate(items, wait-ms)`, both served by icanhaz under grants held there; `service-error`; the in-repo plugins moved to 0.0.9 | the mission's `inference` stream and annotate's witmproxy side | `src/scripts/check-witmproxy.sh` (`plugins/inference_tests.rs` in four modes); real model, opt-in: `ICANHAZ_REAL_MODEL_TESTS=1 cargo test -p witmproxy --lib -- inference::a_real_model_through_the_proxy --nocapture` with the key in the environment | landed; Opus-built; gated on main; critique next; real-model run next |
| `f35ea5e2` … `7b49e058` (eleven commits) | the eighth review's fixes: removing witmproxy at the tray empties a running proxy's mirror; plugin settings keyed by the publisher's subject; a refused capability stays refused across a restart; narrowing and redeeming count against an anonymous connection; ordered mirror saves; a consent reason that names the publisher and what is replaced; a saved copy bound to its daemon | host review G1 to G7 (m67) | `src/scripts/check-witmproxy.sh` | landed; tests failing first (G7's written with its fix); gated on the tree merged with the inference stream |
| `25013d47`, `15d49df6`, `6a07e014`, `344735e4` | a stored component is verified again at load; a saved grant is bound to its component; one embedded daemon per store; only the newest grant for a subject and kind is in force | host review G8 to G10 | `src/scripts/check-witmproxy.sh` | landed; tests failing first |
| fourteen commits ending `85484a5a` | the ninth review's fixes to the iroh stream: a task and a 5 s limit per handshake; remote binding opt-in per application (default no); streams, windows, connections and handlers bounded; the port mapper off on both endpoints; no name enumeration by `hello`; the host gate on a peer's own key; a single recorded-pin slot; a stopping daemon closes its endpoint | host review R1 to R10 (m68) | `src/scripts/check-icanhaz.sh` (three two-process tests) | landed; tests failing first |
| `2fbd9d00` | the inference stream's critique: an inference grant records whether it is the plugin's model or lent to its annotator and is never reused for the other; in-flight work keyed by content; streams relayed under the deadline and dropped with the plugin; one deadline per call; errors classified by origin; removal cancels sessions and tasks; `annotation-status.unavailable` | the stream's one code critique (eight findings) | `src/scripts/check-witmproxy.sh` (372/384/378 tests) | landed; gated on the merged tree |
| `b556d621`, `d94964fb` | the tray's window: grants grouped by holder and, under an application, by plugin, with scope as sentences; "narrow…" in place; applications with their fingerprint, the remote switch and "remove" | the brief's `grants` stream: "the tray app lists a plugin's grants under the plugin and revokes or narrows them" | `cd src/apps/icanhaz/app && pnpm tauri dev`; screenshots: [grants](shots/tray-grants-by-plugin.png), [applications](shots/tray-applications.png) | landed; looked at on display :1 |
| `ad07bc60` | the platform RFC's v12 (the decision "share the library, not the daemon" superseded; §13.6, additions to §14 to §16) and `icanhaz/docs/next.md` | the brief: amend the RFC where the design changed | read `src/typescript/markdown-editor/docs/gap-analysis-and-platform-rfc.md` from its first line | landed; written by a Sonnet subagent from the notes, read by the lead |
| `cf06b88c` | witmproxy serves `witmproxy:host/plugin-storage` (one plugin's storage, pinned by the grant) and `witmproxy:host/plugins` (the installed plugins, read-only) through icanhaz; `icanhaz witmproxy storage …` and `icanhaz witmproxy plugins` are the second client; the benchmark rerun; the decoder tested against the generated stubs and arbitrary bytes | decision 3, witmproxy's side | with witmproxy on a child or socket daemon: `icanhaz witmproxy plugins`, `icanhaz witmproxy storage keys --plugin '<namespace>/<name>@<fingerprint>'` (consent at the daemon names witmproxy, the interface and the pin); `src/scripts/check-witmproxy.sh` runs `plugins/provided_tests.rs` | landed; Opus-built; critique next |
| thirteen commits ending `165b587f` | the tenth review's fixes to inference and annotate through witmproxy and the tray: a plugin's share of the daemon's calls and the feed's headroom on the socket; an annotator refused for its grant reads as unavailable and goes with its lent budget; a deadline leaves the session to the calls still on it; why a stream ended, within the call's deadline; fixed sentences to plugins with the detail in the log and tokens named only by fingerprint; two plugins spend two budgets (by the daemon's counters); what a hostile daemon can make witmproxy hold, bounded in bytes; a kind path is an identifier and the tray isolates it | host review 10 (m69) | `src/scripts/check-witmproxy.sh`, `src/scripts/check-icanhaz.sh` | landed; tests failing first; Opus-built |
| `e40d1c69` | the YouTube plugin (`src/rust/witmproxy-plugin-ytfilter`): feeds in pages and `youtubei/v1/{search,next,browse}` filtered by icanhaz's `annotate`, fail open on a deadline, decisions remembered, a log line per removal, a review page | the mission's `youtube` stream | `src/scripts/check-ytfilter.sh` (fixtures through the plugin with `echo`); `src/scripts/check-witmproxy.sh` runs `plugins/ytfilter_tests.rs` (the plugin in the proxy against a daemon); live: [the live run](youtube.md#the-live-run) | landed; Opus-built from the design; gated on the merged tree |
| `9f0bb3d0` | witmproxy accepts upstream HTTP/2 response headers up to 256 KiB (was hyper's 16 KiB) | found by the live run: YouTube's first search rendered and every reload was a 502 | `cargo test -p witmproxy --lib -- a_response_with_headers_over` | landed; test failing first; by the lead |
| `900b7470` | the daemon logs a call's settled token figure at debug level (`RUST_LOG=icanhaz_host::inference=debug`) | a headless daemon had no way to say what a call cost; the ledger needed it | start `icanhazd` with that variable and make a call | landed; by the lead |
| `ba02bc6b` | the `provided` stream's critique: a storage grant goes with its plugin (`applications.revoke-pinned`, used on removal and on replacement by another publisher; the removal race closed); storage refused for a plugin that holds no storage capability; the plugin list bounded; the CLI prints keys as JSON strings, with deadlines, and says why a default-consent daemon refuses | the stream's one code critique (ten findings) | `src/scripts/check-witmproxy.sh` (`plugins/provided_tests.rs`), `src/scripts/check-icanhaz.sh` (broker `applications_tests.rs`) | landed; Opus-built; gated on the merged tree; one finding recorded, not fixed (W2) |
| `84bca97e`, `a3dc7efc`, `70ebe6f1`, `7f17567f`, `26163f1a` | the YouTube plugin's critique: icanhaz decides the verdict on every response (the plugin's store only when the daemon is unreachable; a refusal stops the filter); the review page answers only a navigation the user made; outcomes matched by subject; the scans linear and a crafted feed bounded (2,000 items, 1 KiB a string, 16 labels); the documented wait the real one | the stream's one code critique (ten findings) | `src/scripts/check-ytfilter.sh`; `src/scripts/check-witmproxy.sh` (`plugins/ytfilter_tests.rs`: a policy edit both ways with no model call, the daemon stopped, the annotator revoked) | landed; Opus-built; tests failing first; gated on the merged tree |
| `docs/agent-2026-11-13/live/` | the live run: scripts, the records, screenshots ([before](shots/youtube-search-before.jpg), [after](shots/youtube-search-after.jpg), [the review page](shots/youtube-review.png)) | the brief: "a live run in Chromium through witmproxy in this VM against the real site with the real model, recorded"; m70: in the default mode | [youtube.md, "The live run"](youtube.md#the-live-run): `live/run.sh up` (a daemon the proxy owns, the default consent) or `up-standalone`, then `drive`, `down` (needs the provider key and the network) | done twice: in the default mode seven of a search's items removed with labels and reasons, none shown after the reload; against a standalone daemon six, and a policy edit at the daemon brought them back |
| `49543844` | a Unix socket is bound through a path no longer than its own (was 44 bytes longer, so a socket path over about 64 bytes could not be bound) | the final pass: `witm run --user --plugins-icanhaz child` under a long home directory could not start its daemon | `src/scripts/check-icanhaz.sh` (`a_socket_path_near_the_limit_binds`) | landed; test failing first; by the lead; gated |
| `38d7cd71`, `24228373`, `1e187cab`, `71595e73`, `6e74446d` | in owned modes the install is the consent: a daemon the proxy owns (`child`, `embedded`, the default consent) approves `inference` and the annotator's component grant when the proved owner asks them for its plugins, and no other native kind for anyone; no key, no model (the key is the proxy's environment); `witm plugin add` and the admin API say what an install granted; `--plugin-dir` is full authorisation, every update from it logged with digests and what changed, its permissions checked at start with a warning naming the fix, and `--plugin-dir-restrict` | the maintainer's decision (m70, m71), answering question 6 | `src/scripts/check-icanhaz.sh` (`an_owned_daemon_approves_what_its_owners_plugins_can_ask_and_nothing_else`); `src/scripts/check-witmproxy.sh` (`plugins/inference_tests.rs` under the default consent, `an_owned_daemon_with_no_provider_spends_nothing`, `cli/plugin_dir.rs`' tests); by hand: `ICANHAZ_ANTHROPIC_API_KEY=… witm run --plugins-icanhaz child` as in the YouTube plugin's README | landed; Opus-built; the broker change read by the lead; gated on the builder's tree (the same code), the merged tree's full gate with the last landing |
| `60238dab`, `41adf0dc`, `43a66088`, `3eba874b` | the operator of an owned child daemon may configure it: under the owned consent a `configuration` request made by the daemon's own uid on its own 0600 Unix socket is approved, and from an application session (witmproxy's included), a loopback `ws://` caller or an iroh peer it is refused; so an owned daemon's rubric, policy and provider can be set with `icanhaz capability configure … --daemon unix:<socket>`. Embedded has no socket and keeps the shipped rubric | the operator's answer (b) to the lead's question, after m70 left nobody able to edit an owned daemon's rubric | `src/scripts/check-icanhaz.sh` (`an_owned_daemon_lets_its_operator_configure_and_nobody_else`); `src/scripts/check-witmproxy.sh` (the child tests configure over the socket with the real command line) | landed; Opus-built; the broker change read by the lead |
| `f8b1c09a` … `aa4971bf` (nine commits) | the eleventh review, witmproxy's side: `witm plugin remove` with the proxy down reaches the daemon as `plugin add` does (other programs' pinned storage grants revoked, the plugin's own released), and every reconcile finishes a removal the daemon did not hear; witmproxy answers at most 64 forwarded calls at once and decodes none over 4 MiB; an upstream body that fails under a plugin fails the client's response where it was a clean truncated 200; a `.context()` on every `?` of the benchmark | host review 11 (m73), findings 4, 5, 6 and conventions | `src/scripts/check-witmproxy.sh` (`plugins/provided_tests.rs`, the mid-body failure test in the proxy's tests) | landed; Opus-built; each test failing first; gated on the builder's tree, the merged tree's full gate with the last landing |
| `1f9e688f`, `9a60ea89`, `f0c47e3e`, `37908f15`, `0e14a31e` | the eleventh review, the plugin's side: a response is read and asked about only when the user or YouTube's own page made the request (`sec-fetch-site` `same-origin` or `none`, or a cross-site top-level navigation), in the manifest's scope and again in the guest; no header, no filtering; at most 256 fresh items asked a minute; the plugin times itself from the start of `handle`, relays a body unparsed after five seconds of download and waits for annotations only within what is left of the event's ten; shelves count toward the item cap; `log-removals` (`ids` by default: no titles or reasons in the log); what is stored and who can read it, and a title steering its neighbours' labels, said in the README and youtube.md | host review 11 (m73), findings 1, 2 (the plugin's half), 3 (documented), 7 and the privacy note | `src/scripts/check-ytfilter.sh` (50, 15, 1); `src/scripts/check-witmproxy.sh` (`plugins/ytfilter_tests.rs`: another site's `<img>` of a search untouched and unasked, a cross-site navigation filtered, the cap, a body dribbled over seven seconds whole); live: `live/run.sh cross-site` | landed; Opus-built; tests failing first where the builder's report says so |
| `e1bf3c1d`, `a1a32e35` | the eleventh review, finding 2, the host's half: `--timeout-ms` bounds a plugin's `handle`; the body relay a content plugin leaves behind is bounded by the body's progress (cut when no chunk has moved for `timeout-ms`, and after ten minutes in any case), with the epoch deadline re-armed to match, so a download longer than the timeout reaches the client and a relay that moves nothing is still cut | host review 11 (m73), finding 2: "fail open, never closed, on the plugin's own time" | `src/scripts/check-witmproxy.sh` (a 1.6 s dribbled body under a 500 ms timeout arrives whole; `stall-body` and `spin-body` in the adversarial component are cut) | landed; Opus-built; test failing first. Not changed: the response is built after the relay ends, so a slow body behind a rewriting plugin arrives late and whole, not streamed (SESSION.md) |
| `b8a87945`, `d8752643`, `b878d007` | witmproxy's tests start no daemon with a provider from the shell: a test's child daemon inherits no `ICANHAZ_*_API_KEY`, `_BASE_URL` or `_MODELS`, and the embedded one reads none, unless `ICANHAZ_REAL_MODEL_TESTS=1` | three builders' hand-run tests reached the real model on this machine, where the key is exported in agent shells | `src/scripts/check-witmproxy.sh` (`a_test_daemon_inherits_no_provider_settings` in `plugins/modes_tests.rs`) | landed; test failing first. icanhaz-host's own tests still read the shell's key (SESSION.md) |
| `fabaac03`, `c1e195d5`, `6b937871`, `8eb2e2ec` | the provider's day counter and witmproxy's plugin row are single writes: a read-then-write transaction lost, at once and without the busy timeout, to a writer that committed in between, so every settle beside a persisted grant's counters left the day figure at the sum of the reservations (after a restart a `state.day_tokens` budget ran out early: closed, not open), and a plugin install could fail with `database is locked` while the grant mirror saved | found by the live run with the daemon's logging on; the same error had been failing load-sensitive tests in the gates | `src/scripts/check-icanhaz.sh` (`a_counter_add_racing_other_writers_always_lands`, the day read back after a settle); `src/scripts/check-witmproxy.sh` (`a_plugin_written_beside_the_mirrors_saves_is_never_locked_out`: 155 of 160 writes refused before) | landed; Opus-built; tests failing first; a first fix (`BEGIN IMMEDIATE`) withdrawn when its gate showed a revoke waiting five seconds behind a starved future (the commit message has it) |

## The cut taken

The brief's order, with two changes. `modes` carries the client crate and
the benchmark, because every later stream stands on the client and the
numbers decide whether "admit at the daemon" is affordable. `grants` is
split in two builders (the daemon half in the broker crate, then the
witmproxy half) so the daemon half can be built while `modes` is still
open.

What the hours went to. Six streams were planned for thirty hours. Ten
read-only reviews by the operator's independent reviewer arrived while
the streams were being built (about a hundred findings; the table
below), and the maintainer ordered them ahead of feature work where
they concerned who may do what. Each was reproduced with a failing test
where a test could fail and landed as its own commit, which is most of
the branch's 190 commits. The plan's schedule lapsed with the
maintainer's agreement (m59); the order of the streams did not. Each
stream had one code critique by a fresh reviewer and one fix round; the
three designs that carry the security argument (grants, annotate,
provided) were attacked as notes before any code.

## Benchmark (decision 7)

`cargo run --release -p icanhaz-host --example bench_calls` (a release
build from cold takes some twenty minutes here: cel-cpp again): a capability
call through the daemon's gate (the token validated, the grant's clause
admitted by its membrane, a store component run), measured on this VM
(12 vCPUs). "In-memory" is the transport an embedded daemon uses;
"WebSocket" is loopback to a separate listener, what a child or connected
daemon costs.

| transport | call | in flight | calls/s | p50 | p99 |
|---|---|---|---|---|---|
| in-memory | store component, small | 1 | 41,014 | 22 µs | 52 µs |
| in-memory | store component, small | 32 | 80,595 | 325 µs | 1.40 ms |
| in-memory | store component, small, grant with a clause | 1 | 41,113 | 22 µs | 44 µs |
| in-memory | store component, 64 KiB body | 1 | 15,682 | 60 µs | 108 µs |
| in-memory | store component, 64 KiB body | 32 | 19,073 | 1.17 ms | 6.86 ms |
| WebSocket | store component, small | 1 | 15,218 | 63 µs | 101 µs |
| WebSocket | store component, small | 32 | 82,154 | 359 µs | 744 µs |
| WebSocket | store component, small, grant with a clause | 1 | 14,803 | 65 µs | 101 µs |
| WebSocket | store component, 64 KiB body | 1 | 8,083 | 120 µs | 168 µs |
| WebSocket | store component, 64 KiB body | 32 | 23,891 | 1.22 ms | 2.86 ms |
| in-memory | forwarded to an application, small | 1 | 29,663 | 31 µs | 56 µs |
| in-memory | forwarded to an application, small | 32 | 73,172 | 421 µs | 884 µs |
| in-memory | forwarded to an application, 64 KiB body | 1 | 15,570 | 62 µs | 102 µs |
| in-memory | forwarded to an application, 64 KiB body | 32 | 48,366 | 610 µs | 1.25 ms |
| WebSocket | forwarded to an application, small | 1 | 8,905 | 110 µs | 150 µs |
| WebSocket | forwarded to an application, small | 32 | 63,539 | 483 µs | 851 µs |
| WebSocket | forwarded to an application, 64 KiB body | 1 | 5,476 | 180 µs | 229 µs |
| WebSocket | forwarded to an application, 64 KiB body | 32 | 27,794 | 1.02 ms | 4.49 ms |

Measured 2026-11-14 on the final mux (streams in both directions, reset
frames, bounded channels), with the machine quiet (load 1.5 on 12
cores). A forwarded call crosses two sockets (caller to daemon, daemon
to the providing application), which is why its sequential figure over
WebSocket is about half a store component's.

So a separate process costs about 40 µs a call over in-process, and
"well over thousands of calls a second" holds with room: 15k sequential
and 80k with calls in flight for a capability the daemon serves, 9k and
63k for one an application provides through it.

What was in the way, and fixed: the 64 KiB call first measured about
1,000 calls a second on both transports. wRPC's frame writer has a
`tracing` span that formats its buffer in hex, and in a process with no
tracing subscriber installed the `log` compatibility path records every
span's fields, so each write paid for 64 KiB of hex. Every real embedder
(icanhazd, the tray, witmproxy) installs a subscriber; the benchmark now
does too, and the client crate's documentation says why it matters. The
span itself is in the wRPC submodule and is worth removing upstream.

What remains: with calls in flight, calls to one component run one at a
time (they share a wasmtime store), which is the ceiling in the 32-way
rows; and the figures are with a no-op subscriber, so a daemon logging at
debug level pays for formatting. 

## The model API ledger

Cap: 30 USD for the mission; stop real-model runs at 25. The key reached
this VM at 22:12Z on 2026-11-13 (`/run/rig/env`).

Model for tests: **`claude-haiku-5-5`**, the cheapest current model
(0.10 USD per million input tokens, 0.50 per million output, for prompts
up to 100K tokens). Checked with one request through the proxy. Two
things about it shaped the code: it rejects a non-default `temperature`
(the Anthropic backend no longer sends one), and it thinks by default, so
its output count includes thinking tokens.

| date (UTC) | what ran | input tokens | output tokens | cost (USD) | running total |
|---|---|---|---|---|---|
| 11-13 23:58 | one `curl` to confirm the model id through the proxy | 18 | 4 | 0.000004 | 0.00 |
| 11-14 00:41 | annotate's opt-in test, five made-up items, `claude-haiku-5-5` (one answer of five: the output bound was spent on thinking) | 1,220 | 544 | 0.0004 | 0.00 |
| 11-14 00:42 | the same after raising the bound: five of five, an injected instruction ignored, 6.6 s | 1,220 | 1,038 | 0.0006 | 0.001 |
| 11-14 09:57 | through witmproxy and a child daemon (`inference::a_real_model_through_the_proxy`): one completion from a plugin ("Blue") and three items annotated with verdicts, 4.8 s; the grant scoped `state.day_tokens < 200000 && state.tokens < 30000` | 28 (completion); the annotate call's usage is not printed by the test: about 900 by the five-item run's proportions | 5 (completion); about 700 | about 0.0005 | 0.002 |
| 11-14 14:30 to 14:46 | the live run's first attempts (a search page annotated before the proxy's header bug stopped the reloads; then one full run of two surfaces): not measured, the daemon did not yet log usage; by the later runs' size about 33,000 tokens | | | at most 0.017 | 0.02 |
| 11-14 15:06 | the live run from clean state, six calls (the first with usage logged) | 27,392 in and out together | | at most 0.014 | 0.03 |
| 11-14 15:31 | the recorded live run on the final code, six calls; then the policy-edit pass, four more | 41,966 in and out together | | at most 0.021 | 0.06 |
| 11-14 about 17:00 | by accident: a builder ran a test by hand from a shell that exports the key, the test's child daemon inherited it, and the annotator labelled one item under the default rubric (the builder reported it; not measured: by the other runs' proportions about 1,000 tokens) | | | about 0.0005 | 0.06 |
| 11-14 17:28 | the live run in the default mode (a daemon the proxy owns, default consent, shipped rubric), six calls | 27,040 in and out together | | at most 0.014 | 0.08 |
| 11-14 about 18:00 | by accident again: a second builder's first hand-run tests started child daemons with the key in the shell (it reported it: `an_owned_daemon_with_no_provider_spends_nothing` failed because there was a provider); a completion and an item or two per run, a few runs; not measured | | | under 0.005 | 0.09 |
| 11-14 18:21 to 18:36 | the live checks after m73 in the default mode (another site's fetches: no call; the policy edited on the owned daemon; a search re-asked after ten minutes), 21 calls; and one 20-item batch through the command line beside them | 72,033 in and out together | | at most 0.036 | 0.13 |
| 11-14 20:39 | the last live run on the final tree, default mode, five calls | 21,638 in and out together | | at most 0.011 | 0.14 |
| 11-16 23:20 to 23:27 | mission 7: the notice's live run (three batch calls and their solo confirmations on two searches, then the off states, most of which call no model), 36 calls | 66,551 in and out together | | at most 0.034 | 0.17 |
| 11-17 04:27 | mission 7: the last live run on the merged tree (one search and its reload, eight removals confirmed alone), 13 calls | 19,556 in and out together | | at most 0.010 | 0.18 |
| 11-18 02:05 | mission 8: the live check of A5 (one search judged by the real model, ten calls; the unreachable and budget states call no real model) | 16,463 in and out together | | at most 0.009 | 0.19 |

The live runs' figures are the daemon's settled totals (input and output
together, `RUST_LOG=icanhaz_host::inference=debug`), priced as if every
token were output: an upper bound. **Total for missions 6 to 8 together: at most
0.19 USD of the 30** (mission 6: 0.14; mission 7: 0.04; mission 8: 0.01). Every real-model grant carried a `state.day_tokens`
clause (the plugin's annotator: `state.day_tokens < 500000`).

**Mission 9 (2026-11-18).** The cap became 75 dollars in the brief and
then the whole credit, 165, by operator message m98 (stop at 160; the
credit lapses on the 18th and was to be spent on M). The figures are
now the provider's own `usage` for every call (cache reads and writes
included), at the published prices of 2026-11-03 (per million tokens in
and out: Haiku 5.5 0.10 and 0.50; Sonnet 5.5 2 and 10; Opus 5.5 4 and
20; Fable 5.2 8 and 40; the older models as `eval/lib.py` lists them),
summed from the stored calls (`run.py ledger`).

| date (UTC) | what ran | input tokens | output tokens | cost (USD) | running total |
|---|---|---|---|---|---|
| 11-18 06:07 to 08:10 | mission 9, the harness: the judged runs: fifteen models, batch and solo, the other rubrics, twelve prompt and request variants and five batch framings (33,639 calls) | 33,537,601 fresh; 0 read from the cache; 0 written | 13,816,806 | 68.99 | |
| 11-18 06:07 to 08:10 | mission 9, the harness: the reference: Fable 5.2 alone at high effort, twice, split items adjudicated, six rubrics (the system prompt cached) (5,093 calls) | 530,021 fresh; 3,306,466 read from the cache; 20,313 written | 1,070,637 | 47.93 | |
| 11-18 06:07 to 08:10 | mission 9, the harness: the hostile runs: 59 cases, four models, alone and in three neighbourhoods (3,579 calls) | 6,798,969 fresh; 0 read from the cache; 0 written | 4,771,717 | 38.40 | |
| 11-18 06:07 to 08:10 | mission 9, the harness: a pilot of 40 items on the four current models, to size the rest (168 calls) | 151,068 fresh; 0 read from the cache; 0 written | 52,814 | 1.50 | |
| 11-18 06:07 to 08:10 | mission 9, the harness: the caching runs: the same calls with the system prompt marked (1,359 calls) | 317,580 fresh; 882,768 read from the cache; 2,082 written | 504,047 | 1.07 | |
| | **the harness together: 43,838 calls** | | | **157.89** | **158.08** |

Limits met: the organisation's limit on concurrent requests across all
models (HTTP 429, "Number of concurrent requests … has exceeded your
organization's limit") from about 60 calls in flight; retried with
jittered backoff, a call given up after eight tries is recorded apart
and sent again by the next run. No limit on tokens or requests a minute
was met.

| date (UTC) | what ran | input tokens | output tokens | cost (USD) | running total |
|---|---|---|---|---|---|
| 11-18 08:40 | the final pass's paid sample (42 calls, Haiku 5.5; in the harness's total above since) | | | 0.01 | 158.10 |
| 11-18 07:52 to 08:52 | the soak, the shipped plugin on Haiku 5.5 (203 calls; the provider's figures through the relay) | 145,218 fresh; 140,882 read from the cache | 209,897 | 0.12 | 158.22 |
| 11-18 07:52 to 08:52 | the soak, Sonnet 5.5 under a 200,000-token day bound (83 calls) | 71,732 fresh; 57,602 read | 66,919 | 0.82 | 159.04 |
| 11-18 07:52 to 10:22 | the soak, Haiku 5.5 with the plugin's budget raised and then bound at 3,600,000 tokens (1,594 calls) | 1,021,803 fresh; 1,106,236 read | 1,467,386 | 0.85 | 159.89 |
| 11-18 07:11 | a three-minute dry run of the soak on mission 8's binaries (40 calls answered; the accounting finding) | 67,196 | 54,244 | 0.03 | 159.92 |
| 11-25 21:10 | mission 11, item D's one live check: "Summarize" on two sentences in the real eznote window, through `inference` on a daemon chosen by `auto` (1 call, Haiku 5.5; the daemon's grant counted 180 tokens, in and out together) | 180 together | | under 0.0001 | 159.92 |

**Total for missions 6 to 11: 159.92 USD of the 165** (missions 10 and 11 spent nothing but mission 11's one call, under a hundredth of a cent)

**Total for missions 6 to 9: 159.92 USD of the 165** (stop at 160:
the stream stopped there; the soak's instances were bounded by their own
token budgets so they could not pass it). Every dollar is from the
provider's own `usage`; the relay's records are in
`docs/agent-2026-11-13/live/soak-9/`.

One caveat the final pass found. On this VM the key's variable
(`ICANHAZ_ANTHROPIC_API_KEY`) is exported into every agent shell, and a
daemon that sees it configures the provider by itself; annotate's
default model is the real one. The gates never saw the variable (they
ran as systemd units, checked: it is absent there, and so is the proxy
the provider is reached through), and every test either sets
`model=echo` or is opt-in. But a daemon started by hand from an agent
shell had a working provider whether or not that was meant, and I
cannot read the provider's own usage figure from here: the ledger is
what the daemon and the tests counted, not what the provider billed.

## The machine

- NixOS has no `/bin/bash`, and `cel-cxx` (under `ezcap`, so under
  everything here) builds cel-cpp with Bazel, whose genrules run
  `/bin/bash` and whose shell actions get an empty `PATH`. Three failed
  builds before the fix, which touches nothing in the repository:
  `/work/bin/bazel-sh` (a wrapper that sets a `PATH` when there is none)
  named by `BAZEL_SH` in `/root/.cargo/config.toml`'s `[env]`. Worth
  putting in the image or the flake's dev shell.
- How the gates were run here, from the repository root:
  `dev bash -c 'PATH=/root/.cargo/bin:$PATH; src/scripts/check-icanhaz.sh'`
  (and `check-witmproxy.sh`, `check-ytfilter.sh`, `check-noshorts.sh`).
  `dev` enters the flake's shell; `wasmsign2`, which the plugin Makefiles
  use, was installed with `cargo install` into `/root/.cargo/bin` and is
  not in the flake. A full `check-icanhaz.sh` takes about ten minutes,
  `check-witmproxy.sh` about eight (three feature sets).
- `src/apps/icanhaz/scripts/build-wasm.sh` (which `check-icanhaz.sh` runs)
  rewrites `src/apps/icanhaz/host/fixtures/*.wasm` with bytes that differ
  from the committed ones by build paths only:
  `git checkout -- src/apps/icanhaz/host/fixtures/*.wasm` afterwards.
- The icanhaz crates build together (`-p icanhaz-host -p icanhaz-broker …`
  or a script); building one alone picks different features for `cel-cxx`
  and rebuilds cel-cpp for twenty minutes.
- The vendored wRPC submodule (`src/rust/wrpc`) moved by this branch
  (`8a625245..ed8b83c6`): those commits are in `/work/handoff/wrpc.bundle`
  (first `git -C src/rust/wrpc fetch origin 8a62524595c642c1414fde3dee32a79230f8aa61`:
  the bundle is thin and needs that commit, which is on no branch of the
  GitHub repository but is served by hash (mission 9's final pass);
  then `git -C src/rust/wrpc fetch /work/handoff/wrpc.bundle HEAD:refs/heads/mission6`,
  then `git submodule update src/rust/wrpc`).
- The tray (`cd src/apps/icanhaz/app && pnpm tauri dev`) does not start in
  the dev shell as it is: the binary panics loading
  `libayatana-appindicator3`, and WebKit needs Mesa's EGL under Xvfb. What
  worked on display `:1`, with store paths found by `ls /nix/store`:
  `LD_LIBRARY_PATH` with the `libayatana-appindicator` and `libglvnd`
  `lib` directories, `WEBKIT_DISABLE_DMABUF_RENDERER=1`,
  `WEBKIT_DISABLE_COMPOSITING_MODE=1`, `LIBGL_ALWAYS_SOFTWARE=1` and
  `__EGL_VENDOR_LIBRARY_FILENAMES` naming Mesa's
  `share/glvnd/egl_vendor.d/50_mesa.json`. The library belongs in the
  flake's shell. `tauri dev` also warns that the npm and Rust Tauri
  packages differ in minor version, and carries on.
- This VM's egress is a TLS-inspecting proxy (`HTTPS_PROXY`,
  `SSL_CERT_FILE`). The daemon's provider client honours both; the live
  run's proxy and browser were started with the proxy variables unset
  and reach YouTube directly.

## The host reviews, and where each finding went

Two read-only reviews by the operator's independent reviewer arrived
while the streams were being built (m49 on the first landings, m51 on
the next). The maintainer's order: who-may-do-what first (m49's 1 and 2,
then m51's A1 and A2), each reproduced with a failing test and landed as
its own commit; token accounting next (A3 to A5); the rest to the owning
stream. No feature work on the lead until 1 and 2 landed.

| finding | what | where it went | state |
|---|---|---|---|
| m49/1 | CEL comments defeat textual scope checks | `28aef870` | landed |
| m49/2 | configuration unauthenticated | `4e44b00b` | landed |
| m49/3 | lineage charging corrupts ancestors' `day_tokens` | `2d1a2956` (set absolutely along the lineage); the test in `0d2c45ef` | landed |
| m49/4 | admission precedes charging | `2d1a2956` (reserve, settle) | landed; see A3 |
| m49/5 | no depth limit on narrowing chains | `bc330851` | landed |
| m49/6 | a failed write reported to the wrong caller; revoke never flushes | `bc330851` | landed |
| m49/7 | size limits only in the guest | `07f600e1` | landed |
| m49/8 | pending-hello table evicts the oldest | `957c47a7` (with D4) | landed |
| m49/9 | subjects carry bidi characters to the prompt | `bc330851` | landed |
| m49/10 | conventions in `applications.rs` | `bc330851` | landed |
| A1 | any local process can register as "witmproxy" at a child daemon | `cba0eb01` | landed |
| A2 | witmproxy adopts whatever scope a daemon returns; daemon not authenticated in `ws://` mode | `9c4e22ac` | landed |
| A3 | one call's spend is not bounded by the budget | `9d216c52` | landed |
| A4 | the requester sizes the reservation; a dropped stream keeps it on the provider's day | `cee809cf` | landed |
| A5 | a grant's counters are not persisted | `1927fdca` | landed |
| A6 | the mux has no cancel frame | `07f600e1` (a reset frame; an abandoned call's handler is dropped) | landed |
| A7 | thinking tokens not counted as produced on error | `33a82970` | landed |
| A8 | ytfilter removes a mixed shelf whole | the `youtube` stream | queued |
| A9 | conventions | A1/A2 builder for its files; inference builder for the rest | queued |
| A10 | the benchmark's subscriber is the best case | said beside the numbers in this document | done |
| D1 | re-review of A2: first-contact pinning trusts whoever holds the port | `7468ee5d` | landed |
| D2 | re-review of A2: `localhost` and no channel binding allow a relay | `deb975d9` | landed |
| D3, D4, D5, D7, D8 | re-review of A2: the meet's signed-zero pair; hello flood; `bind_unix` window; missing tests; style | `957c47a7` (D5 in `deb975d9`) | landed |
| D6 | re-review of A2: unbounded mux feeders | `07f600e1` (bounded per-stream channels, caps per socket and per daemon) | landed |
| B1 | re-review: float equality (`-0.0 == 0.0`) lets a paired origin skip consent for an always-true scope | `c28e7d64`, and by the maintainer's decision `a4a49ba5`: a pairing skips consent only for byte-identical canonical text; containment decides nothing at consent | landed |
| B2 | re-review: left-associative chains overflow the stack; any page can abort the daemon | `5ce4aa72` (4 KiB per clause, depth counted) | landed |
| B3 | re-review: canonical text is not a fixed point past about 63 nested parentheses | `a23ce04a` | landed |
| B4 | re-review: a paired re-request gets a fresh budget | `b0139f8e` | landed |
| C1 | re-review: an `inference` write grant can point `base_url` at its own server and receive the stored key | `6b685be9`: changing a destination clears the instance's secrets; the consent text says what the grant allows | landed |
| C2 | re-review: `ICANHAZ_CONSENT=auto` approves configuration grants, peers included | `9c031b8e`: documented, no code change (the maintainer's decision: `auto` is for tests and trusted networks) | done |
| C3 | re-review: legacy rows with no recorded application are adopted (the impostor itself was A1) | `5b2fc4be` | landed |
| C4 | re-review: `components.all`/`get` answer any page or peer; `add`/`fetch` open with no install gate; `remove`/`publish` open to any anonymous local process | interim `3336e477`, then component visibility `126989d1` (m54 to m56) | landed |
| C5 | re-review: "local" means no origin and no peer key, not loopback | `28d2cfed` | landed |
| C6 | re-review: page and peer refusals tested only at handler level | `5b2fc4be`: both against a real `icanhazd` | landed |
| E3, E8 | review 4 (m62): any loopback TCP peer is the operator; Unix-socket peers unchecked | decided by the operator: operator rights only in-process and on the `0600` Unix socket with the peer's uid checked; a loopback TCP caller gets a page's surface; the CLI uses the socket | `58287035`: landed |
| E5 | review 4: an `Origin` header skips the non-loopback refusal | `68fe450a` | landed |
| E6 | review 4: the registry serves any stored component by digest | `f12ed068` | landed |
| E7 | review 4: `components.published` ignores the caller | `33d9ade8` | landed |
| E11, E12 | review 4: refused invocation ids grow without bound; a one-shot visibility migration; conventions | `f9735c29`, `87856951` | landed |
| E1 | review 4: a reservation undercounts input | `080a62af`: a token a byte of everything sent plus fixed overheads; requests capped at 1,024 messages and 1 MiB | landed |
| E2 | review 4: a stream ending before its usage frame is under-charged | `cce322d3`: settles at the larger of the estimate and what the provider reported; the provider's request is dropped when the caller goes | landed |
| E4, E9, E10 | review 4: the pending-hello table is global; the identity file's owner is not checked; `Channel::tcp` does not canonicalise addresses | `0dad4f17` (one pending hello per live connection, no global cap), `37f64d4c` (the open file's owner and its directory are checked), `e0d60c2d` | landed |
| F1 | review 5 (m64): consent is tied to an id the plugin picks: another publisher's plugin under an installed id inherits its grants and storage | `334733b6` | landed |
| F2 to F6 | review 5: the feed task can die silently; a reconcile does not reset revisions; a late reply can bring back a revoked grant; a refused upgrade costs the installed version its grant; the CLI's fallback runs without a reconciled mirror | `d5256077`, `6eafe66c`, `67eb4ab6` | landed |
| F7 to F14 | review 5: feed backoff; start-up before the first reconcile (decided: persist the mirror in witmproxy's database); the mirror's hot path; budgets only in the copy; unclaimed write outcomes; anonymous holder quota; tests; conventions | `d5256077` (F7), `15d859a5` (F8, F10), `8757fce5` (F9), `9633d969` (F11), `7aa61700` (F12), `79037e6f` (F13), `547f78b4` (F14) | landed |
| P1 to P4 | review 7 (m65) of `provided`: types expand exponentially at `declare` and decode; the daemon-wide stream cap can be hoarded; one stalled `hello` freezes every function; duplicate map keys let a scope check one value while the provider uses another | landed (see the table above) | landed |
| P5 to P9 | review 7: a reset racing an end kills the provider's socket; the 16 MiB frame cap breaks larger values; memory amplification before the permit; the stream backlog does not cap memory; one holder can take all 64 provider slots | landed | landed |
| P10 to P12 | review 7: namespace squatting; pins not restricted like subjects; forwarded calls reset while a provider reconnects; tests across processes; the benchmark's forwarded row | landed, except: the decoder is not yet tested against the `wit-bindgen-wrpc` stubs or fuzzed with arbitrary bytes, and the benchmark's forwarded rows are marked as taken under load | landed, two test items open |
| G1 to G3 | review 8 (m67) of the review-5 fixes: removing witmproxy at the tray revokes nothing in a running proxy; plugin settings still keyed by the plugin-chosen id; a refused capability can come back after a restart | `f35ea5e2` (a refusal from the proved daemon empties the mirror; removal wakes the feed), `f57125be` (settings keyed by the subject), `39c8a86c` (a leftover grant released before asking; proposals only from granted capabilities) | landed |
| G4 to G7 | review 8: the anonymous quota bypassed through narrow and redeem; unordered mirror saves; a misleading consent prompt; the saved copy's origin and age unchecked | `8b9170f3` (64 children per grant; narrowing and redeeming count against the connection; reconnecting still gets a fresh share, recorded), `c75583bf`, `b88014c8`, `e4c4431a` | landed |
| G8 to G10 | review 8: stored components not re-verified at start; the F6 fix does nothing in embedded mode; two live grants for one subject and kind | `25013d47` and `15d49df6` (a stored component is verified again at load; a saved grant is bound to its component), `6a07e014` (one embedded daemon per store, by a lock), `344735e4` (only the newest grant for a subject and kind is in force) | landed |
| R1 to R4 | review 9 (m68) of the iroh stream: one silent peer blocks every iroh connection; a local application's key binds over iroh with no opt-in (the operator's decision: remote binding is opt-in per application, default no); no resource bounds on the iroh path; both endpoints ask the router to open a port | `dc0d081d`-equivalents on this branch: a task and a 5 s limit per iroh handshake; remote binding opt-in per application (registering over iroh, `ICANHAZ_APPLICATION=<name>=<key>,remote`, or the tray), default no, and the peer must pass the host allowlist; streams, windows, connections and handlers bounded on the iroh path; the port mapper disabled on both endpoints | landed |
| R5 to R10 | review 9: a hostile pinned daemon can exhaust witmproxy's memory; name enumeration by `hello`; the host gate skipped once a peer holds a session; tests that do not exercise the new checks; a recorded-pin check that can never fire; docs | landed with the round (fourteen commits ending `85484a5a`); a stopping daemon also closes its iroh endpoint | landed |
| I1 to I8 | the inference stream's code critique: an upgrade can turn the annotator's lent inference grant into the plugin's own model even after a refusal; in-flight work keyed by subject only; a stream relay that can block for ever; deadlines that stack; error mapping by text; sessions and tasks left after removal; an unbounded transport task; inputs not capped locally | `2fbd9d00` | landed |
| M1 to M3 | review 10 (m69) of inference and annotate through witmproxy: one plugin can take every stream the daemon gives the process, the feed's included; an annotator refused for its grant read as a failure and kept its lent budget; a deadline on one call dropped the session under the others | `e9533860`, `32285811`, `38de4bed` | landed |
| M4 to M7 | review 10: a stream's end not told apart and a session forgotten late; error text from the daemon reaching plugins and tokens in logs; the annotator's limits as documentation; two plugins' budgets unproven | `6a14b0f6`, `9d7b7f98` (and `165b587f`: no log macro names a token), `47a224dd` (docs), `cdeb173d` | landed |
| M8 to M10 | review 10: a hostile daemon's replies unbounded in bytes; a kind path used as markup in the tray; `?` without context and `unwrap` in the tray's commands | `abd58133`, `7609f7f3`, `846fe976` | landed |
| W1 | the `provided` stream's code critique (witmproxy's side): another program's storage grant survived the removal of the plugin it names and reached a reinstall under the same key | `ba02bc6b`: `applications.revoke-pinned(pin)`; witmproxy calls it on removal and on replacement by another publisher; the lookup under the storage lock | landed |
| W2 | a change under witmproxy's `wit/` stops every held storage grant (one declaration digest for the plugin world and `witmproxy:host`) | recorded in provided.md, the README and next.md: the fix needs several current declarations per application at the daemon | open |
| W3 to W10 | the default consent's refusal untested; refusal not told from not-connected in tests; quota texts; raw keys in the CLI; an unbounded plugin list; storage of a plugin without the capability; CLI calls without deadlines; two proxies on one daemon | `ba02bc6b` (W10 documented) | landed |
| Y1, Y2 | the YouTube plugin's code critique: a policy change never reached a decided video; any page script could read the review page | `26163f1a` | landed; a service worker of the site still sees the page (Unfinished) |
| Y3 to Y6 | quadratic script scan and shelf lists, memory on a crafted body (each loses the page: witmproxy fails closed), unbounded storage reads and a wait bound stated wrongly | `84bca97e`, `a3dc7efc`, `26163f1a` | landed |
| Y7 to Y10 | outcomes matched by position; unbounded labels; a test fallback that could hide a broken deadline; small (HEAD, doc escapes, repeated JSON keys, `mark` on short titles) | `26163f1a`, `7f17567f`, `70ebe6f1` | landed; `mark` on short titles recorded as a limit |
| H1 | review 11 (m73), the last: any web page can make the YouTube plugin spend the annotate budget and switch the filter off for the day (cross-site requests were annotated like the user's own) | `f0c47e3e` (only the user's own requests, by `sec-fetch-*`, in the scope and in the guest; a cap on fresh asks), tests `37908f15` | landed |
| H2 | review 11: the event's ten seconds include the upstream download, so a slow body loses the page | the plugin's half `f0c47e3e` (timed from the start of `handle`; relayed unparsed after 5 s; the wait within what is left); the host's half `a1a32e35` (the relay bounded by the body's progress, not by the event's timeout), tests `e1bf3c1d` | landed; a slow body behind a rewriting plugin still arrives whole at the end, not streamed |
| H3 | review 11: a hostile uploader's title can raise a neighbour's labels in the same model call, and the verdict is stored | documented (youtube.md's hostile parties, the plugin's README); re-judging a removal alone before storing it is in `icanhaz/docs/next.md` with its cost | documented; code open |
| H4 | review 11: `witm plugin remove` through the direct-database fallback never revoked pinned storage grants or released the plugin's own | `1916e4a0` (the fallback reaches the daemon; each reconcile withdraws subjects no longer installed), test `f8b1c09a` | landed |
| H5 | review 11: a hostile pinned daemon reaches every storage-holding plugin's storage, and witmproxy capped nothing itself | `3043e5f2` (said in provided.md; 64 calls in flight, 4 MiB a call), test `f69f223e`; the streams a daemon may open before decoding are the client library's to cap (next.md) | landed |
| H6 | review 11: an upstream body error reached the browser as a clean, truncated 200 | `c0fcd22d` (the host records the failure and fails the client's response whatever the plugin wrote), test `a7c3d0e1`; the plugin itself still sees only the end of the stream (a WIT change, next.md) | landed |
| H7, privacy, conventions | review 11: shelves not counted toward the item cap; removal titles and reasons logged at info, and what plugin storage holds unsaid; bare `?` in the benchmark | `1f9e688f`, `9a60ea89`, `32fdb65b` | landed |

## The last gates

On the final tree (everything in the commits table), with nothing else
running on the machine: `check-icanhaz.sh` (39, 27, 136, 26 and 171 unit
tests; 21, 8, 3 and 3 across the integration suites), `check-witmproxy.sh`
(413, 428 with `embedded`, 420 with `remote`), `check-ytfilter.sh` (50,
15, 1), `check-noshorts.sh` (30, 13): all pass, first run. Then the live
run once more in the default mode (youtube.md, "The last run").

The final pass below was made before the maintainer's decision on owned
daemons (m70, m71) and the last host review (m73) landed; their rows'
"how to try it" lines were not walked by a fresh reader. The lead ran
what they name: the gates above, `live/run.sh up`, `drive`,
`cross-site`, and `icanhaz capability configure … --daemon unix:<socket>`
against the owned daemon.

## The final pass

A fresh Opus subagent, which built none of this, followed the "how to
try it" column as written (no network, no model key, nothing edited)
and reported what did not work. Its notes are not in the repository;
this is what it found and what was done.

Worked as written: `check-icanhaz.sh` (annotate-core 39, ezcap 27, broker
132, client 26, host 169 tests, and 35 across the four integration
suites), `check-witmproxy.sh` (394, 409 with `embedded`, 401 with
`remote`), `check-ytfilter.sh` (46, 15, 1), `check-noshorts.sh` (30, 13);
every single-test line but two; every link, path, flag and environment
variable the column names; the benchmark, run once on a quiet machine,
whose figures agree with the table above (a daemon-served call over
WebSocket: 15,476 a second sequential and 83,831 at 32 in flight,
against 15,218 and 82,154; forwarded to an application: 8,639 and
63,730, against 8,905 and 63,539).

| what did not work | what was done |
|---|---|
| The tray did not start: the dev shell lacks `libayatana-appindicator`, and the binary panics at launch. | Not a defect of the branch; the environment that works is in "The machine". With it the window came up on display `:1` (the lead ran it and looked). |
| The annotate line returned `failed`: the rubric's default model is the real one, which an echo daemon does not serve. And typed literally in a shell that exports the key, it would have called the real model. | The line now sets `model=echo` first and removes the key from the daemon's environment; the ledger says what the ambient key means. |
| `witm --plugins-icanhaz child`: no such flag without `run`. | Corrected in the row. |
| Two test names in the column matched no test (they had been renamed before landing). | Corrected: `what_is_enforced_is_never_wider_than_what_the_plugin_proposed`, `grants_are_held_at_…`. |
| The relay test credited to the wrong script; a path; `icanhaz config` in witmproxy's README; the RFC's status line still v10; the benchmark's cold build unannounced; `--plugins-icanhaz --help` not naming `unix:` and `iroh:`; `live/run.sh` not naming Playwright. | Each corrected where it stands. |
| **A bug**: `witm run --user --plugins-icanhaz child` under a home directory of twenty characters or more could not start its daemon ("path must be shorter than SUN_LEN"). The socket was bound in a private directory whose name carried the socket's name, the process id and a nanosecond stamp: 44 bytes more than the socket's own path, against a limit of 108 (104 on macOS). | Fixed (the last code commit in the table): the private directory's name is nine bytes and the socket inside it one, so what a client can connect to the daemon can bind. A test at a 100-byte path failed first. The mode, the rename and the 0700 directory are as the fifth re-review left them. |

Not tried by the pass, by its brief: anything needing the network or the
key (the live run, the two opt-in real-model tests), and `icanhaz
witmproxy …` against a running proxy (covered by `provided_tests.rs`).
It also noted that a default `icanhazd` opens its iroh endpoint on the
machine's addresses, as it did before this mission; whether a default
daemon should is not something this branch changed or examined.

## Unfinished

Known, and not fixed on this branch, as of mission 11. Each is in the
stream's note or SESSION.md with more detail. What a mission closed is
struck from this list, not kept (mission 9: the release gate off Nix
and the lost AppImage; the click on a shrunk tab at the strip's end;
the comment thread's test; `plain`'s resize edge over the scrollbar;
the models endpoint reached; "judged alone, the model is milder" is
question 15, answered with numbers).

From mission 11 (each is said where it was found, in the mission's
section above; C's own list is "Gaps and gotchas" there and is not
repeated here):

- **Not seen on his desktop.** The real eznote window was shot for
  A1, A2, A6 and A7 under headless sway (`bare`) and under Xvfb with
  openbox (`client`, `plain`), and for C and D under Xvfb: software
  rendering, no Hyprland, no GPU, no pointer under sway (states are set
  through the vault's settings files there), `system` not shot. B's
  borderless design was seen in the browser demo and eznote's browser
  harness only, not in the Tauri window. No Mac, no Windows, no
  Safari, no Firefox by hand.
- **A2**: the clipped field still holds the note's path, so a reader
  of the accessibility tree is told the name in the bar.
- **A4**: in the palette a fold's kinds take the list's place rather
  than standing beside the row (the palette is one list).
- **A6**: macOS's traffic lights moved by arithmetic, unseen; menu
  rows keep a 16.9px line (menus were outside the sweep).
- **D, not built**: the remote case (a local editor on a remote
  daemon is designed in `sdk.md`; nothing connects off this machine);
  language servers through `process`; Windows; a working directory for
  a terminal on icanhaz (it starts in the daemon's home); a files'
  grant over a directory the application names (so a default tray,
  rooted at a demo tree, is passed over by eznote and says so).
- **D, slow**: a vault through the daemon opens five to nine times
  slower than through Tauri (300 notes about 2 to 3 s, 2,000 over ten
  seconds, debug builds).
- **D, known faults**: the demo on a daemon runs without sharing (with
  sharing on, a save the daemon did not take was reported saved); a
  session ended by a revocation reads as a shell's exit; narrowing a
  grant in the tray makes eznote ask for it again at every start.
- **A page not built on the SDK cannot check the daemon is the
  daemon** (review 25's finding 2: `broker.attest`, designed in
  `loopback.md`, not built; question 47). The owner lookup still reads
  whole tables (`sock_diag`, the exact lookup, is a TODO); the caps on
  connections have no test; the tests of another account need root and
  do not run in CI.
- **The daemon off Linux** (item E): macOS and Windows keep the old
  rule on the loopback listener (another local account can say an
  approved page's origin, or register an application name and reach
  the tray's prompt), because the kernel's record of a socket's owner
  is read from `/proc` only; the same lookup through macOS's
  `pcblist_n` is the fix and was not built (nothing here can run it).
- **Whole suites were not rerun per item** (the window's budget): the
  final gates ran what the last section lists, and the whole scenario
  suite (831 Chromium scenarios) was not run on the final tip.
- **The whole Chromium suite's floor of flaky cases grew by four
  files** in the final pass's one whole run (1,620 passed, 12 failed):
  beside the two `codeblock-shadow` (always) and the known one-offs,
  `link-menu`, `palette`, `terminal-history` (this mission's) and
  `live/presence` each failed one case that passes alone three times.
  Not traced.
- **The capture scripts can shoot a wrong state silently**: `A.mjs`
  shoots the whole page when a scene misses its element, counts no
  failure and has no deadline a scene (it hangs when its page reloads
  under it). The sheet's generator names pairs whose sizes are far
  apart; nothing catches a wrong state of the right size.
- **C, in the real window**: the rule prints the shell's directory in
  full (the home is not shortened to `~`); the key that starts a
  session shows alone on a row.

From mission 10 (the editor and eznote; each is said where it was
found, in the mission's section above):

- *Seen since (mission 11): the title row, the side panel's button,
  the tab list and the settings tab in the real eznote window, under
  headless sway and Xvfb; the maintainer ran it on his desktop.* Still
  not seen by the agents: Hyprland itself, a Mac, Safari, touch.
- **The settings page leaves the keys read-only.** A key is changed in
  the settings file (the page says so and opens it); a key recorder on
  the page is a TODO. `editor.css`, `frontMatter.quiet` and
  `comments.step` are also the file's alone.
- **Settings, three things left open by the host review's fixes**: the
  same settings file open as code in *two* tabs (the second takes a
  write from the page unchecked); the toolbar's older `settings/` mode
  has a Reset of its own that was not checked for the scopes' fault;
  eznote's one-time move of a stored theme into the vault's settings
  was tested in the browser, not in the app, and a read-only vault
  moves nothing.
- **Tabs in the side panel**: a tab cannot be dragged to another pane;
  no reorder by touch; no drag in the top strip; `layout.sidePanel` is
  read a frame late at launch (the tabs' own late frame is covered by
  the hosts' copy of the choice).
- **The side panel's drawer** (a pane under 720px) is not a focus trap,
  and its content is not after the button in the Tab order. An editor
  made with `toolbar: false` has no button for the side panel (the key
  and the command only).
- **Sharing in the demo's workspace** (item 5): the live note is
  read-only in a second pane; a second tab on a shared note does not
  show it as shared and can share it again; a joined share is its
  tab's alone. In the unit harness a share taken over by another tab
  had no live connection for 12 to 30 s in some runs (on the page it
  reconnects in seconds): not understood. `?iroh` was not run.
- **A doodle's file** is renamed with its fence from the tools' row
  (refused, with words, while the note is live); the file tree's and
  the palette's rename still move the file alone and leave the fence
  on the old name (older than this mission). If the editor shows
  another note by the time a rename's move ends, that note keeps the
  old name.
- **The composer**: an edit under way is dropped silently when its
  thread closes (older); a text taller than the edit field scrolls
  under its button; where the card stands at narrow widths (on the
  paragraph's wrapped second line) is as before.
- **Whole runs of the Chromium suite are not steady.** Beside mission
  9's three (which are in every run), each whole run on this machine
  had none to three one-off failures that pass alone (`history`,
  `own-line-keys`, `callout`, `emoji-picker`; under load also
  `link-preview`, `codeblock`, `wrap-selection`, `presence`), and
  `live/components`' fence cases fail alone too, now and then (1 run
  in 3). The base's sources do the same (two whole runs: 4 and 5
  failed, with `history`, `embed-keys` and `code-tabs` one-offs), so
  it is older than this mission; no case's rate was measured, and none
  is explained.
- **Flaky scenarios, measured, not fixed** (all fail on the base too):
  `accept-ts-tabs-same-file-again` (5 of 12 runs), `tabs-mod-enter-opens-in-a-new-tab`
  (1 of 12), `comments-3-acc-4-menus` in Firefox (5 of 10), and under a
  load of 40 eight `accept-live-components` cases that pass alone.
- **The chrome's face**: the token names Inter, which is not shipped
  (mission 9 found it); every shot here is this VM's fallback sans.
- **The tab's own list** (the field's dropdown: monospace, 22px rows)
  does not match the new menu, and it stays drawn after Tab moves the
  focus on (mission 9 found the second; neither is this mission's).

From mission 9:

- **Not seen on a real desktop, still.** Hyprland itself and a GPU: the
  `bare` mode was seen under headless sway on Wayland with software
  rendering, and no pointer input reached the app there, so moving a
  floating window by the row and the toggle's presses were not tried
  on Wayland. Ubuntu's real override of GNOME's button layout was not
  read (a stand-in reproduced the lone Close). eznote's `client` mode
  under mutter, the real keychain and the macOS Keychain are as
  mission 8 left them. The container route was run with rootful podman
  only (not docker, not rootless, not without the extra CA), and the
  AppImages it made were not started.
- **The reference the model was measured against is a model.** Two
  thirds of its removals are within 100 points of a threshold; a
  person's labels for those two or three hundred items would turn
  "agrees with Fable 5.2" into "is right". The corpus is one hour, one
  address, logged out; thumbnails are not judged.
- **A description that lies about the content is believed** (a bait
  title "explained" as a parody: kept every time, by every model). A
  prompt sentence halves it alone and not in a batch; not shipped
  (question 28).
- **A hostile neighbour can turn off the batch's half of the double
  check** for items near a threshold (they are then removed or kept by
  their own solo judgement, as if never batched). Making a batch keep
  what it would have removed is not confirmed and so would stand; it
  was not observed.
- **The default day budget is one ordinary day** on the default model
  and eleven minutes of scripted browsing (question 27). The daemon's
  budgets count tokens, not dollars: a cached token counts as one.
- **Still lost replies**: about 1% of Haiku 5.5's solo answers are cut
  or malformed past the new head-reader; Sonnet 5.5's batches drop a
  line in 2% of items. Those items are kept and asked again later.
- **A page through the proxy with ytfilter waits about two seconds
  longer for its document** than without (the soak's pairs; M5): the
  plugin holds the response while it asks.
- **Tauri stays on 2.10**: 2.12 moves tao, wry and two crates other
  workspace members share (SESSION.md). ezfilter keeps the version
  mismatch the tray had.
- **P is proposals**: nothing of the pane redesigns is built; the
  mock-ups and prototypes are Chromium, not WebKitGTK.
- **A whole annotate call refused for the annotate grant's own budget
  reads "the model's replies could not be used"** in ytfilter (U9: the
  daemon's router fails the invocation instead of answering "denied",
  so the application cannot tell; table U has the two ways and a
  failing test). A refusal at the *inference* grant's budget, the
  plugin's default clause, does say the budget's sentence (seen in the
  soak).
- **`Hold` has no `Drop`** (older than this mission): a completion's
  future dropped while its reservation is being persisted leaks the
  reservation from the grant and the provider's day until restart
  (SESSION.md has the lines).

From mission 8:

- **Why eznote's wheel scrolling is laggier is not explained** (D3): the
  page's own work a frame is small here, one listener of ours that
  could matter on a GPU was removed, and
  `src/apps/eznote/scripts/measure-scroll.sh $(which eznote) --compare`
  is the instrument for his machine.
- **A plugin all of whose grants were revoked at a daemon is asked for
  again at a changed binding** (a step up or down): the daemon keeps no
  record of a revocation, and "holds nothing" is what triggers the
  asking. Narrowed or partly revoked grants stand.
- **A daemon started only by a path an upgrade removes** (a unit naming
  a Nix store path, the program on no `PATH`), stopped and collected
  before it next starts, reads as gone unless its unit sets
  `ICANHAZ_INSTALLED_AT`.
- **`/dev/null` was once a regular file on this VM** (found by B's
  builder; it explained four "rustc could not be executed" failures).
  Recreated; what replaced it is not known (SESSION.md).
- **Tests**: one mutation of `auto` still survives (a Unix `connect`
  never waits on Linux, so the "timeout means absent" branch cannot be
  produced); the tray's DOM test was not seen to fail on the old markup;
  two `codeblock-shadow` stand-in tests fail on mission 7's tip too.
- **`budget` and `unreachable` are prefixes of `detail` at the daemon**,
  not cases of its own interface (question 16); the encoding of a
  declaration is `wit-component`'s, so a toolchain bump that changes it
  moves both of witmproxy's digests (next.md); a local program's own
  `broker.request` grant is not restored after a daemon restart
  (SESSION.md).
- **`check-icanhaz.sh` does not run `build-wasm.sh --check`** (it would
  fail whenever CI's floating `stable` gets ahead of the dev shell: the
  fixtures are reproducible per compiler, not across compilers).

From mission 7:

- **What fail-closed does not cover** (recovery.md, "Hostile parties"):
  the policy governs a plugin that was run and failed. A response with no
  `Content-Type`, an error status or a `Content-Encoding` the host does
  not decode is not offered to content plugins at all; a 206 is; the
  chain's order is a `HashMap`'s. Older than this mission; an operator
  who needs a content filter to hold against the site it filters should
  know.
- **A guest-streamed body's task has no observer** (the design critique's
  finding 13): a guest that traps while the client reads the body it
  streams cuts the response, as it should, and nothing logs which plugin.
- **A first run's flags become the instance's defaults**: `witm run`
  saves its whole resolved configuration to `config.toml` (a
  `--proxy-bind-addr` given once is every later run's). Refused values
  are no longer saved (the final pass's bug); the saving itself is older
  than this mission and wider than it should be.
- **The transparent proxy does not carry a CONNECT scope error into the
  connection** as the explicit proxy does (recovery.md, "Open").
- **noshorts still answers on YouTube's origin** (its in-page agent);
  since this mission only to requests the browser marks `same-origin`.
- **`icanhaz capability new` still reads the WIT from the source tree**;
  the shipped components do not.
- **The grid notice uses another renderer** (`backgroundPromoRenderer`
  in a full-width row: the only shape that drew on channel grids, desktop
  and mobile); the logged-in home feed was not seen (no login here).
- **Old `d/` decision rows** of a mission-6 install are deleted as their
  videos come round again; one whose video never does stays until the
  plugin is removed.
- A daemon busy with a plugin's own background batches can outlast the
  two-second stored lookup: the page then says "icanhaz is not
  reachable" while it is only busy.

Still open from mission 6:

- **The plugin's "seen" marks are never pruned** (plugin storage has no
  listing); past witmproxy's 4,096 keys every video counts as new and
  the fresh-asks cap comes early, with its notice.
- **A slow body behind a rewriting plugin arrives whole at the end**, not
  streamed: the host builds the response after the plugin's relay ends.
- **The owned state's writes and the mirror's saves** keep their
  transactions as they were; guarded by tests in two places, not by
  construction.
- **Mobile YouTube is proven on fixtures**, and on the live site only for
  the notice (the probe); the filtering live runs were desktop, logged
  out, search and watch-next.
- **Thumbnails are not judged**: the annotator sees text only.
- **A caller of a provided interface cannot tell "denied" from
  "unreachable"**; a provider's dropped stream is cut only when the
  daemon next writes to it.
- **An anonymous local caller that reconnects gets a fresh share** of the
  per-connection grant quota (G4).
- **Not built, as mission 6's brief allowed**: personal fit against
  free-text goals, sharing annotations (signing, exchange), resources and
  streams over the provided route, an application providing over iroh.
- The browser client's test suite was not updated for component
  visibility (the daemon's side is tested).

## What I would do next

After mission 8 (mission 7's items 1 to 3 and 7 were this list's 1, 2, 3 and 7; mission 8 built its first).

1. (W2 and the two statuses are built: mission 8.) What still waits on
   a plugin WIT bump: an upstream failure a content plugin can read, a
   `rubric()` call; and `budget` and `unreachable` as real cases of the
   daemon's own annotate interface, if the maintainer wants the consent
   round (question 16). On the desktop: everything under "Not seen on a
   real desktop" in "Unfinished".
2. Stream a rewritten body: the host hands the store on before the
   plugin's relay ends. The recovery design already says what happens to
   the recording at the first byte sent downstream.
3. Look at why a batch of twenty scores an item higher than the same
   item alone, with the debug line and a few hundred real items, before
   touching the rubric.
4. Thumbnails to the annotator: an addition to `inference`'s WIT (image
   parts), to the budget arithmetic and to the rubric.
5. Personal fit: the second, private pass over stored labels and the
   user's goals that annotate.md designs.
6. The content path's own gaps for a fail-closed filter (no
   `Content-Type`, error statuses, odd encodings, a fixed chain order).
7. A listing and a prefix delete for plugin storage, so a plugin can
   prune what it keeps.
8. The mobile surface and the logged-in home feed live (a human's
   session, not an agent's).

## Questions for the maintainer

Mission 11's, first; each is a reading or a decision taken so the work
could go on, and would be taken back on a word. (Questions 34 to 38
were not corrected: those readings stand.)

39. **With the tabs in the side panel the bar holds a search pill**
    (the toolbar's own field at rest: a magnifier, "Search files and
    commands", the key; never the note's name). The alternative, a bar
    with nothing between the side panel's button and the chevron, is
    shot (`A2-alt-empty-bar-*.png`). The pill, or the empty bar?
40. **Which design is the default**: `appearance.borders` is `lines`
    (the look as it was) unless you choose `none` (borderless). Should
    borderless be the default, now or after you have run it?
41. **A restored terminal starts no shell until a key is typed in
    it**, so a note reopened with ten terminals runs nothing nobody
    asked for (a terminal with no record starts at once, as before).
    Right, or should every terminal start its shell when its note
    opens?
42. **`terminal.history` is on by default**: what a terminal prints,
    secrets included, is written to a hidden file in the vault
    (`0600` in eznote, ignored by git, never sent with a share; it
    does go with an export or an outside backup of the folder). You
    asked for the history, so it is on; the host's reviewer advised
    "not on by default yet" before the fixes that are now in. On, or
    off until asked for?
43. **In `auto` eznote uses an icanhaz daemon only if it serves the
    notes' own folder**, so the notes are the same directory with and
    without it; a default tray (rooted at a demo tree) is passed over
    and the host line says so. One host for everything (your rule)
    means the model and the consented terminals come only with the
    files: someone who wants the daemon's model over their own folder
    must start the tray with its root at or above that folder. Is that
    the trade you meant, and should the daemon learn to grant a
    directory the application names (`next.md`) so the default tray
    works?
44. **The terminal runs on the daemon's `terminal` capability, not
    `process`** (which has no tty and runs one pinned program). Under
    icanhaz it starts in the daemon's home, not the note's folder (no
    working directory in the request yet). Acceptable until the
    capability takes one?
45. **The outline's H1 entries are no longer bold** (they were 600 at
    rest and current alike: the level's weight, not the state's; a
    fresh reader said a bold current row under the tab reads as A5 not
    done). This goes beyond what you asked; one rule puts it back.
    Keep it plain, or bold again?
46. **A page's approval at the tray is remembered by a key the page
    holds, never by a secret it says** (item E), and on macOS and
    Windows the loopback listener keeps its old rule for other local
    accounts. Should the Mac's lookup (`pcblist_n`) be built before
    anyone runs the browser route on a shared Mac?
47. **A page that is not built on the SDK cannot check that what
    answers on the daemon's port is the daemon** (review 25's finding
    2). The SDK's pages do (a pinned identity proved by a certificate
    over a fresh nonce). The check that fits every page is a new call
    in the broker's interface, `attest(nonce)`, which every guest
    vendors: designed in `loopback.md`, not built. Add it?

Mission 10's (not corrected by the maintainer: the readings stand).
(Question 33, the panes branch, is answered: not taken.)

34. **Backspace in the composer closes it only when the input is
    empty** (the operator's reading of "pressing delete/backspace in
    the input should delete the draft"), and **a click outside keeps a
    typed draft** behind its dashed tag instead of throwing it away.
    Right? And the send button is an ink disc with an arrow, not a
    bare glyph (the bare one was built first and looked too weak):
    is a disc "a simple icon button"?
35. **The menu's rows**: Theme; Hide side panel; Show tabs in side
    panel; Command palette…; Keyboard shortcuts; Settings…; and the
    build's name. Anything to take out or add? The settings page
    leaves the keys read-only (a recorder is not built): wanted?
36. **The side panel's button is at the start of the tab bar** (two
    other placements are shot: the panel's foot, its edge), one wish
    for the whole window, and in a pane under 720px the panel opens
    over the note as a drawer. Right?
37. **"Horizontal tabs … in the side panel" was read as vertical
    tabs** (a list in the side panel, a setting, the default the top
    bar). With the list in the panel the panel stands at the pane's
    start edge rather than centred with the note, and the outline's
    current heading is drawn quieter than the shown tab. Right?
38. **The demo's plain URL shares** (the read of "peer support …
    enabled by default"): so it gives each note it opens an `id:` in
    its front matter, as eznote does. Acceptable for the demo, or
    should the id wait until a note is actually shared (a library
    option)?

Mission 9's; each is a decision the lead took so the work could
go on, and would take back on a word.

23. **The theme toggle has 10px above it and 4px below** (E2): it stays
    on the tab names' line, as you asked in mission 8, and the row is
    35px. Equal gaps on that line need a 30px row, which the 31px shown
    tab does not fit. Right, or should the row grow, or the toggle
    leave the names' line?
24. **`bare` has no edge resizing even for a floating window** (the
    compositor's own binding resizes it), and **awesome is `bare`**
    though its default config floats windows and draws title bars.
    Right?
25. **At most twenty confirmations a call, not eight** (M2): on pages
    of bait the first load missed half of what both judgements would
    remove (51% against 42% on Haiku), for 12% more solo calls over the
    corpus. A hostile page can now make a call spend twenty single-item
    calls instead of eight. Right?
26. **The default prompt and thresholds are left as they were.** With
    the measured numbers, 50 points up on every threshold halves the
    wrong removals (23 to 9 of about 100) for a third more misses. The
    thresholds are yours (the policy); should the shipped default move?
27. **ytfilter asks for 500,000 tokens a day, which is one ordinary
    day** on the default model (about 460,000 for forty feed loads) and
    eleven minutes of the soak's scripted browsing. **Proposed, not
    made** (annotate.md, "What it costs"): 2,000,000, which covers a
    long day of 150 feed loads on Haiku 5.5 for at most 53 cents; the
    same number is at most 9 dollars a day on Sonnet 5.5 and 18 on Opus
    5.5, because a budget is in tokens and the plugin asks before it
    knows the model. Raise it, or keep a tight default the user widens?
28. **A description that lies about the content is believed** (M3: a
    bait title "explained" as a parody is kept every time, by every
    model). A sentence in the prompt halves it alone and not in a
    batch; it was not shipped on three invented items' evidence. Worth
    a larger test, or is this for transcripts and thumbnails to solve?
29. **"The overview"** in your list of panes names nothing in the code:
    the designer read it as the vault seen whole (a new tab, an empty
    vault). What did you mean?
30. **Which bundles do you ship**: the host's (`dist/release/`) or the
    container's (`dist/release-container/`, Ubuntu 22.04, glibc 2.35)?
    And should the AppImage step's clearing of the shared directory be
    reported to Tauri?

31. **ytfilter waits 1.5 seconds for answers on every feed response**
    (`deadline-ms`), and the soak measured that wait as what a page
    pays: a first-load batch is twelve seconds away, so the wait buys
    nothing there, and with the budget spent nothing is asked at all.
    With it at 0 a scroll's load is as fast as without the proxy.
    Should the default be 0 (the next load is filtered from the store,
    as now), or should the plugin wait only when an answer can come in
    time?
32. **U9 needs a choice**: a whole annotate call refused for the
    annotate grant's own budget reads "the model's replies could not be
    used", because the daemon's router fails the call instead of
    answering "denied". The router answering with the function's own
    denied error (my pick), or `held` reporting counters to the
    application?
33. *Answered 2026-11-24 (mission 10's brief): not taken ("none of the
    pane before/afters look compelling at all"); nothing of it is
    merged or carried over.* **The panes branch (`agent/panes-2026-11-18`): take it, part of it,
    or leave it?** It is an offer beside this branch, never merged
    ("An offer beside the branch" above says what on it is finished and
    what is half-done). If you take it: the fold into "N more" or
    mission 8's scroll for a bar with no room (the fold is off by
    default); four characters or eight for a tab's floor; and whether
    to ship Inter.

Mission 8's:

16. **`budget` and `unreachable` travel from the daemon as two fixed
    prefixes of the annotate interface's `detail`**, not as new cases of
    `icanhaz:annotate`'s own status: a new case there is a new version,
    and a new version asks every held annotator grant again, at every
    tray. The plugin WIT has the two cases, as you asked. Should the
    daemon's interface have them too, at the price of one consent round
    a holder? (annotate.md, "Mission 8")
17. *Answered 2026-11-18 (mission 9's brief, E1): a tiling session
    gets no controls. Built: the `bare` mode.* The mission-8 text:
    eznote off GNOME is `plain` (no frame, the app's own controls,
    Tauri's edge resizing); on a tiling compositor the controls are
    drawn and do little.
18. **Smooth scrolling stays on in eznote** until you have run
    `measure-scroll.sh --compare` on your desktop; `EZNOTE_WEBKIT_SMOOTH_SCROLLING=0`
    turns it off. Should off be the default if it feels better there?
19. **The share and AI dialogs keep their titles** (C4 removed every
    *panel's*): they are dialogs. Should they go too?
20. **The pane heads are 35px** in the demo and eznote (C2): the tabs
    are centred in their own bar, so the bar took the tabs' height; the
    other way was to move the lights and the toggle 5px down. And the
    Files panel's rows are the menus' 31px.
21. **A start whose binding changed asks again only for plugins the
    daemon holds nothing for** (A3): what a daemon holds stands as it
    holds it, a daemon that returns included. A plugin whose every grant
    you revoked there is therefore asked for again at the next changed
    binding. Should the daemon remember a revocation?
22. **`service install` puts a new database's key in the file** even on
    a desktop with a keychain (the service must read it at boot);
    `--db-key-source keychain` overrides. Right?

Mission 7's; each is a decision the lead took so the work could go on.

10. *Answered 2026-11-17 (mission 8's brief, A2): the keychain where
    one is reachable, a choice, a record. Built.* The mission-7 text:
    a new database's key went in the key file, never the keychain
    (`0600`, in the `0700` instance root), because a service started at
    boot could not otherwise open its own database.
11. **"Disabled" is per tenant (or client), plugin and host**, not per
    plugin: a tripped breaker stops a plugin for the host whose traffic
    failed it, so one site cannot switch a plugin off for the others.
    `witm plugin list` shows what is tripped. Is a plugin-wide switch
    still wanted beside it (the existing `enabled` flag is the manual
    one)?
12. *Answered 2026-11-17 (mission 8's brief, A3): installed but not
    running is an outage; no longer installed is gone, and the proxy
    goes back to a child. Built.* The mission-7 text: `auto` stepped up
    by itself and never down.
13. **A returned error from a plugin is a failure under the policy**
    (it failed closed whatever the policy before). A plugin that blocks
    by returning an error stops blocking once its operator sets it
    fail-open; the command says so when it is set.
14. **Plugin pages are opened in a browser by a five-minute ticket URL**,
    because the admin API has no browser session and its CORS allows any
    origin; a cookie login would have been an ambient credential on that
    origin. Is a ticket what you want, or a real web UI session one day?
15. *Answered 2026-11-18 with numbers (mission 9, M2; annotate.md,
    "Question 15"): keep the trade.* A batch and a solo judgement
    differ on 8 to 10% of items because scores are noisy by about a
    hundred points and a fifth of the items sit within a hundred of a
    threshold; the path that needs both to agree is what halves the
    wrong removals. Prompts that make the two agree more do it by
    making both milder, which the thresholds do as well: the default
    prompt stays. The mission-7 text: solo confirmations remove less;
    is "fewer removals, none steered by a neighbour" the trade you
    want, or should the prompt be tuned so they agree more often?

Mission 6's:

1. *Answered 2026-11-16 (mission 7's brief): `embedded` is removed;
   the default is `auto` (the user's daemon, else a child).*
2. *Answered 2026-11-14 (m48).* The mirror's lease: the default is `0`,
   trust the copy while the daemon is away; a positive lease is the
   opt-in for fail-closed. Since mission 7, with a positive lease and the
   daemon away past it, a fail-closed plugin refuses its own traffic and
   a fail-open one is skipped (recovery.md).
3. *Answered (m54 to m56).* The component store: per-component
   visibility, private by default, the operator's to set.
4. *Answered (m56).* The anonymous principal is local only on a Unix
   socket or a loopback peer address.
5. *Answered (m61).* A remote daemon is reached over iroh, the node id
   as the pin.
6. *Answered 2026-11-14 (m70, m71): in owned modes the install is the
   consent; the operator of an owned child configures it on its own
   socket.*
7. *Answered 2026-11-16 (mission 7's brief, item 6): unreachable means
   unfiltered, and the page says so. Built.*
8. *Answered 2026-11-16 (item 4): not a manifest knob; the operator's
   policy, per plugin, with a breaker. Built.*
9. *Answered 2026-11-16 (mission 7's brief): 256 KiB of upstream
   response headers stays.*
