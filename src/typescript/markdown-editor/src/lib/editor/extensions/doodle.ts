// SPDX-License-Identifier: AGPL-3.0-only
import { PENCIL_ICON, PLUS_ICON, UNDO_ICON } from '../ui/icons'
import { chromeRange, rangeFill } from '../ui/range'

/**
 * Doodles in the note: a ```` ```doodle attachments/plan-doodle-x1y2z.svg ````
 * fence is a drawing, kept in the SVG file it names, that everyone in a
 * live note draws on at once.
 *
 * Underneath it is a code block like any other (`ezcodeBlock`, language
 * `doodle`, a file), as a terminal is (terminal.ts): folding, and its
 * Markdown, the fence with the file's text as its body, as any named fence
 * has. Codeblock reads and writes the file (through the version log), live
 * mode carries the body in the note's document and its writer writes it
 * through to the file (live/fence-files.ts). Only the node view differs
 * (codeblock.ts): the code is hidden and the drawing is drawn where it
 * stood, from the code's text, and a stroke drawn is a line of that text.
 *
 * It is framed as a drawing, though, not as a code window (mission 10,
 * item 6a): no bar, no tab, no "+" or ×, never a tab of the fences beside
 * it (code-runs.ts keeps a doodle a run of its own), a drawn mark in the
 * gutter instead of `</>`. One rounded frame holds the sheet and, under
 * it, one row of tools with the file's name at its end: a button that
 * renames the file and the fence together (what the window's tab did).
 *
 * The file is an SVG a person can read and any viewer renders: a `<path>`
 * per stroke, one per line, keyed by `data-author` and `data-t`, appended
 * before `</svg>`. Two strokes drawn at once are two insertions at the
 * same place in the live document, and both are kept; an undo takes away
 * one's own last line. docs/agent-2026-10-26/m4-doodle.md has the
 * decision and what was weighed.
 */

/** The fence's language, which makes a code block naming a file a doodle. */
export const DOODLE_LANGUAGE = 'doodle'

/** The slash command's glyph (and the file's, where a tab or a list names
 *  it): Font Awesome's pencil. */
export const DOODLE_ICON = ''

/** Whether a code block's attributes make it a doodle: the language, and
 *  an `.svg` file (a `doodle` fence naming anything else is a plain named
 *  fence: its code shown, and never written as a drawing). */
export function isDoodle(attrs: { language?: unknown; file?: unknown }): boolean {
    return attrs.language === DOODLE_LANGUAGE && typeof attrs.file === 'string' && /\.svg$/i.test(attrs.file)
}

// ==============================================================================
// The file: an SVG, a path per stroke
// ==============================================================================

/** The drawing's coordinates: a fixed 2:1 sheet, scaled to the window's
 *  width, so a stroke lands in the same place whoever draws it at
 *  whatever width. Points are whole units of it. */
export const DOODLE_WIDTH = 960
export const DOODLE_HEIGHT = 480

/** The inks: a name the editor draws from the chrome's palette (styles.ts,
 *  `[data-ink]`) and the literal the file carries, so it renders where the
 *  editor's variables are not (the light theme's values; the file's own
 *  `<style>` turns ink light under a dark scheme). */
export const INKS: readonly { name: string; label: string; file: string }[] = [
    { name: 'ink', label: 'Ink', file: '#1e1e1e' },
    { name: 'blue', label: 'Blue', file: '#2490e9' },
    { name: 'red', label: 'Red', file: '#dd3333' },
    { name: 'amber', label: 'Amber', file: '#ff9100' },
]

/** The widths, in the sheet's units (some 0.7 px each at a note's width).
 *  The brush's size slider goes from `SIZE_MIN` to `SIZE_MAX` in between. */
export const WIDTHS: readonly { width: number; label: string }[] = [
    { width: 3, label: 'Fine' },
    { width: 6, label: 'Medium' },
    { width: 12, label: 'Bold' },
]
export const SIZE_MIN = 1
export const SIZE_MAX = 64

// ── Tips ─────────────────────────────────────────────────────────────────
// A tip is a convex shape in a box from -1 to 1, stamped along the stroke
// at its size (half the size is the box's scale). The round tip without
// pressure is drawn as before, an SVG stroke with round caps (compact, and
// every earlier file's). Every other stroke (another tip, or a pen whose
// pressure varies) is its outline: for each step of the line the hull of
// the tip stamped at both ends, all in one filled path, so it renders
// anywhere an SVG does, the same everywhere. The tip itself is declared in
// the file (`<defs><path id="tip-box" data-tip="box" d="…"/></defs>`) and
// the stroke names it (`data-tip="box"`): a custom tip travels with the
// drawing, and whoever opens it may draw with it.
//
// A stamped square is MS Paint's square brush: the tip keeps its angle
// (a diagonal is as wide as the square's diagonal), which a stroke with
// `stroke-linecap: square` does not do (its square turns with the line,
// and its corners mitre); the nib is a thin ellipse at 45°, the
// calligrapher's: thick one way, thin the other.

export interface Tip {
    /** Its name in the file (`data-tip`): a word. */
    name: string
    label: string
    /** The shape, as path data in the box from -1 to 1. */
    d: string
}

const ellipse = (rx: number, ry: number, angle: number, n: number) => {
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    const pts: [number, number][] = []
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2
        const x = rx * Math.cos(a)
        const y = ry * Math.sin(a)
        pts.push([x * c - y * s, x * s + y * c])
    }
    return polygonData(pts)
}

/** The tips every drawing has. A custom tip is `tip-<hash>` (`customTip`). */
export const TIPS: readonly Tip[] = [
    { name: 'round', label: 'Round', d: ellipse(1, 1, 0, 16) },
    { name: 'square', label: 'Square', d: 'M-1 -1L1 -1 1 1 -1 1Z' },
    { name: 'nib', label: 'Nib', d: ellipse(1, 0.3, -Math.PI / 4, 12) },
]

export interface Stroke {
    /** Who drew it: the start of the device key (live, shared), or the
     *  editor's author. */
    author: string
    /** When, in ms since the epoch: with `author`, the stroke's identity. */
    t: number
    /** An `INKS` name, or `''` for a colour the file gives some other way. */
    ink: string
    /** The file's literal colour (`stroke`, or `fill` for an outline). */
    colour: string
    /** The width (a round stroke) or the tip's size (an outline). */
    width: number
    /** The path's data: `M x y L x y x y …` (the line), or for an outline
     *  closed polygons (`M … Z M … Z`), in the sheet's units. */
    d: string
    /** The tip an outline was stamped with (`data-tip`); none for a round
     *  stroke drawn as a line. */
    tip?: string
    /** 0 to 1; 1 (opaque) is not written. */
    opacity?: number
}

