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
| `--ezco-mde-line-section` | a section of one panel | soft hairline | transparent |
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
| `--ezco-mde-surface-sunken` | bars and side panels | the note's ground | `#f5f5f7` | `#141415` |
| `--ezco-mde-surface-raised` | cards, code windows, frames | `#ffffff` / `#252525` | `#f1f1f1` | `#2c2c2c` |
| `--ezco-mde-surface-overlay` | menus, popovers, dialogs | `#ffffff` / `#252525` | `#ffffff` | `#363638` |
| `--ezco-mde-surface-field` | a field or quiet button | as the card it is in | ink at 5.5% | white at 8% |

Raised is `--ezco-mde-code-bg`, the tint inline code already had, so
cards, code windows and inline code are one tint. A field is ink over
whatever it stands on, so it steps from a bar as it does from the note
or a card; it is not a fourth surface.

Aliases, each one of the three steps in `none` and what its component
drew before in `lines`: `--ezco-mde-surface-field-clear` (a field that
was only its hairline: clear, then the fill), `--ezco-mde-surface-inset`
(an embedded note: ink at 3.5%, then raised), `--ezco-mde-surface-sheet`
(the doodle's sheet: the note's ground inside a hairline, then raised:
the tint is the frame).

Three tokens are set only in `none`: `--ezco-mde-surface-code`,
`--ezco-mde-surface-dropdown`, `--ezco-mde-line-code`. In `lines` a code
window's ground, a tab's list and the list's rule belong to codeblock's
own theme, and stand wherever these are not given.

### Elevation

| token | lifts | `lines` | `none`, light | `none`, dark |
|---|---|---|---|---|
| `--ezco-mde-elevation-overlay` | a menu, a popover, a dialog | `--ezco-mde-chrome-shadow` | `0 14px 36px` at 16%, `0 3px 10px` at 10%, `0 0 3px` at 10% | `0 12px 32px` at 50%, `0 2px 8px` at 40% |
| `--ezco-mde-elevation-card` | a card on the note | `--ezco-mde-bubble-shadow` | none | none |
| `--ezco-mde-elevation-control` | a control's raised part (the chosen segment) | a 1px hairline ring | a soft 1px shadow | the same |
| `--ezco-mde-elevation-inset` | an embedded note's inner shade | a soft inner shadow | none | none |

In light an overlay is the ground's own white: its shadow alone carries
it, so the shadow is stronger than `lines`' and reaches a little above
the box. In dark a black shadow on a dark page shows little, so the
overlay is the lightest surface on screen and the shadow only anchors
it. A card is a tint on the note, not a sheet over it: no shadow.

### Space and radius

Radii are the ones the chrome had: 4px a row, 6px a field or a menu, 8px
a card, a code window or a popover. No radius changes between the
designs, and nothing moves: `borderless.test.ts` measures thirteen boxes
(the bar, a tab, the note's column, a code window, a table, a menu and
its rows) and finds them equal.

## The steps, in numbers

CIELAB lightness (L\*) of each surface, the difference between the pairs
that meet in the app, and the pair's WCAG contrast ratio. The floors,
checked in the browser from the computed colours: **3.0 L\* in light,
4.0 in dark** (dark steps are crushed on ordinary panels).

| | light L\* | dark L\* |
|---|---:|---:|
| the note's ground | 100.0 | 11.3 |
| sunken | 96.6 | 6.4 |
| raised | 95.1 | 18.0 |
| overlay | 100.0 | 22.7 |

| pair that meets | light ΔL\* (ratio) | dark ΔL\* (ratio) |
|---|---:|---:|
| a bar or side panel against the note | 3.4 (1.09) | 4.9 (1.10) |
| a card or code window on the note | 4.9 (1.13) | 6.7 (1.19) |
| a field on the note | 4.9 (1.13) | 8.6 (1.26) |
| a field in a bar | 4.7 (1.13) | 9.2 (1.23) |
| a field in a card | 4.6 (1.13) | 7.7 (1.28) |
| a field in a menu | 4.9 (1.13) | 7.1 (1.28) |
| a hovered row in a side panel | 5.1 (1.14) | 11.0 (1.29) |
| a hovered row in a menu | 5.3 (1.14) | 8.4 (1.34) |
| a menu over the note | 0 (shadow) | 11.4 (1.38) |
| a menu over a card or code | 4.9 (1.13) | 4.7 (1.16) |
| a menu over a bar | 3.4 (1.09) | 16.3 (1.53) |

Raised and sunken are 1.5 L\* apart in light and are never put side by
side: what stands in a bar or a side panel is a field (the fill), a row
(the hover tint) or the note's own ground (the shown tab).

Text: the ink is 14.9:1 or better on every surface in light and 9.5:1
or better in dark; muted ink is 3.9:1 or better in light (4.0 on white,
today's value) and 4.6:1 or better in dark. A selected row (the
accent's fill) is 33 L\* from a hovered row in light and 46 in dark.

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
(The table is written here from the census once the title row, the side
panel and the settings page are in: see "Not covered yet".)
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
- a switch's track and thumb, a slider's thumb.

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

## Not covered yet

- **The title row and tab bar, tabs (top and side), the side panel and
  its sections, the settings page, a split's seam and the narrow
  drawer** still draw their hairlines in both designs: they were being
  changed by another item while this was built, and follow once that
  has landed. The stray check in `borderless.test.ts` leaves the pane's
  bar out until then (a TODO there).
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
