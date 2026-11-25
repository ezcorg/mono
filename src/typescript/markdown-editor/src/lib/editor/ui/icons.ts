// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The glyphs the chrome draws itself, as inline SVG: one 16-unit box, 14px
 * on screen, in the current colour; `stroke` is the line the menus' icons
 * share. Everything that shows a glyph takes it from here, so a face or a
 * close mark is the same wherever it stands.
 */
export const svg = (body: string) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${body}</svg>`
export const stroke = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"'

/** A magnifier: the bar's search pill (workspace.ts). */
export const SEARCH_ICON = svg(`<circle cx="7" cy="7" r="4.25" ${stroke}/><path ${stroke} d="M10.25 10.25 13.5 13.5"/>`)

/** × */
export const CLOSE_ICON = svg(`<path ${stroke} stroke-width="1.6" d="M4 4l8 8M12 4l-8 8"/>`)
/** A document. */
export const FILE_ICON = svg(`<path ${stroke} d="M4 2.5h5l3 3v8H4zM9 2.5v3h3"/><path ${stroke} d="M6 8.5h4M6 11h4"/>`)
/** A chevron pointing right: a nested list behind a menu's item, in the
 *  menus' 16px box (below). */
export const CHEVRON_RIGHT_ICON = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path ${stroke} d="M6 3.5 10.5 8 6 12.5"/></svg>`
/** A chevron pointing down: a menu behind the control. */
export const CHEVRON_DOWN_ICON = svg(`<path ${stroke} stroke-width="1.6" d="M4 6.5 8 10.5l4-4"/>`)
/** A face: reactions, and the way to more of them. */
export const FACE_ICON = svg(
    '<path fill="currentColor" d="M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM5.5 6a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm5 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM5.3 9.6a.75.75 0 0 1 1.05.15c.4.53 1 .85 1.65.85s1.25-.32 1.65-.85a.75.75 0 1 1 1.2.9A3.55 3.55 0 0 1 8 12.1a3.55 3.55 0 0 1-2.85-1.45.75.75 0 0 1 .15-1.05Z"/>',
)
/** An arrow pointing up: send what was typed (a comment, a reply). */
export const SEND_ICON = svg(`<path ${stroke} d="M8 12.5v-9M4 7.5l4-4 4 4"/>`)
// The comment composer's two marks (mission 10, item 2's fix round): at
// 14px the arrow above is drawn at 7/8 of its box, its 1.5px strokes
// about 1.3px and between pixels, which read spindly on a filled disc.
// These are drawn 1:1 in a 12px box (4px inside the 20px disc all round,
// whole pixels) with 1.75px strokes; the arrow's stem lies on the line
// between two pixel columns, so it fills both at 1x and three and a half
// device pixels at 2x, never a pale sliver.
const composerMark = (d: string) => `<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`
/** An arrow pointing up, on the composer's disc: Comment, Reply. */
export const COMPOSER_SEND_ICON = composerMark('M6 10V2.5M2.75 5.75 6 2.5l3.25 3.25')
/** A check mark, on the composer's disc: an edit's Save. */
export const COMPOSER_CHECK_ICON = composerMark('M2.5 6.5 5 9l4.5-5.5')
/** A check mark: apply what was typed. */
export const CHECK_ICON = svg(`<path ${stroke} stroke-width="1.7" d="M3.5 8.5 6.5 11.5 12.5 4.5"/>`)
/** A pushpin: put something back where it stood (a link's card into the note). */
export const PIN_ICON = svg(`<path ${stroke} d="M6 2.5h4M7 2.5v4l-2.5 2.5h7L9 6.5v-4M8 9v4.5"/>`)
/** Two links of a chain: a link. */
const LINK_BODY = `<path ${stroke} d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.3-2.3a2.6 2.6 0 0 0-3.7-3.7l-.9.9M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.2 9.1a2.6 2.6 0 0 0 3.7 3.7l.9-.9"/>`
export const LINK_ICON = svg(LINK_BODY)
/** A speech bubble: a comment (the comment mark's shape, outlined). */
const COMMENT_BODY = `<path ${stroke} d="M2.5 3h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H8l-3.5 2.75V11.5h-2a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/>`
export const COMMENT_ICON = svg(COMMENT_BODY)
/** A framed picture: an image. */
export const IMAGE_ICON = svg(`<rect x="2" y="3" width="12" height="10" rx="1.5" ${stroke}/><circle cx="6" cy="6.5" r="1.2" fill="currentColor"/><path ${stroke} d="m2.5 11.5 3.5-3 2.5 2 2-1.5 3 2.5"/>`)
/** A screen with a play mark: a player (put back into the note). */
export const PLAYER_ICON = svg(`<rect x="1.5" y="3" width="13" height="10" rx="2" ${stroke}/><path fill="currentColor" d="M6.5 5.8v4.4L10.3 8z"/>`)