export const strokeKey = (stroke: Pick<Stroke, 'author' | 't'>) => `${stroke.author}/${stroke.t}`

/** The file's `<style>`: under a dark scheme, ink turns light (a line's
 *  stroke, an outline's fill). */
const SHEET_STYLE = '<style>@media (prefers-color-scheme: dark) { [data-ink="ink"] { stroke: #e6e6e6 } [data-ink="ink"][data-tip] { fill: #e6e6e6; stroke: none } }</style>'

/** A new doodle's file: the sheet, the dark scheme's ink, no strokes. */
export function emptyDoodle(): string {
    return [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${DOODLE_WIDTH} ${DOODLE_HEIGHT}" width="${DOODLE_WIDTH}" height="${DOODLE_HEIGHT}" data-doodle="1">`,
        SHEET_STYLE,
        '</svg>',
        '',
    ].join('\n')
}

/** Path data the drawing takes from a file: moves, lines and closes in
 *  numbers, nothing else (a peer's file is drawn from its attributes alone,
 *  never put into the page as markup). */
const SAFE_D = /^[MLZmlz0-9.\s,-]+$/
const SAFE_COLOUR = /^#[0-9a-f]{3,8}$/i
const SAFE_WORD = /^[\w-]{1,64}$/

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** A number as the file writes it: a tenth of a unit at most. */
function num(v: number): string {
    return String(Math.round(v * 10) / 10)
}

/** A stroke as its line of the file. */
export function strokeMarkup(stroke: Stroke): string {
    const opacity = stroke.opacity !== undefined && stroke.opacity < 1 ? ` opacity="${Math.round(stroke.opacity * 100) / 100}"` : ''
    const who = `data-author="${escapeAttr(stroke.author)}" data-t="${stroke.t}" data-ink="${escapeAttr(stroke.ink)}"`
    if (stroke.tip) return `<path ${who} data-tip="${escapeAttr(stroke.tip)}" data-size="${num(stroke.width)}" fill="${escapeAttr(stroke.colour)}"${opacity} d="${stroke.d}"/>`
    return `<path ${who} stroke="${escapeAttr(stroke.colour)}" stroke-width="${stroke.width}" fill="none" stroke-linecap="round" stroke-linejoin="round"${opacity} d="${stroke.d}"/>`
}

/** A tip's declaration, a line of the file. */
export function tipMarkup(tip: Pick<Tip, 'name' | 'd'>): string {
    return `<defs><path id="tip-${escapeAttr(tip.name)}" data-tip="${escapeAttr(tip.name)}" d="${tip.d}"/></defs>`
}

const PATH = /<path\b([^>]*?)\/?>/g
const ATTR = /([\w:-]+)\s*=\s*"([^"]*)"/g
const DEFS = /<defs>\s*<path\b([^>]*?)\/?>\s*<\/defs>/g

const attrsOf = (source: string) => {
    const attrs: Record<string, string> = {}
    for (const [, name, value] of source.matchAll(ATTR)) attrs[name] = value
    return attrs
}

/** The strokes of a doodle's text, in the file's order (the order drawn).
 *  A path the drawing cannot take (no author or time, data other than
 *  moves, lines and closes) is skipped, and stays in the file as it is. */
export function parseDoodle(text: string): Stroke[] {
    const strokes: Stroke[] = []
    const seen = new Set<string>()
    for (const match of text.matchAll(PATH)) {
        const attrs = attrsOf(match[1])
        const t = Number(attrs['data-t'])
        const author = attrs['data-author'] ?? ''
        const d = attrs.d ?? ''
        if (!SAFE_WORD.test(author) || !Number.isFinite(t) || !SAFE_D.test(d)) continue
        const key = `${author}/${t}`
        if (seen.has(key)) continue
        seen.add(key)
        const ink = INKS.some((i) => i.name === attrs['data-ink']) ? attrs['data-ink'] : ''
        const tip = SAFE_WORD.test(attrs['data-tip'] ?? '') ? attrs['data-tip'] : undefined
        const literal = tip ? attrs.fill : attrs.stroke
        const colour = SAFE_COLOUR.test(literal ?? '') ? literal : INKS[0].file
        const width = Math.min(SIZE_MAX, Math.max(0.5, Number(tip ? attrs['data-size'] : attrs['stroke-width']) || WIDTHS[1].width))
        const stroke: Stroke = { author, t, ink, colour, width, d }
        if (tip) stroke.tip = tip
        const opacity = Number(attrs.opacity)
        if (attrs.opacity !== undefined && Number.isFinite(opacity) && opacity >= 0 && opacity < 1) stroke.opacity = opacity
        strokes.push(stroke)
    }
    return strokes
}

/** The tips a doodle's text declares (its `<defs>`), in the file's order;
 *  one whose shape is anything but numbers in moves, lines and closes is
 *  skipped. */
export function parseTips(text: string): Tip[] {
    const tips: Tip[] = []
    for (const match of text.matchAll(DEFS)) {
        const attrs = attrsOf(match[1])
        const name = attrs['data-tip'] ?? ''
        const d = attrs.d ?? ''
        if (!SAFE_WORD.test(name) || !SAFE_D.test(d) || tips.some((t) => t.name === name)) continue
        if (polygonOf(d).length < 3) continue
        tips.push({ name, label: TIPS.find((t) => t.name === name)?.label ?? 'Custom', d })
    }
    return tips
}

/**
 * A doodle's text as a file may hold it: the sheet, its tips and its
 * strokes alone, each written again from what `parseTips`/`parseDoodle`
 * take of it (the known attributes, checked). Live mode's writer writes a
 * doodle's file through this (live/fence-files.ts): a peer's client
 * controls the text of the note's fence, and its lines would otherwise
 * reach the sharer's vault as they stand (an `<image onerror>`, a
 * `<foreignObject>`, a `javascript:` link), to be shown later by whatever
 * opens the file. A file this editor wrote is its own clean form: written
 * again unchanged.
 */
