# @joinezco/markdown-editor

A Tiptap/ProseMirror Markdown editor (one document; the vault around it is
`@joinezco/vault`, files are `@joinezco/storage`, code fences are
`@joinezco/codeblock`). The README is the feature reference; the docs in
`docs/` are the design of record. This file is what an agent needs before
changing the editor's UI.

## Commands

- `pnpm dev`: the demo on http://127.0.0.1:5173 (it exposes `window.editor`).
  Check whether one is already listening before starting another. The
  plain URL is a workspace whose editors share (m10 item 5; `window.editor`
  is the focused pane's shown tab's, `window.workspace` the workspace):
  `?notabs` is the single editor, `?nopeer` no sharing, both the page as
  it was (README, "Develop"; `demoMode` in `src/demo/sharing.ts`).
- `pnpm test:run` (or `./node_modules/.bin/vitest run <file>`): every suite
  runs in headless Chromium through Playwright, so layout, computed styles
  and real keys are the browser's. Run vitest from this directory: from the
  monorepo root it picks no config and every browser test fails to import.
- `pnpm typecheck`: `tsc` against `tsconfig.app.json`. `tsc -p .` checks
  nothing (the root tsconfig is references only), so never report "typechecks"
  from it.
- `pnpm build`: the library (`tsconfig.lib.json`) to `dist/`, which the apps
  consume. The demo consumes `@joinezco/codeblock` from its `dist` too: after
  editing codeblock, run `npx tsc` there.
- `pnpm shot out.png --eval "…"` (`scripts/shot.mjs`): a screenshot of the
  demo after running a snippet against `editor`, at a given width, dark or
  light. The way to look at what you changed.
- `@joinezco/config` (`../config`), `@joinezco/vault` and
  `@joinezco/codemirror-json-schema` (the fork, a submodule at
  `../codemirror-json-schema`, behind the settings file's completion and
  checking) are consumed from their `dist`: after editing any of them,
  `pnpm build` there.
