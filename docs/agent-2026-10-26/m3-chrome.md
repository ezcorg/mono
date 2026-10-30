# Mission 3, stream `chrome`: the menu label, the Commands, save as you type, the indicators' place

Branch `wip/chrome`, rebased on `822c6f4` (the harness). Items 7, 8, 9,
10. The evidence is `scenarios/chrome.scenario.mjs` (`menu-label`,
`commands-actions`, `settings-file-autosave`, `indicators-place`; `pnpm
scenarios --grep chrome`, both browsers, a shot per step). The first
reproductions were scripts in the package's `tmp/` (`m7-menus.mjs`,
`m8-commands.mjs`, `m9-autosave.mjs`, `m10-place.mjs`), which also took
the before/after shots below. Shots are
`shots/m3-chrome-<item>-…`, downscaled 50%. Firefox runs use fresh
persistent profiles per stage (`chrome-m7-<stage>-<mode>`, …) so a
before and an after start from the same vault.

## 7. The context menu label class

**Problem.** "Remove `ezco-mde-context-menu-item-label` from the component,
so agents stop using it."

**Reproduced** (`m7-menus.mjs`, the `?peer` demo, real keys and clicks,
Chromium and Firefox, light and dark): every menu that drew the label
opened and shot: the block menu (⌘/ in a paragraph), the selection menu
(⇧Home, its button), a callout's block menu (`/callout` Enter, Enter
for Note, ⌘/: the kinds with their check, the Collapsible switch), the
comment composer's chevron menu (the block menu's Comment), the share
dialog (the commands' key, "Share this", Enter), the presence detail and
the save dot's menu (after `demo.all()`). Shots
`m3-chrome-7-<menu>-before-<mode>-<browser>.png`. The label was a
`span` with `flex: 1`, nothing else; each row measured (height, where its
text starts): rows 30.9px, the text 7px down, 10px in (40px after a
glyph). Firefox's selection menu has one 45px row (Inline code: its
`</>` wraps in the glyph column; before and after alike; SESSION.md).

**Changed.** `context-menu.ts` appends the label as text; the share
dialog's radios the same; the rule went; `.ezco-mde-context-menu-check`
and `-switch` gained `margin-left: auto` (what `flex: 1` on the label used
to do: push them to the end). The item's own rule is unchanged.

**After**: the same script, `…-after-…`: every row the same numbers in
both browsers (one 6.9 vs 7.0 subpixel, as before); the menus look the
same, which is the point: nothing replaced the span.

**Tests.** `context-menu.test.ts` new case measures it (13px, 30.9px
rows, the text at 10/40px, the switch and the check 10px from the end;
both browsers). Every test that selected by the class reads the item's
own text (`itemLabel`, `focusedLabel`, `menuItem`, `menuLabels` in
`src/test/utils/dom.ts`).

## 8. The Commands results

**Problem.** "Components (Heading 1, 2, 3, Bullet list, etc.) shouldn't be
available in the 'Commands' results."

**Reproduced** (`m8-commands.mjs`, both browsers, ⇧⌘P in Chromium, ⌥⌘P
in Firefox, real keys): the `?peer` demo listed 21: the 16 insertions,
then Open a peer pane, Share this note…, Open share link…, Edit live,
Show who wrote what. "head" gave the three headings, "save" nothing.
Shots `m3-chrome-8-*-before-*`.