export function cleanDoodle(text: string): string {
    const sheet = emptyDoodle().split('\n')
    // Tips and strokes in the text's order, each once, as checked.
    const parts: string[] = []
    const seen = new Set<string>()
    for (const [element] of text.matchAll(/<defs>\s*<path\b[^>]*?\/?>\s*<\/defs>|<path\b[^>]*?\/?>/g)) {
        const tip = element.startsWith('<defs') ? parseTips(element)[0] : undefined
        const stroke = tip || element.startsWith('<defs') ? undefined : parseDoodle(element)[0]
        const key = tip ? `tip ${tip.name}` : stroke ? strokeKey(stroke) : null
        if (!key || seen.has(key)) continue
        seen.add(key)
        parts.push(tip ? tipMarkup(tip) : strokeMarkup(stroke!))
    }
    const lines = [sheet[0], sheet[1], ...parts, '</svg>']
    return lines.join('\n') + (text.endsWith('\n') ? '\n' : '')
}

/** A change to a doodle's text: CodeMirror's shape. */
export interface TextChange {
    from: number
    to: number
    insert: string
}

/** The change that adds `stroke` (and its tip's declaration, when `tip` is
 *  given and the text has none of that name): its lines before the last
 *  `</svg>` (so two added at once are two insertions at one place, both
 *  kept). An empty doodle gets the sheet around it; text with no `</svg>`
 *  (a file cut short elsewhere) gets the lines at its end, nothing of it
 *  taken. */
export function addStroke(text: string, stroke: Stroke, tip?: Pick<Tip, 'name' | 'd'>): TextChange {
    const declare = tip && !parseTips(text).some((t) => t.name === tip.name) ? tipMarkup(tip) + '\n' : ''
    const line = declare + strokeMarkup(stroke) + '\n'
    if (text.trim() === '') {
        const sheet = emptyDoodle()
        const close = sheet.lastIndexOf('</svg>')
        return { from: 0, to: text.length, insert: sheet.slice(0, close) + line + sheet.slice(close) }
    }
    const close = text.lastIndexOf('</svg>')
    if (close < 0) return { from: text.length, to: text.length, insert: (text.endsWith('\n') ? '' : '\n') + line }
    // At the start of the closing tag's line, so the stroke is a line of its own.
    const lineStart = close === 0 ? 0 : text.lastIndexOf('\n', close - 1) + 1
    if (text.slice(lineStart, close).trim() === '') return { from: lineStart, to: lineStart, insert: line }
    return { from: close, to: close, insert: '\n' + line }
}

/** The change that takes away `author`'s last stroke (the latest `data-t`
 *  of theirs), its whole line; null when they have none. A tip it named
 *  stays declared (another stroke, or a later one, may name it). */
export function removeLastStroke(text: string, author: string): TextChange | null {
    let best: { from: number; to: number; t: number } | null = null
    for (const match of text.matchAll(PATH)) {
        const attrs = attrsOf(match[1])
        if (attrs['data-author'] !== author) continue
        const t = Number(attrs['data-t'])
        if (!Number.isFinite(t) || (best && best.t > t)) continue
        let from = match.index!
        let to = from + match[0].length
        // The line with it, when the path is the line.
        const lineStart = text.lastIndexOf('\n', from - 1) + 1
        const lineEnd = text.indexOf('\n', to)
        if (text.slice(lineStart, from).trim() === '' && text.slice(to, lineEnd < 0 ? text.length : lineEnd).trim() === '') {
            from = lineStart
            to = lineEnd < 0 ? text.length : lineEnd + 1
        }
        best = { from, to, t }
    }
    return best ? { from: best.from, to: best.to, insert: '' } : null
}

/** Points as path data: whole units, a line through them. One point is a
 *  dot (a line of no length, drawn by its round cap). */
export function pathData(points: readonly (readonly [number, number] | readonly [number, number, number])[]): string {
    const [first, ...rest] = points
    const xy = ([x, y]: readonly number[]) => `${Math.round(x)} ${Math.round(y)}`
    return `M${xy(first)}L${(rest.length ? rest : [first]).map(xy).join(' ')}`
}

// ── Outlines ─────────────────────────────────────────────────────────────

/** A closed polygon's path data. */
function polygonData(points: readonly (readonly [number, number])[]): string {
    const [first, ...rest] = points
    const xy = ([x, y]: readonly [number, number]) => `${num(x)} ${num(y)}`
    return `M${xy(first)}L${rest.map(xy).join(' ')}Z`
}

/** The vertices of a tip's path data (every number pair, in order). */
function polygonOf(d: string): [number, number][] {
    const numbers = d.match(/-?\d*\.?\d+/g)?.map(Number) ?? []
    const out: [number, number][] = []
    for (let i = 0; i + 1 < numbers.length; i += 2) out.push([numbers[i], numbers[i + 1]])
    return out
}

/** The convex hull of points (Andrew's monotone chain), one turning sense
 *  for every hull, so the outline's polygons fill as a union (nonzero). */
export function hull(points: readonly (readonly [number, number])[]): [number, number][] {
    const sorted = [...points].map((p) => [p[0], p[1]] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
    if (sorted.length < 3) return sorted
    const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    const lower: [number, number][] = []
    for (const p of sorted) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
        lower.push(p)
    }
    const upper: [number, number][] = []
    for (const p of sorted.reverse()) {
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
        upper.push(p)
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1))
}

/**
 * The outline of a stroke stamped with `tip` along `points` (each `[x, y,
 * scale]`, the scale the pen's pressure, 1 without one) at `size`: a
 * polygon per step, the hull of the tip at its two ends, in one path.
 */
export function outlineData(points: readonly (readonly [number, number, number])[], tip: Pick<Tip, 'd'>, size: number): string {
    const shape = polygonOf(tip.d)
    const stamp = ([x, y, scale]: readonly [number, number, number]) => shape.map(([u, v]) => [x + (u * size * scale) / 2, y + (v * size * scale) / 2] as [number, number])
    if (points.length === 1) return polygonData(hull(stamp(points[0])))
    const parts: string[] = []
    for (let i = 1; i < points.length; i++) parts.push(polygonData(hull([...stamp(points[i - 1]), ...stamp(points[i])])))
    return parts.join('')
}

/**
 * A tip from points a person drew in the tip pad (any coordinates): their
 * hull, centred and scaled into the box from -1 to 1 (its longer side the
 * box's), named by its shape (`c` and a short hash), so the same tip drawn
 * twice is one. Null for fewer than three points apart.
 *
 * TODO: a tip that is not convex (a ring, a star) is taken as its hull:
 * stamping a concave shape needs the union of its convex parts per step.
 */
