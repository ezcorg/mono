# Build brief: eznote's panes, from mission 9's proposals

For a builder, next mission, if the maintainer says "build it". It turns
the picks of `designs-9/index.html` into items in the order to build
them. Each item gives:

- the files it touches;
- the rules a test can measure;
- the tests to write first, and the suite each goes in;
- what must not regress;
- the shots to take before and after;
- the hours.

Mission 9 changed no product code. Everything here is to be built.

The evidence is on the page:

- **0.1–0.2:** the override in the real app, measured.
- **0.3:** the spec.
- **0.4 and 0.6:** the prototypes, with their walks.
- **0.5:** what CSS cannot do.
- **Section 4:** costs.

The values are in `designs-9/system/override.css`, which is the system
as CSS and the starting point for item 1.1.

## Rules for every item

- **Tests first.** Write the test, see it fail on today's code, then
  build. Browser suites run in headless Chromium from
  `src/typescript/markdown-editor`:
  `./node_modules/.bin/vitest run <file>`.
  eznote's suite is
  `cd src/apps/eznote && ../../typescript/markdown-editor/node_modules/.bin/vitest run --config vitest.browser.config.ts`.
- **Must not regress.** The tests that hold these rules stay green;
  run them on every item:
  - **Mission 8, C1:** the shown first tab is whole and painted.
    `pane-bar.test.ts`, "The shown first tab".
  - **C2:** the title row's centre line: the tab names and the toggle
    on one line. `pane-bar.test.ts`, "The demo's title bar".
  - **C3:** the nested-list conversions are in the selection menu.
    `block-actions.test.ts`, the "(m8 C3…)" describe.
  - **C4:** no panel draws a heading. `visible.test.ts`, "no panel
    draws a heading".
  - **C5:** the tree's rows are the menus' rows. `file-tree.test.ts`,
    "The file tree's look": update its height to 28px, do not delete
    it.
  - **C6:** the strip's three stages (natural width, shrink to a floor,
    scroll with faded ends, "+" never over a tab).
    `pane-bar.test.ts`, "The pane bar with little room" and "A tab at
    its floor".
  - **D2:** eznote's single title row. `title-row.browser.tsx`, "is
    the top panes' heads".
  - **Mission 9, E:** the `bare` row draws no window control, and the
    toggle keeps a gap of 4px or more under and over it.
    `title-row.browser.tsx`, "draws no window control in `bare`" and
    "leaves a gap … under and over the theme toggle".
  - **m5:** the note's column does not move. `nav-layout.test.ts`,
    "The note column".
- **Shots.** Take each item's "before" shots from the untouched tree
  first, then the "after" shots. Use the same capture as the page:
  `docs/agent-2026-11-13/designs-9/capture/capture.mjs <scene>`, with
  the demo on port 5191.
  - Shoot light and dark, at 1440, 700 and 480.
  - Name each `<item>-<scene>-{before,after}[-dark][-700|-480].png`.
  - Read each shot before calling the item done.
- **Contrast.** WCAG 2. Text needs 4.5:1. A ring or bar needs 3:1.
  Measure it with the capture's `contrast()` (`capture/measure.mjs`),
  laying any alpha colour over its background first.

---

## Pick 1: the system (about 8 h)

### 1.1 The tokens and the rows (2 h)

**Files.** `src/typescript/markdown-editor/src/lib/editor/styles.ts`.
Its light block has to set the tokens on `:root` *and* on `.ezco-mde`:
a token set only on the root loses there (the override measured 32px
rows in light against 28px in dark).

**The new tokens** (values on page 0.3):

- `--ezco-mde-ink-muted`
- `--ezco-mde-accent-ink`
- `--ezco-mde-accent-strong`
- `--ezco-mde-row-current-bg`: dark `#24405e`
- `--ezco-mde-row-current-bar`
- `--ezco-mde-rail-bg`
- `--ezco-mde-focus-color`
- `--ezco-mde-focus-ring`
- `--ezco-mde-row-height`: 28px
- `--ezco-mde-row-line`: 18px
- `--ezco-mde-motion`

**Existing tokens whose values change:**

- `--ezco-mde-row-pad-y`: 5px
- `--ezco-mde-row-pad-x`: 8px
- `--ezco-mde-context-menu-item-color-muted`: becomes the muted ink
- `--ezco-mde-link-color`: light `#1a6fbf`

**Rules:**

- Every row in the outline, the tree, the links and every menu is
  28px tall (bounding box), in both themes.
- Every text colour in those panes is 4.5:1 or more on what it is
  drawn on, in both themes.
- No panel row uses the note's face or the mono face.
- The rail adds no padding of its own: the note's first line stays at
  352px at 1440 when the rail is shown. The override's 4px padding
  moved it to 356px.

**Tests first:**

