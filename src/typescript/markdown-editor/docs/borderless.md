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
| `--ezco-mde-bg` | the note | `#ffffff` / `#1e1e1e` | the same | `#232325` (lifted, so the frame reads) |
| `--ezco-mde-surface-sunken` | bars and side panels | the note's ground | `#e9e9ed` | `#101011` |
| `--ezco-mde-surface-raised` | cards, code windows, frames | `#ffffff` / `#252525` | `#f1f1f3` | `#313133` |
| `--ezco-mde-surface-overlay` | menus, popovers, dialogs | `#ffffff` / `#252525` | `#ffffff` | `#3e3e41` |
| `--ezco-mde-surface-field` | a field or quiet button | as the card it is in | ink at 7.5% | white at 8% |

Two readers pulled on the steps. The first found the first pass
"timid" (the chrome 4.4 L\* from the note in light, 4.9 in dark), so
everything went to 6 or more. The second found that in light this made
one grey of the chrome and of every block inside the note ("a note with
code, a doodle and an embed is half grey slab"). The lead's decision,
as built: **the chrome is the deepest tint** (7.6 L\* under the note in
light, 9.1 under it in dark), **a block inside the note is a lighter
tint of its own** in light (4.8 under the note, 2.7 lighter than the
chrome; in dark 6.6 over the note, as it was), and **the doodle's sheet
is the note's own white** on a 6px mat of the block's tint. In dark the
note's ground is lifted in `none` (`#232325` for `#1e1e1e`): the frame
was 14 levels and "thin for a laptop panel", and with it the shown tab
can be the note's own colour, as in light. A field is ink over whatever it stands on, so it steps from a bar
as it does from the note or a card; it is not a fourth surface.

Aliases, each one of the three steps (or the fill) in `none` and what
its component drew before in `lines`:

| alias | what | `lines` | `none` |
|---|---|---|---|
| `--ezco-mde-surface-field-clear` | a field or button that was only its hairline | clear | the fill |
| `--ezco-mde-surface-inset` | an embedded note, a player's card | ink at 3.5% | raised |
| `--ezco-mde-surface-sheet` | the doodle's sheet | the note's ground, inside a hairline | the note's white on a 6px mat of the block's tint (light); the block's own surface, no mat (dark) |
| `--ezco-mde-surface-control` | a control on a card (the settings' selects, fields, buttons, keycaps) | as a field | white on the card's tint (light); the fill (dark) |
| `--ezco-mde-surface-group` | a card that groups controls (the settings page's) | ink at 3%, inside a hairline | raised |
| `--ezco-mde-surface-tab` | a tab at rest in a bar | a faint tint inside its hairline | the bar itself: a label |
| `--ezco-mde-surface-tab-shown` | the shown tab, in the bar and in the side list | the note's ground (the side list's: the accent's fill) | the note's own colour, in both themes |
| `--ezco-mde-surface-tab-hover` | a tab pointed at | a stronger tint | a faint fill, never stronger than the shown tab |
| `--ezco-mde-surface-panel` | the side panel with the tabs in the bar | none (it is part of the page) | sunken |
| `--ezco-mde-surface-band` | a band of controls in a card (the doodle's tools) | clear, under the sheet's rule | the fill: a step deeper than the sheet |
| `--ezco-mde-surface-chosen` | a chosen tool on a band | a faint tint inside a ring (`--ezco-mde-chosen-ring`) | a fill strong enough alone, no ring |
| `--ezco-mde-surface-drawer` | the side panel as a drawer over a narrow pane | the menus' surface | the chrome's tint (light), raised (dark): the docked panel's rows, tint and insets, under the overlay's shadow |
| `--ezco-mde-surface-tile` | an icon's tile in a menu's row (the slash menu's) | a near-white wash | the field's fill |
| `--ezco-mde-surface-selected`, `-shown` | a card moved to, a card shown (the history's entries) | the card's own, inside an accent hairline (`--ezco-mde-line-selected`, `-shown`) | a tint of the accent, and for the one shown a 2px bar (`--ezco-mde-mark-shown`) |

Five tokens are set only in `none`: `--ezco-mde-surface-code`,
`--ezco-mde-surface-code-tab` (a code window's tab that is not shown:
no fill, so the shown one is the only tab joined to the code),
`--ezco-mde-surface-dropdown`, `--ezco-mde-line-code`, and
`--ezco-mde-surface-host-bar` (the chrome's one tint, for a title bar a
host draws itself). In `lines` a code window's ground and tabs, a tab's
list and its rule belong to codeblock's own theme, and a host's bar to
the host; they stand wherever these are not given.

### Elevation

| token | lifts | `lines` | `none`, light | `none`, dark |
|---|---|---|---|---|
| `--ezco-mde-elevation-overlay` | a menu, a popover, a dialog, the drawer | `--ezco-mde-chrome-shadow` | `0 14px 36px` at 16%, `0 3px 10px` at 10%, `0 0 3px` at 10% | `0 12px 32px` at 50%, `0 2px 8px` at 40% |
| `--ezco-mde-elevation-card` | a card on the note | `--ezco-mde-bubble-shadow` | none | none |
| `--ezco-mde-elevation-control` | a control's raised part (the chosen segment) | a 1px hairline ring | a soft 1px shadow | the same |
| `--ezco-mde-elevation-inset` | an embedded note's inner shade | a soft inner shadow | none | none |
| `--ezco-mde-elevation-tab` | the shown tab off its bar | none (its hairline does) | a soft 1px shadow | the same |
| `--ezco-mde-elevation-button` | a small button floating over the note (the selection's "…") | a light shadow under its hairline | `0 3px 10px` at 22%, `0 0 3px` at 18% | the same |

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
- **Selection, one way a kind.** *A tab is a lifted pill of the note's
  own colour* with a soft shadow, in the bar and in the side list
  alike; the others are labels until pointed at. *A list's current
  item is a pale tint of the accent with a 2px bar*: the outline's
  heading, the open file, the settings' section, the history's shown
  entry. *The solid accent is the keyboard's cursor* in a menu or a
  list, and nothing else. One radius a kind (6px a tab, 4px a row),
  a heading's depth inside its row's box, and the side panel's
  sections parted by room (16px more than in `lines`: over a row).
- **Cards** (a code window, the doodle's frame, a comment's bubble, a
  link's card, a settings card) are the raised tint with no shadow;
  **fields** are fills that take a ring when focused (a reply being
  written in too); a control on a card is white in light. A code
  window's shown tab is the only filled one. The doodle's sheet is
  paper: the note's white on a mat of the block's tint in light, its
  tools a band a step deeper, a chosen tool a fill.
- **Menus, popovers and dialogs** are overlays: shadow in light, the
  lightest surface in dark. A menu's groups are 9px apart. A dialog
  has a ring on its focused control and one filled primary at most
  (the unsaved-words question's "Copy this note's text"). The narrow
  **drawer** is the docked panel under the overlay's shadow.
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
checked in the browser from the computed colours: **6.0 L\* between
the note and the chrome or a field**, in both themes; **a block inside
the note 4.5 in light** (a lighter tint of its own, at least 2 lighter
than the chrome: one grey for both was "half grey slab") **and 6.0 in
dark**; **4.0 between two things inside the chrome** (a hovered row or
a field on its bar, card or menu; a tab pointed at).

| | light L\* | dark L\* |
|---|---:|---:|
| the note's ground | 100.0 | 13.8 |
| sunken (the chrome) | 92.4 | 4.7 |
| raised (a block in the note) | 95.2 | 20.4 |
| overlay | 100.0 | 26.3 |

| pair that meets | light ΔL\* (ratio) | dark ΔL\* (ratio) |
|---|---:|---:|
| a bar or side panel against the note | 7.6 (1.21) | 9.1 (1.21) |
| a card or code window on the note | 4.8 (1.13) | 6.6 (1.21) |
| a field on the note | 6.6 (1.18) | 8.3 (1.27) |
| a field in a bar | 6.2 (1.18) | 9.1 (1.21) |
| a field in a card | 6.4 (1.18) | 7.4 (1.28) |
| a field in a menu | 6.6 (1.18) | 6.7 (1.27) |
| a hovered row in a side panel | 7.0 (1.21) | 10.9 (1.27) |
| a hovered row in a menu | 7.5 (1.21) | 7.9 (1.33) |
| a menu over the note | 0 (shadow) | 12.5 (1.47) |
| a menu over a card or code | 4.8 (1.13) | 5.9 (1.22) |
| a menu over a bar | 7.6 (1.21) | 21.6 (1.78) |
| the shown tab in its bar | 7.6 (1.21) | 9.1 (1.21) |
| a tab pointed at, in its bar | 7.0 (1.21) | 6.8 (1.15) |
| the shown tab beside a tab pointed at | 14.6 (1.46) | 2.3 (1.06) |

In dark a tab pointed at is 2.3 L\* under the shown one: a hover that
can be seen on the dark bar and a shown tab that is the note's own
colour leave no more room, and the shown tab also carries its shadow
and its ink. The reader's suggested hover (`#28282a`) would have been
the lighter of the two.

In light a block in the note is 2.7 L\* lighter than the chrome; the
two are never put side by side: what stands in a bar or a side panel
is a field (the fill), a row (the hover tint) or the note's own colour
(the shown tab).

Text: the ink is 13.9:1 or better on every surface in light and 8.4:1
or better in dark; muted ink is 3.8:1 or better in light (4.0 on white,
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
Elements that draw a line, summed over the capture's 27 scenes and
every state each is shot in, both themes (as counted on 2026-11-25,
after the second reader's fix round: `node B-census.mjs --base …`
prints this table and exits 1 on a line `none` draws that the kept
list does not name):

**1,664 in `lines`, 748 in `none`.** Of the 748 kept: 374 are the
writer's content (a table's rows, typed dividers, a callout's and a
quote's rule), 248 are the doodle's colour swatches (each one's edge,
the chosen one's ring), 94 are the 2px bar of a list's current item
(the outline's heading in every window, the open file, the settings'
section, the history's shown entry), 18 the block mark, 12 focus
rings and a field being written in, 2 the code's caret. No region,
card, menu, field or bar draws one.

| component | line | `lines` | `none` | kept in `none` because |
|---|---|---:|---:|---|
| `.ezco-mde-doodle-ink::before` | ring | 186 | 248 | a colour swatch’s edge (a white ink must show) and the chosen swatch’s ring |
| `.ezco-mde-body tr` | border | 186 | 186 | a table’s grid is the writer’s content |
| `.cm-toolbar-input-container` | border | 156 | 0 |  |
| `.ezco-mde-doodle-separator` | rule | 124 | 0 |  |
| `.ezco-mde-keycap` | border | 110 | 0 |  |
| `.ezco-mde-pane-head` | border | 94 | 0 |  |
| `.cm-toolbar-tab` | border | 84 | 0 |  |
| `.ezco-mde-body hr` | border | 62 | 62 | a divider the writer typed (`---`) |
| `.ezco-mde-body hr` | rule | 62 | 62 | a divider the writer typed (`---`) |
| `.ezco-mde-callout` | border | 62 | 62 | a callout’s rule is content: its colour says its kind |
| `.cm-scroller` | border | 62 | 0 |  |
| `.ezco-mde-doodle` | border | 62 | 0 |  |
| `.ezco-mde-doodle-sheet` | border | 62 | 0 |  |
| `.ezco-mde-doodle-width` | ring | 62 | 0 |  |
| `.ezco-mde-settings-row::before` | rule | 50 | 0 |  |
| `.ezco-mde-settings-card` | border | 26 | 0 |  |
| `.ezco-mde-block-action-btn` | border | 18 | 18 | the block mark in the margin: the 2px bar says which block the menu is for |
| `.ezco-mde-context-menu-separator` | rule | 14 | 0 |  |
| `.ezco-mde-settings-tab` | ring | 10 | 10 | a panel’s current row that is not its one solid row (the outline’s heading, the open file beside the tabs’ list, the settings’ chosen section): a 2px accent bar beside a pale tint; focus ring |
| `.ezco-mde-context-menu` | border | 10 | 0 |  |
| `.ezco-mde-nav` | border | 10 | 0 |  |
| `.ezco-mde-segment` | ring | 10 | 0 |  |
| `.ezco-mde-settings-side` | border | 10 | 0 |  |
| `.ezco-mde-sidebar-link` | ring | 8 | 78 | a panel’s current row that is not its one solid row (the outline’s heading, the open file beside the tabs’ list, the settings’ chosen section): a 2px accent bar beside a pale tint |
| `.ezco-mde-bar-search-key` | border | 8 | 0 |  |
| `.ezco-mde-files::before` | rule | 8 | 0 |  |
| `.ezco-mde-select select` | border | 8 | 0 |  |
| `.ezco-mde-side-tabs::after` | rule | 8 | 0 |  |
| `.ezco-mde-switch::after` | ring | 8 | 0 |  |
| `.cm-search-results` | border | 6 | 0 |  |
| `.ezco-mde-comment-card` | border | 6 | 0 |  |
| `.ezco-mde-settings-button` | border | 6 | 0 |  |
| `.ezco-mde-comment-reply-field` | border | 4 | 2 | the field being written in: its focus ring (drawn as its edge, in the accent) |
| `.cm-search-separator` | rule | 4 | 0 |  |
| `.ezco-mde-doodle-brush` | border | 4 | 0 |  |
| `.ezco-mde-doodle-brush-button` | ring | 4 | 0 |  |
| `.ezco-mde-doodle-pad` | border | 4 | 0 |  |
| `.ezco-mde-selection-menu-btn` | border | 4 | 0 |  |
| `.ezco-mde-split-handle::before` | rule | 4 | 0 |  |
| `.ezco-mde-files-item` | ring | 2 | 6 | a panel’s current row that is not its one solid row (the outline’s heading, the open file beside the tabs’ list, the settings’ chosen section): a 2px accent bar beside a pale tint |
| `.cm-cursor` | border | 2 | 2 | inside code: the caret, a selection, a fold’s mark (the code theme’s own) |
| `.cm-toolbar-tab` | ring | 2 | 2 | focus ring |
| `.ezco-mde-comment-quoted` | border | 2 | 2 | a comment’s quoted words: a quote’s rule, in the comments’ amber |
| `.ezco-mde-doodle-name-field` | ring | 2 | 2 | focus ring |
| `.ezco-mde-link-popover-input` | ring | 2 | 2 | focus ring |
| `.ezco-mde-settings-field` | ring | 2 | 2 | focus ring |
| `.ezco-mde-doodle-name-field` | border | 2 | 0 |  |
| `.ezco-mde-embed` | border | 2 | 0 |  |
| `.ezco-mde-emoji-footer` | border | 2 | 0 |  |
| `.ezco-mde-emoji-menu` | border | 2 | 0 |  |
| `.ezco-mde-history-bubble` | border | 2 | 0 |  |
| `.ezco-mde-link-popover` | border | 2 | 0 |  |
| `.ezco-mde-player-card` | border | 2 | 0 |  |
| `.ezco-mde-settings-field` | border | 2 | 0 |  |
| `.ezco-mde-share-group` | border | 2 | 0 |  |
| `.ezco-mde-slash-menu` | border | 2 | 0 |  |
| `.ezco-mde-wikilink-menu` | border | 2 | 0 |  |
| `button` | border | 2 | 0 |  |
| `.ezco-mde-comment-reply-field` | ring | 0 | 2 | the field being written in: its focus ring (drawn as its edge, in the accent) |
| **all** | | **1664** | **748** | |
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
- a panel's current row that is not its one solid row: the outline's
  heading, the open file beside the tabs' list, the settings' chosen
  section (a 2px accent bar beside a pale tint);
- the thread looked at in the comments panel (an accent edge on that
  one card); the version shown in the history (a 2px accent bar beside
  a tint); a reaction you gave (an accent ring on its chip);
- status rings on a disc (unread, waiting, a draft).

Controls whose line is the control:

- a colour swatch's edge (a white ink must show on a light sheet) and
  the chosen swatch's ring (a ring round a colour is the control);
- a slider's thumb (its 1px edge, `--ezco-mde-line-strong`: a white
  disc on a pale track has no other).

Focus:

- every focus ring. A field being written in keeps its ring (an input
  in `none` is a filled field, ringed while focused); a control reached
  by the keyboard keeps its outline. A tab had none in either design
  (it was drawn as a pointed-at tab): it has the accent's now, in both.
- a reply's field while it is written in wears the same ring in `none`
  (two readers asked; a focus ring is not the coloured border the
  maintainer had taken off composers in mission 10). `lines` keeps its
  neutral edge.

Inside code: the caret, a selection, a fold's mark (the code theme's
own).

## Surfaces that came after the tokens

Item D's surfaces were written while this design was being built, and
are the first test of "a component added later needs no rule of its
own". The line over a note whose save the host did not take, the mark
on the menu's button and the host's line in the menu and on the
settings page needed nothing: they are a conflict's bar, a dot and
rows. Two things read tokens that nothing defined and kept a hairline
in `none`; both were fixed in the component's rule, not with an
override: the question before closing a tab with unsaved words (the
menus' old tokens: now the overlay's surface, edge and elevation), and
the second button of the host's screen (`--ezco-mde-border`: now
`--ezco-mde-line-field`). The host's screen stands where no editor is
yet, so a host that shows it mounts the sheet first (`mountStyles()`),
as the demo does. `borderless.test.ts` holds all of them.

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

## The first reader's findings left as they are

- The comments' column has no surface of its own: its cards are margin
  notes on the note's ground, in both designs.
- A popover or the "…" button over half a line of text: where they
  stand is older than this item and not its to move (the "…" now
  carries a shadow in `none`, so it reads as floating).
- A callout is square-cornered among rounded blocks, and a typed
  `---` is a 2px near-white stroke in dark: both are the writer's
  content, drawn alike in both designs.
- Older, and in both designs: the "+" by "comments" 8px over its row,
  the "…" chip over letters, the TS icon gone on the list's chosen row,
  emoji as boxes on the machine the shots were taken on (SESSION.md).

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
