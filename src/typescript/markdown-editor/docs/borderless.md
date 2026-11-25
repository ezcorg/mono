# The borderless design

The chrome is drawn in one of two designs, chosen by the setting
`appearance.borders` ([settings.md](settings.md)):

- **`lines`** (the default): the window's parts are told apart by
  hairlines. It is the look the editor has always had, unchanged.
- **`none`**: by surface steps, space and shadow. A line is drawn only
  where nothing else can do the job, and every one that is kept is
  listed here with its reason.

The host applies the choice as `data-borders="none"` on the element that
carries its `data-theme` (`applyBorders`, `followBorders` in
`ui/borders.ts`). The tokens are at the head of
`src/lib/editor/styles.ts`; `borderless.test.ts` holds what this note
says.

## What is taken from other apps

- **Things 3.** Two surfaces and no line between them: a cool grey
  sidebar a few L\* under a white list. A selected row is a rounded
  fill inset from the panel's edge, a hovered row a fainter fill of the
  same shape. Popovers are white with a wide soft shadow and no stroke.
  The only hairlines left separate the writer's own groups. Taken: the
  size of the step, the row shapes, the unstroked popover.
- **Linear.** The app's shell is one step under the content, and fields
  are filled tints that take a ring when focused. In dark, a menu is
  the lightest thing on screen and its shadow only anchors it. Taken:
  filled fields with a focus ring; in dark, overlays lighter than
  everything under them.
- **macOS (Notes, Finder, System Settings).** The sidebar-to-content
  step is about 3.5 L\* in light and 5 in dark; grouped controls sit in
  a tinted rounded card. Taken: the floors for the steps, and one tint
  for every card (it is the code tint the palette already had).
- **Arc and Raycast.** Sections are separated by space and a label,
  never by a rule; a list's groups by a gap. Taken: a menu's separator
  becomes its own 9px of space.

Where they do keep a line, so does this: content the writer made (a
table's grid, a typed rule), and marks of state (the row or card that
is current).

## The tokens

A component never asks which design it is in. It reads a token that
says what kind of edge or surface it has, and is the same rule in both
designs. The switch (`[data-borders="none"]`) declares custom properties
and nothing else.

### Separators

A border's box never goes: in `none` its colour is `transparent`, so
nothing moves.

| token | the edge of | `lines` | `none` |
|---|---|---|---|
| `--ezco-mde-line` | a region: a bar, a panel, a pane | hairline | transparent |
| `--ezco-mde-line-section` | a section of one panel, and a side panel's inner edge | soft hairline | transparent |
| `--ezco-mde-line-card` | a card, a frame, a code window | hairline | transparent |
| `--ezco-mde-line-frame` | a thing set into the note's flow (an embedded note, a player, a PDF, a composer's well) | soft hairline | transparent |
| `--ezco-mde-line-overlay` | a menu, a popover, a dialog, a tooltip | hairline | transparent |
| `--ezco-mde-line-field` | an input, a bordered button, a chip | hairline | transparent |
| `--ezco-mde-line-field-hover` | the same, pointed at | a stronger hairline | transparent |
| `--ezco-mde-line-row` | a row or a group inside one surface | hairline | transparent |
| `--ezco-mde-line-strong` | the few lines both designs keep | hairline | hairline |