export function customTip(points: readonly (readonly [number, number])[]): Tip | null {
    const shape = hull(points)
    if (shape.length < 3) return null
    const xs = shape.map((p) => p[0])
    const ys = shape.map((p) => p[1])
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2
    const half = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2
    if (half <= 0) return null
    const d = polygonData(shape.map(([x, y]) => [Math.round(((x - cx) / half) * 100) / 100, Math.round(((y - cy) / half) * 100) / 100]))
    return customTipOf(d)
}

/** A custom tip from its kept shape (the setting `doodle.customTip`), as it
 *  was made: named by its path data, not drawn again through the hull (a
 *  flat bar whose rounded corners fall on one line has a hull of two
 *  points, and was lost after a reload). Null for data the drawing does
 *  not take. */
export function customTipOf(d: string): Tip | null {
    if (!SAFE_D.test(d) || polygonOf(d).length < 3) return null
    let h = 5381
    for (const ch of d) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0
    return { name: `c${h.toString(36).slice(0, 6)}`, label: 'Custom', d }
}

/** The tip named `name`: the drawing's built-in ones, else one the text
 *  declares, else the custom one given. */
export function tipNamed(name: string, text: string, custom?: Tip | null): Tip | null {
    return TIPS.find((t) => t.name === name) ?? parseTips(text).find((t) => t.name === name) ?? (custom?.name === name ? custom : null)
}

/** A pen's pressure as the tip's scale: 0.5 (a mouse's, a pen at rest) is
 *  the size chosen, from a third of it to half again more. */
export const pressureScale = (pressure: number) => Math.min(1.5, Math.max(1 / 3, 1 / 3 + (pressure * 4) / 3))

// ==============================================================================
// The drawing, in the note
// ==============================================================================

/** What the code block gives the drawing. */
export interface DoodleHost {
    /** The doodle's text now (the hidden code's). */
    text(): string
    /** Make a change to it (the code's: from there the note's, the file's). */
    change(change: TextChange): void
    /** Who draws here (`Stroke.author`). */
    author(): string
    /** Why this reader may not draw (a commenter, a read link, a note only
     *  shown), or null. Asked at each press. */
    refusal(): string | null
    /** Whether the file is still being read: a press then draws nothing
     *  (the text is about to be replaced by the file's). */
    reading(): boolean
    /** The file the drawing is kept in (the fence's), shown at the end of
     *  the tools' row; without it, the box's own `data-file`. */
    file?(): string
    /** Rename the file to `path` and the fence with it. Resolves to null
     *  once done, else to why not, in words (a name taken, a reader who
     *  may not). Without it the name is not a control. */
    rename?(path: string): Promise<string | null>
    /** The reader's kept choices (the settings `doodle.colours` and
     *  `doodle.customTip`), read as the tools are drawn; none, and the
     *  tools keep nothing past the page. */
    prefs?: DoodlePrefs
}

/** The reader's drawing choices, kept by the host (the editor's settings). */
export interface DoodlePrefs {
    /** The colours last picked, newest first. */
    colours(): readonly string[]
    /** The tip last drawn in the tip pad (path data), or ''. */
    customTip(): string
    remember(choice: { colours: string[] } | { customTip: string }): void
}

export interface MountedDoodle {
    /** Draw the text's strokes again (it changed). Strokes already drawn
     *  keep their elements: nothing flashes. */
    redraw(): void
    /** Ask `refusal` again: whether the tools are offered. */
    access(): void
    focus(): void
    destroy(): void
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** A path element drawing `stroke` as the file would: a line (round tip)
 *  or a filled outline (`data-tip`). Inks of the palette are drawn in the
 *  chrome's colour (styles.ts), any other colour in its own. */
function strokeElement(stroke: Stroke): SVGPathElement {
    const el = document.createElementNS(SVG_NS, 'path')
    if (stroke.tip) {
        el.dataset.tip = stroke.tip
        el.setAttribute('stroke', 'none')
        if (!stroke.ink) el.style.fill = stroke.colour
    } else {
        el.setAttribute('fill', 'none')
        el.setAttribute('stroke-linecap', 'round')
        el.setAttribute('stroke-linejoin', 'round')
        el.setAttribute('stroke-width', String(stroke.width))
        if (!stroke.ink) el.style.stroke = stroke.colour
    }
    if (stroke.opacity !== undefined) el.setAttribute('opacity', String(stroke.opacity))
    el.setAttribute('d', stroke.d)
    el.dataset.author = stroke.author
    el.dataset.t = String(stroke.t)
    if (stroke.ink) el.dataset.ink = stroke.ink
    return el
}

/**
 * Draw a doodle into `box` from `host`'s text, and take pointer strokes on
 * it. The surface is an SVG in the sheet's coordinates; a stroke being
 * drawn is a path of its own until it is let go, then a line of the text,
 * drawn from there as every other stroke (in the same task, so the stroke
 * never blinks). Under the sheet, one row of tools: the inks and the
 * colours picked lately as round swatches (the chosen one ringed), "+"
 * for another colour (the platform's picker), the widths as dots of three
 * sizes, the brush as a pencil (its panel: the tip, the size, the opacity,
 * and a pad to draw a tip of one's own), and Undo (⌘Z / Ctrl+Z on the
 * sheet), which takes away this author's last stroke only; at the row's
 * end, the file's name. Every tool is a Tab stop in the row's order, and
 * Enter or Space presses it.
 */
export function mountDoodle(box: HTMLElement, host: DoodleHost): MountedDoodle {
    box.classList.add('ezco-mde-doodle')
    const surface = document.createElementNS(SVG_NS, 'svg')
    surface.setAttribute('class', 'ezco-mde-doodle-sheet')
    surface.setAttribute('viewBox', `0 0 ${DOODLE_WIDTH} ${DOODLE_HEIGHT}`)
    surface.setAttribute('role', 'img')
    surface.setAttribute('aria-label', 'Drawing')
    surface.setAttribute('tabindex', '0')
    const strokesLayer = document.createElementNS(SVG_NS, 'g')
    const pending = document.createElementNS(SVG_NS, 'path')
    pending.setAttribute('class', 'ezco-mde-doodle-pending')
    pending.setAttribute('stroke-linecap', 'round')
    pending.setAttribute('stroke-linejoin', 'round')
    surface.append(strokesLayer, pending)

    // ── The brush: what the next stroke is drawn with ───────────────────
    // A colour (an ink of the palette, or a colour picked: `ink` ''), a
    // size, a tip and an opacity. Kept for this sheet while it stands; the
    // picked colours and the drawn tip are the reader's (`host.prefs`).
    const brush = { ink: INKS[0].name, colour: INKS[0].file, size: WIDTHS[1].width, tip: 'round', opacity: 1 }
    const readCustom = (): Tip | null => {
        const d = host.prefs?.customTip() ?? ''
        return d ? customTipOf(d) : null
    }
    let custom = readCustom()

    const tools = document.createElement('div')
    tools.className = 'ezco-mde-doodle-tools'
    const button = (label: string, className: string, press: () => void) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = className
        b.title = label
        b.setAttribute('aria-label', label)
        // The sheet keeps the focus (its keys), and nothing reaches the note.
        b.addEventListener('mousedown', (event) => event.preventDefault())
        b.addEventListener('click', press)
        return b
    }
    const group = (label: string, items: HTMLElement[], className = 'ezco-mde-doodle-group') => {
        const g = document.createElement('span')
        g.className = className
        g.setAttribute('role', 'radiogroup')
        g.setAttribute('aria-label', label)
        g.append(...items)
        return g
    }

