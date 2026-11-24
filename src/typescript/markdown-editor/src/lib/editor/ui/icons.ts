// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The glyphs the chrome draws itself, as inline SVG: one 16-unit box, 14px
 * on screen, in the current colour; `stroke` is the line the menus' icons
 * share. Everything that shows a glyph takes it from here, so a face or a
 * close mark is the same wherever it stands.
 */
export const svg = (body: string) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${body}</svg>`
export const stroke = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"'

/** × */
export const CLOSE_ICON = svg(`<path ${stroke} stroke-width="1.6" d="M4 4l8 8M12 4l-8 8"/>`)
/** A document. */
export const FILE_ICON = svg(`<path ${stroke} d="M4 2.5h5l3 3v8H4zM9 2.5v3h3"/><path ${stroke} d="M6 8.5h4M6 11h4"/>`)
/** A chevron pointing down: a menu behind the control. */
export const CHEVRON_DOWN_ICON = svg(`<path ${stroke} stroke-width="1.6" d="M4 6.5 8 10.5l4-4"/>`)
/** A face: reactions, and the way to more of them. */
export const FACE_ICON = svg(
    '<path fill="currentColor" d="M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM5.5 6a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm5 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM5.3 9.6a.75.75 0 0 1 1.05.15c.4.53 1 .85 1.65.85s1.25-.32 1.65-.85a.75.75 0 1 1 1.2.9A3.55 3.55 0 0 1 8 12.1a3.55 3.55 0 0 1-2.85-1.45.75.75 0 0 1 .15-1.05Z"/>',
)
/** An arrow pointing up: send what was typed (a comment, a reply). */
export const SEND_ICON = svg(`<path ${stroke} d="M8 12.5v-9M4 7.5l4-4 4 4"/>`)
/** A check mark: apply what was typed. */
export const CHECK_ICON = svg(`<path ${stroke} stroke-width="1.7" d="M3.5 8.5 6.5 11.5 12.5 4.5"/>`)
/** A pushpin: put something back where it stood (a link's card into the note). */
export const PIN_ICON = svg(`<path ${stroke} d="M6 2.5h4M7 2.5v4l-2.5 2.5h7L9 6.5v-4M8 9v4.5"/>`)
/** Two links of a chain: a link (the selection menu's Link). */
export const LINK_ICON = svg(`<path ${stroke} d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.3-2.3a2.6 2.6 0 0 0-3.7-3.7l-.9.9M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.2 9.1a2.6 2.6 0 0 0 3.7 3.7l.9-.9"/>`)
/** A speech bubble: a comment (the comment mark's shape, outlined). */
export const COMMENT_ICON = svg(`<path ${stroke} d="M2.5 3h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H8l-3.5 2.75V11.5h-2a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/>`)
/** A framed picture: an image. */
export const IMAGE_ICON = svg(`<rect x="2" y="3" width="12" height="10" rx="1.5" ${stroke}/><circle cx="6" cy="6.5" r="1.2" fill="currentColor"/><path ${stroke} d="m2.5 11.5 3.5-3 2.5 2 2-1.5 3 2.5"/>`)
/** A screen with a play mark: a player (put back into the note). */
export const PLAYER_ICON = svg(`<rect x="1.5" y="3" width="13" height="10" rx="2" ${stroke}/><path fill="currentColor" d="M6.5 5.8v4.4L10.3 8z"/>`)

/** Undo: an arrow back and round (the doodle's "Undo your last stroke"). */
export const UNDO_ICON = svg(`<path ${stroke} d="M5.5 3.5 2.5 6.5l3 3M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"/>`)

/** A window with its side column: the side panel's button. The column's
 *  fill (`.fill`) is drawn while the panel is shown (styles.ts). */
export const SIDE_PANEL_ICON = svg(`<path class="fill" fill="currentColor" stroke="none" d="M3 3.5h3v9H3a.75.75 0 0 1-.75-.75v-7.5A.75.75 0 0 1 3 3.5z"/><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" ${stroke}/><path ${stroke} d="M6 3v10"/>`)

/** A pencil: the doodle's brush, and a doodle's mark in the gutter. */
export const PENCIL_ICON = svg(`<path ${stroke} d="M3 13l.7-2.7 7.2-7.2a1.41 1.41 0 0 1 2 2L5.7 12.3 3 13zM9.6 4.4l2 2"/>`)
/** A plus: another one (the doodle's "another colour"). */
export const PLUS_ICON = svg(`<path ${stroke} d="M8 3.5v9M3.5 8h9"/>`)