- In `visible.test.ts`, one new case, "every panel row is 28px and
  4.5:1": open the outline, tree, links, a block menu and the
  selection menu; read the rows' boxes and computed colours; both
  themes.
- Update the 31px expectation in `file-tree.test.ts`, "draws its rows
  as the menus' rows".

**Shots:** outline, files, links, the block menu, the selection menu.

### 1.2 One current mark, one focus ring, disabled (1.5 h)

**Files:** `styles.ts` (the rules in `override.css` §3).

**Rules:**

- **Current:** a tint and a 3px bar.
  - The bar is 3:1 or more on its tint (4.43:1 light, 3.72:1 dark).
  - The current row's background differs from the hover fill.
- **Focus:** a 2px ring.
  - It is 3:1 or more on the note, the rail and the current tint.
  - On a current row the tint stays under the ring.
- **Disabled:** faded to 40% with no hover, so it never looks like a
  secondary row.
- **Links** keep the link colour (5.16:1). A link to a note not
  written is dotted, never faded.

**Tests first:**

- `file-tree.test.ts`, "marks the open file's row": the tint and bar
  replace the accent fill. Assert the bar's colour ratio on the tint.
- `sidebar.test.ts`: a new case for the current row's tint and bar.

### 1.3 Menus: the pointer's row and the keyboard's apart (1 h; the rest is 3.3)

**Files.** `src/lib/editor/ui/context-menu.ts`: a hover class on
mouse movement, with no focus moved by the pointer. CSS cannot do
this: Chromium keeps a pointed-at row `:focus-visible` (page 0.3,
"menuhover").

**Rules:**

- The pointer's row has the faint fill.
- The keyboard's row (the one Enter acts on) has the strong accent
  under white.
- Both can show at once.

**Test first:** `ui/context-menu.test.ts`, "pointing marks a row and
moves no focus": hover row 3, press ↓, and assert two distinct rows
(`.is-hover`, `:focus`).

### 1.4 The rail's surface and its controls (1 h)

**Files:** `styles.ts` (`.ezco-mde-rail`, `.ezco-mde-files-add`,
`.ezco-mde-rail-toggle`).

**Rules:**

- The rail's surface (`--ezco-mde-rail-bg`) runs from the window's
  start edge to the gutter, over the pane's whole height.
- The tree's "+" and the fold chevron overlap no row's name.

**Test first:** `rail.test.ts`: the "+" and the chevron's rects
intersect no row label.

### 1.5 The palette's rows (1.5 h)

**Files.** `src/typescript/codeblock` (`ToolbarCore` styles for result
rows, which code windows share): the editor's palette opts in to the
chrome's face at 28px. Code windows keep mono.

**Rules:**

- The palette's rows are 28px, in the chrome's face.
- The chosen row is white on `--ezco-mde-accent-strong`, 4.5:1 or
  more.

**Tests first:** `palette.test.ts`: the rows' height and face. A
codeblock test that a code window's search rows stay mono.

### 1.6 Ship Inter (0.5 h)

**Files:** `src/typescript/markdown-editor/fonts/` (the variable file,
OFL), `fonts/source-serif-4.css` or a sibling, and eznote's import.

**Rule:** a row's computed font resolves to Inter (check with
`document.fonts`).

**Open question.** Ship Inter, or name `system-ui` first? The page's
shots are all in the fallback.

### 1.7 Left over from the checks (about 1 h, or carry it)

This is check 7: the comments' room must not move the note's column.

**Files:** `comment-margin.ts` and the row's balance in `styles.ts`.

**Rule:** the note's first line keeps its left edge, within 0.5px,
with comments open or closed.

**Test first:** `nav-layout.test.ts`, "The note column": add "with
the comments panel open".

---

## Pick 2: pane bar A, names not paths (about 4 h)

### 2.1 Names, not paths (1.5 h)

**Files:**

- `src/lib/workspace/tabs.ts`: the label is the note's base name
  without the extension.
- codeblock's `panels/tab-strip.ts`: the pane head opts in to the
  chrome's face. Code fences keep paths and mono.
- `styles.ts`: the pane head's rules.

**Rules:**