    // The inks, then up to three colours picked lately, then the picker: a
    // native colour input behind a "+" (the platform's own dialog, with
    // its eyedropper where there is one). A colour picked becomes the first
    // of the recent swatches, so the "+" itself never stands for a colour.
    const inkButtons = INKS.map((each) => {
        const b = button(each.label, 'ezco-mde-doodle-ink', () => chooseColour(each.name, each.file))
        b.dataset.ink = each.name
        b.setAttribute('role', 'radio')
        return b
    })
    const recentButtons = [0, 1, 2].map(() => {
        const b = button('', 'ezco-mde-doodle-ink ezco-mde-doodle-recent', () => chooseColour('', b.dataset.colour!))
        b.setAttribute('role', 'radio')
        b.hidden = true
        return b
    })
    const picker = document.createElement('label')
    picker.className = 'ezco-mde-doodle-picker'
    picker.title = 'Pick a colour'
    picker.innerHTML = PLUS_ICON
    const pickerInput = document.createElement('input')
    pickerInput.type = 'color'
    pickerInput.setAttribute('aria-label', 'Pick a colour')
    pickerInput.value = host.prefs?.colours()[0] ?? '#2e8b57'
    picker.append(pickerInput)
    // As it moves, the brush follows; once chosen (the dialog closed), the
    // colour is kept with the reader's recent ones.
    pickerInput.addEventListener('input', () => chooseColour('', pickerInput.value))
    pickerInput.addEventListener('change', () => {
        const colour = pickerInput.value.toLowerCase()
        chooseColour('', colour)
        const colours = [colour, ...(host.prefs?.colours() ?? []).filter((c) => c.toLowerCase() !== colour)].slice(0, 8)
        host.prefs?.remember({ colours })
        showRecents(colours)
    })
    const showRecents = (colours: readonly string[] = host.prefs?.colours() ?? []) => {
        recentButtons.forEach((b, i) => {
            const colour = colours[i]
            if (b.dataset.colour === colour && b.hidden === !colour) return
            b.hidden = !colour
            if (!colour) return
            b.dataset.colour = colour
            b.style.color = colour
            b.title = colour
            b.setAttribute('aria-label', `Colour ${colour}`)
        })
        markChosen()
    }

    const widthButtons = WIDTHS.map((each) => {
        const b = button(`${each.label} line`, 'ezco-mde-doodle-width', () => chooseSize(each.width))
        b.dataset.width = String(each.width)
        b.setAttribute('role', 'radio')
        return b
    })

    // The brush's panel, under the tools, shown on request (the brush
    // button): the tips, the size, the opacity, the tip pad.
    const brushButton = button('Brush', 'ezco-mde-doodle-brush-button', () => showPanel(panel.hidden))
    brushButton.setAttribute('aria-expanded', 'false')
    brushButton.innerHTML = PENCIL_ICON
    const panel = document.createElement('div')
    panel.className = 'ezco-mde-doodle-brush'
    panel.hidden = true
    const tipRow = group('Tip', [], 'ezco-mde-doodle-group ezco-mde-doodle-tips')
    const tipButtons = new Map<string, HTMLButtonElement>()
    const range = (label: string, min: number, max: number, step: number, set: (value: number) => void) => {
        const wrap = document.createElement('label')
        wrap.className = 'ezco-mde-doodle-range'
        const name = document.createElement('span')
        name.textContent = label
        const input = document.createElement('input')
        input.type = 'range'
        input.min = String(min)
        input.max = String(max)
        input.step = String(step)
        input.setAttribute('aria-label', label)
        const value = document.createElement('output')
        input.addEventListener('input', () => set(Number(input.value)))
        // The chrome's slider: a thin track, the accent up to the thumb.
        chromeRange(input)
        wrap.append(name, input, value)
        return { wrap, input, value }
    }
    const sizeRange = range('Size', SIZE_MIN, SIZE_MAX, 1, (v) => chooseSize(v))
    const opacityRange = range('Opacity', 10, 100, 5, (v) => {
        brush.opacity = v / 100
        markChosen()
    })
    // The tip pad: draw a shape, and its outline is the tip. Shown with the
    // custom tip in it, filled.
    const pad = document.createElementNS(SVG_NS, 'svg')
    pad.setAttribute('class', 'ezco-mde-doodle-pad')
    pad.setAttribute('viewBox', '-1.25 -1.25 2.5 2.5')
    pad.setAttribute('role', 'img')
    pad.setAttribute('aria-label', 'Draw a tip')
    const padShape = document.createElementNS(SVG_NS, 'path')
    padShape.setAttribute('class', 'ezco-mde-doodle-pad-tip')
    const padLine = document.createElementNS(SVG_NS, 'path')
    padLine.setAttribute('class', 'ezco-mde-doodle-pad-line')
    // While it holds no tip, the pad says what it is for: a faint stroke
    // (and a dashed edge, styles.ts), gone at the first stroke drawn in it.
    const padHint = document.createElementNS(SVG_NS, 'path')
    padHint.setAttribute('class', 'ezco-mde-doodle-pad-hint')
    padHint.setAttribute('d', 'M-0.72 0.34C-0.5-0.5-0.2-0.62-0.06-0.2S0.12 0.62 0.36 0.3 0.52-0.32 0.74-0.4')
    pad.append(padHint, padShape, padLine)
    pad.toggleAttribute('data-empty', !custom)
    const padLabel = document.createElement('span')
    padLabel.className = 'ezco-mde-doodle-pad-label'
    padLabel.textContent = 'Draw a tip'
    const padWrap = document.createElement('span')
    padWrap.className = 'ezco-mde-doodle-pad-wrap'
    padWrap.append(pad, padLabel)
    panel.append(tipRow, sizeRange.wrap, opacityRange.wrap, padWrap)