**Decided.** An action acts on the editor; an insertion puts a block or
text into the note at the caret. `SlashCommand.kind: 'insert' | 'action'`
on the definition (the command knows what it does; a per-place list was
the other way). Insertions: every default slash command (headings,
lists, code block, terminal, quote, callout, math, footnote, embed,
table, divider, front matter) and the model's prose commands (Ask AI,
Continue writing, Summarize note: they write at the caret). Actions:
sharing and live mode, and the editor's own (`commands/palette.ts`, each
offered only where it can act): Save; Save as you type / Stop saving as
you type (by state); Toggle files panel, side panels, links panel,
comments panel. Unmarked commands (a host's `toolbar.commands`) stay
actions, so no host breaks; the `/` menu drops actions. The demo stopped
passing the insertions to its toolbar. Not added: fold/unfold all
(folding has no command for every block; a TODO in palette.ts), the
settings mode (it is the plain palette's "Settings" row).

**After.** `?peer`: 9 (Open a peer pane, Save, Stop saving as you type,
Toggle links panel, Toggle comments panel, Share this note…, Open share
link…, Edit live, Show who wrote what); plain demo: 6 (Save, Stop saving
as you type, the four panels). "head", "list": nothing. `/` still the 16.
Both browsers. Shots `m3-chrome-8-*-after-*`.

**Tests.** `palette.test.ts` "The Commands hold actions, the `/` menu the
insertions" (3, both browsers: the commands' key lists no insertion,
"heading" finds none, Enter on the autosave pair turns it and the list
then offers the other; the plain palette offers none; `/` offers exactly
the insertions and no action); the command-mode cases there,
`toolbar.test.ts` and `shortcuts.test.ts` now use actions.

## 9. Save as you type, and the dirty indicator

**Reproduced** (`m9-autosave.mjs`, the plain demo, both browsers):

- (a) A note: "Files › Autosave" toggled off from the palette's settings
  mode, typed: the dot shows "Unsaved changes · autosave off", the
  setting stays off, the file unchanged, ⌘S writes it. No bug.
- (b) The settings file (`.settings/theo/devices/<id>.yaml`, opened from
  the settings mode) with autosave off, typed in: **the dot stayed hidden,
  "Saved"** (it read only the prose document's `dirty`). ⌘S wrote it.
- (c) The settings file open with autosave on, "Autosave" toggled off
  (a click on the field: the editor's keys do not reach from the code
  view, SESSION.md), then typed: **the setting came back on**; the file
  said `files: {}` again. Shot `m3-chrome-9-settings-reenabled-before-*`.

**Cause.** The lead's reading, confirmed: the toggle wrote
`autosave: false` into the very file the code view showed, but the view
still held the text from before, and its autosave (codeblock's, fixed to
the value when the view was made) wrote that text back; the config read
it, and the choice was gone. In Firefox (OPFS, no watch, writes taking
seconds) the same with more ways to lose: a view still loading took the
old text after the write, and a person typing before the write landed
left the view unable to take it in.

**Fixed** (`filesystem.ts`, `settings.ts`, `save-indicator.ts`, config):

- The code view never uses codeblock's autosave; `filesystem.ts` writes
  it after a 500 ms pause when `files.autosave` says so at each edit.
- `codeDirty` (a person's edit: CodeMirror's user event) and `unsaved()`;
  the dot reads `unsaved()` and hears `watchUnsaved` (no file event per
  keystroke: the panels re-read on those).
- `refresh` covers the code view: it waits for the view's own load, then
  lays the file's change (one replaced span) under the edits not yet
  saved, mapped through them (`ChangeSet.map`), as a host sync (nothing
  marked unsaved, nothing written). `settings.set`/`unset` call it when
  the scope's file is open. A settings file saved from the view is read
  again at once (Firefox cannot watch).
- config: a write is done once the settings file is; the schema beside
  the files is written after, not awaited (most of Firefox's wait).

Weighed: saving the view's edits before a chrome write (the first fix):
simpler, but it wrote what the person had not saved, with autosave off.
Editing the choice into the buffer as text: would duplicate the config's
YAML writer. The rebase keeps both and writes nothing unasked.

**After** (both browsers, every step): (b) the dot "Unsaved changes ·
autosave off" while the settings file has edits, gone on ⌘S; (c) toggled
off with the file open, typed, ⌘S: the file keeps `autosave: false`, the
setting stays off; typed again and the dot's switch turned on: the file
has the edits and `autosave: true`; typed on: written after a pause.
Shots `m3-chrome-9-*-after-*`.

**Tests.** `settings.test.ts` "holds Save as you type off while its own
file is typed in…" (both browsers): off from the Commands by keys with
the file open, the view shows the write, typing leaves the file and the
setting alone and the dot dirty, ⌘S writes the choice and the edits, a
choice made elsewhere while edits wait lands in the file alone and in
the view with the edits (still dirty), the dot's switch turns it on and
writes both, typing on autosaves. `status.test.ts`, `autosave.test.ts`,
`code-files.test.ts` pass.

**Scenario.** `settings-file-autosave`: the same, step by step on the
host's page (fresh words per run, the profile keeps the file).

## 10. The presence indicator (with 9's save dot): its place

**Before** (`m10-place.mjs … now`, both browsers, 1400 and 1000, light
and dark, the `?peer` demo shared and live): the circle, its sync dot
and the save ring sit inside the search pill's right end, in both
panes. Shots `m3-chrome-10-now-*`.

Candidates, shot by moving the slot in the page by script (mock-ups:
nothing in the library changed yet), `m3-chrome-10-{A,B,C}-*`:

- **A. The title bar's right, beside the pill** (between the pill and
  the theme switch; in the peer pane before "Peer ×"). The pill leaves
  its absolute centre and takes the room between the lights and the
  indicators, up to its 360px, centred there. Reads as the window's
  state, where Docs, Figma and VS Code Live Share put who is here (top
  right, by the share and the window's own controls); the field stays
  a field. Cost: the pill narrows when they show (at 1000, two panes,
  ~200px: "sharing.md" still fits); the demo's title-bar CSS changes.
- **B. The title bar's left, after the traffic lights.** Like macOS's
  edited dot by the close light: the save state where a Mac shows it.
  The pill keeps its centre. But presence there reads as part of the
  window's controls, far from the share and theme, and the eye looks
  for people at the right.
- **C. The note's top right corner, under the title bar** (the
  `toolbar: false` corner, used for every host). Independent of the
  host's chrome (eznote mounts the toolbar elsewhere; nothing to place).
  But it stands on the note: over a long first heading, scrolled away
  with nothing to stick to unless made sticky, and it puts chrome on the
  page the owner keeps quiet.

**Argued for: A.** Outside the input, as asked, in the window's chrome
and not on the note; where people look for who else is here. The
library side: the slot leaves the panel and becomes its own element the
host places (`toolbar.indicators: { mount }`, or the editor's
`indicatorsOf(editor)`), with a default for hosts that place nothing:
right after the toolbar panel in the toolbar's mount (outside the pill),
and with no toolbar the corner, as today. Quiet stays (the slot takes
no room until something shows), keys stay (the buttons in the tab
order after the field). The demo puts it before its theme switch and
lets the pill flow.

**Decided by the lead: A**, with `toolbar.indicators: { mount }`
mirroring `toolbar.mount`; no `indicatorsOf` (nothing needs it). As the
lead accepted: A moves the pill off the window's centre by 14 px at rest
(it centres between the lights and the theme switch), and shifts it when
the indicators appear.

**Built** (`ui/chrome-end.ts`, `toolbar.ts`, `index.ts`, styles, the
demo):

- `toolbar.indicators.mount()` is asked whenever an indicator draws; the
  slot (one per editor) is appended there. With no option, it goes right
  after the toolbar's panel, in the toolbar's mount; the editor's own
  toolbar place (`.ezco-mde-toolbar-slot`) lays the pill and the slot in
  a row (`:has`), level, the slot right of the pill. No toolbar: the
  corner, as before. The toolbar's destruction takes the slot with it.
- Quiet as before (`display: none` while nothing in it shows); after the
  panel in the page's order, so Tab from the field reaches the presence,
  and Enter opens its detail.
- The demo: `.mac-titlebar-indicators` (`display: contents`, so an empty
  slot costs no gap) before the theme switch and before the peer pane's
  "Peer ×"; the pill flows (`flex: 1 1 0`, up to 360px, `margin: 0
  auto`) between the lights and what stands at the bar's end.
- ⌘S is caught on the editor's root, so it does not save while the focus
  is on an indicator, now outside the root (SESSION.md).

**After**: `m3-chrome-10-after-{1400,1000}-{light,dark}-{chromium,firefox}.png`
(the mock-up A, now real: the circle, its dot and the save ring right of
the pill, before ☀◐☾ and "Peer ×"; at 1000 the pill ~200px, the name
whole), `m3-chrome-scn-indicators-place-*` (quiet, shared, the detail
opened by Tab and Enter).

**Tests.** `status.test.ts` (both browsers): with no option, outside the
toolbar, its next sibling, right of the pill and level with it, Tab from
the field reaches it; a new case with `toolbar.indicators` in a title
bar row: quiet (no room) until edits wait, then in the host's element,
right of the field, left of the bar's control, within its height, the
field narrowed to give it room, Tab reaches it, gone once saved.
`visible.test.ts` passes (both). Scenario `indicators-place`.

## Gates (at the branch tip)

- markdown-editor `pnpm typecheck`, `pnpm build`: clean.
- `pnpm test:run` (Chromium, the whole suite with the shared-surface
  suites): 76 files passed, 2 skipped; 1011 tests passed, 5 expected
  failures, 135 skipped; node config 18 passed. First run.
- Firefox (`vitest.firefox.config.ts`, `--no-file-parallelism`): visible,
  nav-layout, rail, list-alignment, layout, comment-margin, block-actions,
  code-files, autosave: pass; codeblock (3), front-matter (1),
  selection-menu (1) fail, the same 5 at `822c6f4`'s sources (run to
  check; SESSION.md). Also passing in Firefox: context-menu, palette,
  toolbar, settings, status. `shortcuts.test.ts` "Panels" fails in
  Firefox at the base too.
- config: 7 passed (dist rebuilt).
- `pnpm scenarios --browser both --url http://127.0.0.1:5177/`: 12/14;
  the chrome four pass in both; `share-join` fails in both on "the
  peer's title bar names the joined note" (empty), the harness's open
  item, not this stream's. One earlier run had Firefox's `menu-label`
  error while the host profile warmed; it passed on the next two runs.

## For the lead

- Model commands (Ask AI…) are insertions (confirmed).
- ⌘S with the focus on an indicator does not save (SESSION.md).
- Commits carry `Co-Authored-By: Claude Opus 5.5`, not the brief's
  Fable line.

## After the critic's review

**1. The settings file had two writers (blocker).** The critic's probe
(`tmp/critic-keep/race-repro.mjs`: type a comment line with autosave on,
"Stop saving as you type" ~450 ms later, eight rounds) lost the choice
in Firefox on a disk profile (round 0: setting, file and view back to
`true`, the maintainer's report), deleted six of eight typed lines, once
garbled the YAML so no setting could be changed; Chromium lost a line in
2 of 3 runs. Causes, confirmed: the code view's save and `Config.put`
unordered; the config's re-read after a view save not on the config's
chain; `codeBase` taken from the view when the save event came, not from
what was written.

Fixed:
- One chain per code view (`filesystem.ts`): its saves (`writeCode`) and
  a write of the same file from elsewhere (`writeCodeFile`) run one after
  another. `settings.set` on the open scope file: after the view's
  writes under way, none during; the config re-reads, writes, and the
  view takes the change in under its unsaved edits. The re-read after a
  view save is on the same chain.
- `codeBase` is the text written (taken as the write starts) or the
  view's initial text; edits typed during a slow write stay edits since.
- config: a re-read runs on the writes' chain (one started before a
  write and finished after it put the old values back: Firefox's vitest
  showed `get` true right after `set(false)`); a file that would not read
  back with the value is never written (the old one kept); unsetting a
  path whose parents are missing writes the file unchanged.

Evidence: the critic's probe at the tip: Chromium 8/8 rounds, the
choice and every line kept; Firefox on a disk profile 8/8 (warm). One
earlier Firefox run (a cold disk profile, the whole vitest suite running
beside it) had round 0 still on at the probe's 6 s look, the line kept:
the choice queued behind the view's slow write and landed after it
(round 1 found it off). On a slow disk the switch can take seconds to
show; it is not lost. Scenario `settings-file-race` (eight rounds, typed with autosave
on, off 200–800 ms later, every line in the view each round and in the
file after ⌘S, the setting off): both browsers, and Firefox with
`--ff-disk`. Vitest: the race on a filesystem whose writes take 150–500
ms, eight rounds (`settings.test.ts`, both engines).

**2. Leaving dropped unsaved edits with autosave off.** Decided by the
lead: off means no write per keystroke, not edits thrown away. Leaving a
file (another opened), closing, the editor destroyed and the page's
`pagehide` write the note's and the code view's unsaved edits whether or
not autosave is on. Tests: `autosave.test.ts` (with autosave off: opening
another file, closing, `pagehide` each write; with nothing unsaved
nothing is written), `settings.test.ts` (the settings file's edits
written when another file is opened). The test editors got a file each
(`test-N-xxxx.md`): a destroyed editor now writes, and the shared
`test.md` carried one test's text into the next.

**3. ⌘S beside the editor.** The save key is heard on the document for
the editor's root and its chrome outside it (`chromeOutside`: the
toolbar's panel, the indicators' slot). Test: `status.test.ts`, ⌘S with
the focus on the dot and in the field writes (both engines).

