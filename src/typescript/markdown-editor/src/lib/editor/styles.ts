// SPDX-License-Identifier: AGPL-3.0-only
import { StyleModule } from 'style-mod';
import { tabStripStyles } from '@joinezco/codeblock';

// ==============================================================================
// The two designs: `lines` and `none` (borderless)
// ==============================================================================
//
// The chrome is drawn in one of two designs, chosen by the setting
// `appearance.borders` and applied by the host as `data-borders` on the
// element that carries its `data-theme` (the document's root):
//
// - `lines` (the default, and what an absent attribute means): regions,
//   cards, menus and fields are told apart by hairlines.
// - `none`: by surface steps, space and shadow; a line is drawn only where
//   nothing else can do the job.
//
// The rule that keeps the two one app: **a component never asks which
// design it is in.** It reads the semantic tokens below (what kind of edge
// is this? what kind of surface?) and is the same rule in both designs.
// The switch's selectors declare custom properties and nothing else
// (`borderless.test.ts` reads the generated sheet and holds it), so a
// component added later is borderless-ready by using the tokens, with no
// rule of its own for `none`. docs/borderless.md is the design of record.
//
// A border's box never goes: in `none` its colour is `transparent`, so
// nothing moves by a pixel between the designs.

/** The attribute a host sets beside `data-theme`; absent means `lines`. */
export const BORDERS_ATTRIBUTE = 'data-borders'

/** The two inks `lines` has always drawn hairlines in (they differ in
 *  dark, by a shade): spelled once, so the roles below read as roles. */
const HAIRLINE = 'var(--ezco-mde-context-menu-border)'
const HAIRLINE_SOFT = 'var(--ezco-mde-divider)'

/**
 * The semantic tokens as `lines` resolves them: every one is exactly what
 * the components drew before the tokens existed, so today's look does not
 * change. They reference themed values, so they are declared wherever the
 * theme's are (a custom property is resolved where it is declared, and a
 * dark editor in a light page must not inherit the page's).
 *
 * Four tokens are left unset here on purpose (`--ezco-mde-surface-code`,
 * `--ezco-mde-surface-code-tab`, `--ezco-mde-surface-dropdown`,
 * `--ezco-mde-line-code`): in `lines` a code window's surface, its tabs'
 * tint, a tab's list and the list's rule are codeblock's own theme's,
 * which stands wherever these are not given (`noneDesign`).
 */
const linesDesign: Record<string, string> = {
    // Separators: who the edge belongs to.
    // A region's edge: a bar against the note, a panel against the note,
    // a pane against a pane.
    '--ezco-mde-line': HAIRLINE,
    // Between the sections of one panel (the side panel's lists, the
    // backlinks under a note).
    '--ezco-mde-line-section': HAIRLINE_SOFT,
    // A card's, a frame's or a code window's own edge.
    '--ezco-mde-line-card': HAIRLINE,
    // The soft edge of a thing set into the note's flow: an embedded
    // note, a player, a PDF, a composer's well.
    '--ezco-mde-line-frame': HAIRLINE_SOFT,
    // A menu's, a popover's, a dialog's, a tooltip's edge.
    '--ezco-mde-line-overlay': HAIRLINE,
    // An input's, a bordered button's, a chip's edge; and what it
    // becomes pointed at.
    '--ezco-mde-line-field': HAIRLINE,
    '--ezco-mde-line-field-hover': `color-mix(in srgb, var(--ezco-mde-fg) 32%, ${HAIRLINE})`,
    // Between rows or groups inside one surface (a menu's separator, a
    // card's inner rule).
    '--ezco-mde-line-row': HAIRLINE,
    // The few lines both designs keep (docs/borderless.md lists each
    // with its reason).
    '--ezco-mde-line-strong': HAIRLINE,
    // Surfaces: three steps beside the note's ground (`--ezco-mde-bg`).
    // Bars and side panels.
    '--ezco-mde-surface-sunken': 'var(--ezco-mde-bg)',
    // The side panel with the tabs in the bar: part of the page (no
    // ground of its own, beside the note's column, as tall as its
    // rows); in `none` a column of the bars' surface docked at the
    // pane's start edge (styles: "The side panel docked").
    '--ezco-mde-surface-panel': 'transparent',
    '--ezco-mde-panel-dock': '0px',
    '--ezco-mde-panel-height': 'auto',
    '--ezco-mde-panel-inset': '0px',
    // The side panel's selected rows. In `lines` each list fills its own
    // current row with the accent. In `none` selection is drawn one way
    // a kind (the lead's rule, the second reader's round): a tab is a
    // lifted pill of the note's surface, in the side list as in the bar;
    // a list's current item (the outline's heading, the open file) is
    // the pale tint with a 2px bar; the solid accent is the keyboard's
    // cursor in a menu and nothing else. One radius a kind, the depth of
    // a heading inside its row's box, the sections a row apart, and the
    // keyboard's ring on the open file the accent's.
    '--ezco-mde-outline-current-bg': 'var(--ezco-mde-accent)',
    '--ezco-mde-outline-current-fg': 'var(--ezco-mde-accent-fg)',
    '--ezco-mde-outline-current-mark': 'none',
    '--ezco-mde-outline-current-code': 'rgba(255, 255, 255, 0.22)',
    '--ezco-mde-files-current-bg': 'var(--ezco-mde-accent)',
    '--ezco-mde-files-current-fg': 'var(--ezco-mde-accent-fg)',
    '--ezco-mde-files-current-mark': 'none',
    '--ezco-mde-side-tab-shown-bg': 'var(--ezco-mde-accent)',
    '--ezco-mde-side-tab-shown-fg': 'var(--ezco-mde-accent-fg)',
    '--ezco-mde-side-tab-shown-lift': 'none',
    '--ezco-mde-side-tab-shown-radius': 'var(--ezco-mde-row-radius)',
    '--ezco-mde-files-current-ring': 'inset 0 0 0 1.5px var(--ezco-mde-accent-fg)',
    '--ezco-mde-outline-radius': '5px',
    '--ezco-mde-outline-step-outer': '0.75rem',
    '--ezco-mde-outline-step-inner': '0rem',
    '--ezco-mde-gap-section': '0px',
    // A drawer (the side panel over a narrow pane): the menus' surface;
    // in `none` white in light and the raised step in dark, where the
    // overlay's would make the darkest panel of the window its lightest.
    '--ezco-mde-surface-drawer': 'var(--ezco-mde-context-menu-bg)',
    '--ezco-mde-drawer-inset': '12px',
    // An icon's tile in a menu's row (the slash menu's).
    '--ezco-mde-surface-tile': 'rgba(245, 245, 245, 0.06)',
    // A card that is the one moved to, and the one shown (the history's
    // entries): the accent's hairline, fainter and whole; in `none` a
    // tint of the accent, and for the one shown the 2px bar.
    '--ezco-mde-line-selected': 'color-mix(in srgb, var(--ezco-mde-accent) 45%, transparent)',
    '--ezco-mde-surface-selected': 'var(--ezco-mde-context-menu-bg)',
    '--ezco-mde-line-shown': 'var(--ezco-mde-accent)',
    '--ezco-mde-surface-shown': 'var(--ezco-mde-context-menu-bg)',
    '--ezco-mde-mark-shown': 'var(--ezco-mde-bubble-shadow)',
    // The doodle's tools: a band under the sheet's rule and a chosen tool
    // ringed; in `none` the band is a step deeper than the sheet and the
    // chosen tool a fill alone. The empty tip pad's dashed edge is its
    // placeholder; in `none` the pad is a small sheet on the band.
    '--ezco-mde-surface-band': 'transparent',
    '--ezco-mde-surface-chosen': 'var(--ezco-mde-context-menu-item-bg-hover)',
    '--ezco-mde-chosen-ring': 'inset 0 0 0 1.5px color-mix(in srgb, var(--ezco-mde-fg) 42%, transparent)',
    '--ezco-mde-line-placeholder': 'color-mix(in srgb, var(--ezco-mde-fg) 30%, transparent)',
    // A small floating button over the note (the selection's "…"): a
    // light shadow under its hairline; in `none` the shadow carries it.
    '--ezco-mde-elevation-button': '0 1px 4px rgba(0, 0, 0, 0.12)',
    '--ezco-mde-elevation-button-hover': '0 2px 6px rgba(0, 0, 0, 0.16)',
    // A tab at rest in a bar (the shown one is the note's ground): a
    // faint tint inside its hairline; in `none` the bar itself, a label
    // until pointed at.
    '--ezco-mde-surface-tab': 'color-mix(in srgb, var(--ezco-mde-fg) 6%, var(--ezco-mde-bg))',
    // The shown tab (the note's ground) and a tab pointed at (a stronger
    // tint). In `none` the shown tab must be the strongest thing in its
    // bar, so the pointed-at one is only a faint fill.
    '--ezco-mde-surface-tab-shown': 'var(--ezco-mde-bg)',
    '--ezco-mde-surface-tab-hover': 'color-mix(in srgb, var(--ezco-mde-fg) 10%, var(--ezco-mde-bg))',
    // A card that groups controls (the settings page's): the ink at 3%
    // inside its hairline; in `none` the raised step.
    '--ezco-mde-surface-group': 'color-mix(in srgb, var(--ezco-mde-fg) 3%, var(--ezco-mde-bg))',
    // Cards.
    '--ezco-mde-surface-raised': 'var(--ezco-mde-context-menu-bg)',
    // Menus, popovers, dialogs: what floats over the page.
    '--ezco-mde-surface-overlay': 'var(--ezco-mde-context-menu-bg)',
    // A field or a quiet button, on whatever it stands on.
    '--ezco-mde-surface-field': 'var(--ezco-mde-context-menu-bg)',
    // A reply's field while it is written in: a stronger neutral edge
    // (the ink at 35%, never the accent: mission 10); in `none`, where a
    // field has no edge, the app's focus ring as every other field's.
    '--ezco-mde-line-composing': 'color-mix(in srgb, var(--ezco-mde-fg) 35%, transparent)',
    '--ezco-mde-ring-composing': 'none',
    // A control on a card (the settings page's selects, fields, buttons
    // and keycaps): as a field; in `none` white on the card's tint in
    // light, as the chosen segment is, where a fill was grey on grey.
    '--ezco-mde-surface-control': 'var(--ezco-mde-context-menu-bg)',
    // A field or button that was its hairline alone, with no ground of
    // its own: clear here, the same fill as any field in `none`.
    '--ezco-mde-surface-field-clear': 'transparent',
    // A frame set into the note (an embedded note, a player's card).
    '--ezco-mde-surface-inset': 'color-mix(in srgb, var(--ezco-mde-fg) 3.5%, transparent)',
    // A sheet to draw on inside its frame (the doodle's): the note's
    // ground inside a hairline; in `none` the frame's own tint, since the
    // tint is then the frame.
    '--ezco-mde-surface-sheet': 'var(--ezco-mde-bg)',
    '--ezco-mde-doodle-mat': '0px',
    '--ezco-mde-doodle-sheet-radius': '0px',
    // Elevation: what lifts an overlay, and a card, off what is under it.
    '--ezco-mde-elevation-overlay': 'var(--ezco-mde-chrome-shadow)',
    '--ezco-mde-elevation-card': 'var(--ezco-mde-bubble-shadow)',
    // What marks the raised part of a control (the chosen segment's
    // pill): a hairline ring here, a soft shadow in `none`.
    '--ezco-mde-elevation-control': `0 0 0 1px ${HAIRLINE}`,
    // What lifts the shown tab off its bar: nothing (its hairline does);
    // in `none` a soft shadow under the pill.
    '--ezco-mde-elevation-tab': 'none',
    // Space: the seam between two panes, and what fills it. A hairline;
    // in `none` a groove of the bars' surface (the panes are sheets on
    // one shell).
    '--ezco-mde-gap-region': '1px',
    '--ezco-mde-gap-fill': HAIRLINE,
    // What sets an embedded note into the page: a soft inner shadow
    // under its hairline; a tint needs none.
    '--ezco-mde-elevation-inset': 'inset 0 1px 3px color-mix(in srgb, var(--ezco-mde-fg) 9%, transparent)',
}

/**
 * What `none` is drawn in, per theme: the palette its tokens point at.
 * Declared with the theme (not under the switch) so that the switch has
 * one block for both themes.
 *
 * The steps, as CIELAB lightness (docs/borderless.md has the table and
 * `borderless.test.ts` measures them in the browser): light ground 100,
 * sunken 92.4, raised 95.2; dark ground 13.8 (lifted), sunken 4.7,
 * raised 20.4, overlay 26.3. The note is the brightest (light) or the calm middle
 * (dark) and the chrome recedes from it: the chrome is the deepest tint
 * (7.6 and 9.1 L* from the note), a block inside the note a lighter one
 * of its own in light (4.8) and 6.6 over the note in dark.
 *
 * An overlay in light is the ground's own white, carried by its shadow
 * alone; in dark a black shadow on a dark page shows little, so the
 * overlay is the lightest surface and the shadow only anchors it.
 */
const flatLight: Record<string, string> = {
    // (Both 6.3 L* under the note's white: 4.4 and 4.9 read as timid on
    // a washed panel, the first reader's word. One tint for the chrome
    // and for a card, which never meet.)
    '--ezco-mde-flat-sunken': '#e9e9ed',
    '--ezco-mde-flat-raised': '#f1f1f3',
    // The doodle's sheet: paper, the note's own white, on a 6px mat of
    // the block's tint (dark: the block itself, with no mat).
    '--ezco-mde-flat-sheet': '#ffffff',
    '--ezco-mde-flat-mat': '6px',
    '--ezco-mde-flat-sheet-radius': '5px',
    '--ezco-mde-flat-overlay': '#ffffff',
    // The shown tab in its bar: the note's own white. One pointed at:
    // the field's fill.
    '--ezco-mde-flat-ground': 'var(--ezco-mde-bg-light)',
    '--ezco-mde-flat-tab': 'var(--ezco-mde-flat-ground)',
    // A tab pointed at, and a row or a quiet control pointed at or at
    // rest on the chrome (the search pill, the menu's button): steps
    // that can be seen (they were 13 and 12 levels off the bar).
    '--ezco-mde-flat-tab-hover': 'rgba(0, 0, 0, 0.085)',
    '--ezco-mde-flat-hover': 'rgba(0, 0, 0, 0.085)',
    // A chosen tool on a band of tools: ink strong enough without a ring.
    '--ezco-mde-flat-chosen': 'rgba(0, 0, 0, 0.14)',
    // (The chrome's own tint, so the drawer's rows are the docked
    // panel's: on white the same tint and bar read paler.)
    '--ezco-mde-flat-drawer': 'var(--ezco-mde-flat-sunken)',
    // Ink over whatever the field stands on, so it steps from a bar as
    // it does from the note or a card.
    '--ezco-mde-flat-fill': 'rgba(0, 0, 0, 0.075)',
    '--ezco-mde-flat-control': '#ffffff',
    '--ezco-mde-flat-elevation': '0 14px 36px rgba(0, 0, 0, 0.16), 0 3px 10px rgba(0, 0, 0, 0.10), 0 0 3px rgba(0, 0, 0, 0.10)',
}
const flatDark: Record<string, string> = {
    '--ezco-mde-flat-sunken': '#101011',
    // (Not the code tint, `#2c2c2c`, as in light: at 6.7 L* over the
    // ground a code window was "about one step from the ground and hard
    // to see on an ordinary display" (the operator, m130). 9 L* now, and
    // the overlay moved up to stay 5 over it.)
    '--ezco-mde-flat-raised': '#313133',
    '--ezco-mde-flat-sheet': 'var(--ezco-mde-flat-raised)',
    '--ezco-mde-flat-mat': '0px',
    '--ezco-mde-flat-sheet-radius': '0px',
    '--ezco-mde-flat-overlay': '#3e3e41',
    // The note's ground in `none`: `#1e1e1e` was 14 levels over the bar,
    // "thin for a laptop panel" (the second reader); at `#232325` the
    // frame is 9.1 L* and the shown tab can be the note's own colour,
    // as in light, so the tab joins the page in both themes.
    '--ezco-mde-flat-ground': '#232325',
    '--ezco-mde-flat-tab': 'var(--ezco-mde-flat-ground)',
    // (A step that can be seen, 14 levels off the bar, and still under
    // the shown tab, which is the note's colour: a pointed-at tab must
    // not be the stronger of the two.)
    '--ezco-mde-flat-tab-hover': 'rgba(255, 255, 255, 0.06)',
    '--ezco-mde-flat-hover': 'rgba(245, 245, 245, 0.1)',
    '--ezco-mde-flat-chosen': 'rgba(255, 255, 255, 0.2)',
    '--ezco-mde-flat-drawer': 'var(--ezco-mde-flat-raised)',
    '--ezco-mde-flat-fill': 'rgba(255, 255, 255, 0.08)',
    '--ezco-mde-flat-control': 'rgba(255, 255, 255, 0.08)',
    '--ezco-mde-flat-elevation': '0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.4)',
}

/**
 * The semantic tokens as `none` resolves them. Custom properties only:
 * this object is the whole of the borderless design.
 */
const noneDesign: Record<string, string> = {
    '--ezco-mde-line': 'transparent',
    '--ezco-mde-line-section': 'transparent',
    '--ezco-mde-line-card': 'transparent',
    '--ezco-mde-line-frame': 'transparent',
    '--ezco-mde-line-overlay': 'transparent',
    '--ezco-mde-line-field': 'transparent',
    '--ezco-mde-line-field-hover': 'transparent',
    '--ezco-mde-line-row': 'transparent',
    // (`--ezco-mde-line-strong` is not here: it is the same line in both.)
    // The note's own ground: the theme's in light; lifted in dark.
    '--ezco-mde-bg': 'var(--ezco-mde-flat-ground)',
    '--ezco-mde-surface-sunken': 'var(--ezco-mde-flat-sunken)',
    // For a host's own bar (a title bar it draws itself): the chrome's
    // one tint, so its bar and the editor's side panel are one shell.
    // Set here only: in `lines` a host's bar is the host's.
    '--ezco-mde-surface-host-bar': 'var(--ezco-mde-flat-sunken)',
    '--ezco-mde-surface-panel': 'var(--ezco-mde-flat-sunken)',
    '--ezco-mde-panel-dock': 'auto',
    '--ezco-mde-panel-height': 'var(--ezco-mde-rail-height, 100vh)',
    '--ezco-mde-panel-inset': '8px',
    '--ezco-mde-outline-current-bg': 'color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent)',
    '--ezco-mde-outline-current-fg': 'var(--ezco-mde-fg)',
    '--ezco-mde-outline-current-mark': 'inset 2px 0 0 var(--ezco-mde-accent)',
    '--ezco-mde-outline-current-code': 'var(--ezco-mde-code-bg)',
    '--ezco-mde-files-current-bg': 'color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent)',
    '--ezco-mde-files-current-fg': 'var(--ezco-mde-fg)',
    '--ezco-mde-files-current-mark': 'inset 2px 0 0 var(--ezco-mde-accent)',
    '--ezco-mde-side-tab-shown-bg': 'var(--ezco-mde-flat-tab)',
    '--ezco-mde-side-tab-shown-fg': 'var(--ezco-mde-fg)',
    '--ezco-mde-side-tab-shown-lift': '0 1px 2px rgba(0, 0, 0, 0.14), 0 0 1px rgba(0, 0, 0, 0.12)',
    '--ezco-mde-side-tab-shown-radius': '6px',
    '--ezco-mde-files-current-ring': '0 0 0 1.5px var(--ezco-mde-flat-sunken), 0 0 0 3.5px var(--ezco-mde-accent)',
    '--ezco-mde-outline-radius': 'var(--ezco-mde-row-radius)',
    '--ezco-mde-outline-step-outer': '0rem',
    '--ezco-mde-outline-step-inner': '0.75rem',
    '--ezco-mde-gap-section': '16px',
    '--ezco-mde-surface-drawer': 'var(--ezco-mde-flat-drawer)',
    '--ezco-mde-drawer-inset': '0px',
    '--ezco-mde-surface-tile': 'var(--ezco-mde-flat-fill)',
    '--ezco-mde-line-selected': 'transparent',
    '--ezco-mde-surface-selected': 'color-mix(in srgb, var(--ezco-mde-accent) 7%, var(--ezco-mde-flat-raised))',
    '--ezco-mde-line-shown': 'transparent',
    '--ezco-mde-surface-shown': 'color-mix(in srgb, var(--ezco-mde-accent) 16%, var(--ezco-mde-flat-raised))',
    '--ezco-mde-mark-shown': 'inset 2px 0 0 var(--ezco-mde-accent)',
    '--ezco-mde-surface-band': 'var(--ezco-mde-flat-fill)',
    '--ezco-mde-surface-chosen': 'var(--ezco-mde-flat-chosen)',
    '--ezco-mde-chosen-ring': 'none',
    '--ezco-mde-line-placeholder': 'transparent',
    '--ezco-mde-elevation-button': '0 3px 10px rgba(0, 0, 0, 0.22), 0 0 3px rgba(0, 0, 0, 0.18)',
    '--ezco-mde-elevation-button-hover': '0 4px 14px rgba(0, 0, 0, 0.26), 0 0 3px rgba(0, 0, 0, 0.2)',
    '--ezco-mde-surface-tab': 'transparent',
    '--ezco-mde-surface-tab-shown': 'var(--ezco-mde-flat-tab)',
    '--ezco-mde-surface-tab-hover': 'var(--ezco-mde-flat-tab-hover)',
    // The rows' hover tint, and what the chrome's quiet controls rest
    // in: the design's own step.
    '--ezco-mde-context-menu-item-bg-hover': 'var(--ezco-mde-flat-hover)',
    '--ezco-mde-surface-group': 'var(--ezco-mde-flat-raised)',
    '--ezco-mde-surface-raised': 'var(--ezco-mde-flat-raised)',
    '--ezco-mde-surface-overlay': 'var(--ezco-mde-flat-overlay)',
    '--ezco-mde-surface-field': 'var(--ezco-mde-flat-fill)',
    '--ezco-mde-surface-control': 'var(--ezco-mde-flat-control)',
    '--ezco-mde-line-composing': 'var(--ezco-mde-accent)',
    '--ezco-mde-ring-composing': '0 0 0 1px var(--ezco-mde-accent)',
    '--ezco-mde-surface-field-clear': 'var(--ezco-mde-flat-fill)',
    '--ezco-mde-surface-inset': 'var(--ezco-mde-flat-raised)',
    '--ezco-mde-surface-sheet': 'var(--ezco-mde-flat-sheet)',
    '--ezco-mde-doodle-mat': 'var(--ezco-mde-flat-mat)',
    '--ezco-mde-doodle-sheet-radius': 'var(--ezco-mde-flat-sheet-radius)',
    // The four a code window and a tab strip read, set here only (in
    // `lines` they are invalid on purpose, and codeblock's own theme
    // stands): a code window is a raised card whatever its code theme's
    // ground, a tab's list is a menu, and the list's rule is space.
    '--ezco-mde-surface-code': 'var(--ezco-mde-flat-raised)',
    '--ezco-mde-surface-code-tab': 'transparent',
    '--ezco-mde-surface-code-page': 'var(--ezco-mde-flat-ground)',
    '--ezco-mde-surface-dropdown': 'var(--ezco-mde-flat-overlay)',
    '--ezco-mde-line-code': 'transparent',
    '--ezco-mde-elevation-overlay': 'var(--ezco-mde-flat-elevation)',
    // A card is a tint on the note, not a sheet over it: no shadow.
    '--ezco-mde-elevation-card': 'none',
    '--ezco-mde-elevation-control': '0 1px 2px rgba(0, 0, 0, 0.16), 0 0 1px rgba(0, 0, 0, 0.12)',
    '--ezco-mde-elevation-inset': 'none',
    '--ezco-mde-elevation-tab': '0 1px 2px rgba(0, 0, 0, 0.14), 0 0 1px rgba(0, 0, 0, 0.12)',
    '--ezco-mde-gap-region': '7px',
    '--ezco-mde-gap-fill': 'var(--ezco-mde-flat-sunken)',
}

const darkModeStyles: Record<string, string> = {
    '--ezco-mde-code-bg': 'var(--ezco-mde-code-bg-dark)',
    '--ezco-mde-bg': 'var(--ezco-mde-bg-dark)',
    '--ezco-mde-fg': '#e4e4e7',
    '--ezco-mde-table-bg': 'var(--cm-toolbar-bg-dark)',
    '--ezco-mde-divider': 'rgba(255, 255, 255, 0.14)',
    // Popover surface (block-action / selection menus, link popover, search
    // toolbar + its results). Dark mode keeps the charcoal palette; light mode
    // (in the `:root`/`[data-theme="light"]` block below) uses a light surface
    // so popovers match the editor + the titlebar search field.
    '--ezco-mde-context-menu-bg': '#252525',
    '--ezco-mde-context-menu-bg-hover': '#34343c',
    '--ezco-mde-context-menu-color': '#f5f5f5',
    '--ezco-mde-context-menu-border': 'rgba(245, 245, 245, 0.16)',
    '--ezco-mde-context-menu-item-bg-hover': 'rgba(245, 245, 245, 0.1)',
    '--ezco-mde-context-menu-item-color-muted': 'rgba(245, 245, 245, 0.55)',
    // Toolbar variables (shared with @joinezco/codeblock ToolbarCore)
    '--cm-toolbar-background': '#2a2a2f',
    '--cm-toolbar-color': '#ffffff',
    '--cm-foreground': '#9cdcfe',
    '--cm-search-result-color': '#9cdcfe',
    '--cm-search-result-color-hover': '#ffffff',
    '--cm-search-result-bg-hover': 'rgba(59, 158, 239, 0.30)',
    '--cm-search-result-color-selected': '#ffffff',
    '--cm-search-result-select-bg': '#3b9eef',
    '--cm-command-result-color': '#ffffff',
    '--cm-tooltip-border': '#000000',
    // macOS-style accent blue — links and selected/hovered menu rows. A touch
    // brighter than the light-mode blue for contrast on dark surfaces. The
    // family matches the codeblock search dropdown's blue.
    '--ezco-mde-accent': '#3b9eef',
    '--ezco-mde-accent-fg': '#ffffff',
    '--ezco-mde-link-color': '#54a8f2',
    '--ezco-mde-link-color-hover': '#85c3f7',
    '--ezco-mde-chrome-shadow': '0 6px 20px rgba(0, 0, 0, 0.4), 0 1px 3px rgba(0, 0, 0, 0.3)',
    // What dims the note under a layer drawn over it (the side panel's drawer).
    '--ezco-mde-scrim': 'rgba(0, 0, 0, 0.5)',
    '--ezco-mde-bubble-shadow': '0 1px 3px rgba(0, 0, 0, 0.4), 0 1px 1px rgba(0, 0, 0, 0.25)',
    '--ezco-mde-danger': '#f07171',
    // A suggested insertion's tint (live/workspace.ts, own-suggestions.ts):
    // a green, apart from the comments' amber and the deletions' red.
    '--ezco-mde-suggestion-color': '#4cc38a',
    '--ezco-mde-comment-highlight': '#3c3522',
    '--ezco-mde-comment-highlight-hover': '#4f4323',
    '--ezco-mde-comment-highlight-strong': '#655223',
    '--ezco-mde-comment-highlight-faint': '#282721',
    '--ezco-mde-comment-resolved': '#2a2d31',
    '--ezco-mde-comment-unread': '#86adff',
    '--ezco-mde-comment-action': '#f2c56a',
    '--ezco-mde-comment-quiet': 'color-mix(in srgb, var(--ezco-mde-fg) 60%, var(--ezco-mde-bg))',
    '--ezco-mde-comment-quiet-opacity': '0.5',
    // The designs' tokens (above), where the theme's values are.
    ...flatDark,
    ...linesDesign,
}
/** A code window in the note (`data-fence` on its `.cm-editor`). */
const FENCE_WINDOW = '.ezco-mde .ezco-mde-body .cm-editor[data-fence]'
/** A workspace pane's head (src/lib/workspace): its editor's toolbar as a tab strip. */
const PANE_HEAD = '.ezco-mde-workspace .ezco-mde-pane > .ezco-mde-pane-head'
/** The shown tab's bar in a pane whose tabs are listed in its side panel. */
const SIDE_BAR = '.ezco-mde-workspace .ezco-mde-pane.is-side-tabs > .ezco-mde-pane-head > .ezco-mde-pane-bar'
/** What may follow a tab list in its side panel and so wants a rule over
 *  it: an outline that lists a heading, the files, the links. */
const AFTER_THE_TABS = '~ .ezco-mde-sidebar .ezco-mde-sidebar-link, ~ .ezco-mde-files:not([hidden]), ~ .ezco-mde-links:not([hidden])'
/** A pane's tab bar: the toolbar's panel of the tab shown. */
const BAR_PANEL = `${PANE_HEAD} > .ezco-mde-pane-bar > .cm-toolbar-panel.ezco-mde-toolbar.ezco-mde-tabbar`

/**
 * A window's tab strip: codeblock's (`tabStripStyles`, panels/tab-strip.ts),
 * the one look every strip shares, under the editor's own scopes so it wins
 * over the title bar's pill rules. `S` is the window (a fence's `.cm-editor`,
 * a workspace pane's head) and `panel` its toolbar's panel; the window maps
 * the strip's variables (`--cm-tab-*`) onto the chrome's. What differs here
 * is only the editor's: the bar on the note's surface, the plain fence's
 * muted placeholder. `gutter`: a code window's first tab keeps the code's
 * gutter column; a pane's tabs have none and never move.
 */
function windowTabStrip(S: string, panel: string, gutter: boolean): Record<string, Record<string, string | number>> {
    const rules = tabStripStyles(S, panel, { gutter })
    return {
        ...rules,
        [panel]: { ...rules[panel], '--cm-toolbar-background': 'var(--ezco-mde-bg)' },
        // A plain fence's field at rest says `text` (`blankLabel`), muted: a
        // label, not a name the fence is written with.
        [`${S} .cm-toolbar-input::placeholder`]: {
            color: 'var(--ezco-mde-toolbar-muted, var(--ezco-mde-context-menu-item-color-muted))',
        },
        // A tab holding the keyboard's focus wears the accent's ring. The
        // strip drew a focused tab exactly as a pointed-at one (a fill,
        // `outline: none`): nothing said where the keyboard was, and in
        // `none` that fill is as strong as the shown tab's pill. In both
        // designs (it was missing in both).
        [`${S} .cm-toolbar-tab:focus-visible`]: {
            outline: '2px solid var(--ezco-mde-accent)',
            'outline-offset': '-2px',
        },
    }
}

/** The strip's variables (codeblock's `--cm-tab-*`) from the chrome's. */
const TAB_VARIABLES = {
    '--cm-tab-border': 'var(--ezco-mde-cb-tab-border)',
    '--cm-toolbar-focus': 'var(--ezco-mde-accent)',
    '--cm-tab-tint': 'var(--ezco-mde-cb-tab-tint)',
    '--cm-tab-col': 'var(--ezco-mde-cb-col)',
    '--cm-tab-lineno': 'var(--ezco-mde-cb-lineno)',
    '--cm-tab-gcol': 'var(--ezco-mde-cb-gcol)',
    '--cm-tab-glineno': 'var(--ezco-mde-cb-glineno)',
    '--cm-tab-shadow': 'var(--ezco-mde-elevation-overlay)',
    // Set only where the design names them (`none`): left invalid, the
    // strip's own fallbacks stand (the list on the tab's surface, its
    // separator in the strip's ink), which is `lines`.
    '--cm-tab-list-bg': 'var(--ezco-mde-surface-dropdown)',
    '--cm-search-separator': 'var(--ezco-mde-line-code)',
}

export const styleModule: StyleModule = new StyleModule({
    ':root[data-theme="dark"], [data-theme="dark"] .ezco-mde, .ezco-mde[data-theme="dark"]': darkModeStyles,
    // `system` theme (no explicit `data-theme`): follow the OS. Apply to
    // `:root` as well as the editor so that chrome rendered OUTSIDE the editor
    // (block-action / selection menus, link popover — all appended to body)
    // and host containers (e.g. the demo window) pick up the dark vars too.
    // An explicit `[data-theme]` still wins by specificity.
    '@media (prefers-color-scheme: dark)': {
        // The base light vars live on `:root` and are declared *later* in this
        // module, so a plain `:root` selector here would lose the same-specificity
        // cascade tie and system dark mode would render light (white editor bg).
        // `:root:not([data-theme="light"])` outranks the base `:root` so the OS
        // preference wins — while still letting an explicit `data-theme="light"`
        // override the OS. The editor body and body-appended chrome (menus,
        // popovers) inherit these custom properties from :root.
        ':root:not([data-theme="light"])': darkModeStyles
    },
    // Width-constrained screens need every pixel of horizontal real
    // estate, so the editor's left gutter (which only exists to give
    // the block-action indicator a strip to live in) collapses to
    // zero. Above 640px it returns to the comfortable 4px breathing
    // room the indicator's rendering depends on for visual alignment.
    '@media (min-width: 640px)': {
        '.ezco-mde-body': {
            'padding-left': '4px',
        }
    },
    // ─────────────────────────────────────────────────────────────
    // Editor shell. `.ezco-mde` is the parent that lays out the default chrome:
    // a (stationary) toolbar slot above a content row of [navbar | block-action
    // gutter | editable]. Empty slots collapse (toolbar mounted elsewhere, or no
    // outline). A consumer bounds the height + makes `.ezco-mde-content` scroll
    // to pin the toolbar while only the body scrolls.
    // ─────────────────────────────────────────────────────────────
    // Both may shrink below their content's widest word (a long URL, a
    // package name in a heading): it wraps inside the column instead of
    // widening the editor past its host.
    '.ezco-mde': {
        display: 'flex',
        'flex-direction': 'column',
        'min-height': 0,
        'min-width': 0,
        flex: 1,
    },
    '.ezco-mde-content': {
        display: 'flex',
        'flex-direction': 'row',
        'align-items': 'stretch',
        // The row (the rail, the gutter, the note's column, the comments)
        // centred as one in a wider host: the gutter keeps to the note's
        // edge, and what is left over goes to the sides.
        'justify-content': 'center',
        'min-height': 0,
        'min-width': 0,
        flex: 1,
        // Establish a stacking context so embedded codeblocks' internal z-indexes
        // (their sticky panel header uses z-index: 200) stay confined to the
        // content region and can't paint over chrome pinned in the toolbar slot
        // above (e.g. the search results dropdown when the toolbar is pinned).
        position: 'relative',
        'z-index': 0,
    },
    // The note's column keeps its place in a wide row whatever stands
    // beside it (m5: "the horizontal position ... should be the same when
    // opening different Markdown files", with an outline or without). The
    // row is centred as one, so the rail (220px, the outline or the file
    // tree) once pushed the note 110px when it came, and a comments panel
    // half its width the other way. The lead's rule (m5 fix round): while
    // the note is at its max width its place is fixed as if the rail's room
    // were reserved on the start side, whether this note has an outline or
    // not; only a window too narrow for the rail's room and the whole note
    // gives the reservation up (the note narrows then, as before). So:
    //
    // - `::before`, start side: the rail's room while the rail is not
    //   drawn (`--ezco-mde-rail-reserve` less `--ezco-mde-rail-shown`, by
    //   `:has`; no reserve in an editor that has no rail), and what the
    //   comments panel (`--ezco-mde-comments-balance`, set on the row by
    //   comment-margin.ts as it sizes the panel) is wider than the rail.
    // - `::after`, end side: the centring's balance, the rail's room less
    //   the panel's.
    //
    // The balance gives way first (`flex-shrink` 1e8), then the reserve
    // (1e5), then the note (its basis the measure); the panel's room
    // (comment-margin.ts `room()`) counts children only, never these.
    '.ezco-mde-content::before, .ezco-mde-content::after': {
        content: '""',
        'flex-grow': 0,
        'min-width': 0,
    },
    '.ezco-mde-content::before': {
        order: -1,
        'flex-shrink': 100000,
        'flex-basis': 'calc(var(--ezco-mde-rail-reserve, 0px) - var(--ezco-mde-rail-shown, 0px) + max(0px, calc(var(--ezco-mde-comments-balance, 0px) - var(--ezco-mde-rail-reserve, 0px))))',
    },
    '.ezco-mde-content::after': {
        order: 99,
        'flex-shrink': 100000000,
        'flex-basis': 'max(0px, calc(var(--ezco-mde-rail-reserve, 0px) - var(--ezco-mde-comments-balance, 0px)))',
    },
    '.ezco-mde-content:has(> .ezco-mde-rail)': {
        '--ezco-mde-rail-reserve': 'var(--ezco-mde-rail-width)',
    },
    '.ezco-mde-content:has(> .ezco-mde-rail:not(.is-collapsed) > :not([hidden], .ezco-mde-sidebar--empty))': {
        '--ezco-mde-rail-shown': 'var(--ezco-mde-rail-width)',
    },
    // A file shown as code takes the whole row: nothing to balance.
    '.ezco-mde--code-file .ezco-mde-content::before, .ezco-mde--code-file .ezco-mde-content::after': {
        display: 'none',
    },
    // Sits above the content's stacking context so a pinned toolbar (and its
    // results dropdown) is never occluded by body content scrolling beneath it.
    '.ezco-mde-toolbar-slot': {
        flex: 'none',
        position: 'relative',
        'z-index': 1,
    },
    // The editor's own place for the toolbar holds the indicators too
    // (ui/chrome-end.ts, when the host names no place for them): in a row,
    // right of the pill and level with it, never inside it.
    '.ezco-mde-toolbar-slot:has(> .ezco-mde-chrome-end), .ezco-mde-toolbar-slot:has(> .ezco-mde-chrome-start)': {
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
    },
    '.ezco-mde-nav': {
        flex: 'none',
    },
    // The rail (extensions/rail.ts): the column the outline and the file tree
    // share, the editor's or the host's. The rail is what stays in view as the
    // note scrolls, no taller than the scroll area it is in (the height is kept
    // by script); its panels stack inside it. Pinned on their own, the panels
    // would pin to the same place and cover each other.
    '.ezco-mde-rail': {
        flex: 'none',
        'align-self': 'flex-start',
        position: 'sticky',
        top: 0,
        // Over the gutter beside it (its glyphs are at 4, the indicator at 5).
        'z-index': 6,
        'box-sizing': 'border-box',
        'max-height': 'var(--ezco-mde-rail-height, 100vh)',
        'overflow-y': 'auto',
    },
    '.ezco-mde-rail > .ezco-mde-sidebar, .ezco-mde-rail > .ezco-mde-files': {
        position: 'static',
        'max-height': 'none',
        'overflow-y': 'visible',
    },
    // The tree's "+" stands at the tree's own top (it is the tree's
    // positioning box), not the rail's, over the outline.
    '.ezco-mde-rail > .ezco-mde-files': {
        position: 'relative',
    },
    // A rail whose panels are all hidden (the tree closed, no outline) takes
    // no room: nothing shows until asked for.
    '.ezco-mde-rail:not(:has(> :not([hidden]))), .ezco-mde-files[hidden], .ezco-mde-links[hidden]': {
        display: 'none',
    },
    // The side panel put away (extensions/rail.ts, `layout.sidePanel`): the
    // rail takes no room and draws nothing. The note keeps its column (the
    // reserve above), so nothing moves when the panel goes or comes.
    '.ezco-mde-rail.is-collapsed': {
        display: 'none',
    },
    // What shows and hides it: a button at the chrome's start
    // (ui/chrome-end.ts), before the toolbar's field; in a workspace, at
    // the start of the pane's bar before its first tab. Outside the panel,
    // so it stands in one place in both states and covers no row of it.
    '.ezco-mde-chrome-start': {
        display: 'inline-flex',
        'align-items': 'center',
        flex: 'none',
        'margin-inline-end': '6px',
    },
    '.ezco-mde-chrome-start:not(:has(> :not([hidden])))': {
        display: 'none',
    },
    '.ezco-mde-side-toggle': {
        'box-sizing': 'border-box',
        width: '28px',
        height: '22px',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: 0,
        border: 0,
        'border-radius': '6px',
        background: 'transparent',
        // The ink of the bar's "+", a little under the tab names'.
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 70%, transparent)',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-side-toggle[hidden]': {
        display: 'none',
    },
    '.ezco-mde-side-toggle:hover, .ezco-mde-side-toggle.is-open': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-side-toggle:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '-2px',
    },
    '.ezco-mde-side-toggle > svg': {
        display: 'block',
        width: '16px',
        height: '16px',
    },
    // The glyph's side column is filled while the panel is shown.
    '.ezco-mde-side-toggle .fill': {
        opacity: 0,
        transition: 'opacity 120ms ease-out',
    },
    '.ezco-mde-side-toggle[aria-pressed="true"] .fill': {
        opacity: 0.42,
    },
    // The block-action indicator's column — a fixed width so the indicator never
    // overlaps the navbar or the prose; `position: relative` is the positioning
    // context for the absolutely-positioned button.
    '.ezco-mde-gutter': {
        flex: 'none',
        width: '48px',
        position: 'relative',
    },
    // A full-file code editor (a non-prose file swapped in by the filesystem
    // extension) carries its own line-number gutter, so the block-action gutter
    // is redundant — hide it while such a file is shown (the wrapper carries
    // `--code-file` for the duration).
    '.ezco-mde--code-file .ezco-mde-gutter': {
        display: 'none',
    },
    // The annotation column (comment-gutter.ts), right of the note: what is
    // said about a line from beside it (a comment's mark on the line its
    // text starts on). As wide as a mark; `position: relative` for the marks.
    '.ezco-mde-annotations': {
        flex: 'none',
        width: '32px',
        position: 'relative',
    },
    '.ezco-mde--code-file .ezco-mde-annotations': {
        display: 'none',
    },
    // A file shown as code has nothing beside it (no gutter, no comments)
    // and no measure to keep: it takes the editor's whole width.
    '.ezco-mde--code-file .ezco-mde-body-host': {
        'max-width': 'none',
    },
    // Frame the embedded/standalone codeblock tooltips (LSP hover, autocomplete,
    // diagnostics) like the editor's own dropdowns (block-action / slash menus)
    // rather than the codeblock's default 2px-border look: a 1px themed border,
    // the menu's radius + shadow, and a touch of padding. Driven by the same
    // `--ezco-mde-context-menu-*` vars, so a consumer restyles tooltips + menus
    // together. The `--cm-tooltip-border` alias keeps the codeblock's own
    // tooltip parts (e.g. the pointer/arrow) on the same colour.
    '.ezco-mde .cm-tooltip': {
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '6px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        '--cm-tooltip-border': 'var(--ezco-mde-line-overlay)',
    },
    // The codeblock's right-click menu (context-menu/menu.ts copies these
    // onto it, since it lives on <body>): the same frame as the editor's own
    // menus — surface, hairline, corners, inset, shadow, rounded rows — in
    // the codeblock's monospace, as its toolbar and dropdown are.
    '.ezco-mde .cm-editor': {
        '--cm-menu-background': 'var(--ezco-mde-surface-overlay)',
        '--cm-menu-color': 'var(--ezco-mde-context-menu-color)',
        '--cm-menu-border': '1px solid var(--ezco-mde-line-overlay)',
        '--cm-menu-radius': '6px',
        '--cm-menu-padding': '4px',
        '--cm-menu-shadow': 'var(--ezco-mde-elevation-overlay)',
        '--cm-menu-item-padding': '4px 8px',
        '--cm-menu-item-radius': '4px',
        '--cm-menu-divider': 'var(--ezco-mde-line-row)',
        '--cm-menu-divider-margin': '4px 2px',
        '--cm-menu-divider-opacity': '1',
    },
    // Autocomplete list: inset its rows from the rounded frame like a menu, and
    // round the active row so it doesn't square off against the border.
    '.ezco-mde .cm-tooltip.cm-tooltip-autocomplete > ul': {
        padding: '4px',
    },
    '.ezco-mde .cm-tooltip.cm-tooltip-autocomplete > ul > li': {
        'border-radius': '4px',
    },
    // The note's column: as wide as there is room for, up to the measure
    // (the gutter beside it, the comments past it; comment-margin.ts reads
    // this `max-width` as what the note keeps for itself).
    '.ezco-mde-body-host': {
        // From the measure, not from its content: a flex item shrinks in
        // proportion to its base size, and a note's content (a paragraph
        // laid on one line) is thousands of pixels wide, so the row's
        // balancing spacers (above) once gave way only in part and the
        // note narrowed beside a panel with room for both (m5).
        flex: '1 1 var(--ezco-mde-measure)',
        'min-width': 0,
        'max-width': 'var(--ezco-mde-measure)',
        // What floats over the note (a comment card, a model's answer) is
        // placed against the note's column.
        position: 'relative',
        // A flex column so the editable can grow to fill the host's height: that
        // gives a click target below a short document, so clicking the empty area
        // places the caret instead of only the lines of text being clickable.
        display: 'flex',
        'flex-direction': 'column',
    },
    '.ezco-mde-body-host > .ezco-mde-body': {
        width: '100%',
        'box-sizing': 'border-box',
    },
    // The note's right edge keeps off the row's when nothing stands right of
    // it (no annotation column, no comments): at a width under the measure
    // the column shrinks to the row's edge, and paragraphs, code windows and
    // cards touched the window's. On the host's content box, so the measure
    // stays the text's: centred in a wide row the column is the same width
    // and the row 8px wider, which the centring takes up unseen. (With
    // comments on, the annotation column is that inset.)
    // (A file shown as code hides the annotation column but keeps it in the
    // row: the host is not the last child then, and the inset is its own.)
    '.ezco-mde-body-host:last-child, .ezco-mde--code-file .ezco-mde-body-host': {
        'padding-right': '8px',
    },
    // Empty slots take no space (toolbar mounted elsewhere; outline disabled).
    '.ezco-mde-nav:empty, .ezco-mde-toolbar-slot:empty': {
        display: 'none',
    },
    ':root, :root[data-theme="light"], [data-theme="light"] .ezco-mde, .ezco-mde[data-theme="light"]': {
        // Light/dark mode vars
        '--ezco-mde-code-bg-light': '#f1f1f1',
        '--ezco-mde-code-bg-dark': '#2c2c2c',
        '--ezco-mde-bg-light': '#ffffff',
        '--ezco-mde-bg-dark': '#1e1e1e',
        // macOS-style accent blue — links and selected/hovered menu rows,
        // matching the codeblock search dropdown's blue (was an indigo/purple).
        '--ezco-mde-accent': '#2490e9',
        '--ezco-mde-accent-fg': '#ffffff',
        '--ezco-mde-link-color': '#2490e9',
        '--ezco-mde-link-color-hover': '#1a6fbf',
        // The note's face: Source Serif 4 when the page has it (the package
        // ships it: import `@joinezco/markdown-editor/fonts.css`), the
        // system serif otherwise. A host sets this to use its own; a face
        // is fetched only once text is set in it, so one that does never
        // downloads ours.
        '--ezco-mde-font': '"Source Serif 4", system-ui, Georgia, serif',
        // The chrome's type and shadow: every panel, menu, card and popover
        // the editor draws around the note shares them, so a host retheming
        // one rethemes all.
        '--ezco-mde-chrome-font': 'Inter, system-ui, -apple-system, sans-serif',
        '--ezco-mde-chrome-shadow': '0 4px 16px rgba(0, 0, 0, 0.13), 0 1px 3px rgba(0, 0, 0, 0.07)',
        '--ezco-mde-scrim': 'rgba(0, 0, 0, 0.22)',
        // A row of the chrome's lists (a menu's item, the file tree's
        // entry): its padding, its corner, and the inset of the list that
        // holds it. One set, so the lists are one idiom (m8 C5).
        '--ezco-mde-row-pad-y': '7px',
        '--ezco-mde-row-pad-x': '10px',
        '--ezco-mde-row-radius': '4px',
        '--ezco-mde-row-inset': '4px',
        // What lifts a comment bubble, and the chips under it, off the note:
        // lighter than the chrome's, since there are several at once.
        '--ezco-mde-bubble-shadow': '0 1px 3px rgba(0, 0, 0, 0.08), 0 1px 1px rgba(0, 0, 0, 0.04)',
        // Meaning colours: something wrong (a missing footnote, a deletion),
        // something to look at (a conflict, an orphaned comment; the
        // warning callout's colour), and commented text.
        '--ezco-mde-danger': '#d33',
        '--ezco-mde-warning': '#ff9100',
        '--ezco-mde-comment-color': '#f5b400',
        '--ezco-mde-suggestion-color': '#1f9d55',
        // Comments in the line (the study "In the line"): amber is for the
        // commented text alone (its tint; deeper hovered; deepest for the
        // thread open; faint for the others while one is), grey for a
        // resolved one's; blue says a thread holds what you have not read;
        // ink (the note's own colour) is a tag's open state; the amber's
        // own ink names a card's actions.
        '--ezco-mde-comment-highlight': '#fff1c4',
        '--ezco-mde-comment-highlight-hover': '#ffe7a1',
        '--ezco-mde-comment-highlight-strong': '#ffdf84',
        '--ezco-mde-comment-highlight-faint': '#fff8e3',
        '--ezco-mde-comment-resolved': '#ebedf1',
        '--ezco-mde-comment-unread': '#2e63d6',
        '--ezco-mde-comment-action': '#8a5a05',
        // A panel card at rest: the note's ink, receded.
        '--ezco-mde-comment-quiet': 'color-mix(in srgb, var(--ezco-mde-fg) 60%, var(--ezco-mde-bg))',
        // How faint a panel card whose words are out of the frame is.
        '--ezco-mde-comment-quiet-opacity': '0.55',
        // Writers in a live note (live/live.ts): a tint each, from the
        // theme's own colours, so they follow it.
        // Not the comments' colour nor the danger colour: a suggestion's
        // insertion and deletion are drawn in those.
        '--ezco-mde-author-0': 'var(--ezco-mde-accent)',
        '--ezco-mde-author-1': 'var(--ezco-mde-warning)',
        '--ezco-mde-author-2': 'color-mix(in srgb, var(--ezco-mde-accent) 50%, var(--ezco-mde-warning))',
        '--ezco-mde-author-3': 'color-mix(in srgb, var(--ezco-mde-accent) 55%, var(--ezco-mde-fg))',
        '--ezco-mde-author-4': 'color-mix(in srgb, var(--ezco-mde-warning) 55%, var(--ezco-mde-fg))',
        '--ezco-mde-author-5': 'color-mix(in srgb, color-mix(in srgb, var(--ezco-mde-accent) 30%, var(--ezco-mde-warning)) 65%, var(--ezco-mde-fg))',
        // List decoration gutter — the shared column every list item reserves
        // on its left for its marker/checkbox; text starts after it. Sized to
        // fit the checkbox with a small gap, kept tight to avoid excess space.
        // `list-line` is one text line's box height (used to vertically centre
        // the checkbox on the first line).
        '--ezco-mde-list-gutter': '1.05em',
        '--ezco-mde-list-line': 'calc(var(--ezco-mde-text-base) * var(--ezco-mde-leading-relaxed))',
        '--ezco-mde-checkbox-size': '0.9em',
        // Mid-grey so the indicator reads on both light and dark surfaces —
        // the block-action button renders OUTSIDE `.ezco-mde`, so it can't
        // pick up the editor's theme-scoped vars (the old near-white value
        // was invisible on a light editor).
        '--ezco-mde-block-indicator-color': 'rgba(120, 120, 120, 0.4)',
        '--ezco-mde-block-action-btn-color': 'rgba(120, 120, 120, 0.9)',
        '--ezco-mde-block-action-btn-bg': 'rgba(245, 245, 245, 0.05)',
        '--ezco-mde-block-action-btn-bg-hover': 'rgba(245, 245, 245, 0.12)',
        // Context-menu theming — the shared surface for every floating chrome
        // element: the block-action / selection menus, the link popover, the
        // selection affordance button, and the search toolbar + its results
        // dropdown. Light mode uses a light elevated surface with dark text (so
        // popovers match the editor + the titlebar search field); dark mode
        // (darkModeStyles, above) keeps the charcoal palette. Decoupled from
        // the codeblock's monospace toolbar vars.
        '--ezco-mde-context-menu-bg': '#ffffff',
        '--ezco-mde-context-menu-bg-hover': '#f0f0f3',
        '--ezco-mde-context-menu-color': '#1d1d1f',
        '--ezco-mde-context-menu-border': 'rgba(0, 0, 0, 0.12)',
        '--ezco-mde-context-menu-item-bg-hover': 'rgba(0, 0, 0, 0.06)',
        '--ezco-mde-context-menu-item-color-muted': 'rgba(0, 0, 0, 0.5)',

        // Typography scale based on perfect fourth ratio (1.333)
        '--ezco-mde-type-ratio': '1.25',
        '--ezco-mde-base-font-size': '1.25rem',
        '--ezco-mde-base-line-height': '1.5',
        
        // Font sizes using modular scale
        '--ezco-mde-text-xs': 'calc(var(--ezco-mde-base-font-size) / var(--ezco-mde-type-ratio))',
        '--ezco-mde-text-sm': 'calc(var(--ezco-mde-text-xs) * var(--ezco-mde-type-ratio))',
        '--ezco-mde-text-base': 'var(--ezco-mde-base-font-size)',
        // The note's text column: some seventy-five characters of the base
        // type. A host that wants another measure sets this (`80ch`, `100%`).
        '--ezco-mde-measure': 'calc(var(--ezco-mde-text-base) * 38)',
        // The rail's panels (the outline, the file tree), and the room kept
        // right of the row to balance them (the note's column stays put).
        '--ezco-mde-rail-width': '220px',
        '--ezco-mde-text-lg': 'calc(var(--ezco-mde-text-base) * var(--ezco-mde-type-ratio))',
        '--ezco-mde-text-xl': 'calc(var(--ezco-mde-text-lg) * var(--ezco-mde-type-ratio))',
        '--ezco-mde-text-2xl': 'calc(var(--ezco-mde-text-xl) * var(--ezco-mde-type-ratio))',
        '--ezco-mde-text-3xl': 'calc(var(--ezco-mde-text-2xl) * var(--ezco-mde-type-ratio))',
        '--ezco-mde-text-4xl': 'calc(var(--ezco-mde-text-3xl) * var(--ezco-mde-type-ratio))',
        
        // Line heights based on modular scale - inversely related to font size for better readability
        '--ezco-mde-line-ratio': '1', // Smaller ratio for line height progression
        '--ezco-mde-leading-loose': 'calc(var(--ezco-mde-base-line-height) * var(--ezco-mde-line-ratio))',
        '--ezco-mde-leading-relaxed': 'var(--ezco-mde-base-line-height)',
        '--ezco-mde-leading-normal': 'calc(var(--ezco-mde-base-line-height) / var(--ezco-mde-line-ratio))',
        '--ezco-mde-leading-snug': 'calc(var(--ezco-mde-leading-normal) / var(--ezco-mde-line-ratio))',
        '--ezco-mde-leading-tight': 'calc(var(--ezco-mde-leading-snug) / var(--ezco-mde-line-ratio))',

        // Default to light mode, overridden by media query
        '--ezco-mde-code-bg': 'var(--ezco-mde-code-bg-light)',
        '--ezco-mde-bg': 'var(--ezco-mde-bg-light)',
        '--ezco-mde-fg': '#1d1d1f',
        '--ezco-mde-table-bg': 'var(--cm-toolbar-bg-light)',
        '--ezco-mde-divider': 'rgba(0, 0, 0, 0.12)',

        // Toolbar variables (shared with @joinezco/codeblock ToolbarCore)
        '--cm-font-family': 'Menlo, Monaco, Consolas, "Andale Mono", "Ubuntu Mono", "Courier New", monospace',
        '--cm-icon-font-family': '"UbuntuMono NF", var(--cm-font-family)',
        '--cm-toolbar-bg-light': '#f3f3f3',
        '--cm-toolbar-bg-dark': '#2a2a2f',
        '--cm-toolbar-background': 'var(--cm-toolbar-bg-light)',
        '--cm-toolbar-color': '#000000',
        '--cm-foreground': '#383a42',
        '--cm-search-result-color': '#383a42',
        '--cm-search-result-color-hover': '#000000',
        '--cm-search-result-bg-hover': 'rgba(36, 144, 233, 0.30)',
        '--cm-search-result-color-selected': '#ffffff',
        '--cm-search-result-select-bg': '#2490e9',
        '--cm-command-result-color': '#000000',
        '--cm-tooltip-border': '#c8c8c8',
        // The designs' tokens (the head of this file), where the theme's
        // values are.
        ...flatLight,
        ...linesDesign,
    },
    // The switch. After both themes' blocks and no more specific than
    // they are, so it wins by order; custom properties only.
    [`:root[${BORDERS_ATTRIBUTE}="none"], [${BORDERS_ATTRIBUTE}="none"] .ezco-mde, .ezco-mde[${BORDERS_ATTRIBUTE}="none"]`]: noneDesign,
    '.ezco-mde-body': {

        // Grow to fill the (flex-column) body host so the whole area is a click
        // target — clicking below a short document still lands the caret in it —
        // while never shrinking below the document's own height.
        flex: '1 0 auto',

        // Base editor styles. The background stays transparent (the host
        // container supplies `--ezco-mde-bg`), but we set the prose text
        // colour so it flips with the theme instead of inheriting the page's
        // — otherwise dark mode would be near-black text on a dark surface.
        'background': 'transparent',
        'color': 'var(--ezco-mde-fg)',
        'font-family': 'var(--ezco-mde-font)',

        // `break-spaces` preserves trailing whitespace at the end of a
        // line, where PM's default `pre-wrap` would otherwise collapse
        // it visually. This is load-bearing for the `InlineCodeExit`
        // extension's ArrowRight handler: when a code run is the last
        // thing in a paragraph, the handler inserts a plain space
        // outside the mark and parks the caret on it — but if the
        // browser collapses that space, the visible caret slips back
        // inside the `<code>` element and the next typed character is
        // absorbed into the code mark (because PM's DOM observer reads
        // marks straight off the resulting DOM node, not from
        // `storedMarks`).
        'white-space': 'break-spaces',

        '& a': {
            color: 'var(--ezco-mde-link-color)',
            'text-decoration': 'inherit',
        },

        '& a:hover': {
            color: 'var(--ezco-mde-link-color-hover)',
            cursor: 'pointer',
        },

        // Wikilinks (extensions/wikilink.ts): the link colour, and a link whose
        // note does not exist yet is dimmed with a dotted underline — still
        // followable (following it creates the note).
        '& .ezco-mde-wikilink': {
            color: 'var(--ezco-mde-link-color)',
            cursor: 'pointer',
            'border-radius': '3px',
        },
        '& .ezco-mde-wikilink.is-unresolved': {
            opacity: 0.6,
            'text-decoration': 'underline dotted',
            'text-underline-offset': '0.2em',
        },
        '& .ezco-mde-wikilink.ProseMirror-selectednode': {
            outline: '2px solid var(--ezco-mde-accent)',
            'outline-offset': '1px',
        },

        // Block-level vertical rhythm uses *top-only* margins driven by
        // the `& > * + *` rules near the bottom of this block: each
        // element declares its own size/weight/font here, but spacing
        // between two adjacent blocks is owned by the *transition*
        // (the `+` rule), not by either block alone. That means
        // converting a paragraph to a list, a heading to a paragraph,
        // etc. doesn't shift surrounding layout, and the last block
        // always sits flush at the document's bottom edge.
        '& h1': {
            'font-size': 'var(--ezco-mde-text-4xl)',
            'line-height': 'var(--ezco-mde-leading-tight)',
            margin: 0,
            'font-weight': 'bold',
        },
        '& h2': {
            'font-size': 'var(--ezco-mde-text-3xl)',
            'line-height': 'var(--ezco-mde-leading-tight)',
            margin: 0,
            'font-weight': 'bold',
        },
        '& h3': {
            'font-size': 'var(--ezco-mde-text-2xl)',
            'line-height': 'var(--ezco-mde-leading-snug)',
            margin: 0,
            'font-weight': 'bold',
        },
        '& h4': {
            'font-size': 'var(--ezco-mde-text-xl)',
            'line-height': 'var(--ezco-mde-leading-snug)',
            margin: 0,
            'font-weight': 'bold',
        },
        '& h5': {
            'font-size': 'var(--ezco-mde-text-lg)',
            'line-height': 'var(--ezco-mde-leading-normal)',
            margin: 0,
            'font-weight': 'bold',
        },
        '& h6': {
            'font-size': 'var(--ezco-mde-text-base)',
            'line-height': 'var(--ezco-mde-leading-normal)',
            margin: 0,
            'font-weight': 'bold',
        },
        '& p': {
            'font-size': 'var(--ezco-mde-text-base)',
            'line-height': 'var(--ezco-mde-leading-relaxed)',
            margin: 0,
        },
        '& blockquote': {
            'font-size': 'var(--ezco-mde-text-base)',
            'line-height': 'var(--ezco-mde-leading-relaxed)',
            margin: 0,
            padding: '0 1em',
            'border-left': '4px solid #ddd',
        },
        // Multi-paragraph quotes: keep the inter-paragraph rhythm.
        '& blockquote > * + *': {
            'margin-top': '1em',
        },
        '& small': {
            'font-size': 'var(--ezco-mde-text-sm)',
            'line-height': 'var(--ezco-mde-leading-normal)',
        },

        // Codeblock styles. No box border — the code surface is set apart by
        // its own background + the surrounding vertical spacing, not a line.
        // `overflow: visible` (rather than hidden) lets the toolbar's search
        // dropdown extend past the bottom of a short codeblock instead of
        // being clipped to the editor box — the code itself still scrolls
        // within `.cm-scroller`, so nothing else spills.
        '& .cm-editor': {
            margin: 0,
            border: 'none',
            overflow: 'visible',
            outline: 'none',
        },
        // The codeblock toolbar + its results dropdown blend with the
        // codeblock's own background (`--cm-background`) in BOTH themes. The
        // codeblock's dark theme re-points `--cm-toolbar-background` to a
        // lighter grey *directly on* `[data-theme='dark'] .cm-toolbar-panel`
        // (specificity 0,2,0), which beats the value we set on `.cm-editor`
        // (it's a direct rule on the panel, not inheritance). The extra
        // `.cm-toolbar-panel` selector below (0,4,0) wins it back so dark
        // matches light; the dropdown (a child of the panel) inherits it.
        '& .cm-editor[data-theme], & .cm-editor[data-theme] .cm-toolbar-panel': {
            '--cm-toolbar-background': 'var(--cm-background)',
        },

        // Inline code styles
        '& > :not(.cm-editor) code': {
            'font-family': 'monospace',
            background: 'var(--ezco-mde-code-bg)',
            padding: '0.1em 0.3em',
            'border-radius': '3px',
            '-webkit-box-decoration-break': 'clone',
            'box-decoration-break': 'clone',
        },
        // Table styles. (The `tableWrapper` selector was previously
        // written `&.tableWrapper`, which compounds on `.ezco-mde`
        // itself and never matches the ProseMirror-emitted wrapper —
        // fixed here to `& .tableWrapper`.)
        '& .tableWrapper': {
            margin: 0,
            'overflow-x': 'auto'
        },
        // No outer table border — rows are separated by internal horizontal
        // dividers only (and the header by its weight), so the table reads as
        // content rather than a boxed grid.
        '& table': {
            "border-collapse": "collapse",
            "width": "100%",
            margin: 0,
            border: 'none',
            overflow: 'hidden',
            'table-layout': 'fixed',

            '& > .column-resize-handle': {
                'background-color': 'red',
                bottom: '-2px',
                'pointer-events': 'none',
                position: 'absolute',
                right: '-2px',
                top: 0,
                width: '4px',
            },
            '& th': {
                'font-weight': 'bold',
                'text-align': 'left',
            },
            // Internal row dividers, no last-row line, no vertical lines.
            '& tr': {
                'border-bottom': '1px solid var(--ezco-mde-divider)',
            },
            '& tr:last-child': {
                'border-bottom': 'none',
            },
            '& th, & td': {
                border: 'none',
                padding: '0.4em 0.7em',
                'vertical-align': 'top',
                position: 'relative',
            },
            // Flush the first column with the text column to the left.
            '& th:first-child, & td:first-child': {
                'padding-left': 0,
            },
        },
        '& .selectedCell::after': {
            'z-index': 2,
            position: 'absolute',
            content: '""',
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            background: 'rgba(0, 123, 255, 0.1)',
            'pointer-events': 'none',
        },
        '&.resize-cursor': {
            '&': {
                cursor: 'ew-resize',
            },
            cursor: 'col-resize',
        },
        // ─────────────────────────────────────────────────────────────
        // Lists — one uniform model for every type so that, at every nesting
        // level, all decorations (bullet / number / dash / checkbox) share a
        // start-x and all item text shares a start-x. (See
        // list-alignment.test.ts, which pins this with adjacent + nested lists
        // of all four types.)
        //
        // Each item reserves a fixed decoration gutter on its left
        // (`--ezco-mde-list-gutter`, sized to fit the widest decoration — the
        // checkbox — kept as tight as possible to avoid "excess space" and to
        // minimise the shift when a typed "1. "/"- " becomes a list). The
        // decoration is pinned to the item's left edge: an absolutely
        // positioned `::before` for bullet/ordered/dash, the checkbox
        // `<label>` for tasks. Native `::marker` isn't used — `outside`
        // markers right-align to the text (so "•" and "10." get different
        // start-x) and `inside` markers shift the text.
        // ─────────────────────────────────────────────────────────────
        '& ul, & ol, & menu': {
            padding: 0,
            margin: 0,
            'font-size': 'var(--ezco-mde-text-base)',
            'line-height': 'var(--ezco-mde-leading-relaxed)',
            'list-style': 'none',
        },
        // Gutter + hanging text indent (all list-item types).
        '& ul > li, & ol > li': {
            position: 'relative',
            'padding-left': 'var(--ezco-mde-list-gutter)',
        },
        // Items a little apart, and within an item its nested list, second
        // paragraph or quote a little under its text: a list reads as items,
        // not as a block of lines. (A task item's label is placed, not in
        // the flow: it parts nothing.)
        '& li + li': { 'margin-top': '0.35em' },
        // Not inside a code block's window (a `div` too, the fence's
        // `.cm-editor`): its bar and its code are one card, and the rule
        // once opened a gap between them (m5).
        '& li > :not(label) + *, & li > div:not(.cm-editor) > * + *': { 'margin-top': '0.35em' },
        // Decoration pinned to the item's left edge → identical start-x.
        '& ul > li::before, & ol > li::before': {
            position: 'absolute',
            left: 0,
            top: 0,
            'line-height': 'var(--ezco-mde-leading-relaxed)',
            color: 'inherit',
            content: '"•"',
        },
        '& ul[data-marker="dash"] > li::before': {
            content: '"–"',
        },
        // Ordered lists: number via a CSS counter (kept left-aligned in the
        // gutter). Every `<ol>` resets its own counter so nesting restarts;
        // a non-1 `start` is applied as an inline counter-reset by the
        // OrderedListStart plugin (extensions/lists.ts).
        '& ol': {
            'counter-reset': 'ezco-mde-ol',
        },
        '& ol > li': {
            'counter-increment': 'ezco-mde-ol',
        },
        '& ol > li::before': {
            content: 'counter(ezco-mde-ol) "."',
        },
        // Letters, and the `)` delimiter, as the list was written. (On
        // `data-list-type`, not `type`: HTML matches `type` without regard
        // to case, so `[type="A"]` would take the lowercase lists too.)
        '& ol[data-list-type="a"] > li::before': {
            content: 'counter(ezco-mde-ol, lower-alpha) "."',
        },
        '& ol[data-list-type="A"] > li::before': {
            content: 'counter(ezco-mde-ol, upper-alpha) "."',
        },
        '& ol[data-delimiter=")"] > li::before': {
            content: 'counter(ezco-mde-ol) ")"',
        },
        '& ol[data-list-type="a"][data-delimiter=")"] > li::before': {
            content: 'counter(ezco-mde-ol, lower-alpha) ")"',
        },
        '& ol[data-list-type="A"][data-delimiter=")"] > li::before': {
            content: 'counter(ezco-mde-ol, upper-alpha) ")"',
        },
        // Task lists: the checkbox is the decoration. Suppress the bullet
        // `::before` and park the checkbox at the item's left edge (same
        // start-x as the other decorations), centred on the first line.
        '& ul[data-type="taskList"] > li::before': {
            content: 'none',
        },
        '& ul[data-type="taskList"] > li > label': {
            position: 'absolute',
            left: 0,
            top: 0,
            height: 'var(--ezco-mde-list-line)',
            display: 'inline-flex',
            'align-items': 'center',
            margin: 0,
            'user-select': 'none',
        },
        '& ul[data-type="taskList"] > li > label > input': {
            margin: 0,
            width: 'var(--ezco-mde-checkbox-size)',
            height: 'var(--ezco-mde-checkbox-size)',
            cursor: 'pointer',
        },
        '& ul[data-type="taskList"] > li > div': {
            'min-width': 0,
        },
        // Completed task items: strike + mute the text.
        '& li[data-checked="true"]>div>p': {
            'text-decoration': 'line-through',
            color: '#888',
        },
        // Make task checkboxes visible when selected (Ctrl-A). Checkboxes
        // don't natively show selection highlighting, so add an outline
        // using the system Highlight color.
        '& ul[data-type="taskList"] li > label > input[type="checkbox"]::selection': {
            background: 'Highlight',
        },
        // Keep this model out of CodeMirror's own <ul>/<li> UI (autocomplete
        // tooltips, the codeblock toolbar) which lives inside `.cm-editor`.
        '& .cm-editor ul > li::before, & .cm-editor ol > li::before': {
            content: 'none',
        },
        '& .cm-editor ul > li, & .cm-editor ol > li': {
            position: 'static',
            'padding-left': 0,
        },
        // Nor the room between the note's list items (a search result in a
        // code block's toolbar, a completion, is a list item too).
        '& .cm-editor li + li, & .cm-editor li > * + *': {
            'margin-top': 0,
        },
        // Code keeps its spaces whether or not it can be typed in: the
        // ProseMirror stylesheet gives anything `contenteditable="false"`
        // `white-space: normal`, which would fold a shown code block's
        // indentation (the same precedence as CodeMirror's own rule, later).
        '& .cm-editor .cm-content': {
            'white-space': 'pre',
        },
        '& .cm-editor .cm-content.cm-lineWrapping': {
            'white-space': 'break-spaces',
        },
        // Likewise keep the editor's content typography (the `& p` / `& h1…`
        // font sizes below) from leaking into CodeMirror tooltips — LSP
        // hover docs and diagnostics render markdown as <p>/<h*>/<code>/<li>,
        // which would otherwise pick up the (much larger) prose sizes (the
        // reported `.cm-diagnosticText` "var(--ezco-mde-text-base)" bug). Reset
        // font-size/line-height to inherit so all tooltip text follows the
        // codeblock's own font size (`var(--cm-font-size)`, set per-codeblock
        // from settings); the codeblock's tooltip CSS can still size things
        // specifically. We deliberately do NOT touch font-weight, so a markdown
        // heading or **bold** in a hover doc keeps its emphasis.
        '& .cm-tooltip :is(p, h1, h2, h3, h4, h5, h6, blockquote, li, small, code, pre, ul, ol, table, th, td), & .cm-editor .cm-tooltip :is(p, h1, h2, h3, h4, h5, h6, blockquote, li, small, code, pre, ul, ol, table, th, td)': {
            'font-size': 'inherit',
            'line-height': 'inherit',
        },
        // ─────────────────────────────────────────────────────────────
        // Top-only block spacing.
        //
        // Every block-level element above has `margin: 0`; this is
        // where the visible vertical rhythm of the document is
        // actually defined. The pattern: the gap between two adjacent
        // blocks is a property of the *transition*, not of either
        // block. So we set `margin-top` on the *following* sibling,
        // varied by what each side is.
        //
        // Selectors use `&.ezco-mde-body > …`: `editor.view.dom` is the
        // ProseMirror element, and `createEditor` adds `.ezco-mde-body`
        // onto that same element. The class is doubled for specificity
        // (0,2,0): the resets above (`& p`, `& .cm-editor`: 0,1,1 and
        // more) would otherwise win over `& > * + *` (0,1,0), and the
        // paragraphs would pack with no space between them.
        //
        // Benefits: no margin-collapsing surprises, `:last-child`
        // resets become unnecessary, the document hugs its bottom
        // edge, and converting a paragraph ↔ heading ↔ list ↔ quote
        // doesn't shift the document below.
        // ─────────────────────────────────────────────────────────────
        // One line of space between blocks: the note reads with room
        // between its paragraphs without blank lines typed in for it (a
        // blank line typed in is an empty paragraph, and adds its own).
        '&.ezco-mde-body > * + *': { 'margin-top': '1em' },
        // Two lists of different kinds, one after the other (a task list
        // after bullets, letters after numbers), are items apart, no more
        // than items of one list are (0,2,2: over the base).
        '&.ezco-mde-body > :is(ul, ol) + :is(ul, ol)': { 'margin-top': '0.35em' },
        // A heading owns what follows it: its body sits close under it.
        // Scoped to non-heading followers so a sub-heading after a heading
        // still gets its full top margin from the `* + h*` rules below.
        '&.ezco-mde-body > :is(h1, h2, h3, h4, h5, h6) + :not(h1, h2, h3, h4, h5, h6)': {
            'margin-top': '0.6em',
        },
        // Inset blocks (code, tables, quotes, callouts) read as surfaces of
        // their own and get a little more room above (0,3,0: over the
        // heading rule's 0,2,2); under a heading, the heading's closeness
        // still holds (0,3,1: over both).
        '&.ezco-mde-body > * + :is(.cm-editor, .tableWrapper, blockquote, .ezco-mde-callout)': {
            'margin-top': '1.25em',
        },
        '&.ezco-mde-body > :is(h1, h2, h3, h4, h5, h6) + :is(.cm-editor, .tableWrapper, blockquote, .ezco-mde-callout)': {
            'margin-top': '0.75em',
        },
        // Headings always claim their own top margin, even when following
        // another heading (0,2,1: over the base, and the `h* + :not(h*)`
        // tightening does not reach a heading).
        '&.ezco-mde-body > * + h1': { 'margin-top': '1.75em' },
        '&.ezco-mde-body > * + h2': { 'margin-top': '1.5em' },
        '&.ezco-mde-body > * + h3': { 'margin-top': '1.25em' },
        '&.ezco-mde-body > * + h4, &.ezco-mde-body > * + h5, &.ezco-mde-body > * + h6': { 'margin-top': '1em' },
        // Front matter is the note's header, not a block before it: whatever
        // follows (usually the title) sits close under the properties (0,3,0,
        // last: over the inset rule too).
        '&.ezco-mde-body > .ezco-mde-front-matter + *': {
            'margin-top': '0.75rem',
        },
        // With nothing to show at rest (front-matter-view.ts), the title
        // stands where it would without front matter.
        '&.ezco-mde-body > .ezco-mde-front-matter.is-blank + *': {
            'margin-top': 0,
        },
        // A suggested property's card (live/workspace.ts) stands between the
        // front matter and the title: the title sits under it as it would
        // under the properties, not a heading's gap further down.
        '&.ezco-mde-body > .ezco-mde-front-matter + .ezco-mde-suggestion-properties': {
            'margin-top': 0,
        },
        '&.ezco-mde-body > .ezco-mde-suggestion-properties + *': {
            'margin-top': '0.75rem',
        },
    },
    // Block-action overlay — a tall narrow button that spans the full
    // height of the active block. Its right border is the visible
    // indicator line; the icon sits near the top (vertically aligned
    // with the first line of the block via `--icon-offset-y`, set in
    // JS); clicking anywhere on the button opens the action menu (so
    // the whole indicator area is interactive, not just the icon).
    '.ezco-mde-block-action-btn': {
        // The glyphs and the indicator's own star are centred on one axis,
        // 17px in from the indicator's line, which stands 12px from the text
        // (8px, and the note's 4px): a glyph's edge (most are 8 to 14px
        // wide) is about as far from the line as the line is from the text.
        // The width and `padding-right` put the content box's centre there;
        // block-actions.ts puts the glyphs' column there (`right: 13px`).
        width: '32px',
        display: 'flex',
        'align-items': 'flex-start',
        'justify-content': 'center',
        // `border-box` so the JS-set `height` is the *total* rendered
        // height (including padding-top and padding-bottom) — without
        // it, the indicator's border-right would extend past the
        // block's bottom by the sum of top + bottom padding.
        'box-sizing': 'border-box',
        // Inner padding leaves breathing room between the icon and the
        // right-edge border (the indicator line), even for the widest
        // glyphs we render (e.g. `</>`).
        'padding-top': 'var(--ezco-mde-block-action-icon-offset-y, 6px)',
        // `padding-bottom` constrains the sticky icon's containing
        // block, so the icon stops sticking with a visible gap above
        // the block's bottom — symmetric with the `top: 6px` gap on
        // the sticky pin line. Without this the icon stays glued to
        // the block's bottom right up until detachment, giving a
        // cramped "icon flush against the next block" feel.
        'padding-bottom': '7px',
        'padding-right': '4px',
        'padding-left': 0,
        background: 'transparent',
        color: 'var(--ezco-mde-block-action-btn-color)',
        border: 'none',
        'border-right': '2px solid var(--ezco-mde-block-indicator-color)',
        // The indicator is a flat vertical line — never a rounded control.
        // `appearance: none` also strips the platform <button> focus ring,
        // which renders with rounded corners on macOS WebKit.
        'border-radius': 0,
        appearance: 'none',
        '-webkit-appearance': 'none',
        cursor: 'pointer',
        'font-family': 'var(--cm-font-family)',
        'font-size': '13px',
        'line-height': 1,
        // `padding-top` is intentionally NOT in this transition list:
        // it drives the icon's natural flow position, which the
        // sticky child reads to compute its stuck/unstuck state.
        // Animating it would mean the sticky calculation is fed a
        // value that's mid-tween, causing visible "stutter" or the
        // icon to appear stuck on a stale value after a reposition.
        transition:
            'top 120ms ease-out, height 120ms ease-out, opacity 120ms ease-out, background-color 120ms ease-out',
        'z-index': 5,
    },
    '.ezco-mde-block-action-btn:hover': {
        // No background change on hover — the indicator stays unobtrusive.
        // Brighten the indicator line and icon glyph instead so there's
        // still some visual feedback that the button is interactive.
        'border-right-color': 'rgba(120, 120, 120, 0.7)',
        color: 'rgba(80, 80, 80, 1)',
    },
    '.ezco-mde-block-action-btn-icon': {
        'pointer-events': 'none',
        // The icon stretches/squeezes its own width so multi-character
        // glyphs like `</>` don't push outside the padded area.
        'max-width': '100%',
        'text-align': 'center',
        // Native sticky: the icon stays in its flow position (which
        // the button's `padding-top` sets to the first-text-line
        // baseline) until scrolling would push it above the sticky
        // top from the viewport, at which point the browser pins it
        // there. Once the indicator button's bottom approaches the
        // pin line, the icon detaches and scrolls off with the
        // block. This is GPU-compositor-accelerated; doing the same
        // thing in JS (measure → set CSS variable → reflow on every
        // scroll frame) is visibly choppy.
        position: 'sticky',
        top: '6px',
    },
    // A glyph for every block (block-actions.ts) in the gutter, in the box
    // of the block's first line (its top, height and, for text-like blocks,
    // its face are set by script): a pilcrow stands as the paragraph's text
    // does, a bullet as the list's first bullet, a box as a task's checkbox.
    // A heading's level, a code block's `</>` and the rest keep the chrome's
    // small label, centred on the same line. All share one column, soft
    // until pointed at, the active block's at full strength. A fold's glyph
    // (folding.ts) stands a little stronger: it is the way back.
    '.ezco-mde-block-icon': {
        position: 'absolute',
        width: '28px',
        'box-sizing': 'border-box',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: 0,
        border: 0,
        'border-radius': '3px',
        background: 'transparent',
        color: 'var(--ezco-mde-block-action-btn-color)',
        'font-family': 'var(--cm-font-family)',
        'font-size': '13px',
        'line-height': 1,
        opacity: 0.35,
        cursor: 'pointer',
        'user-select': 'none',
        // Only its strength moves: the glyph is where its block is, at once.
        transition: 'opacity 120ms ease-out',
        'z-index': 4,
    },
    // A task list's box: the size of the list's checkboxes (an em of the
    // glyph's font, which is the list's).
    // An image's glyph (ui/icons.ts' picture), the gutter's and the
    // indicator's: drawn in the glyph's colour, 14px like the menus' icons.
    '.ezco-mde-block-icon-image': {
        display: 'inline-flex',
        'align-items': 'center',
    },
    '.ezco-mde-block-icon-image > svg': {
        display: 'block',
    },
    '.ezco-mde-block-icon > .ezco-mde-block-icon-box': {
        display: 'block',
        width: 'var(--ezco-mde-block-icon-size, var(--ezco-mde-checkbox-size))',
        height: 'var(--ezco-mde-block-icon-size, var(--ezco-mde-checkbox-size))',
    },
    // A paragraph's pilcrow: drawn as tall as the text's capitals, on the
    // text's baseline (the face's own ¶ hangs below the line). The drawing
    // stands inline on a line of the text's own, which the glyph's font makes.
    '.ezco-mde-block-icon > .ezco-mde-block-icon-line': {
        display: 'block',
    },
    '.ezco-mde-block-icon-line > svg': {
        display: 'inline-block',
        'vertical-align': 'baseline',
        height: 'var(--ezco-mde-block-icon-cap, 0.7em)',
        width: 'auto',
        fill: 'currentColor',
    },
    // A block among those a selection spans: its glyph folds into the
    // indicator's star, which stands for them all.
    '.ezco-mde-block-icon.is-spanned': {
        opacity: 0,
        'pointer-events': 'none',
    },
    '.ezco-mde-block-icon:hover, .ezco-mde-block-icon:focus-visible': {
        opacity: 0.9,
        outline: 'none',
    },
    '.ezco-mde-block-icon.is-fold': {
        opacity: 0.7,
    },
    '.ezco-mde-block-icon > .ezco-mde-block-icon-chevron': {
        display: 'block',
        width: '12px',
        height: '12px',
    },
    // The active block's glyph stands at full strength beside the
    // indicator's line, which is all the indicator shows for one block (its
    // own glyph would slide between lines as the caret moves).
    '.ezco-mde-block-icon.is-active': {
        opacity: 0.9,
    },
    '.ezco-mde-block-action-btn:not([data-block-type="spanning"]) > .ezco-mde-block-action-btn-icon': {
        visibility: 'hidden',
    },
    // A fold (folding.ts), as a code editor shows one: the head block stays,
    // cut to its first line (its padding kept, so the line is whole), with
    // an ellipsis after the line's end; the blocks behind it are only
    // hidden (the note still has them). A code block's first line is its
    // toolbar; a table's its first row.
    '.ezco-mde-body [data-fold="hidden"]': {
        display: 'none !important',
    },
    '.ezco-mde-body [data-fold="head"]': {
        'max-height': '1lh',
        overflow: 'hidden',
    },
    // Padded blocks are not cut by height (the cut falls inside the
    // padding, and a sliver of the second line shows in it): a code block
    // loses its scroller, a table its other rows, a callout its body.
    '.ezco-mde-body .cm-editor[data-fold="head"], .ezco-mde-body .tableWrapper[data-fold="head"], .ezco-mde-body .ezco-mde-callout[data-fold="head"]': {
        'max-height': 'none',
    },
    '.ezco-mde-body .ezco-mde-callout[data-fold="head"] > .ezco-mde-callout-content > :not(.ezco-mde-callout-title)': {
        display: 'none',
    },
    // (`!important`: CodeMirror's own base theme makes the scroller a flex box with one.)
    '.ezco-mde-body .cm-editor[data-fold="head"] > .ezco-mde-terminal, .ezco-mde-body .cm-editor[data-fold="head"] > .ezco-mde-doodle, .ezco-mde-body .cm-editor[data-doodle] > .cm-svg-preview': {
        display: 'none !important',
    },
    // A code block's scroller is folded away (and a terminal's never shown)
    // by laying it out with no height rather than not at all: its gutter
    // keeps the width it has, and the window's bar keeps its icon column
    // on it (`--cm-gutter-width`, measured by codeblock from the gutter).
    // With `display: none` the gutter measured 0, and the first tab's icon
    // column fell to the toolbar's floor, narrower than a fence's beside
    // it. Hidden, the code takes no focus; clipped, nothing of it shows.
    '.ezco-mde-body .cm-editor[data-fold="head"] .cm-scroller, .ezco-mde .ezco-mde-body .cm-editor[data-fence][data-terminal] > .cm-scroller, .ezco-mde .ezco-mde-body .cm-editor[data-fence][data-doodle] > .cm-scroller': {
        height: '0 !important',
        'min-height': '0 !important',
        'max-height': '0 !important',
        padding: '0 !important',
        'border-width': '0 !important',
        overflow: 'hidden !important',
        visibility: 'hidden',
    },
    '.ezco-mde-body .tableWrapper[data-fold="head"] tr + tr': {
        display: 'none',
    },
    // The ellipsis: placed by script at the end of the head's first line,
    // as tall as the line and centred on it, a small chip in the chrome's
    // type (not the note's text: it is not in the note).
    '.ezco-mde-body .ezco-mde-fold-mark': {
        position: 'absolute',
        display: 'flex',
        'align-items': 'center',
        margin: 0,
        'padding-left': '6px',
        'pointer-events': 'none',
        'z-index': 2,
    },
    '.ezco-mde-fold-ellipsis': {
        'pointer-events': 'auto',
        margin: 0,
        padding: '0 6px',
        border: 'none',
        'border-radius': '4px',
        background: 'var(--ezco-mde-code-bg)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '12px',
        'font-weight': 600,
        'line-height': '16px',
        'letter-spacing': '1px',
        cursor: 'pointer',
        'user-select': 'none',
        transition: 'color 120ms ease-out, background-color 120ms ease-out',
    },
    '.ezco-mde-fold-ellipsis:hover, .ezco-mde-fold-ellipsis:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 18%, var(--ezco-mde-code-bg))',
        outline: 'none',
    },
    // ─────────────────────────────────────────────────────────────
    // Code blocks as embedded windows with tabs (extensions/code-tabs.ts).
    // A bar along the top holds the group's tabs: each a fence of the
    // group, its icon and name, with a close button; the active tab is the
    // toolbar's field (a press on the name opens the dropdown), on the
    // code's own surface and joined to the code area under it; the others
    // stand on a tint, shorter, muted, until pointed at; "+" after the last
    // adds a fence to the group. The bar itself is bare: only the tabs have
    // a surface and a hairline, and the code area under them has its own
    // (square at the corner the first tab stands on). A group's hidden
    // blocks are not drawn at all. For fences in the note only, at any
    // depth (a list item, a quote, a callout): the node view marks each
    // with `data-fence`, which the front matter's editor and the code
    // host, CodeMirror too, do not carry.
    //
    // One column for the tab's glyph, the rows' icons and the line
    // numbers, and one for the tab's text, the rows' labels and the code:
    // the toolbar's gutter layout, kept. The active tab's left end lies
    // under the icon column (a negative margin), so the glyph keeps its
    // place whether it is the file's icon or the search's, which differ in
    // width; the tabs before it push it right together with the column. The
    // dropdown hangs from the active tab (`--cm-toolbar-tab-left`), its
    // rows' icon columns the gutter's.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence]': {
        '--ezco-mde-cb-tab-border': 'var(--ezco-mde-line-card)',
        '--ezco-mde-cb-theme-bg': 'var(--cm-background)',
        '--ezco-mde-cb-theme-gutter': 'var(--cm-gutter-background)',
        // A tab that is not the shown one: the code theme's faint tint
        // inside its hairline; in `none` no fill at all (a label), so the
        // shown tab is the only one that is one piece with the code.
        '--ezco-mde-cb-tab-tint': 'var(--ezco-mde-surface-code-tab, color-mix(in srgb, var(--cm-foreground) 6%, var(--cm-background)))',
        // The icon column of the tabs and the dropdown's rows. The first
        // tab's is the gutter's (`-gcol`, with the glyph in the line
        // numbers' column, `-glineno`): its glyph stands on the line
        // numbers and its text on the code, whether it is the active tab
        // or not. Any tab after it stands clear of the gutter, and takes a
        // roomier fixed column (`-col`) with the glyph right-aligned in it.
        // (A folded block has no scroller and its gutter measures 0: the
        // toolbar's least column width is the floor.)
        '--ezco-mde-cb-col': '26px',
        '--ezco-mde-cb-lineno': '26px',
        '--ezco-mde-cb-gcol': 'max(var(--cm-gutter-width, 2em), var(--cm-icon-col-width, 2em))',
        '--ezco-mde-cb-glineno': 'max(var(--cm-gutter-lineno-width, 2em), var(--cm-icon-col-width, 2em))',
        ...TAB_VARIABLES,
        background: 'transparent',
        // A stacking context of its own (its panels' z-indexes stay inside),
        // at the note's level: what the note draws over it (a peer's caret
        // tag) is drawn over it whatever the number of windows.
        isolation: 'isolate',
    },
    // The window being used is over the others (its dropdown hangs over the
    // windows below), still under the note's cards and menus.
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence]:focus-within': {
        'z-index': 1,
    },
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence][data-tab-hidden="true"]': {
        display: 'none !important',
    },
    // The bar scrolls with the block (not sticky, as codeblock's own is):
    // a bar of tabs pinned over code it does not belong to read wrong. On
    // the note's surface still, so the tabs stand on nothing else.
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence] > .cm-panels.cm-panels-top': {
        position: 'static',
        background: 'var(--ezco-mde-bg)',
        border: 'none',
        overflow: 'visible',
    },
    ...windowTabStrip(FENCE_WINDOW, `${FENCE_WINDOW}[data-theme] .cm-toolbar-panel`, true),
    // The code area: the surface, square under the first tab.
    // The window's parts take the design's code surface when it names one
    // (`none`), else the code theme's own (`lines`). The theme declares
    // `--cm-background` on the window itself, so the window keeps a copy
    // under another name (`--ezco-mde-cb-theme-bg`, set with the strip's
    // variables above) for its parts to fall back to: a custom property
    // cannot fall back to itself, and one left invalid does not inherit.
    // (The toolbar's panel by name too: codeblock's dark theme declares its
    // variables on the panel itself, over what it would inherit, and the
    // shown tab was the theme's ground on a raised window.)
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence] > .cm-panels, .ezco-mde .ezco-mde-body .cm-editor[data-fence] > .cm-panels .cm-toolbar-panel, .ezco-mde .ezco-mde-body .cm-editor[data-fence] .cm-scroller, .ezco-mde .ezco-mde-body .cm-editor[data-fence] > .ezco-mde-terminal, .ezco-mde .ezco-mde-body .cm-editor[data-fence] > .ezco-mde-doodle': {
        '--cm-background': 'var(--ezco-mde-surface-code, var(--ezco-mde-cb-theme-bg))',
        '--cm-gutter-background': 'var(--ezco-mde-surface-code, var(--ezco-mde-cb-theme-gutter))',
    },
    // A file shown as code is its tab's whole page: on the note's own
    // ground where the design gives one (`none` lifts dark's, and the
    // code theme's `#1e1e1e` page was then a shade under the window's
    // and under its own tab), else the code theme's, as before.
    '.ezco-mde.ezco-mde--code-file .ezco-mde-code-host > .cm-editor': {
        background: 'var(--ezco-mde-surface-code-page, var(--cm-background))',
    },
    '.ezco-mde.ezco-mde--code-file .ezco-mde-code-host > .cm-editor .cm-gutters': {
        background: 'var(--ezco-mde-surface-code-page, var(--cm-gutter-background))',
    },
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence] .cm-scroller': {
        background: 'var(--cm-background)',
        border: '1px solid var(--ezco-mde-cb-tab-border)',
        'border-radius': '8px',
        'border-start-start-radius': 0,
        padding: '6px 0 7px',
    },
    // A terminal (extensions/terminal.ts): the code area's surface and
    // edges, the shell in it in place of the code, which is hidden (the
    // fence's body, kept, never shown). xterm.js draws on the surface in
    // the colours terminal.ts reads from these same variables.
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence] > .ezco-mde-terminal': {
        background: 'var(--cm-background)',
        border: '1px solid var(--ezco-mde-cb-tab-border)',
        'border-radius': '8px',
        'border-start-start-radius': 0,
        padding: '6px 8px 7px',
        'min-width': '0',
        overflow: 'hidden',
    },
    // xterm's own surfaces stand on the block's (its viewport would paint
    // its theme's background over the padding's edge otherwise).
    '.ezco-mde .ezco-mde-body .ezco-mde-terminal .xterm-viewport': {
        'background-color': 'transparent !important',
    },
    // A row of a restored record (terminal.ts, `fade`): the terminal's
    // surface laid over it at part strength, so its text and colours are
    // still read but nothing in it passes for fresh output. One overlay
    // per row, an xterm decoration: as wide as the terminal whatever
    // width it was registered at (xterm sets `left` and `width` inline).
    '.ezco-mde .ezco-mde-body .ezco-mde-terminal .xterm-decoration.ezco-mde-terminal-restored': {
        background: 'var(--cm-background)',
        opacity: '0.5',
        left: '0 !important',
        width: '100% !important',
        'pointer-events': 'none',
    },
    // Where there is no shell to open (no `terminal` option, a note only
    // shown): what a terminal would print, in the code's face (set by
    // terminal.ts), muted, on the terminal's surface; the prompt and the
    // link in the note's colours, quietly.
    '.ezco-mde .ezco-mde-body .ezco-mde-terminal-message': {
        'line-height': '1.5',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'white-space': 'pre-wrap',
        'overflow-wrap': 'anywhere',
        'user-select': 'text',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-terminal-prompt': {
        color: 'var(--ezco-mde-fg)',
        'user-select': 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-terminal-message a': {
        color: 'var(--ezco-mde-link-color)',
        'text-decoration': 'underline',
        'text-decoration-color': 'color-mix(in srgb, var(--ezco-mde-link-color) 40%, transparent)',
        'text-underline-offset': '2px',
    },
    // A refusal (the host's `open` rejected) or a terminal that could not be
    // drawn: one quiet line in the chrome's type.
    '.ezco-mde .ezco-mde-body .ezco-mde-terminal-notice': {
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': '20px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'user-select': 'none',
    },
    // A doodle (extensions/doodle.ts), framed as a drawing and not as a
    // code window (mission 10, item 6a): no bar (so no tab, no × and no
    // "+"), one rounded frame holding the sheet at the drawing's 2:1 and,
    // under it, one 36px row of tools in the chrome's type. Each ink is
    // the chrome's own meaning colour (the file carries literals for
    // elsewhere), so a drawing follows the theme.
    //
    // The row's rhythm: every tool is one 28px box (4px above and below
    // it in the row), its picture 16px; 2px between boxes, so a tool
    // chosen and its neighbour pointed at are two tints, not one bar; the
    // groups are 8px either side of a hairline.
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence][data-doodle] > .cm-panels.cm-panels-top': {
        display: 'none',
    },
    '.ezco-mde .ezco-mde-body .cm-editor[data-fence] > .ezco-mde-doodle': {
        background: 'var(--cm-background)',
        border: '1px solid var(--ezco-mde-cb-tab-border)',
        'border-radius': '8px',
        padding: '0',
        'min-width': '0',
        overflow: 'hidden',
        '--ezco-mde-doodle-ink': 'var(--ezco-mde-fg)',
        '--ezco-mde-doodle-blue': 'var(--ezco-mde-accent)',
        '--ezco-mde-doodle-red': 'var(--ezco-mde-danger)',
        '--ezco-mde-doodle-amber': 'var(--ezco-mde-warning, var(--ezco-mde-comment-color))',
        // The tools' pictures: quieter than the note's ink, stronger than
        // the file's name beside them.
        '--ezco-mde-doodle-tool': 'color-mix(in srgb, var(--ezco-mde-fg) 72%, transparent)',
        // A tool chosen (a width, a tip, the brush while its panel is
        // open) stands on the menus' row tint; one pointed at on less.
        '--ezco-mde-doodle-chosen': 'var(--ezco-mde-surface-chosen)',
        '--ezco-mde-doodle-hover': 'color-mix(in srgb, var(--ezco-mde-context-menu-item-bg-hover) 55%, transparent)',
    },
    // The block indicator beside a doodle keeps its glyph and draws no
    // line: the frame has its own edge all round, and a line down its side
    // read as a code window's (block-actions.ts sets `data-doodle`).
    '.ezco-mde-block-action-btn[data-doodle], .ezco-mde-block-action-btn[data-doodle]:hover': {
        'border-right-color': 'transparent',
    },
    // The sheet. A faint dot grid says it is for drawing: the editor's
    // alone, a background of this element, so it is never in the SVG
    // written to the file (which holds strokes and tips only) nor in
    // anything that renders the file. Dots 24px apart, laid out from the
    // sheet's middle so the margins match at any width.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet': {
        display: 'block',
        // (The mat: room round the sheet inside its frame, 0 in `lines`.)
        width: 'calc(100% - 2 * var(--ezco-mde-doodle-mat))',
        margin: 'var(--ezco-mde-doodle-mat)',
        height: 'auto',
        'aspect-ratio': '2 / 1',
        'background-color': 'var(--ezco-mde-surface-sheet)',
        // (`none`, light: paper on a mat of the block's tint, its corners
        // a little round inside the frame's.)
        'border-radius': 'var(--ezco-mde-doodle-sheet-radius)',
        'background-image': 'radial-gradient(circle, color-mix(in srgb, var(--ezco-mde-fg) 20%, transparent) 1px, transparent 1.5px)',
        'background-size': '24px 24px',
        'background-position': 'center',
        'border-bottom': '1px solid var(--ezco-mde-line-row)',
        cursor: 'crosshair',
        // The pointer draws: no scrolling or zooming by touch on the sheet.
        'touch-action': 'none',
        'user-select': 'none',
        outline: 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet:focus, .ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet:focus-visible': {
        outline: 'none',
    },
    // Not for drawing, for a reader who may not: no grid.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle[data-read-only] .ezco-mde-doodle-sheet': {
        cursor: 'default',
        'background-image': 'none',
    },
    // Nothing to choose for a reader who may not draw: the row stays (its
    // height, for the refusal said on a press, and the file's name), its
    // tools do not.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle[data-read-only] .ezco-mde-doodle-tools > :not(.ezco-mde-doodle-notice):not(.ezco-mde-doodle-name)': {
        display: 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle [data-ink="ink"]': { stroke: 'var(--ezco-mde-doodle-ink)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle [data-ink="blue"]': { stroke: 'var(--ezco-mde-doodle-blue)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle [data-ink="red"]': { stroke: 'var(--ezco-mde-doodle-red)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle [data-ink="amber"]': { stroke: 'var(--ezco-mde-doodle-amber)' },
    // An outline (a tip other than the round line, or a pen's pressure) is
    // filled with its ink, not stroked.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet [data-tip]': { stroke: 'none' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet [data-ink="ink"][data-tip]': { fill: 'var(--ezco-mde-doodle-ink)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet [data-ink="blue"][data-tip]': { fill: 'var(--ezco-mde-doodle-blue)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet [data-ink="red"][data-tip]': { fill: 'var(--ezco-mde-doodle-red)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-sheet [data-ink="amber"][data-tip]': { fill: 'var(--ezco-mde-doodle-amber)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pending:not([data-tip])': { fill: 'none' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools': {
        display: 'flex',
        'align-items': 'center',
        gap: '2px',
        height: '36px',
        padding: '0 8px',
        'box-sizing': 'border-box',
        // A band of controls under the sheet: clear under the sheet's
        // rule in `lines`; in `none` a step deeper than the sheet, which
        // is the paper.
        background: 'var(--ezco-mde-surface-band)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': '20px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'user-select': 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-group': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '2px',
        flex: 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-separator': {
        flex: 'none',
        width: '1px',
        height: '16px',
        // 8px either side, with the row's own 2px.
        margin: '0 6px',
        background: 'var(--ezco-mde-line-row)',
    },
    // One box for every tool: a button, or the picker's label.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button, .ezco-mde .ezco-mde-body .ezco-mde-doodle-picker': {
        position: 'relative',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        flex: 'none',
        'box-sizing': 'border-box',
        width: '28px',
        height: '28px',
        margin: '0',
        padding: '0',
        border: '0',
        'border-radius': '6px',
        background: 'transparent',
        color: 'var(--ezco-mde-doodle-tool)',
        font: 'inherit',
        cursor: 'pointer',
    },
    // A recent colour's swatch with no colour yet stays out of the row.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button[hidden]': { display: 'none' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button:hover, .ezco-mde .ezco-mde-body .ezco-mde-doodle-picker:hover': {
        background: 'var(--ezco-mde-doodle-hover)',
        color: 'var(--ezco-mde-fg)',
    },
    // The keyboard's focus: the chrome's ring, inside the tool's box (the
    // frame clips what reaches past it). The picker's input is unseen, so
    // its focus is its label's.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button:focus-visible, .ezco-mde .ezco-mde-body .ezco-mde-doodle-picker:focus-within, .ezco-mde .ezco-mde-body .ezco-mde-doodle-brush button:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '-2px',
    },
    // The tools' pictures (the plus, the pencil, Undo): one 16px box, one
    // line weight (ui/icons.ts).
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools svg': {
        display: 'block',
        width: '16px',
        height: '16px',
    },
    // An ink's swatch: a round dot of the colour, a faint edge on it so a
    // colour close to the surface's still has a shape. The chosen one is
    // ringed in the accent, a gap of the surface between.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-ink::before': {
        content: '""',
        width: '16px',
        height: '16px',
        'border-radius': '50%',
        background: 'currentColor',
        'box-shadow': 'inset 0 0 0 1px color-mix(in srgb, var(--ezco-mde-fg) 14%, transparent)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-ink[aria-checked="true"]::before': {
        'box-shadow': '0 0 0 2px var(--cm-background), 0 0 0 3.5px var(--ezco-mde-accent)',
    },
    // The keyboard's focus on a swatch is round, as the swatch is: a square
    // ring beside the chosen swatch's round one read as two selections of
    // different shapes (m10's reader, A2). On the chosen swatch it is a
    // second ring outside the first.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button.ezco-mde-doodle-ink:focus-visible': {
        outline: 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-ink:focus-visible::before': {
        'box-shadow': '0 0 0 2px var(--cm-background), 0 0 0 4px var(--ezco-mde-accent)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-ink[aria-checked="true"]:focus-visible::before': {
        'box-shadow': '0 0 0 2px var(--cm-background), 0 0 0 3.5px var(--ezco-mde-accent), 0 0 0 4.5px var(--cm-background), 0 0 0 6px var(--ezco-mde-accent)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-ink[data-ink="ink"]': { color: 'var(--ezco-mde-doodle-ink)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-ink[data-ink="blue"]': { color: 'var(--ezco-mde-doodle-blue)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-ink[data-ink="red"]': { color: 'var(--ezco-mde-doodle-red)' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-ink[data-ink="amber"]': { color: 'var(--ezco-mde-doodle-amber)' },
    // The colour picker, after the swatches: a plus, the native input laid
    // over it unseen, so a press (or Enter, the focus being the input's)
    // opens the platform's own picker. While a colour is being picked the
    // plus is drawn in it (doodle.ts sets the colour), on the chosen tint.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-picker[data-checked]': {
        background: 'var(--ezco-mde-doodle-chosen)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-picker input': {
        position: 'absolute',
        inset: '0',
        width: '100%',
        height: '100%',
        margin: '0',
        padding: '0',
        border: '0',
        opacity: '0',
        cursor: 'pointer',
    },
    // A width's sample: a dot as wide as the line is thick, more or less
    // (3, 6 and 12 units of the sheet, drawn at 3, 6 and 10 px: at 4 the
    // thin and the middle one were hard to tell apart). The chosen one
    // stands on the tint inside a hairline of the ink, so that the tool
    // pointed at (a fainter fill, no line) is never taken for a second
    // chosen one (m10's reader, A1).
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-width::before': {
        content: '""',
        width: '3px',
        height: '3px',
        'border-radius': '50%',
        background: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-width[data-width="6"]::before': { width: '6px', height: '6px' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-width[data-width="12"]::before': { width: '10px', height: '10px' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-width[aria-checked="true"], .ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-brush-button[aria-expanded="true"]': {
        background: 'var(--ezco-mde-doodle-chosen)',
        color: 'var(--ezco-mde-fg)',
        // The chosen tool: a faint fill inside a ring; in `none` a fill
        // strong enough alone.
        'box-shadow': 'var(--ezco-mde-chosen-ring)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button:disabled': {
        opacity: '0.4',
        cursor: 'default',
        background: 'transparent',
    },
    // What a refused press says, and the file's name: at the row's end,
    // quiet; the name gives way (an ellipsis) before a tool does.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-notice': {
        'margin-left': 'auto',
        'padding-left': '12px',
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-name': {
        'margin-left': 'auto',
        'padding-left': '12px',
        'padding-right': '4px',
        'min-width': '0',
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-notice:not([hidden]) + .ezco-mde-doodle-name': {
        'margin-left': '0',
    },
    // The name as a button (where the host can rename the file): as quiet
    // as the words it was, its box only on hover and for the keyboard. Not
    // one of the tools' 28px boxes: it is as wide as the name.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button.ezco-mde-doodle-name': {
        display: 'block',
        flex: '0 1 auto',
        width: 'auto',
        'min-width': '0',
        height: '24px',
        padding: '0 4px',
        'margin-left': 'auto',
        color: 'inherit',
        'line-height': '24px',
        'text-align': 'right',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools button.ezco-mde-doodle-name[hidden]': { display: 'none' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tools .ezco-mde-doodle-notice:not([hidden]) ~ :is(button.ezco-mde-doodle-name, .ezco-mde-doodle-name-field)': {
        'margin-left': '8px',
    },
    // A reader who may not draw may not rename: the name is words there.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle[data-read-only] .ezco-mde-doodle-tools button.ezco-mde-doodle-name': {
        cursor: 'default',
        background: 'transparent',
        color: 'inherit',
    },
    // The field the name becomes: in its place, the chrome's type, the
    // note's surface, the accent's ring while it is typed in.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-name-field': {
        flex: '0 1 auto',
        'min-width': '8ch',
        'max-width': '50%',
        'box-sizing': 'border-box',
        height: '24px',
        margin: '0 0 0 auto',
        padding: '0 6px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-bg)',
        color: 'var(--ezco-mde-fg)',
        font: 'inherit',
        outline: 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-name-field[hidden]': { display: 'none' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-name-field:focus': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '-1px',
    },
    // The brush's panel: under the tools, on request, in the same type and
    // the same boxes.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-brush': {
        // (The same band as the tools' row it opens under.)
        background: 'var(--ezco-mde-surface-band)',
        display: 'flex',
        'flex-wrap': 'wrap',
        'align-items': 'center',
        gap: '8px 16px',
        padding: '8px',
        'border-top': '1px solid var(--ezco-mde-line-row)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': '20px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'user-select': 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-brush[hidden]': { display: 'none' },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-brush button': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '28px',
        height: '28px',
        padding: '0',
        border: '0',
        'border-radius': '6px',
        background: 'transparent',
        color: 'var(--ezco-mde-fg)',
        cursor: 'pointer',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-brush button:hover': {
        background: 'var(--ezco-mde-doodle-hover)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-brush button[aria-checked="true"]': {
        background: 'var(--ezco-mde-doodle-chosen)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tip svg': {
        width: '14px',
        height: '14px',
        fill: 'currentColor',
    },
    // The two sliders take what room the tips and the pad leave, so the
    // panel is one row at a note's width (a 700px window too) and wraps
    // only where each would be under 120px (m10's reader: the pad alone
    // on a second line).
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-range': {
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        flex: '1 1 120px',
        'min-width': 0,
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-range input': {
        flex: '1 1 0',
        width: 'auto',
        'min-width': '40px',
        'max-width': '120px',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-tips, .ezco-mde .ezco-mde-body .ezco-mde-doodle-pad-wrap': {
        flex: 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-range output': {
        'min-width': '4ch',
        'font-variant-numeric': 'tabular-nums',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad-wrap': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '8px',
    },
    // The tip pad: a small sheet of its own; the tip drawn last shown in it.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad': {
        display: 'block',
        width: '44px',
        height: '44px',
        background: 'var(--ezco-mde-surface-sheet)',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        cursor: 'crosshair',
        'touch-action': 'none',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad-tip': {
        fill: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // Holding no tip yet: a dashed edge and a faint stroke say it is to
    // be drawn in.
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad[data-empty]': {
        'border-style': 'dashed',
        'border-color': 'var(--ezco-mde-line-placeholder)',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad-hint': {
        display: 'none',
        fill: 'none',
        stroke: 'color-mix(in srgb, var(--ezco-mde-fg) 28%, transparent)',
        'stroke-width': '0.1',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad[data-empty] > .ezco-mde-doodle-pad-hint': {
        display: 'inline',
    },
    '.ezco-mde .ezco-mde-body .ezco-mde-doodle-pad-line': {
        fill: 'none',
        stroke: 'var(--ezco-mde-fg)',
        'stroke-width': '0.08',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
    },
    // ─────────────────────────────────────────────────────────────
    // A workspace (src/lib/workspace): panes placed by the splits in one
    // container (`inset-inline-start`, `top`, `inline-size`, `block-size`
    // set by splits.ts), each a head holding its editor's toolbar as a tab
    // strip and a body the note scrolls in. The head is a code window's
    // bar (`windowTabStrip`, the same rules): the tabs on a tint, the
    // shown one the field, on the note's surface and joined to it across
    // the head's hairline, the dropdown hanging from it. No gutter to keep
    // a column with: every icon column is the tabs' fixed 26px.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-workspace': {
        position: 'relative',
        overflow: 'hidden',
        'min-width': 0,
        'min-height': 0,
    },
    // A grid: the head, and every tab's body in the one cell under it, the
    // hidden ones laid out still (`visibility: hidden`, not `display:
    // none`). A body taken out of layout measured nothing while hidden, and
    // its note's chrome measured again as it came back (the comment margin,
    // the code windows' gutters): that redrew its code windows.
    '.ezco-mde-workspace > .ezco-mde-pane': {
        position: 'absolute',
        display: 'grid',
        'grid-template-rows': 'auto minmax(0, 1fr)',
        'grid-template-columns': 'minmax(0, 1fr)',
        'box-sizing': 'border-box',
        'min-width': 0,
        'min-height': 0,
    },
    '.ezco-mde-workspace > .ezco-mde-pane > .ezco-mde-pane-body': {
        'grid-row': 2,
        'grid-column': 1,
    },
    [PANE_HEAD]: {
        '--ezco-mde-cb-tab-border': 'var(--ezco-mde-line-field)',
        '--ezco-mde-cb-tab-tint': 'var(--ezco-mde-surface-tab)',
        '--ezco-mde-cb-col': '26px',
        '--ezco-mde-cb-lineno': '26px',
        '--ezco-mde-cb-gcol': '26px',
        '--ezco-mde-cb-glineno': '26px',
        ...TAB_VARIABLES,
        // The code window's toolbar type: 3px under the code's.
        '--ezco-mde-toolbar-font-size': 'calc(var(--cm-font-size, 16px) - 3px)',
        '--cm-toolbar-font-size': 'calc(var(--cm-font-size, 16px) - 3px)',
        flex: 'none',
        position: 'relative',
        'z-index': 2,
        display: 'flex',
        // Everything in the row stands on one line: the middle of the
        // row's box over its hairline (mission 11, A6; "The row's centre
        // line" below).
        'align-items': 'center',
        gap: '6px',
        'min-width': 0,
        // The bar's room (the head's content box: what a host's insets
        // leave), for what is sized from it (the search pill below).
        'container-type': 'inline-size',
        'container-name': 'ezco-mde-head',
        // 36px over the hairline (what the head was while the tabs stood
        // on its floor under 6px of padding).
        'min-height': '36px',
        padding: '0 8px',
        'border-bottom': '1px solid var(--ezco-mde-line)',
        background: 'var(--ezco-mde-surface-sunken)',
    },
    ...windowTabStrip(PANE_HEAD, `${PANE_HEAD} .cm-toolbar-panel.ezco-mde-toolbar`, false),
    // The title bar's pill taken off (`.cm-toolbar-panel.ezco-mde-toolbar`):
    // a bar across the head, its surface the note's, the tabs' colours the
    // note's ink (the pill re-points them at the menus').
    [`${PANE_HEAD} .cm-toolbar-panel.ezco-mde-toolbar.ezco-mde-tabbar`]: {
        '--cm-background': 'var(--ezco-mde-surface-tab-shown)',
        '--cm-tab-hover': 'var(--ezco-mde-surface-tab-hover)',
        '--cm-foreground': 'var(--ezco-mde-fg)',
        flex: '1 1 0',
        width: 'auto',
        'min-width': 0,
        'max-width': 'none',
        margin: 0,
        border: 'none',
        'border-radius': 0,
        'box-shadow': 'none',
        background: 'transparent',
        // As tall as the row over its hairline: the strip's tabs are
        // centred in it, and the field's list hangs from its foot.
        'align-self': 'stretch',
        'min-height': 0,
        padding: 0,
        top: 'auto',
        // It fills the bar whatever its tabs: the field's cap (m8 C6) reads
        // its width (`cqi`).
        'container-type': 'inline-size',
    },
    // The field as a tab: the pill's own field rule gives it a padding and
    // ink of its own; the strip's rules (above) set the tab's.
    [`${PANE_HEAD} .cm-toolbar-panel.ezco-mde-tabbar .cm-toolbar-input`]: {
        color: 'var(--ezco-mde-fg)',
    },
    // ── When there is no room (m8 C6, the lead's design) ──
    // Three stages, in order. (a) Room for all: every tab at its natural
    // width, its label capped at 22ch. (b) Not enough: the tabs that are
    // not the field shrink together, their labels cut with an ellipsis,
    // down to a floor of the icon, four characters and the close button;
    // the field (the shown tab, the search field) shrinks last, to a floor
    // of fourteen characters, or the strip's width where that is less. A
    // floor is never wider than the name (`min(natural, N ch)`: TabStrip
    // publishes `--cm-tab-natural` and `--cm-tab-rest`), so a short name is
    // never widened. Icons, the dirty dot and the close button never shrink;
    // only the labels do. (c) Every tab at its floor and still no room: the
    // strip scrolls sideways (the wheel, a touch drag, the keys), and the
    // shown tab is kept wholly in view (TabStrip's `reveal`), its ends
    // fading while there is more past them. Scroll, not a menu of the tabs
    // that do not fit: the strip already scrolls and keeps its place across
    // a switch (workspace.ts), the palette lists the tabs by name, and a
    // menu would be a second way to do the same.
    //
    // The tab groups are laid out as the strip's own items, so every tab
    // shrinks against every other.
    [`${PANE_HEAD} .cm-toolbar-tabs.cm-toolbar-tabs-before, ${PANE_HEAD} .cm-toolbar-tabs.cm-toolbar-tabs-after`]: {
        display: 'contents',
    },
    [`${PANE_HEAD} .cm-toolbar-tabs-before > .cm-toolbar-tab`]: {
        'margin-inline-end': '3px',
        'align-self': 'center',
    },
    [`${PANE_HEAD} .cm-toolbar-tabs-after > .cm-toolbar-tab`]: {
        'margin-inline-start': '3px',
        'align-self': 'center',
    },
    // The strip as wide as its tabs (so "+" follows the last), no wider
    // than the bar leaves it (so "+" stays in view): "+" is the strip's
    // sibling (`addAfterStrip`), outside what scrolls.
    [`${PANE_HEAD} .cm-toolbar-panel.ezco-mde-tabbar > .cm-toolbar-strip`]: {
        flex: '0 1 auto',
        'min-width': 0,
    },
    [`${PANE_HEAD} .cm-toolbar-panel.ezco-mde-tabbar > .cm-toolbar-tab.cm-toolbar-tab-add`]: {
        flex: 'none',
        'align-self': 'center',
        'margin-inline-start': '3px',
        'margin-bottom': 0,
        // A button of the bar's (the side panel's is 28 by 22).
        height: '22px',
    },
    // A tab: shrinks with the others, to its floor. Until measured (a tab
    // drawn in a hidden strip) the floor is the four characters and the
    // parts' usual 52px, never nothing.
    [`${PANE_HEAD} .cm-toolbar-strip .cm-toolbar-tab:not(.cm-toolbar-tab-add)`]: {
        // Four characters of the name and the ellipsis (a character in the
        // strip's face), a pixel spare: four alone showed two letters and
        // "…" (host review H8).
        '--cm-tab-floor': 'calc(5ch + 1px)',
        'box-sizing': 'border-box',
        flex: '0 1 auto',
        'max-width': 'none',
        'min-width': 'calc(var(--cm-tab-rest, 52px) + min(var(--cm-tab-natural, 100vw), var(--cm-tab-pad) + var(--cm-tab-floor)))',
    },
    [`${PANE_HEAD} .cm-toolbar-strip .cm-toolbar-tab > .cm-toolbar-tab-label`]: {
        'box-sizing': 'border-box',
        flex: '0 1 auto',
        'min-width': 0,
        'max-width': 'calc(var(--cm-tab-pad) + 22ch)',
    },
    // The field: shrinks last (a weight ten thousand times smaller: it
    // gives a pixel for every ten thousand the others give, until they
    // are at their floors), to its own floor. The strip's `::after` is an
    // empty item of weight 1 and no width: flexbox hands out only part of
    // the overflow when the weights left shrinking sum under 1, so with
    // the field alone left it gave a ten-thousandth and the strip
    // scrolled with the field still wide.
    [`${PANE_HEAD} .cm-toolbar-strip > .cm-toolbar-input-container`]: {
        '--cm-tab-floor': '14ch',
        // In the field's own type, so `ch` is its characters'.
        'font-family': 'var(--cm-font-family)',
        'font-size': 'var(--cm-toolbar-font-size, var(--cm-font-size, 16px))',
        flex: '0 0.0001 auto',
        // Never wider than the bar leaves the strip (`cqi`: the panel's
        // width less "+"'s room, a length, so the strip's own measure of
        // itself counts it; a percentage of the strip was left out of it,
        // and the strip came out a fraction narrower than its tabs).
        // And less the two fades' 16px each (host review H2): at a phone's
        // width a field as wide as the strip stood under the start's fade
        // once the strip scrolled, its left hairline faded out (C1 again).
        'min-width': 'min(calc(100cqi - var(--cm-tab-add-room, 32px) - 32px), calc(var(--cm-tab-rest, 52px) + min(var(--cm-tab-natural, 100vw), var(--cm-tab-pad) + var(--cm-tab-floor))))',
    },
    [`${PANE_HEAD} .cm-toolbar-strip > .cm-toolbar-input-container > .cm-toolbar-input`]: {
        'box-sizing': 'border-box',
        flex: '0 1 auto',
        'min-width': 0,
        'max-width': 'calc(var(--cm-tab-pad) + 22ch)',
        'text-overflow': 'ellipsis',
    },
    // Being typed in, or empty (its placeholder): room to type.
    [`${PANE_HEAD} .cm-toolbar-strip > .cm-toolbar-input-container > .cm-toolbar-input:focus, ${PANE_HEAD} .cm-toolbar-strip > .cm-toolbar-input-container > .cm-toolbar-input:placeholder-shown`]: {
        'min-width': '8ch',
    },
    [`${PANE_HEAD} .cm-toolbar-strip::after`]: {
        content: '""',
        flex: '0 1 0px',
        'min-width': 0,
    },
    // A label's padding (its gap after the icon column, and 4px after).
    [`${PANE_HEAD} .cm-toolbar-strip`]: {
        '--cm-tab-pad': 'calc(var(--cm-tab-col, 26px) - var(--cm-tab-lineno, 26px) + var(--cm-tab-gap, 13px) + 4px)',
    },
    // ── The row's centre line (mission 11, A6) ──
    // The maintainer: "more padding above the interactive elements than
    // below (they should appear vertically centered)". The tabs stood on
    // the row's floor (6px of air over them, none under), and the
    // buttons on the names' line, 3px under the row's middle (mission 9
    // measured 10px over the app's menu and 4px under it and left it:
    // question 23). Now everything in the row is a box with equal air
    // over and under it, its middle the middle of the row's box over its
    // hairline: the tabs 26px (4px of air in a 35px head), the search
    // pill 24px, the buttons 22 and 20px. The tabs keep their tint, their
    // hairline, their icon column and their names; what they give up is
    // standing on the floor, the shown one joined to the note across the
    // hairline. Full-height tabs (the other way to centre them) keep the
    // join but put a tab's edge on the window's own, and the field that
    // opens in the search pill's place would be a lone full-height box
    // in the bar's middle.
    // (Selectors of their own: a rule with one of `windowTabStrip`'s
    // selectors would replace it whole. A code window's bar in the note
    // keeps the tabs on its floor: this is the pane's head alone.)
    [`${BAR_PANEL} > .cm-toolbar-strip`]: {
        // The row's whole height, so a tab's ring and shadow are not cut
        // by the strip (it clips, to scroll sideways).
        'align-self': 'stretch',
        'align-items': 'center',
        'padding-bottom': 0,
        'margin-bottom': 0,
    },
    [`${BAR_PANEL} > .cm-toolbar-strip .cm-toolbar-tab:not(.cm-toolbar-tab-add)`]: {
        height: '26px',
        // A whole number of pixels to a line: at the strip's 1.4 (18.2px
        // for 13px type) Chromium floors the half-leading and the name
        // stood 0.6px over the tab's middle.
        'line-height': '17px',
        'border-bottom': '1px solid var(--cm-tab-border, color-mix(in srgb, var(--cm-foreground, currentColor) 18%, transparent))',
        'border-radius': '6px',
    },
    [`${BAR_PANEL} > .cm-toolbar-strip > .cm-toolbar-input-container`]: {
        height: '26px',
        'margin-bottom': 0,
        // What lifts the shown tab off the bar where no hairline does.
        'box-shadow': 'var(--ezco-mde-elevation-tab)',
        'border-bottom': '1px solid var(--cm-tab-border, color-mix(in srgb, var(--cm-foreground, currentColor) 18%, transparent))',
        'border-radius': '6px',
    },
    // The field's text on the tabs' names' line: the same 17px line, and
    // padding to fill the tab's 24px so a press anywhere in it is the
    // field's (a 24px line put the text half a pixel over the names).
    [`${BAR_PANEL} > .cm-toolbar-strip > .cm-toolbar-input-container > .cm-toolbar-input`]: {
        'line-height': '17px',
        'padding-block': '3.5px',
    },
    // The field's list: a list under the row, 4px clear of its hairline,
    // every corner round (it hung from a tab on the floor, square at the
    // corner the tab stood on).
    [`${BAR_PANEL} > .cm-search-results`]: {
        'margin-top': '4px',
        'border-start-start-radius': '8px',
    },
    // ── The room a host keeps (m8 C6) ──
    // A top pane's head leaves room at its ends for what the host draws
    // over it (a window's controls, a theme switch): the host sets
    // `--ezco-mde-head-inset-start` and `--ezco-mde-head-inset-end` on any
    // ancestor (0 by default), added to the head's own 8px. Only the panes
    // on the workspace's top edge, at its start or end (`data-edges`,
    // splits.ts), take them.
    '.ezco-mde-workspace .ezco-mde-pane[data-edges~="top"][data-edges~="start"] > .ezco-mde-pane-head': {
        'padding-inline-start': 'calc(8px + var(--ezco-mde-head-inset-start, 0px))',
    },
    '.ezco-mde-workspace .ezco-mde-pane[data-edges~="top"][data-edges~="end"] > .ezco-mde-pane-head': {
        'padding-inline-end': 'calc(8px + var(--ezco-mde-head-inset-end, 0px))',
    },
    // `createWorkspace({ chrome: 'window' })`: the top panes' heads are the
    // window's title bar, `--ezco-mde-head-height` tall (40px) with its
    // hairline. Everything in it is centred on the middle of the row over
    // that hairline (mission 11, A6): a host centres what it draws over
    // the bar (a window's lights, the app's menu) at half of
    // `--ezco-mde-head-height - 1px` down, and they are one line with the
    // tabs' names (m8 C2 had the names 15px above the head's floor, and a
    // host's controls C px down a head of C + 15px: below the middle).
    '.ezco-mde-workspace.ezco-mde-workspace--window > .ezco-mde-pane[data-edges~="top"] > .ezco-mde-pane-head': {
        'box-sizing': 'border-box',
        'min-height': 'var(--ezco-mde-head-height, 40px)',
    },
    // A tab's bar (its toolbar and indicators): laid out as the head's own
    // children, drawn only while its tab is shown (workspace.ts keeps an
    // editor per tab, the others' bars and bodies `hidden`).
    [`${PANE_HEAD} > .ezco-mde-pane-bar`]: {
        display: 'contents',
    },
    [`${PANE_HEAD} > .ezco-mde-pane-bar[hidden]`]: {
        display: 'none',
    },
    // The side panel's button at the head's start, on the row's centre
    // line as the tab names are.
    //
    // One place in every state (mission 11, A1): mission 10's fix round
    // moved it 4px in only while the tabs were listed in the panel (to
    // put its glyph on the list's icons' centre line), so it stepped
    // sideways whenever the panel was shown or hidden with the tabs
    // there, and the maintainer saw it. The 4px are the bar's own now,
    // with the tabs in the bar too: the glyph is on that line (26px from
    // the pane's edge, where a bar begins at it) whether the list is
    // drawn or not, and nothing about the panel or the tabs moves it.
    [`${PANE_HEAD} > .ezco-mde-pane-bar > .ezco-mde-chrome-start`]: {
        'align-self': 'center',
        'margin-inline-start': '4px',
    },
    // A pane that does not begin at the window's start begins at a split's
    // divider: the button keeps a little more clear of it.
    [`.ezco-mde-workspace .ezco-mde-pane:not([data-edges~="start"]) > .ezco-mde-pane-head > .ezco-mde-pane-bar > .ezco-mde-chrome-start`]: {
        'margin-inline-start': '6px',
    },
    // The indicators (the live status) at the head's end.
    [`${PANE_HEAD} > .ezco-mde-pane-bar > .ezco-mde-chrome-end`]: {
        'align-self': 'center',
        flex: 'none',
    },
    // ── The bar with the tabs in the side panel (`layout.tabs: side`,
    // m10 item 4; workspace.ts sets `is-side-tabs` on a pane whose tabs
    // are listed in its panel) ──
    // The bar draws no tab then, and nothing that reads as one (mission
    // 11, A2: mission 10 left the shown tab's field there as a muted
    // title, and the maintainer saw "a tab for the currently open item"
    // beside the row that already names it). What it holds between the
    // side panel's button and its end is a search pill, centred on the
    // bar: the toolbar's field at rest. It never says the note's name: a
    // magnifier, what the field does, the key that focuses it. What VS
    // Code's command centre and Slack's and Linear's title-bar search do:
    // the row has a purpose and says nothing twice.
    //
    // Two elements share the one place. The pill (workspace.ts,
    // `searchPill`) is drawn while the field rests; the toolbar's panel
    // is laid out under it, clipped to nothing and out of the pointer's reach
    // (not `display: none` or `visibility: hidden`: the palette's key and
    // Tab focus the field, and a box that is not drawn takes no focus).
    // Once the field has the focus, or its list has a line to say (a
    // status, a question, a vault's progress), the panel is drawn and the
    // pill is not. So the field is exactly the one it was, where the pill
    // stood, and nothing in script keeps which of the two shows.
    //
    // Centred on the bar, not on the note's column: a file shown as code
    // has no such column, and mission 10's title stepped sideways between
    // a note's tab and a code file's. 320px, never more than 40% of the
    // bar's room, and kept clear of the bar's two ends (the button and a
    // host's inset at the start, the indicators and a host's inset at the
    // end) however lopsided a host's insets are.
    '.ezco-mde-bar-search': {
        display: 'none',
    },
    [SIDE_BAR]: {
        '--ezco-mde-bar-search-width': 'min(320px, 40cqi)',
        // The field opened in the pill's place is as wide as the pill.
        '--ezco-mde-bar-field-width': 'var(--ezco-mde-bar-search-width)',
    },
    [`${SIDE_BAR} > .ezco-mde-bar-search, ${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-toolbar.ezco-mde-tabbar`]: {
        position: 'absolute',
        // 52px at each end: the head's 8px, the button's 4px and its 28px,
        // 12px clear of it.
        'inset-inline-start': 'clamp(calc(52px + var(--ezco-mde-head-inset-start, 0px)), calc(50% - var(--part-width) / 2), calc(100% - 52px - var(--ezco-mde-head-inset-end, 0px) - var(--part-width)))',
        width: 'var(--part-width)',
    },
    [`${SIDE_BAR} > .ezco-mde-bar-search`]: {
        '--part-width': 'var(--ezco-mde-bar-search-width)',
        // On the centre line of the row's box over its hairline.
        top: '50%',
        transform: 'translateY(-50%)',
        display: 'inline-flex',
        'align-items': 'center',
        gap: '8px',
        'box-sizing': 'border-box',
        height: '24px',
        margin: 0,
        padding: '0 5px 0 8px',
        border: 0,
        'border-radius': '6px',
        // The app menu's button's resting fill: the row tint, a step under
        // a menu's hovered row.
        background: 'color-mix(in srgb, var(--ezco-mde-context-menu-item-bg-hover) 85%, transparent)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1,
        'text-align': 'start',
        cursor: 'pointer',
        outline: 'none',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    // Pointed at: a step that can be seen, the tabs' own hover surface
    // (A fix 3: the row tint's last 15% was 242 to 240 of 255).
    [`${SIDE_BAR} > .ezco-mde-bar-search:hover`]: {
        background: 'var(--ezco-mde-surface-tab-hover)',
        color: 'var(--ezco-mde-fg)',
    },
    [`${SIDE_BAR} > .ezco-mde-bar-search > svg`]: {
        display: 'block',
        flex: 'none',
    },
    [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-label`]: {
        // The field's own face and size: the words stand for its text,
        // and are in its place.
        'font-family': 'var(--cm-font-family)',
        'font-size': 'var(--cm-toolbar-font-size, 13px)',
        flex: '1 1 auto',
        'min-width': 0,
        overflow: 'hidden',
        'white-space': 'nowrap',
        'text-overflow': 'ellipsis',
    },
    // The key, a muted keycap: the settings page's keycap, smaller and
    // without its heavier foot.
    [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-key`]: {
        flex: 'none',
        display: 'inline-flex',
        'align-items': 'center',
        'box-sizing': 'border-box',
        height: '16px',
        padding: '0 4px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '4px',
        background: 'var(--ezco-mde-surface-field-clear)',
        'font-family': 'inherit',
        'font-size': '11px',
        'line-height': 1,
        'white-space': 'nowrap',
    },
    [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-key:empty`]: {
        display: 'none',
    },
    // The field, in the pill's place; at rest laid out and not drawn.
    [`${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-toolbar.ezco-mde-tabbar`]: {
        '--part-width': 'var(--ezco-mde-bar-field-width)',
        top: 0,
        bottom: 0,
        flex: 'none',
        'padding-inline': 0,
    },

    [`${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-toolbar.ezco-mde-tabbar:not(:focus-within):not(:has(> .cm-search-results:not(:empty)))`]: {
        // (Clipped to nothing, not made transparent: the toolbar fades
        // its opacity, and the strip faded in whenever the tabs came back
        // to the bar.)
        'clip-path': 'inset(50%)',
        'pointer-events': 'none',
    },
    [`${SIDE_BAR}:has(> .cm-toolbar-panel:focus-within) > .ezco-mde-bar-search, ${SIDE_BAR}:has(> .cm-toolbar-panel > .cm-search-results:not(:empty)) > .ezco-mde-bar-search`]: {
        visibility: 'hidden',
    },
    // The field fills the pill's width (in a strip it is as wide as its
    // name), and its list is at least as wide, at most its usual 560px:
    // it may reach past the field's end, over the bar.
    [`${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-tabbar > .cm-toolbar-strip`]: {
        flex: '1 1 auto',
    },
    [`${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-tabbar > .cm-toolbar-strip > .cm-toolbar-input-container`]: {
        flex: '1 1 auto',
        'min-width': 0,
    },
    [`${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-tabbar > .cm-toolbar-strip > .cm-toolbar-input-container > .cm-toolbar-input`]: {
        'field-sizing': 'fixed',
        flex: '1 1 auto',
        width: '100%',
        'max-width': 'none',
    },
    [`${SIDE_BAR} > .cm-toolbar-panel.ezco-mde-tabbar > .cm-search-results`]: {
        'min-width': 'max(260px, 100%)',
        'max-width': 'min(560px, 60vw)',
    },
    // The indicators keep the bar's end (the panel, which pushed them
    // there, is out of the flow).
    [`${SIDE_BAR} > .ezco-mde-chrome-end`]: {
        'margin-inline-start': 'auto',
    },
    // The words in the field's face are 195px; with the magnifier and the
    // key they need a pill of 288px, which 40% of the bar is from 720px
    // of bar. Under that the pill says "Search" alone beside its key,
    // whole, where the sentence was cut with an ellipsis.
    [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-short`]: {
        display: 'none',
    },
    '@container ezco-mde-head (max-width: 719.98px)': {
        [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-label:not(.ezco-mde-bar-search-short)`]: {
            display: 'none',
        },
        [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-short`]: {
            display: 'block',
        },
    },
    // Under 520px of bar the pill is the magnifier alone, a button of the
    // bar's own size (the side panel's, the app menu's); the field it
    // opens takes what the bar has.
    '@container ezco-mde-head (max-width: 520px)': {
        [SIDE_BAR]: {
            '--ezco-mde-bar-search-width': '28px',
            '--ezco-mde-bar-field-width': 'min(320px, 100cqi - 104px)',
        },
        [`${SIDE_BAR} > .ezco-mde-bar-search`]: {
            height: '20px',
            padding: 0,
            'justify-content': 'center',
        },
        [`${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-label, ${SIDE_BAR} > .ezco-mde-bar-search > .ezco-mde-bar-search-key`]: {
            display: 'none',
        },
    },
    // The panel that lists the tabs stands at the pane's start edge, as a
    // window's sidebar does, not against the note's column: the row's
    // spare room goes between the panel and the note instead of before
    // the panel (two auto margins share it as the centring did, so the
    // note stays exactly where it was). Beside a file shown as code the
    // rail is at the pane's edge already, so the list is in one place
    // whichever tab is shown; centred with the note, it stepped sideways
    // between a note's tab and a code file's. The first margin is on what
    // follows the rail (the gutter; the note's column in an editor
    // without one), not on the rail: a tab that is not shown has no list
    // in its rail, and one with no outline then has no rail drawn, only
    // its reserve; its note must stand where it will when it is shown.
    '.ezco-mde-workspace .ezco-mde-pane.is-side-tabs .ezco-mde-content > .ezco-mde-gutter, .ezco-mde-workspace .ezco-mde-pane.is-side-tabs .ezco-mde-content:not(:has(> .ezco-mde-gutter)) > .ezco-mde-body-host': {
        'margin-inline-start': 'auto',
    },
    '.ezco-mde-workspace .ezco-mde-pane.is-side-tabs .ezco-mde-content::after': {
        'margin-inline-start': 'auto',
    },
    // ── The side panel docked (`none`) ──
    // In `lines` the side panel with the tabs in the bar is part of the
    // page: the outline beside the note's column, on the note's ground,
    // with no edge. Without lines nothing tells it from the note there,
    // so in `none` it is always what it is with the tabs' list in it: a
    // column of the bars' surface at the pane's start edge, the whole
    // height of the pane, one shell with the bar. The same four things
    // the list's rules above set, read from tokens so that this is no
    // rule of `none`'s own: the two margins that put the panel at the
    // edge and leave the note where it was (`--ezco-mde-panel-dock`: 0,
    // or auto), the column's height and surface, and an inset at its end
    // so a filled row does not touch the column's edge.
    '.ezco-mde-content > .ezco-mde-gutter, .ezco-mde-content:not(:has(> .ezco-mde-gutter)) > .ezco-mde-body-host, .ezco-mde-content::after': {
        'margin-inline-start': 'var(--ezco-mde-panel-dock)',
    },
    '.ezco-mde-content > .ezco-mde-rail': {
        height: 'var(--ezco-mde-panel-height)',
        background: 'var(--ezco-mde-surface-panel)',
    },
    '.ezco-mde-content > .ezco-mde-rail > .ezco-mde-sidebar, .ezco-mde-content > .ezco-mde-rail > .ezco-mde-files': {
        'padding-inline-end': 'var(--ezco-mde-panel-inset)',
    },
    '.ezco-mde-workspace .ezco-mde-pane-body': {
        'container-type': 'inline-size',
        'container-name': 'ezco-mde-pane',
        flex: '1 1 0',
        'min-height': 0,
        'overflow-y': 'auto',
        display: 'flex',
        'flex-direction': 'column',
    },
    '.ezco-mde-workspace .ezco-mde-pane-body[hidden]': {
        display: 'flex',
        visibility: 'hidden',
    },
    // A narrow pane leaves the outline out (a pane is the note's host:
    // the window's width says nothing of it). Under 720px the outline's
    // column goes, and the rail with it unless the file tree was asked
    // for (⌘⇧E still shows it).
    '@container ezco-mde-pane (max-width: 720px)': {
        // (Read by rail.ts to know the pane is this narrow.)
        '.ezco-mde-rail': {
            '--ezco-mde-rail-narrow': '1',
        },
        '.ezco-mde-rail:not(.is-peek)': {
            display: 'none',
        },
        // Asked for there (the button at the bar's start, ⌥⌘B, ⌘⇧E), the
        // panel opens over the note as a drawer at the pane's start: it
        // takes no room in the row (the margin gives its width back), so
        // the note does not move or narrow under it.
        '.ezco-mde-rail.is-peek, .ezco-mde-rail.is-peek.is-collapsed': {
            display: 'block',
            'z-index': 30,
            width: 'min(var(--ezco-mde-rail-width), calc(100cqi - 56px))',
            'margin-inline-end': 'calc(-1 * min(var(--ezco-mde-rail-width), calc(100cqi - 56px)))',
            height: 'var(--ezco-mde-rail-height, 100vh)',
            background: 'var(--ezco-mde-surface-drawer)',
            'box-sizing': 'border-box',
            // (`none`: the docked panel's own insets, 8px at its rows'
            // end, not 12px more.)
            'padding-inline-end': 'var(--ezco-mde-drawer-inset)',
            'border-inline-end': '1px solid var(--ezco-mde-line-overlay)',
            // Its own shadow, and the note dimmed under it (a spread the
            // pane's scroller clips to the pane): a layer, not a column.
            'box-shadow': 'var(--ezco-mde-elevation-overlay), 0 0 0 100vmax var(--ezco-mde-scrim)',
            animation: 'ezco-mde-rail-in 140ms ease-out',
        },
    },
    // (Outside the query: a rule of its own may not nest another's panels.)
    '.ezco-mde-rail.is-peek > .ezco-mde-sidebar, .ezco-mde-rail.is-peek > .ezco-mde-files': {
        width: 'auto',
        'min-width': 0,
    },
    '@keyframes ezco-mde-rail-in': {
        from: { transform: 'translateX(-16px)', opacity: 0 },
        to: { transform: 'none', opacity: 1 },
    },
    '.ezco-mde-workspace .ezco-mde-pane-editor': {
        flex: '1 0 auto',
        'min-width': 0,
        display: 'flex',
    },
    // A split's handle, on the seam between its two panes: a hairline,
    // its grip 9px wide (centred on the seam), the accent while pointed at
    // or held. splits.ts gives it a size of 0 along the seam's axis.
    '.ezco-mde-workspace > .ezco-mde-split-handle': {
        position: 'absolute',
        'z-index': 3,
        'touch-action': 'none',
    },
    '.ezco-mde-workspace > .ezco-mde-split-handle[data-direction="row"]': {
        'inline-size': '9px !important',
        'margin-inline-start': '-4px',
        cursor: 'col-resize',
    },
    '.ezco-mde-workspace > .ezco-mde-split-handle[data-direction="column"]': {
        'block-size': '9px !important',
        'margin-top': '-4px',
        cursor: 'row-resize',
    },
    // The seam between two panes: a hairline, or (`none`) a groove of the
    // bars' surface `--ezco-mde-gap-region` wide, drawn over the panes'
    // edges inside the handle's 9px, so no pane moves or changes size.
    '.ezco-mde-workspace > .ezco-mde-split-handle::before': {
        content: '""',
        position: 'absolute',
        background: 'var(--ezco-mde-gap-fill)',
        transition: 'background-color 120ms ease-out',
    },
    '.ezco-mde-workspace > .ezco-mde-split-handle[data-direction="row"]::before': {
        'inset-block': 0,
        'inset-inline-start': 'calc((9px - var(--ezco-mde-gap-region)) / 2)',
        'inline-size': 'var(--ezco-mde-gap-region)',
    },
    '.ezco-mde-workspace > .ezco-mde-split-handle[data-direction="column"]::before': {
        'inset-inline': 0,
        top: 'calc((9px - var(--ezco-mde-gap-region)) / 2)',
        'block-size': 'var(--ezco-mde-gap-region)',
    },
    '.ezco-mde-workspace > .ezco-mde-split-handle:hover::before, .ezco-mde-workspace > .ezco-mde-split-handle.is-held::before': {
        background: 'var(--ezco-mde-accent)',
    },
    // While a handle is held nothing under the pointer takes it (a code
    // block's text, an iframe), and the text is not selected.
    '.ezco-mde-workspace.is-resizing': {
        'user-select': 'none',
    },
    '.ezco-mde-workspace.is-resizing > .ezco-mde-pane': {
        'pointer-events': 'none',
    },
    // Codeblocks have their own sticky toolbar at the top of the
    // block. Align the indicator icon's stuck position with that
    // toolbar so they read as a single horizontal band when both are
    // pinned at the viewport top.
    '.ezco-mde-block-action-btn[data-block-type="ezcodeBlock"] .ezco-mde-block-action-btn-icon, .ezco-mde-block-action-btn[data-block-type="codeBlock"] .ezco-mde-block-action-btn-icon': {
        top: '6px',
    },
    // Generic context-menu component (also used by future menus —
    // slash commands, link previews, etc.). Themed for a rich-text
    // editor surface — sans-serif throughout, decoupled from the
    // codeblock package's monospace toolbar vars.
    '.ezco-mde-context-menu': {
        display: 'flex',
        'flex-direction': 'column',
        'min-width': '200px',
        padding: 'var(--ezco-mde-row-inset)',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '6px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        outline: 'none',
        // Sans-serif for the menu surface — the metaphor here is the
        // rich-text editor's affordances, not the code editor's.
        'font-family': 'var(--ezco-mde-chrome-font)',
    },
    '.ezco-mde-context-menu-item': {
        display: 'flex',
        'align-items': 'center',
        gap: '10px',
        padding: 'var(--ezco-mde-row-pad-y) var(--ezco-mde-row-pad-x)',
        background: 'transparent',
        color: 'inherit',
        border: 'none',
        'border-radius': 'var(--ezco-mde-row-radius)',
        cursor: 'pointer',
        'font-family': 'inherit',
        'font-size': '13px',
        // Whole pixels: 1.3 is 16.9, which sets the label off the row's middle.
        'line-height': '17px',
        'text-align': 'left',
        outline: 'none',
    },
    // macOS-style single highlight: only the *focused* item is coloured.
    // Pointer hover doesn't get its own `:hover` rule — instead the menu
    // moves DOM focus to the hovered item (see ContextMenu.buildDom's
    // `mouseenter` handler), so there's only ever one accented row whether
    // the user is arrowing with the keyboard or pointing with the mouse.
    '.ezco-mde-context-menu-item:focus, .ezco-mde-context-menu-item:focus-visible': {
        background: 'var(--ezco-mde-accent)',
        color: 'var(--ezco-mde-accent-fg)',
        outline: 'none',
    },
    '.ezco-mde-context-menu-item[aria-disabled="true"]': {
        opacity: 0.4,
        cursor: 'default',
    },
    // The key that does what the item does, at the item's end: quieter
    // than the label and a size down, 24px clear of the longest label.
    // (Pushed there by its own margin, as the switch and the check are:
    // the label is the item's bare text.)
    '.ezco-mde-context-menu-shortcut': {
        flex: 'none',
        'margin-left': 'auto',
        'padding-left': '24px',
        'font-size': '12px',
        'white-space': 'nowrap',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // A nested list behind the item: a chevron at its end, in the icons'
    // box and weight.
    '.ezco-mde-context-menu-chevron': {
        flex: 'none',
        display: 'inline-flex',
        'align-items': 'center',
        'margin-left': 'auto',
        'padding-left': '16px',
        // The chevron's own 16px box has air on its right: 4px back, so
        // its point stands where a shortcut's last letter does.
        'margin-right': '-4px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-context-menu-chevron > svg': {
        display: 'block',
    },
    '.ezco-mde-context-menu-item:focus .ezco-mde-context-menu-shortcut, .ezco-mde-context-menu-item:focus .ezco-mde-context-menu-chevron': {
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-context-menu-item:focus .ezco-mde-context-menu-shortcut': {
        opacity: 0.85,
    },
    // A submenu (ui/context-menu.ts): a menu of its own surface beside the
    // item it hangs from, placed by script relative to its parent menu.
    // The item stays marked while its submenu is open and the focus is in
    // it: the menus' quiet row tint, the accent being the focused row's.
    '.ezco-mde-context-menu:has(> .ezco-mde-context-submenu)': {
        position: 'relative',
    },
    '.ezco-mde-context-submenu': {
        position: 'absolute',
        // Over the parent menu's own rows where the two overlap (a window
        // too narrow for both).
        'z-index': 1,
        width: 'max-content',
    },
    '.ezco-mde-context-menu-item[aria-expanded="true"]:not(:focus)': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    // A row that holds a choice (ui/context-menu.ts, `choice`: the app
    // menu's Theme): the label as an item's, a segmented control at its
    // end.
    '.ezco-mde-context-menu-choice': {
        cursor: 'default',
        // The label on the glyph's and the control's line: with the rows'
        // 1.3 line the engine floors the odd half-leading and the words
        // sat a pixel high beside a 24px control (m10's reader, M4). A
        // line as tall as the type has none to floor; the control sets
        // the row's height.
        'line-height': 1,
        // The control is 24px tall in a row whose text line is 17px: the
        // row keeps the others' height (7px + 17px + 7px) by 3.5px less
        // above and below.
        'padding-top': 'calc(var(--ezco-mde-row-pad-y) - 3.5px)',
        'padding-bottom': 'calc(var(--ezco-mde-row-pad-y) - 3.5px)',
    },
    // (No fill, pointed at or with the keys on it: the row is no thing to
    // press. Its marks are the chosen segment's raised look and, for the
    // keyboard, that segment's ring.)
    '.ezco-mde-context-menu-choice > .ezco-mde-segmented': {
        'margin-left': 'auto',
    },
    // A quiet line that is not an item (the app menu's foot: the build).
    '.ezco-mde-context-menu-note': {
        // On the labels' left edge: the rows' inset, the icon column
        // (20px) and its gap (10px).
        padding: '4px var(--ezco-mde-row-pad-x) 3px calc(var(--ezco-mde-row-pad-x) + 30px)',
        'font-size': '12px',
        'line-height': 1.3,
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'user-select': 'text',
    },
    // The chrome's own buttons outside a note (the menu's button, the
    // segmented control, the settings page's controls) draw their focus
    // only for the keyboard (`:focus-visible`, each its own rule). A
    // page's own sheet may ring every focused button (the demo's does:
    // `button:focus { outline: 4px auto … }`, Vite's template), which a
    // class alone does not outrank: said here with `:focus` in it.
    ':is(.ezco-mde-app-menu-button, .ezco-mde-segment, .ezco-mde-settings-tab, .ezco-mde-switch, .ezco-mde-settings-button, .ezco-mde-settings-reset):focus:not(:focus-visible)': {
        outline: 'none',
    },
    // ─────────────────────────────────────────────────────────────
    // A slider (ui/range.ts): a thin neutral track, the accent filling it
    // up to the thumb, a round white thumb with a hairline; one look in
    // the doodle's brush and on the settings page, whatever the engine's
    // own. The fill ends at `--ezco-mde-range-at` (set from the value) in
    // Chromium and WebKit; Firefox has its own progress part.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-range': {
        '-webkit-appearance': 'none',
        appearance: 'none',
        height: '16px',
        margin: '0',
        padding: '0',
        background: 'transparent',
        cursor: 'pointer',
        outline: 'none',
        '--ezco-mde-range-track': 'color-mix(in srgb, var(--ezco-mde-context-menu-color) 18%, transparent)',
    },
    '.ezco-mde-range::-webkit-slider-runnable-track': {
        height: '4px',
        'border-radius': '2px',
        background: 'linear-gradient(to right, var(--ezco-mde-accent) var(--ezco-mde-range-at, 0%), var(--ezco-mde-range-track) var(--ezco-mde-range-at, 0%))',
    },
    '.ezco-mde-range::-webkit-slider-thumb': {
        '-webkit-appearance': 'none',
        'box-sizing': 'border-box',
        width: '14px',
        height: '14px',
        // Centred on the 4px track.
        'margin-top': '-5px',
        border: '1px solid var(--ezco-mde-line-strong)',
        'border-radius': '50%',
        background: 'var(--ezco-mde-accent-fg)',
        'box-shadow': '0 1px 2px color-mix(in srgb, var(--ezco-mde-context-menu-color) 24%, transparent)',
    },
    '.ezco-mde-range::-moz-range-track': {
        height: '4px',
        'border-radius': '2px',
        background: 'var(--ezco-mde-range-track)',
    },
    '.ezco-mde-range::-moz-range-progress': {
        height: '4px',
        'border-radius': '2px',
        background: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-range::-moz-range-thumb': {
        'box-sizing': 'border-box',
        width: '14px',
        height: '14px',
        border: '1px solid var(--ezco-mde-line-strong)',
        'border-radius': '50%',
        background: 'var(--ezco-mde-accent-fg)',
        'box-shadow': '0 1px 2px color-mix(in srgb, var(--ezco-mde-context-menu-color) 24%, transparent)',
    },
    '.ezco-mde-range:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '2px',
        'border-radius': '4px',
    },
    // ─────────────────────────────────────────────────────────────
    // A segmented control (ui/segmented.ts): a track, a button per
    // choice, the chosen one raised. One look in the menu and on the
    // settings page.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-segmented': {
        display: 'inline-flex',
        'align-items': 'stretch',
        gap: '2px',
        padding: '2px',
        'box-sizing': 'border-box',
        height: '24px',
        'border-radius': '6px',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '12px',
        flex: 'none',
    },
    '.ezco-mde-segment': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        gap: '4px',
        'min-width': '28px',
        margin: '0',
        padding: '0 6px',
        border: '0',
        'border-radius': '4px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        font: 'inherit',
        'line-height': 1,
        cursor: 'pointer',
        outline: 'none',
    },
    '.ezco-mde-segment > svg': {
        display: 'block',
        flex: 'none',
    },
    '.ezco-mde-segment:hover': {
        color: 'var(--ezco-mde-context-menu-color)',
    },
    // The chosen one: the menu's surface, lifted toward white (the accent's
    // own foreground is the theme's white in both themes), so it is the
    // lighter of the two in dark as in light; a hairline round it.
    '.ezco-mde-segment[aria-checked="true"]': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent-fg) 16%, var(--ezco-mde-surface-overlay))',
        color: 'var(--ezco-mde-context-menu-color)',
        'box-shadow': 'var(--ezco-mde-elevation-control)',
    },
    // The ring on the segment's own edge: 2px, which is the track's
    // padding, so it stays inside the track (1px out, it poked past the
    // track's end).
    '.ezco-mde-segment:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '0px',
    },
    // ─────────────────────────────────────────────────────────────
    // The app's menu (ui/app-menu.ts): a chevron at a title bar's end, a
    // 28×20px target, and the menu under it, the context menu's own
    // surface at about 260px.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-app-menu-button': {
        position: 'relative',
        'z-index': 1,
        flex: 'none',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        'box-sizing': 'border-box',
        width: '28px',
        height: '20px',
        margin: '0',
        padding: '0',
        border: '0',
        'border-radius': '6px',
        // A shape at rest (m10's readers: a bare chevron at a tab strip's
        // end read as "more tabs", and beside a window's controls as a
        // fourth one; at half the row tint it was still a stray chevron
        // on white): the pill always drawn, a step under the menus' row
        // tint, the chevron in the full ink.
        background: 'color-mix(in srgb, var(--ezco-mde-context-menu-item-bg-hover) 85%, transparent)',
        color: 'var(--ezco-mde-fg)',
        cursor: 'pointer',
        outline: 'none',
        transition: 'background-color 120ms ease, color 120ms ease',
    },
    // The host is not ready (host.ts): a dot at the button's corner, in
    // the danger colour, there without the menu being opened.
    '.ezco-mde-app-menu-button.is-host-trouble': {
        position: 'relative',
    },
    '.ezco-mde-app-menu-button.is-host-trouble::after': {
        content: '""',
        position: 'absolute',
        top: '2px',
        'inset-inline-end': '2px',
        width: '7px',
        height: '7px',
        'border-radius': '50%',
        background: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-app-menu-button > svg': {
        display: 'block',
    },
    '.ezco-mde-app-menu-button:hover, .ezco-mde-app-menu-button[aria-expanded="true"]': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-app-menu-button:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '1px',
    },
    // ─────────────────────────────────────────────────────────────
    // The settings page (extensions/settings-page.ts): in the note's
    // place, a block of at most 860px, a sidebar of sections (200px) and
    // a pane of cards beside it, as a macOS settings window; in the
    // chrome's face at 13px throughout, never the note's serif.
    //
    // While it is shown the note's column, its gutter and its comments
    // are not drawn, and the row is the page's (no reserve keeps a
    // column's place: there is none); the side panel stays.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde--settings > .ezco-mde-content > :is(.ezco-mde-gutter, .ezco-mde-body-host, .ezco-mde-annotations, .ezco-mde-comments)': {
        display: 'none',
    },
    '.ezco-mde--settings > .ezco-mde-content::before, .ezco-mde--settings > .ezco-mde-content::after': {
        display: 'none',
    },
    // A settings page has no outline: the outline's panel is not drawn
    // beside it, and a side panel with nothing else to show (no files, no
    // list of tabs) takes no room, so the page's own sidebar stands at the
    // editor's left edge and not after an empty column.
    '.ezco-mde--settings > .ezco-mde-content > .ezco-mde-rail > .ezco-mde-sidebar, .ezco-mde--settings > .ezco-mde-content > .ezco-mde-rail:not(:has(> :not([hidden], .ezco-mde-sidebar)))': {
        display: 'none',
    },
    // A settings window: [ side | pane ]. The side is a column the height
    // of the page at its left edge; the pane is the rest, its cards one
    // column of at most 640px centred in it.
    //
    // The surfaces are the app's own (mission 11, A7; the maintainer: "It
    // also doesn't entirely make sense for the panel and the page to have
    // their own background color that is distinct from the editor's and
    // any other side panels"). The page has no ground of its own: it
    // stands on the note's. Its side is a side panel like the tab list's
    // and the outline's: the note's surface, their hairline down its
    // inner edge, their width, their insets, their rows. Mission 10 had
    // tinted the light page because white cards on white vanished; that
    // is solved in the cards now (below), the only fill on the page.
    '.ezco-mde-settings-page': {
        flex: '1 1 0',
        'min-width': 0,
        display: 'flex',
        'box-sizing': 'border-box',
        'container-type': 'inline-size',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': '18px',
        color: 'var(--ezco-mde-context-menu-color)',
        // It holds the focus when it opens, and draws nothing for it: a
        // ring is for a key pressed on one of its controls.
        outline: 'none',
    },
    '.ezco-mde-settings': {
        flex: '1 1 0',
        'min-width': 0,
        display: 'flex',
        'align-items': 'stretch',
    },
    '.ezco-mde-settings-side': {
        flex: 'none',
        width: 'var(--ezco-mde-rail-width)',
        'box-sizing': 'border-box',
        'border-inline-end': '1px solid var(--ezco-mde-line-section)',
        background: 'var(--ezco-mde-surface-sunken)',
    },
    // The sidebar: one row per section, the side panels' rows (28px, the
    // rows' own corner and padding, inset 8px); it stays at the top of
    // the column while a long section scrolls. It begins the rows' inset
    // under the column's top, as the tab list does. (It had 32px of
    // padding there, to level its first row with the pane's title: the
    // "inexplicable row of padding" the maintainer saw, more than a
    // row's height of nothing over the first section.)
    '.ezco-mde-settings-sidebar': {
        display: 'flex',
        'flex-direction': 'column',
        position: 'sticky',
        top: '0',
        padding: 'var(--ezco-mde-row-inset) 8px',
    },
    '.ezco-mde-settings-tab': {
        // Its tile's colour, unless its section has one below: the
        // neutral grey (Shortcuts, Advanced).
        '--ezco-mde-settings-tile': 'color-mix(in srgb, color-mix(in srgb, var(--ezco-mde-fg) 55%, var(--ezco-mde-bg)) 92%, black)',
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        height: '28px',
        'box-sizing': 'border-box',
        margin: '0',
        padding: '0 var(--ezco-mde-row-pad-x)',
        border: '0',
        'border-radius': 'var(--ezco-mde-row-radius)',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-color)',
        font: 'inherit',
        'text-align': 'left',
        'white-space': 'nowrap',
        cursor: 'pointer',
        outline: 'none',
    },
    // A section's icon: white, in a 20px rounded tile of the section's
    // colour, as System Settings draws them (the colour is the tiles'; the
    // chosen row stays the calm neutral fill).
    '.ezco-mde-settings-tab-icon': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        flex: 'none',
        width: '20px',
        height: '20px',
        'border-radius': '5px',
        background: 'var(--ezco-mde-settings-tile)',
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-settings-tab-icon > svg': { display: 'block', width: '13px', height: '13px' },
    '.ezco-mde-settings-tab-label': {
        display: 'inline-block',
    },
    // The tiles' colours: each from colours the editor has, darkened
    // toward black as far as its white glyph needs to stand at 3:1 or
    // better in both themes (the dark theme's tokens are the lighter:
    // they set the amounts; settings-page.test.ts measures each).
    // Not the writers' hues 3 to 5: those are mixed with the ink, which
    // turns them pale in dark; and hue 0 is the accent itself. The teal
    // and the purple are the accent mixed with the suggestions' green and
    // with the danger red.
    '.ezco-mde-settings-tab[data-section="appearance"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, var(--ezco-mde-accent) 88%, black)',
    },
    '.ezco-mde-settings-tab[data-section="layout"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, var(--ezco-mde-author-0) 55%, black)',
    },
    '.ezco-mde-settings-tab[data-section="typing"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, var(--ezco-mde-author-1) 80%, black)',
    },
    '.ezco-mde-settings-tab[data-section="notes"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 70%, black)',
    },
    '.ezco-mde-settings-tab[data-section="comments"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, var(--ezco-mde-comment-color) 72%, black)',
    },
    '.ezco-mde-settings-tab[data-section="links"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, color-mix(in srgb, var(--ezco-mde-accent) 50%, var(--ezco-mde-suggestion-color)) 75%, black)',
    },
    '.ezco-mde-settings-tab[data-section="sharing"]': {
        '--ezco-mde-settings-tile': 'color-mix(in srgb, color-mix(in srgb, var(--ezco-mde-accent) 50%, var(--ezco-mde-danger)) 82%, black)',
    },
    '.ezco-mde-settings-tab:hover': {
        background: 'color-mix(in srgb, var(--ezco-mde-context-menu-item-bg-hover) 55%, transparent)',
    },
    // The chosen section says so without the keyboard: the menus' whole
    // hover fill. Never a heavier label (mission 11, A5: nothing chosen
    // is bold; it was 600, and the pills' labels each kept the room of
    // their bold form so the row would not shift). (The ring under it is
    // the keyboard's alone; the colour is the tiles', every row's.)
    // (A fix 4: with the weight gone the menus' 6% fill read as a hover.
    // It is the side panels' selected row now: the outline's current
    // heading under a tab list, a pale tint of the accent with its bar.)
    '.ezco-mde-settings-tab[aria-selected="true"]': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent)',
        'box-shadow': 'inset 2px 0 0 var(--ezco-mde-accent)',
    },
    '.ezco-mde-settings-tab:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '-2px',
    },
    // The row of pills (under 720px) fades at an edge with more past it
    // (settings-page.ts marks which).
    '.ezco-mde-settings-sidebar[data-more="end"]': {
        'mask-image': 'linear-gradient(to left, transparent, currentColor 40px)',
    },
    '.ezco-mde-settings-sidebar[data-more="start"]': {
        'mask-image': 'linear-gradient(to right, transparent, currentColor 40px)',
    },
    '.ezco-mde-settings-sidebar[data-more="both"]': {
        'mask-image': 'linear-gradient(to right, transparent, currentColor 40px, currentColor calc(100% - 40px), transparent)',
    },
    // The pane: the section's name, then its cards.
    '.ezco-mde-settings-pane': {
        flex: '1 1 0',
        'min-width': 0,
        'box-sizing': 'border-box',
        padding: '32px 24px 48px',
    },
    '.ezco-mde-settings-column': {
        'max-width': '640px',
        margin: '0 auto',
        display: 'flex',
        'flex-direction': 'column',
        gap: '20px',
    },
    // The title and the captions start where the cards' words do: a
    // card's hairline (1px) and its rows' inset (16px) in.
    '.ezco-mde-settings-head': {
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'space-between',
        gap: '16px',
        'min-height': '28px',
        padding: '0 17px',
    },
    '.ezco-mde-settings-title': {
        margin: '0',
        'font-family': 'inherit',
        'font-size': '20px',
        'line-height': '28px',
        'font-weight': 600,
        'letter-spacing': '0',
        color: 'var(--ezco-mde-context-menu-color)',
    },
    '.ezco-mde-settings-group': {
        display: 'flex',
        'flex-direction': 'column',
        gap: '6px',
    },
    '.ezco-mde-settings-caption': {
        padding: '0 17px',
        'font-size': '12px',
        'line-height': '16px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // A card reads as a card on the note's ground in both themes by a
    // fill of its own: the ink at 3% over that ground (the tabs' tint is
    // the same mix at 6%), inside the menus' hairline. In light a step
    // under the page's white (a white card on white vanished; mission 10
    // tinted the page instead), in dark a step over it (the menus'
    // surface there, within a level).
    '.ezco-mde-settings-card': {
        border: '1px solid var(--ezco-mde-line-card)',
        'border-radius': '10px',
        background: 'var(--ezco-mde-surface-group)',
    },
    // A row: at least 44px, the label (and its quiet line) at the left,
    // the control at the right, on the label's line; a hairline between
    // rows, inset from the left as far as the label is.
    '.ezco-mde-settings-row': {
        position: 'relative',
        display: 'flex',
        // The control on the row's centre line, as its words are as one
        // block (mission 11, A6: it stood on the label's line, 9 to 18px
        // over the middle of a row with a hint under its label).
        'align-items': 'center',
        gap: '16px',
        'min-height': '44px',
        'box-sizing': 'border-box',
        padding: '12px 16px',
    },
    '.ezco-mde-settings-row[hidden]': { display: 'none' },
    // The host's row (`host.ts`) holds sentences (where the notes are, what
    // happened) and up to three buttons: side by side, the buttons took
    // the row and the sentences wrapped in a sliver. The words have the
    // row's width and the buttons stand under them, at the words' edge.
    '.ezco-mde-settings-row.ezco-mde-settings-host': {
        'flex-direction': 'column',
        'align-items': 'stretch',
        gap: '10px',
    },
    '.ezco-mde-settings-host .ezco-mde-settings-row-text': {
        flex: '0 0 auto',
        'overflow-wrap': 'anywhere',
    },
    '.ezco-mde-settings-host .ezco-mde-settings-control': {
        'max-width': 'none',
        'justify-content': 'flex-start',
        'flex-wrap': 'wrap',
    },
    '.ezco-mde-settings-host .ezco-mde-settings-control:empty': { display: 'none' },
    // A row with a line of its own under its two sides (the font's field).
    '.ezco-mde-settings-row--under': {
        'flex-wrap': 'wrap',
        'row-gap': '10px',
    },
    '.ezco-mde-settings-under': { flex: '0 0 100%' },
    '.ezco-mde-settings-under[hidden]': { display: 'none' },
    // The terminal's records: how many are kept, and the button that
    // deletes them, on one line under the switch.
    '.ezco-mde-settings-records': { display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '12px' },
    '.ezco-mde-settings-records[hidden], .ezco-mde-settings-records > button[hidden]': { display: 'none' },
    '.ezco-mde-settings-under > .ezco-mde-settings-field': { width: '100%' },
    '.ezco-mde-settings-row + .ezco-mde-settings-row::before': {
        content: '""',
        position: 'absolute',
        top: '0',
        // Inset at both ends, as System Settings rules its rows.
        left: '16px',
        right: '16px',
        height: '1px',
        background: 'var(--ezco-mde-line-row)',
    },
    '.ezco-mde-settings-row-text': {
        flex: '1 1 0',
        'min-width': 0,
        // The label's line is 20px: a control 20px tall is level with it.
        'line-height': '20px',
    },
    '.ezco-mde-settings-label': {
        color: 'var(--ezco-mde-context-menu-color)',
    },
    '.ezco-mde-settings-hint, .ezco-mde-settings-status': {
        'font-size': '12px',
        'line-height': '16px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-settings-hint': { 'margin-top': '2px' },
    '.ezco-mde-settings-status': {
        'margin-top': '6px',
        display: 'flex',
        'flex-wrap': 'wrap',
        'align-items': 'center',
        gap: '8px',
        color: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-settings-status[hidden]': { display: 'none' },
    // What a person types, in a quiet line: the code's face, in the
    // line's own quiet colour (in the ink it was the heaviest second line
    // on the page). Read whole: never broken at its hyphens.
    '.ezco-mde-settings-code': {
        'font-family': 'var(--cm-font-family, ui-monospace, monospace)',
        'font-size': '12px',
        color: 'inherit',
        'white-space': 'nowrap',
    },
    // What the note shows for it: the note's own face, a size up, so a
    // dash and two hyphens differ at a glance (in the code's face they
    // do not).
    '.ezco-mde-settings-result': {
        'font-family': 'var(--ezco-mde-font)',
        'font-size': '15px',
        'white-space': 'nowrap',
    },
    '.ezco-mde-settings-path-start': {
        flex: '0 1 auto',
        'min-width': 0,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde-settings-path-end': { flex: 'none' },
    '.ezco-mde-settings-path': {
        display: 'flex',
        'white-space': 'nowrap',
        'margin-top': '2px',
        'font-family': 'var(--cm-font-family, ui-monospace, monospace)',
        'font-size': '12px',
        'line-height': '16px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'word-break': 'break-all',
    },
    // The control's side: as tall as the label's line (20px) at least, so
    // a switch sits level with the label; taller controls (a field, a
    // pop-up: 24px) are lifted 2px to share its middle.
    '.ezco-mde-settings-control': {
        // Its own width, and no more than 60% of the row: a control that
        // can give (the slider) gives before it would leave the card.
        flex: '0 1 auto',
        'min-width': 0,
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'flex-end',
        gap: '8px',
        'min-height': '20px',
        'max-width': '60%',
    },
    '.ezco-mde-settings-control > :is(.ezco-mde-segmented, .ezco-mde-select, .ezco-mde-settings-field, .ezco-mde-number, .ezco-mde-slider, .ezco-mde-settings-button, .ezco-mde-keycaps)': {
        'margin-top': '-2px',
        'margin-bottom': '-2px',
    },
    // Reset: a small arrow before the control, there only while the value
    // is a choice, drawn when the row is pointed at or holds the focus.
    '.ezco-mde-settings-reset': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '20px',
        height: '20px',
        margin: '0',
        padding: '0',
        border: '0',
        'border-radius': '5px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        opacity: 0,
        outline: 'none',
        transition: 'opacity 120ms ease',
    },
    '.ezco-mde-settings-reset[hidden]': { display: 'none' },
    '.ezco-mde-settings-reset > svg': { display: 'block', width: '14px', height: '14px' },
    '.ezco-mde-settings-row:hover .ezco-mde-settings-reset, .ezco-mde-settings-row:focus-within .ezco-mde-settings-reset': {
        opacity: 1,
    },
    '.ezco-mde-settings-reset:hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-context-menu-color)',
    },
    '.ezco-mde-settings-reset:focus-visible, .ezco-mde-switch:focus-visible, .ezco-mde-settings-button:focus-visible, .ezco-mde-settings-field:focus-visible, .ezco-mde-select > select:focus-visible, .ezco-mde-slider > input:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '2px',
    },
    // A switch: 36×20, the accent when on, a 16px knob that slides.
    '.ezco-mde-switch': {
        position: 'relative',
        flex: 'none',
        width: '36px',
        height: '20px',
        margin: '0',
        padding: '0',
        border: '0',
        'border-radius': '10px',
        background: 'color-mix(in srgb, var(--ezco-mde-context-menu-color) 22%, transparent)',
        cursor: 'pointer',
        outline: 'none',
        transition: 'background-color 120ms ease',
    },
    '.ezco-mde-switch::after': {
        content: '""',
        position: 'absolute',
        top: '2px',
        left: '2px',
        width: '16px',
        height: '16px',
        'border-radius': '50%',
        background: 'var(--ezco-mde-accent-fg)',
        'box-shadow': '0 0 0 0.5px var(--ezco-mde-line-field), 0 1px 2px color-mix(in srgb, var(--ezco-mde-context-menu-color) 24%, transparent)',
        transition: 'transform 120ms ease',
    },
    '.ezco-mde-switch[aria-checked="true"]': {
        background: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-switch[aria-checked="true"]::after': {
        transform: 'translateX(16px)',
    },
    // A pop-up: the platform's own select, drawn as a quiet bordered
    // control with the family's chevron.
    '.ezco-mde-select': {
        position: 'relative',
        display: 'inline-flex',
        'align-items': 'center',
    },
    '.ezco-mde-select > select': {
        appearance: 'none',
        '-webkit-appearance': 'none',
        height: '24px',
        // No narrower than this; the pop-ups of one section are then
        // made one width (settings-page.ts `level`).
        'min-width': '148px',
        margin: '0',
        padding: '0 26px 0 8px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-surface-control)',
        color: 'var(--ezco-mde-context-menu-color)',
        font: 'inherit',
        'line-height': '22px',
        cursor: 'pointer',
        outline: 'none',
    },
    '.ezco-mde-select > svg': {
        position: 'absolute',
        right: '5px',
        top: '4px',
        'pointer-events': 'none',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // A field (text, a number) and a quiet bordered button.
    '.ezco-mde-settings-field': {
        'box-sizing': 'border-box',
        height: '24px',
        width: '180px',
        margin: '0',
        padding: '0 8px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-surface-control)',
        color: 'var(--ezco-mde-context-menu-color)',
        font: 'inherit',
        outline: 'none',
    },
    '.ezco-mde-settings-field::placeholder': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-number': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '8px',
    },
    '.ezco-mde-number > .ezco-mde-settings-field': {
        width: '64px',
        'font-variant-numeric': 'tabular-nums',
    },
    '.ezco-mde-number-unit, .ezco-mde-slider-end': {
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-slider': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '8px',
        height: '24px',
        'min-width': 0,
    },
    '.ezco-mde-slider > :not(input)': { flex: 'none' },
    '.ezco-mde-slider > input': {
        flex: '0 1 140px',
        width: '140px',
        'min-width': '48px',
    },
    '.ezco-mde-settings-button': {
        height: '24px',
        margin: '0',
        padding: '0 10px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-surface-control)',
        color: 'var(--ezco-mde-context-menu-color)',
        font: 'inherit',
        'white-space': 'nowrap',
        cursor: 'pointer',
        outline: 'none',
    },
    '.ezco-mde-settings-button:hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    // A key, as keycaps: one per modifier and one for the key.
    '.ezco-mde-keycaps': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '4px',
        height: '24px',
    },
    '.ezco-mde-keycap': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        'box-sizing': 'border-box',
        'min-width': '22px',
        height: '22px',
        padding: '0 6px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-bottom-width': '2px',
        'border-radius': '5px',
        background: 'var(--ezco-mde-surface-control)',
        color: 'var(--ezco-mde-context-menu-color)',
        'font-family': 'inherit',
        'font-size': '12px',
        'line-height': 1,
    },
    // Where the page (the pane it is in, not the window) is under 720px
    // wide, the sidebar is one row over the pane, the sections pills that
    // scroll sideways. (The design said 620px; a 700px window, the
    // narrowest the hosts are shot at, left the pane of cards 420px
    // beside a 200px sidebar, and its rows wrapped: the row of pills
    // gives it the width.)
    '@container (max-width: 719.98px)': {
        '.ezco-mde-settings': {
            'flex-direction': 'column',
        },
        // No column to tint: the pills stand on the page's ground.
        '.ezco-mde-settings-side': {
            width: 'auto',
            border: '0',
            background: 'transparent',
            // (16px to the pills: 2px of it is the scroller's own, room
            // for a pill's focus ring inside its clip.)
            padding: '14px 14px 0',
        },
        // The row of pills on the cards' two edges: as wide as the pane's
        // column (640px at most, centred), and 2px more at each side for
        // the scroller's own padding.
        '.ezco-mde-settings-sidebar': {
            position: 'static',
            'flex-direction': 'row',
            gap: '4px',
            'overflow-x': 'auto',
            'scrollbar-width': 'none',
            'box-sizing': 'border-box',
            'max-width': '644px',
            margin: '0 auto',
            padding: '2px',
        },
        '.ezco-mde-settings-tab': {
            flex: 'none',
            'border-radius': '14px',
            padding: '0 12px 0 8px',
        },
        // (A pill has no straight start for the selected row's bar: the
        // tint alone, round.)
        '.ezco-mde-settings-tab[aria-selected="true"]': {
            'box-shadow': 'none',
        },
        '.ezco-mde-settings-tab-icon': {
            width: '16px',
            height: '16px',
            'border-radius': '4px',
        },
        '.ezco-mde-settings-tab-icon > svg': {
            width: '11px',
            height: '11px',
        },
        // The chosen pill names the section: no title under it saying the
        // word again (a single editor's Done keeps its row).
        '.ezco-mde-settings-title': {
            display: 'none',
        },
        '.ezco-mde-settings-head:not(:has(button))': {
            display: 'none',
        },
        '.ezco-mde-settings-pane': {
            padding: '14px 16px 32px',
        },
        '.ezco-mde-settings-control': {
            'max-width': '70%',
        },
        '.ezco-mde-slider > input': {
            width: '96px',
        },
    },
    // About 260px: no narrower, and as wide as its longest row with its
    // key needs (a row's words never wrap: "Command palette…" beside
    // Ctrl+Shift+P is wider than ⇧⌘P leaves it on a Mac).
    '.ezco-mde-context-menu.ezco-mde-app-menu': {
        'min-width': '260px',
        width: 'max-content',
        'box-sizing': 'border-box',
    },
    '.ezco-mde-app-menu .ezco-mde-context-menu-item': {
        'white-space': 'nowrap',
    },
    // A note is a short line, kept whole like a row's words. One that is
    // a sentence (the host's word on what happened to it) must not set
    // the menu's width: it takes none of its own and wraps inside the
    // width the rows and the lines give.
    '.ezco-mde-app-menu .ezco-mde-context-menu-note': {
        'white-space': 'nowrap',
    },
    '.ezco-mde-app-menu .ezco-mde-context-menu-note--wrap': {
        'white-space': 'normal',
        width: 0,
        'min-width': '100%',
        'box-sizing': 'border-box',
        'overflow-wrap': 'anywhere',
    },
    '.ezco-mde-context-menu-item-icon > svg': {
        display: 'block',
    },
    '.ezco-mde-context-menu-separator': {
        height: '1px',
        margin: '4px 6px',
        background: 'var(--ezco-mde-line-row)',
    },
    // The reactions to give (emoji-picker.ts `reactionGrid`): two rows of
    // them, the last cell the whole picker; the reader's own lit. The same
    // grid at the top of a bubble's menu, ruled off from the actions under
    // it, and on its own in the popover under the React button.
    '.ezco-mde-reaction-grid': {
        display: 'grid',
        'grid-template-columns': 'repeat(5, 36px)',
        gap: '2px',
        padding: '2px',
    },
    '.ezco-mde-context-menu > .ezco-mde-reaction-grid': {
        'padding-bottom': '4px',
        'margin-bottom': '4px',
        'border-bottom': '1px solid var(--ezco-mde-line-row)',
    },
    '.ezco-mde-reaction-grid > .ezco-mde-emoji-cell': {
        width: 'auto',
        height: '30px',
        'font-size': '18px',
    },
    '.ezco-mde-reaction-grid > .ezco-mde-emoji-cell:hover, .ezco-mde-reaction-grid > .ezco-mde-emoji-cell:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        outline: 'none',
    },
    '.ezco-mde-reaction-grid > .ezco-mde-emoji-cell[aria-pressed="true"]': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 18%, transparent)',
    },
    '.ezco-mde-reaction-grid > .ezco-mde-emoji-cell.is-more': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-reaction-grid > .ezco-mde-emoji-cell.is-more > svg': {
        display: 'block',
    },
    '.ezco-mde-context-menu-item-icon': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '20px',
        // No monospace — keep the icon glyphs in the same family as
        // the menu's labels for a coherent typographic feel.
        'font-family': 'inherit',
        'font-size': '12px',
        // `</>` broke over two lines in Firefox's 20px box.
        'white-space': 'nowrap',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        flex: 'none',
    },
    '.ezco-mde-context-menu-item:focus .ezco-mde-context-menu-item-icon, .ezco-mde-context-menu-item:focus-visible .ezco-mde-context-menu-item-icon': {
        color: 'var(--ezco-mde-accent-fg)',
    },
    // The check at the end of the chosen one of a set of items (a callout's
    // kind): there on every item of the set, shown on the chosen one, so the
    // labels line up. The label is the item's bare text, so the check (and
    // the switch) is pushed to the item's end by its own `margin-left`.
    '.ezco-mde-context-menu-check': {
        flex: 'none',
        'margin-left': 'auto',
        width: '14px',
        'text-align': 'center',
        'font-size': '12px',
        opacity: 0,
    },
    '.ezco-mde-context-menu-item[role="menuitemradio"][aria-checked="true"] > .ezco-mde-context-menu-check': {
        opacity: 1,
    },
    // One column for the check in every menu (mission 11, A fix 7): the
    // end of the row's own room, which is the row's end where it shows
    // no key and right before the key where it does. The key then
    // follows it at a fixed 12px (pushed to the end too, each took half
    // the spare room and the check hung in the row's middle; put right
    // after the label, it stood at a different place in every row).
    '.ezco-mde-context-menu-check + .ezco-mde-context-menu-shortcut': {
        'margin-left': 0,
        'padding-left': '12px',
    },
    // A setting's state at its item's end: a switch, filled with the accent
    // when the setting is on. On the focused row (the accent) the track is
    // the row's text colour and the knob the accent, so it still reads.
    '.ezco-mde-context-menu-switch': {
        flex: 'none',
        'margin-left': 'auto',
        position: 'relative',
        width: '26px',
        height: '14px',
        'border-radius': '7px',
        background: 'var(--ezco-mde-context-menu-item-color-muted)',
        opacity: 0.55,
        transition: 'background-color 120ms ease-out, opacity 120ms ease-out',
    },
    '.ezco-mde-context-menu-switch::after': {
        content: '""',
        position: 'absolute',
        top: '2px',
        left: '2px',
        width: '10px',
        height: '10px',
        'border-radius': '50%',
        background: 'var(--ezco-mde-context-menu-bg)',
        transition: 'transform 120ms ease-out',
    },
    '.ezco-mde-context-menu-item[aria-checked="true"] > .ezco-mde-context-menu-switch': {
        background: 'var(--ezco-mde-accent)',
        opacity: 1,
    },
    '.ezco-mde-context-menu-item[aria-checked="true"] > .ezco-mde-context-menu-switch::after': {
        transform: 'translateX(12px)',
    },
    '.ezco-mde-context-menu-item:focus > .ezco-mde-context-menu-switch, .ezco-mde-context-menu-item:focus-visible > .ezco-mde-context-menu-switch': {
        background: 'var(--ezco-mde-accent-fg)',
        opacity: 0.45,
    },
    '.ezco-mde-context-menu-item[aria-checked="true"]:focus > .ezco-mde-context-menu-switch, .ezco-mde-context-menu-item[aria-checked="true"]:focus-visible > .ezco-mde-context-menu-switch': {
        opacity: 1,
    },
    '.ezco-mde-context-menu-item:focus > .ezco-mde-context-menu-switch::after, .ezco-mde-context-menu-item:focus-visible > .ezco-mde-context-menu-switch::after': {
        background: 'var(--ezco-mde-accent)',
    },
    // The menus' popovers (the block, selection and comment menus; the
    // slash command menu and the `[[` note menu, `ui/suggestion-menu.ts`;
    // the emoji grid): a transparent tippy box, each menu drawing its own
    // surface from the context-menu variables, so they read as one family.
    '.tippy-box[data-theme~="ezco-mde-block-actions"], .tippy-box[data-theme~="ezco-mde-slash"], .tippy-box[data-theme~="ezco-mde-emoji"]': {
        background: 'transparent',
        'box-shadow': 'none',
        padding: 0,
    },
    '.tippy-box[data-theme~="ezco-mde-block-actions"] .tippy-content, .tippy-box[data-theme~="ezco-mde-slash"] .tippy-content, .tippy-box[data-theme~="ezco-mde-emoji"] .tippy-content': {
        padding: 0,
    },
    // ── Emoji picker (`:` trigger) — an OS-style searchable grid ──
    '.ezco-mde-emoji-menu': {
        width: 'max-content',
        padding: '6px',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        outline: 'none',
        'font-family': 'var(--ezco-mde-chrome-font)',
    },
    '.ezco-mde-emoji-grid': {
        display: 'grid',
        // Must match COLUMNS in emoji-picker.ts (2-D arrow navigation).
        'grid-template-columns': 'repeat(9, 1fr)',
        gap: '2px',
        'max-height': '232px',
        'overflow-y': 'auto',
    },
    '.ezco-mde-emoji-cell': {
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '32px',
        height: '32px',
        padding: 0,
        border: 'none',
        background: 'transparent',
        'border-radius': '6px',
        'font-size': '20px',
        'line-height': 1,
        cursor: 'pointer',
        'font-family': '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
    },
    // One cell lit at a time: the pointer moves the selection (see
    // emoji-picker.ts), so there is no separate hover colour.
    '.ezco-mde-emoji-cell.is-selected': {
        background: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-emoji-footer': {
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        padding: '6px 4px 2px',
        'margin-top': '4px',
        'border-top': '1px solid var(--ezco-mde-line-row)',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'max-width': '312px',
    },
    '.ezco-mde-emoji-footer-glyph': {
        'font-size': '18px',
        'line-height': 1,
        flex: 'none',
        'font-family': '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
    },
    '.ezco-mde-emoji-footer-name': {
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
    },
    // The reaction grid under the React button: the menus' surface around it.
    '.ezco-mde-reactions': {
        width: 'max-content',
        padding: '2px',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        'font-family': 'var(--ezco-mde-chrome-font)',
    },
    '.ezco-mde-emoji-row': {
        display: 'flex',
        'flex-wrap': 'wrap',
        gap: '2px',
        'margin-bottom': '4px',
    },
    '.ezco-mde-emoji-heading': {
        'font-size': '11px',
        'text-transform': 'uppercase',
        'letter-spacing': '0.06em',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        padding: '2px 4px',
    },
    '.ezco-mde-emoji-search': {
        display: 'block',
        width: '100%',
        'box-sizing': 'border-box',
        margin: '0 0 4px',
        padding: '4px 6px',
        font: 'inherit',
        'font-size': '13px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '4px',
        background: 'var(--ezco-mde-surface-field-clear)',
        color: 'inherit',
        outline: 'none',
    },
    '.ezco-mde-emoji-note': {
        padding: '10px 12px',
        'font-size': '13px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-family': 'var(--ezco-mde-chrome-font)',
    },
    // The `[[` note menu (extensions/wikilink.ts) shares the slash menu's look.
    '.ezco-mde-slash-menu, .ezco-mde-wikilink-menu': {
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
        'min-width': '260px',
        'max-width': '340px',
        'max-height': '320px',
        'overflow-y': 'auto',
        padding: '5px',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        outline: 'none',
        'font-family': 'var(--ezco-mde-chrome-font)',
    },
    '.ezco-mde-slash-item': {
        display: 'flex',
        'align-items': 'center',
        gap: '11px',
        width: '100%',
        padding: '7px 9px',
        background: 'transparent',
        color: 'inherit',
        border: 'none',
        'border-radius': '6px',
        cursor: 'pointer',
        'text-align': 'left',
        'font-family': 'inherit',
        outline: 'none',
    },
    // macOS-style single highlight: only `.is-selected` is coloured, with the
    // same solid accent blue as the other dropdowns (block-action menu, search
    // toolbar). Hovering doesn't get its own `:hover` rule — the menu sets
    // the selected row to the one under the pointer on `mouseenter` (`ui/suggestion-menu.ts`),
    // so the keyboard and the pointer drive the *same* single highlight.
    // Because the row is two-line (title + description + an icon chip), the
    // selected state recolours each part to read on the blue fill.
    '.ezco-mde-slash-item.is-selected': {
        background: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-title': {
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-desc': {
        // The secondary line stays legible but recedes — a translucent white
        // (rather than full white) keeps the title/description hierarchy.
        color: 'var(--ezco-mde-accent-fg)',
        opacity: 0.8,
    },
    '.ezco-mde-slash-item.is-selected .ezco-mde-slash-item-icon': {
        // A translucent-white chip + white glyph reads cleanly on the blue,
        // instead of the dark-on-dark the resting chip colours would give.
        background: 'rgba(255, 255, 255, 0.22)',
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-slash-item-icon': {
        display: 'inline-flex',
        // `</>` breaks into two lines in Firefox.
        'white-space': 'nowrap',
        'align-items': 'center',
        'justify-content': 'center',
        width: '28px',
        height: '28px',
        flex: 'none',
        'border-radius': '5px',
        // (A near-white wash: a tile in dark, nothing at all on a light
        // menu. In `none` the field's fill, which shows on both.)
        background: 'var(--ezco-mde-surface-tile)',
        'font-size': '14px',
        'line-height': 1,
        color: 'var(--ezco-mde-context-menu-color)',
    },
    '.ezco-mde-slash-item-body': {
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
        'min-width': 0,
        flex: 1,
    },
    '.ezco-mde-slash-item-title': {
        'font-size': '13px',
        'font-weight': 500,
        'line-height': 1.3,
        color: 'var(--ezco-mde-context-menu-color)',
    },
    '.ezco-mde-slash-item-desc': {
        'font-size': '11.5px',
        'line-height': 1.3,
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
    },
    '.ezco-mde-slash-empty': {
        padding: '10px 12px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '12.5px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // The path menu (extensions/path-complete.ts): the slash menu's rows,
    // the files' icons from the code blocks' font (in their colours, set by
    // script) and their names in the code face, as the toolbar's browser
    // shows them.
    '.ezco-mde-path-menu .ezco-mde-slash-item-icon': {
        'font-family': 'var(--cm-icon-font-family)',
        'font-size': '15px',
    },
    '.ezco-mde-path-menu .ezco-mde-slash-item-title, .ezco-mde-path-menu .ezco-mde-slash-item-desc': {
        'font-family': 'var(--cm-font-family)',
    },
    // The `---` question (front-matter.ts): the slash menu's look.
    '.ezco-mde-dashes-menu .ezco-mde-slash-item-icon': {
        'font-family': 'var(--cm-font-family)',
        'font-size': '12px',
    },
    // ─────────────────────────────────────────────────────────────
    // Selection menu — a small icon button anchored at the end of a
    // non-empty text selection. Focusable (Tab from the editor), opens
    // the contextual action menu on activation.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-selection-menu-btn': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        // A short, wide pill suits the horizontal three-dot glyph and sits
        // just below the selection's end (positioned in JS).
        width: '28px',
        height: '20px',
        padding: 0,
        // Shares the menu surface var so all the floating chrome stays in one
        // palette; uses the themed text/border vars so the glyph stays legible
        // on the light surface (light mode) as well as the dark one.
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '6px',
        'box-shadow': 'var(--ezco-mde-elevation-button)',
        cursor: 'pointer',
        // Over a code block's pinned toolbar (401), under the comments (500):
        // a selection ending just above a block still gets its menu.
        'z-index': 450,
        transition: 'background-color 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out, box-shadow 120ms ease-out, opacity 120ms ease-out',
    },
    '.ezco-mde-selection-menu-btn:hover': {
        // Opaque lift + full-contrast themed glyph — a deliberate hover state
        // instead of the previous see-through look.
        background: 'var(--ezco-mde-context-menu-bg-hover)',
        'border-color': 'var(--ezco-mde-line-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        'box-shadow': 'var(--ezco-mde-elevation-button-hover)',
    },
    // Clear, visible focus ring so the Tab landing point is obvious.
    '.ezco-mde-selection-menu-btn:focus, .ezco-mde-selection-menu-btn:focus-visible': {
        outline: '2px solid var(--ezco-mde-link-color)',
        'outline-offset': '2px',
        color: 'var(--ezco-mde-context-menu-color)',
    },
    // ─────────────────────────────────────────────────────────────
    // Link previews (link-preview/extension.ts): a card under a URL on its
    // own line (a widget between blocks, in the note's column) and the same
    // card floating by a link in prose. The chrome's surface and face, the
    // text on the left, the page's image on the right, the × to mark the
    // link plain at the corner, shown on hover or focus.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-link-card': {
        position: 'relative',
        display: 'block',
        'box-sizing': 'border-box',
        'max-width': 'min(100%, 560px)',
        background: 'var(--ezco-mde-surface-raised)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-card)',
        'border-radius': '8px',
        overflow: 'hidden',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.4,
        'white-space': 'normal',
        'user-select': 'none',
        'text-align': 'left',
    },
    // Inside its URL's paragraph (the embeds' seam), as a player stands.
    '.ezco-mde-own-line-card.ezco-mde-link-card': {
        margin: '0.4em 0',
        'text-indent': 0,
        'font-weight': 'normal',
        'font-style': 'normal',
    },
    '.ezco-mde-link-card.is-floating': {
        width: '360px',
        'max-width': 'calc(100vw - 16px)',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
    },
    // Doubled for the note's own `& a` rules (colour, hover).
    '.ezco-mde-link-card .ezco-mde-link-card-link.ezco-mde-link-card-link': {
        display: 'flex',
        'align-items': 'stretch',
        color: 'inherit',
        'text-decoration': 'none',
        'min-height': '76px',
        outline: 'none',
        cursor: 'pointer',
    },
    '.ezco-mde-link-card .ezco-mde-link-card-link:hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'inherit',
    },
    '.ezco-mde-link-card .ezco-mde-link-card-link:focus-visible': {
        'box-shadow': 'inset 0 0 0 2px var(--ezco-mde-accent)',
        'border-radius': '8px',
    },
    '.ezco-mde-link-card-text': {
        display: 'flex',
        'flex-direction': 'column',
        'justify-content': 'center',
        gap: '2px',
        flex: '1 1 auto',
        'min-width': 0,
        padding: '10px 12px',
    },
    '.ezco-mde-link-card-site': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '12px',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
    },
    '.ezco-mde-link-card-title': {
        'font-weight': 600,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
    },
    '.ezco-mde-link-card-description': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        display: '-webkit-box',
        '-webkit-line-clamp': 2,
        '-webkit-box-orient': 'vertical',
        overflow: 'hidden',
    },
    '.ezco-mde-link-card-media': {
        position: 'relative',
        flex: 'none',
        width: '128px',
        'max-width': '30%',
        'border-left': '1px solid var(--ezco-mde-line-row)',
    },
    '.ezco-mde-link-card-media.is-wide': {
        width: '176px',
        'max-width': '36%',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    '.ezco-mde-link-card-media.is-wide .ezco-mde-link-card-image': {
        'object-fit': 'contain',
    },
    '.ezco-mde-link-card .ezco-mde-link-card-image': {
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        margin: 0,
        'max-width': 'none',
        'object-fit': 'cover',
    },
    // The × that hides a card in the note, at the card's corner. (The pin
    // that puts one back is the link popover's, on its input's line.)
    '.ezco-mde-link-card-hide': {
        position: 'absolute',
        top: '6px',
        right: '6px',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '22px',
        height: '22px',
        padding: 0,
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        opacity: 0,
    },
    '.ezco-mde-link-card:hover .ezco-mde-link-card-hide, .ezco-mde-link-card:focus-within .ezco-mde-link-card-hide': {
        opacity: 1,
    },
    '.ezco-mde-link-card-hide:hover, .ezco-mde-link-card-hide:focus-visible': {
        color: 'var(--ezco-mde-context-menu-color)',
        background: 'var(--ezco-mde-context-menu-bg-hover)',
        outline: 'none',
    },
    '.ezco-mde-link-card-hide svg': {
        width: '12px',
        height: '12px',
    },
    // ─────────────────────────────────────────────────────────────
    // Inline link popover (ui/link-popover.ts, extensions/link-menu.ts): the
    // URL's input with a × at its right end, one "Apply" glyph beside it,
    // and, when a host gives previews, the link's card under them. The
    // context-menu surface, 320px wide (within tippy's 350px cap, which a
    // fourth button once overflowed); the card inside takes the popover's
    // width rather than its own 560px.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-link-popover': {
        display: 'flex',
        'flex-direction': 'column',
        gap: '5px',
        'box-sizing': 'border-box',
        width: '320px',
        'max-width': 'calc(100vw - 16px)',
        padding: '4px 5px',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        outline: 'none',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
    },
    '.ezco-mde-link-popover-row': {
        display: 'flex',
        'align-items': 'center',
        gap: '3px',
    },
    '.ezco-mde-link-popover-field': {
        position: 'relative',
        display: 'flex',
        flex: '1 1 auto',
        'min-width': 0,
    },
    '.ezco-mde-link-popover-input': {
        flex: '1 1 auto',
        'min-width': 0,
        'box-sizing': 'border-box',
        // Room at the right end for the ×.
        padding: '6px 28px 6px 9px',
        'border-radius': '6px',
        border: 'none',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-context-menu-color)',
        'font-family': 'inherit',
        'font-size': '13px',
        outline: 'none',
    },
    '.ezco-mde-link-popover-input:focus': {
        'box-shadow': 'inset 0 0 0 1px var(--ezco-mde-accent)',
    },
    '.ezco-mde-link-popover-input::placeholder': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-link-popover-clear, .ezco-mde-link-popover-apply': {
        appearance: 'none',
        '-webkit-appearance': 'none',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: 0,
        border: 'none',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
    },
    '.ezco-mde-link-popover-clear': {
        position: 'absolute',
        top: '50%',
        right: '4px',
        width: '20px',
        height: '20px',
        'margin-top': '-10px',
        'border-radius': '4px',
    },
    '.ezco-mde-link-popover-clear[hidden]': {
        display: 'none',
    },
    '.ezco-mde-link-popover-clear svg': {
        width: '11px',
        height: '11px',
    },
    // The put-back icon (ui/link-popover.ts: the player, the pin) on the
    // input's line, before Apply: Apply's box, muted until pointed at.
    '.ezco-mde-link-popover-restore': {
        appearance: 'none',
        '-webkit-appearance': 'none',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        flex: 'none',
        width: '28px',
        height: '28px',
        padding: 0,
        border: 'none',
        'border-radius': '5px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
    },
    '.ezco-mde-link-popover-restore[hidden]': {
        display: 'none',
    },
    '.ezco-mde-link-popover-restore:hover, .ezco-mde-link-popover-restore:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-context-menu-color)',
        outline: 'none',
    },
    '.ezco-mde-link-popover-apply': {
        flex: 'none',
        width: '28px',
        height: '28px',
        'border-radius': '5px',
        color: 'var(--ezco-mde-accent)',
    },
    // Nothing to apply: muted, still a submit (Enter in the input submits).
    '.ezco-mde-link-popover-apply.is-muted': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        opacity: 0.6,
        cursor: 'default',
    },
    '.ezco-mde-link-popover-clear:hover, .ezco-mde-link-popover-apply:hover, .ezco-mde-link-popover-apply:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-context-menu-color)',
        outline: 'none',
    },
    '.ezco-mde-link-popover-apply.is-muted:hover': {
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-link-popover-apply.is-muted:focus-visible': {
        'box-shadow': 'inset 0 0 0 1px var(--ezco-mde-line-strong)',
    },
    // The `/embed` prompt (extensions/embed-command.ts): the same surface,
    // and a quiet line under the input when what was given is refused.
    '.ezco-mde-embed-prompt .ezco-mde-link-popover-input': {
        'padding-right': '9px',
    },
    '.ezco-mde-embed-prompt-notice': {
        padding: '0 4px 2px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '12px',
        'line-height': 1.35,
    },
    '.ezco-mde-embed-prompt-notice[hidden]': {
        display: 'none',
    },
    // "Preview", for a link marked plain: its card is fetched on the press.
    '.ezco-mde-link-popover-ask': {
        appearance: 'none',
        '-webkit-appearance': 'none',
        'align-self': 'flex-start',
        padding: '4px 9px',
        border: 'none',
        'border-radius': '5px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-family': 'inherit',
        'font-size': '12.5px',
        cursor: 'pointer',
    },
    '.ezco-mde-link-popover-ask:hover, .ezco-mde-link-popover-ask:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-context-menu-color)',
        outline: 'none',
    },
    '.ezco-mde-link-popover-preview[hidden]': {
        display: 'none',
    },
    // The card in the popover: the popover's width, a shorter row, a
    // narrower image.
    '.ezco-mde-link-card.is-in-popover': {
        'max-width': '100%',
    },
    '.ezco-mde-link-card.is-in-popover .ezco-mde-link-card-link.ezco-mde-link-card-link': {
        'min-height': '64px',
    },
    '.ezco-mde-link-card.is-in-popover .ezco-mde-link-card-text': {
        padding: '8px 10px',
        // Clear of the pin at the corner, when there is one.
        'padding-right': '30px',
    },
    '.ezco-mde-link-card.is-in-popover .ezco-mde-link-card-media': {
        width: '88px',
    },
    '.ezco-mde-link-card.is-in-popover .ezco-mde-link-card-media.is-wide': {
        width: '112px',
    },
    // ─────────────────────────────────────────────────────────────
    // File-search / command toolbar (tagged `.ezco-mde-toolbar`).
    //
    // It renders OUTSIDE the editor body (see extensions/toolbar.ts), and the
    // default presentation is a self-contained, centred "omnibar" — a
    // rounded, bordered search field (à la Spotlight / a command palette)
    // with a matching results popover dropping beneath it. Styling is a
    // consumer concern, so everything visual is driven by
    // `--ezco-mde-toolbar-*` custom properties: override the variables (or
    // add your own class via the toolbar's `className` option) to retheme it
    // without fighting these rules. The codeblock package's own toolbar
    // lacks this class, so it's untouched.
    // ─────────────────────────────────────────────────────────────
    // A floating pill that sticks to the top of the editor's scroll area,
    // sized to its content (grows with the input), left-aligned with
    // transparent surroundings. Dark, matching the block-action / selection
    // menus so the whole family reads consistently. Auto-hide (toolbar.ts)
    // toggles the `-retracted` class below.
    '.cm-toolbar-panel.ezco-mde-toolbar': {
        // Re-point the codeblock toolbar/result colour vars at the menu
        // palette so the dropdown's text + icons are light on the dark
        // surface (they default to dark `:root` values otherwise — the cause
        // of black, invisible command-menu text). Hover keeps the same text
        // colour (only the row background changes), so icons never black out
        // and behave consistently with the file-type icons.
        '--cm-toolbar-color': 'var(--ezco-mde-context-menu-color)',
        '--cm-foreground': 'var(--ezco-mde-context-menu-color)',
        '--cm-command-result-color': 'var(--ezco-mde-context-menu-color)',
        '--cm-search-result-color': 'var(--ezco-mde-context-menu-color)',
        '--cm-search-result-color-hover': 'var(--ezco-mde-context-menu-color)',
        '--cm-search-result-color-selected': 'var(--ezco-mde-context-menu-color)',
        '--cm-search-result-bg-hover': 'var(--ezco-mde-context-menu-item-bg-hover)',
        '--cm-search-result-select-bg': 'var(--ezco-mde-context-menu-item-bg-hover)',
        'box-sizing': 'border-box',
        position: 'sticky',
        top: 'var(--ezco-mde-toolbar-top, 8px)',
        'z-index': 4,
        display: 'flex',
        'align-items': 'center',
        width: 'fit-content',
        'min-width': 'var(--ezco-mde-toolbar-min-width, 200px)',
        'max-width': 'calc(100% - 12px)',
        margin: 'var(--ezco-mde-toolbar-margin, 0 0 0 4px)',
        background: 'var(--ezco-mde-toolbar-bg, var(--ezco-mde-surface-overlay))',
        color: 'var(--ezco-mde-toolbar-fg, var(--ezco-mde-context-menu-color))',
        border: 'var(--ezco-mde-toolbar-border, 1px solid var(--ezco-mde-line-overlay))',
        'border-radius': 'var(--ezco-mde-toolbar-radius, 9px)',
        'box-shadow': 'var(--ezco-mde-toolbar-shadow, var(--ezco-mde-elevation-overlay))',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': 'var(--ezco-mde-toolbar-font-size, var(--ezco-mde-text-xs))',
        padding: 'var(--ezco-mde-toolbar-pad-y, 6px) var(--ezco-mde-toolbar-pad-x, 11px)',
        transition: 'transform 160ms ease, opacity 160ms ease',
    },
    // Auto-hidden: slide up out of the way (no reflow) and ignore the pointer.
    '.cm-toolbar-panel.ezco-mde-toolbar.ezco-mde-toolbar-retracted': {
        transform: 'translateY(calc(-100% - var(--ezco-mde-toolbar-top, 8px) - 8px))',
        opacity: 0,
        'pointer-events': 'none',
    },
    // One narrow icon column for the field and the rows (not the code
    // block's gutter width, which the field has nothing to line up with
    // here): each glyph centred in it, so the file name and the results'
    // labels start on one line whatever the glyphs' widths.
    '.ezco-mde-toolbar .cm-toolbar-state-icon-container, .ezco-mde-toolbar .cm-search-result > .cm-search-result-icon-container': {
        width: 'var(--ezco-mde-toolbar-icon-col, 22px)',
        'min-width': 'var(--ezco-mde-toolbar-icon-col, 22px)',
        'justify-content': 'center',
    },
    '.ezco-mde-toolbar .cm-toolbar-state-icon': {
        width: '100%',
        'min-width': '0',
        'font-size': 'var(--ezco-mde-toolbar-font-size, var(--ezco-mde-text-xs))',
        color: 'var(--ezco-mde-toolbar-muted, var(--ezco-mde-context-menu-item-color-muted))',
        padding: 0,
        'text-align': 'center',
    },
    '.ezco-mde-toolbar .cm-toolbar-input': {
        // The toolbar reads as a file/command field, so its input + results use
        // the editor's monospace (filepaths/commands line up like code) rather
        // than inheriting the panel's sans-serif.
        'font-family': 'var(--cm-font-family)',
        'font-size': 'var(--ezco-mde-toolbar-font-size, var(--ezco-mde-text-xs))',
        'font-weight': 400,
        color: 'var(--ezco-mde-toolbar-fg, var(--ezco-mde-context-menu-color))',
        background: 'transparent',
        // The same gap after the icon column as the rows' labels keep.
        padding: '0 0 0 6px',
    },
    '.ezco-mde-toolbar .cm-toolbar-input::placeholder': {
        color: 'var(--ezco-mde-toolbar-muted, var(--ezco-mde-context-menu-item-color-muted))',
    },
    // Results dropdown — styled like the block-action / selection context
    // menus (dark surface, soft hover rows), dropping beneath the pill and
    // growing with its content.
    '.ezco-mde-toolbar .cm-search-results': {
        'font-family': 'var(--cm-font-family)',
        background: 'var(--ezco-mde-toolbar-popover-bg, var(--ezco-mde-surface-overlay))',
        color: 'var(--ezco-mde-toolbar-fg, var(--ezco-mde-context-menu-color))',
        border: 'var(--ezco-mde-toolbar-popover-border, 1px solid var(--ezco-mde-line-overlay))',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        left: '0',
        right: 'auto',
        width: 'max-content',
        'min-width': '100%',
        'max-width': '420px',
        'margin-top': '6px',
        padding: '4px',
        'max-height': '320px',
        overflow: 'hidden auto',
    },
    // The rows' icon column stands under the field's: the list hangs from
    // the panel's padding edge, 1px of border and 4px of its own padding in,
    // so a row's left padding of 3px (not the 9px of its right) puts its
    // icon column 6px further in than the field's, and the field's icon
    // stands 11px of padding in from the panel's edge: one column.
    '.ezco-mde-toolbar .cm-search-result': {
        'font-family': 'var(--cm-font-family)',
        'align-items': 'center',
        'border-radius': '6px',
        padding: '6px 9px 6px 3px',
        'line-height': '1.4',
        color: 'inherit',
    },
    // The lines between the list's sections (toolbar-core.ts), in the menus' rule colour.
    '.ezco-mde-toolbar .cm-search-separator': {
        margin: '4px 8px',
        background: 'var(--ezco-mde-line-row)',
    },
    '.ezco-mde-toolbar .cm-search-result > .cm-search-result-icon-container > .cm-search-result-icon': {
        width: '100%',
        'min-width': '0',
        padding: 0,
        'font-size': 'var(--ezco-mde-toolbar-font-size, var(--ezco-mde-text-xs))',
        'text-align': 'center',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-toolbar .cm-search-result > .cm-search-result-label': {
        'font-size': 'var(--ezco-mde-toolbar-font-size, var(--ezco-mde-text-xs))',
        padding: '0 0 0 6px',
    },
    // macOS-style single highlight: only the `.selected` row is coloured
    // (solid accent blue, matching the codeblock search dropdown). No
    // `:hover` rule — the toolbar moves `.selected` to the pointed-at row
    // on `mouseenter` (toolbar-core.ts), so pointer + keyboard share one
    // highlight instead of lighting up two rows.
    '.ezco-mde-toolbar .cm-search-result.selected': {
        'background-color': 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-toolbar .cm-search-result.selected > .cm-search-result-label, .ezco-mde-toolbar .cm-search-result.selected > .cm-search-result-icon-container > .cm-search-result-icon': {
        color: 'var(--ezco-mde-accent-fg)',
    },
    // ─────────────────────────────────────────────────────────────
    // Document outline sidebar (extensions/sidebar.ts).
    //
    // Rendered OUTSIDE the editor body; the host lays it out (a left column in
    // a flex row by default — the library only inserts the node + supplies this
    // look). Themed via the shared `--ezco-mde-*` vars so it follows the
    // editor's light/dark mode. `position: sticky` is harmless when the parent
    // isn't a scroller (it just behaves static).
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-sidebar': {
        'box-sizing': 'border-box',
        flex: 'none',
        width: 'var(--ezco-mde-rail-width)',
        'align-self': 'flex-start',
        position: 'sticky',
        top: 0,
        'max-height': '100vh',
        'overflow-y': 'auto',
        padding: '0.5rem 0 0.5rem 0.7rem',
        'font-family': 'var(--ezco-mde-font)',
        'font-size': 'var(--ezco-mde-text-xs, 13px)',
        color: 'var(--ezco-mde-fg)',
        'user-select': 'none',
    },
    // Nothing to outline → take up no space.
    '.ezco-mde-sidebar.ezco-mde-sidebar--empty': {
        display: 'none',
    },
    '.ezco-mde-sidebar-list': {
        'list-style': 'none',
        margin: 0,
        padding: 0,
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
    },
    '.ezco-mde-sidebar-item': {
        margin: 0,
        // Indent by heading depth (the view sets `--depth` inline): outside
        // the row's box in `lines` (the current row's fill starts where
        // its words do, 12px a level), inside it in `none`, where every
        // selected row of the panel is one box with one inset and one
        // radius whatever it is (a tab, a heading, a file). Two steps, of
        // which one is 0.
        'padding-left': 'calc(var(--depth, 0) * var(--ezco-mde-outline-step-outer))',
    },
    '.ezco-mde-sidebar-link': {
        display: 'block',
        padding: '3px 8px',
        'padding-inline-start': 'calc(8px + var(--depth, 0) * var(--ezco-mde-outline-step-inner))',
        'border-radius': 'var(--ezco-mde-outline-radius)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'text-decoration': 'none',
        // A whole number of pixels to a line (mission 11, A6): 1.35 of the
        // outline's type is a fraction (21.59px of 16px in the demo), the
        // half-leading Chromium floors, and a heading stood 0.8px over its
        // row's middle in a row 27.59px tall. Rounded, the row is 28px
        // and its words within half a pixel of its middle in any face.
        'line-height': 'round(1.35em, 1px)',
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        cursor: 'pointer',
        transition: 'color 120ms ease, background-color 120ms ease',
    },
    '.ezco-mde-sidebar-link:hover': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    // Top-level headings read a touch stronger than nested ones: by their
    // ink (and their place at the list's edge), not by a heavier face.
    // They were 600 (the one rule to put back: `'font-weight': 600`
    // here). A note's one H1 is the outline's first row and is current
    // whenever the note is at its top, so the weight read as "the
    // selected row is bold" right under the tab list, which mission 11's
    // A5 took out of every state (the lead's decision, A fix 2).
    '.ezco-mde-sidebar-link[data-level="1"]': {
        color: 'var(--ezco-mde-fg)',
    },
    // Current section — solid accent fill (the scrolled-to anchor stays blue
    // independent of where the pointer is).
    '.ezco-mde-sidebar-link.is-active': {
        // The accent's solid fill, or (`none`, where a panel has one
        // solid row at most) the pale tint with the 2px bar it already
        // was beside the tabs' list.
        color: 'var(--ezco-mde-outline-current-fg)',
        background: 'var(--ezco-mde-outline-current-bg)',
        'box-shadow': 'var(--ezco-mde-outline-current-mark)',
    },
    // Outline entries mirror a heading's inline marks: `<strong>`/`<em>`/`<s>`
    // render via their natural styling; inline `code` gets the editor's
    // monospace chip so an `H1` with `inline code` reads the same in the list.
    '.ezco-mde-sidebar-link code': {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '0.92em',
        background: 'var(--ezco-mde-code-bg, rgba(127, 127, 127, 0.16))',
        padding: '0.05em 0.3em',
        'border-radius': '3px',
    },
    // Keep inline code legible on the active (accent-filled) row.
    '.ezco-mde-sidebar-link.is-active code': {
        background: 'var(--ezco-mde-outline-current-code)',
        color: 'var(--ezco-mde-outline-current-fg)',
    },
    // ─────────────────────────────────────────────────────────────
    // Source on focus (extensions/source-view.ts): a node shows its rendered
    // preview until the caret is in it (`is-editing`), then its source.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-source-view:not(.is-editing) > .ezco-mde-source-text': {
        display: 'none',
    },
    '.ezco-mde-source-view.is-editing > .ezco-mde-source-preview': {
        display: 'none',
    },
    '.ezco-mde-source-preview': {
        cursor: 'text',
    },
    '.ezco-mde-source-preview.is-empty': {
        opacity: 0.5,
        'font-style': 'italic',
    },
    '.ezco-mde-source-preview.is-invalid': {
        color: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-source-text': {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '0.9em',
    },

    // Front matter (extensions/front-matter.ts, front-matter-view.ts): the
    // YAML as the note's own text block, with no surface, border or glyph.
    // At rest a single muted line of the properties' values in the chrome's
    // face; open, the YAML in the code face at the chrome's size (its
    // meaning is in its indentation), keys and punctuation muted, the
    // values in the ink. Colours are the ink at an opacity, the link
    // colour and the danger colour, so dark mode needs nothing of its own.
    '.ezco-mde-body pre.ezco-mde-front-matter': {
        margin: 0,
        padding: 0,
        background: 'transparent',
        border: 0,
        'border-radius': 0,
        'font-family': 'var(--cm-font-family)',
        'font-size': '13px',
        'line-height': 1.6,
        color: 'var(--ezco-mde-fg)',
        'white-space': 'pre-wrap',
        'overflow-wrap': 'anywhere',
        'tab-size': 2,
    },
    '.ezco-mde-body pre.ezco-mde-front-matter .ezco-mde-fm-hidden': {
        display: 'none',
    },
    // Nothing to show at rest: no line at all, and the title as close to
    // the top as without front matter.
    '.ezco-mde-body pre.ezco-mde-front-matter.is-blank': {
        height: 0,
        overflow: 'hidden',
    },
    // Selected whole (its glyph in the gutter pressed): ringed.
    '.ezco-mde-body pre.ezco-mde-front-matter.ProseMirror-selectednode': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '2px',
        'border-radius': '2px',
    },
    // (Doubled up: ProseMirror's own sheet sets `white-space: normal` on
    // every widget, `[contenteditable="false"]`.)
    '.ezco-mde-body pre.ezco-mde-front-matter .ezco-mde-fm-rest': {
        display: 'block',
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.6,
        opacity: 0.75,
        cursor: 'text',
        'border-radius': '3px',
        transition: 'opacity 120ms ease-out',
    },
    // Hidden at rest (`frontMatter.summary: hidden`): a blank line of the
    // same height, nothing drawn in it until it has the focus.
    '.ezco-mde-body pre.ezco-mde-front-matter .ezco-mde-fm-rest.is-hidden': {
        height: 'calc(13px * 1.6)',
        cursor: 'pointer',
    },
    '.ezco-mde-fm-rest:hover, .ezco-mde-fm-rest:focus-visible': {
        opacity: 1,
    },
    '.ezco-mde-fm-rest:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '1px',
    },
    '.ezco-mde-fm-rest-key': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'margin-right': '0.4em',
    },
    '.ezco-mde-fm-rest-sep': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-body .ezco-mde-fm-key, .ezco-mde-body .ezco-mde-fm-punct, .ezco-mde-body .ezco-mde-fm-comment, .ezco-mde-fm-placeholder': {
        opacity: 0.5,
    },
    '.ezco-mde-body .ezco-mde-fm-quiet': {
        opacity: 0.4,
    },
    '.ezco-mde-body .ezco-mde-fm-link': {
        color: 'var(--ezco-mde-link-color)',
    },
    '.ezco-mde-body .ezco-mde-fm-link.is-named': {
        'font-family': 'var(--ezco-mde-chrome-font)',
    },
    '.ezco-mde-body .ezco-mde-fm-invalid': {
        'text-decoration': 'underline wavy var(--ezco-mde-danger)',
        'text-decoration-skip-ink': 'none',
        'text-underline-offset': '0.25em',
    },
    '.ezco-mde-fm-placeholder': {
        'pointer-events': 'none',
    },

    // Math (extensions/math.ts): typeset, and its TeX between its dollars when
    // the caret is in it.
    '.ezco-mde-body .ezco-mde-math-inline > .ezco-mde-source-text': {
        background: 'var(--ezco-mde-code-bg)',
        padding: '0.1em 0.2em',
        'border-radius': '3px',
    },
    '.ezco-mde-body .ezco-mde-math-inline > .ezco-mde-source-text::before, .ezco-mde-body .ezco-mde-math-inline > .ezco-mde-source-text::after': {
        content: '"$"',
        opacity: 0.45,
    },
    '.ezco-mde-body .ezco-mde-math-block > .ezco-mde-source-preview': {
        'text-align': 'center',
        'overflow-x': 'auto',
        padding: '0.25em 0',
    },
    '.ezco-mde-body .ezco-mde-math-block > pre.ezco-mde-source-text': {
        margin: 0,
        padding: '0.5em 0.7em',
        background: 'var(--ezco-mde-code-bg)',
        'border-radius': '6px',
        'white-space': 'pre-wrap',
    },
    '.ezco-mde-body .ezco-mde-math-block > pre.ezco-mde-source-text::before, .ezco-mde-body .ezco-mde-math-block > pre.ezco-mde-source-text::after': {
        content: '"$$"',
        display: 'block',
        opacity: 0.45,
    },

    // Footnotes (extensions/footnote.ts): references numbered by first use;
    // a definition with its number in a gutter.
    '.ezco-mde-body .ezco-mde-footnote-ref': {
        color: 'var(--ezco-mde-link-color)',
        cursor: 'pointer',
        'font-size': '0.7em',
        'line-height': 0,
        padding: '0 0.1em',
    },
    '.ezco-mde-body .ezco-mde-footnote-ref.is-missing': {
        color: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-body .ezco-mde-footnote-def': {
        display: 'flex',
        gap: '0.6em',
        'font-size': '0.9em',
    },
    '.ezco-mde-body .ezco-mde-footnote-def.is-unreferenced': {
        opacity: 0.7,
    },
    '.ezco-mde-footnote-label': {
        flex: 'none',
        'min-width': '1.5em',
        color: 'var(--ezco-mde-link-color)',
        cursor: 'pointer',
        'user-select': 'none',
    },
    '.ezco-mde-footnote-label::after': {
        content: '"."',
    },
    '.ezco-mde-footnote-body': {
        flex: 1,
        'min-width': 0,
    },
    '.ezco-mde-footnote-body > * + *': {
        'margin-top': '0.5em',
    },

    // Callouts (extensions/callout.ts): a quote with a kind. The kind's
    // colour runs down the left edge and tints the box (no radius: it is a
    // rule in the margin, as a quote's is, not a card), its icon stands
    // before the title in the colour, and a foldable callout's chevron at
    // the title's end. The three are the columns of a grid, so the icon and
    // the chevron stand on the title's first line (each a line tall, `1lh`)
    // without being placed by hand. The colours are set on anything that
    // carries `data-callout-type` (the block, the kind menu's rows), so one
    // table serves both.
    '.ezco-mde-body .ezco-mde-callout': {
        display: 'grid',
        'grid-template-columns': 'auto minmax(0, 1fr) auto',
        'column-gap': '0.55em',
        'align-items': 'start',
        padding: '0.5em 0.8em 0.6em 0.7em',
        'border-left': '3px solid var(--ezco-mde-callout-color, #448aff)',
        background: 'color-mix(in srgb, var(--ezco-mde-callout-color, #448aff) 7%, transparent)',
    },
    // The title's row is the icon, the title and the chevron; the body's
    // blocks stand under it across the whole width (not in the title's
    // column, which would leave the icon a column of its own down the
    // side). The content element has no box of its own (`display:
    // contents`), so the title and the body are the grid's items.
    '.ezco-mde-body .ezco-mde-callout > .ezco-mde-callout-content': {
        display: 'contents',
    },
    '.ezco-mde-body .ezco-mde-callout > .ezco-mde-callout-icon': {
        'grid-column': 1,
        'grid-row': 1,
    },
    '.ezco-mde-body .ezco-mde-callout .ezco-mde-callout-title': {
        'grid-column': 2,
        'grid-row': 1,
        'min-width': 0,
    },
    '.ezco-mde-body .ezco-mde-callout > .ezco-mde-callout-fold': {
        'grid-column': 3,
        'grid-row': 1,
    },
    // The body's text starts under the icon's drawing, not its button's
    // edge (the glyph stands a few pixels into its box).
    '.ezco-mde-body .ezco-mde-callout > .ezco-mde-callout-content > :not(.ezco-mde-callout-title)': {
        'grid-column': '1 / -1',
        'margin-left': '4px',
    },
    '[data-callout-type="note"]': { '--ezco-mde-callout-color': '#448aff' },
    '[data-callout-type="abstract"]': { '--ezco-mde-callout-color': '#00b0ff' },
    '[data-callout-type="info"]': { '--ezco-mde-callout-color': '#00b8d4' },
    '[data-callout-type="todo"]': { '--ezco-mde-callout-color': '#448aff' },
    '[data-callout-type="tip"]': { '--ezco-mde-callout-color': '#00bfa5' },
    '[data-callout-type="success"]': { '--ezco-mde-callout-color': '#00c853' },
    '[data-callout-type="question"]': { '--ezco-mde-callout-color': '#64dd17' },
    '[data-callout-type="warning"]': { '--ezco-mde-callout-color': '#ff9100' },
    '[data-callout-type="failure"]': { '--ezco-mde-callout-color': '#ff5252' },
    '[data-callout-type="danger"]': { '--ezco-mde-callout-color': '#ff1744' },
    '[data-callout-type="bug"]': { '--ezco-mde-callout-color': '#f50057' },
    '[data-callout-type="example"]': { '--ezco-mde-callout-color': '#7c4dff' },
    '[data-callout-type="quote"]': { '--ezco-mde-callout-color': '#9e9e9e' },
    // The icon is the menu of kinds: a button a line tall, lit on hover.
    '.ezco-mde-callout-icon, .ezco-mde-callout-fold': {
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '1.4em',
        height: '1lh',
        margin: 0,
        padding: 0,
        border: 'none',
        'border-radius': '3px',
        background: 'transparent',
        color: 'var(--ezco-mde-callout-color, #448aff)',
        font: 'inherit',
        'font-weight': 600,
        cursor: 'pointer',
        'user-select': 'none',
        transition: 'background-color 120ms ease-out',
    },
    '.ezco-mde-callout-icon:hover, .ezco-mde-callout-icon[aria-expanded="true"], .ezco-mde-callout-fold:hover': {
        background: 'color-mix(in srgb, var(--ezco-mde-callout-color, #448aff) 16%, transparent)',
    },
    '.ezco-mde-callout-icon:focus-visible, .ezco-mde-callout-fold:focus-visible': {
        outline: '2px solid var(--ezco-mde-callout-color, #448aff)',
        'outline-offset': '1px',
    },
    '.ezco-mde-callout-fold[hidden]': {
        display: 'none',
    },
    '.ezco-mde-callout-fold::before': {
        content: '"▾"',
        display: 'block',
        transition: 'transform 120ms ease',
    },
    '.ezco-mde-callout.is-collapsed > .ezco-mde-callout-fold::before': {
        transform: 'rotate(-90deg)',
    },
    '.ezco-mde-callout.is-collapsed > .ezco-mde-callout-content > :not(.ezco-mde-callout-title)': {
        display: 'none',
    },
    '.ezco-mde-body .ezco-mde-callout-title': {
        color: 'var(--ezco-mde-callout-color, #448aff)',
        'font-weight': 600,
    },
    // The menu of kinds (`CalloutKindMenu`): the slash menu's rows, each
    // kind's icon in its colour on a tint of it.
    '.ezco-mde-callout-menu .ezco-mde-slash-item-icon': {
        color: 'var(--ezco-mde-callout-color, #448aff)',
        background: 'color-mix(in srgb, var(--ezco-mde-callout-color, #448aff) 14%, transparent)',
    },
    '.ezco-mde-body .ezco-mde-callout-title:has(> br.ProseMirror-trailingBreak:only-child)::before': {
        content: 'var(--ezco-mde-callout-default-title)',
        opacity: 0.8,
        'pointer-events': 'none',
    },
    '.ezco-mde-callout-content > * + *': {
        'margin-top': '0.4em',
    },
    // Images (extensions/image.ts) and embeds (extensions/embed.ts).
    '.ezco-mde-image': {
        display: 'inline-block',
        'max-width': '100%',
        'vertical-align': 'bottom',
    },
    '.ezco-mde-image > img, .ezco-mde-embed--image > img': {
        display: 'block',
        'max-width': '100%',
        'border-radius': '4px',
    },
    '.ezco-mde-image.is-missing::before': {
        content: '"\\26A0\\FE0E  " attr(data-missing)',
        display: 'inline-block',
        padding: '0.3em 0.6em',
        'border-radius': '4px',
        'font-size': '0.85em',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        background: 'var(--ezco-mde-code-bg)',
    },
    // An embed selected as a node (`![](provider-url)`, a video, a track,
    // a PDF): the accent outline a focused own-line card shows too.
    '.ProseMirror-selectednode.ezco-mde-image > img, .ProseMirror-selectednode.ezco-mde-embed, .ProseMirror-selectednode.ezco-mde-image > .ezco-mde-player > .ezco-mde-player-card, .ProseMirror-selectednode.ezco-mde-image > .ezco-mde-player.is-loaded, .ProseMirror-selectednode.ezco-mde-image > .ezco-mde-media, .ProseMirror-selectednode.ezco-mde-image > .ezco-mde-embed-card': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '2px',
    },
    '.ezco-mde-embed': {
        display: 'inline-block',
        'max-width': '100%',
        'vertical-align': 'bottom',
    },
    // An embedded note, or a passage of one: a portal into the other
    // document, set a little into the page (a hairline, a faint fill, an
    // inner shadow), named over its content with who wrote it and the lines
    // the passage is on.
    '.ezco-mde-embed--note': {
        display: 'block',
        margin: '0.4em 0',
        padding: '8px 12px 10px',
        'box-sizing': 'border-box',
        'border-radius': '8px',
        border: '1px solid var(--ezco-mde-line-frame)',
        background: 'var(--ezco-mde-surface-inset)',
        'box-shadow': 'var(--ezco-mde-elevation-inset)',
        // A quote of another document, set smaller than the note around it.
        '--ezco-mde-text-base': '15px',
    },
    '.ezco-mde-embed-header': {
        display: 'flex',
        'align-items': 'baseline',
        'flex-wrap': 'wrap',
        gap: '2px 8px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '12px',
        'line-height': 1.4,
        'margin-bottom': '4px',
    },
    '.ezco-mde-embed-open': {
        padding: 0,
        border: 'none',
        background: 'transparent',
        color: 'var(--ezco-mde-link-color)',
        font: 'inherit',
        cursor: 'pointer',
    },
    '.ezco-mde-embed-meta': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '11.5px',
    },
    '.ezco-mde-embed-card': {
        display: 'inline-block',
        margin: 0,
        padding: '0.2em 0.6em',
        'border-radius': '4px',
        background: 'var(--ezco-mde-code-bg)',
    },
    // ─────────────────────────────────────────────────────────────
    // Rich embeds (extensions/rich-embeds.ts): vault video, audio and
    // PDFs, and a provider's card, then its player. The card is chrome (the
    // chrome's face at 13px, a hairline on a faint fill, as an embedded
    // note's portal), one row at rest: the play disc in the accent, the
    // provider, what the URL names, where the player would load from. A
    // preview's image makes it a poster of the player's shape.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-image[data-kind="player"], .ezco-mde-image[data-kind="video"], .ezco-mde-image[data-kind="pdf"], .ezco-mde-image[data-kind="audio"], .ezco-mde-embed--media': {
        display: 'block',
    },
    // A card (or a video, a player) that ends its paragraph is a block in
    // the paragraph's last line: ProseMirror's separator image and trailing
    // break after it would open an empty line under it, where a click put
    // the caret after the URL. (`!important`: ProseMirror's own sheet
    // keeps the separator `display: inline !important`.)
    '.ezco-mde-own-line-card ~ img.ProseMirror-separator, .ezco-mde-own-line-card ~ br.ProseMirror-trailingBreak, .ezco-mde-image[data-kind]:not([data-kind="image"]) ~ img.ProseMirror-separator, .ezco-mde-image[data-kind]:not([data-kind="image"]) ~ br.ProseMirror-trailingBreak, .ezco-mde-embed--media ~ img.ProseMirror-separator, .ezco-mde-embed--media ~ br.ProseMirror-trailingBreak': {
        display: 'none !important',
    },
    '.ezco-mde-player': {
        display: 'block',
        position: 'relative',
        'box-sizing': 'border-box',
        width: '100%',
        margin: '0.4em 0',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'font-weight': 'normal',
        'font-style': 'normal',
        'line-height': 1.4,
        'text-indent': 0,
        'white-space': 'normal',
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-player-card': {
        display: 'flex',
        'align-items': 'center',
        gap: '12px',
        padding: '10px 14px',
        'box-sizing': 'border-box',
        'border-radius': '8px',
        border: '1px solid var(--ezco-mde-line-frame)',
        background: 'var(--ezco-mde-surface-inset)',
        'background-size': 'cover',
        'background-position': 'center',
        cursor: 'pointer',
        'user-select': 'none',
        transition: 'background-color 120ms ease',
    },
    '.ezco-mde-player-card:hover': {
        'background-color': 'color-mix(in srgb, var(--ezco-mde-fg) 7%, transparent)',
    },
    '.ezco-mde-player-card:focus-visible, .ezco-mde-player.is-loaded:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '2px',
    },
    '.ezco-mde-player-play': {
        flex: 'none',
        width: '32px',
        height: '32px',
    },
    '.ezco-mde-player-play circle': {
        fill: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-player-play path': {
        fill: 'var(--ezco-mde-bg)',
    },
    '.ezco-mde-player-text': {
        display: 'flex',
        'flex-direction': 'column',
        'min-width': 0,
    },
    '.ezco-mde-player-name': {
        'font-weight': 600,
    },
    '.ezco-mde-player-label': {
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
    },
    '.ezco-mde-player-host': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '11.5px',
    },
    '.ezco-mde-player.has-image .ezco-mde-player-card': {
        'aspect-ratio': '16 / 9',
        'align-items': 'flex-end',
    },
    '.ezco-mde-player.has-image .ezco-mde-player-text': {
        padding: '4px 8px',
        'border-radius': '6px',
        background: 'color-mix(in srgb, var(--ezco-mde-bg) 85%, transparent)',
    },
    // The × on an own-line player's card (removes the player, the link
    // stays): the preview card's ×, at the card's corner, shown on hover or
    // focus.
    '.ezco-mde-player-remove': {
        position: 'absolute',
        top: '6px',
        right: '6px',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '22px',
        height: '22px',
        padding: 0,
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        opacity: 0,
    },
    '.ezco-mde-player:hover .ezco-mde-player-remove, .ezco-mde-player:focus-within .ezco-mde-player-remove': {
        opacity: 1,
    },
    '.ezco-mde-player-remove:hover, .ezco-mde-player-remove:focus-visible': {
        color: 'var(--ezco-mde-context-menu-color)',
        background: 'var(--ezco-mde-context-menu-bg-hover)',
        outline: 'none',
    },
    '.ezco-mde-player-remove svg': {
        width: '12px',
        height: '12px',
    },
    // Pressed: the provider's frame in a hairline, no bar over it (Stop is
    // Escape, Remove the ×, Backspace on the selected block). The × stands
    // half out of the frame's top-right corner, a round chip, so it covers
    // no more of the provider's own controls (in the frame's corners) than
    // a quarter of itself; quiet until the player is pointed at or focused.
    '.ezco-mde-player.is-loaded': {
        'border-radius': '8px',
        border: '1px solid var(--ezco-mde-line-frame)',
        background: 'var(--ezco-mde-code-bg)',
    },
    '.ezco-mde-player.is-loaded > .ezco-mde-player-frame': {
        'border-radius': '7px',
    },
    '.ezco-mde-player.is-loaded > .ezco-mde-player-remove': {
        top: '-11px',
        right: '-11px',
        'border-radius': '50%',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        'z-index': 1,
    },
    '.ezco-mde-player-frame': {
        display: 'block',
        width: '100%',
        border: 0,
    },
    '.ezco-mde-media': {
        display: 'block',
        'max-width': '100%',
        'box-sizing': 'border-box',
        'border-radius': '6px',
        margin: '0.2em 0',
    },
    '.ezco-mde-media--video': {
        width: '100%',
        height: 'auto',
        background: 'var(--ezco-mde-code-bg)',
    },
    '.ezco-mde-media--audio': {
        width: 'min(100%, 480px)',
    },
    '.ezco-mde-media--pdf': {
        width: '100%',
        height: '640px',
        border: '1px solid var(--ezco-mde-line-frame)',
        background: 'var(--ezco-mde-code-bg)',
    },
    '.ezco-mde-media-card': {
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-embed.is-missing .ezco-mde-embed-open': {
        opacity: 0.6,
    },
    // The content: the note's own rendering, read-only, at the note's size.
    '.ezco-mde-embed-content .ezco-mde-readonly .ezco-mde-body': {
        flex: 'none',
        padding: 0,
        margin: 0,
        'max-width': 'none',
        'min-height': 0,
    },
    '.ezco-mde-embed-content .ezco-mde-readonly .ezco-mde-body > :first-child': {
        'margin-top': 0,
    },
    '.ezco-mde-embed-content .ezco-mde-readonly .ezco-mde-body > :last-child': {
        'margin-bottom': 0,
    },
    // A passage with what is around it: the paragraph in the muted colour,
    // the quoted words alone in full, on the comment colour.
    '.ezco-mde-embed--passage.has-context .ezco-mde-embed-content': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-embed-quoted': {
        color: 'var(--ezco-mde-fg)',
        background: 'color-mix(in srgb, var(--ezco-mde-comment-color) 18%, transparent)',
        'border-radius': '2px',
    },
    '.ezco-mde-embed--passage.is-orphaned .ezco-mde-embed-content': {
        'font-style': 'italic',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // ─────────────────────────────────────────────────────────────
    // Controls shared by the chrome the note grows (the conflict notice,
    // comment cards, the prose-action panel): a quiet text button that
    // takes a fill on hover, `is-primary` filled with the accent for the one
    // thing a card is for, `is-quiet` in the muted colour, `is-danger` in the
    // danger colour; and a field, the note's surface inside a hairline that
    // takes the accent while it is written in.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-comment-button, .ezco-mde-conflict-button, .ezco-mde-ai-button': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        font: 'inherit',
        'font-size': '12.5px',
        'font-weight': 500,
        'line-height': 1.2,
        padding: '5px 10px',
        border: '1px solid transparent',
        'border-radius': '5px',
        background: 'transparent',
        color: 'inherit',
        'white-space': 'nowrap',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-button:hover, .ezco-mde-conflict-button:hover, .ezco-mde-ai-button:hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-comment-button:focus-visible, .ezco-mde-conflict-button:focus-visible, .ezco-mde-ai-button:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '1px',
    },
    '.ezco-mde-comment-button:disabled, .ezco-mde-conflict-button:disabled, .ezco-mde-ai-button:disabled': {
        opacity: 0.4,
        cursor: 'default',
        background: 'transparent',
        color: 'inherit',
    },
    '.ezco-mde-comment-button.is-quiet, .ezco-mde-conflict-button.is-quiet, .ezco-mde-ai-button.is-quiet': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-comment-button.is-link, .ezco-mde-conflict-button.is-link, .ezco-mde-ai-button.is-link': {
        color: 'var(--ezco-mde-link-color)',
    },
    '.ezco-mde-comment-button.is-link:hover, .ezco-mde-conflict-button.is-link:hover, .ezco-mde-ai-button.is-link:hover': {
        color: 'var(--ezco-mde-link-color-hover)',
    },
    '.ezco-mde-comment-button.is-danger, .ezco-mde-conflict-button.is-danger, .ezco-mde-ai-button.is-danger': {
        color: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-comment-button.is-primary, .ezco-mde-conflict-button.is-primary, .ezco-mde-ai-button.is-primary': {
        background: 'var(--ezco-mde-accent)',
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-comment-button.is-primary:hover, .ezco-mde-conflict-button.is-primary:hover, .ezco-mde-ai-button.is-primary:hover': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 86%, var(--ezco-mde-accent-fg))',
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-comment-button.is-primary:disabled, .ezco-mde-conflict-button.is-primary:disabled, .ezco-mde-ai-button.is-primary:disabled': {
        background: 'var(--ezco-mde-accent)',
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-comment-input, .ezco-mde-ai-ask': {
        'box-sizing': 'border-box',
        border: '1px solid var(--ezco-mde-line-frame)',
        'border-radius': '6px',
        background: 'var(--ezco-mde-bg)',
        color: 'var(--ezco-mde-fg)',
        transition: 'border-color 120ms ease-out, box-shadow 120ms ease-out',
    },
    // Inside a bubble, the bubble is the field: no hairline of its own.
    '.ezco-mde-comment-bubble .ezco-mde-comment-input, .ezco-mde-comment-bubble .ezco-mde-comment-input:focus-within': {
        border: 0,
        'border-radius': 0,
        background: 'transparent',
        'box-shadow': 'none',
        outline: 'none',
        padding: 0,
    },
    '.ezco-mde-comment-input:focus-within, .ezco-mde-ai-ask:focus': {
        'border-color': 'var(--ezco-mde-accent)',
        'box-shadow': '0 0 0 3px color-mix(in srgb, var(--ezco-mde-accent) 18%, transparent)',
        outline: 'none',
    },
    // ─────────────────────────────────────────────────────────────
    // Prose actions (extensions/prose-ai.ts): the answer's panel, a popover
    // (ui/popover.ts places it) under the text it is about in the chrome's
    // look (the menus' surface, border and shadow), and that text lit in
    // the accent while it is being worked on.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-ai': {
        width: 'min(400px, calc(100vw - 16px))',
        'box-sizing': 'border-box',
        padding: '10px 12px 12px',
        'border-radius': '8px',
        border: '1px solid var(--ezco-mde-line-overlay)',
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-fg)',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.5,
    },
    '.ezco-mde-ai[hidden]': {
        display: 'none',
    },
    // The action's name, as a panel names itself.
    '.ezco-mde-ai-title': {
        'font-size': '11px',
        'font-weight': 600,
        'text-transform': 'uppercase',
        'letter-spacing': '0.06em',
        opacity: 0.5,
        'margin-bottom': '6px',
    },
    '.ezco-mde-ai-ask': {
        display: 'block',
        width: '100%',
        margin: '0 0 8px',
        padding: '6px 9px',
        font: 'inherit',
    },
    '.ezco-mde-ai-ask[hidden]': {
        display: 'none',
    },
    '.ezco-mde-ai-ask::placeholder': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-ai-output': {
        'white-space': 'pre-wrap',
        'overflow-wrap': 'anywhere',
        'max-height': '16em',
        overflow: 'auto',
        'font-size': '13.5px',
    },
    '.ezco-mde-ai-output:empty': {
        display: 'none',
    },
    '.ezco-mde-ai-note': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '12px',
        'margin-top': '4px',
    },
    '.ezco-mde-ai-note:empty': {
        display: 'none',
    },
    '.ezco-mde-ai-actions': {
        display: 'flex',
        'justify-content': 'flex-end',
        gap: '4px',
        'margin-top': '10px',
    },
    '.ezco-mde-ai-target': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 16%, transparent)',
        'border-radius': '2px',
    },
    '.ezco-mde-ai-caret': {
        display: 'inline-block',
        width: '2px',
        height: '1em',
        'vertical-align': 'text-bottom',
        background: 'var(--ezco-mde-accent)',
    },
    // ─────────────────────────────────────────────────────────────
    // Conflict notice (extensions/conflict-notice.ts): one line above the
    // note in the chrome's type, tinted and ruled like a warning callout,
    // with the way to the copy as a text button.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-conflict': {
        display: 'flex',
        'flex-wrap': 'wrap',
        'align-items': 'center',
        gap: '4px 12px',
        margin: '8px 0 12px',
        padding: '7px 6px 7px 12px',
        'border-left': '3px solid var(--ezco-mde-warning)',
        'border-radius': '6px',
        background: 'color-mix(in srgb, var(--ezco-mde-warning) 9%, transparent)',
        color: 'var(--ezco-mde-fg)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.45,
    },
    '.ezco-mde-conflict[hidden]': {
        display: 'none',
    },
    // The host's line over the note (host.ts): a save the host did not
    // take. The conflict notice's place and shape, in the danger colour:
    // words are at risk, and it stays until they are safe.
    '.ezco-mde-host-notice': {
        'border-left-color': 'var(--ezco-mde-danger)',
        background: 'color-mix(in srgb, var(--ezco-mde-danger) 9%, transparent)',
    },
    '.ezco-mde-host-notice-actions': {
        display: 'flex',
        'flex-wrap': 'wrap',
        gap: '4px 12px',
    },
    // The question before such words are let go (a tab closed, the window
    // started again): over the window, in the menus' surface.
    '.ezco-mde-host-ask': {
        position: 'fixed',
        inset: 0,
        'z-index': 2147483000,
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: '24px',
        background: 'color-mix(in srgb, var(--ezco-mde-bg) 70%, transparent)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.45,
    },
    '.ezco-mde-host-ask-box': {
        'max-width': '30rem',
        display: 'flex',
        'flex-direction': 'column',
        gap: '8px',
        padding: '16px',
        // A dialog: the overlay's surface, edge and elevation (m11 B: the
        // tokens, so it is borderless-ready with no rule of its own).
        background: 'var(--ezco-mde-surface-overlay)',
        color: 'var(--ezco-mde-context-menu-color)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
    },
    // Its buttons stand on the overlay, not on a card: the field's fill
    // (a card's white control would be white on white). The one that
    // loses nothing, focused when the question opens, is the filled
    // accent button, as on the host's screen; in both designs.
    '.ezco-mde-host-ask-box .ezco-mde-settings-button': {
        background: 'var(--ezco-mde-surface-field)',
    },
    '.ezco-mde-host-ask-box .ezco-mde-settings-button.is-primary': {
        background: 'var(--ezco-mde-accent)',
        'border-color': 'transparent',
        color: 'var(--ezco-mde-accent-fg)',
    },
    '.ezco-mde-host-ask-title': {
        'font-weight': 600,
    },
    '.ezco-mde-host-ask-detail': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'overflow-wrap': 'anywhere',
    },
    '.ezco-mde-host-ask-actions': {
        display: 'flex',
        'flex-wrap': 'wrap',
        gap: '8px',
        'margin-top': '8px',
    },
    '.ezco-mde-conflict-message': {
        flex: '1 1 20em',
    },
    // ─────────────────────────────────────────────────────────────
    // Comments (extensions/comments.ts, comment-margin.ts): commented text,
    // and the cards beside or over the note.
    //
    // A card is chrome: the menus' type, surface and border, and over the
    // note their shadow too. The comment's text inside it is the note's
    // (its content styles and, from the host, its face) at a size for a
    // card, the same whether read or written.
    // ─────────────────────────────────────────────────────────────
    // ─────────────────────────────────────────────────────────────
    // Comments (extensions/comments.ts, comment-margin.ts): commented text
    // in the note, and the cards that show the comments, in the chrome's
    // type and palette; a comment's own text in the note's.
    // ─────────────────────────────────────────────────────────────
    // Commented text (the study "In the line"): an opaque amber tint, its
    // padding running the fragments on neighbouring lines together into
    // one soft shape. A range is drawn in pieces (one per text node: a
    // mark starts a piece), and only its first and last reach past their
    // glyphs, by 3px the margin takes back so nothing moves: a piece
    // reaching over its neighbour painted over that neighbour's last
    // glyph (m5 comments-3). Hovered (any piece, its tag or its card: a
    // sheet of the editor's own lights every piece, comment-hover.ts) or
    // overlapped, deeper; the thread open, deepest. A resolved comment's
    // text is grey: still findable, no longer asking.
    '.ezco-mde-comment': {
        background: 'var(--ezco-mde-comment-highlight)',
        padding: '0.12em 0',
        '-webkit-box-decoration-break': 'clone',
        'box-decoration-break': 'clone',
        transition: 'background 180ms cubic-bezier(0.2, 0.7, 0.2, 1), color 300ms cubic-bezier(0.2, 0.7, 0.2, 1)',
    },
    '.ezco-mde-comment.is-start': {
        'padding-left': '3px',
        'margin-left': '-3px',
        'border-top-left-radius': '4px',
        'border-bottom-left-radius': '4px',
    },
    '.ezco-mde-comment.is-end': {
        'padding-right': '3px',
        'margin-right': '-3px',
        'border-top-right-radius': '4px',
        'border-bottom-right-radius': '4px',
    },
    '.ezco-mde-comment-stack': {
        background: 'var(--ezco-mde-comment-highlight-hover)',
    },
    '.ezco-mde-comment.is-active': {
        background: 'var(--ezco-mde-comment-highlight-strong)',
    },
    '.ezco-mde-comment.is-resolved:not(.is-active)': {
        background: 'var(--ezco-mde-comment-resolved)',
    },
    // A thread open: the rest of the note recedes (`is-spotlit` on the
    // note, comments.ts), the other comments' text to the faint tint, the
    // open one's at full ink on the deepest.
    '.ezco-mde-body.is-spotlit': {
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 34%, var(--ezco-mde-bg))',
        transition: 'color 300ms cubic-bezier(0.2, 0.7, 0.2, 1)',
    },
    '.ezco-mde-body.is-spotlit .ezco-mde-comment': {
        background: 'var(--ezco-mde-comment-highlight-faint)',
    },
    '.ezco-mde-body.is-spotlit .ezco-mde-comment.is-resolved': {
        background: 'var(--ezco-mde-comment-resolved)',
    },
    '.ezco-mde-body.is-spotlit .ezco-mde-comment.is-active': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-comment-highlight-strong)',
    },
    // What draws its own colours recedes too (m5 comments-3: a code window
    // kept its highlighting, a link its blue). A link, a wikilink, a
    // footnote's mark in the receding mix of their colour; anything drawn
    // in a box of its own (a code window, an image, an embed, a card: a
    // node view's or a widget's, `contenteditable="false"`, the outermost
    // only, so nothing fades twice) as a whole. Not the tags (they recede
    // by their own rule), a card standing in the note, nor what stands in
    // the open thread's own range (an image or embed among its words).
    '.ezco-mde-body.is-spotlit :is(a, .ezco-mde-wikilink, .ezco-mde-footnote-ref):not(:has(.ezco-mde-comment.is-active))': {
        color: 'color-mix(in srgb, var(--ezco-mde-link-color) 35%, color-mix(in srgb, var(--ezco-mde-fg) 34%, var(--ezco-mde-bg)))',
        transition: 'color 300ms cubic-bezier(0.2, 0.7, 0.2, 1)',
    },
    '.ezco-mde-body.is-spotlit [contenteditable="false"]:not(.ezco-mde-comment-tag, .ezco-mde-comment-inline, .ezco-mde-comment.is-active, .ezco-mde-comment.is-active *, .ezco-mde-body [contenteditable="false"] [contenteditable="false"])': {
        opacity: 0.4,
        transition: 'opacity 300ms cubic-bezier(0.2, 0.7, 0.2, 1)',
    },
    // A comment's tag (comment-gutter.ts): a pill at the end of its range,
    // in the line: the bubble, and the thread's message count past one.
    // Ink while its thread is open; blue while it holds something unread;
    // faded once resolved. Widgets ProseMirror draws: their look is their
    // classes, set when drawn, and the pointer's (`:hover`) alone.
    '.ezco-mde-body .ezco-mde-comment-tag': {
        position: 'relative',
        display: 'inline-flex',
        'align-items': 'center',
        gap: '3px',
        height: '20px',
        'box-sizing': 'border-box',
        margin: '0 1px 0 6px',
        padding: '0 6px 0 5px',
        border: 0,
        'border-radius': '10px',
        'vertical-align': '0.12em',
        background: 'color-mix(in srgb, var(--ezco-mde-fg) 7%, var(--ezco-mde-bg))',
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 55%, var(--ezco-mde-bg))',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '11px',
        'font-weight': 500,
        'line-height': '20px',
        'font-variant-numeric': 'tabular-nums',
        cursor: 'pointer',
        'user-select': 'none',
        transition: 'background 150ms ease-out, color 150ms ease-out, opacity 200ms ease-out',
    },
    '.ezco-mde-body .ezco-mde-comment-tag > svg': {
        display: 'block',
        width: '12px',
        height: '12px',
        flex: 'none',
    },
    '.ezco-mde-body .ezco-mde-comment-tag:hover, .ezco-mde-body .ezco-mde-comment-tag:focus-visible': {
        background: 'color-mix(in srgb, var(--ezco-mde-fg) 13%, var(--ezco-mde-bg))',
        color: 'var(--ezco-mde-fg)',
        outline: 'none',
    },
    '.ezco-mde-body .ezco-mde-comment-tag.is-unread': {
        color: 'var(--ezco-mde-comment-unread)',
    },
    '.ezco-mde-body .ezco-mde-comment-tag.is-resolved': {
        opacity: 0.5,
    },
    '.ezco-mde-body .ezco-mde-comment-tag.is-open, .ezco-mde-body .ezco-mde-comment-tag.is-open:hover': {
        background: 'var(--ezco-mde-fg)',
        color: 'var(--ezco-mde-bg)',
        opacity: 1,
    },
    // While a thread is open the other tags recede with the text.
    '.ezco-mde-body.is-spotlit .ezco-mde-comment-tag:not(.is-open)': {
        opacity: 0.55,
    },
    // A draft's tag: the bubble dashed, in the accent; ink while its
    // composer is open. A tag whose comment has a reply drafted carries
    // the accent's dot.
    '.ezco-mde-body .ezco-mde-comment-tag.is-draft': {
        color: 'var(--ezco-mde-accent)',
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 12%, var(--ezco-mde-bg))',
    },
    '.ezco-mde-body .ezco-mde-comment-tag.has-draft::after': {
        content: '""',
        position: 'absolute',
        top: '-2px',
        right: '-2px',
        width: '7px',
        height: '7px',
        'border-radius': '50%',
        background: 'var(--ezco-mde-accent)',
        'box-shadow': '0 0 0 1.5px var(--ezco-mde-bg)',
    },
    // Text a comment is being written about: the accent. A draft's, the
    // accent dashed: only this browser has it.
    '.ezco-mde-comment.is-draft': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 18%, var(--ezco-mde-bg))',
    },
    '.ezco-mde-comments': {
        flex: 'none',
        'min-width': 0,
        position: 'relative',
    },
    // The margin, and the composer's layer over the note: the chrome's type.
    '.ezco-mde-comment-margin, .ezco-mde-comment-over': {
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.5,
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-comment-margin': {
        position: 'relative',
        width: '360px',
        'box-sizing': 'border-box',
        padding: '0 12px 24px 8px',
        // Clear: the bubbles are what shows, on the note or beside it.
        background: 'transparent',
    },
    // Hidden (no comments yet) it is gone whatever its layout: a panel's
    // own `display` is declared later, so this is marked to win.
    '.ezco-mde-comment-margin[hidden]': {
        display: 'none !important',
    },
    // Anchored beside the note: a column as tall as the note, the cards
    // level with their text. (No head over it: m4 comments-2.)
    '.ezco-mde-comments > .ezco-mde-comment-margin:not(.is-panel):not(.is-floating)': {
        'min-height': '100%',
    },
    '.ezco-mde-comment-list': {
        position: 'relative',
    },
    // A card holds one comment's bubbles and nothing else shows of it: no
    // surface, no border. Placed by script, level with its text.
    '.ezco-mde-comment-card': {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        display: 'flex',
        'flex-direction': 'column',
        'box-sizing': 'border-box',
        background: 'transparent',
        outline: 'none',
    },
    // What the card holds, with room around it for the bubbles' shadows;
    // it scrolls only when the frame caps the card.
    '.ezco-mde-comment-inside': {
        flex: '1 1 auto',
        'min-height': 0,
        padding: '4px 8px 10px',
    },
    '.ezco-mde-comment-card.is-capped > .ezco-mde-comment-inside': {
        'overflow-y': 'auto',
        'overflow-x': 'hidden',
        'scrollbar-width': 'thin',
    },
    '.ezco-mde-comment-card[hidden]': {
        display: 'none',
    },
    '.ezco-mde-comment-card.is-active': {
        'z-index': 2,
    },
    '.ezco-mde-comment-card.is-resolved:not(.is-active)': {
        opacity: 0.7,
    },
    // Beside the note, a comment's bubble is the way to its text: a click
    // takes the note there, level with the bubble. In a panel (a list of
    // its own) each card steps out towards the text by how near the note's
    // reading line is to its text (`--ezco-mde-comment-near`, 0 to 1, set
    // as the note scrolls and by nothing else, so one card steps out at a
    // time), and the current one (the one looked at, or the one whose text
    // is being read past) takes the accent's hairline. Anchored to their
    // text, the cards are still: they stand where their text is.
    '.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-bubble.is-anchor': {
        cursor: 'pointer',
    },
    // (The classes in this order: the panel's own card rule, further on,
    // has them the other way round, and the two keys must differ.)
    '.is-panel.ezco-mde-comment-margin .ezco-mde-comment-card': {
        transform: 'translateX(calc(-1 * var(--ezco-mde-comment-step, 32px) * var(--ezco-mde-comment-near, 0)))',
    },
    '.ezco-mde-comment-margin.is-panel .ezco-mde-comment-card.is-current .ezco-mde-comment-bubble.is-anchor': {
        'border-color': 'color-mix(in srgb, var(--ezco-mde-accent) 45%, transparent)',
    },
    '.ezco-mde-comment-card:focus-visible .ezco-mde-comment-bubble.is-anchor': {
        'border-color': 'color-mix(in srgb, var(--ezco-mde-accent) 55%, transparent)',
    },
    '.ezco-mde-comment-context': {
        'margin-bottom': '8px',
    },
    '.ezco-mde-comment-context[hidden]': {
        display: 'none',
    },
    // A message: its bubble, and its thread under it.
    '.ezco-mde-comment-message': {
        position: 'relative',
        display: 'flex',
        'flex-direction': 'column',
        'min-width': 0,
    },
    '.ezco-mde-comment-message + .ezco-mde-comment-message': {
        'margin-top': '8px',
    },
    // The bubble: the chrome's surface in a hairline, the note's type at
    // 16px inside it. The same shape and the same hairline whether the
    // text is shown or written (no accent while written in: mission 10,
    // item 2). Floating over the note it is lifted by the chrome's shadow;
    // beside the note it stays flat.
    '.ezco-mde-comment-bubble': {
        position: 'relative',
        'box-sizing': 'border-box',
        width: '100%',
        padding: '7px 10px 6px',
        'border-radius': '8px',
        border: '1px solid var(--ezco-mde-line-card)',
        background: 'var(--ezco-mde-surface-raised)',
        '--ezco-mde-text-base': '16px',
        'overflow-wrap': 'anywhere',
        transition: 'border-color 120ms ease-out',
    },
    // A comment within the note (comment-inline.ts): its card in a box
    // that stands in the note's flow after the text's block, in the
    // chrome's type. The box is the column's whole width and the card,
    // as wide as a floating one, stands at its left: the card slides in
    // from the box's right edge, under the mark's column, clipped by the
    // box as its row opens (comment-margin.ts). (The class doubled: over
    // the body's own block spacing.)
    '.ezco-mde-body.ezco-mde-body > .ezco-mde-comment-inline, .ezco-mde-body .ezco-mde-comment-inline': {
        position: 'relative',
        'box-sizing': 'border-box',
        width: '100%',
        margin: '8px 0 12px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.5,
        color: 'var(--ezco-mde-fg)',
        'user-select': 'text',
    },
    '.ezco-mde-comment-inline > .ezco-mde-comment-card': {
        position: 'relative',
        top: 'auto',
        left: 'auto',
        right: 'auto',
        width: '100%',
        'max-width': '480px',
        'max-height': 'none',
    },
    '.ezco-mde-comment-inline .ezco-mde-comment-bubble': {
        'box-shadow': 'var(--ezco-mde-elevation-card)',
    },
    // A block with a comment beside it: a row, its text in one column
    // (the decoration gives the block its right padding, and the height
    // that holds the cards), the card in the other, level with the line
    // its text starts on. The block clips: a card slides in from past its
    // edge, over nothing; the bubble's shadow is spared.
    '.ezco-mde-body .ezco-mde-beside': {
        position: 'relative',
        overflow: 'clip',
        'overflow-clip-margin': '4px',
    },
    '.ezco-mde-body .ezco-mde-comment-inline.is-beside': {
        position: 'absolute',
        top: 0,
        right: 0,
        width: 'auto',
        margin: 0,
        'text-align': 'start',
        'text-indent': 0,
    },
    // Collapsed to its byline, everything under it with it; the bubble
    // keeps its padding, so the byline sits where it did.
    '.ezco-mde-comment-bubble.is-collapsed > .ezco-mde-comment-head': {
        margin: 0,
    },
    '.ezco-mde-comment-folded-hint': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '11.5px',
    },
    // A bubble being written in (a new comment's, a comment's being
    // edited). It keeps the hairline it has (none on a floating card, the
    // menus' where a bubble stands on the note): no accent around it
    // (mission 10, item 2). The caret says where the writing is.
    '.ezco-mde-comment-bubble.is-editing': {
        cursor: 'text',
    },
    // ── The composer for a new comment (mission 10, item 2) ──
    // One row: the writer's disc in a column of its own, then the field.
    // The one button stands over the field's bottom right corner, out of
    // the flow, and the text's last line stops short of it (the spacer
    // under "The composer's one button", below): so the text has the
    // field's whole width on every line but its last (the fix round's 9:
    // a column kept for the button narrowed every line by 32px), and
    // never runs under the button. The disc keeps to the field's first
    // line and the button to its last, whatever grows between them: a
    // comment of one line is a card of one line (24px, the text's line
    // and the button's box alike).
    '.ezco-mde-comment-message.is-composer > .ezco-mde-comment-bubble': {
        position: 'relative',
        display: 'grid',
        'grid-template-columns': '20px minmax(0, 1fr)',
        'column-gap': '8px',
        'align-items': 'start',
    },
    // The 20px disc, centred on the field's 24px first line.
    '.ezco-mde-comment-message.is-composer > .ezco-mde-comment-bubble > .ezco-mde-comment-avatar': {
        'margin-top': '2px',
    },
    '.ezco-mde-comment-message.is-composer > .ezco-mde-comment-bubble > .ezco-mde-comment-send': {
        position: 'absolute',
        right: 0,
        bottom: 0,
    },
    // The field is the text and nothing more: one line tall when empty.
    '.ezco-mde-comment-card .ezco-mde-comment-message.is-composer .ezco-mde-comment-input .ezco-mde-body.ezco-mde-comment-text': {
        'min-height': '24px',
        padding: 0,
    },
    // The card around it: 8px all round the 24px row, and 2px more on
    // the writer's side, so each disc (the writer's, and the button's
    // inside its box) is 10px from the card's edges.
    '.ezco-mde-comment-over > .ezco-mde-comment-card.is-draft > .ezco-mde-comment-inside': {
        padding: '8px 8px 8px 10px',
    },
    // Who and when, and the menu's chevron at the right.
    '.ezco-mde-comment-head': {
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
        'min-height': '22px',
        margin: '0 0 3px',
        'font-size': '12px',
        'line-height': 1.3,
        'white-space': 'nowrap',
    },
    '.ezco-mde-comment-head > *': {
        flex: 'none',
    },
    '.ezco-mde-comment-author': {
        'font-weight': 600,
    },
    // The timestamp is what gives way when there is not room for all.
    '.ezco-mde-comment-head > .ezco-mde-comment-time': {
        flex: '0 1 auto',
        'min-width': 0,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde-comment-message.is-mine > .ezco-mde-comment-bubble > .ezco-mde-comment-head > .ezco-mde-comment-author': {
        color: 'var(--ezco-mde-accent)',
    },
    // How long ago ("5m", "1d"), quieter than the name and a size down
    // (study 01's), its figures even.
    '.ezco-mde-comment-time': {
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 42%, var(--ezco-mde-bg))',
        'font-size': '11px',
        'font-variant-numeric': 'tabular-nums',
    },
    // "Resolved" and "Editing", as chips in the chrome's neutral fill.
    '.ezco-mde-comment-status': {
        padding: '0 7px',
        'border-radius': '999px',
        'font-size': '11px',
        'font-weight': 500,
        'line-height': '17px',
        background: 'var(--ezco-mde-code-bg)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-comment-status.is-editing': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent)',
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-comment-menu-button': {
        'margin-left': 'auto',
        width: '22px',
        height: '22px',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: 0,
        border: 0,
        'border-radius': '5px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-menu-button:hover, .ezco-mde-comment-menu-button:focus-visible, .ezco-mde-comment-menu-button[aria-expanded="true"]': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
        outline: 'none',
    },
    '.ezco-mde-comment-menu-button > svg': {
        display: 'block',
    },
    // The text, as the note shows text, at the bubble's size; folded after
    // a few lines, fading out, with the fold under it to open it.
    '.ezco-mde-comment-content': {
        position: 'relative',
    },
    '.ezco-mde-comment-content:not(.is-expanded):not(.is-editing)': {
        'max-height': 'calc(6 * var(--ezco-mde-text-base) * 1.5)',
        overflow: 'hidden',
    },
    '.ezco-mde-comment-content.is-clamped': {
        '-webkit-mask-image': 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)',
        'mask-image': 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)',
    },
    '.ezco-mde-comment-more': {
        display: 'block',
        font: 'inherit',
        'font-size': '12px',
        padding: '2px 0',
        margin: '1px 0 0',
        border: 0,
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
    },
    '.ezco-mde-comment-more:hover, .ezco-mde-comment-more:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        outline: 'none',
    },
    '.ezco-mde-comment-more[hidden]': {
        display: 'none',
    },
    '.ezco-mde-comment-card .ezco-mde-readonly .ezco-mde-body, .ezco-mde-comment-card .ezco-mde-comment-input .ezco-mde-body': {
        flex: 'none',
        'font-size': 'var(--ezco-mde-text-base)',
        'line-height': 1.5,
        padding: 0,
        margin: 0,
        'max-width': 'none',
        'min-height': 0,
    },
    '.ezco-mde-comment-card .ezco-mde-readonly .ezco-mde-body > :first-child, .ezco-mde-comment-card .ezco-mde-comment-input .ezco-mde-body > :first-child': {
        'margin-top': 0,
    },
    '.ezco-mde-comment-card .ezco-mde-readonly .ezco-mde-body > :last-child, .ezco-mde-comment-card .ezco-mde-comment-input .ezco-mde-body > :last-child': {
        'margin-bottom': 0,
    },
    '.ezco-mde-comment-body.is-deleted': {
        'font-style': 'italic',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-comment-body [data-wikilink]': {
        color: 'var(--ezco-mde-link-color)',
        cursor: 'pointer',
    },
    // A bubble's foot: a deletion asked about, its answers as pills.
    '.ezco-mde-comment-foot': {
        'box-sizing': 'border-box',
        margin: '4px 0 0',
        'font-size': '12.5px',
    },
    '.ezco-mde-comment-foot-actions': {
        display: 'flex',
        'align-items': 'center',
        'flex-wrap': 'wrap',
        gap: '4px',
        'min-height': '24px',
    },
    '.ezco-mde-comment-foot .ezco-mde-comment-button': {
        height: '24px',
        padding: '0 10px',
        'border-radius': '999px',
        'font-size': '12.5px',
    },
    '.ezco-mde-comment-foot .ezco-mde-comment-button:not(.is-primary)': {
        border: '1px solid var(--ezco-mde-line-field)',
        background: 'var(--ezco-mde-surface-field)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-comment-foot .ezco-mde-comment-button:not(.is-primary):hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
    },
    // In the panel, the comment's words quoted in its first bubble (study
    // 01's margin cards; comment-quote.ts says how a range that is not
    // plain prose reads): italic in the note's face, on the comment's
    // amber rule, one line until the thread is looked at; then wrapped,
    // folded after four lines behind "Show more".
    '.ezco-mde-comment-quoted': {
        'min-width': 0,
        margin: '1px 0 5px',
        'padding-left': '7px',
        'border-left': '2px solid color-mix(in srgb, var(--ezco-mde-comment-color) 40%, transparent)',
    },
    '.ezco-mde-comment-quoted-text': {
        'font-family': 'var(--ezco-mde-font)',
        'font-style': 'italic',
        'font-size': '13px',
        'line-height': 1.45,
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 58%, var(--ezco-mde-bg))',
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde-comment-quoted.is-open > .ezco-mde-comment-quoted-text': {
        display: '-webkit-box',
        '-webkit-box-orient': 'vertical',
        '-webkit-line-clamp': '4',
        'line-clamp': '4',
        'white-space': 'normal',
        'overflow-wrap': 'anywhere',
    },
    '.ezco-mde-comment-quoted.is-full > .ezco-mde-comment-quoted-text': {
        display: 'block',
        '-webkit-line-clamp': 'none',
        'line-clamp': 'none',
    },
    // A code block quoted: its first line, in the code's face, upright.
    '.ezco-mde-comment-quoted-code': {
        'font-family': 'var(--cm-font-family, monospace)',
        'font-style': 'normal',
        'font-size': '0.9em',
    },
    // An embed or an image quoted: its name, upright, set apart.
    '.ezco-mde-comment-quoted-embed': {
        'font-style': 'normal',
        padding: '0 4px',
        'border-radius': '3px',
        background: 'color-mix(in srgb, var(--ezco-mde-fg) 7%, var(--ezco-mde-bg))',
    },
    // The thread (m4 comments-2, after study 01): the comment's replies
    // flat under it, a conversation; a reply's own replies indented on a
    // neutral rule (blue is unread's), the reply being written to it last
    // among them.
    '.ezco-mde-comment-thread': {
        display: 'flex',
        'flex-direction': 'column',
        gap: '10px',
        margin: '10px 0 0',
    },
    '.ezco-mde-comment-thread.is-nested': {
        margin: '8px 0 0 9px',
        padding: '0 0 0 14px',
        'border-left': '1.5px solid var(--ezco-mde-line-row)',
    },
    '.ezco-mde-comment-thread > .ezco-mde-comment-message + .ezco-mde-comment-message, .ezco-mde-comment-thread > .ezco-mde-comment-message.is-composer': {
        'margin-top': 0,
    },
    // A reply's replies behind their count, a quiet word under it.
    '.ezco-mde-comment-replies-toggle': {
        'align-self': 'flex-start',
        margin: '2px 0 0',
        padding: 0,
        border: 0,
        background: 'none',
        font: 'inherit',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
    },
    // In the panel, a thread not looked at: its replies behind their count.
    '.ezco-mde-comment-replies-summary': {
        'align-self': 'flex-start',
        margin: '4px 0 0',
        padding: 0,
        border: 0,
        background: 'none',
        font: 'inherit',
        'font-size': '11.5px',
        'font-variant-numeric': 'tabular-nums',
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 50%, var(--ezco-mde-bg))',
        cursor: 'pointer',
    },
    '.ezco-mde-comment-replies-summary:hover, .ezco-mde-comment-replies-summary:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        'text-decoration': 'underline',
        outline: 'none',
    },
    '.ezco-mde-comment-replies-toggle:hover, .ezco-mde-comment-replies-toggle:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        'text-decoration': 'underline',
        outline: 'none',
    },
    // The reactions given, under the text (React is in the byline).
    // The reactions given, under the text, and React at the row's end:
    // shown on the message pointed at or holding the focus (m5 comments-3:
    // back in this row, from the byline). The row stands whenever one may
    // react, so pointing at a message moves nothing.
    '.ezco-mde-comment-reactions': {
        display: 'flex',
        'flex-wrap': 'wrap',
        'align-items': 'center',
        gap: '4px',
        'min-height': '22px',
        margin: '4px 0 0',
    },
    // With no reaction given, the row is React's alone: as tall as the
    // button, and it hangs into the gap under the message (the gap the
    // next message or the reply field keeps), so the thread stays tight.
    '.ezco-mde-comment-reactions.is-empty': {
        height: '20px',
        'min-height': 0,
        margin: '0 0 -10px',
    },
    '.ezco-mde-comment-reactions > .is-react': {
        height: '20px',
        opacity: 0,
        transition: 'opacity 120ms ease-out, background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-bubble:hover > .ezco-mde-comment-reactions > .is-react, .ezco-mde-comment-bubble:focus-within > .ezco-mde-comment-reactions > .is-react, .ezco-mde-comment-reactions > .is-react:focus-visible': {
        opacity: 1,
    },
    '@media (hover: none) and (pointer: coarse)': {
        '.ezco-mde-comment-reactions > .is-react': {
            opacity: 1,
        },
    },
    '.ezco-mde-comment-action': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        height: '24px',
        font: 'inherit',
        'font-weight': 500,
        padding: '0 9px',
        'box-sizing': 'border-box',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '999px',
        background: 'var(--ezco-mde-surface-field)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-action:hover, .ezco-mde-comment-action:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        outline: 'none',
    },
    '.ezco-mde-comment-action:disabled': {
        cursor: 'default',
        background: 'var(--ezco-mde-surface-field)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-comment-action.is-danger': {
        color: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-comment-action.is-primary': {
        background: 'var(--ezco-mde-accent)',
        color: 'var(--ezco-mde-accent-fg, #fff)',
    },
    '.ezco-mde-comment-action.is-primary:hover, .ezco-mde-comment-action.is-primary:focus-visible': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 85%, var(--ezco-mde-fg))',
        color: 'var(--ezco-mde-accent-fg, #fff)',
    },
    '.ezco-mde-comment-question': {
        color: 'var(--ezco-mde-fg)',
        'margin-right': '4px',
    },
    // A glyph among the chrome's tools.
    '.ezco-mde-comment-tool': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        font: 'inherit',
        padding: 0,
        border: 0,
        'border-radius': '5px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-tool:hover, .ezco-mde-comment-tool:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
        outline: 'none',
    },
    '.ezco-mde-comment-tool > svg': {
        display: 'block',
    },
    // The fold of a reply's answers, as a news site folds threads.
    '.ezco-mde-comment-fold': {
        font: 'inherit',
        'font-size': '11px',
        padding: '0 2px',
        border: 0,
        'border-radius': '3px',
        background: 'none',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
    },
    '.ezco-mde-comment-fold:hover, .ezco-mde-comment-fold:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        outline: 'none',
    },
    '@media (prefers-reduced-motion: reduce)': {
        '.ezco-mde-comment-margin.is-panel .ezco-mde-comment-card': {
            transform: 'none',
        },
        // The side panel's drawer comes without its slide.
        '.ezco-mde-rail.is-peek': {
            animation: 'none',
        },
    },
    // A reaction: a small pill, filled with the accent when it is the reader's.
    '.ezco-mde-comment-reaction': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '4px',
        height: '24px',
        font: 'inherit',
        'font-size': '12px',
        padding: '0 9px',
        'box-sizing': 'border-box',
        'border-radius': '999px',
        border: '1px solid var(--ezco-mde-line-field)',
        background: 'var(--ezco-mde-surface-field)',
        color: 'inherit',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, border-color 120ms ease-out',
    },
    '.ezco-mde-comment-reaction:hover:not(:disabled)': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    '.ezco-mde-comment-reaction:disabled': {
        cursor: 'default',
    },
    '.ezco-mde-comment-reaction[aria-pressed="true"]': {
        'border-color': 'color-mix(in srgb, var(--ezco-mde-accent) 60%, transparent)',
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 14%, transparent)',
    },
    // The rest of the reactions, behind "+n".
    '.ezco-mde-comment-reaction.is-more': {
        'border-style': 'dashed',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-comment-link': {
        font: 'inherit',
        padding: 0,
        border: 0,
        background: 'none',
        color: 'var(--ezco-mde-link-color)',
        cursor: 'pointer',
    },
    '.ezco-mde-comment-link:hover': {
        color: 'var(--ezco-mde-link-color-hover)',
    },
    // What an orphaned comment pointed at, no longer in the note: a warning
    // in the callouts' manner, on the chrome's surface.
    '.ezco-mde-comment-orphan': {
        padding: '6px 10px',
        'border-left': '3px solid var(--ezco-mde-warning)',
        'border-radius': '6px',
        background: 'color-mix(in srgb, var(--ezco-mde-warning) 9%, var(--ezco-mde-surface-raised))',
        'font-size': '12.5px',
    },
    '.ezco-mde-comment-orphan .ezco-mde-comment-link': {
        display: 'block',
        'margin-top': '2px',
    },
    '.ezco-mde-comment-quote': {
        'font-style': 'italic',
    },
    '.ezco-mde-comment-input': {
        position: 'relative',
    },
    '.ezco-mde-comment-card .ezco-mde-comment-input .ezco-mde-body.ezco-mde-comment-text': {
        'min-height': '30px',
        'max-height': '40vh',
        'overflow-y': 'auto',
        padding: '2px 0',
        outline: 'none',
        'overflow-wrap': 'anywhere',
    },
    '.ezco-mde-comment-input .ezco-mde-comment-text > p': {
        margin: 0,
    },
    '.ezco-mde-comment-input .ezco-mde-comment-text > p + p, .ezco-mde-comment-input .ezco-mde-comment-text > ul, .ezco-mde-comment-input .ezco-mde-comment-text > ol': {
        'margin-top': '0.3em',
    },
    '.ezco-mde-comment-input .ezco-mde-comment-text p.is-empty:first-child::before': {
        content: 'attr(data-placeholder)',
        float: 'left',
        height: 0,
        'pointer-events': 'none',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // The composer's one button (comment-composer.ts): an icon on a disc,
    // with no border of any colour. The disc is the ink (the text's colour
    // as its fill, the card's surface as the mark's: black with a white
    // arrow in light, the reverse in dark), not the accent: the accent on
    // a card is the writer's disc, and a second blue disc of its size at
    // the row's other end read as its twin, the row as two buttons (the
    // fix round's 2). So the one action is the strongest neutral thing on
    // the card. With nothing to post it is the same disc in the menus'
    // faint fill, its mark muted: the shape never changes, only its
    // strength when text arrives. Pointed at, the ink at 82%. The
    // keyboard's focus is the chrome's ring, an outline, so no border.
    //
    // The box is 24px, what a pointer needs; the disc drawn is its 20px
    // content box (`background-clip`), the size of the writer's disc.
    // Every state sets `background-color` alone: the shorthand resets the
    // clip, and the disc grew to the whole box while pointed at.
    '.ezco-mde-comment-send': {
        flex: 'none',
        display: 'inline-grid',
        'place-items': 'center',
        'box-sizing': 'border-box',
        width: '24px',
        height: '24px',
        margin: 0,
        padding: '2px',
        border: 0,
        'border-radius': '50%',
        'background-color': 'var(--ezco-mde-fg)',
        'background-clip': 'content-box',
        color: 'var(--ezco-mde-context-menu-bg)',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-send > svg': {
        display: 'block',
    },
    '.ezco-mde-comment-send:hover': {
        'background-color': 'color-mix(in srgb, var(--ezco-mde-fg) 82%, var(--ezco-mde-context-menu-bg))',
    },
    '.ezco-mde-comment-send:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': 0,
    },
    '.ezco-mde-comment-send:disabled': {
        'background-color': 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'default',
    },
    // The button stands over the bottom right corner of what is written
    // (out of the flow, in every composer), so the text's last line keeps
    // clear of it by room at its end: 28px, the button's box and 4px.
    // The room is glued to the last word (a word joiner in an inline box
    // with padding after it: no place to break before the joiner; with
    // the padding before it Firefox broke the line at the box's edge),
    // so where the last line
    // has that much to spare nothing moves, and where it has not, the
    // last word comes down beside the button. An atomic spacer wrapped
    // alone there and left the button a line to itself, which is the
    // stray badge the fix round's 1 is about. No line is shortened but
    // the last, so a comment's text wraps in its edit's field as it did,
    // but for that word. (A last paragraph that is empty has nothing to
    // keep clear, and its line break would put the room on a second
    // line. A last block that is no paragraph, a list or a code block,
    // gets the room under it instead.)
    //
    // How much room is a composer's to say (`--ezco-mde-comment-send-room`):
    // the distance from the text's right edge to the disc's left edge,
    // and 8px or more of air (the second reader: the text ran to 4px from
    // the disc where the writer's disc keeps 8). 28px where the text has
    // padding of its own at its end (a reply's field).
    '.ezco-mde-comment-input .ezco-mde-comment-text > p:last-child::after': {
        content: '"\\2060"',
        'padding-inline-end': 'var(--ezco-mde-comment-send-room, 28px)',
    },
    // The new comment's card: its disc begins 22px from the text's edge.
    '.ezco-mde-comment-message.is-composer .ezco-mde-comment-input': {
        '--ezco-mde-comment-send-room': '32px',
    },
    '.ezco-mde-comment-input .ezco-mde-comment-text > p:last-child:has(> br.ProseMirror-trailingBreak)::after': {
        content: 'none',
    },
    '.ezco-mde-comment-input:has(> .ezco-mde-comment-text > :last-child:not(p))': {
        'padding-bottom': '26px',
    },
    // ── A comment being edited (the fix round's 1, the second reader's 1) ──
    // The text does not move as the edit starts: same place, same lines
    // (but for a last word with no room beside Save). So the box is drawn
    // round the text where it stands: a soft fill (the menus' row fill),
    // the reply field's corner, no hairline, its left and right edges the
    // content column's (its right edge the reply field's, under it). Its
    // room above and below the text is padding paid back by a negative
    // margin, so nothing round it moves either. A bordered field with
    // padding stood 6px out of the column on both sides and dropped the
    // text 5px. Written in, it is the same box: the caret says so.
    '.ezco-mde-comment-message:not(.is-composer) > .ezco-mde-comment-bubble > .ezco-mde-comment-content.is-editing': {
        position: 'relative',
        margin: '-4px 0',
        padding: '4px 0',
        'border-radius': '6px',
        'background-color': 'var(--ezco-mde-context-menu-item-bg-hover)',
        // Save's disc begins 26px from the text's edge (below).
        '--ezco-mde-comment-send-room': '36px',
    },
    '.ezco-mde-comment-card .ezco-mde-comment-message:not(.is-composer) > .ezco-mde-comment-bubble > .ezco-mde-comment-content.is-editing > .ezco-mde-comment-input .ezco-mde-body.ezco-mde-comment-text': {
        'min-height': '24px',
        padding: 0,
    },
    // In a box (a reply's field, an edit's fill) the button's disc is 6px
    // inside the box's outer edge at the right and at the bottom: one
    // inset for both (the fix round's 10), so an edit's disc stands right
    // over the reply's. Its focus ring is drawn on the disc's own edge,
    // so it stands 3px clear of a field's hairline all round (the second
    // reader's 4: with a pixel's gap, ring, gap and hairline crowded).
    '.ezco-mde-comment-reply-field.is-composing > .ezco-mde-comment-send': {
        position: 'absolute',
        right: '3px',
        bottom: '3px',
    },
    // (No hairline here: a pixel more, and on the last line's middle.)
    '.ezco-mde-comment-content.is-editing > .ezco-mde-comment-send': {
        position: 'absolute',
        right: '4px',
        bottom: '4px',
    },
    '.ezco-mde-comment-reply-field.is-composing > .ezco-mde-comment-send:focus-visible, .ezco-mde-comment-content.is-editing > .ezco-mde-comment-send:focus-visible': {
        'outline-offset': '-2px',
    },
    // Written in, a reply field's hairline is stronger and still neutral
    // (the ink at 35%, never the accent): with the blue border gone a
    // focused field was the same as a resting one (the fix round's 7).
    '.ezco-mde-comment-reply-field.is-composing:focus-within': {
        'border-color': 'var(--ezco-mde-line-composing)',
        'box-shadow': 'var(--ezco-mde-ring-composing)',
    },
    // Floating (the default, or a column or panel with no room): over the
    // note, the comment being looked at by its text, pointing at it; the
    // composer for a new comment by the end of its text. Nothing but the
    // bubbles takes clicks.
    '.ezco-mde-comment-margin.is-floating': {
        position: 'absolute',
        top: 0,
        left: '8px',
        right: '8px',
        width: 'auto',
        padding: 0,
        // Over everything in the note, code blocks' pinned toolbars included.
        'z-index': 500,
        'pointer-events': 'none',
    },
    // The card under its range (the study's): one surface for the whole
    // thread, the menus' own, its messages flat on it.
    '.ezco-mde-comment-margin.is-floating .ezco-mde-comment-card': {
        'pointer-events': 'auto',
        left: 'auto',
        right: 0,
        width: 'min(320px, 100%)',
    },
    '.ezco-mde-comment-margin.is-floating .ezco-mde-comment-card, .ezco-mde-comment-over > .ezco-mde-comment-card': {
        background: 'var(--ezco-mde-surface-overlay)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '8px',
        'box-shadow': 'var(--ezco-mde-elevation-overlay)',
    },
    '.ezco-mde-comment-margin.is-floating .ezco-mde-comment-inside, .ezco-mde-comment-over .ezco-mde-comment-inside': {
        padding: '10px 12px 10px',
    },
    // Flat on the card (floating) or on the page (beside the note): a
    // message is its byline and its text, with no box of its own.
    '.ezco-mde-comment-margin .ezco-mde-comment-bubble, .ezco-mde-comment-over .ezco-mde-comment-bubble': {
        border: 0,
        padding: 0,
        background: 'transparent',
        'box-shadow': 'none',
    },
    // Beside the note (the panel), a card whose words are in the frame is
    // at full strength, ink and opaque, as one pointed at or looked at
    // (`is-in-view`, comment-margin.ts's `spy`, turned as the note
    // scrolls); the others rest quiet, grey and faded. Each on the page's
    // own surface, no border.
    '.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card': {
        color: 'var(--ezco-mde-comment-quiet)',
        opacity: 'var(--ezco-mde-comment-quiet-opacity)',
        'border-radius': '8px',
        transition: 'color 180ms ease-out, opacity 180ms ease-out',
    },
    '.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card.is-in-view, .ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card:hover, .ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card.is-active, .ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card:focus-within': {
        color: 'var(--ezco-mde-fg)',
        opacity: 1,
    },
    // The message's text is a read-only editor's body, which sets the
    // note's ink: in a panel card it takes the card's.
    '.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card .ezco-mde-readonly .ezco-mde-body': {
        color: 'inherit',
    },
    // (The looked-at card has no background of its own, m5 comments-3: it
    // stands out by its ink, as the study's does.)
    // A thread looked at, the others recede with the note (the study's
    // spotlight, `.popen.spot .mcard:not(.active)`): in view or not, and
    // pointed at, part way back.
    '.ezco-mde-comment-margin.has-active:not(.is-floating) .ezco-mde-comment-card:not(.is-active)': {
        color: 'var(--ezco-mde-comment-quiet)',
        opacity: 0.45,
    },
    '.ezco-mde-comment-margin.has-active:not(.is-floating) .ezco-mde-comment-card:not(.is-active):hover': {
        opacity: 0.8,
    },
    // A comment's author as a disc of their initials, in their writer's
    // tint (live mode's, by the same hash), before the name.
    '.ezco-mde-comment-avatar': {
        display: 'inline-grid',
        'place-items': 'center',
        width: '20px',
        height: '20px',
        'border-radius': '50%',
        flex: 'none',
        'font-size': '9px',
        'font-weight': 600,
        'letter-spacing': '0.02em',
        color: 'var(--ezco-mde-bg)',
        background: 'color-mix(in srgb, var(--ezco-mde-fg) 45%, var(--ezco-mde-bg))',
    },
    // Under an open thread, the reply field (study 01's): the reader's disc
    // and a field reading "Reply…". Pressed, it stays as it is, where it
    // is, and takes the caret (m5 comments-3): what is typed is written in
    // the field, which grows with it, and Reply (the composer's icon
    // button) stands inside the field at its bottom right (mission 10,
    // item 2: a reply of one line leaves the field one line tall). No
    // Cancel: Escape puts it away. A grid, so the disc keeps its place by
    // the field's first line whatever grows under it. The field is 32px
    // (30px inside its hairline): the 20px button, a pixel of gap, its
    // 2px focus ring and 2px clear of the hairline, above and below.
    // "Reply…" is set in the face and size a reply is typed in (the
    // note's, at 14px): in the chrome's face the field changed face at
    // the first keystroke (the fix round's 4).
    '.ezco-mde-comment-reply': {
        display: 'grid',
        'grid-template-columns': '20px minmax(0, 1fr)',
        'column-gap': '8px',
        'row-gap': '6px',
        'align-items': 'start',
        'margin-top': '10px',
    },
    '.ezco-mde-comment-reply > .ezco-mde-comment-avatar': {
        'margin-top': '6px',
    },
    '.ezco-mde-comment-reply > .ezco-mde-comment-reply-field': {
        'grid-column': 2,
        'box-sizing': 'border-box',
        'min-width': 0,
        'min-height': '32px',
        margin: 0,
        padding: '0 9px',
        'text-align': 'left',
        font: 'inherit',
        'font-family': 'var(--ezco-mde-font)',
        'font-size': '14px',
        'line-height': '30px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        background: 'var(--ezco-mde-surface-field)',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '6px',
        cursor: 'text',
        transition: 'border-color 120ms ease-out',
    },
    // Pointed at, the resting field's hairline darkens (it is a button:
    // this says it can be pressed); holding the keyboard's focus it takes
    // the chrome's ring, as any button. Written in, it keeps its plain
    // hairline: no coloured border (mission 10, item 2), the caret shows
    // where the writing is.
    '.ezco-mde-comment-reply > button.ezco-mde-comment-reply-field:hover': {
        'border-color': 'var(--ezco-mde-line-field-hover)',
    },
    '.ezco-mde-comment-reply > button.ezco-mde-comment-reply-field:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '1px',
    },
    // Written in: the composer is the field's text, its placeholder the
    // field's "Reply…" in the same type and place; what is typed wraps at
    // the text's own line (21px), padded to the field's 30px while it is
    // one line. The button is over the field's bottom right corner
    // ("In a field", above).
    '.ezco-mde-comment-reply-field.is-composing': {
        position: 'relative',
        display: 'block',
        padding: 0,
        color: 'var(--ezco-mde-fg)',
        '--ezco-mde-text-base': '14px',
    },
    // The field is the composer's frame: no hairline or ring of its own.
    '.ezco-mde-comment-reply-field .ezco-mde-comment-input, .ezco-mde-comment-reply-field .ezco-mde-comment-input:focus-within': {
        border: 0,
        'border-radius': 0,
        background: 'transparent',
        'box-shadow': 'none',
        outline: 'none',
        padding: 0,
    },
    '.ezco-mde-comment-card .ezco-mde-comment-reply-field .ezco-mde-comment-input .ezco-mde-body.ezco-mde-comment-text': {
        'box-sizing': 'border-box',
        'min-height': '30px',
        'max-height': '30vh',
        padding: '4.5px 5px 4.5px 9px',
        'line-height': '21px',
    },
    '.ezco-mde-comment-reply-field .ezco-mde-comment-input .ezco-mde-comment-text p.is-empty:first-child::before': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // A reply to a reply: the same field, in that reply's own thread.
    '.ezco-mde-comment-thread > .ezco-mde-comment-reply.is-nested': {
        'margin-top': '8px',
    },
    // A message's tools at its byline's end (Reply for a reply, the
    // menu): quiet until the message is pointed at or holds the focus, or
    // one of them has its menu open; always there without a pointer.
    '.ezco-mde-comment-tools': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '1px',
        'margin-left': 'auto',
        opacity: 0,
        transition: 'opacity 120ms ease-out',
    },
    '.ezco-mde-comment-tools > .ezco-mde-comment-menu-button': {
        'margin-left': 0,
    },
    '.ezco-mde-comment-bubble:hover > .ezco-mde-comment-head > .ezco-mde-comment-tools, .ezco-mde-comment-bubble:focus-within > .ezco-mde-comment-head > .ezco-mde-comment-tools, .ezco-mde-comment-tools:has([aria-expanded="true"])': {
        opacity: 1,
    },
    '@media (hover: none)': {
        '.ezco-mde-comment-tools': {
            opacity: 1,
        },
        // The file tree's "+" (host review H10).
        '.ezco-mde-files-add': {
            opacity: 1,
            'pointer-events': 'auto',
        },
    },
    '.ezco-mde-comment-tool-button': {
        width: '22px',
        height: '22px',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        padding: 0,
        border: 0,
        'border-radius': '5px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out, color 120ms ease-out',
    },
    '.ezco-mde-comment-tool-button:hover, .ezco-mde-comment-tool-button:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-fg)',
        outline: 'none',
    },
    '.ezco-mde-comment-tool-button > svg': {
        display: 'block',
    },
    // The unread dot on a card's first avatar (comment-gutter.ts's unread).
    '.ezco-mde-comment-card.is-unread .ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-avatar': {
        'box-shadow': '0 0 0 2px var(--ezco-mde-context-menu-bg), 0 0 0 3.5px var(--ezco-mde-comment-unread)',
    },
    // The composer for a new comment: over the note, by the end of the text
    // it is about, whatever the layout (a panel beside the note shows the
    // comments, never the composer). Nothing but the bubble takes clicks.
    '.ezco-mde-comment-over': {
        position: 'absolute',
        top: 0,
        left: '8px',
        right: '8px',
        'z-index': 500,
        'pointer-events': 'none',
    },
    '.ezco-mde-comment-over[hidden]': {
        display: 'none !important',
    },
    '.ezco-mde-comment-over > .ezco-mde-comment-card': {
        'pointer-events': 'auto',
        left: 'auto',
        right: 0,
        width: 'min(340px, 100%)',
    },
    // A panel: the list beside the note, scrolling on its own within the
    // note's frame, the cards in the note's order.
    '.ezco-mde-comment-margin.is-panel': {
        position: 'sticky',
        top: 0,
        'align-self': 'flex-start',
        display: 'flex',
        'flex-direction': 'column',
        'max-height': 'var(--ezco-mde-comment-frame, 100vh)',
        'padding-bottom': 0,
    },
    '.ezco-mde-comment-margin.is-panel > .ezco-mde-comment-list': {
        flex: '1 1 auto',
        'min-height': 0,
        'overflow-y': 'auto',
        'overflow-x': 'hidden',
        'scrollbar-width': 'thin',
        'padding-bottom': '12px',
    },
    '.ezco-mde-comment-margin.is-panel .ezco-mde-comment-card': {
        position: 'static',
        'margin-bottom': '4px',
    },
    '.ezco-mde-comment-margin.is-panel .ezco-mde-comment-inside': {
        overflow: 'visible',
        'max-height': 'none',
    },
    // ─────────────────────────────────────────────────────────────
    // The history panel (extensions/history-panel.ts): the note's
    // timeline beside it, in the comments panel's place and idiom (quiet
    // bubbles in the chrome's type, no head), one of the two at a time.
    // Its rules are its own (not the comment bubble's), so the comments'
    // restyle does not move it.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-history': {
        flex: 'none',
        'min-width': 0,
        position: 'relative',
    },
    '.ezco-mde-history[hidden]': {
        display: 'none !important',
    },
    '.ezco-mde-history-panel': {
        position: 'sticky',
        top: 0,
        display: 'flex',
        'flex-direction': 'column',
        'box-sizing': 'border-box',
        padding: '0 12px 0 8px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.5,
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-history-list': {
        flex: '1 1 auto',
        'min-height': 0,
        'overflow-y': 'auto',
        'overflow-x': 'hidden',
        'scrollbar-width': 'thin',
        padding: '4px 8px 12px',
        outline: 'none',
    },
    '.ezco-mde-history-entry': {
        'margin-bottom': '4px',
        outline: 'none',
        cursor: 'pointer',
    },
    '.ezco-mde-history-bubble': {
        'box-sizing': 'border-box',
        width: '100%',
        padding: '7px 10px 6px',
        'border-radius': '8px',
        border: '1px solid var(--ezco-mde-line-card)',
        background: 'var(--ezco-mde-surface-raised)',
        'box-shadow': 'var(--ezco-mde-elevation-card)',
        'overflow-wrap': 'anywhere',
        transition: 'border-color 120ms ease-out',
    },
    // The entry moved to (the focus, or the last one) takes the accent's
    // hairline; the one shown in place of the note a stronger one.
    // (In `none`, where no card is outlined: a faint tint of the accent
    // for the entry moved to, a stronger one with the 2px bar for the one
    // shown, as a panel's current row is marked.)
    '.ezco-mde-history-entry.is-selected > .ezco-mde-history-bubble': {
        'border-color': 'var(--ezco-mde-line-selected)',
        background: 'var(--ezco-mde-surface-selected)',
    },
    '.ezco-mde-history-entry.is-shown > .ezco-mde-history-bubble': {
        'border-color': 'var(--ezco-mde-line-shown)',
        background: 'var(--ezco-mde-surface-shown)',
        'box-shadow': 'var(--ezco-mde-mark-shown)',
    },
    '.ezco-mde-history-entry:focus-visible > .ezco-mde-history-bubble': {
        'border-color': 'color-mix(in srgb, var(--ezco-mde-accent) 70%, transparent)',
    },
    '.ezco-mde-history-byline': {
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
        'min-width': 0,
    },
    '.ezco-mde-history-avatar': {
        display: 'inline-grid',
        'place-items': 'center',
        width: '20px',
        height: '20px',
        'border-radius': '50%',
        flex: 'none',
        'font-size': '9px',
        'font-weight': 600,
        'letter-spacing': '0.02em',
        color: 'var(--ezco-mde-bg)',
        background: 'color-mix(in srgb, var(--ezco-mde-fg) 45%, var(--ezco-mde-bg))',
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-history-avatar[data-author-hue="${k}"]`,
        { background: `var(--ezco-mde-author-${k})` },
    ])),
    '.ezco-mde-history-name': {
        'font-weight': 600,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'white-space': 'nowrap',
    },
    '.ezco-mde-history-time': {
        'margin-left': 'auto',
        flex: 'none',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-history-what': {
        'margin-top': '2px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-history-quote': {
        'margin-top': '2px',
        'font-family': 'var(--ezco-mde-font)',
        'font-size': '14px',
        'line-height': 1.4,
        display: '-webkit-box',
        '-webkit-line-clamp': '2',
        '-webkit-box-orient': 'vertical',
        overflow: 'hidden',
    },
    '.ezco-mde-history-quote:empty': {
        display: 'none',
    },
    '.ezco-mde-history-entry.is-selected .ezco-mde-history-what, .ezco-mde-history-entry.is-shown .ezco-mde-history-what': {
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-history-acts': {
        display: 'flex',
        'flex-wrap': 'wrap',
        gap: '6px',
        'margin-top': '8px',
        cursor: 'default',
    },
    '.ezco-mde-history-button': {
        display: 'inline-flex',
        'align-items': 'center',
        font: 'inherit',
        'font-size': '12.5px',
        'font-weight': 500,
        'line-height': 1.2,
        padding: '5px 10px',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '5px',
        background: 'var(--ezco-mde-surface-field-clear)',
        color: 'inherit',
        'white-space': 'nowrap',
        cursor: 'pointer',
        transition: 'background-color 120ms ease-out',
    },
    '.ezco-mde-history-button:hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    '.ezco-mde-history-button:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '1px',
    },
    '.ezco-mde-history-note': {
        'flex-basis': '100%',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-history-said, .ezco-mde-history-empty': {
        padding: '2px 2px 8px',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // An entry shown: the note put aside (never re-made: its view is only
    // hidden) and a read-only copy of it as it was in its place, the
    // entry's change drawn as suggestions are (`.ezco-mde-suggestion-*`).
    '.ezco-mde-body-host.is-history-shown > .ezco-mde-body': {
        display: 'none !important',
    },
    '.ezco-mde-body-host.is-history-shown > .ezco-mde-code-host': {
        display: 'none !important',
    },
    // A file shown as code: its entry as text, in the code's face.
    '.ezco-mde-history-code': {
        margin: '8px 4px',
        'font-family': 'var(--cm-font-family)',
        'font-size': '14px',
        'line-height': 1.5,
        'white-space': 'pre-wrap',
        'overflow-wrap': 'anywhere',
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-history-preview-head': {
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        padding: '6px 4px 0',
    },
    // ─────────────────────────────────────────────────────────────
    // File tree (extensions/file-tree.ts), m8 C5: one of the chrome's
    // lists. Its rows are a menu's rows (the `--ezco-mde-row-*` tokens:
    // padding, corner, the list's inset) in the chrome's type at 13px; a
    // folder has one disclosure chevron, turned when open, and each level
    // steps in by a fixed 16px; files carry their Nerd Font icon in its
    // colour (`getFileIcon`), folders a muted folder. Hover is the menus'
    // hover tint, the focused row adds the accent's inset ring, and the
    // open file is filled with the accent as the outline marks the current
    // heading. A long name ends in an ellipsis and never widens the panel.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-files': {
        'box-sizing': 'border-box',
        width: 'var(--ezco-mde-rail-width)',
        // Stays in view as the note scrolls (harmless where the parent is not
        // a scroller), like the outline.
        position: 'sticky',
        top: 0,
        'align-self': 'flex-start',
        'max-height': '100vh',
        'overflow-y': 'auto',
        'overflow-x': 'hidden',
        // The list's inset above and below; at the sides the outline's
        // (the two share the rail: their rows' fills start and end at one
        // place).
        padding: 'var(--ezco-mde-row-inset) 0 var(--ezco-mde-row-inset) 0.7rem',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        // A whole number of pixels (mission 11, A6): at 1.3 the line was
        // 16.9px, Chromium floored the 0.95px of half-leading to nothing,
        // and every name stood a pixel over its row's middle.
        'line-height': '17px',
        color: 'var(--ezco-mde-fg)',
    },
    // Under the outline when both show: a hairline between the two lists
    // (critique C+D 8: the outline's current row and the tree's open file,
    // both filled, read as one list once the heads went).
    // (Drawn as the rule under a tab list is, not as a border across the
    // panel: inset as the rows are, 8px under the outline's last row and
    // 8px over the tree's first. Mission 11, A fix 6. Under an outline
    // that lists a heading: one with none is not marked empty until its
    // first draw, and a second rule stood right under the tab list's.)
    '.ezco-mde-rail > .ezco-mde-sidebar:has(.ezco-mde-sidebar-link) ~ .ezco-mde-files:not([hidden])': {
        'padding-top': '8px',
        // (Where the hairline is not drawn, room parts the two lists:
        // with it they stand more than a row apart.)
        'margin-top': 'var(--ezco-mde-gap-section)',
    },
    '.ezco-mde-rail > .ezco-mde-sidebar:has(.ezco-mde-sidebar-link) ~ .ezco-mde-files:not([hidden])::before': {
        content: '""',
        position: 'absolute',
        top: 0,
        // The tree's rows' own insets (its padding at the start, none at
        // the end; 8px at both in a panel that lists the tabs, below).
        left: '0.7rem',
        right: 0,
        height: '1px',
        background: 'var(--ezco-mde-line-section)',
    },
    '.ezco-mde-rail:has(> .ezco-mde-side-tabs) > .ezco-mde-sidebar:has(.ezco-mde-sidebar-link) ~ .ezco-mde-files:not([hidden])::before': {
        left: '8px',
        right: '8px',
    },
    // The vault's own actions (host review H10): a quiet "+" at the panel's
    // top right, the chrome's icon button, shown while the panel is pointed
    // at or holds the focus, always on a touch screen. Nothing at rest.
    '.ezco-mde-files-add': {
        position: 'absolute',
        top: 'var(--ezco-mde-row-inset)',
        // Left of the rail's fold chevron (22px, 6px in), which stands at
        // the rail's top right when the tree is first in it.
        right: '32px',
        'z-index': 1,
        width: '24px',
        height: '24px',
        margin: 0,
        padding: 0,
        border: 'none',
        'border-radius': 'var(--ezco-mde-row-radius)',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        font: 'inherit',
        'font-size': '16px',
        'line-height': 1,
        cursor: 'pointer',
        opacity: 0,
        'pointer-events': 'none',
        transition: 'opacity 120ms ease, background-color 120ms ease',
    },
    '.ezco-mde-files:hover > .ezco-mde-files-add, .ezco-mde-files:focus-within > .ezco-mde-files-add': {
        opacity: 1,
        'pointer-events': 'auto',
    },
    '.ezco-mde-files-add:hover, .ezco-mde-files-add:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        outline: 'none',
    },
    // (On a touch screen it shows always: with the comments' tools, in the
    // one `@media (hover: none)` rule above: a second key of that name
    // would replace the first in this object.)
    // The first row keeps clear of it.
    '.ezco-mde-files-list > :first-child': {
        'padding-right': 'calc(var(--ezco-mde-row-pad-x) + 52px)',
    },
    '.ezco-mde-files-list[hidden], .ezco-mde-files-status[hidden]': {
        display: 'none',
    },
    '.ezco-mde-files-list': {
        'list-style': 'none',
        margin: 0,
        padding: 0,
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
        'min-width': 0,
    },
    '.ezco-mde-files-item': {
        '--ezco-mde-files-step': '16px',
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
        'min-width': 0,
        padding: 'var(--ezco-mde-row-pad-y) var(--ezco-mde-row-pad-x)',
        'padding-inline-start': 'calc(var(--ezco-mde-row-pad-x) + var(--depth, 0) * var(--ezco-mde-files-step))',
        'border-radius': 'var(--ezco-mde-row-radius)',
        cursor: 'pointer',
        'white-space': 'nowrap',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        outline: 'none',
        'user-select': 'none',
    },
    '.ezco-mde-files-item:hover': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    '.ezco-mde-files-item:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        'box-shadow': 'inset 0 0 0 1.5px var(--ezco-mde-accent)',
    },
    // The open file: the accent's solid fill; in `none` the pale tint
    // with the 2px bar, as every list's current item is there (the solid
    // accent is the keyboard's cursor in a menu, and nothing else).
    '.ezco-mde-files-item.is-current': {
        color: 'var(--ezco-mde-files-current-fg)',
        background: 'var(--ezco-mde-files-current-bg)',
        'box-shadow': 'var(--ezco-mde-files-current-mark)',
    },
    // The keyboard's ring on the open file: inside the fill in the fill's
    // own ink (a white line on blue: the loudest line of a dark panel,
    // and no line at all on a light one); in `none` the accent's, outside
    // the row with a gap, the same in both themes.
    '.ezco-mde-files-item.is-current:focus-visible': {
        'box-shadow': 'var(--ezco-mde-files-current-ring)',
    },
    '.ezco-mde-files-item.is-confirming, .ezco-mde-files-item.is-confirming:hover': {
        color: 'var(--ezco-mde-danger)',
    },
    // The disclosure column: a chevron on a folder, empty on a file, so
    // every name at a level starts at one place.
    '.ezco-mde-files-disclosure': {
        flex: 'none',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '12px',
        height: '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        transition: 'transform 120ms ease',
    },
    '.ezco-mde-files-disclosure > svg': {
        display: 'block',
        width: '12px',
        height: '12px',
    },
    '.ezco-mde-files-item[aria-expanded="true"] > .ezco-mde-files-disclosure': {
        transform: 'rotate(90deg)',
    },
    '.ezco-mde-files-icon': {
        flex: 'none',
        width: '16px',
        'text-align': 'center',
        'font-family': 'var(--cm-icon-font-family)',
        'font-size': '15px',
        'line-height': 1,
        color: 'var(--ezco-mde-files-icon-color, var(--ezco-mde-context-menu-item-color-muted))',
    },
    '.ezco-mde-files-item.is-current > .ezco-mde-files-icon, .ezco-mde-files-item.is-current > .ezco-mde-files-disclosure': {
        color: 'var(--ezco-mde-files-current-fg)',
    },
    '.ezco-mde-files-name': {
        flex: '1 1 auto',
        'min-width': 0,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    // Renaming in place: the field in the name's place, the row's height kept.
    '.ezco-mde-files-rename': {
        flex: '1 1 auto',
        'min-width': 0,
        'box-sizing': 'border-box',
        height: '1.3em',
        margin: 0,
        font: 'inherit',
        'line-height': 1.3,
        padding: '0 3px',
        border: '1px solid var(--ezco-mde-accent)',
        'border-radius': '3px',
        background: 'var(--ezco-mde-bg)',
        color: 'var(--ezco-mde-fg)',
        outline: 'none',
    },
    // An empty vault: one quiet line, as a row.
    '.ezco-mde-files-empty, .ezco-mde-files-status': {
        padding: 'var(--ezco-mde-row-pad-y) var(--ezco-mde-row-pad-x)',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-files-status': {
        'font-size': '12px',
        'white-space': 'normal',
        'overflow-wrap': 'anywhere',
    },
    '.ezco-mde-files-status:empty': {
        display: 'none',
    },
    // ─────────────────────────────────────────────────────────────
    // Tabs in the side panel (workspace/side-tabs.ts, m10 item 4): a
    // pane's tabs as a list, the first section of its rail, with
    // `layout.tabs: side`. Of the file tree's family: the chrome's face at
    // 13px, the `--ezco-mde-row-*` corner and side padding, the menus'
    // hover tint, the accent's inset ring for the keyboard's focus, and
    // the shown tab filled as the tree fills the open file. A row is 28px
    // (a tab is pressed more often than a file: a fixed, even target), its
    // icon in a 16px column, and at its end one 16px slot that holds the
    // dirty dot or the ×, never both.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-side-tabs': {
        'box-sizing': 'border-box',
        width: 'var(--ezco-mde-rail-width)',
        display: 'flex',
        'flex-direction': 'column',
        // It keeps its place at the rail's top while a long outline or
        // tree scrolls under it: the tabs are always at hand.
        position: 'sticky',
        top: 0,
        'z-index': 2,
        background: 'var(--ezco-mde-surface-sunken)',
        // At most 40% of the panel, so the outline and the files keep
        // their room, but never under five rows and a half and "New tab"
        // where the panel has that much. The half is on purpose: capped
        // on a row's edge the list gave no sign that it goes on (the fix
        // round's 6); a row cut and fading does.
        'max-height': 'max(calc(var(--ezco-mde-rail-height, 100vh) * 0.4), min(var(--ezco-mde-rail-height, 100vh), 198px))',
        // 8px on both sides (the fix round's 4: the rows stood 11px in at
        // the left and ran to the panel's edge at the right).
        padding: 'var(--ezco-mde-row-inset) 8px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.3,
        color: 'var(--ezco-mde-fg)',
        'user-select': 'none',
        // Drawn while the tab before is being hidden and the tab shown is
        // not mounted yet (a tab just made: workspace.ts moves the list to
        // its rail a tick later), so the list never blinks at a switch.
        visibility: 'visible',
    },
    // A hairline under it when the outline or the files follow, inset as
    // the rows are on both sides (a border ran from the window's edge and
    // stopped where the panel did). The section's last item, so it stays
    // under "New tab" while the rows scroll.
    //
    // The panel's rules are one rule (mission 11, A fix 6): this one and
    // the one over the files (`.ezco-mde-files::before`, above), each a
    // hairline of the sections' token, inset as the rows, 8px over it and
    // 8px under. And only where something follows: an outline with a
    // heading in it, the files, the links. (It asked only that a sibling
    // not be hidden, and hung over nothing under a note with no heading:
    // an outline is not marked empty before its first draw.)
    [`.ezco-mde-side-tabs:has(${AFTER_THE_TABS})::after`]: {
        content: '""',
        flex: 'none',
        height: '1px',
        'margin-top': '8px',
        'margin-bottom': 'var(--ezco-mde-gap-section)',
        background: 'var(--ezco-mde-line-section)',
    },
    [`.ezco-mde-side-tabs:has(${AFTER_THE_TABS})`]: {
        'padding-bottom': 0,
    },
    // The files right under the list (no outline between): the same 8px.
    '.ezco-mde-rail > .ezco-mde-side-tabs ~ .ezco-mde-files:not([hidden])': {
        'padding-top': '8px',
    },
    // ── The panel while it lists the tabs (the fix round's 4 and 1) ──
    // A real column: a hairline down its inner edge for the whole height
    // of the pane's body (as the narrow pane's drawer has), and its other
    // sections inset as the list is, 8px on both sides. No tint.
    // (The hairline is inside the panel's width, its sections a pixel
    // narrower: a pixel added to the row moved the note half of one.)
    '.ezco-mde-workspace .ezco-mde-pane.is-side-tabs .ezco-mde-content > .ezco-mde-rail': {
        width: 'var(--ezco-mde-rail-width)',
        height: 'var(--ezco-mde-rail-height, 100vh)',
        'border-inline-end': '1px solid var(--ezco-mde-line-section)',
        // The column's own surface: the bars' (the note's ground in
        // `lines`, as the body under it is; a step under it in `none`,
        // where the bar and this column are one shell round the note).
        background: 'var(--ezco-mde-surface-sunken)',
    },
    '.ezco-mde-workspace .ezco-mde-pane.is-side-tabs .ezco-mde-content > .ezco-mde-rail > *': {
        width: 'auto',
    },
    // (By the rail that holds the list, so the narrow pane's drawer has
    // the same insets.)
    '.ezco-mde-rail:has(> .ezco-mde-side-tabs) > .ezco-mde-sidebar, .ezco-mde-rail:has(> .ezco-mde-side-tabs) > .ezco-mde-files': {
        'padding-inline': '8px',
    },
    // Two things in one column said "selected" in one voice: the shown
    // tab and the outline's current heading, both the accent's solid fill
    // (the operator, m117: "the tab the stronger, the outline's a quieter
    // mark"). Under the list the heading is a faint tint of the accent
    // with a 2px bar of it at its start, its words in the ink. Only in a
    // rail that holds the list: with the tabs in the bar the outline is
    // as it was.
    '.ezco-mde-rail:has(> .ezco-mde-side-tabs) .ezco-mde-sidebar-link.is-active': {
        color: 'var(--ezco-mde-fg)',
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent)',
        'box-shadow': 'inset 2px 0 0 var(--ezco-mde-accent)',
    },
    '.ezco-mde-rail:has(> .ezco-mde-side-tabs) .ezco-mde-sidebar-link.is-active code': {
        background: 'var(--ezco-mde-code-bg, rgba(127, 127, 127, 0.16))',
        color: 'inherit',
    },
    // The tree's open file the same (`none` has its own, the same tint
    // with a ring told from it).
    [`:root:not([${BORDERS_ATTRIBUTE}="none"]) .ezco-mde-rail:has(> .ezco-mde-side-tabs) > .ezco-mde-files`]: {
        '--ezco-mde-files-current-bg': 'color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent)',
        '--ezco-mde-files-current-fg': 'var(--ezco-mde-fg)',
        '--ezco-mde-files-current-mark': 'inset 2px 0 0 var(--ezco-mde-accent)',
        '--ezco-mde-files-current-ring': 'inset 0 0 0 1.5px var(--ezco-mde-accent)',
    },
    // In the narrow pane's drawer: the drawer's width and surface.
    '.ezco-mde-rail.is-peek > .ezco-mde-side-tabs': {
        width: 'auto',
        'min-width': 0,
        background: 'var(--ezco-mde-surface-drawer)',
    },
    // What scrolls: the rows alone ("New tab" stays under them).
    '.ezco-mde-side-tabs-list': {
        position: 'relative',
        flex: '0 1 auto',
        'min-height': 0,
        'overflow-x': 'hidden',
        'overflow-y': 'auto',
        'overscroll-behavior': 'contain',
        // A thin thumb while the pointer is over the list (the fix
        // round's 6: nothing said the list scrolls), none at rest.
        'scrollbar-width': 'thin',
        'scrollbar-color': 'transparent transparent',
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
    },
    '.ezco-mde-side-tabs-list:hover, .ezco-mde-side-tabs-list:focus-within': {
        'scrollbar-color': 'color-mix(in srgb, var(--ezco-mde-fg) 28%, transparent) transparent',
    },
    // An end with rows past it fades (side-tabs.ts marks it), as the
    // strip's ends do.
    '.ezco-mde-side-tabs-list.has-more-above': {
        'mask-image': 'linear-gradient(to bottom, transparent, currentColor 16px)',
    },
    '.ezco-mde-side-tabs-list.has-more-below': {
        'mask-image': 'linear-gradient(to top, transparent, currentColor 16px)',
    },
    '.ezco-mde-side-tabs-list.has-more-above.has-more-below': {
        'mask-image': 'linear-gradient(to bottom, transparent, currentColor 16px, currentColor calc(100% - 16px), transparent)',
    },
    '.ezco-mde-side-tabs-row, .ezco-mde-side-tabs-new': {
        'box-sizing': 'border-box',
        flex: 'none',
        height: '28px',
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
        'min-width': 0,
        padding: '0 var(--ezco-mde-row-pad-x)',
        // (A whole number of pixels to a line, as the file tree's rows:
        // the name stood a pixel over the row's middle. Mission 11, A6.)
        'line-height': '17px',
        'border-radius': 'var(--ezco-mde-row-radius)',
        // A name: the ink at 82% (the muted ink was 4.0:1 on the page,
        // and the same grey as the folder after it: the fix round's 2).
        color: 'color-mix(in srgb, var(--ezco-mde-fg) 82%, transparent)',
        'white-space': 'nowrap',
        cursor: 'pointer',
        outline: 'none',
    },
    // "New tab" is a button: the row's box, nothing of a button's own
    // (its focus ring is the rows', below: the browser's own outline was
    // left on it, a heavier ring a pixel outside the row). An action,
    // not a name: the muted ink.
    '.ezco-mde-side-tabs > .ezco-mde-side-tabs-new': {
        width: '100%',
        margin: '1px 0 0',
        border: 0,
        background: 'transparent',
        font: 'inherit',
        // (After `font`, which takes the list's line with it.)
        'line-height': '17px',
        'text-align': 'start',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-side-tabs > .ezco-mde-side-tabs-new:focus, .ezco-mde-side-tabs > .ezco-mde-side-tabs-new:focus-visible': {
        outline: 'none',
    },
    '.ezco-mde-side-tabs-row:hover, .ezco-mde-side-tabs-new:hover': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    '.ezco-mde-side-tabs-row:focus-visible, .ezco-mde-side-tabs-new:focus-visible': {
        color: 'var(--ezco-mde-fg)',
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        'box-shadow': 'inset 0 0 0 1.5px var(--ezco-mde-accent)',
    },
    // The shown tab: the panel's one strong mark, the accent's solid fill
    // with its name in the accent's own foreground. At the others' weight
    // (mission 11, A5: "Nothing else in the application has bold text
    // when selected"; mission 10's fix round had it at 600).
    // (In `none` a tab is a lifted pill of the note's own surface, here
    // as in the bar: its name in the ink, a soft shadow under it, the
    // bar's tabs' corner. No second blue language beside the lists'.)
    '.ezco-mde-side-tabs-row[aria-selected="true"]': {
        color: 'var(--ezco-mde-side-tab-shown-fg)',
        background: 'var(--ezco-mde-side-tab-shown-bg)',
        'box-shadow': 'var(--ezco-mde-side-tab-shown-lift)',
        'border-radius': 'var(--ezco-mde-side-tab-shown-radius)',
    },
    '.ezco-mde-side-tabs-row[aria-selected="true"]:focus-visible': {
        'box-shadow': 'inset 0 0 0 1.5px var(--ezco-mde-accent), inset 0 0 0 3px var(--ezco-mde-accent-fg)',
    },
    // The icon column: the file's glyph in its colour (the icon font), or
    // a drawn mark ("New tab"'s plus, a tab that is no file).
    '.ezco-mde-side-tabs-icon': {
        flex: 'none',
        width: '16px',
        height: '16px',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        'font-family': 'var(--cm-icon-font-family)',
        'font-size': '15px',
        'font-weight': 400,
        'line-height': 1,
        // The row's ink, muted (the fill's foreground on the shown row):
        // five files of one kind were a stripe of one blue that said
        // nothing (the fix round's 8). The strip keeps its colours.
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-side-tabs-icon > svg, .ezco-mde-side-tabs-end svg': {
        display: 'block',
        width: '16px',
        height: '16px',
    },
    '.ezco-mde-side-tabs-row[aria-selected="true"] > .ezco-mde-side-tabs-icon': {
        color: 'var(--ezco-mde-side-tab-shown-fg)',
    },
    '.ezco-mde-side-tabs-new > .ezco-mde-side-tabs-icon': {
        color: 'inherit',
    },
    // The name never wraps and never widens the panel: an ellipsis.
    '.ezco-mde-side-tabs-name': {
        flex: '0 1 auto',
        'min-width': 0,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    // The folder of a name two tabs share, after it and quieter; it gives
    // way before the name does.
    '.ezco-mde-side-tabs-folder': {
        flex: '0 1000 auto',
        'min-width': 0,
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-side-tabs-folder[hidden]': {
        display: 'none',
    },
    '.ezco-mde-side-tabs-row[aria-selected="true"] > .ezco-mde-side-tabs-folder': {
        color: 'color-mix(in srgb, var(--ezco-mde-side-tab-shown-fg) 72%, transparent)',
    },
    // The slot at the row's end: the dot (unsaved edits) and the ×, one
    // in the other's place. The × shows on the row pointed at, focused or
    // shown; a shown tab with unsaved edits keeps its dot until pointed
    // at, or the tab being written in would never show one.
    '.ezco-mde-side-tabs-end': {
        flex: 'none',
        'margin-inline-start': 'auto',
        width: '16px',
        height: '16px',
        display: 'grid',
        'place-items': 'center',
    },
    '.ezco-mde-side-tabs-dot, .ezco-mde-side-tabs-close': {
        'grid-area': '1 / 1',
        display: 'none',
        'place-items': 'center',
    },
    // (A 20px target around the 16px mark, over the slot's edges.)
    '.ezco-mde-side-tabs-close': {
        width: '20px',
        height: '20px',
        margin: '-2px',
        'border-radius': 'var(--ezco-mde-row-radius)',
        transition: 'background-color 120ms ease-out',
    },
    '.ezco-mde-side-tabs-close:hover': {
        background: 'color-mix(in srgb, currentColor 16%, transparent)',
    },
    '.ezco-mde-side-tabs-row.is-dirty .ezco-mde-side-tabs-dot': {
        display: 'grid',
    },
    '.ezco-mde-side-tabs-row:hover .ezco-mde-side-tabs-close, .ezco-mde-side-tabs-row:focus-visible .ezco-mde-side-tabs-close, .ezco-mde-side-tabs-row[aria-selected="true"]:not(.is-dirty) .ezco-mde-side-tabs-close': {
        display: 'grid',
    },
    '.ezco-mde-side-tabs-row.is-dirty:hover .ezco-mde-side-tabs-dot, .ezco-mde-side-tabs-row.is-dirty:focus-visible .ezco-mde-side-tabs-dot': {
        display: 'none',
    },
    // A row being dragged to another place: itself faded, a 2px line of
    // the accent in the gap it will land in; nothing else answers the
    // pointer meanwhile.
    '.ezco-mde-side-tabs-row.is-dragging': {
        opacity: 0.5,
    },
    '.ezco-mde-side-tabs.is-reordering': {
        cursor: 'grabbing',
    },
    '.ezco-mde-side-tabs.is-reordering > *': {
        'pointer-events': 'none',
    },
    '.ezco-mde-side-tabs-line': {
        position: 'absolute',
        'inset-inline': '0',
        height: '2px',
        'border-radius': '1px',
        background: 'var(--ezco-mde-accent)',
        'pointer-events': 'none',
    },
    '.ezco-mde-side-tabs-line[hidden]': {
        display: 'none',
    },
    // ─────────────────────────────────────────────────────────────
    // Links panel (extensions/links-panel.ts): what links to the open note,
    // and its links to notes not written yet. By default a footer under the
    // note, its text flush with the note's and each row's hover fill hanging
    // into the margins; hosts may mount it in a column. Same type and
    // palette as the outline.
    // ─────────────────────────────────────────────────────────────
    '.ezco-mde-links': {
        'box-sizing': 'border-box',
        'margin-top': '2.5rem',
        'padding-top': '0.75rem',
        'border-top': '1px solid var(--ezco-mde-line-section)',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.4,
        color: 'var(--ezco-mde-fg)',
    },
    '.ezco-mde-links.ezco-mde-links--empty': {
        display: 'none',
    },
    // No heading over either list (m8 C4): the links to notes not written
    // yet stand under a hairline of their own.
    '.ezco-mde-links-dangling': {
        'padding-top': '0.5rem',
        'border-top': '1px solid var(--ezco-mde-line-section)',
    },
    '.ezco-mde-links-dangling[hidden]': {
        display: 'none',
    },
    '.ezco-mde-links-list': {
        'list-style': 'none',
        margin: '0 -8px 0.75rem',
        padding: 0,
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
    },
    '.ezco-mde-links-link': {
        display: 'flex',
        'align-items': 'baseline',
        gap: '8px',
        width: '100%',
        'min-width': 0,
        padding: '4px 8px',
        border: 'none',
        'border-radius': '5px',
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        'text-align': 'left',
        cursor: 'pointer',
        transition: 'background-color 120ms ease',
    },
    '.ezco-mde-links-link:hover, .ezco-mde-links-link:focus-visible': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        outline: 'none',
    },
    '.ezco-mde-links-name': {
        color: 'var(--ezco-mde-link-color)',
        'white-space': 'nowrap',
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde-links-link:hover .ezco-mde-links-name': {
        color: 'var(--ezco-mde-link-color-hover)',
    },
    '.ezco-mde-links-dangling .ezco-mde-links-name': {
        opacity: 0.7,
    },
    '.ezco-mde-links-folder, .ezco-mde-links-meta': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'font-size': '12px',
        'white-space': 'nowrap',
    },
    '.ezco-mde-links-folder': {
        overflow: 'hidden',
        'text-overflow': 'ellipsis',
    },
    '.ezco-mde-links-meta': {
        flex: 'none',
    },
    '.ezco-mde-links-empty': {
        padding: '4px 8px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // Host for the standalone code editor swapped in for a non-prose file
    // (extensions/filesystem.ts) — it replaces the rich-text editable in flow,
    // and the codeblock's own `.cm-editor` fills it.
    '.ezco-mde-code-host': {
        display: 'flex',
        flex: 1,
    },
    // As wide as the host whatever its text (a short file's editor was as
    // wide as its longest line: `max-width` only bounded it, m5).
    // `min-width: 0` lets a long line scroll inside rather than widen it.
    '.ezco-mde-code-host .cm-editor': {
        width: '100%',
        'min-width': '0',
    },
    // A settings file that does not parse, said in its own window, with
    // its repair (settings-file.ts): a line over the code, in the chrome's
    // face, the danger colour for the words.
    '.ezco-mde-settings-trouble': {
        display: 'flex',
        'align-items': 'baseline',
        gap: '8px',
        padding: '4px 8px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        color: 'var(--ezco-mde-danger)',
        background: 'var(--ezco-mde-bg)',
        'border-bottom': '1px solid var(--ezco-mde-line-section)',
    },
    '.ezco-mde-settings-trouble[hidden]': {
        display: 'none',
    },
    '.ezco-mde-settings-trouble-text': {
        flex: 1,
        'min-width': '0',
    },
    '.ezco-mde-settings-trouble button': {
        font: 'inherit',
        color: 'var(--ezco-mde-accent)',
        background: 'none',
        border: 'none',
        padding: '0',
        cursor: 'pointer',
    },

    // ── Sharing and live mode (live/) ────────────────────────────────────
    // The share dialog: the context menu's surface, its rows and checks, a
    // muted heading over each group of choices.
    '.ezco-mde-share-dialog': {
        'min-width': '300px',
        'font-size': '13px',
        gap: '2px',
    },
    '.ezco-mde-share-title': {
        padding: '6px 10px 4px',
        'font-weight': 600,
    },
    '.ezco-mde-share-group': {
        display: 'flex',
        'flex-direction': 'column',
        'padding-bottom': '4px',
    },
    '.ezco-mde-share-group + .ezco-mde-share-group': {
        'border-top': '1px solid var(--ezco-mde-line-row)',
        'padding-top': '4px',
    },
    '.ezco-mde-share-heading': {
        padding: '4px 10px 2px',
        'font-size': '11px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-share-dialog .ezco-mde-context-menu-item[role="radio"][aria-checked="true"] > .ezco-mde-context-menu-check': {
        opacity: 1,
    },
    '.ezco-mde-share-link': {
        margin: '4px 6px',
        padding: '6px 8px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '12px',
        color: 'var(--ezco-mde-context-menu-color)',
        background: 'var(--ezco-mde-surface-field-clear)',
        border: '1px solid var(--ezco-mde-line-field)',
        'border-radius': '4px',
        outline: 'none',
        'min-width': '380px',
    },
    '.ezco-mde-share-link:focus': {
        'border-color': 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-share-hint': {
        padding: '4px 10px 6px',
        'font-size': '11px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    // The sync status line, at the note's foot in the chrome's face.
    // The chrome's end (ui/chrome-end.ts): beside the toolbar where the host
    // puts it (after it by default), or without a toolbar in the note's top
    // right corner; empty, nothing.
    '.ezco-mde-chrome-end': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '6px',
        flex: 'none',
        padding: '0 4px 0 2px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
    },
    '.ezco-mde-chrome-end:empty, .ezco-mde-chrome-end:not(:has(> :not([hidden])))': {
        display: 'none',
    },
    '.ezco-mde-chrome-end.is-corner': {
        position: 'absolute',
        top: '4px',
        right: '0',
        'z-index': 2,
    },
    // Who is here (live/status.ts): one button, the others' circles, "+N",
    // the state's dot.
    '.ezco-mde-live-status': {
        display: 'inline-flex',
        'align-items': 'center',
        margin: '0',
        padding: '2px',
        border: 'none',
        'border-radius': '12px',
        background: 'transparent',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        font: 'inherit',
        cursor: 'pointer',
    },
    '.ezco-mde-live-status:hover': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
    },
    '.ezco-mde-live-status:focus-visible': {
        outline: '2px solid var(--ezco-mde-accent)',
        'outline-offset': '1px',
    },
    '.ezco-mde-live-status[hidden]': {
        display: 'none',
    },
    '.ezco-mde-live-avatar': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '20px',
        height: '20px',
        'box-sizing': 'border-box',
        'border-radius': '50%',
        'font-size': '10px',
        'font-weight': 600,
        'line-height': 1,
        color: 'var(--ezco-mde-accent-fg)',
        background: 'var(--ezco-mde-accent)',
        'box-shadow': '0 0 0 1.5px var(--ezco-mde-bg)',
        'user-select': 'none',
    },
    '.ezco-mde-live-avatar + .ezco-mde-live-avatar': {
        'margin-left': '-4px',
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-live-avatar[data-author-hue="${k}"], .ezco-mde-comment-avatar[data-author-hue="${k}"]`,
        { background: `var(--ezco-mde-author-${k})` },
    ])),
    '.ezco-mde-live-more': {
        'margin-left': '4px',
        'font-size': '11px',
    },
    // The state: synced in the accent, syncing the accent faded, waiting for
    // a peer muted, a provenance problem in the danger colour.
    '.ezco-mde-live-dot': {
        width: '8px',
        height: '8px',
        'border-radius': '50%',
        'margin-left': '6px',
        background: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-live-dot[data-state="syncing"]': {
        background: 'color-mix(in srgb, var(--ezco-mde-accent) 45%, transparent)',
    },
    '.ezco-mde-live-dot[data-state="waiting"]': {
        background: 'transparent',
        'box-shadow': 'inset 0 0 0 1.5px var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-live-dot[data-state="idle"]': {
        background: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-live-dot[data-state="problem"]': {
        background: 'var(--ezco-mde-danger)',
    },
    // The detail behind the live status: who, what is shared, the state in
    // words, the warning; then the context menu's own rows.
    '.ezco-mde-live-pane': {
        'min-width': '240px',
        'max-width': '320px',
    },
    '.ezco-mde-live-pane-info': {
        display: 'flex',
        'flex-direction': 'column',
        gap: '4px',
        padding: '6px 10px 4px',
        'font-size': '13px',
    },
    '.ezco-mde-live-pane-head, .ezco-mde-live-pane-sync, .ezco-mde-live-person-detail': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-live-person': {
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
    },
    '.ezco-mde-live-person-detail': {
        'margin-left': 'auto',
        'font-size': '12px',
    },
    // In the share but not in this note (another file, or not live): the
    // name muted, the circle faded.
    '.ezco-mde-live-person.is-elsewhere': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-live-person.is-elsewhere .ezco-mde-live-avatar': {
        opacity: '0.5',
    },
    '.ezco-mde-live-pane-warning': {
        color: 'var(--ezco-mde-danger)',
    },
    // Who wrote what: a tint per writer, behind their text.
    '.ezco-mde-author': {
        'border-radius': '2px',
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-author[data-author-hue="${k}"]`,
        { background: `color-mix(in srgb, var(--ezco-mde-author-${k}) 22%, transparent)` },
    ])),
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-author-card-name[data-author-hue="${k}"]::before`,
        { background: `var(--ezco-mde-author-${k})` },
    ])),
    '.ezco-mde-author-card': {
        'min-width': '0',
        padding: '6px 10px',
        'font-size': '13px',
        gap: '2px',
    },
    '.ezco-mde-author-card-name::before': {
        content: '""',
        display: 'inline-block',
        width: '8px',
        height: '8px',
        'border-radius': '50%',
        'margin-right': '6px',
    },
    // A suggestion shown as a workspace (live/workspace.ts): what it would
    // delete struck in the danger colour, what it would insert tinted in the
    // suggestions' colour (not the comments' amber: m5 suggest item 4), its
    // bar of buttons in the chrome's face.
    '.ezco-mde-suggestion-del': {
        'text-decoration': 'line-through',
        'text-decoration-color': 'var(--ezco-mde-danger)',
        background: 'color-mix(in srgb, var(--ezco-mde-danger) 12%, transparent)',
    },
    '.ezco-mde-suggestion-ins': {
        // Shown, not the note's text: no caret or selection stands in it.
        'user-select': 'none',
        '-webkit-user-select': 'none',
        background: 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 24%, transparent)',
        'border-bottom': '1px dashed var(--ezco-mde-suggestion-color)',
    },
    // The text a suggestion's bar is about, while the bar is pointed at or
    // holds the focus (two suggestions over one stretch).
    // One's own suggestion, rejected: where it stood, struck and muted,
    // with who rejected it, until put away (live/workspace.ts).
    '.ezco-mde-suggestion-rejected': {
        'user-select': 'none',
        '-webkit-user-select': 'none',
    },
    '.ezco-mde-suggestion-rejected-text': {
        'text-decoration': 'line-through',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-suggestion-pending': {
        background: 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 18%, transparent)',
        'border-bottom': '1px dashed var(--ezco-mde-suggestion-color)',
    },
    // A suggestion that adds or takes out whole blocks (list items, a
    // fence, a table): the blocks it takes out struck (the line through
    // reaches every line of text in them), the ones it adds drawn as the
    // blocks they are, tinted, with a rule down their left edge in place of
    // the inline insertion's dashed underline.
    '.ezco-mde-suggestion-del.is-block': {
        'border-radius': '2px',
    },
    '.ezco-mde-suggestion-ins.is-block': {
        background: 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 14%, transparent)',
        'border-bottom': 'none',
        'box-shadow': 'inset 2px 0 0 var(--ezco-mde-suggestion-color)',
        'border-radius': '2px',
    },
    // A fence suggested, drawn as a small card: its file's name (or its
    // language) over its code, in the code's face; a proposed file says so,
    // and says when a file of its name exists here.
    '.ezco-mde-suggestion-fence': {
        margin: '4px 0',
        border: '1px solid var(--ezco-mde-line-card)',
        'border-radius': '6px',
        overflow: 'hidden',
    },
    '.ezco-mde-suggestion-fence-head': {
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        padding: '2px 8px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        color: 'var(--ezco-mde-context-menu-color)',
        'border-bottom': '1px solid var(--ezco-mde-line-row)',
    },
    '.ezco-mde-suggestion-fence-name': {
        'font-family': 'var(--cm-font-family)',
    },
    '.ezco-mde-suggestion-fence-tag': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
    '.ezco-mde-suggestion-fence-tag.is-conflict': {
        color: 'var(--ezco-mde-warning)',
    },
    '.ezco-mde-suggestion-fence-code': {
        margin: 0,
        padding: '6px 8px',
        'font-family': 'var(--cm-font-family)',
        'font-size': '14px',
        'line-height': 1.5,
        'white-space': 'pre-wrap',
        background: 'transparent',
    },
    // A live fence naming a file the share does not cover, as its writer
    // sees it (live/fence-files.ts): the name, why it is not written, ✓/×.
    '.ezco-mde-file-proposal': {
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        margin: '4px 0 2px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        color: 'var(--ezco-mde-context-menu-color)',
        'user-select': 'none',
        '-webkit-user-select': 'none',
    },
    // A suggested property (live/workspace.ts): the front matter as it
    // would read, the lines it adds or changes tinted.
    '.ezco-mde-suggestion-properties .is-changed': {
        background: 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 28%, transparent)',
    },
    // A line's last word and the controls after it: one unit, never wrapped
    // apart (a pill alone on a line was about nothing next to it).
    '.ezco-mde-suggestion-tail': {
        'white-space': 'nowrap',
    },
    '.ezco-mde-suggestion-fence-head .ezco-mde-suggestion-controls': {
        'margin-left': 'auto',
    },
    // The controls beside a suggestion (live/workspace.ts): ✓ and ×, two
    // glyph buttons on the context menu's surface, ringed in the
    // suggester's hue (two suggesters side by side are told apart). Who
    // suggested it, and what a press brings with it, are in the titles.
    '.ezco-mde-suggestion-controls, .ezco-mde-file-proposal-controls, .ezco-mde-suggestion-withdraw': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '1px',
        'margin-left': '4px',
        padding: '1px',
        'vertical-align': 'text-bottom',
        'line-height': 1,
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'text-decoration': 'none',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        background: 'var(--ezco-mde-surface-overlay)',
        border: '1px solid color-mix(in srgb, var(--ezco-mde-suggester, var(--ezco-mde-suggestion-color)) 70%, var(--ezco-mde-line-strong))',
        'border-radius': '6px',
        'box-shadow': 'var(--ezco-mde-elevation-card)',
        'user-select': 'none',
        '-webkit-user-select': 'none',
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-suggestion-controls[data-author-hue="${k}"]`,
        { '--ezco-mde-suggester': `var(--ezco-mde-author-${k})` },
    ])),
    '.ezco-mde-suggestion-controls .ezco-mde-suggestion-button, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button, .ezco-mde-suggestion-withdraw .ezco-mde-suggestion-button': {
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '20px',
        height: '18px',
        padding: 0,
        color: 'inherit',
    },
    '.ezco-mde-suggestion-controls .ezco-mde-suggestion-button svg, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button svg, .ezco-mde-suggestion-withdraw .ezco-mde-suggestion-button svg': {
        width: '12px',
        height: '12px',
    },
    '.ezco-mde-suggestion-controls .ezco-mde-suggestion-button.is-accept:hover, .ezco-mde-suggestion-controls .ezco-mde-suggestion-button.is-accept:focus, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button.is-accept:hover, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button.is-accept:focus': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-accent)',
    },
    '.ezco-mde-suggestion-withdraw .ezco-mde-suggestion-button:hover, .ezco-mde-suggestion-withdraw .ezco-mde-suggestion-button:focus, .ezco-mde-suggestion-controls .ezco-mde-suggestion-button.is-reject:hover, .ezco-mde-suggestion-controls .ezco-mde-suggestion-button.is-reject:focus, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button.is-reject:hover, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button.is-reject:focus': {
        background: 'var(--ezco-mde-context-menu-item-bg-hover)',
        color: 'var(--ezco-mde-danger)',
    },
    '.ezco-mde-suggestion-controls .ezco-mde-suggestion-button:focus-visible, .ezco-mde-file-proposal-controls .ezco-mde-suggestion-button:focus-visible, .ezco-mde-suggestion-withdraw .ezco-mde-suggestion-button:focus-visible': {
        'box-shadow': 'inset 0 0 0 1px var(--ezco-mde-accent)',
    },
    // A rejection's notice (the suggester's side): who rejected it and a ×.
    '.ezco-mde-suggestion-notice': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '4px',
        'margin-left': '6px',
        padding: '1px 4px 1px 8px',
        'vertical-align': 'baseline',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '13px',
        'line-height': 1.4,
        color: 'var(--ezco-mde-context-menu-color)',
        background: 'var(--ezco-mde-surface-overlay)',
        border: '1px solid var(--ezco-mde-line-overlay)',
        'border-radius': '6px',
        'box-shadow': 'var(--ezco-mde-elevation-card)',
        'user-select': 'none',
    },
    '.ezco-mde-suggestion-who': {
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
        'margin-right': '4px',
    },
    '.ezco-mde-suggestion-button': {
        'font-family': 'inherit',
        'font-size': '13px',
        padding: '1px 8px',
        color: 'inherit',
        background: 'transparent',
        border: 'none',
        'border-radius': '4px',
        cursor: 'pointer',
        outline: 'none',
    },
    '.ezco-mde-suggestion-notice .ezco-mde-suggestion-button:hover, .ezco-mde-suggestion-notice .ezco-mde-suggestion-button:focus': {
        background: 'var(--ezco-mde-accent)',
        color: 'var(--ezco-mde-accent-fg)',
    },
    // A peer's caret: a thin bar in its writer's hue, the name above it.
    // Chrome over the note, not part of it: the widget is an empty inline
    // box (no width, nothing for a click to hit or a caret to stand in),
    // and the bar and the tag are drawn out of the flow from it, so a click
    // goes through to the text under them and places the caret there.
    '.ezco-mde-presence': {
        position: 'relative',
        display: 'inline',
        'pointer-events': 'none',
        'user-select': 'none',
        '-webkit-user-select': 'none',
    },
    '.ezco-mde-presence-bar': {
        position: 'absolute',
        left: '-1px',
        top: '0',
        bottom: '0',
        'border-left': '2px solid var(--ezco-mde-presence-color, var(--ezco-mde-accent))',
        'pointer-events': 'none',
    },
    '.ezco-mde-presence-name': {
        'pointer-events': 'none',
        'user-select': 'none',
        '-webkit-user-select': 'none',
        position: 'absolute',
        bottom: '100%',
        left: '-2px',
        padding: '0 4px',
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '11px',
        'line-height': 1.4,
        'white-space': 'nowrap',
        color: 'var(--ezco-mde-accent-fg)',
        background: 'var(--ezco-mde-presence-color, var(--ezco-mde-accent))',
        'border-radius': '3px 3px 3px 0',
        // Over a code window just above the caret's line (a fence in a
        // list item, the next item's first line close under it): the
        // windows are stacking contexts at the note's level (`isolation`
        // above, no number), so the least lift puts the tag over them, and
        // under the active comment card (2) and the menus.
        'z-index': 1,
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-presence[data-author-hue="${k}"]`,
        { '--ezco-mde-presence-color': `var(--ezco-mde-author-${k})` },
    ])),
    // A peer's selection: their hue, translucent, behind the text (an
    // inline decoration; the caret stays at its head). The same mix as the
    // code block's `--cm-peer-selection` below, so a selection running
    // from a paragraph into a fence reads as one.
    '.ezco-mde-presence-selection': {
        'background-color': 'color-mix(in srgb, var(--ezco-mde-presence-color, var(--ezco-mde-accent)) 25%, transparent)',
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.ezco-mde-presence-selection[data-author-hue="${k}"]`,
        { '--ezco-mde-presence-color': `var(--ezco-mde-author-${k})` },
    ])),
    // The same people inside a fence: codeblock draws their carets,
    // selections and suggestions there (its collab.ts); restyled here in
    // the writers' hues and the meaning colours, as in the prose.
    '.cm-peer-caret': {
        '--cm-peer-color': 'var(--ezco-mde-presence-color, var(--ezco-mde-accent))',
        '--cm-peer-name-color': 'var(--ezco-mde-accent-fg)',
    },
    '.cm-peer-caret-name': {
        'font-family': 'var(--ezco-mde-chrome-font)',
        'font-size': '11px',
        'line-height': 1.4,
        padding: '0 4px',
    },
    ...Object.fromEntries(Array.from({ length: 6 }, (_, k) => [
        `.cm-peer-caret[data-author-hue="${k}"], .cm-peer-selection[data-author-hue="${k}"]`,
        {
            '--ezco-mde-presence-color': `var(--ezco-mde-author-${k})`,
            '--cm-peer-selection': `color-mix(in srgb, var(--ezco-mde-author-${k}) 25%, transparent)`,
        },
    ])),
    // A fence proposed for removal is struck by its code (its lines) and
    // its own tab's name, never as a whole window: a line through the
    // window's element would strike the group's other tabs too.
    '.cm-editor[data-fence].ezco-mde-suggestion-del': {
        'text-decoration': 'none',
        background: 'none',
    },
    '.cm-suggestion-del, .cm-suggestion-line-del': {
        'text-decoration': 'line-through',
        'text-decoration-color': 'var(--ezco-mde-danger)',
        background: 'color-mix(in srgb, var(--ezco-mde-danger) 12%, transparent)',
    },
    '.cm-suggestion-ins': {
        background: 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 24%, transparent)',
        'border-bottom': '1px dashed var(--ezco-mde-suggestion-color)',
    },
    '.cm-suggestion-line-ins': {
        background: 'color-mix(in srgb, var(--ezco-mde-suggestion-color) 14%, transparent)',
    },
    // A suggested fence's proposed-file tag beside its ✓/× (suggested-code.ts).
    '.ezco-mde-suggestion-code-controls': {
        display: 'inline-flex',
        'align-items': 'center',
        gap: '6px',
    },
    '.ezco-mde-author-card-time': {
        'font-size': '11px',
        color: 'var(--ezco-mde-context-menu-item-color-muted)',
    },
})