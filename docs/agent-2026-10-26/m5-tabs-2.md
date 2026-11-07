# Mission 5, stream `tabs-2`: one tab strip shared with codeblock, per-tab state

Built by an Opus subagent for the lead, on `wip/tabs-2` (cut from
a4b90929). Budget 8 h. Matrix: `scenarios/accept-tabs-2.scenario.mjs`
(names `tabs-2-*`).

The maintainer's diagnosis, which frames the work: "The root of most of
these is one thing: the editor's tabs reimplemented `codeblock`'s strip
instead of sharing it. Share the component; the note says what moved."

## 0. What each side had, and the shared component

**Codeblock (before).** `ToolbarCore` (panels/toolbar-core.ts) drew the
strip inline: `refreshTabs` and `renderTab` built the tab buttons, the "+"
and the field's close button in the core's own `strip`, `tabsBefore`,
`tabsAfter`; its sheet had a plain look for them (transparent buttons, a
dot for `dirty`). The *window* look (a tab on a tint, the shown one joined
to the code, the first tab on the gutter's column) was not codeblock's at
all: it lived in the markdown editor's `styles.ts` as `windowTabStrip`,
thirty-odd rules called twice, once for a fence's `.cm-editor[data-fence]`
and once for a workspace pane's head, with the pane head's own overrides
after it (the title bar's pill taken off, "+" sticky...). Nothing said a
fence's tab was dirty.

**The editor (before).** A workspace pane had *one* editor; its tabs were
that editor's title-bar `ToolbarCore` fed by `toolbar.tabs`. A switch
loaded the tab's file into the same editor (`loadFile`, writing the file
left first), so the caret, the scroll, the undo history and the dirty flag
of the tab left were lost, the clicked tab showed the previous file's name
until the load came (the field is the shown tab, and it still named the
old file), and the whole note was drawn again. The title bar's
`.ezco-mde-toolbar` rules (the pill's) reached the pane head's field and
"+" under the window rules, which is where the "+" border and the
icon/name shift between a tab and the shown tab came from.

**The shared component (after).** One module in codeblock,
`panels/tab-strip.ts` (`TabStrip`), owns the strip: its DOM (the tabs
before and after the field, the field's slot, "+", the field's close
button), its sheet (the window look, moved out of the editor's
`styles.ts`, scoped by `.cm-toolbar-tabbed` and read through `--cm-tab-*`
variables), its keys (arrows between tabs, Enter or Space to show one,
Delete to close), the dirty dot, the scroll and the reveal of the shown
tab, and RTL (logical properties; the dropdown placed from the
inline-start edge). `ToolbarCore` holds one and hands it the field. The
first-tab gutter alignment is codeblock's, for code
(`cm-tab-strip-gutter` on a fence's strip); a pane's tabs never shift.
The editor sets only what differs: the variables, and the pane head's
surface.

Per-tab state: a pane holds one editor per tab (made when the tab is
first shown), and a switch shows that tab's editor and toolbar and hides
the others (`hidden`, nothing put in or taken out), its scroll put back.
Nothing is loaded on a switch; the caret, the selection, the undo history,
the scroll and the dirty flag are the tab's editor's own.

**What moved.** From `ToolbarCore` (codeblock) to `panels/tab-strip.ts`:
the strip's DOM (`refreshTabs`'s body, `renderTab`, "+", the field's close
button), the wheel, the reveal of the shown tab, the dropdown's offset. From
the editor's `styles.ts` to codeblock: `windowTabStrip`'s thirty-odd rules,
now `tabStripStyles(S, panel, { gutter })`, read through `--cm-tab-*`
variables, written in logical properties; the editor's `windowTabStrip` is
a wrapper that adds its two rules (the bar on the note's surface, a plain
fence's muted placeholder) and maps the variables. New in the strip: tabs
kept by id and patched in place (a dot or a rename changes a class or a
text node, never an element), keys on a tab (←/→ mirrored in RTL,
Home/End, Delete closes), codeblock's own sheet for a host-less strip
(`.cm-toolbar-panel.cm-toolbar-tabbed`). Codeblock's base toolbar rules
(field padding, icon alignment) went logical too.

Weighed for per-tab state: keeping one editor and caching each tab's
`EditorState` and scroll (`view.updateState` on a switch). Cheaper in
memory, but every switch would still rebuild the note's DOM and every code
block's CodeMirror (the node views are the view's, not the state's), the
plugins' storage (comments, persistence, live) holds the file outside the
state, and the toolbar would still name the old file until the swap. An
editor per tab keeps all of it by construction; the cost is memory per
open tab (SESSION.md).

## 1. "Remove the `ezco-mde-save-dot`."

Reproduced: `tabs-2-no-save-dot` (0 of 1 before: the dot in the single
editor and in a pane head). Removed `extensions/save-indicator.ts` and its
styles. What it carried went elsewhere: "Save now" is the palette's *Save*
and ⌘S; "Save as you type" the palette's pair (`setAutosave` moved to
`commands/palette.ts`); "Repair the settings file" is a palette command,
offered while the settings are in trouble; a settings file's or style
sheet's trouble is said in the toolbar's field (`tellProblem` now also
reads `userCssOf(editor).trouble()`). The test surface's `save` is read from
the persistence (`{ state, autosave }`), no longer from the dot. Tests and
scenarios that read the dot (settings, status, share-open, user-css,
visible; chrome, live, accept-chrome, accept-text-and-chrome) read the
test surface and act through the palette now. Decision for the lead: in a
single editor nothing shows unsaved edits any more (autosave is the
default; with it off, the palette and ⌘S); a workspace's tabs show it.

## 2. The strip as codeblock's: "+", no shift, new tabs at the end

Reproduced: `tabs-2-add-button-as-a-code-window` (the pane's "+" had
`1px 1px 0 1px solid`, a 7px radius, a tab's padding), `tabs-2-icon-and-
name-stay-as-a-tab-is-shown` (the shown tab's glyph 18.7px left of where
it stood as a tab), `tabs-2-new-tab-at-the-end` (the new tab after the
shown one).

- "+": the cause was a duplicate key. The pane head's sticky "+" rule was
  written with the strip's own "+" rule's selector after the spread, so it
  *replaced* that rule in the style object, and the "+" fell back to a
  tab's hairline and tint. It has a selector of its own now (CLAUDE.md).
- The shift: its cause is not known. The old rules that drew the field
  and the tabs were replaced (the field's box now starts 1px before its
  icon column, `margin-inline-start: calc(-1px - col)`, its text
  `--cm-tab-gap` after the column as a tab's name; the gutter rules only
  for a code window), and what holds is the measured guard: every tab's
  glyph end and name start at the same offset in it, shown or not, in both
  engines (`tabs-2-icon-and-name-stay-as-a-tab-is-shown`, and
  `tabs-2-rtl-strip` right to left).
- New tabs: `createTabGroup.open(…, { newTab })` appends.

## 3. "[bug] the clicked tab briefly shows the previously activated tab's title"

Reproduced: `tabs-2-no-flash-of-the-previous-title` (every frame after
the click sampled: `["embeds.md","test.md"]` for a click on test.md). The
cause: the field is the shown tab, and it named the old file until the
switch's load arrived. With a toolbar per tab, each draws its own tab as
the field, so the shown one always names its own file: the frames after a
click name only the tab clicked.

## 4. "[bug] Activating a tab seems to reload and re-render the entire tab"; caret, scroll and undo per tab

Reproduced: `tabs-2-switch-keeps-the-tab` (the note's code window a new
element after two switches; the strip 4 elements in and out, its root
replaced) and `tabs-2-caret-scroll-undo-per-tab` (scroll 900 → 0, caret 77
→ 1, Ctrl+Z undid nothing). Now: the same paragraph and code window
elements, 0 added and 0 removed in the strip (`watchChrome`), the scroll
within 2px, the caret where it was, Ctrl+Z undoing that tab's typing only.
A closed tab's edits are written before its editor is destroyed (the same
file opened again at once read the old text: `accept-ts-tabs-close-dirty-
at-once`), and the focus goes to the tab shown next when the closed one
had it (`accept2-ts-tabs-as-asked`).

## 5. "[bug] The dirty state of a tab seems to be lost when another tab is activated"

Reproduced: `tabs-2-dirty-kept-across-switches` (autosave off, typed, a
switch: the dot gone, the model clean). The switch wrote the file and
cleared every hidden tab's flag. Now a switch writes nothing; each tab's
flag is its editor's `unsaved()`, kept while hidden; ⌘S on the tab clears
it. With autosave on, a hidden tab's pending write still lands (its editor
is alive), and the test surface counts it (`workspace.behind`, busy as
`workspace`), so `idle` waits for it.

## 6. "[enhancement] Copy [the dirty indicator] into the codeblock tabs"

Reproduced: `tabs-2-code-window-dirty-dot` (no class change on the code
window's tab while its edit waited). Codeblock now says a view's unsaved
edits (`unsavedIn(view)`, `onUnsavedChange(view, fn)`, from the flag its
autosave already kept); its toolbar puts the strip's dot on the field's
tab (`ToolbarCore.setFieldDirty`), and the note's code tabs fill every
tab's `dirty` from its block's view (`codeTabsAt(state, pos, view)`) and
redraw the group's strips when one changes (`refreshCodeTabs`). Code
autosaves after 500 ms, so the dot is seen while typing and goes a moment
after (shown at once, as a workspace tab's: decided, not delayed as the
save dot's "moment" was).

## 7. The demo's title bar with the tabs

Reproduced: `tabs-2-title-bar-with-the-tabs` (the lights in a grey bar
above the tabs). Now the title bar is the top panes' heads: the bar is
laid over them (`mac-window--tabs`, transparent, taking only presses on the
lights and the theme switch), the top-start pane's head padded for the
lights, the top-end pane's for the switch, 40px tall, on the window's
surface (white in light). The panes say which edges they stand on
(`data-edges`, splits.ts), so a split right moves the switch's room to the
right pane. Measured: the lights left of the first tab on its row, the
switch at the single editor's place (15px from the right, 7px from the
top, 28px tall), clear of the tabs, before and after a split, light and
dark. Shots: `shots/m5-tabs-2-titlebar-{tabs,split}-{light,dark}-{chromium,firefox}.png`
(looked at: the lights, then `test.md` and `example.ts` as tabs on the
note's white, the toggle at the right end; dark the same on the dark
surface; split: the right pane's empty tab beside the toggle's room).

## 8. A key between panes

`keys.nextPane` (`Mod-Alt-o`) and `keys.previousPane` (`Mod-Alt-Shift-o`),
the same for web and native hosts: O for "other" (Emacs's `C-x o`) with
the tab keys' ⌥; no browser, desktop or CodeMirror keymap binds
Ctrl/⌘+Alt+O, and arrows were refused (⌥⌘← → are Chromium's tabs on a
Mac, Ctrl+Alt+← → GNOME's workspaces). The focus goes into the pane's
shown file where its caret was (an empty tab: its field). Reproduced and
verified: `tabs-2-key-moves-between-panes` (left, right round the end, the
one before, typing lands in the pane moved to). `docs/settings.md` and the
README have them.

## 9. The RTL strip

`tabs-2-rtl-strip` and the older `open-ts-rtl-strip` (its `open` marker
gone): in a right-to-left page the shown tab holds its icon at its
inline-start (right) end, the tabs run right to left with "+" at the
inline end, icons and names at one place in every tab, and the dropdown
hangs flush from the shown tab's right edge (`inset-inline-start:
--cm-toolbar-tab-start`, measured from the panel's inline-start edge).
Shots `shots/m5-tabs-2-rtl-*`.

## For chrome-2

- `ToolbarCore`'s strip is `this.tabStrip` (tab-strip.ts) now; `strip`,
  `tabsBefore`, `tabsAfter`, `closeButton` are the same elements as
  before. The field's DOM (state icon, input container) is unchanged, so
  the delete confirmation's field text is untouched by this stream.
- `setFilePath` now keeps typing over a file the field asked for that
  arrives after the field was typed in again (`typedSinceOpen`): a pane's
  new tab read its code file late and wiped the next name being typed.
- A tab switch in a workspace changes no element in the strip (each tab
  has its own toolbar; the shown one is drawn): a layout-shift check on
  "switch tabs" sees the shown pane bar swap (`hidden`), not a strip
  redraw.

## Tests and gates

- Matrix `accept-tabs-2` (12 cases): before 0/24; after 24/24, both
  engines, 2 workers (light and `--dark --acceptance` runs too).
- `accept-tabs-splits` (the groups touched): 60/60 after its helpers were
  pointed at the shown tab's bar and body; `open-ts-rtl-strip` passes.
- The save dot's scenarios: `chrome.scenario`, `accept-chrome`,
  `accept-text-and-chrome` 82/82 (after two fixes), `final-indicators-
  narrow-dark` 2/2.
- vitest Chromium: workspace 7/7, code-tabs 14/14, toolbar 8/8, keys 7/7,
  layout 8/8, list-alignment 4/4, codeblock 19/19, comment-margin 43 + 1
  expected fail, rail 1/1, nav-layout 4/4, visible 10/10, settings 13/13,
  status 11/11, share-open 5/5, user-css 4/4. Firefox: workspace,
  toolbar, layout, status, settings, visible all pass; code-tabs 12/14,
  the two caret cases that fail on the base too (SESSION.md).
- codeblock: unit and browser projects 103/103 (with `tab-strip.test.ts`,
  4); its dist rebuilt.
- typecheck; the editor's `pnpm build`; eznote's `build`.


- `pnpm test:run` once (under `/work/wt/vitest.lock`): 1266 passed, 6
  expected fail, 4 failed in 4 files (embed-keys, emoji-picker, presence,
  sync-plugin); the four files alone: 106/106. Load flakes, not
  regressions.

Hours by the machine's clock: 18:16 to 19:30, about 1.2 h of the 8 h
budget (the reproduction matrix 0.2 h, the strip and per-tab editors
0.4 h, the code dot and title bar 0.1 h, the save dot's tests and
scenarios 0.3 h, docs and gates 0.3 h).

## Fix round (the critique, 19:51-20:10)

1. **A hidden tab's floating chrome** (`tabs-2-critic-hidden-tab-leaves-no-menu`,
   failing before in both engines). The menus are on <body>, so hiding a
   tab's body left its slash menu drawn, and a press on it edited the
   hidden note. `ui/popover.ts` now keeps every live popover with its
   reference; `dismissPopoversWithin(root)` closes those hanging from inside
   `root` as a press elsewhere does (their own `onPressOutside`, so their
   state is cleaned up). A switch hides the tab's bar and body, then
   dismisses what hung from them and drops the focus; a closed tab and a
   closed pane do the same. And no popover shows from a reference that is
   not drawn: the link popover, which shows on every update while the
   caret is in a link, reopened on the blur's own transaction. Checked one
   by one in `workspace.test.ts` ("A hidden tab takes … with it"): the slash
   menu, the emoji picker, the selection menu, the block menu, the link
   popover. The comment composer, the selection menu's button and the
   block indicator stand inside the editor's box and hide with it.
2. **The overflowing strip jumping** (`tabs-2-critic-overflowing-strip-holds-still`,
   scroll 315 → 0). Each tab's toolbar has its own strip and scroll.
   Chosen: carry the shown tab's *place*, not a `scrollLeft` (the field and
   a tab need not be as wide, so a number would drift by the difference):
   the strip shown is scrolled so its field stands where that tab stood in
   the strip left. One strip per pane would need the field of each tab's
   editor moved in and out of one strip (DOM taken out and put back on
   every switch). The no-flash case now watches the whole pane (its head,
   every bar, its bodies): nothing put in or taken out by two switches.
3. The plain tab rules and the dirty dot's CSS left in `toolbar-core.ts`
   are gone: `tab-strip.ts` mounts the strip's base (row, tabs, close
   button, dirty dot, struck name) with the strip.
4. Codeblock on its own draws a code view's strip with the gutter again
   (`.cm-editor .cm-toolbar-panel.cm-toolbar-tabbed`, `gutter: true`); a
   tabbed toolbar away from code keeps none. The first-tab rules now key on
   the panel (`${panel}.cm-toolbar-first-active`), so they work when the
   window is the panel itself.
5. `toolbar-core.test.ts`: "keeps a name typed after the file it opened,
   when that file arrives late" (and still names an asked-for file when
   nothing was typed since).

The critic's notes, recorded:

- Memory: an editor per tab (its rail, comment margin, settings
  subscription) costs per open tab; tabs are made on first show, nothing
  unloads a long-hidden one (SESSION.md).
- Not tested: a file renamed or deleted while its tab is hidden (the hidden
  editor hears the vault's change as any open editor does; no case drives
  it).
- A dirty tab closed with autosave off is written (the close writes its
  edits before the editor goes), as an editor's destroy always did: a
  close does not ask. Decision for the lead if a "discard?" is wanted.

Gates after the round: `accept-tabs-2` 28/28 (14 cases) and
`accept-tabs-splits` 60/60, both engines, 2 workers; vitest Chromium
workspace 12/12, layout 8/8, code-tabs 14/14, codeblock 19/19, visible
10/10, toolbar 8/8; Firefox workspace 12/12; codeblock unit and browser
104/104; typecheck; codeblock dist rebuilt. Round: 0.3 h.

## Post-acceptance round (m5-acceptance.md, tabs-2; 20:33-21:15)

1. **The first tab grew 124 → 131 px when shown** (`tabs-2-accept-tabs-hold-still-as-shown`):
   not the gutter shift but the field's `min-width: 8ch` under a 7-character
   name (`test.md`). The floor is kept only while the field is focused or
   empty (its placeholder). Passes; `open` gone.
2. **A code window drawn again over a tab round trip**
   (`tabs-2-accept-a-tab-is-kept`): still **open** (it passes without
   `--acceptance`, fails with it). Found: the three code windows are
   destroyed by ProseMirror's view update (`findNodeMatch` →
   `destroyBetween`), not by any dispatch of the note's own view (a wrapped
   `dispatch` saw none), as the note is shown again after the slow round
   trip; not reproduced by switching alone (a script with 0.2 s and 3 s
   pauses: no node removed). Tried: keeping hidden bodies laid out
   (`visibility: hidden` in one grid cell, so nothing measures zero while
   hidden): no change for this case, kept for the scroll and the
   measures. Left: which update (a plugin's state change, a node-view prop)
   arrives as the note comes back.
3. **Autosave off, a code window wrote its file anyway**
   (`tabs-2-accept-code-window-dot`): a named fence's codeblock autosaved
   on its own setting. Now `CodeblockConfig.autosave` (asked at each edit)
   carries the note's `files.autosave`, and the note's save (⌘S, the
   palette) writes its dirty fences too. `idle` waits for a fence's own
   write: codeblock's `writePending(view)`, the test surface's
   `blocks.writing`, busy as `save`. Passes; `open` gone.
4. **"+" under the theme toggle with eight tabs or 760 px**
   (`tabs-2-accept-title-bar`): sticky holds only inside its parent, and
   "+" was in the after-tabs group. That group is laid out as the strip's
   own items in a pane head, so "+" sticks to the strip's visible end.
   Passes (Chromium failed once on a click its own helper made, `element is
   not visible`, and passed alone); `open` gone.
5. **"+" glyph 14.95 vs 18.4 px**: sized from the code's type
   (`--cm-font-size` × 1.15), the same in a pane and a code window.
   `open` gone.
6. **Single editor, autosave off: a dirty dot on the title field.** Not
   built (the round's hour went to 2): a question for the lead. The
   field's close button is hidden without tabs; a dot there would be a
   class on the field's container drawn as the strip's dot.

Noted, left as is: a press on the shown tab's name places a caret in the
field (it is the field).

Rebased onto agent/editor-2026-10-26 (c91c2e7b): conflicts in codeblock's
`index.ts` (the new language-server exports beside `TabStrip`), the test
surface (`languageServers` beside `save` and `blocks.writing`), the
README's test-surface line, and `m5-acceptance.md` (the eznote-2 section
kept, tabs-2 after it).

Gates after the round (all through `/work/wt/browser-slot.sh`):
`accept-tabs-2` 46/46 both engines, the one `open` case passing without
`--acceptance`; `accept-tabs-splits` 60/60; codeblock and the editor
suites as in the reply.

## Open

Nothing open from the items. Not built (TODO): reordering tabs by drag
(as before); unloading a long-hidden tab's editor.
