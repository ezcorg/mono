# Mission 4, stream `tabs-splits` (B4): editor tabs and splits

Built by an Opus subagent for the lead, on `wip/tabs-splits` (cut from
c99bc398). Budget 10 h.

The maintainer's words: editor tabs and horizontal/vertical splits,
"both injected as interfaces so that consumers can swap in their own
implementations (but we provide a default)"; tabs that "look and function
the same as the embedded `codeblock` ones (and should reuse the same
code)"; host-appropriate keys; a split "initializes a new empty tab into
the appropriate split area ... with the typical search toolbar dropdown
opened to accept user input".

## 1. The interfaces (the design)

### Where tabs and splits live

The editor is one document, and stays so. Tabs and splits are a layout
*around* editors: `createWorkspace(options)` (`src/lib/workspace/`,
exported from the package) lays out **panes**; each pane is a **tab
group** and holds **one editor**; the group's tabs are files that editor
switches between. Every editor is made by the host's own
`editor(group)` factory, so they share the vault, the search, the files,
the link index and every other service the host passes (one `Vault`,
many editors). A host that wants none of it calls `createEditor` as
before: nothing in the single editor changed for it.

    const workspace = createWorkspace({
        element,                                   // the area the panes fill
        open: 'index.md',                          // the first tab
        editor: (group) => ({                      // one editor per group
            fs: { fs: vault.fs, autoSave: true },
            search: vault.search, files: vault.files,
            links: { resolver: vault.links, index: vault.links },
        }),
        keys: 'native',                            // eznote: ⌘T, ⌘W, ⌘⇧], ⌘⇧[
        // tabs: (init) => myTabGroup(init),       // swap the tab model
        // splits: (container) => myDocking(container), // swap the layout
    })

### Two interfaces, not one

`tabs` and `splits` are two options because they vary apart: an app may
keep its tabs in a store of its own (restored at launch, synced) and keep
the default layout, or put the default tabs into a docking library of its
own. One `workspace` option holding both would make either replacement
re-implement the other.

**`TabGroup`** (`tabs: (init) => TabGroup`, default `createTabGroup`): the
model of one group's tabs, no DOM.

    interface WorkspaceTab { id: string; path: string | null; title: string; dirty: boolean }
    interface TabGroup {
        readonly id: string
        tabs(): readonly WorkspaceTab[]
        active(): WorkspaceTab | null
        open(path: string | null, options?: { newTab?: boolean }): WorkspaceTab
        activate(id: string): void
        close(id: string): void
        move(id: string, index: number): void
        update(id: string, patch: { path?, title?, dirty? }): void
        subscribe(listener: (event: TabEvent) => void): () => void
    }
    type TabEvent = { type: 'open' | 'close' | 'activate' | 'change' | 'move'; tab: WorkspaceTab }

`path: null` is an empty tab (nothing open; its field asks what to open).

**`Splits`** (`splits: (container) => Splits`, default `createSplits`):
places the panes' elements and keeps the layout.

    type SplitDirection = 'row' | 'column'      // side by side, or stacked
    type LayoutNode =
        | { type: 'group'; group: string }
        | { type: 'split'; id: string; direction: SplitDirection; fraction: number; children: [LayoutNode, LayoutNode] }
    interface Splits {
        layout(): LayoutNode
        add(group: string, element: HTMLElement, beside?: { group: string; direction: SplitDirection; fraction?: number }): void
        remove(group: string): void
        resize(split: string, fraction: number): void
        subscribe(listener: (event: SplitEvent) => void): () => void
        destroy(): void
    }
    type SplitEvent = { type: 'split' | 'remove' | 'resize'; layout: LayoutNode }

The workspace builds each pane (a head for the tab strip, a body the
editor is mounted in) and hands its element to `splits.add`; a docking
library's adapter puts it wherever it likes.