**4. Autosave on for a moment after a reload.** The first write as you
type waits for the settings to be read, then decides (the note's and
the code view's). The critic's probe: typed at once after a reload in
Firefox on disk (settings read 1.4–3.5 s later): not written.

**5. More Commands.** Final list, the editor's demo with a share (in
order): the host's (Open a peer pane), Save, Save as you type / Stop
saving as you type, Fold this block, Unfold all (while folds exist),
Toggle files panel, Toggle side panels, Toggle links panel, Toggle
comments panel (each where its panel exists), Share this note…, Open
share link…, Edit live / Stop editing live, Show who wrote what; then
the toolbar's own: Open file, Create new file, Import file(s), Import
folder, Settings (each runs as in the plain palette: the command mode
left for the mode it opens). Tests: `palette.test.ts` (the five listed,
Settings by name opens the settings mode, Fold this block then Unfold
all), scenario `commands-actions`.

**6. Small.** The `menu-label` scenario's callout step now types its
own paragraph out of the note's closing list and waits for the caret in
the callout (it measured a list item's menu), and asserts the kinds and
the switch. `config.test.ts` waits for `schema.json` (written after the
settings now, not awaited).

## Gates after the review (at the branch tip)

- markdown-editor `pnpm typecheck`, `pnpm build`: clean. config: 8
  passed (dist rebuilt). codeblock (`toolbar-core.ts` changed, dist
  rebuilt): 88 passed, 27 skipped; its 4 e2e files cannot start here, as
  before.
- `pnpm test:run` (Chromium): 73 files passed; 1015 tests passed, 5
  expected failures, 135 skipped; three tests failed under the load of
  two Firefox probes running beside it (link-preview, code-tabs,
  rich-embeds) and pass alone (37, 14, 33). Before the per-editor test
  file, 49 failed: test editors shared `test.md` and a destroyed one
  now writes.
- Firefox: settings, autosave, code-files, status, palette, toolbar,
  context-menu, visible: 76 passed. Shared-surface set: 165 passed, 4
  failed, all among the 5 that fail at `822c6f4` (SESSION.md).
- Scenarios, both browsers: 14/16; the chrome five pass in both;
  `share-join` fails in both on the peer's empty title bar (the
  harness's open item). `--ff-disk`, the chrome five: pass.
- The critic's probe: Chromium 8/8, Firefox on disk 8/8; the reload
  case: typed right after a reload with autosave off, not written.

## After the acceptance pass (its record: 5da0eda)

- **F1, a line cut as a setting landed (Firefox, disk).** Cause: the
  file's change was one span from the common prefix and suffix of
  characters, mapped through the unsaved edits with the change *after*
  them at one place; YAML's writer ends the file with a newline, so the
  change was a `\n` at the very end, where the person was typing, and
  it landed inside the line (`# round` / ` 1 d6xp`). Now
  (`ui/line-change.ts`) the change is cut on line boundaries (the lines
  that differ, whole; a difference in trailing newlines alone is no
  change) and laid before the unsaved edits at one place. A choice that
  cannot be written is not: the setting goes back, the dot turns the
  danger colour with the reason in its title, the field says it; no
  page error. Tests: `line-change.test.ts`; `settings.test.ts` "never
  cuts the line being typed" (400 ms writes, on from the dot, a line
  typed key by key while "off" is written, the file parses) and the
  unparsable-file case. Scenarios: `accept-chrome-settings-file-rounds`
  (the pass's: on from the dot, a line at once, off by the Commands,
  eight rounds), `settings-file-race`.