    const undo = button('Undo your last stroke', 'ezco-mde-doodle-undo', () => undoOwn())
    undo.innerHTML = UNDO_ICON
    const notice = document.createElement('span')
    notice.className = 'ezco-mde-doodle-notice'
    notice.hidden = true
    // The file's name, quiet, at the row's end: its last part (the folder
    // is `attachments/` for every doodle made here), the path whole in its
    // title. Where the host can rename the file it is a button, the row's
    // last Tab stop: pressed, it becomes a field holding the name. Enter
    // renames the file and the fence together (as the code window's tab
    // did, which a doodle no longer has); Escape, or leaving the field
    // with the name as it was, puts the name back. A name that is taken
    // or is no name is said in the row's notice, the field staying.
    const renames = typeof host.rename === 'function'
    const name = document.createElement(renames ? 'button' : 'span')
    name.className = 'ezco-mde-doodle-name'
    if (renames) (name as HTMLButtonElement).type = 'button'
    const nameField = document.createElement('input')
    nameField.type = 'text'
    nameField.className = 'ezco-mde-doodle-name-field'
    nameField.spellcheck = false
    nameField.setAttribute('aria-label', 'The drawing’s file name')
    nameField.hidden = true
    const fileNow = () => host.file?.() ?? box.dataset.file ?? ''
    const showName = () => {
        const file = fileNow()
        const last = file.split('/').pop() ?? ''
        if (name.textContent !== last) name.textContent = last
        const title = renames ? `Rename ${file}` : file
        if (name.title !== title) name.title = title
        if (renames && name.getAttribute('aria-label') !== title) name.setAttribute('aria-label', title)
        if (box.dataset.file !== file) box.dataset.file = file
    }
    showName()
    /** Whether the reader may rename now (not one who may not draw). */
    const mayRename = () => renames && host.refusal() === null
    let renaming = false
    const editName = () => {
        if (!mayRename() || !nameField.hidden) return
        nameField.value = fileNow().split('/').pop() ?? ''
        // As wide as the name it holds, and a little to type in.
        nameField.style.width = `${Math.max(12, nameField.value.length + 2)}ch`
        name.hidden = true
        nameField.hidden = false
        nameField.focus()
        // The name without its extension selected: what a rename changes.
        const dot = nameField.value.lastIndexOf('.')
        nameField.setSelectionRange(0, dot > 0 ? dot : nameField.value.length)
    }
    const endName = (refocus: boolean) => {
        nameField.hidden = true
        name.hidden = false
        say(null)
        if (refocus) name.focus()
    }
    /** The path a typed name stands for: beside the file as it is (its
     *  folder kept), an `.svg` (a doodle's file is one: a name typed
     *  without it gets it). Null with why for what is no name. */
    const pathFor = (typed: string): { path: string } | { why: string } => {
        const wanted = typed.trim()
        if (!wanted) return { why: 'A file needs a name' }
        if (/[\\/:*?"<>|\u0000-\u001f]/.test(wanted) || wanted === '.' || wanted === '..') return { why: 'A name cannot hold / \\ : * ? " < > |' }
        const dot = wanted.lastIndexOf('.')
        if (dot > 0 && !/\.svg$/i.test(wanted)) return { why: 'A doodle’s file is an .svg' }
        const folder = fileNow().split('/').slice(0, -1).join('/')
        return { path: `${folder ? `${folder}/` : ''}${dot > 0 ? wanted : `${wanted.replace(/\.$/, '')}.svg`}` }
    }
    const commitName = async () => {
        if (renaming) return
        const wanted = pathFor(nameField.value)
        if ('why' in wanted) return say(wanted.why)
        if (wanted.path === fileNow()) return endName(true)
        renaming = true
        nameField.disabled = true
        const refusal = await host.rename!(wanted.path).catch((error: unknown) => `Not renamed: ${error instanceof Error ? error.message : String(error)}`)
        renaming = false
        nameField.disabled = false
        if (refusal) {
            // Said, and the field kept for another name.
            say(refusal)
            nameField.focus()
            return
        }
        // The fence's name follows the file a moment later (the host's
        // doing): the name shown is the new one at once.
        name.textContent = wanted.path.split('/').pop() ?? ''
        endName(true)
    }
    if (renames) {
        name.addEventListener('click', editName)
        nameField.addEventListener('keydown', (event) => {
            // The field's own keys: nothing of them reaches the note.
            event.stopPropagation()
            if (event.key === 'Enter') {
                event.preventDefault()
                void commitName()
            } else if (event.key === 'Escape') {
                event.preventDefault()
                endName(true)
            }
        })
        // Left with the name as it was (or a rename under way): put back.
        // Left with another name typed: that name is asked for, as Enter.
        nameField.addEventListener('blur', () => {
            if (nameField.hidden || renaming) return
            const wanted = pathFor(nameField.value)
            if ('path' in wanted && wanted.path !== fileNow()) void commitName()
            else endName(false)
        })
    }
    // Thin lines between the groups, as drawn; not for a reader of the
    // tools' names (the groups are named).
    const separator = () => {
        const line = document.createElement('span')
        line.className = 'ezco-mde-doodle-separator'
        line.setAttribute('aria-hidden', 'true')
        return line
    }
    tools.append(group('Colour', [...inkButtons, ...recentButtons, picker]), separator(), group('Width', widthButtons), brushButton, separator(), undo, notice, name, nameField)
    box.replaceChildren(surface, tools, panel)

    /** The tips offered: the drawing's own, the tips the file declares
     *  (another person's custom tip, travelled with it), the reader's. */
    const offeredTips = (): Tip[] => {
        const out: Tip[] = [...TIPS]
        for (const tip of parseTips(host.text())) if (!out.some((t) => t.name === tip.name)) out.push(tip)
        if (custom && !out.some((t) => t.name === custom!.name)) out.push(custom)
        return out
    }
    // Each tip's button kept by name (drawn again only when one comes).
    const showTips = () => {
        const tips = offeredTips()
        let previous: Element | null = null
        for (const tip of tips) {
            let b = tipButtons.get(tip.name)
            if (!b) {
                b = button(`${tip.label} tip`, 'ezco-mde-doodle-tip', () => chooseTip(tip.name))
                b.setAttribute('role', 'radio')
                b.dataset.tip = tip.name
                const icon = document.createElementNS(SVG_NS, 'svg')
                icon.setAttribute('viewBox', '-1.2 -1.2 2.4 2.4')
                icon.setAttribute('aria-hidden', 'true')
                const shape = document.createElementNS(SVG_NS, 'path')
                shape.setAttribute('d', tip.d)
                icon.append(shape)
                b.append(icon)
                tipButtons.set(tip.name, b)
            }
            const expected: Element | null = previous ? previous.nextElementSibling : tipRow.firstElementChild
            if (expected !== b) tipRow.insertBefore(b, expected)
            previous = b
        }
        for (const [name, b] of tipButtons) {
            if (!tips.some((t) => t.name === name)) {
                b.remove()
                tipButtons.delete(name)
            }
        }
        padShape.setAttribute('d', custom?.d ?? '')
        pad.toggleAttribute('data-empty', !custom)
        markChosen()
    }
    const showPanel = (show: boolean) => {
        if (show) {
            custom = readCustom() ?? custom
            showTips()
        }
        panel.hidden = !show
        brushButton.setAttribute('aria-expanded', String(show))
    }

    /** What the tools show as chosen, and the stroke being drawn's look. */
    const markChosen = () => {
        for (const b of inkButtons) b.setAttribute('aria-checked', String(brush.ink === b.dataset.ink))
        for (const b of recentButtons) b.setAttribute('aria-checked', String(!brush.ink && !b.hidden && b.dataset.colour === brush.colour))
        // A colour being picked (the dialog still open, so not yet among
        // the recent ones) is the "+"'s own for the while: drawn in it.
        const picking = !brush.ink && !recentButtons.some((b) => !b.hidden && b.dataset.colour === brush.colour)
        picker.toggleAttribute('data-checked', picking)
        picker.style.color = picking ? brush.colour : ''
        for (const b of widthButtons) b.setAttribute('aria-checked', String(Number(b.dataset.width) === brush.size))
        for (const [name, b] of tipButtons) b.setAttribute('aria-checked', String(name === brush.tip))
        sizeRange.input.value = String(brush.size)
        rangeFill(sizeRange.input)
        sizeRange.value.textContent = String(brush.size)
        opacityRange.input.value = String(Math.round(brush.opacity * 100))
        rangeFill(opacityRange.input)
        opacityRange.value.textContent = `${Math.round(brush.opacity * 100)}%`
        if (brush.ink) pending.dataset.ink = brush.ink
        else delete pending.dataset.ink
        pending.style.stroke = brush.ink ? '' : brush.colour
        pending.setAttribute('opacity', String(brush.opacity))
        // The test surface (testing.ts: `doodles[].brush`).
        box.dataset.brush = JSON.stringify({ ink: brush.ink, colour: brush.colour, size: brush.size, tip: brush.tip, opacity: brush.opacity })
    }
    const chooseColour = (ink: string, colour: string) => {
        brush.ink = ink
        brush.colour = colour.toLowerCase()
        markChosen()
    }
    const chooseSize = (size: number) => {
        brush.size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(size)))
        markChosen()
    }
    const chooseTip = (name: string) => {
        brush.tip = name
        markChosen()
    }
    showRecents()