/** Undo: an arrow back and round (the doodle's "Undo your last stroke"). */
export const UNDO_ICON = svg(`<path ${stroke} d="M5.5 3.5 2.5 6.5l3 3M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"/>`)

/** A window with its side column: the side panel's button. The column's
 *  fill (`.fill`) is drawn while the panel is shown (styles.ts). */
export const SIDE_PANEL_ICON = svg(`<path class="fill" fill="currentColor" stroke="none" d="M2.6 3h3.15v10H2.6A.85.85 0 0 1 1.75 12.15v-8.3A.85.85 0 0 1 2.6 3z"/><rect x="1" y="2.25" width="14" height="11.5" rx="2.5" ${stroke}/><path ${stroke} d="M5.75 2.5v11"/>`)

// The tabs in the side panel (mission 10, item 4; workspace/side-tabs.ts):
// a row's marks and the menu's two rows, in the menus' 16px box drawn at
// 1:1 with the one `stroke`, so they are of a weight with the side
// panel's button and the menus' icons. The two windows are the side
// panel's own (`MENU_ICONS.sidebar`: 11 by 10 in the box), so the menu's
// icon column is one size down its length.
const tabMark = (body: string) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">${body}</svg>`
/** ×, a row's close. */
export const TAB_CLOSE_ICON = tabMark(`<path ${stroke} d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5"/>`)
/** A dot: unsaved edits, in the close's place. */
export const TAB_DIRTY_ICON = tabMark('<circle cx="8" cy="8" r="3" fill="currentColor"/>')
/** A plus: the list's "New tab". */
export const TAB_NEW_ICON = tabMark(`<path ${stroke} d="M8 3.75v8.5M3.75 8h8.5"/>`)
/** A window with its tabs as rows in its side column: "Show tabs in side
 *  panel" (the side panel's window, the rows in place of its fill). */
export const TABS_SIDE_ICON = tabMark(`<rect x="2.5" y="3" width="11" height="10" rx="2" ${stroke}/><path ${stroke} d="M6.75 3v10M4.6 5.75h.01M4.6 8h.01M4.6 10.25h.01"/>`)
/** The same window with its tabs across its top: "Show tabs in top bar". */
export const TABS_TOP_ICON = tabMark(`<rect x="2.5" y="3" width="11" height="10" rx="2" ${stroke}/><path ${stroke} d="M2.5 6.5h11M6.25 3v3.5M9.75 3v3.5"/>`)

/** A pencil: the doodle's brush, and a doodle's mark in the gutter. */
export const PENCIL_ICON = svg(`<path ${stroke} d="M3 13l.7-2.7 7.2-7.2a1.41 1.41 0 0 1 2 2L5.7 12.3 3 13zM9.6 4.4l2 2"/>`)
/** A scribble, one looping stroke: a doodle's mark in the gutter (the
 *  pencil is the brush's, in its tools). */
export const SCRIBBLE_ICON = svg(`<path ${stroke} d="M2 10.5c1.6-4.6 3.6-7 4.8-6 1.4 1.2-2.6 6.6-.6 7 1.8.4 2.6-4.6 4.4-4.4 1.4.2-.2 3.6 1.2 3.9.9.2 1.7-.6 2.2-1.5"/>`)
/** A plus: another one (the doodle's "another colour"). */
export const PLUS_ICON = svg(`<path ${stroke} d="M8 3.5v9M3.5 8h9"/>`)

// ==============================================================================
// The selection menu's icons (mission 10, item 6b)
// ==============================================================================
//
// One family for a menu's icon column, where letters ("B", "I", "H1",
// "1.", "a."), font glyphs and marks stood mixed: every icon a line
// drawing in one 16px box, drawn at 1:1 (a unit is a pixel) with the one
// `stroke` above (1.5px, round ends and joins) in the current colour, so
// the column has one weight and the focused row's icons turn with its
// text. A dot (a bullet, a letter's bowl) is a filled circle or a small
// stroked one; nothing is text, so nothing depends on a face.
//
// TODO: the block menu, the comment menus and the file tree's row menu
// still pass characters for most of their rows (`ContextMenuItem.icon`
// takes either). Mission 10 asked for the selection menu alone.