- **F2, the switch lagged the write.** Settings are optimistic: `set`
  changes what `get` says at once, the write follows on the chain, the
  last press stays, a failed write reverts with the problem shown.
  Test: two presses 60 ms apart under 500 ms writes: the last stays,
  in the file too.
- **F3, a code block's field takes the focus after a reload
  (Chromium).** On the base too (its sources run with the pass's probe:
  the same `focusin` on `cm-toolbar-input`, `src/App.tsxBeta line
  here`). Recorded in SESSION.md for the lead; shot
  `m3-chrome-f3-focus-stolen-base-chromium.png`. Not fixed here.
- **F4, "Create new file" named the new file early, keys reached the
  old note.** Making and opening is one step in the toolbar
  (`switchTo`): the field keeps the old name, "Creating …" under it,
  takes no keys, names the new file once it is open; while any file is
  being switched to, the note takes no input (a plugin, not
  `setEditable`, which a share may change meanwhile). Probe
  `tmp/probe-create.mjs`: the field says `test.md` until the new file
  opens; nothing reaches `test.md`.
- **F5/F6 (the lead's).** The save dot shows whenever a file is open,
  quiet at rest: a 6 px filled muted dot (8 px coloured when unsaved,
  saving or a problem), so beside the presence's hollow "waiting" ring
  the two read apart. With autosave on a pending save is drawn as saved
  until it lasts a moment (no blink per word). Tests `status.test.ts`
  (the forms measured), scenario `indicators-place`.
- **Minor items** recorded in SESSION.md.
- **Found while re-running the acceptance on disk.**
  - The save dot said "Saved" with writes still queued: `saving` was
    counted when a save's turn on the chain came, not when it was asked
    for, so between two queued saves (a second each on disk) it read 0,
    and a reload then lost the last round's line. Counted from the ask.
  - The acceptance's rounds scenario now waits for the new file to be
    open (not only named in the field) and for queued writes to land.
  - Two regressions the whole suite caught and fixed: `loadFile`
    returning a wrapper's promise reordered the comments' "Open as file"
    (the load's own promise is returned again; SESSION.md); an
    optimistic press told inside `set` made the comments panel read its
    own anchoring back (presses are told a microtask later).

### Gates (at the branch tip)

- Typecheck, build: clean. config 8, codeblock 88 (+27 skipped; its e2e
  files cannot start here).
- `pnpm test:run` (Chromium): 74 files; 1020 passed, 5 expected
  failures, 135 skipped; three failed in the run (link-preview,
  code-tabs, rich-embeds) and pass alone (84), as in every run here.
- Both engines: settings, autosave, code-files, status, palette,
  toolbar, line-change, comment-margin: 105 passed in Firefox, and in
  Chromium.
- Scenarios, both browsers: 22/24 (the chrome five and the acceptance's
  four pass in both; `share-join` fails in both on the peer's empty
  title bar, the harness's item). Firefox `--ff-disk`: the acceptance's
  rounds (the note, the settings file), `settings-file-autosave`,
  `settings-file-race`: pass.
- The acceptance's F1 probe (`tmp/acc/ffrace.mjs`, fresh disk profile,
  four rounds of on from the dot, a line at once, off from the dot):
  every line whole, the dot's state flipping at once, the file's view
  taking `autosave: false` within 2 s, no page error.

## After the second acceptance pass (its record: aeb7273)

- **G1, a space lost as a setting landed (Firefox, disk).** Two causes,
  both fixed: keys the browser had put in the page and CodeMirror had not
  read yet (a space at a word's end) were gone over by the settings'
  dispatch: CodeMirror's observer is flushed first (never during a
  composition). And the file's change was one span of lines: YAML's
  writer re-indents comments far from the key, the span reached the
  typing and was held back, and the view's next save wrote the old value
  over the choice. The change is now hunks of whole lines
  (`lineHunks`, a longest-common-lines diff), each taken only where no
  unsaved edit meets it; a new line begun right after a hunk's last line
  does not count as meeting it. So the view after a settings write is
  the view before with only the settings' lines changed. A choice made
  while the file being typed does not parse (a key before its `:`)
  waits for it (up to about 7 s) before it is refused, and such a
  passing parse failure does not turn the dot red.
  Tests: a property test (50 rounds of random lines typed key by key,
  settings writes of 250 ms landing at a random key, every line whole,
  the file parsing; both engines), the new-line-after-the-key case (it
  fails without the rule), `lineHunks` tests. The pass's probe on a
  disk profile, both kinds (`comment`, `key`): 10/10 rounds, every line
  whole, the file parsing, the setting where left, after ⌘S and a
  reload too. Scenario `accept2-chrome-settings-on-then-type` (the
  probe's run): passes in both browsers and on disk.
- **Never stuck with a broken settings file (decided: repair).** The
  config keeps the values last read from a file that does not parse
  (they used to fall to the defaults), and the dot's menu offers "Repair
  the settings file": its text to `<file>.bak` beside it, the file
  written afresh from those values, the switch working again. The dot
  and the field say when the file is not read, not only when a write
  fails. Tests: config (`repair`, values kept), `settings.test.ts` (the
  menu item repairs, the toggle works after).
- **G2, keys typed after "Create new file" lost.** They are kept from the
  press until the new file is open and the focus has landed there (a
  frame or two after the load), and typed into it: characters, Enter,
  Backspace. Only keys meant for the note are held (the file tree's
  rename takes its own). Test: `toolbar.test.ts` (keys in the field and
  in the note during a 700 ms create: all in the new file, in order,
  none in the old); scenario `accept2-chrome-new-file-typed-at-once`:
  both browsers and on disk.
- **G3, a comment-only settings file lost its comment; `{}` written
  flow.** The config keeps a file's comments when it has no map yet, and
  writes block style into an emptied `{}`. Test: config.
- G5, G6 recorded in SESSION.md.
- Firefox on a disk profile is slow with OPFS: Firefox's bugs
  https://bugzilla.mozilla.org/show_bug.cgi?id=2072928 and
  https://bugzilla.mozilla.org/show_bug.cgi?id=2072923; disk timing
  gates no item here.

### Gates (at the branch tip)

- Typecheck, build: clean. config 10.
- `pnpm test:run` (Chromium): 77 files; 1027 passed, 5 expected
  failures, 135 skipped; node 18.
- Both engines: settings, autosave, code-files, status, palette,
  toolbar, line-change, comment-margin: 109 passed each; file-tree in
  Firefox: one case fails, as at 822c6f4 (SESSION.md).
- Scenarios, both browsers: 25/28; `share-join` fails in both on the
  peer's empty title bar (the live-boundary stream's); `type-both-ways`
  failed once in Firefox and passes alone. Firefox `--ff-disk`, every
  chrome and acceptance scenario: 11/11.

## After the third acceptance pass (its record: a427b88)

- **H1, a settings file saved broken read "Saved".** The config read it
  on every save but told no one (its values, the last read well, had
  not changed); it now tells when its problems change, so the dot's
  error form and the field's word come at once. A choice made while the
  file is broken waits for it only while it is being typed in (an edit
  in the last 3 s), else it is refused at once and says why.
- **H2, Repair threw the file away.** Repair mends: the lines the parser
  stops at are taken out (up to eight), comments and every key that
  parses stay, any value last read well that is missing is put back; the
  file as it was goes to `<file>.bak` and the field says so. The values
  last read well are kept beside each file (`.<name>.good.json`), so a
  file found broken at load keeps them, not the defaults.
- Tests: config (mend; a fresh open of a broken file; repair puts the
  values back); `settings.test.ts` H1 and H2 (both engines). The pass's
  `accept3` scenarios (both browsers).
- Gates at the tip: typecheck, build clean; config 12; settings,
  autosave, status, code-files, palette, toolbar, line-change: 71 in each
  engine; scenarios `--grep chrome` both browsers 28/28; `pnpm test:run`
  1027 passed, two failed under load and pass alone (link-preview,
  code-tabs: 51).