- A tab shows the name only.
- Two tabs with one name show the shortest end of their folders that
  tells them apart (`journal/2025` and `journal/2026` read "2025 /
  Plan" and "2026 / Plan").
- The folder gives way before the name.
- No note glyph; non-notes keep their type glyph.
- The × shows on the shown tab, on hover and on focus.
- The focused pane's shown tab carries a 2px accent line, and only it.
- Every tab is 28px.

**Tests first.** In `pane-bar.test.ts`, new cases:

- "labels are base names"
- "twins show the shortest folder end"
- "the focus line is on the focused pane's shown tab only, and moves
  with the focus"
- "a tab's × is hidden at rest"

### 2.2 The floor and the fold (1.5 h)

**Files:** `tab-strip.ts` (the floor as a tab's minimum width) and
`workspace.ts` (the count and its list, on the context menu's rows).

**Rules:**

- A tab's floor is eight characters of its name, set as its minimum
  width so the name cannot shrink past it.
- When a pane's tabs at their floors do not fit, the other tabs fold
  into a count, "N more ▾".
- Enter, Space or ↓ opens the count's list. In the list:
  - ↑/↓ move;
  - Enter shows a tab;
  - Escape or Tab closes it and goes back to the count.
- The list scrolls past 60% of the window's height. With 46 tabs it
  measured 540px.
- At 480, with two panes, the folded shown tab ends in an ellipsis
  beside its count, never under it.

**Tests first.** In `pane-bar.test.ts`, "The pane bar with little
room": add the fold at 1440 (six tabs in a 720px pane), 700 and 480;
"no two boxes intersect" stays. Replace "A tab at its floor shows four
characters" with eight, once the open question below is answered.

**Open question.** Mission 8's C6 and H8 set the floor at four
characters plus the ellipsis. The prototype showed names unreadable
there ("I…", "A…"). Should eight replace four?

### 2.3 The strip's keys (1 h)

**Files:** `workspace.ts`.

**Rules:**

- **Focus order:** a pane's head, then its note, then the next pane's
  head.
- **The strip:** one Tab stop.
  - ←/→ move between visible tabs; Home and End go to the ends.
  - Enter or Space shows the tab; Delete closes it.
  - Escape goes to the note.
- **The pointer:** a click on a tab keeps the focus on that tab.
- **Making tabs:** "+" and the list's "+ New tab" make a tab.
- **Closing:** closing a pane's last tab puts the focus in its note.
- **The body:** no step leaves the focus there.

**Test first.** `pane-bar.test.ts`, "the strip's keys": the
prototype's walk (page 0.4, 12 steps and 5 folded) as assertions on
`document.activeElement` after each key.

**Must not regress.** C1, C2, C6, D2 and E, as listed under "Rules
for every item".

**Shots:** `tabs8` and `panebar`, at 1440, 700 and 480, both themes;
eznote's row in `bare` (`title-row.browser.tsx` frames).

---

## Pick 3: the rail, outline A over tree A, no switcher (about 6 h)

### 3.1 The tree (2 h)

**Files.** `extensions/file-tree.ts`.

**Rules:**

- **Names:** a note's name has no ".md". No note glyph; other files
  keep a muted type glyph and their extension as meta.
- **The vault's own folders:** filtered before the rows are made.
  CSS hiding leaves the keys counting the hidden rows: Home landed
  after them.
- **Rows:** 28px.
- **The keys (the ARIA tree pattern):**
  - ↑/↓, Home and End move.
  - → opens a folder or goes into it.
  - ← closes a folder or goes to its parent.
  - Enter opens a note.
  - Escape goes to the note.
- **Type-ahead:** letters typed within 500ms find the next row whose
  name starts with them.
- **Long names:** a long name ends in an ellipsis at rest, and shows
  whole while the keyboard is on it.

**Tests first.** In `file-tree.test.ts`:

- "no row for the vault's comments folder"
- "← on a file goes to its folder"
- "type-ahead"
- "a long name shown whole on focus"

Run them with 40+ files: the page's vault, `capture/vault.mjs`.

### 3.2 The outline (2.5 h)

**Files.** `extensions/sidebar.ts`.

**Rules:**

- **The title heading:** the note's title (its first H1, which the
  tab names) is left out. Every other heading is listed, other H1s
  included.
- **Indent:** three steps of 12px; deeper levels get a dot.
- **The current row:** the last heading above the pane's reading
  line. It follows the scroll of the nearest scrolling ancestor (the
  workspace's `.ezco-mde-pane-body`), not the window. Today's mark was
  wrong in eznote's layout (page 1.3).
- **The keys:** one Tab stop; ↑/↓, Home and End move; Enter goes to
  the heading; Escape goes to the note.
- **The pointer:** a click keeps the focus on the row.
- **Which note:** after another note opens, the outline is that
  note's.

**Tests first.** In `sidebar.test.ts`:

- "the current row after a wheel scroll in a workspace pane"
- "one Tab stop, ↓ moves"
- "a second H1 is listed, the title is not"

`visible.test.ts`'s heading case stays.

### 3.3 Two lists in one rail (1 h)

**Files:** `extensions/rail.ts` and `styles.ts`.

**Rules:**

- The outline and the tree scroll on their own: End in one does not
  move the other.
- A 12px gap and a hairline divide them.
- **Widths:**
  - Under 720px the outline goes (the existing container rule) and
    the tree stays if it was asked for.
  - Under 600px the tree lies over the note's start, with a shadow,
    instead of leaving the note 204px.
- **Tab order:** Tab from the outline lands on the tree's open note.
  Two stops in all.

**Tests first:** in `rail.test.ts`, "two lists scroll apart" and "two
Tab stops". In `nav-layout.test.ts`: the note's column does not move.

**Shots:** outline and files, together, at 1440, 700 and 480, both
themes, with 40 files.

**Open question.** "The overview" (the maintainer's word) names no
pane. It was read as the vault seen whole (page 2.8). It does not block
the rail, but it blocks the overview's item.

---

## Then, shorter

### Comments A (about 6.5 h)

**Files:**

- `extensions/comment-margin.ts`:
  - **Cards:** a byline (no disc, no "@"), a fold button, reactions
    as buttons at rest, the quote only when the card has moved or its
    words are gone.
  - **Placement:** an orphan card goes last; under 600px each card
    goes in the flow.
  - **Keys:** the column's roving tabindex and its keys.
- `extensions/comment-render.ts`: "Show N earlier replies".
- `extensions/comments.ts`: R and Ctrl Enter as settings.

**Rules (the walk on page 0.6, 30 steps):**

- The comments list is one Tab stop.
- ↑/↓ move between threads in the order they stand.
- Enter opens a thread; R replies; Ctrl Enter sends.
- Escape goes out one level each time and ends in the note.
- A click on a highlighted passage opens its thread with the focus on
  it.
- No two cards overlap.
- The empty state is one line.

**Tests:** in `comment-margin.test.ts`, the walk as a test, inside "A
column of comments".

### Links B (about 4.5 h)

**Files:**

- `extensions/links-panel.ts`: the summary as a button with
  `aria-expanded`; a listbox with a roving tabindex; the self-link
  row; the not-written rows.
- The vault's link index: the sentence that holds each backlink.
- A filter for comment documents.

**Rules (the walk, 19 + 5 steps):**

- The summary is one Tab stop: Enter or Space opens it, ↓ goes in, ↑
  on the first row comes back, Escape steps back.
- A link to a note not written has a dashed ring, a dotted underline
  and "not written", never faded.
- No backlink row comes from `comments/`.
- 40 rows scroll; none is one line.

**Tests:** `links-panel.test.ts`, "Links panel".

### The selection and block menus (about 8 h)

**Files:**

- `ui/context-menu.ts` (as item 1.3, plus): no row chosen when opened
  by the pointer, the first row when opened by keys; submenus (→ or
  Enter opens, ← or Escape goes back, a 300ms pointer pause opens); a
  disabled row says why.
- `extensions/selection-menu.ts`: the bar as a horizontal menubar
  (←/→), placed above the selection, its submenu beside it.
- `extensions/block-actions.ts`:
  - **Grouping:** three "Turn into" rows with submenus.
  - **Delete:** last, red, with its key.
  - **Placement:** beside the block, or under 600px under it.

**Rules (the walk, 31 steps, both marks logged):**

- **Opened by the pointer:** nothing is chosen.
- **Opened by Ctrl / or Shift+F10:** the first row is chosen.
- **Two marks:** the pointer's mark and the keyboard's mark can show
  at once.
- **Nothing covers the selection:** neither the bar's nor any
  submenu's rect intersects it.
- **Closing:** Escape or Tab closes and keeps the selection.
- **A drag-opened bar:** leaves the focus in the note.

**Tests:** in `block-actions.test.ts` and `selection-menu.test.ts`.
Mission 8's C3/H1 conversions stay offered.

### History A (6 h, not prototyped further here)

**Files:** `extensions/history-panel.ts`.

**Rules:**

- Rows, not cards.
- The words without Markdown's syntax.
- The day on a day's first row.
- A banner over the shown version.
- No invented entry when empty.

**Tests:** `history.test.ts`. The risk is the summaries: the diff is
of the source text.

---

## Hours

| item | hours |
|---|---|
| Pick 1, the system | 8 |
| Pick 2, pane bar A | 4 |
| Pick 3, the rail | 6 |
| **The first three** | **18** |
| Comments A | 6.5 |
| Links B | 4.5 |
| The menus | 8 |
| History A | 6 |
| **All of the above** | **43** |

Builder-hours as missions 6 to 8 went: a redesign of one panel the
size of mission 8's C5 took about 1 h with its tests.

## Open questions (the maintainer's)

1. **"The overview":** what is it? It blocks only the overview's item
   (page 2.8).
2. **Question 19:** should dialogs lose their titles, as panels did in
   C4? The share dialog keeps "What" and "Who may" until answered.
3. **The tab floor:** do eight characters replace mission 8's four
   (C6, H8)? This blocks item 2.2's test change.
4. **Inter:** ship it, or name `system-ui`? This blocks item 1.6.
5. **The rail switcher:** later or never? The first three are built
   without it; links A waits for it.