    // ── Strokes drawn from the text ────────────────────────────────────
    // Kept by key: a stroke already drawn keeps its element (a redraw
    // takes only what came and what went), and the order is the text's.
    const drawn = new Map<string, SVGPathElement>()
    let mine = 0
    const redraw = () => {
        const strokes = parseDoodle(host.text())
        const wanted = new Set(strokes.map(strokeKey))
        for (const [key, el] of drawn) {
            if (!wanted.has(key)) {
                el.remove()
                drawn.delete(key)
            }
        }
        let previous: Element | null = null
        for (const stroke of strokes) {
            const key = strokeKey(stroke)
            let el = drawn.get(key)
            if (!el) {
                el = strokeElement(stroke)
                drawn.set(key, el)
            }
            // In the text's order; moved only when out of it.
            const expected: Element | null = previous ? previous.nextElementSibling : strokesLayer.firstElementChild
            if (expected !== el) strokesLayer.insertBefore(el, expected)
            previous = el
        }
        mine = strokes.filter((s) => s.author === host.author()).length
        access()
        box.dataset.strokes = String(strokes.length)
        undo.disabled = mine === 0
        showName()
        // A tip that came with the text (a peer's) is offered at once.
        if (!panel.hidden) showTips()
    }

    // A reader who may not draw is offered no tools (a press says why).
    // Asked again by the host whenever that may change (a share's role
    // learnt, the input held while live mode starts).
    const access = () => {
        const readOnly = host.refusal() !== null
        if (box.hasAttribute('data-read-only') !== readOnly) box.toggleAttribute('data-read-only', readOnly)
        if (readOnly && !panel.hidden) showPanel(false)
    }