The hairline is `--ezco-mde-context-menu-border` (`rgba(0,0,0,0.12)`
light, `rgba(245,245,245,0.16)` dark); the soft one is
`--ezco-mde-divider` (the same in light, `rgba(255,255,255,0.14)` in
dark). `lines` always drew in both, so both are kept: unifying them
would have changed today's look by a shade. `--ezco-mde-divider` is
also still what content draws in (a table's grid).

### Surfaces

Three steps beside the note's ground (`--ezco-mde-bg`).

| token | what stands on it | `lines` | `none`, light | `none`, dark |
|---|---|---|---|---|
| `--ezco-mde-bg` | the note | `#ffffff` / `#1e1e1e` | the same | the same |
| `--ezco-mde-surface-sunken` | bars and side panels | the note's ground | `#f2f2f5` | `#141415` |
| `--ezco-mde-surface-raised` | cards, code windows, frames | `#ffffff` / `#252525` | `#f1f1f1` | `#313133` |
| `--ezco-mde-surface-overlay` | menus, popovers, dialogs | `#ffffff` / `#252525` | `#ffffff` | `#3e3e41` |
| `--ezco-mde-surface-field` | a field or quiet button | as the card it is in | ink at 5.5% | white at 8% |

In light, raised is `--ezco-mde-code-bg`, the tint inline code already
had, so cards, code windows and inline code are one tint. In dark it
was too (`#2c2c2c`, 6.7 L\* over the ground): over the floor, but a
code window was "hard to see on an ordinary display" (the operator's
first look), so dark's raised is a step higher and the overlay with
it. A field is ink over whatever it stands on, so it steps from a bar
as it does from the note or a card; it is not a fourth surface.

Aliases, each one of the three steps (or the fill) in `none` and what
its component drew before in `lines`:

| alias | what | `lines` | `none` |
|---|---|---|---|
| `--ezco-mde-surface-field-clear` | a field or button that was only its hairline | clear | the fill |
| `--ezco-mde-surface-inset` | an embedded note, a player's card | ink at 3.5% | raised |
| `--ezco-mde-surface-sheet` | the doodle's sheet | the note's ground, inside a hairline | raised (the tint is the frame) |
| `--ezco-mde-surface-group` | a card that groups controls (the settings page's) | ink at 3%, inside a hairline | raised |
| `--ezco-mde-surface-tab` | a tab at rest in a bar | a faint tint inside its hairline | the bar itself: a label |
| `--ezco-mde-surface-tab-shown` | the shown tab | the note's ground | the note's white (light); raised (dark) |
| `--ezco-mde-surface-tab-hover` | a tab pointed at | a stronger tint | a faint fill, never stronger than the shown tab |
| `--ezco-mde-surface-panel` | the side panel with the tabs in the bar | none (it is part of the page) | sunken |

Three tokens are set only in `none`: `--ezco-mde-surface-code`,
`--ezco-mde-surface-dropdown`, `--ezco-mde-line-code`. In `lines` a code
window's ground, a tab's list and the list's rule belong to codeblock's
own theme, and stand wherever these are not given.

### Elevation

| token | lifts | `lines` | `none`, light | `none`, dark |
|---|---|---|---|---|
| `--ezco-mde-elevation-overlay` | a menu, a popover, a dialog, the drawer | `--ezco-mde-chrome-shadow` | `0 14px 36px` at 16%, `0 3px 10px` at 10%, `0 0 3px` at 10% | `0 12px 32px` at 50%, `0 2px 8px` at 40% |
| `--ezco-mde-elevation-card` | a card on the note | `--ezco-mde-bubble-shadow` | none | none |
| `--ezco-mde-elevation-control` | a control's raised part (the chosen segment) | a 1px hairline ring | a soft 1px shadow | the same |
| `--ezco-mde-elevation-inset` | an embedded note's inner shade | a soft inner shadow | none | none |
| `--ezco-mde-elevation-tab` | the shown tab off its bar | none (its hairline does) | a soft 1px shadow | the same |

In light an overlay is the ground's own white: its shadow alone carries
it, so the shadow is stronger than `lines`' and reaches a little above
the box. In dark a black shadow on a dark page shows little, so the
overlay is the lightest surface on screen and the shadow only anchors
it. A card is a tint on the note, not a sheet over it: no shadow.

### Space and radius

Radii are the ones the chrome had: 4px a row, 6px a field, a tab or a
menu, 8px a card, a code window or a popover, 10px a settings card. No
radius changes between the designs, and nothing moves:
`borderless.test.ts` measures the bar, a tab, the note's column, a code
window, a table, a menu and its rows, both panes of a split and a
settings card and row, and finds them the same boxes.

One thing is drawn wider, and moves nothing: **a split's seam**.
`--ezco-mde-gap-region` is 1px in `lines` (a hairline,
`--ezco-mde-gap-fill`) and 7px in `none`, where it is a groove of the
bars' surface drawn over the two panes' edges inside the handle's 9px.
Two notes side by side on the same ground need something between them,
and the groove makes them two sheets on one shell; the panes keep their
sizes.

One thing moves: **the side panel is docked.** With the tabs in the
bar, `lines` draws the side panel as part of the page: the outline
beside the note's column, on the note's ground, with no edge (at 1400px
its rows start 63px in from the window's edge). Without lines nothing
tells it from the note. In `none` it is always what it already is with
the tabs' list in it: a column of the bars' surface at the pane's start
edge, from under the bar to the pane's foot, its rows ending 8px short
of the column's edge. Four tokens say so (`--ezco-mde-panel-dock`: the
two margins that put the panel at the edge, `0px` or `auto`;
`--ezco-mde-panel-height`; `--ezco-mde-surface-panel`;
`--ezco-mde-panel-inset`), and the same rules read them in both
designs. **The note's column does not move**: the row's spare room goes
between the panel and the note instead of before the panel, as the side
list's layout already did.

Considered and not built: **a gap round a floating side panel, or the
note as a rounded sheet** inset in the shell (Arc's and Linear's way).
It would move the note and every box both hosts measure (the title
row's insets, the side list's column, the centre lines mission 11's
item A just set). The shell is told from the sheet by its step alone.
It is the obvious next thing to ask for if the step reads as too
little.

## How the window is composed in `none`

- **One shell, one sheet.** The title row and tab bar and the side
  panel's column are the sunken surface, joined with no seam; the note
  is the brightest thing in light and the calm middle in dark. The
  side panel is a docked column whether it holds the tabs' list or only
  the outline and the files (above, "the side panel is docked").
- **Tabs.** The shown tab is a pill of the note's white with a soft
  shadow (in dark, a step over the note's ground, which is too near the
  bar's to be the strongest thing in it); the others are labels on the
  bar, and one pointed at takes a faint fill.
- **The side list and the files.** The shown tab is the accent's solid
  fill, a row pointed at the hover tint, the outline's current heading
  a faint tint with its 2px bar: as in `lines`. Sections are separated
  by their own space.
- **Cards** (a code window, the doodle's frame, a comment's bubble, a
  link's card, a settings card) are the raised tint with no shadow;
  **fields** are fills that take a ring when focused.
- **Menus, popovers, dialogs, the drawer** are overlays: shadow in
  light, the lightest surface in dark. A menu's groups are 9px apart.
- **A split** is two sheets with a groove between them.
- **eznote's four title-bar modes.** The row is the shell's surface in
  all four. In `client` and `plain` it meets the compositor's or GTK's
  frame as it did; in `bare` (a tiled desktop) the window has no frame
  at all, and its top edge is then the shell's tint against the
  desktop's gap while its sides are the note's ground. Nothing is drawn
  to stand in for a frame.

## The steps, in numbers

CIELAB lightness (L\*) of each surface, the difference between the pairs
that meet in the app, and the pair's WCAG contrast ratio. The floors,
checked in the browser from the computed colours: **3.0 L\* in light,
4.0 in dark** (dark steps are crushed on ordinary panels).

| | light L\* | dark L\* |
|---|---:|---:|
| the note's ground | 100.0 | 11.3 |
| sunken | 95.6 | 6.4 |
| raised | 95.1 | 20.4 |
| overlay | 100.0 | 26.3 |

| pair that meets | light ΔL\* (ratio) | dark ΔL\* (ratio) |
|---|---:|---:|
| a bar or side panel against the note | 4.4 (1.12) | 4.9 (1.10) |
| a card or code window on the note | 4.9 (1.13) | 9.1 (1.28) |
| a field on the note | 4.9 (1.13) | 8.6 (1.26) |
| a field in a bar | 4.7 (1.13) | 9.2 (1.23) |
| a field in a card | 4.6 (1.13) | 7.4 (1.28) |
| a field in a menu | 4.9 (1.13) | 6.7 (1.27) |
| a hovered row in a side panel | 5.1 (1.14) | 11.0 (1.29) |
| a hovered row in a menu | 5.3 (1.14) | 7.9 (1.33) |
| a menu over the note | 0 (shadow) | 15.0 (1.56) |
| a menu over a card or code | 4.9 (1.13) | 5.9 (1.22) |
| a menu over a bar | 4.4 (1.12) | 20.0 (1.73) |
| the shown tab in its bar | 4.4 (1.12) | 14.0 (1.42) |
| a tab pointed at, in its bar | 4.7 (1.13) | 5.2 (1.11) |
| the shown tab beside a tab pointed at | 9.1 (1.26) | 8.8 (1.27) |

Raised and sunken are 0.4 L\* apart in light and are never put side by
side: what stands in a bar or a side panel is a field (the fill), a row
(the hover tint) or the note's own white (the shown tab). The bar was
first `#f5f5f7` (3.4 L\* under the note, macOS's own step); with a
white pill on it for the shown tab it has to be clearly a surface of
its own, and is `#f2f2f5`.

Text: the ink is 14.9:1 or better on every surface in light and 8.4:1
or better in dark; muted ink is 3.9:1 or better in light (4.0 on white,
today's value) and 4.2:1 or better in dark. A selected row (the
accent's fill) is 32 L\* from a hovered row in light and 46 in dark.

## The census

`docs/agent-2026-11-13/shots-11/B-census.mjs` opens every scene of the
capture script in each design and theme and counts the elements that
draw a visible line (a border side with a colour that shows, an
outline, a blur-less box-shadow used as a line, an `<hr>`, a separator
a pixel thick), by component. What counts as a line, and the kept list,
is `scripts/visible-lines.mjs`, which the browser suite uses too: a
component added later with a hard-coded border fails
`borderless.test.ts`.

<!-- census:begin -->
Elements that draw a line, summed over the capture's 26 scenes and
every state each is shot in, both themes (as counted on 2026-11-25:
`node B-census.mjs --base …` prints this table and exits 1 on a line
`none` draws that the kept list does not name):

**1,604 in `lines`, 669 in `none`.** Of the 669 kept: 374 are the
writer's content (a table's rows, typed dividers, a callout's and a
quote's rule), 256 are the doodle's controls (a swatch's edge and the
chosen one's ring, the chosen tool's ring), 25 are marks of state (the
block mark, the outline's current heading, the version shown), 12 are
focus rings and fields being written in, 2 are the code's caret. No
region, card, menu, field or bar draws one.

| component | line | `lines` | `none` | kept in `none` because |
|---|---|---:|---:|---|
| `.ezco-mde-body tr` | border | 186 | 186 | a table’s grid is the writer’s content |
| `.ezco-mde-doodle-ink::before` | ring | 186 | 186 | a colour swatch’s edge (a white ink must show) and the chosen swatch’s ring |
| `.cm-toolbar-input-container` | border | 150 | 0 |  |
| `.ezco-mde-doodle-separator` | rule | 124 | 0 |  |
| `.ezco-mde-keycap` | border | 110 | 0 |  |
| `.ezco-mde-pane-head` | border | 88 | 0 |  |
| `.cm-toolbar-tab` | border | 82 | 0 |  |
| `.ezco-mde-body hr` | border | 62 | 62 | a divider the writer typed (`---`) |
| `.ezco-mde-body hr` | rule | 62 | 62 | a divider the writer typed (`---`) |
| `.ezco-mde-callout` | border | 62 | 62 | a callout’s rule is content: its colour says its kind |
| `.ezco-mde-doodle-width` | ring | 62 | 62 | the chosen tool’s ring in the doodle’s row |
| `.cm-scroller` | border | 62 | 0 |  |
| `.ezco-mde-doodle` | border | 62 | 0 |  |
| `.ezco-mde-doodle-sheet` | border | 62 | 0 |  |
| `.ezco-mde-settings-row::before` | rule | 48 | 0 |  |
| `.ezco-mde-settings-card` | border | 20 | 0 |  |
| `.ezco-mde-block-action-btn` | border | 16 | 17 | the block mark in the margin: the 2px bar says which block the menu is for |
| `.ezco-mde-context-menu-separator` | rule | 12 | 0 |  |
| `.ezco-mde-context-menu` | border | 10 | 0 |  |
| `.ezco-mde-segment` | ring | 10 | 0 |  |
| `.ezco-mde-nav` | border | 8 | 0 |  |
| `.ezco-mde-settings-side` | border | 8 | 0 |  |
| `.ezco-mde-switch::after` | ring | 8 | 0 |  |
| `.ezco-mde-sidebar-link` | ring | 6 | 6 | the outline’s current heading: a 2px accent bar beside a faint tint (the side list keeps the one solid fill) |
| `.cm-search-results` | border | 6 | 0 |  |
| `.ezco-mde-bar-search-key` | border | 6 | 0 |  |
| `.ezco-mde-comment-card` | border | 6 | 0 |  |
| `.ezco-mde-side-tabs::after` | rule | 6 | 0 |  |
| `.ezco-mde-doodle-brush-button` | ring | 4 | 4 | the chosen tool’s ring in the doodle’s row |
| `.ezco-mde-doodle-pad` | border | 4 | 4 | the empty tip pad’s dashed edge says “draw here” |
| `.ezco-mde-files-item` | ring | 4 | 4 | focus ring |
| `.ezco-mde-comment-reply-field` | border | 4 | 2 | the field being written in: its ring (drawn as its edge, in the ink or the accent) |
| `.cm-search-separator` | rule | 4 | 0 |  |
| `.ezco-mde-doodle-brush` | border | 4 | 0 |  |
| `.ezco-mde-files` | border | 4 | 0 |  |
| `.ezco-mde-select select` | border | 4 | 0 |  |
| `.ezco-mde-selection-menu-btn` | border | 4 | 0 |  |
| `.ezco-mde-split-handle::before` | rule | 4 | 0 |  |
| `.cm-cursor` | border | 2 | 2 | inside code: the caret, a selection, a fold’s mark (the code theme’s own) |
| `.ezco-mde-comment-quoted` | border | 2 | 2 | a comment’s quoted words: a quote’s rule, in the comments’ amber |
| `.ezco-mde-doodle-name-field` | ring | 2 | 2 | focus ring |
| `.ezco-mde-history-bubble` | border | 2 | 2 | the thread looked at, the version shown: an accent ring on the one card |
| `.ezco-mde-link-popover-input` | ring | 2 | 2 | focus ring |
| `.ezco-mde-settings-field` | ring | 2 | 2 | focus ring |
| `.ezco-mde-doodle-name-field` | border | 2 | 0 |  |
| `.ezco-mde-embed` | border | 2 | 0 |  |
| `.ezco-mde-emoji-footer` | border | 2 | 0 |  |
| `.ezco-mde-emoji-menu` | border | 2 | 0 |  |
| `.ezco-mde-link-popover` | border | 2 | 0 |  |
| `.ezco-mde-player-card` | border | 2 | 0 |  |
| `.ezco-mde-settings-button` | border | 2 | 0 |  |
| `.ezco-mde-settings-field` | border | 2 | 0 |  |
| `.ezco-mde-share-group` | border | 2 | 0 |  |
| `.ezco-mde-slash-menu` | border | 2 | 0 |  |
| `.ezco-mde-wikilink-menu` | border | 2 | 0 |  |
| **all** | | **1604** | **669** | |
<!-- census:end -->

## The lines `none` keeps, and why

Content, which is the writer's:

- a table's grid; a divider typed as `---`; a block quote's rule; a
  callout's rule (its colour says its kind); a comment's quoted words;
- a suggestion's underline, bar and controls (they carry its writer's
  colour); commented text's mark; another writer's caret;
- a conflict's and an orphaned comment's bar (a warning, as a
  callout's); a link's underline; a checkbox's box.

Marks of state, one at a time:

- the block mark in the margin (a 2px bar: which block the menu is for);
- the outline's current heading (a 2px accent bar beside a faint tint);
- the thread looked at and the version shown (an accent ring on that one
  card); a reaction you gave (an accent ring on its chip);
- status rings on a disc (unread, waiting, a draft).

Controls whose line is the control:

- a colour swatch's edge (a white ink must show on a light sheet), the
  chosen swatch's ring and the chosen tool's ring in the doodle's row;
  the empty tip pad's dashed edge ("draw here");
- a slider's thumb (its 1px edge, `--ezco-mde-line-strong`: a white
  disc on a pale track has no other).

Focus:

- every focus ring. A field being written in keeps its ring (an input
  in `none` is a filled field, ringed while focused); a control reached
  by the keyboard keeps its outline.

Inside code: the caret, a selection, a fold's mark (the code theme's
own).

## For authors: how a new component stays borderless-ready

1. Draw every edge as `1px solid var(--ezco-mde-line-…)` and every
   ground as `var(--ezco-mde-surface-…)`, choosing by what the thing is
   (a card, a field, an overlay), never a colour or a hairline of your
   own.
2. Write no rule under `[data-borders]`. If the two designs must differ
   in something the tokens cannot say, add a token (both values, at the
   head of styles.ts), not an override.
3. Run `borderless.test.ts`: it fails on any line outside the kept
   list. A line that should be kept goes in `scripts/visible-lines.mjs`
   with its reason.

## Not covered

- **The real eznote window.** eznote's rows were shot from its browser
  harness in both designs; the Tauri window itself (GTK's frame in
  `client`, a tiled desktop in `bare`) was not run in `none`.
- The AI dialog (`.ezco-mde-ai`) reads the overlay tokens but was not
  looked at: the demo does not turn the extension on.
- A loaded player and a PDF frame read the frame tokens but were not
  shot (they load from the network); CodeMirror's tooltips read the
  overlay tokens and were not shot.
- A host that runs the code theme opposite to the note's (dark code in
  a light note) gets, in `none`, a code window on the note's raised
  tint under the code theme's ink. In `lines` the window keeps the code
  theme's own ground, as before.
- Print and export. An exported note is its Markdown file (or the
  vault's archive) and a doodle is its SVG: no style travels with
  either, in either design (the doodle's sheet and dot grid are CSS on
  the sheet's element, never in the file). The library has no print
  sheet: a printed page is the window as it is drawn. Neither was
  re-tested for this item.