/** An icon of the menus' family: the 16-unit box at 16px. */
const menu = (body: string) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">${body}</svg>`
const line = (d: string) => `<path ${stroke} d="${d}"/>`
const dot = (cx: number, cy: number, r = 0.9) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor"/>`
/** The three lines of a list's text, right of its markers. */
const LIST_LINES = line('M7 4h6.5M7 8h6.5M7 12h6.5')
/** The same lines, shorter, where the marker before them is a letter or a
 *  figure and needs the room. */
const LIST_LINES_SHORT = line('M9.5 4h4M9.5 8h4M9.5 12h4')

export const MENU_ICONS = {
    /** A capital B. */
    bold: menu(line('M4.5 3h4a2.5 2.5 0 0 1 0 5h-4zM4.5 8h4.75a2.5 2.5 0 0 1 0 5H4.5z')),
    /** A slanted stem with its serifs. */
    italic: menu(line('M6.5 3h5M4.5 13h5M9.5 3l-3 10')),
    /** An S struck through. */
    strike: menu(line('M11 3.5H6.75a2.25 2.25 0 0 0-2.1 3M9.25 8a2.5 2.5 0 0 1 0 5H4.5M2.5 8h11')),
    /** Angle brackets: code in the line. */
    code: menu(line('M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5')),
    link: menu(LINK_BODY),
    /** A T crossed out at its foot: the marks taken off. */
    clear: menu(line('M3 3.5h8.5M7.25 3.5 5.5 12.5M10 9.5l3.5 3.5M13.5 9.5 10 13')),
    /** A capital H: a heading of some level. */
    heading: menu(line('M4 3v10M12 3v10M4 8h8')),
    /** H and a 1 as tall as it: a small digit beside the H (a subscript
     *  of 5px) was a smudge at this size (m10's reader, B2). */
    heading1: menu(line('M2 3.5v9M7.5 3.5v9M2 8h5.5M10.75 5.5l2.25-2v9')),
    /** H and a 2 as tall as it. */
    heading2: menu(line('M2 3.5v9M7.5 3.5v9M2 8h5.5M10.25 5.6a2 2 0 1 1 3.5 1.3l-3.5 5.6h4')),
    /** H and a 3: two bowls, as tall as the H. The six levels are one
     *  set (mission 11, A3): the same H, the digit in the same 4px
     *  column at its right, drawn with the menus' one stroke. */
    heading3: menu(line('M2 3.5v9M7.5 3.5v9M2 8h5.5M10.25 3.5h1.5a2.1 2.1 0 0 1 0 4.2h-1M11.75 7.7a2.4 2.4 0 0 1 0 4.8h-1.5')),
    /** H and a 4. */
    heading4: menu(line('M2 3.5v9M7.5 3.5v9M2 8h5.5M13 12.5v-9l-3.25 6.25h4.5')),
    /** H and a 5: its flag, its stem and one bowl. */
    heading5: menu(line('M2 3.5v9M7.5 3.5v9M2 8h5.5M13.75 3.5H10.5v3.5h1.25a2.75 2.75 0 0 1 0 5.5h-1.5')),
    /** H and a 6: a ring and the stroke that rises from it. */
    heading6: menu(line('M2 3.5v9M7.5 3.5v9M2 8h5.5M10 10.4a2.1 2.1 0 1 0 4.2 0a2.1 2.1 0 1 0-4.2 0c0-3.3 1-5.7 3.2-6.9')),
    /** A pilcrow: plain text, what a heading is turned back into. */
    text: menu(line('M11.5 3v10M8.5 3v10M12.75 3H7.25a2.75 2.75 0 0 0 0 5.5H8.5')),
    // ── The block menu's rows (mission 11, A fix 5: its folds had the
    // drawn icons and its other rows characters; one menu, one set) ──
    /** A chevron pointing right: a block folded behind its first line. */
    fold: menu(line('M6 3.5 10.5 8 6 12.5')),
    /** A bin: the block deleted. */
    trash: menu(line('M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.75 7v3.5M9.25 7v3.5')),
    /** A box with an exclamation mark: a callout. */
    callout: menu(`<rect x="2.5" y="3" width="11" height="10" rx="2" ${stroke}/>` + line('M8 5.75v3M8 10.75v.01')),
    /** Three dots: more to choose from. */
    more: menu(dot(4, 8, 1) + dot(8, 8, 1) + dot(12, 8, 1)),
    /** A chevron pointing down: a callout that folds. */
    collapsible: menu(line('M3.5 6 8 10.5 12.5 6')),
    /** A quote's rule with an arrow leaving it: the quote taken off. */
    unquote: menu(line('M3 3v10M13.5 8h-7M9 5.5 6.5 8 9 10.5')),
    /** An empty box: tasks not done. */
    unticked: menu(`<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" ${stroke}/>`),
    /** A pencil: edit. */
    pencil: menu(line('M3 13l.7-2.7 7.2-7.2a1.41 1.41 0 0 1 2 2L5.7 12.3 3 13zM9.6 4.4l2 2')),
    /** A plus: add. */
    plus: menu(line('M8 3.5v9M3.5 8h9')),
    /** Two chevrons closing on each other: folds away when left. */
    collapse: menu(line('M5 3 8 6l3-3M5 13l3-3 3 3')),
    /** Two sheets: copy. */
    copy: menu(`<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" ${stroke}/>` + line('M3.5 10.5H3a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1V4')),
    /** A brush stroke wiped: a record cleared. */
    clearRecord: menu(line('M2.5 5h8a3 3 0 0 1 0 6h-8zM5 7l2 2M7 7 5 9')),
    /** A row with an arrow over it, and under it; a row struck. */
    rowAbove: menu(`<rect x="2.5" y="8.5" width="11" height="5" rx="1" ${stroke}/>` + line('M8 6V2.5M6 4.5l2-2 2 2')),
    rowBelow: menu(`<rect x="2.5" y="2.5" width="11" height="5" rx="1" ${stroke}/>` + line('M8 10v3.5M6 11.5l2 2 2-2')),
    rowDelete: menu(`<rect x="2.5" y="5.5" width="11" height="5" rx="1" ${stroke}/>` + line('M6.25 8h3.5')),
    /** A column with an arrow before it, and after it; a column struck. */
    columnBefore: menu(`<rect x="8.5" y="2.5" width="5" height="11" rx="1" ${stroke}/>` + line('M6 8H2.5M4.5 6l-2 2 2 2')),
    columnAfter: menu(`<rect x="2.5" y="2.5" width="5" height="11" rx="1" ${stroke}/>` + line('M10 8h3.5M11.5 6l2 2-2 2')),
    columnDelete: menu(`<rect x="5.5" y="2.5" width="5" height="11" rx="1" ${stroke}/>` + line('M8 6.25v3.5')),
    /** A table whose first row is filled: its header. */
    headerRow: menu(`<rect x="2.5" y="3" width="11" height="10" rx="1.5" ${stroke}/><path fill="currentColor" d="M2.5 4.5A1.5 1.5 0 0 1 4 3h8a1.5 1.5 0 0 1 1.5 1.5v2h-11z"/>`),
    /** A circle struck through: nothing to offer. */
    none: menu(`<circle cx="8" cy="8" r="5.5" ${stroke}/>` + line('M4.1 11.9 11.9 4.1')),
    /** A rule down the side of some lines: a quote. */
    quote: menu(line('M3 3v10M6.5 5h7M6.5 8h7M6.5 11h4.5')),
    /** Lines, the middle one pushed in by an arrow. */
    indent: menu(line('M2.5 3.5h11M8 8h5.5M2.5 12.5h11M2.5 6l2 2-2 2')),
    /** Lines, the middle one pulled out. */
    outdent: menu(line('M2.5 3.5h11M8 8h5.5M2.5 12.5h11M4.5 6l-2 2 2 2')),
    /** A list of some kind (the row that folds the kinds): bullets. */
    list: menu(dot(3.25, 4) + dot(3.25, 8) + dot(3.25, 12) + LIST_LINES),
    bullets: menu(dot(3.25, 4) + dot(3.25, 8) + dot(3.25, 12) + LIST_LINES),
    dashes: menu(line('M2.25 4h2M2.25 8h2M2.25 12h2') + LIST_LINES),
    /** A 1 standing before the lines. One marker, drawn large: a 1 and a
     *  2 small enough for a line each are two blots at this size. */
    numbers: menu(line('M2.75 6 4.75 4.5v7') + LIST_LINES_SHORT),
    /** A capital A standing before the lines, as the 1 does: open
     *  strokes, where a small a's bowl closed up into a blob. */
    letters: menu(line('M1.75 11.5 4.5 4.5l2.75 7M2.85 9.25h3.3') + LIST_LINES_SHORT),
    /** A ticked box. */
    tasks: menu(`<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" ${stroke}/>` + line('M5.5 8.2l1.8 1.8 3.4-3.8')),
    /** Two lines of text, a small mark raised at the end of the first. */
    footnote: menu(line('M2.5 8h6M2.5 12h11M10.75 4.5 12.25 3v5')),
    comment: menu(COMMENT_BODY),
    /** A four-pointed star: a model's rewrite. */
    spark: menu(line('M8 2.5 9.4 6.6 13.5 8 9.4 9.4 8 13.5 6.6 9.4 2.5 8 6.6 6.6z')),

    // ── The app menu and the settings page (mission 10, item 1) ──────────
    /** A chevron pointing down: the menu's own button. */
    chevronDown: menu(line('M4 6.5 8 10.5l4-4')),
    /** A sun: the light theme. A full disc and short, round rays, so it
     *  weighs what the moon beside it does (longer rays were spikes). */
    sun: menu(`<circle cx="8" cy="8" r="3" ${stroke}/>` + line('M8 1.9v.9M8 13.2v.9M1.9 8h.9M13.2 8h.9M3.7 3.7l.6.6M11.7 11.7l.6.6M3.7 12.3l.6-.6M11.7 4.3l.6-.6')),
    /** A crescent: the dark theme. */
    moon: menu(line('M13 9.5A5.5 5.5 0 1 1 6.5 3a4.25 4.25 0 0 0 6.5 6.5z')),
    /** Three swatches: how the app looks (the menu's Theme row). Not the
     *  half-disc (the Auto segment beside it is that), and not a brush
     *  (at this size it read as a pen). */
    swatches: menu(`<circle cx="8" cy="5.5" r="3.25" ${stroke}/><circle cx="5.25" cy="10.25" r="3.25" ${stroke}/><circle cx="10.75" cy="10.25" r="3.25" ${stroke}/>`),
    /** A disc, half of it filled: the system's theme, and Appearance. */
    auto: menu(`<circle cx="8" cy="8" r="5.5" ${stroke}/><path fill="currentColor" d="M8 2.5a5.5 5.5 0 0 1 0 11z"/>`),
    /** A window with a column down its side: the side panel, and Layout. */
    sidebar: menu(`<rect x="2.5" y="3" width="11" height="10" rx="2" ${stroke}/>` + line('M6.25 3v10')),
    /** A prompt: the command palette. */
    command: menu(line('M2.75 4.25 6.75 8l-4 3.75M8.5 12h4.75')),
    /** A keyboard: the shortcuts. */
    keyboard: menu(`<rect x="1.75" y="4" width="12.5" height="8" rx="1.5" ${stroke}/>` + line('M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M11.75 6.75h.01M5.5 9.5h5')),
    /** A cog: the settings. */
    gear: menu(`<circle cx="8" cy="8" r="4.25" ${stroke}/><circle cx="8" cy="8" r="1.4" ${stroke}/>` + line('M8 1.75v2M8 12.25v2M1.75 8h2M12.25 8h2M3.58 3.58 5 5M11 11l1.42 1.42M3.58 12.42 5 11M11 5l1.42-1.42')),
    /** A T and a caret after it: what typing does (Typing). */
    typing: menu(line('M2.5 4.5h7M6 4.5v8M12.5 6.5v6M11.25 6.5h2.5M11.25 12.5h2.5')),
    /** A page: Notes. */
    note: menu(line('M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 8.5h4M6 11h4')),
    /** Two people: Sharing. */
    people: menu(`<circle cx="6" cy="5.5" r="2.25" ${stroke}/><circle cx="11.5" cy="6.25" r="1.75" ${stroke}/>` + line('M2 13c0-2.2 1.8-3.75 4-3.75s4 1.55 4 3.75M11.5 9.75c1.6.15 2.5 1.4 2.5 3')),
    /** Two sliders: Advanced. */
    sliders: menu(`<circle cx="10" cy="5" r="1.5" ${stroke}/><circle cx="6" cy="11" r="1.5" ${stroke}/>` + line('M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6')),
    /** An arrow turning back: a setting put back to its default. */
    reset: menu(line('M3.25 8a4.75 4.75 0 1 0 1.5-3.45M3 2.5v2.75h2.75')),
} as const