    // ── Drawing ────────────────────────────────────────────────────────
    // Each point keeps the pen's pressure as the tip's scale: a pen (or a
    // touch that reports a pressure of its own) varies it; a mouse, whose
    // pressure is 0.5 while a button is down, draws at the size chosen.
    let points: [number, number, number][] | null = null
    let pointer: number | null = null
    const at = (event: PointerEvent): [number, number, number] | null => {
        const matrix = surface.getScreenCTM()
        if (!matrix) return null
        const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
        const pressed = event.pointerType === 'pen' || (event.pointerType === 'touch' && event.pressure > 0 && event.pressure !== 0.5)
        return [Math.min(DOODLE_WIDTH, Math.max(0, p.x)), Math.min(DOODLE_HEIGHT, Math.max(0, p.y)), pressed ? Math.round(pressureScale(event.pressure) * 100) / 100 : 1]
    }
    /** The tip the stroke is stamped with, or null for a round line. */
    const stamping = (): Tip | null => {
        const tip = tipNamed(brush.tip, host.text(), custom) ?? TIPS[0]
        if (tip.name === 'round' && !points?.some((p) => p[2] !== 1)) return null
        return tip
    }
    const drawPending = () => {
        if (!points) return
        const tip = stamping()
        pending.setAttribute('d', tip ? outlineData(points, tip, brush.size) : pathData(points))
        pending.setAttribute('stroke-width', tip ? '0' : String(brush.size))
        pending.toggleAttribute('data-tip', !!tip)
        pending.style.fill = tip && !brush.ink ? brush.colour : ''
    }
    let noticeTimer: ReturnType<typeof setTimeout> | null = null
    const say = (text: string | null) => {
        notice.textContent = text ?? ''
        notice.hidden = !text
        box.dataset.refused = text ?? ''
        if (!text) delete box.dataset.refused
    }
    surface.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || points) return
        event.preventDefault()
        // The name's field open: this press leaves it (the focus, next
        // line), which asks for the name typed. It draws nothing: a stroke
        // begun with the press would end while the file moves.
        const naming = !nameField.hidden && !renaming
        surface.focus({ preventScroll: true })
        // No stroke while the file is being moved (host review m118,
        // finding 4): taken into the text now, it was saved to the old
        // name (the file made again there) and the drawing then read from
        // the new name without it.
        const refused = renaming && !naming ? 'The file is being renamed' : host.refusal()
        if (refused) {
            // Said where the tools are, and kept a while after the last press.
            say(refused)
            if (noticeTimer) clearTimeout(noticeTimer)
            noticeTimer = setTimeout(() => {
                noticeTimer = null
                say(null)
            }, 4000)
            return
        }
        if (naming || renaming) return
        const p = at(event)
        if (!p || host.reading()) return
        points = [p]
        pointer = event.pointerId
        try {
            surface.setPointerCapture?.(event.pointerId)
        } catch {
            // A pointer the browser does not know as active (a synthetic
            // one) cannot be captured; its moves still reach the sheet.
        }
        drawPending()
        box.dataset.drawing = 'true'
    })
    surface.addEventListener('pointermove', (event) => {
        if (!points || event.pointerId !== pointer) return
        const events = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : []
        for (const each of events.length ? events : [event]) {
            const p = at(each)
            if (!p) continue
            const [lx, ly] = points[points.length - 1]
            // Points closer than a unit and a half add nothing a person sees.
            if (Math.hypot(p[0] - lx, p[1] - ly) < 1.5) continue
            points.push(p)
        }
        drawPending()
    })
    let lastT = 0
    const finish = (event: PointerEvent) => {
        if (!points || event.pointerId !== pointer) return
        // A stroke still being drawn when a move of the file began (a
        // second pointer, the keyboard): let go, as none is taken then.
        if (renaming) {
            points = null
            pointer = null
            delete box.dataset.drawing
            pending.removeAttribute('d')
            return
        }
        const tip = stamping()
        const stroke: Stroke = {
            author: host.author(),
            // Unique per author: two strokes in one millisecond are two.
            t: (lastT = Math.max(Date.now(), lastT + 1)),
            ink: brush.ink,
            colour: brush.colour,
            width: brush.size,
            d: tip ? outlineData(points, tip, brush.size) : pathData(points),
        }
        if (tip) stroke.tip = tip.name
        if (brush.opacity < 1) stroke.opacity = brush.opacity
        points = null
        pointer = null
        delete box.dataset.drawing
        host.change(addStroke(host.text(), stroke, tip ?? undefined))
        // The text's change has drawn it (redraw, in this task): the stroke
        // being drawn goes only now.
        redraw()
        pending.removeAttribute('d')
    }
    surface.addEventListener('pointerup', finish)
    surface.addEventListener('pointercancel', finish)
    surface.addEventListener('lostpointercapture', finish)

    // The tip pad: a stroke drawn on it is the tip's outline (its hull).
    let padPoints: [number, number][] | null = null
    const padAt = (event: PointerEvent): [number, number] | null => {
        const matrix = pad.getScreenCTM()
        if (!matrix) return null
        const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
        return [p.x, p.y]
    }
    pad.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || host.refusal()) return
        event.preventDefault()
        const p = padAt(event)
        if (!p) return
        padPoints = [p]
        pad.removeAttribute('data-empty')
        try {
            pad.setPointerCapture?.(event.pointerId)
        } catch {
            // As the sheet's (a synthetic pointer).
        }
        padLine.setAttribute('d', `M${p[0]} ${p[1]}`)
    })
    pad.addEventListener('pointermove', (event) => {
        if (!padPoints) return
        const events = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : []
        for (const each of events.length ? events : [event]) {
            const p = padAt(each)
            if (p) padPoints.push(p)
        }
        padLine.setAttribute('d', `M${padPoints.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}`)
    })
    const padFinish = () => {
        if (!padPoints) return
        const tip = customTip(padPoints)
        padPoints = null
        padLine.removeAttribute('d')
        // A stroke that made no tip (a dot) leaves the pad as it was.
        pad.toggleAttribute('data-empty', !tip && !custom)
        if (!tip) return
        custom = tip
        host.prefs?.remember({ customTip: tip.d })
        brush.tip = tip.name
        showTips()
    }
    pad.addEventListener('pointerup', padFinish)
    pad.addEventListener('pointercancel', padFinish)
    pad.addEventListener('lostpointercapture', padFinish)

    const undoOwn = () => {
        if (host.refusal() || renaming) return
        const change = removeLastStroke(host.text(), host.author())
        if (change) host.change(change)
        redraw()
    }
    surface.addEventListener('keydown', (event) => {
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
            event.preventDefault()
            event.stopPropagation()
            undoOwn()
        }
    })
    panel.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            showPanel(false)
            brushButton.focus()
        }
    })

    redraw()
    markChosen()
    return {
        redraw,
        access,
        focus: () => surface.focus({ preventScroll: true }),
        destroy() {
            if (noticeTimer) clearTimeout(noticeTimer)
            box.replaceChildren()
        },
    }
}

/** A new doodle's file name: `attachments/doodle-<id>.svg`, under
 *  `attachments/` (where pasted images go), the id a short random word so
 *  a name an earlier doodle had (deleted from the note, its file left) is
 *  never taken again. Short, so the tools' row shows it whole at any
 *  width; the note it is drawn in is not in the name (a note named after
 *  a doodle repeated the word). */
export function doodleFileName(_note?: string | null): string {
    return `attachments/doodle-${Math.random().toString(36).slice(2, 8)}.svg`
}