- CI (`.github/workflows/pr-tests.yml`, `editor-scenarios.yml`): the
  Chromium suites gate; the Firefox suite (`vitest.firefox.config.ts`,
  one file at a time) runs `continue-on-error` while its known failures
  stand (SESSION.md); the scenarios run through
  `src/scripts/check-editor-scenarios.sh`, which reruns failures alone,
  one engine at a time, twice: a failure counts only if it fails both.
  A stray rejection (a wait left pending) fails the scenario running. A scenario that only passes on this VM's wrappers
  (`/work/bin/pw-*`) fails there: CI's browsers are
  `src/scripts/pw-chromium.sh`/`pw-firefox.sh` (Playwright's downloads,
  libraries from the dev shell's `playwrightLibs`).

## Verify UI work in a browser, before and after

Earlier UI changes shipped with things nobody had looked at (cards rendered
off-screen, a panel on the wrong side, a style change that broke code
blocks). The suite did not catch them because most tests drive the editor
through `editor.commands` rather than input, measure little, never render
dark mode or narrow widths, never assert a screenshot, and never open the
demo. So, for any change that shows:

1. Shoot the state before and after with `scripts/shot.mjs`, light and
   dark (`--dark`), wide (1400) and narrow (1000, where the comments panel
   floats), and look at the images. Say in the hand-off what you looked at.
2. Add or extend a browser test that *measures* the change (rects, computed
   style) and drives it the way a person would (`userEvent.keyboard`,
   `userEvent.click`), not only through commands. `comment-margin.test.ts`
   and `lists.test.ts` show the pattern; `src/test/utils` has `waitFor`.
3. Run the suites of everything that shares the surface: a style under
   `.ezco-mde-body` reaches code blocks, comment bubbles and the composer
   (all are `.ezco-mde-body`); the gutter touches the rail; the measure
   touches the comments panel. `layout`, `list-alignment`, `codeblock`,
   `comment-margin`, `rail`, `nav-layout` are the usual set.
4. Failure screenshots land in `src/lib/editor/extensions/__screenshots__`
   (gitignored): read them before guessing at a failing layout test.

## Rules the owner has set

- Chrome is quiet: nothing shows beside or above the note until asked for
  (a key, a palette command, a click on an affordance). Hosts opt in.
- New UI reuses the chrome language in `src/lib/editor/styles.ts`:
  `--ezco-mde-chrome-font` at 13px, the `--ezco-mde-context-menu-*`
  surface, `--ezco-mde-accent`, `--ezco-mde-chrome-shadow`, meaning colours
  (`--ezco-mde-danger`, `--ezco-mde-warning`, `--ezco-mde-comment-color`,
  `--ezco-mde-suggestion-color` for suggested text, never the comments' amber).
  No colour literal or font stack in a component rule. The note's face is
  `--ezco-mde-font`; the chrome's is not.
- Two designs, one set of rules (m11 B, `docs/borderless.md`):
  `appearance.borders` is `lines` or `none` (borderless), applied by the
  host as `data-borders` beside `data-theme`. A component draws every
  edge as `1px solid var(--ezco-mde-line-…)` and every ground as
  `var(--ezco-mde-surface-…)`, chosen by what the thing is (a card, a
  field, an overlay; the head of styles.ts lists them), and never reads
  `--ezco-mde-context-menu-border`, `--ezco-mde-divider` or
  `--ezco-mde-context-menu-bg` for an edge or a ground. No rule under
  `[data-borders]` but the one block of custom properties: if the designs
  must differ in something the tokens cannot say, add a token.
  `borderless.test.ts` fails on a line outside the kept list
  (`scripts/visible-lines.mjs`); a line that should stay goes there with
  its reason. One thing moves between the designs, by tokens too: in
  `none` the side panel is always a column of the bars' surface docked at
  the pane's start edge (`--ezco-mde-panel-dock`, `-height`, `-inset`,
  `--ezco-mde-surface-panel`), as it is in both designs with the tabs'
  list in it; the note's column does not move.
- Comments (the work is off for every editor until it ships: the switch is
  `extensions/comments-feature.ts`; the tests turn it on in
  `src/test/utils/setup.ts`, the demo unless its URL says `?nocomments`,
  so `pnpm shot` shows them by default): bubbles
  stand on the note, one renderer (`comment-render.ts`)
  for anything that shows a document, a composer is a field and one
  icon button inside its bubble (`comment-composer.ts`; m10 item 2: no
  Cancel, no head on the new comment's, only the writer's disc in its
  own column, no coloured border or accent outline while writing; the
  button a 24px target drawing a 20px disc in every state, the ink once
  there is text and never the accent, faint and disabled while empty,
  out of the flow over the field's bottom right corner with the text's
  last line kept clear of it by room glued to its last word, so no other
  line is shortened;
  an edit is the text where it stands in a soft fill on the content's
  column (padding paid back by negative margins: the text must not move
  as the edit starts) with Save inside it, no foot, no hairline; a reply
  field written in takes a stronger neutral hairline; Escape puts a composer away with its draft kept, Backspace or
  Delete in the *empty* field gives the draft up, an edit excepted, and
  a press outside the new comment's composer closes it, its text kept),
  a floating card stays under its text (the note scrolls for it),
  the composer for a new comment floats over the note by its text in every
  layout (`.ezco-mde-comment-over`), the panel has no head (its switches
  are the settings `comments.anchored` and `comments.showResolved`;
  ⌘⇧M, the palette or a card's menu shows or hides it), it opens on
  request only and never goes over the note's edge or slides (with
  little room the note narrows; with none, no panel), a panel card whose
  words are in the frame is at full strength and the others quiet
  (`is-in-view`, turned by `spy` only when it changes), anchored cards are
  still (no scroll translation), a list's cards step out by the note's
  scroll alone (never because one was clicked), a thread's
  tools show on the message pointed at (Reply for a reply and the menu at
  the byline's end, React at the end of the reactions' row; the
  comment's menu: Reply, React | Edit, Resolve, Delete | panel, Close; no
  menu where there is nothing to offer, no Open as file anywhere; the
  comment's reply is the field at the thread's foot, written in where it
  stands, never transformed into another box nor saying "Reply to @…";
  no Resolve button: the menu or a ✅), a panel card quotes its words in
  its first bubble and keeps its replies behind their count until looked
  at (m5 comments-3), times are short and relative, and (mission 4, after
  study 01 "In the line") a comment's
  way in is its tag, in the line at the end of its range
  (`comment-gutter.ts`, a widget): a press opens its thread in a card
  under the range's last line, from the tag or flush with the text's
  right edge, one thread at a time, the note receding (`is-spotlit`); the
  tag again, Escape or a click elsewhere closes it; ⌥↓/⌥↑ step through
  the threads. Amber is for commented text alone; a tag is ink when open,
  blue when unread, faded when resolved, dashed for a draft. The panel is
  on request (⌘⇧M) and anchored by default; `comments.inline` (off) opens
  a thread within the note instead (`comment-inline.ts`: a node
  decoration classes and pads the block, a widget at its start holds the
  card; under the block where it cannot be narrowed, or `comments.beside`
  off). A click on commented text only places the caret unless the host
  sets `comments.openOnClick`. See the README.
- The side panel (the rail: the outline, the file tree) is shown and
  hidden from outside itself (m10 item 3): one button at the chrome's
  start (`ui/chrome-end.ts` `placeAtChromeStart`: before the toolbar's
  panel, so the start of a pane's bar), `keys.sidePanel`, the window's
  menu. Nothing stands inside the panel to fold it, and nothing covers a
  row of it. The wish is the setting `layout.sidePanel` (every tab's
  editor follows it; the editor pressed tells the others of its vault
  directly, the files a moment later); under 720px of pane width the
  panel is a drawer over the note, the pane's own state
  (`.is-peek`, never written). `sidePanelShown(editor)` is what a control
  says; `toggleSidePanel` is what it runs.
- A workspace's tabs are in each pane's bar or, with `layout.tabs: side`,
  a list at the top of each pane's side panel (m10 item 4,
  `workspace/side-tabs.ts`; README "Tabs in the side panel"): 28px rows
  of the file tree's family, one slot at the row's end for the dot or the
  ×, "New tab" pinned under the list, no heading. One strong mark in the
  panel (the operator, m117): the shown tab is the accent's solid fill;
  in a rail that holds the list the outline's current heading is a faint
  tint with a 2px bar, never a second solid fill. Icons take the row's
  ink. The panel is then a column at the pane's edge with a hairline down
  its inner edge. The bar then draws no tab and never the note's name
  (m11 A2; `EditorTabs.tabs()` answers none): centred on it, a search
  pill (`searchPill` in workspace.ts, `.ezco-mde-bar-search`), which is
  the toolbar's field at rest. The field's panel is laid out under the
  pill, clipped to nothing, and drawn in its place once it has the
  focus or its list has a line to say (styles.ts, `SIDE_BAR`); a test
  that asks whether the field shows checks `clip-path`, not only its
  box. Tabs are never out of reach: a
  pane whose panel is not drawn beside the note (hidden, under 720px, no
  rail) keeps its strip, so "in effect" is per pane
  (`.ezco-mde-pane.is-side-tabs`) and the wish one for the workspace.
  `tabsPlacement(editor)` is what a control says, `setTabsPlacement` what
  it runs (`ui/tabs-placement.ts`; `null`/false outside a workspace).
- A selected thing is never bold (m11 A5): what is shown, chosen,
  current, active or checked says so by its fill or colour, never by a
  heavier face (the side list's shown tab and the settings page's chosen
  section were 600). A new state of that kind gets a row in the table of
  `src/lib/editor/selected-weight.test.ts`, which also sweeps the style
  sheet for a weight under a selector that names a state.
- No panel draws a heading (m8 C4: "Remove the title elements from every
  panel"): the outline, the file tree, the backlinks, the history and the
  comments are named by `aria-label` only, and a panel's controls are its
  rows' or cards' menus, keys and settings, never a head (the file tree's
  New note, New folder, Rename and Delete are a row's menu). `visible.test.ts`
  checks it. A list of the chrome's rows (a menu, the file tree) takes its
  padding, corner and inset from the `--ezco-mde-row-*` tokens (m8 C5).
- Lists: every kind round-trips as written (markers, numbers, letters,
  delimiters); a marker typed at the start of an item retypes the item
  (`lists.ts`); Backspace in an empty item removes that item and nothing
  else (`ListItemBackspace`): taking items out of a list is ⇧Tab's job.
- Settings (`settings.ts`, `docs/settings.md`): a feature that prefers one
  of several reasonable behaviours declares a setting for it in
  `EditorSettingsSchema` (a default and a line of description), reads it
  where the choice is made (`settingsOf(editor)`: `get` for the editor's
  own default, `chosen(path) ?? option` where the host's option is the
  default), and never keeps a reader's choice in localStorage of its own.
  What only a host can know stays an option. The schema is the toolbar's
  settings mode, `schema.json` and the file's completion: nothing to add
  elsewhere.

- **One host, or the options one by one** (`host.ts`; mission 11).
  `createEditor({ host })` takes the files, the terminals and the model
  from one `EditorHost` and throws on any of them given beside it from
  elsewhere; the app menu's foot and Settings, Advanced say which host
  it is. The editor never chooses a host and still does not know
  icanhaz: a shell chooses, with `@joinezco/icanhaz-sdk`, which the demo
  imports by path (a vite alias and a tsconfig path: a dependency back
  would be a cycle). Nothing under `src/lib` imports the SDK.

## Gotchas that cost a round each

- A custom property whose `var()` names an unset property is invalid at
  computed time, and an invalid custom property does not inherit: it is
  the guaranteed-invalid value, so a `var(--it, fallback)` reading it
  takes the fallback. Three tokens are unset in `lines` on purpose for
  that (`--ezco-mde-surface-code`, `-dropdown`, `--ezco-mde-line-code`:
  codeblock's own theme stands), and a code window keeps a copy of its
  theme's ground (`--ezco-mde-cb-theme-bg`) for its parts to fall back to.
- A test that sets `data-borders` (or `data-theme`) by hand loses it at
  the next word from the settings when a host's follower is running
  (`followBorders` repaints from the setting): choose the design through
  the setting (`design()` in borderless.test.ts).
- The TypeScript server (codeblock's, a dedicated `Worker`) stops a stop
  delay after the last code view using it goes, and the next fence starts
  a new one (seconds of start). A test that needs it running waits on
  `state().languageServers`, never on a diagnostic appearing by the clock;
  a vitest suite that mounts and destroys TypeScript blocks pays a restart
  each time unless it keeps one view alive.

- Block spacing lives under `.ezco-mde-body` as `&.ezco-mde-body > * + *`
  (the class doubled for specificity); written `& > * + *` it loses.
- CodeMirror sets `display: flex !important` on `.cm-editor`: hiding one
  needs `display: none !important`.
- The note keeps 8px off the row's right edge (`.ezco-mde-body-host:last-child`'s
  `padding-right`, on the content box so the measure stays the text's);
  with comments on, the annotation column is that inset (in a file shown
  as code it is hidden, and the host takes the 8px).
- The block menu hangs from the indicator's icon, from a glyph too, 6px
  under it (`MENU_GAP`). The indicator slides to a new block over 120ms
  and its icon is sticky: `iconRect()` works the icon's resting place out
  from the `top` and `height` set, never from where it is drawn.
- An unnamed fence's stand-in (`standIns`) is written while the block is
  built, not before: the block reads its file through `standInFs`, which
  holds a read of it until the write lands. Waiting for the write left
  every such fence plain for seconds in Firefox (OPFS). While the store
  has not taken the stand-in it exists and reads as the fence's text
  (answering "no such file" made codeblock write '' into the fence), and
  the wrapper names the store it wraps (`UNDERLYING_FS`) so codeblock's
  change buses are the store's. Count fences for
  stand-ins with `descendants`, never `doc.forEach` (`shadowPath`,
  `removeStaleStandIns`).
- A stand-in opened with its block never changes codeblock's open path,
  so the toolbar tells its core at creation what the field says for it
  (`setFilePath(filepath, shownAs)`); without it Escape in the field wrote
  `.note.1.js` there.
- The note's column keeps its place beside the rail and the comments
  panel (m5): a start-biased place. `.ezco-mde-content::before` reserves
  the rail's room on the start side while the rail is not drawn
  (`--ezco-mde-rail-reserve`, by `:has(> .ezco-mde-rail)`, less
  `--ezco-mde-rail-shown`) plus what the panel
  (`--ezco-mde-comments-balance`, set on the row by comment-margin.ts) is
  wider than the rail; `::after` is the centring's balance. They give way
  in order (`flex-shrink` 1e8, then 1e5), the note last: its basis is the
  measure (a basis of `auto` is its content's one-line width, thousands of
  px, and took the shrink from the spacers). `scenarios/lib.mjs`'s
  `layoutShifts` checks a table of transitions at five widths
  (accept-chrome-2).
- The note's column is `--ezco-mde-measure` on `.ezco-mde-body-host`;
  `comment-margin.ts` reads that `max-width` to decide whether a panel fits.
  A host must let the editor's row shrink (`min-width: 0` up the chain) or
  the panel widens the page instead of floating.
- Tiptap mounts after a tick: a test that creates an editor and types at
  once sees the pre-mount selection. Wait a frame, then focus.
- HTML matches the `type` attribute without regard to case: `ol[type="A"]`
  takes `type="a"` lists too. Style on `data-list-type`.
- A floating card is part of the scroller's overflow: to scroll it into
  view past the note's end, grow the note's host (padding), not the scroll
  range, and force a layout before a smooth scroll (Chromium clamps the
  target to the range as it was).
- Looking at a comment redraws its card on `mousedown`, so no `click` is
  delivered: act on `mouseup` with a press recorded.
- Lettered lists (`a.`, `a)`) are parsed by swapping each letter marker for
  `1` while markdown-it's own list rule runs (`lists.ts`); a numbered list
  with the same delimiter right after must bound that rule's `endLine`.
- `new Editor({ editable: undefined })` makes every code block read-only:
  `createEditor` spreads only the options given.
- The shell's working directory is not stable across parallel tool calls:
  use absolute paths or a subshell `(cd … && …)`.
- A gutter glyph is placed from its block's line box (the block's content
  top and line-height), never centred on the first character's rect:
  Chromium floors the half-leading when a face's rounded content height
  is odd, so the character sits half a pixel off the line's middle. Set
  `top` to the subpixel (`toFixed(2)`), not rounded.
- The face's own ¶ hangs below the baseline: the paragraph glyph is drawn
  (`PARA_ICON`) at the cap height measured from the face with canvas
  `measureText('H')`, on a line of the text's font.
- Comment ids have spaces in them (`comments/Review/alice 2026-09-13
  12.01.md#1`): never join them with spaces in a data attribute.
- `frames()` in `comment-margin.test.ts` waits on every animation in the
  cards; with a composer open one never ends. Wait for a measurable state
  (the card's `style.top`) instead.
- Tiptap 3.31's list keymap (priority 101) lifts an empty item on
  Backspace, dragging the items after it along and out of the list a level
  per press; `ListItemBackspace` (priority 110) runs first. Tiptap's `Link`
  is inclusive whenever `autolink` is on (typing after a pasted URL extends
  it): `ExtendedLink` sets `inclusive: false`.
- The demo's `App.css` once zeroed the note's 4px left padding, so spacing
  judged in the demo differed from the library's. Measure in the demo and
  in a test, and keep the demo on the library's paddings.
- `region-fence.test.ts`'s file-search case times out under the whole
  suite's load (it passes alone every time): re-run the file alone before
  calling it a regression. A vitest run can also wedge on a cold cache's
  "optimized dependencies changed. reloading" mid-run; if a run is silent
  for minutes with idle Chromium processes, kill it and run again.
- Comment ids in a tag's `data-comments` (`comment-gutter.ts`) are in text order: on a line two
  comments start on, the one whose text starts first comes first, and is
  the one a toggle looks at.
- Settings are read asynchronously (a file read): a feature built before
  they arrive sees the defaults, then `subscribe` fires once they are in.
  Tests `await settingsOf(editor).ready`, or `waitFor` the effect.
- zod's `.parse({})` on the editor's schema throws (nested objects have no
  default of their own); the defaults come from `defaultsOf` over the JSON
  schema instead.
- tiptap-markdown gives only `bulletList` and `orderedList` a `tight`
  attribute and writes task lists with its one `bulletListMarker`, so the
  task list is ours (`TaskList` in `lists.ts`): marker, tightness, our
  serializer, its task-list plugin applied once through `setupOnce`.
- The root `package.json` pins one CodeMirror for the workspace
  (`pnpm.overrides` for `@codemirror/state`, `view`, `language`,
  `@lezer/common`): the codemirror-json-schema fork's own node_modules
  held newer minors, and an extension made by another copy of
  `@codemirror/state` is not recognised by the editor's. Vite's
  `resolve.dedupe` in vitest.config.ts is the belt to those braces.
- The demo serves the workspace packages as source, so Vite pre-bundles
  their dependencies as it finds them: a language the code block loads
  lazily was bundled apart from the CodeMirror the block had already
  loaded, two `@codemirror/state`, and nothing was highlighted, with no
  error. `optimizeDeps.include` in vite.config.ts names all of CodeMirror
  (mirroring vitest.config.ts); after changing either list, or the
  lockfile, `rm -rf node_modules/.vite` and restart the dev server, and
  wait for its two reloads before shooting.
- A ProseMirror plugin that reads another plugin's state in its `apply`
  must come after it in the state: Tiptap puts a later extension of the
  same priority *first*, so `CommentInline` is `priority: 90` to follow
  `Comments`. Read too early, `getState` is the previous transaction's.
- A quoted passage is looked for in the prose first and only then in
  code (`locateTextFragment`, `proseOf`): a fence that embeds a file
  holding the note's own words (the demo's `src/example.ts`) used to take
  a comment meant for the paragraph.
- A row animated shut by `height` alone still holds its neighbours
  apart: the margins of a box of no height collapse through it. Animate
  `marginTop`/`marginBottom` to 0 with the height (`shut()` in
  `comment-margin.ts`), and clip with `overflow: clip` plus an
  `overflow-clip-margin` for the bubble's shadow, not `hidden`.
- A caret shows only while the editable itself holds the focus:
  `view.hasFocus()` is `activeElement === view.dom`, false with the focus
  in a widget (the front matter's resting line) or a menu, though both are
  inside `view.dom`. A command that sends the caret into a block focuses
  the view when `!view.hasFocus()`, not when
  `!view.dom.contains(activeElement)`.
- The front matter has no node view: it is a plain text block of the note
  (`code: true`) and every look is a decoration (`front-matter-view.ts`).
  At rest its text is hidden by an inline decoration (`display: none`) and
  a widget stands in; a widget is `[contenteditable="false"]`, which
  ProseMirror's own sheet gives `white-space: normal` at (0,2,0), so a
  widget's `nowrap` needs a more specific selector. Its key handlers
  (Enter, Escape) run before the wikilink menu's: they stand aside while
  `suggestionMenuOpen(view)` (`ui/suggestion-menu.ts`).
- In `userEvent.keyboard`, `[` opens a key descriptor: type `[[` as
  `[[[[`.
- A style set straight on a block's element in the editable is a DOM
  change ProseMirror observes (a node with content ignores no mutation):
  it marks the block dirty and draws it again, without the style. A
  block's padding and height for a card beside it go through the node
  decoration's `style` (`rowStyle`), applied with the view's observer
  stopped; the margin measures, and dispatches when the numbers change.
  Only a widget's own box may be styled directly (its mutations are
  ignored). WAAPI animations are no mutation, so a row can still be
  animated on the element.
- The icon font is the Nerd Font's *Propo* build
  (`public/fonts/UbuntuMonoNerdFontPropo-Regular.ttf`, the same file in
  codeblock, eznote and ezco-web). Its icons' advance widths are their
  drawn widths, so an icon centred or right-aligned by its box lands where
  it looks; the plain build keeps every icon to one cell and overhangs the
  next, which put every icon a few pixels right of centre. Letters stay
  monospace, so `ch` still measures a cell. Icon columns are padded `3px`
  (CodeMirror's gutter padding), no longer `1ch + 3px`.
- CodeMirror's base theme makes `.cm-scroller` a flex box with
  `!important`. A folded block's scroller and a terminal's are not
  `display: none` but laid out with no height (`height: 0 !important`,
  clipped, `visibility: hidden`): with `display: none` the gutter measured
  0 and the bar's first icon column fell to the toolbar's floor, narrower
  than the fence's beside it. Laid out, Firefox puts its caret in it on
  ArrowDown: while hidden the code is not editable (the `hiddenCode`
  compartment in codeblock.ts) and its scroller `inert` (`inert` alone
  did not stop Firefox).
- The menus that filter by typing without a trigger in the text (the
  callout kinds, `CalloutKindMenu`) take their keys on the document in the
  capture phase, ahead of ProseMirror, so nothing lands in the note while
  they stand; `SuggestionMenu` takes a `rect` to open by a button instead
  of a range, and `show()` a selected index.
- A fold's head keeps `max-height: 1lh` with `overflow: hidden`
  (content-box, so a padded block's first line is whole); the ellipsis is
  a widget *between* blocks, placed by script at the first line's end
  (`FoldMarks` in folding.ts), since a mark inside the head would be cut
  with the head's second line.
- A gutter glyph is markup only when it opens a tag (`/^<[a-z]/i`):
  `</>`, the code block's, starts with `<` too and was once taken for SVG
  and drawn as nothing. `visible.test.ts` checks every drawn part of the
  editor for a box, for being painted and for holding something, in the
  browser; add to it when a new part is drawn.
- Code blocks in the note are drawn as windows (styles.ts, "Code blocks as
  embedded windows"): a card whose bar holds the field as a tab. The code
  is 16px by default (`DEFAULT_CODE_FONT_PX`, no longer measured from the
  prose), the toolbar 3px under it (codeblock's `--cm-toolbar-font-size`);
  the icon columns are gutter-sized in px, so the sizes do not move them.
  The toolbar keeps its *gutter* layout: the glyph, the rows' icons and
  the line numbers share one column, the field's text, the labels and the
  code another (`layout.test.ts` holds both, across the glyph's switch
  from the file's icon to the search's). The pill's left end lies under
  the icon column (a negative margin), and the rows' icon columns are the
  gutter's less the pill's inset.
- The toolbar's state icon is the open file's at rest and the search's
  while the field is focused, has results, or is pointed at
  (`updateStateIcon`); nothing else takes it over (the copy button that did
  on hover in a code block is gone). A mode's own glyph (naming, settings, browse, delete) is
  left alone.
- Adjacent fences are one window with tabs (`extensions/code-tabs.ts`,
  runs from `code-runs.ts`). Which fence is shown is view state like a
  fold; the others carry `data-tab-hidden="true"` by node decoration. An
  attribute, not a class: CodeMirror writes its editor's `class` whole
  whenever its own changes (focus), and a class ProseMirror added would go
  with it. The decoration's `spec.tabs` is the group's signature; the node
  view dispatches codeblock's `refreshTabsEffect` when it changes, and
  the toolbar asks the host (`ToolbarHost.tabs`) for the tabs again. Tab
  ids are indexes in the group, resolved against `getPos()` at the press,
  so none goes stale.
- A code block's change forwarded to the note (`forwardUpdate`) carries
  CodeMirror's selection only while CodeMirror holds the focus. A file's
  text arriving later (the note's load, seconds in Firefox) once set the
  note's caret into the block; with the note focused, ProseMirror then
  called the node view's `setSelection`, which focuses the toolbar's
  field: the page jumped there and typing went into the field. A loaded
  note's caret starts at its first textblock that is not code
  (`setContent` leaves it at the end, and the mount's autofocus scrolls
  to it; a caret in a code block reaches `setSelection` too). An empty
  fileless fence opens its field on mount only when it was made, not
  read: blocks built while a note loads (`loadingFile`) or from the
  editor's first content (before `isInitialized`) do not.
- A `handleClick` (or anything on the release) that dispatches runs
  before ProseMirror has read the caret the browser placed: Chromium
  sends `selectionchange` a task later, after input. The transaction
  writes the old selection back over the DOM, and the click is lost
  (comments.ts flushes `view.domObserver` first when a click closes a
  comment). A test reproduces it only with the page busy on `mousedown`
  (input goes first), and with more than 500 ms since the last press
  near the spot (else ProseMirror sees a double click).
- Escape in a new empty fence's field gives the fence up (it becomes a
  paragraph): the same for a fence from "+" as for a typed one.
- The shown block of a group is kept by position, mapped with assoc -1:
  a block given a file is `setNodeMarkup`ed (replaced around its
  content), and mapped by the token after it that reads as deleted, which
  made the first tab the shown one whenever a new tab picked a file.
- The code block's bar is sticky, so it stands on the note's surface
  (`--ezco-mde-bg`), not transparent, or the code scrolls through it.
  The tabs' icon columns use `max(gutter, icon-col-width)` (a block
  hidden behind a tab measures 0 until shown).
- Only the *first* tab of a group keeps the gutter's column (its glyph on
  the line numbers, its text on the code), active or not: `.cm-toolbar-
  tabs-before:empty + .cm-toolbar-state-icon-container` when it is the
  field, `.cm-toolbar-tab:first-child` when it is a tab, and the dropdown
  follows the field (`:empty ~ .cm-search-results`). Tabs after it take a
  fixed 26px column with the glyph right-aligned. The bar is static, not
  sticky.
- The toolbar's tabs and field stand in `.cm-toolbar-strip`, which
  scrolls sideways when they outgrow the bar; the dropdown stays the
  panel's child (the strip's overflow would cut it off) and is placed by
  `--cm-toolbar-tab-left`, the field's offset less the strip's scroll.
  Everything in the strip is `flex: none`: flex items shrink before a
  container overflows, and the icon column once shrank to nothing. The
  panel carries `cm-toolbar-first-active` when the field is first in the
  strip; the first-tab styles key off it, not off sibling order.
- There is no copy button any more (`copyButton`, `panels/copy-button.ts`
  are gone): its overlay inside the state icon fought the glyph.
- Code runs (`code-runs.ts`) are per parent at any depth: a fence in a
  list item is a window too, and its neighbours in the item a group. The
  window chrome keys off `data-fence`, which the code block's node view
  sets on its `.cm-editor` (`.ezco-mde-body > .cm-editor` reached only
  the top level, and `.ezco-mde-body .cm-editor` would take the front
  matter's editor). Anything that walks `doc.forEach` for fences misses
  nested ones: stand-ins were numbered that way, and a nested `ts` fence
  shared `.note.1.ts` with the top-level one, each overwriting the other.
- `nodesBetween` over a nested range visits the ancestors first (the list,
  the item): a callback that returns `false` for every node never reaches
  the range. Return `true` for a node starting before the range (folding's
  decorations and `hiddenBlocks` did not, and a nested fold marked nothing).
- `Selection.near` with no position in its direction turns back, into a
  hidden tab: use `Selection.findFrom(…, dir, true)` and fall back when
  it is null (the caret leaving a nested group that ends the note).
- A node view's `update(node, decorations)` runs before ProseMirror
  patches the decoration's attributes onto its element: state a block
  needs during `update` (whether it is a hidden tab) is read from the
  decorations passed in, not from the DOM. A block hidden behind a tab can
  still hold the focus right after the press; its CodeMirror's forwarded
  selection must not move the note's caret, and `activateCodeTab` moves
  the focus to the block shown a frame later.
- A terminal (`extensions/terminal.ts`) is a code block of language
  `terminal`, not a node of its own: its window, tabs and Markdown are the
  fence's. Its xterm.js box is appended to the `.cm-editor` after the
  (hidden) scroller: CodeMirror observes only its content, so a child of
  its outer element stays. The hidden content must never keep the focus
  (it forwards to xterm), or keys typed go into the fence's body.
- A terminal's history (m11 C, `extensions/terminal-history.ts`,
  `docs/terminal-history.md`): the record is a hidden file the fence
  names by the node's `history` attribute (the info string's second
  word; never `file`, which codeblock would open as the fence's text).
  Only `.terminal/<name>.log` is a link (`isHistoryPath`): the word is
  the note's, and the terminal writes and deletes what it names. The
  fence is named at a session's first output, by a transaction of the
  node view's own (`namingTerminal`): its `update` rebuilds the view for
  any other change of `history`, or a reused view would write its screen
  into another fence's record. A view being destroyed can no longer
  change the note or read settings (they answer with defaults once
  taken down): what the last write needs is cached (`terminalWhere`).
  A restored record is written into xterm *before* `open()` and before
  `listening` is set, so what xterm answers to queries in a record is
  dropped; its body goes through a throwaway terminal first
  (`sanitised`), and only the reader's own input (`asked`, heard in the
  capture phase: xterm's listener on its textarea sends the key at
  once) starts a shell. ProseMirror reuses the view of a fence *equal*
  to the old one without calling `update`: the note's path rides on
  terminal fences as a node decoration (`noteDecorations`) so the view
  hears a load. xterm forgets the markers of a row it erases: the
  fade's extent is a marker on the record's *last* row. A write is a
  compare and swap on the header's `saved` and goes to `<record>.tmp`
  then `rename`; `userEvent.click(element)` on a terminal finds it by
  its text, which changes: tests press with `commands.pointerStroke`. Its rows are faded by one xterm decoration per row (a
  proposed API: `allowProposedApi`), drawn again after a resize; a
  decoration is shown only while its own first row is on screen, so one
  tall decoration vanishes when scrolled. Tests read a terminal through
  `testing.state().terminals` (the scrollback is not in the DOM).
- xterm.js takes colours, not `var()` or `color-mix()`: the theme is read
  through a probe element's computed `color`. A `ResizeObserver` that
  resizes the terminal in its callback reports a loop; resize a frame later.
- A language with no CodeMirror support (`terminal`, `mermaid`) used to
  log "loader is not a function" from codeblock's `getLanguageSupport`;
  it now returns null.
- `ToolbarHost.commands` reached only the editor's palette; a code block's
  dropdown gets host commands through `CodeblockConfig.commands`. A host
  command is listed after the file commands unless it sets `lead` and the
  query begins its name.
  A terminal's toolbar is `fileless` (`ToolbarHost.fileless`): no file
  search and no file commands, only the host's and Settings.
- A bare URL was written back as `<url>` (prosemirror-markdown's link
  serializer): the link mark now keeps `form` (`bare`, `angle`, `inline`)
  from markdown-it's token `markup` (`link.ts`), and the text node writes
  a `bare`/`angle` link's text unescaped (`state.inAutolink`).
- A widget decoration between top-level blocks is redrawn whenever an
  edit above moves its position (ProseMirror compares a widget by `from`):
  an iframe in it reloads. The embed cards sit *inside* their paragraph
  (`side: 1`), where the position is local. Inside a textblock a widget
  is part of its lines, so `endOfTextblock('down')` is false above it.
- ProseMirror puts an `img.ProseMirror-separator` after a widget or an
  inline atom at a textblock's end: `querySelector('img')` finds it.
  Scope image queries (`.ezco-mde-image img`).
- The tests serve COEP `credentialless` (vitest.config.ts); the demo no
  longer does (nothing in it needs isolation, and Firefox, which has no
  `<iframe credentialless>`, blocked every player: NS_ERROR_DOM_COEP_FAILED).
  Under COEP a cross-origin iframe without the `credentialless` attribute
  is blocked (`ERR_BLOCKED_BY_RESPONSE`), and in Firefox one with it too:
  `playerBlockedHere()` turns such a player into a card that opens a tab.
  Chromium also shows no PDF in a sandboxed frame, and YouTube's player
  refuses an embed sent no referrer.
- An embed's keys (rich-embeds.ts, "An embed as a block"): Backspace and
  Delete are asked by `RichEmbedKeys` (priority 120, added by
  `RichEmbeds.addExtensions`) ahead of the core keymap, whose Backspace
  joined the block under a player into its URL's line; the arrows stay in
  the seam's own plugin (priority 100, after the menus that take them).
  An own-line card is "selected" by holding the focus (a widget has no
  position); `![](url)` alone in its paragraph by a `NodeSelection`.
  Two arrows sent in one `userEvent.keyboard` call race the native
  move's `selectionchange`: tests press them one call at a time.
- A link whose text is its target is retargeted with its text
  (`retargetLink` in link-menu.ts), so an edited own-line URL stays one;
  `ownLineUrl` takes a link whose text and target are the same page
  (`samePage`, `link-preview/key.ts`). `previewKey` folds a page's
  spellings; the cache fetches the URL as written (less its fragment).
- This machine's proxy re-signs TLS: `shot.mjs --ignore-https-errors` to
  load a provider's player in a shot. Resource timing keeps 250 entries
  by default and a suite loads more modules than that: a test counting
  requests raises the buffer and clears it first.
- Link previews (`link-preview/`) are built only when the host gives
  `linkPreview`; the editor never fetches. The own-line card is a case of
  the embeds' seam (`rich-embeds.ts`: `ownLineUrl`, `ownLines`, the cases
  after `playerCase`, `markedPlain`), drawn by its widget inside the
  paragraph, keyed by URL and fetch time so edits elsewhere keep the same
  element, with its keyboard (↓ in, `leaveCard` out). A case is
  synchronous: the preview's returns null until the cache has the data,
  then `redrawOwnLines` asks again. Do not walk the document for own-line
  URLs another way: `ownLines` is the one walk (tables, code and front
  matter left out).
- Firefox will not focus an `<a>` anywhere inside the editing host (with
  or without `href`, under `contenteditable="false"` or not); a span or
  button with a tabindex it focuses. The link preview card's target is a
  `span[role=link]` for that (Enter and the middle button follow it), and
  the seam's arrows take the key only once `document.activeElement` is
  the card: an arrow taken with the focus refused left the caret still.
  `vitest.firefox.config.ts` runs a suite in Firefox; run its files with
  `--no-file-parallelism` when they move the focus (files in parallel take
  the focus from each other there), and a synthetic `ClipboardEvent`'s
  data does not reach ProseMirror in Firefox (paste tests are Chromium's).
- The link popover (`ui/link-popover.ts`) has one Apply glyph and an
  empty target means "no link"; the link preview lends it a card through
  `linkPreviews.popoverPreview` (storage, not an import: link-preview
  imports `followHref` from link-menu). Tiptap's `focus()` lands a frame
  later: a test checks `view.hasFocus()` with `waitFor`.
- A provider's fixed `{ height }` is the frame's: the loaded box adds its
  2px of border on top (Spotify picks its mini layout under 152 px).
  `canonical(match)` is the URL a note keeps for a match read from a
  player's address (`embedSnippet`, the `/embed` prompt, a pasted
  `<iframe>`): no iframe is ever written into a note, and one whose host no
  provider knows is refused.
- `[https://…]{.nopreview}` is the plain marker (a span: `<url>` is a
  form a writer may want, markdownlint asks for it). `bareInSpan` in
  `ExtendedLink`'s serializer writes the URL in such a span bare whatever
  its `form`, so the × on a pasted link (form null) does not write
  `[<url>]{.nopreview}`.
- Vite inlines a small asset imported with `?url` as a `data:` URL, which
  the preview's sanitizer drops (images must be `http(s)`): tests import
  the fixture image with `?no-inline`. The HTML fixtures are `.htm`, as
  Vite's dev server rewrites `.html` it serves (as UTF-8, which broke the
  windows-1252 one).
- Settings chosen in one editor of a test reach the next editor the test
  makes (the in-memory files are localStorage's, wiped only after the
  test): unset a choice (`config.unset(path, scope)`)
  rather than setting it back to the default, which leaves it `chosen`.
- The editor-wide keys are settings (`keys.ts`, `keys.*`), read at each
  keydown by `keysPlugin`, not `addKeyboardShortcuts`. Its bindings go
  through one `keydownHandler` together: matched one by one, `Mod-p`
  took Ctrl+Shift+P (prosemirror-keymap tries a Shift-held letter without
  its Shift) before `Mod-Shift-p` was asked. `keys.ts` imports nothing of
  `settings.ts` at run time (the schema is built from its defaults as the
  module loads). Tests press the commands' key per engine
  (`reservingBrowser()`: ⌥⌘P in Firefox).
- The toolbar's command mode takes the `>` off the field and still asks
  the host `commands('>' + name)`; rows' labels are the command's own
  (no `> `). Backspace or Delete on an empty field leaves any mode
  (`leaveToPalette`); `userEvent.clear` is select-all and Delete, which
  deletes text and leaves the mode only once the field is empty.
- A row's `textContent` includes its icon's glyph: find rows by
  `.cm-search-result-label`.
- `userEvent.copy` in Firefox copies only from the focused element's
  drawn selection: focus the field, `select()`, wait a frame. Beside other
  test files another file's focus can still take the copy, and the paste
  then brings what the clipboard held (`pasteInto` in `palette.test.ts`
  checks the field received the text and tries again).
- In the toolbar, Delete with text selected deletes the text; only with
  the caret alone does it ask to delete the selected row's file.
- The code block turns on no completion: a code view that wants a
  language's completion source (the settings file) adds
  `autocompletion()` (re-exported by `@joinezco/codeblock`). CodeMirror
  takes no Enter for a few dozen ms after the list opens
  (`interactionDelay`): a test waits before accepting.
- A version log keeps no hidden path: `FileVersions.keeps(path)` decides
  whether a read or write goes through it or straight to `fs` (codeblock,
  `filesystem.ts`). `VersionLog.head` of a hidden path still records a
  version of it (SESSION.md): never ask it for one.
- A context menu item holds its label as bare text after its glyph (no
  label element: the maintainer asked for `ezco-mde-context-menu-item-label`
  to go); a switch or check is pushed to the item's end by its own
  `margin-left: auto`. Tests read a label with `itemLabel`/`focusedLabel`
  (`src/test/utils/dom.ts`). An item's key (`shortcut`) and the chevron of
  one that opens a nested list (`submenu`) are elements at its end, so a
  row's `textContent` is its label *and* its key: never match a row by
  its whole text (m10 item 6b).
- A submenu (`ui/context-menu.ts`, "Submenus") is another `ContextMenu`
  made when it opens, its element a child of its parent menu's, placed
  by script relative to it (`position: absolute`; the tippy holding the
  menu is moved by a transform, so `fixed` would not be the window's).
  Only the outermost menu listens for keys and hands each to the
  submenu holding the focus. So `querySelectorAll('.ezco-mde-context-menu-item')`
  on an open menu takes the submenu's rows too: a test reads the menu's
  own rows with `:scope >`. Rows take the focus on `mousemove`, not
  `mouseenter`: a submenu opened by → under a pointer at rest handed
  the focus to whichever row landed under it.
- The app's menu (`ui/app-menu.ts`, `createAppMenu`; m10 item 1) is the
  one both hosts mount where their theme switch stood. The theme is a
  setting (`appearance.theme`) the menu and the settings page *write*
  and the **host applies** (`workspace.settings.subscribe`, or
  `settingsOf(editor)`): the library sets no `data-theme`. Its rows are
  `ContextMenu` entries: `choice` (a segmented control in a row, its
  segments `menuitemradio`s, the focus on the chosen one; ←/→ choose,
  nothing closes) and `note` (a line that is not an item). A row that
  opens something focusable (the palette's field) does it a tick after
  the press: the toolbar takes a click outside its field for "put the
  field back", and the press is still on its way up.
- `workspace.settings` is one face over the editors' settings (each a
  store of its own over the same files, which they watch): it writes
  through the focused pane's shown editor, answers `get` from what it
  wrote until the write lands, then has the other editors `reload()`.
  Read a workspace's settings through it, not through whichever editor
  is at hand, or a tab switch reads the old value for a moment.
- The settings page (`extensions/settings-page.ts`) is drawn in the
  note's place: a child of `.ezco-mde-content`, with `ezco-mde--settings`
  on the root hiding the note's column, gutter and comments. In a
  workspace it is a tab whose path is the reserved `SETTINGS_TAB`
  (tabs.ts): the workspace makes that tab's editor with no file, shows
  the page in it, and titles its field (`titleToolbarField`, codeblock's
  `setFilePath(null, title, glyph)`). Anything that reads `tab.path` as a
  file must skip it (`follow`, `makeView`, the load/save subscriber do).
  The page is one table (`SECTIONS`; `LEFT_TO_FILES` for what it leaves
  out on purpose) held against the schema by a test: a new setting needs
  a row or a line there. Its controls and the menu's button reset a
  page's own `button:focus` outline (the demo's Vite sheet rings every
  focused button) with `:focus:not(:focus-visible)`.
- The settings page takes the focus on its own element (`tabindex=-1`,
  no outline), not on a sidebar row: a script's focus after a key press
  is `:focus-visible`, and the page opened by ⌘, wore a ring nobody
  asked for. A test that Tabs through the page starts from the page
  (Tab: the chosen section's row; Tab again: the pane's first control).
- The app menu's button stands outside the workspace's element (a title
  bar). The workspace hears its keys there because the button is
  registered (`registerOutsideChrome` in `ui/chrome-end.ts`); chrome a
  host adds outside the workspace needs the same, or its keys die there.
  A menu row that leaves the focus nowhere useful closes with
  `close('before')` (back to where it was before the menu opened).
- A tab's field does not select its text when pressed: a test that types
  a name into a field holding one selects it first (`mod('a')`).
- The selection menu alone has the drawn icons (`MENU_ICONS`) on every
  row and the keys; the block menu has the same drawn icons on its rows
  (m11's fix round: a callout's kinds alone keep their own marks) and
  shows no key
  (`block-actions.test.ts` holds its rows, order and glyphs). Both fold
  a family of sibling choices behind one row (`children` on a
  `SelectionAction` or a `BlockAction`, drawn as `submenu`): every menu
  that turns a block into a heading offers the six levels with the
  block's own marked (`selected`, the menus' check) and "Text" for a
  heading (m11 A3: `turnIntoHeading`, `HEADING_LEVELS`, `HEADING_ICONS`
  in block-actions.ts). A level the block already is must be shown and
  marked, never filtered by `can()` (which is false for a change that
  changes nothing). The list kinds and a callout's kinds are folded the
  same way (m11 A4: `turnIntoList`, "Callout kind"; in the palette one
  command, "Turn nested list into…", whose kinds take the list's place:
  codeblock's `HostCommand.choices`, a `SlashCommand`'s `choices`). A
  new family of rows that are one choice among kinds is a fold; rows
  that are separate acts (a table's rows and columns) are not. A key shown in a menu must be one that
  acts: `keyFor` for a setting, `FIXED_KEYS` for a keymap's own, and a
  test that presses it (Tiptap's ⇧⌘B for a quote is taken by its bold's
  `Mod-B`, so Quote shows none).
- The palette's Commands are actions, the `/` menu insertions:
  `SlashCommand.kind` (`insert` is dropped by `matchCommands`, `action` by
  the slash menu). The editor's own actions are `commands/palette.ts`.
- A file shown as code (`storage.codeView`) is not saved by codeblock's
  autosave (fixed when the view is made): `filesystem.ts` writes it after
  a pause as `files.autosave` says at each edit, keeps `codeDirty` (a
  workspace tab's dot reads `unsaved()`), and `refresh` takes the file's change in
  under unsaved edits (a `ChangeSet` mapped through them), after the
  view's own load. `settings.set`/`unset` refresh it when the scope's file
  is the one open: otherwise its next save wrote the choice away.
- Small indicators (the live status; the save dot is gone, mission 5:
  saving is the palette's and ⌘S, a settings file's or style sheet's
  trouble the toolbar field's status line) stand at the chrome's
  end (`ui/chrome-end.ts`): a slot beside the toolbar, never inside it:
  in the host's `toolbar.indicators.mount()` (the demo's title bar,
  before the app's menu button), else right after the toolbar's panel (the
  editor's own toolbar place lays them in a row); with no toolbar,
  `.is-corner` at the top right of the note's column.
  Each is placed by `placeAtChromeEnd(editor, part, order)` when it draws
  (the toolbar's plugin view may come after it). Quiet: hidden until there
  is something to say; the slot is `display: none` when nothing in it
  shows. There is no footer status line any more.
- A widget in the note a click could land in (a peer's caret, a
  suggestion's insertion) is `contenteditable="false"` and `user-select:
  none`; the caret is an *empty inline* box with its bar and tag drawn out
  of the flow: an inline-block there took the native caret in Chromium
  and Firefox (6b).
- Live mode's cursors resolve against the document the CRDT mirrors
  (`LiveSession.mirror`), carried to the editor's over edits not yet a
  change; pass the state being made to `positionOf` from a plugin's
  `apply`. `cursorAt` gives nothing while the note is ahead of the CRDT.
- Live mode (`live/`): a `MessagePort`'s `close` is not delivered in
  Chromium, so a session leaving says so (`{ t: 'bye' }` on the live
  channel) and a share's peers are counted by distinct `remote`, not by
  sync sessions (a joiner's metadata connection lingers among them).
- Automerge's `author` must be hex; a vault device key is base64url
  (`authorOf`/`keyOf` in `live/live.ts` convert). A change's message is
  `auth:<head> grant:<id>`: the verifier waits until it has both records,
  since the share's sync (which carries grants) lags the live channel.
- `liveSession.cursorAt` returns null while typing waits for its pause
  (the CRDT is behind the note then); presence sends again, at once, on the
  session's update. Never flush from a selection handler: it would make one
  change per keystroke (the flush rule, `LiveSession.update`, makes about
  one a word).
- `git stash` is shared by every worktree of the repo: keep patches in
  `tmp/` instead.
- To keep how a block was written (a table's rows, a divider's `***`, a
  break's trailing spaces), wrap markdown-it's *block* (or inline) rule
  and read the line from the block state, `src.slice(bMarks[n] +
  tShift[n], eMarks[n])`: a core rule sees only `state.src`, whose lines
  in a quote or a list item still carry their `> ` and indent. Put the
  form on the token as a `data-md-*` attribute, read it as a
  `rendered: false` node attribute (`table.ts`, `horizontal-rule.ts`,
  `hard-break.ts`).
- In a serializer, `state.write('')` puts down a quote's `> ` (the
  state's `delim`) first: take `state.out.length` after it to have only
  the block's own text (`table.ts` swaps a row's text for its source).
- `editor.view` throws before Tiptap's mount and after destruction: code
  run from a timer, a frame or a sync callback reads it through `viewOf`
  (`live/share.ts`).
- Live mode's `AutomergeSchema` must be in the schema from the start (it
  adds attrs and nodes), so `share`/`live` add it at creation; "Edit live"
  only registers the session's plugin and redraws the code blocks
  (their views read `liveSession.live` when made).
- A live session is bound to its note, not to the editor: the
  filesystem calls `persistence.leaving` synchronously just before it
  replaces the document (a load, the same file's included, a close), and
  live mode ends the session there (`suspend` in `live/live.ts`), keeps
  its connections, says `away`, and starts again on the note's `load`.
  Anything else that replaces the document of a live note must go
  through `loadFile`/`close` (a host's raw `setContent` is an edit of the
  note, sent to the peers). Without it the session took the next file
  for an edit and sent a change deleting the note (5b).
- ProseMirror destroys and rebuilds every plugin view whenever a plugin
  is registered or unregistered (live mode's start and end): a plugin's
  timers belong in its `view()` (presence's heartbeat died with the first
  view), and the toolbar is rebuilt, so its field reads the persistence's
  filepath, not the option the editor was made with.
- A presence is said once to whoever is connected: a peer that connects
  later (or comes back from another file, `here`) is sent the caret again
  (`presence.send(true, true)`), or it never sees one until the caret
  moves.
- Sharing in the demo's workspace (m10 item 5, `sharesInTabs` in
  `src/demo/sharing.ts`): every tab's editor is made with the same
  `sharingOptions` (one device, one transport), and an editor's share
  state is its own. So one map of share stores for the page (two editors
  must never open one share's store twice), a share is held by one tab
  and follows its note (`claim`: on a load, and when its holder is
  destroyed), and a note live in one tab is read-only in the others
  (`guard`). Two tabs' notes are the same file by path and by whose files
  they are, never by `persistence.options.fs` (each editor wraps the
  vault's filesystem in its own). A scenario means the page it was
  written against: `pinned` in `scenarios/lib.mjs` adds the off switches
  (`?notabs`, `?nopeer`); `?defaults` leaves a query as written.
- The demo's sharing (`src/demo/`, `?peer`, `?iroh`): an iroh transport's
  identity is the key in hex, a vault device key the same key in
  base64url, and `replicateShare` refuses a transport whose identity is
  not the device key: wrap it in iroh-web's `deviceTransport`. `?iroh` in
  this VM needs the proxy variables unset for the browser (as iroh-web's
  tests). Live mode's storage is `editor.storage.liveSession` (`liveOf`).
- Two browser contexts on one share: `?ws` (host) and `?join&ws` (peer)
  through the dev server's relay (`ws-relay.ts`); the peer's vault is
  empty and in memory, so Firefox pays no snapshot restore there.
  `pnpm scenarios` (`scenarios/`) drives them as a person does, both
  engines at once, workers per engine, fresh contexts (Firefox's profile
  on tmpfs: a fresh host opens in ~2 s). The sharing note ends with an
  empty paragraph after its list: a scenario that types "at the end of
  the last paragraph" picks the last one *with text*.
- A suggestion is drawn as the structure it changes (`shapeOf` in
  `live/workspace.ts`): inside one textblock, inline (its fragment
  serialized with marks); otherwise whole blocks of one parent, the note's
  struck by node decorations and the suggested drawn as widgets of those
  blocks (`DOMSerializer`, a fence as a card: its node view is CodeMirror,
  which a widget does not run). A widget placed between `<li>`s is an
  `<li>`, so the list numbers it. ✓/× are put inside the last such block.
- Never set a class or attribute on an element ProseMirror draws (an
  inline or node decoration's) from a widget's hover or focus: it is a
  DOM change the view observes, it draws the block again, and a press on a
  button in it loses its click (mousedown and mouseup on two elements).
  A widget's own attributes are observed too (a class on a fence card
  lost Firefox's click). Suggestions are outlined from a sheet of the
  editor's own (`pointAt`), never by a class.
- Live, a fence named by a file is opened by codeblock with `detached`:
  the name (and its language) without the file, nothing read or written,
  so a name typed in the field reaches the note (`syncFileAttrs`) and the
  others. The note's writer writes named fences through to their files
  (`live/fence-files.ts`) only for paths the share covers
  (`ShareStorage.covers`, `share-paths.ts`) or the person consented to,
  never a hidden path: a peer's path is never trusted. An empty fence's field takes the focus only when
  this editor's caret is in it (a peer's new fence used to take it).
- An inline node's marks travel in its marker's attrs (`EMBED_MARKS`,
  `$marks`, in `index-map.ts`), read back by `fromSpans`: Automerge's marks
  cover characters, and an inline node has none.
- In vitest, `userEvent.click(element)` finds the element again by a
  locator built from its label: two people's notes show the same controls
  with the same title, and the locator is ambiguous. The components suite
  clicks at the button's middle through the person's container (`press`),
  with the containers `height: auto` so they do not overlap.
- The demo's vault is in IndexedDB in Firefox and the OPFS elsewhere
  (storage's `browser/backends.ts`); `?storage=opfs|indexeddb` forces one,
  `window.storageBackend` says which. The same name in each store is a
  vault of its own. A Firefox profile measured on disk with `?storage=opfs`
  pays the old 60-180 s first open; without it, about 1.5 s.
- *Clear vault* sets `ezco-demo-cleared` in localStorage, and while it is
  set the demo restores no snapshot and writes no seeds (so the other
  store, switched to, stays empty for *Import vault*, which clears it). A
  persistent profile left with it shows an empty vault: remove it.
- IndexedDB stores a typed array's whole buffer: a file sliced from a
  larger one (a snapshot decoded in place) would store all of it, so
  `idb.ts` copies a view that is not its buffer's whole (`own`). Inside
  its `transact` only IndexedDB requests are awaited: a transaction
  commits itself once no request is pending at the end of a task.
- Typing `Setting` in the toolbar's field enters its settings mode (the
  field reads `settings/`, the filter typed after the slash).
- No fixed sleeps in tests (operator message m8): a scenario or a suite
  waits for a state. The editor's test surface is
  `editor.storage.testing` (`testing.ts`): `state()` (the file, its code
  blocks reading, the save, the live session's people, carets, pending
  edits, change count, `beats`, the share's join, previews, and `busy`)
  and `whenIdle()`. Where no state says what a test needs, expose it
  there (read-only) rather than sleep. Live mode's windows are host
  options (`LiveHostOptions`: `pause`, `maxWait`, `heartbeat`, `liveFor`,
  `presenceTiming`; `ShareHostOptions.joinTimeout`), the demo's
  `?timing=fast` (`FAST_LIVE_TIMING`) for the scenarios; a window is
  waited out by counting `beats`, never by the clock. A plugin view's
  timer cleared in `destroy` must be set back to null too, or a state
  read from it (`fenceFilesPending`) stays busy for ever.
- A live note's file is written by one replica at a time (the sharer, or
  the lowest editing key among the live peers), and the writer moves
  when the sharer is away past the liveness window. A writer's version
  lags the last writer's (the file arriving by the share's sync is not
  taken in while live), so a live save is put on the log's head when the
  head is a live render (`liveOf(editor).isRender`: written by this
  replica, or by a key heard live on the note), named inside the log's
  lock (`VersionLog.put` takes a base as a function of the head); any
  other head is kept as a conflict copy first (the notice: "written
  outside live mode"). A refused save never takes the file into a live
  note: taken in, it was sent to every peer as an edit deleting the words
  typed since (acc2-a-5b-edit, "changed elsewhere").
- A peer's change is shown with `preventAutolink` (sync-plugin.ts):
  Tiptap's autolink links the last word of any change over more than one
  block, ended or not, and linked a URL as far as the author had typed it
  before a flush (`<https://exa>mple.org/…` on both sides).
- `refresh` (a change anywhere in the vault, the host's `follow`) takes
  the open note in only when its file changed: by version with a log,
  else against the text last read or written (`onDisk`). Compared with
  the note's Markdown (never byte for byte the file's), the note was set
  again on every change elsewhere, its caret back at the start.
- The note's face (upright and italic) is asked for when the editor is
  made (`loadNoteFace`, index.ts): a joiner's note drawn before its face
  arrived rewrapped under the first click.
- `liveByDefault` holds the input until the start is over (a session
  ready, or none to wait for), 6 s at most; the switch guard holds keys
  in the chrome only for its text field (a button there keeps its own).
- While the input is held (a joined note's live start), a press on a
  control drawn in the note (inside `contenteditable="false"`) is kept and
  pressed again when the hold ends (`heldPress`, `replayPress` in
  filesystem.ts): the session's first reading-in replaces the whole note
  and draws every block again, so a press let through then was undone.
  `keepCaret` maps the caret by an attribute-blind diff (`keptPosition`):
  a joiner's note and the live document differ in attributes (a link's
  `form`, a list's `gap`) and a trailing paragraph.
- An own-line card's copy and cut are its own (`cardClipboard`): its
  widget's `stopEvent` keeps clipboard events from ProseMirror, and
  Firefox sends none to a focused element with nothing selected (then the
  async clipboard is written after the key, `cardClipboardKey`).
- Anything that stops live mode rebuilds the plugin views, the toolbar
  with it: a toolbar command's line is said through `showToolbarStatus`
  when its core was replaced (Clear vault with a share open said nothing).
- A workspace (`src/lib/workspace`) is panes of editors, one editor per
  *tab* (mission 5): a switch shows the tab's editor and its toolbar's bar
  (`.ezco-mde-pane-bar`, `display: contents`) and body
  (`.ezco-mde-pane-body`) and sets the others `hidden`, the body's scroll
  kept by hand (a hidden box has none). So a pane head holds a toolbar
  per tab: query the shown one (`.ezco-mde-pane-bar:not([hidden])`), never
  the head's first. Each toolbar draws its own tab as the field, so a
  switch redraws no strip. The strip is codeblock's `TabStrip`
  (panels/tab-strip.ts) and its look codeblock's `tabStripStyles`, which
  the editor calls under its own scopes (`windowTabStrip` in styles.ts,
  for `.cm-editor[data-fence]` with the gutter and the pane head without):
  change a tab's look there, once. A rule after the spread with the same
  selector as one of the strip's replaces it whole (a duplicate key in
  the style object): the pane's sticky "+" rule did, and the "+" took a
  tab's border. Give an override a selector of its own. With little room a
  pane's tabs shrink in stages (m8 C6, README "Tabs and splits"): the
  floors are `min(natural, N ch)` from `--cm-tab-natural`/`--cm-tab-rest`,
  which `TabStrip.measure` publishes (a rest measured as box less text
  held a box wider than it needed, for ever); the field's shrink weight
  is 0.0001 and the strip's `::after` an empty item of weight 1 (flexbox
  hands out only that sum's share of the overflow when it is under 1, so
  the field alone never shrank). "+" is the strip's sibling in a pane
  (`addAfterStrip`), still inside a code window's strip. `idle` waits on hidden tabs' pending writes too
  (`state().workspace.behind`). Panes are placed by
  `inset-inline-start`/`top`/sizes in one container and never re-parented
  (an iframe in a moved pane reloads). A code file's `load` event comes
  when its code view has read it, after `options.filepath` changed: a
  test waits for the tab's path, not the editor's file alone. Keys taken
  outside ProseMirror for several bindings go through `runKeys` (all at
  once): `matchesKey` one by one let `Mod-\` take Ctrl+Shift+\.
- A comment's range is drawn in pieces (one inline decoration per inline
  node, `decorate` in comments.ts), each with the comment's class
  (`rangeClass`), `is-start`/`is-end` on the ends: only the ends reach past
  their glyphs (a negative margin on every piece painted over the last 3px
  of the piece before). Its hover is one sheet of the view's own
  (comment-hover.ts, scoped by `data-comments-view`), never a class on a
  piece (ProseMirror would draw the block again) and never `:hover`.
- A comment's tag is a widget keyed by what it shows, so a press that
  changes its state draws it again: it acts on `mousedown` (a `click`
  would land on another element, or none), and a click right after a
  press is ignored. Never style it from outside.
- A joiner's comments are read from the share's store and written through
  the share's log (`ShareStorage.heldComments`, `writesOf` in
  comments.ts); the sharer's through the note's version log. A comment
  document written past the log (the vault's `files`, its index's own
  `update`) never replicated: a share carries versions, not files.
- A note this replica may not edit (a share's, not live, below edit) is
  not focusable: its keys reach the document. The comment key, ⌥↑/⌥↓ and
  Escape are taken there while the selection is in the note.

- A fence's node view has no `contentDOM`: ProseMirror draws nothing
  inside it, and a decoration at a position in a fence reaches the view
  only as `innerDecorations`. Anything meant to show in code (a peer's
  caret, a suggestion, its ✓/×) is a widget whose spec carries
  `codePeer` or `codeSuggestion` (`extensions/code-inner.ts`); the node
  view reads them (`forEachSet` → `find()`) and hands them to codeblock's
  `setPeerCarets`/`setCodeSuggestions` (codeblock's `collab.ts`). A key
  must change with what the spec says: an equal key keeps the old
  decoration, and the view is not told. The handing over is a microtask
  after `update`: `update` can run inside a CodeMirror update (a change
  forwarded from the block), where dispatching to it throws, and a throw
  there once left `updating` set and froze the fence's text.
- A suggested fence is a read-only `detached` codeblock window built by
  its widget (`live/suggested-code.ts`), its tabs the run's fences (shown
  by `hidden` on the part, not by decoration), destroyed with the widget
  (`spec.destroy`). The suggester's caret in it is a codeblock peer caret,
  placed from the suggestion's character count (`showHeldCaret`).
- ProseMirror marks a node view's outer element `contenteditable="false"`:
  `closest('[contenteditable="false"]')` from text inside a fence always
  matches. Scope such tests to the line (`charEdgeX`).
- Nothing flashes, and the test surface says so: `testing.watchChrome()`
  and `chromeMutations(true)` count each chrome panel's added and removed
  elements per key (`accept-text-and-chrome`'s flash scenarios). The
  outline (`sidebar.ts`) patches its rows (the same rows at either end
  kept, a typed heading's text node changed); the file tree keeps rows by
  a signature and patches the list in place (a vault notice comes with
  every save); the comments panel moves a card only when the order
  changed (`append` of a node already in place is a remove and an add).
- The editor's own typing replacements are input rules
  (`extensions/typography.ts`, `typography.*`, all on since m5, quotes
  too). Every automatic transaction (those, the wraps in
  `wrap-selection.ts`, every Tiptap input rule, recognised by its plugin's
  `isInputRules` meta) goes through `extensions/automatic.ts`: ⌘Z right
  after inverts its steps (and what other plugins appended to it, by
  `appendedTransaction`) with `addToHistory: false`, and arms the key; the
  next input, if it is that key at that place, is inserted plain by the
  plugin's `handleTextInput` (priority 10000, ahead of every input-rule
  plugin: Tiptap makes one per extension, in priority order). A new
  automatic change of ours calls `markAutomatic(tr, rule, input)`. Tiptap's
  input rules skip the `code` mark and code nodes; an unclosed backtick
  before the match counts as code too. A test that types `"`, `'`, `--` or
  `...` in prose gets the curly forms now.
- The reader's style sheet (`editor.css`, `extensions/user-css.ts`) is
  parsed by a constructed `CSSStyleSheet` and written out again, never
  set back through the CSSOM (Firefox refuses to set a `@font-face`
  descriptor), nested under `[data-ezco-mde-css]` on the `.ezco-mde`
  wrapper. Its storage methods exist before its `onCreate` (another extension's
  `onCreate` may run first and subscribe; the save dot's did).
- A fence naming the note it is in (a self-fence, `namesNote` in
  codeblock.ts) is fixed as one when its view is made: a detached,
  read-only codeblock given the note's Markdown (`showSelf`, a frame after
  each change of the note), whose node keeps its body as read and empty
  otherwise. It forwards nothing (neither text nor caret: the node holds
  none of what it shows), and Backspace in it never deletes the empty
  node. A fence named for the note in its field, or a self-fence named
  away, is made again (`syncFileAttrs` dispatches without `updating`); the
  read of the note an ordinary fence made on the way is dropped in
  `forwardUpdate`. A pasted one is emptied by `selfFencePaste`, which
  knows `markdown-paste.ts`'s route by its own meta (`MARKDOWN_PASTE`, not
  ProseMirror's `paste`/`uiEvent`, which would run Tiptap's paste rules).
  ProseMirror calls no `update` for a node that did not change, so the
  open note's path rides on every named fence as a node decoration
  (`noteDecorations`, `data-note`): a load, Save as or rename changes it
  and the views see it. Save as and Rename from the title bar rename the
  note's self-fences to the new path as it loads (`noteMoving`).
- The toolbar's questions (delete, replace, clear) are rows of its list
  (`ToolbarCore.askInList`), the field one word: a placeholder cut the
  question off. A loaded player has no bar: its × sits at the frame's
  corner, and the player takes the focus back a frame after a press by
  Enter on a selected `![](url)` (the note took it now and then).
- Several shares are open at once (one per note shared, m4): `ShareStorage.state`
  is a getter for the *current* share (the files' store's, else the live
  session's, else the one opened last covering the note), defined in
  `onCreate` on the storage object (Tiptap spreads `addStorage`'s object,
  which would flatten a getter written there). Live mode reads the
  session's own share while a session runs (`sessionShare`), never the
  current one: a joiner's files switch to another share's store before the
  load that suspends the session. Each share keeps an away slot of its
  connections while its note is left (`awaySlots`); a share's channel
  never hands a connection to another share's session (`takeFor`).
- `editor.storage.linkPreviews` is the link previews' storage (plural):
  the test surface read `linkPreview` until m4, so `previews` was always 0.
- A peer's change is marked `preventAutolink` (sync-plugin.ts); the link
  previews read that mark to wait out a URL being typed live (`maxWait`)
  before asking the host for it.
- The scenario harness writes the demo's seeds again on every load
  (`ezco-demo-seeds` removed by an init script): a seeded note given an id
  while live (test.md) comes back from a host's reload without it, as
  another live note. A reload case shares a note the scenario wrote.
- A peer's selection is drawn by the presence plugin as one inline
  decoration over the range (`.ezco-mde-presence-selection`, ProseMirror
  splits it per text node) and, for every fence it runs through but the
  caret's own, a caret-less `codePeer` widget (`caret: false`, codeblock's
  `PeerCaret.caret`) at the fence part's end; the caret's own fence clamps
  the other end to the fence. A peer's caret tag is text inside the
  paragraph it stands in: a locator `hasText` the paragraph's whole
  sentence misses it when a caret stands mid-sentence; match a prefix, and
  readers of the note's text leave `.ezco-mde-presence` out.
- A doodle (`extensions/doodle.ts`) is a named fence of language `doodle`
  (```` ```doodle <file>.svg ````: markdown-it puts only the first info
  word on the `<code>`, so `keepFenceInfo` keeps the whole info string as
  `data-info` and `fenceInfo` reads the file from it); `syncFileAttrs`
  keeps its language `doodle` whatever the file's extension says. It is
  drawn as a drawing, not a code window (m10 item 6a): its bar is
  `display: none` (still in the DOM: codeblock's toolbar keeps the file),
  `codeRuns` makes it a run of its own (never a tab of a neighbour), its
  gutter glyph is a scribble placed by the frame's top corner
  (`isDoodleFrame` in block-actions.ts: the first text in its DOM is the
  hidden bar's, which measured 0 and threw the glyph off the page), and
  the indicator carries `data-doodle` to draw no line. The tools are one
  36px row of 28px boxes (styles.ts), the file's name at its end; the dot
  grid is the sheet element's CSS background, so it cannot reach the file.
  The name is a button that becomes a field (`DoodleHost.rename`): the
  rename is codeblock's own way (`persistFile`, the host's
  `files.rename`, then `openFileEffect` on the hidden CodeMirror, from
  which `syncFileAttrs` renames the fence), never a `setNodeMarkup` of
  the `file` attribute by hand, which would leave codeblock on the old
  file and write it again. Refused while live.
  Its code
  is hidden as a terminal's and its sheet appended to the `.cm-editor`; a
  stroke is a change dispatched to the hidden CodeMirror (forwarded to the
  note as any edit of the block), and the sheet redraws from the code on
  every change, keeping each stroke's element by `author/t` (nothing
  flashes). Codeblock's SVG preview is off for it (`svgPreview: false`):
  the sheet draws paths from their attributes alone, never the file's
  markup. While codeblock reads the file, its CodeMirror is read-only
  (`fileReadOnly`): that is no refusal (the tools stay) and a press waits
  (`DoodleHost.reading`); whether the reader may draw is asked again after
  every transaction (a live start holds the input for a moment).
- A doodle's brush (m5 doodle-2): a round stroke at one width is an SVG
  line (`stroke`), any other (a tip other than round, a pen's varying
  pressure) its outline, a filled path of one convex hull per step
  (`outlineData`; hulls all turn one way, so `nonzero` fills their union
  once, and opacity is even), naming its tip (`data-tip`) and declaring it
  once in the file (`<defs><path id="tip-…" data-tip="…" d="…"/></defs>`,
  inserted with the first stroke that uses it). `[data-tip]` strokes are
  filled by the ink rules in styles.ts, not stroked. `cleanDoodle` keeps
  tips and strokes in the text's order. A `hidden` swatch needs its own
  `display: none` (the tools' `button` rule overrides `[hidden]`).
- Not live, a doodle follows its file's log (`followDoodleFile` in
  codeblock.ts): codeblock's views hear only one another's saves, so a
  replica's strokes merged in by the log (storage's `defaultMerge`) reach
  the sheet only through it. It writes unsaved strokes first (`persistFile`:
  a stale write is merged by the log, not copied), then gives the head's
  text to the view by `fileChangeBus.notify(fs, path, text, null, id)`.
- Real pointer input in vitest: `commands.pointerStroke(points)`
  (vitest.config.ts) drives Playwright's mouse in the test frame's
  coordinates, the frame raised over the others run beside it. In the
  scenarios, Firefox has one pointer for all the pages of a browser: with
  one page's button held, another page's moves reach the first page's
  captured sheet (accept-doodle-3-two-peers-at-once draws one after the
  other there).
- `initLive` is one instantiation for every caller: two editors of a page
  starting at once (`?peer=N`) each instantiated Automerge's wasm, the
  second replaced the first, and the first's documents were freed against
  the second's memory ("index out of bounds" in the finalizer's
  `automerge_free`, then "Module terminated" for every session; Firefox,
  one run in three).
- The demo makes its vault over storage's `deferredVfs` and the editor at
  once, before the store is open: the first open's snapshot restore is
  said in the title bar (`showVaultProgress`, the toolbar's progress line,
  codeblock's `showProgress`). The seeds go into the store before the
  promise resolves, so the editor's read of `test.md` finds it; only a
  cleared vault (nothing restored) is opened first to ask whether the note
  exists. `keepStore.attach` waits for the open (it needs the store).
- `?peer=N` (demo): N editors, `window.editors` in order; the lib's
  scenario helpers read `window.editor`, so a step acting in a peer's
  window points it there first (`lookAt` in accept-peer-and-loading).
- A loaded machine is reproduced on one's own pages, not by loading the
  machine: `?relayDelay=<ms>` (demo) has the dev server's relay hold what
  that page sends (`&relayDelayOn=ezco/live/`: only its live channel's
  data), in both engines (scenarios/accept-load). Timeouts shorter than a
  slow answer were the losses under `--workers 4`: the toolbar's join
  window (now: an answer after it still opens the note live) and live
  mode's 6 s hold (now kept while a connection stands and the document
  has not come, said in the status as "waiting for the note from …", and
  dropped if another note opens: `heldFor`). `settled` asks every live
  side to be `ready`.
- A share link's peer addresses carry the transport's prefix (`ws:<key>`,
  `memory:<key>`) or another spelling of the key (`iroh:<hex endpoint
  id>;relay=…`, the key's bytes in hex), while a connection's `remote` is
  the bare base64url key: compare by `keyOfAddress` (live.ts, which
  decodes iroh's hex as iroh-web's `keyOfEndpoint` does). Compared raw, the link's host was
  dialled again on every heartbeat and the standing connection replaced
  (`live.connects` counts the connections a session was given).
- The history panel (`history-panel.ts`, `history.ts`, `history-diff.ts`)
  shows an entry on a second, read-only editor of the note's make (the
  host's `previewSetup` plus `LiveMode`, so a fence shows the text it
  holds and reads no file), put after the note's view while the view is
  hidden by `.is-history-shown` on the body host: never swap the note's
  own state for a past one (live mode would send it as an edit). Its
  rows are kept by the entry's *first* member (a run grows at its end):
  keyed by the last, every word typed live made a new row. A restore is
  told by its text (a version's `content` hash, a live text's own hash)
  equal to an earlier one's, never by a marker: nothing is written into
  a version or a change to say so.
- The history and comments panels share the side one at a time. The
  history wraps `commentMargin.togglePanel` (once per margin, marked
  `historyYields`) to go before the comments come: measured with the
  history's column still there, the comments found no room and stayed
  floating, so the history never knew to go.
- A host whose saves do not go through the version log (the plain demo)
  gives the history its log as `history: { versions }`; the panel then
  records each load and save as a version (`recordSaves`, `head`): the log
  takes a change only when it next looks, and the saves between two looks
  were one version.
- A suggester's own changes are applied on her own replica, always,
  read back from her sidecar too (sync-plugin's `integrate`: an own
  change judged `'suggestion'` goes in), and drawn against
  `LiveSession.pendingBase()` (the note without her pending changes) by
  `live/own-suggestions.ts` at every edit. Held on her side (as before
  m5), they came back after a file switch as someone else's suggestion,
  drawn as widgets she could not edit, and her next words were a second
  suggestion of the same stretch. One she withdrew or that was rejected is
  not taken back in when the others resend it (they hold it, dropped):
  `withdrawnBy`/`rejectedBy`. Her × is `.ezco-mde-suggestion-withdraw`
  (a contributor's controls' look, not their class: scenarios count a
  commenter's `.ezco-mde-suggestion-controls` as none); in a fence it is
  codeblock's (`CodeSuggestion.own`: her text tinted in the code, what she
  took out struck before it).
- A withdrawal takes every pending change of hers out (they are one
  Automerge chain) and makes the kept stretches again, one change each
  (`withdrawSuggestions`), with a `withdraw:<hashes>` change the others
  honour for the author's own. The host's grouping needs each change to
  touch the stretch of the one before: an edit of an earlier stretch of
  hers rebases her stretches (the edited one made last). A withdrawal
  change is never itself withdrawn (a replica hearing the later first
  dropped the earlier, and what it took back came back), and an own change
  judged before its withdrawal was heard is kept out when it comes to be
  applied (`integrate`). A withdrawal counts only for its withdrawer's own
  changes (`withdrawn(hash, author)`); one naming another's is refused.
  An acceptance bringing back what a rebase withdrew undoes the rebase's
  re-created stretches (`rebases`, `undoVoidedRebases`).
- Automerge's `updateBlock` replaces the marker (a new element), so text
  typed concurrently at the end of the block before can land after it
  (the twin-task race: one ticked item holding both paragraphs).
  `updateMarker` (index-map.ts) writes an attribute change into the
  marker's own `attrs` map through the document's handle
  (`Symbol.for('_am_meta')`), keeping `updateBlock` for anything else
  (block-merge.test.ts holds Automerge's behaviour).
- The note's code windows are stacking contexts (`isolation: isolate`),
  out of codeblock's `reassignZIndexes` (which numbered every `.cm-editor`
  by how many follow it), lifted to 1 while focused; a peer's caret tag
  (`.ezco-mde-presence-name`) is at 1, over them and under the active
  comment card (2). A number on the tag lost to a window with many below. It takes no pointer, so a scenario
  hit-tests it with `pointer-events` set for the reading only.
- One suggestion control per *run* (one suggester's groups with none of
  the note's own words between them): `runOf` in `suggestionsPlugin`; the
  run's other groups draw none. `pointAt` outlines anything carrying
  `data-suggestion` (a suggested window, codeblock's marks), not only
  `.ezco-mde-suggestion-ins/del`.
- A share covers what its metadata and its coverage records name
  (`covered`, the vault): never decide from a note's text what a share
  holds. A share grows only by the owner's explicit acts, which
  `live/coverage.ts` reports (live or not): typed or pasted from outside
  by this person, or ✓ here (`ACCEPTED_HERE`). An undo or redo
  (`history$`), a history-panel restore or a tool's edit (`ezco-edit`), a
  load, a peer's change (`PEER_CHANGE`) or an internal paste of others'
  text only taints. A new route that changes the note must say which.
- A joiner's links resolve in the share's files (`ShareStorage.heldLinks`,
  asked by `wikilink.resolveTarget`), not the joiner's vault; a view
  showing a missing target listens to `onResolutionsChanged`.
- Two live sessions on one editor (a bridge, m5): each plugin has its own
  key, and a session's `track` skips only its own key's transactions, so
  the other's peer changes are this replica's edits to it. A meta check
  for "a peer's change" reads `PEER_CHANGE`, not `liveSessionKey`.
  Registering a plugin re-attaches every session: `attach` does nothing
  once `ready`.
- Scenarios across two shares settle on the notes' text, not `settled`:
  the two documents' change counts differ.
- The side list of tabs (`workspace/side-tabs.ts`) is one element per
  pane, moved into the shown tab's rail at each switch (every tab has an
  editor and a rail of its own): a scroller taken out of the page forgets
  its scroll, so `moveTo` puts it back, and a tab closing takes its body
  out, so the workspace takes the list out first (`side.leave`). While a
  new tab's editor mounts, the list stays in the rail of the tab before,
  which is `visibility: hidden` by then: the section is `visibility:
  visible`, or it would blink at every new tab. The workspace keeps the
  wish (`placement`) itself: a new tab's copy of the settings says the
  default until its files are read. A pane's first view can be made
  before its list is (`pane.editor` asked while the list is built), so
  the strip looks the pane's list up at each draw, never once.
- While the list is in effect the gutter (the note's column in an editor
  without one) and the row's `::after` have `margin-inline-start: auto`:
  the two share the spare room the row's centring shared, so the rail is
  at the pane's start edge and the note where it was. Take one away and
  the other takes all of it (the note moves). The first is not on the
  rail: a tab that is not shown has no list in its rail, which may then
  draw nothing, and its note must still stand where it will when shown.
  The bar's start slot is as wide as the panel then and takes no pointer
  (its button does): a host's title bar is moved by a press on the head.
  The outline's `keepInView` takes the pinned list's height off the
  rail's view. A pointer's drag of a row is tested with
  `commands.pointerHold(points)` and `pointerRelease()`
  (vitest.config.ts): the button left down, for a key or a look mid-drag.
- A window opens with its tabs where they were left only if the host
  gives its own copy of the choice (`createWorkspace({ tabsPlacement })`,
  kept from the `tabs` event): `layout.tabs` is read some 450ms after the
  first frame. eznote's browser suite runs a pre-bundled editor: `rm -rf
  node_modules/.vite` there after `pnpm build` here, or it tests the
  editor as it was.
- The composer's button (`.ezco-mde-comment-send`) draws its disc by
  `background-clip: content-box` in a 24px box: set `background-color`
  in its states, never the `background` shorthand, which resets the clip
  (the disc grew to 24px on hover). It is `position: absolute` in each
  composer; what keeps text from under it is `p:last-child::after` in
  the composer's text: a word joiner (U+2060) in an inline box with 28px
  of padding at its *end* (at its start Firefox breaks the line at the
  box's edge), so the room cannot be broken from the last word and the
  word comes down with it (an inline-block wrapped alone and left the
  button a line to itself). None for an empty last paragraph (its
  trailing `<br>` would put the room on a second line). A test that asks where a composer's text is measures its
  lines (`linesOf`, text node by text node), not the input's box, which
  now runs under the button.