**The editor's own seam: `toolbar.tabs`.** The strip is drawn by the
editor's title bar, which is a codeblock `ToolbarCore`: the same tab
rendering (`ToolbarCore.renderTab`, `refreshTabs`) the code window's
tabs use, fed through the same `ToolbarHost.tabs`/`activateTab`/
`closeTab`/`addTab`. `toolbar.tabs` (`EditorTabs`: `tabs()`,
`activate`, `close`, `add`, `open(path, { newTab })`, `subscribe`) is
that host's half, so a single-editor host can give its title bar tabs of
its own without the workspace. The workspace implements it per group
over its `TabGroup`.

### The rules decided

- **Opening.** The field opens a file in the current tab (as today: the
  editor's load is the tab's new path, whoever opened it: the field, a
  link, the file tree). ⌘/Ctrl+Enter on a row or ⌘/Ctrl+click on it opens
  it in a new tab. "+" (and `keys.newTab`) opens an empty tab, its field
  focused with the dropdown open.
- **Switching** loads the tab's file into the group's editor
  (`persistence.loadFile`, which writes the outgoing file's edits first),
  so a tab not shown is never dirty; the dot is the shown tab's
  `unsaved()`. Lost on a switch: the caret, the scroll and the undo
  history of the tab left (TODO: keep a tab's scroll and selection).
- **Closing** the shown tab shows the one after it, else before. The last
  tab of a group closes the group (its sibling takes its room), except in
  the last group, which keeps one empty tab: the workspace is never empty.
- **Reordering** by dragging a tab: not built (not cheap with the strip's
  field-as-active-tab layout; `TabGroup.move` is there for a host). TODO.
- **Splits** halve the focused pane (`fraction` 0.5); the new pane is after
  it: inline-end for `row` (right in LTR, left in RTL), below for
  `column`. It holds a new empty tab, its field focused and its dropdown
  open. A handle between the two resizes by drag (pointer capture, the
  fraction kept within 15-85 % of the split); double-click gives 50 %
  back. Panes are placed by `inset-inline-start`, `top`, `inline-size`
  and `block-size` in percentages of one container, never re-parented:
  splitting or resizing moves no element in the DOM, so nothing in a pane
  is drawn again (an embed's iframe would reload if its pane moved).
- **RTL.** The workspace takes `dir` from its element (inherited); the
  logical properties mirror the panes, and the handle's drag reads the
  pointer from the inline-start edge of the split's box, so dragging
  follows the pointer in both directions.
- **Keys** (settings, `keys.*`, read at each press, matched on the
  workspace's element in the capture phase so they work from the note,
  a code block, a file shown as code or the field):

  | Setting | Web default | Native (`keys: 'native'`, eznote) |
  |---|---|---|
  | `keys.newTab` | `Mod-Alt-n` | `Mod-t` |
  | `keys.closeTab` | `Mod-Alt-w` | `Mod-w` |
  | `keys.nextTab` | `Mod-Alt-.` | `Mod-Shift-]` (Mac), `Ctrl-Tab` |
  | `keys.previousTab` | `Mod-Alt-,` | `Mod-Shift-[` (Mac), `Ctrl-Shift-Tab` |
  | `keys.splitRight` | `Mod-\` | `Mod-\` |
  | `keys.splitDown` | `Mod-Shift-\` | `Mod-Shift-\` |

  Ctrl+T, Ctrl+W, Ctrl+Tab and Ctrl+Shift+T/W/N (⌘ on a Mac) never reach a
  web page in Chromium or Firefox, so a web host gets the ⌥ variants, the
  editor's existing pattern (⌥⌘P, ⌥⌘M, ⌥⌘B). ⌘\ is VS Code's split and no
  browser's. Native hosts get the browser's own keys through the host
  default (`settings.setHostDefault`), a reader's choice winning in both.
  (The table as changed in the fix round: see "Fix round".)

Files: `src/lib/workspace/{workspace,tabs,splits,index}.ts` (new);
`extensions/toolbar.ts` (`EditorTabs`, `toolbar.tabs`, `openToolbarField`);
codeblock's `toolbar-core.ts` (`ToolbarTab.dirty`, `openFile`'s `newTab`,
drawn tabs kept); `keys.ts` (six keys, `NATIVE_TAB_KEYS`, `runKeys`);
`settings.ts` (the keys' entries); `testing.ts` (`state().workspace`,
busy `workspace`); `styles.ts` (`windowTabStrip`, the panes and handles).

## 2. Editor tabs

**Reuse, not a copy.** The pane's head holds its editor's own title-bar
toolbar (a codeblock `ToolbarCore`), given `toolbar.tabs`: the core's
`refreshTabs`/`renderTab` draw the strip exactly as for a code window. The
code window's CSS (thirty-odd rules under `.cm-editor[data-fence]`) is now
one function, `windowTabStrip(scope, panel)` in styles.ts, called for the
fence and for the pane head; the pane sets the variables it reads (the
note's surface and ink for the code's, the tabs' fixed 26px column for the
gutter's) and takes the title bar's pill off. Two changes in codeblock,
both small and useful to code windows as well: `ToolbarTab.dirty` (a dot in
the ×'s place until pointed at) and `refreshTabs` keeping a tab element
whose content did not change (a tab's dot coming and going redrew the
whole strip before: "nothing flashes").

**Measured, not eyeballed.** `workspace.test.ts` "are a code window's
tabs": the pane head and a fence's window in the same pane, both engines:
the same classes on the strip, a tab and its parts, "+" and the shown tab;
and the same computed metrics (a tab 28px, the shown tab 31px, its corner
radius, hairlines, opacity, the bottom margin that joins it to the surface,
the icon column 26px, the label's padding, font and size, "+"'s height).

**Rules.** The field opens in the shown tab (as before: whatever loads into
the editor, from the field, a link, the file tree, becomes the shown tab's
file); ⌘/Ctrl+Enter or ⌘/Ctrl+click on a file's row opens a new tab
(`openFile`'s `newTab`, only where the toolbar has tabs, so a code window's
Ctrl+Enter is unchanged); "+" and `keys.newTab` an empty tab with its field
open. Switching loads the tab's file into the pane's editor; caret, scroll
and undo of the tab left are not kept (TODO in the README). Reorder by drag:
not built (TODO; `TabGroup.move` exists).

**Keys.** See the table in section 1. Not checked on a Mac or in Safari here
(Linux VM); the web keys are chosen so that no browser I know binds them.
Open for the lead: Tauri v2 installs a default macOS menu whose "Close
Window" is ⌘W, which may take ⌘W before the page in eznote on macOS; eznote
has no menu of its own (src-tauri), and if it does take it, eznote should
build its own menu without that item (not verifiable on this Linux VM).

Scenarios: `tabs-new-by-key-type-and-open`, `tabs-mod-enter-opens-in-a-new-tab`,
`tabs-switch-cycle-and-close` (a press on a tab, the next/previous keys round
the ends, the shown tab's ×, the last tab by key leaving an empty one with its
field open), `tabs-dirty-dot`.

## 3. Splits

Default layout (`createSplits`): a binary tree, each split a direction and a
fraction; panes absolutely placed in one container by logical properties
(`inset-inline-start`, `top`, `inline-size`, `block-size`, percentages), a
handle on each seam (a hairline, a 9px grip, accent on hover and drag). A
split, a resize or a close changes styles and adds or removes elements, never
moves a pane in the DOM (re-parenting would reload a pane's iframes and lose
its scroll). Weighed: nested flex containers (simplest CSS, but a split
re-parents the pane it halves); CSS grid per split (same problem). Resize: the
pointer captured on the handle, the fraction from the pointer's offset from
the split's inline-start edge (mirrored in RTL), kept within 15-85 %, panes
not taking the pointer while held; double-click for halves. The new pane is
after the one split (inline-end, below), focused, an empty tab with its field
and dropdown open. Closing a pane's last tab closes the pane; the last pane
keeps an empty tab.

RTL: tested in vitest (`dir="rtl"` on the workspace: the new pane stands left
of the first, and dragging the handle left grows the first pane, 0.7).

Scenarios: `splits-right-by-key-open-a-file-there`, `splits-down-by-key` (and
closing the lower pane), `splits-resize-by-drag` (to 30 %, past the bound kept
at 15 %, double-click halves).

## 4. The demo and eznote

The demo: `?tabs` (decided: the plain demo stays the single editor every host
gets by default; the header carries a "tabs and splits" / "single editor"
link between the two). The window's body is the workspace, each pane with its
own head; the title bar keeps the lights and the theme switch. `window.editor`
is the focused pane's, `window.workspace` the workspace; no sharing with
`?tabs` (a workspace's panes are not shared: out of scope). Shots (Chromium and
Firefox, light and dark, 1400 and 1000; two tabs on the left with
`example.ts` shown, the right pane's field open on "emb"):
`shots/m4-tabs-splits-split-{1400,1000}-{light,dark}-{chromium,firefox}.png`.
Looked at: the strip reads as a code window's bar (the tabs on a tint, the
shown one joined to the surface across the head's hairline, the dropdown
hanging square from it), the same in both engines; the dark ones on the
dark surfaces.

eznote (`src/apps/eznote/src/App.tsx`): the body is a workspace with
`keys: 'native'`; each pane has its own head (the title bar keeps the theme
switch); the global scratch hotkey opens the new note in a new tab. Gate:
`pnpm --dir src/apps/eznote build` (passes); `tauri dev` not run (the
frontend build is the brief's fallback).

## 5. Tests and gates

- Matrix `scenarios/accept-tabs-splits.scenario.mjs`: 8 scenarios, both
  browsers, 2 workers: 16/16 (two Firefox cases lost their browser once,
  "the browser went away", and passed on the rerun alone).
- vitest `workspace.test.ts` (7: the strip's classes and metrics against a
  code window's, the new tab by key, the last tab's rules, splits by key,
  RTL and the drag, native keys, the model), and `layout`, `code-tabs`,
  `toolbar`, `keys`, `settings`, `visible`, `nav-layout`: Chromium 68/68;
  Firefox 66/68, the two failures `code-tabs`' caret cases, which fail the
  same on the base c99bc398 (SESSION.md).
- typecheck; `pnpm build` (editor, codeblock); eznote `build`; codeblock
  `pnpm test`: 59 passed and 27 skipped in the files that run; its 4 e2e
  files cannot launch here (SESSION.md). (The first count, "88", was
  wrong.)
- `pnpm test:run` once (Chromium, under three other streams' load):
  1193 passed, 14 failed in 11 files. Every one of those files passes when
  re-run alone (`--no-file-parallelism`): 334/334 plus 1 expected fail. So
  the 14 are load flakes, not regressions.

Hours by the machine's clock: started 16:45, done about 17:30. Item 1 (the
design) about 0.15 h, item 2 (tabs) 0.25 h, item 3 (splits) 0.1 h, item 4
(the demo, eznote) 0.1 h, item 5 (the tests, gates, docs) 0.15 h. That is
far under the 10 h budget.

## Fix round (critique and acceptance, 2026-11-04, 17:46-18:30)

1. **Blocker: Ctrl/⌘+Enter in a code window of a single editor** renamed
   the fence and left the field on the old name, because codeblock read
   any non-empty `tabs()` as "opens new tabs" (every fence has tabs).
   Now it is a capability the host declares, `ToolbarHost.newTabs`, which
   the editor's toolbar sets only when `EditorTabs.openInNewTab` is
   given. A code window's Ctrl+Enter is Enter again.
   `critic-ts-fence-mod-enter-single-editor` passes.
2. **The field naming the tab left** (acceptance 1: after Ctrl+Enter or
   Ctrl+click on a row, and after Escape in a new tab). Three causes:
   - the toolbar did not take the editor's `load` while its field had
     the focus;
   - `getCurrentFilePath` fell back to the editor's first file once none
     was open;
   - the core kept the field "touched" after a new-tab open.

   With the host's tabs the field now names whatever the shown tab loads
   (typing is still kept by `setFilePath`). The persistence's path is the
   truth, none included. The cases `accept-ts-tabs-ctrl-click-row`,
   `accept-ts-tabs-same-file-again` and `accept-ts-splits-escape-and-focus`
   pass, so their `open` markers are gone.
3. **The empty tab showing test.md's comments** (acceptance 2) and
   **Ctrl+Alt+W not closing an empty pane that is not the last**
   (acceptance 3) pass in the same case after these fixes. The keys are
   now also taken with the focus on `<body>`: the listener is on the
   document, acting for the focused pane.
4. **A file already in a tab, opened again with Ctrl+Enter** (acceptance
   4). Decided: the tab that has it is shown, and no second tab is made.
   Plain Enter still loads it into the shown tab.
5. **Keys** (critique 2 and 3, acceptance 6):
   - A key is taken only when its action did something. The next tab with
     one tab, or closing the last pane's empty tab, leaves the key to
     whatever else binds it.
   - New web defaults: `Mod-Alt-n` (Ctrl+Alt+T is GNOME's, Ubuntu's and
     KDE's terminal, and ChromeOS's crosh) and `Mod-Alt-.` / `Mod-Alt-,`
     (`[`/`]` with Ctrl/⌘+Alt are CodeMirror's foldAll/unfoldAll, or
     foldCode/unfoldCode on a Mac).
   - Native next and previous: ⌘⇧] ⌘⇧[ on a Mac; elsewhere Ctrl+Tab and
     Ctrl+Shift+Tab (Ctrl+Shift+[ ] is CodeMirror's fold off the Mac).
   - An AltGraph guard (`keys.ts`) in `runKeys` and `keysPlugin`: on
     Windows AltGr arrives as Ctrl+Alt, and with it a German or Polish
     layout types `[`, `]`, `\`.
   - Checked against the bindings each platform documents (Chromium's and
     Firefox's tab keys, GNOME's and KDE's default shortcuts, Windows'
     AltGr, CodeMirror's `foldKeymap`), not by pressing them on those
     desktops: Playwright cannot show what an OS takes.
   - `critic-ts-fold-key-in-a-workspace` passes.
6. **The interfaces** (critique 4):
   - Tabs are compared by `id`, never by object, so a store-backed
     `TabGroup` may return fresh objects.
   - A group that comes with tabs (restored) keeps them: the pane does not
     open `path` over them, and its editor starts on the group's shown tab.
   - `state().resizing` reads `Splits.resizing()`, optional in the
     interface, not the default's class.
   - Left as the documented contract: the default's CSS places the
     container's direct children (`.ezco-mde-workspace >
     .ezco-mde-pane`), so a custom `Splits` that nests panes styles its own
     containers.

### Open (in the matrix, `open: '<cause>'`)

- ~~`open-ts-narrow-pane-outline`~~ (closed in fix round 2, below). The
  rail (outline, file tree) had no rule for a narrow host. In a pane at 30 % the note is
  108 px and the heading breaks a letter per line; a code file's pane
  keeps an empty outline column. The fix belongs to the rail: fold below
  a width, measured on its host, not on the window.
- `open-ts-rtl-strip` (critique 5). The strip's CSS (`windowTabStrip`,
  shared with code windows, so older than this stream) is physical: the
  shown tab's negative `margin-left` and `padding-left`, and the dropdown
  at `left: --cm-toolbar-tab-left` from `offsetLeft`. Under `dir="rtl"`
  the icon stands outside the tab and the dropdown hangs from the wrong
  edge. The pane placement itself is right (vitest). Needs logical
  properties and an inline-start offset from the core.
- Not cased (notes): no key moves the focus between panes, and the handle
  has no keyboard resize; a split redraws the left pane's two comment-body
  editors (the comment margin reacting to the narrower pane; the note,
  the head and the fences are kept); where a stacked split's handle meets
  a side-by-side one it lies over it (acceptance 7).

### Gates after the fix round

- Matrix (`--grep accept-tabs-splits`, both browsers, 2 workers): 36/36
  passed. The 4 `open` runs (2 cases × 2 browsers) fail as recorded.
- Shared-surface suites (12 files: layout, list-alignment, codeblock,
  comment-margin, rail, nav-layout, visible, code-tabs, toolbar, keys,
  settings, workspace):
  - Chromium: 129 passed and 4 failed while the matrix ran beside it. The
    3 files involved (keys, settings, visible) pass alone: 27/27.
  - Firefox: 128 passed, 5 failed. The 5 are the 2 caret cases of
    `code-tabs` and 3 cases of `codeblock.test.ts`, which also fail on the
    base c99bc398 (the critic's check; SESSION.md).
- Typecheck; codeblock rebuilt.

## Fix round 2 (the acceptance pass, a683480a), 18:23-18:40

1. **An empty new tab kept the previous file's comments**
   (`accept2-ts-tabs-as-asked`). The comments re-read on `load` and
   `save` only. A `close` (an empty tab, a deleted note) now re-reads
   too, with no note, so none stay (`comments.ts`). The first round's
   case had checked the field's label only.
2. **A pointer at rest picked a dropdown row when the list redrew under
   it** (`accept2-ts-tabs-exact-name-enter`). Typing `sharing.md` then
   Enter asked to delete it, and `README.md` ran Import folder. This
   predates the stream (codeblock; SESSION.md); the workspace made it
   common because its dropdowns open by key wherever the pointer was left.
   - Codeblock's `hoverSelect` now selects only when the event's place
     differs from where the pointer was when the list was drawn (tracked
     from `mousemove` on the document). Browsers also send moves of their
     own after a layout, at the same place, and those are ignored too.
   - Rows also take `mousemove`, so the first real move onto a row selects
     it. Codeblock was rebuilt and its panel tests pass (32/32).
3. **The focus stayed in the field after Enter on a code file in a pane**
   (`accept2-ts-splits-as-asked`). The editor moves the focus into a file
   only on a load after its first, and a pane made by a split or an empty
   tab has had none. The workspace now moves it into the file (its code
   view, or the note) when the load came from that pane's head.
4. **The outline column in a narrow pane** (closes
   `open-ts-narrow-pane-outline`). The pane's body is a size container
   (`ezco-mde-pane`). Under 720 px the outline is left out, and the rail
   with it unless the file tree was asked for (⌘⇧E still shows it).
5. **"+" squeezed with seven tabs.** It is sticky at the strip's inline
   end, on the head's surface, so it stays whole and in view.

Still open: `open-ts-rtl-strip` (the strip's physical CSS, see "Open").
`accept2-ts-tabs-overflow` failed once with two workers ("the wheel
scrolled the strip back") and passed alone: a wheel arriving during the
strip's reveal of the shown tab, under load.

Gates after round 2:
- The whole matrix, both browsers, 2 workers (`accept-ts-*`, `accept2-ts-*`,
  `critic-*` and the builder's cases): 58/58 passed. The one `open` case,
  `open-ts-rtl-strip`, fails in both browsers as recorded.
- Shared-surface suites (12 files):
  - Chromium: 132/133. The one failure, in `codeblock.test.ts`, passes
    when the file is run alone (19/19).
  - Firefox: 129/133. The 4 failures are among the 5 that also fail on the
    base (2 `code-tabs` caret cases, 2 `codeblock.test.ts` cases).
- Typecheck; codeblock rebuilt and its panel tests pass (32/32).

Hours: 18:23-18:55 (0.5 h).
