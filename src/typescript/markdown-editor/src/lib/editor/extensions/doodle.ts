// SPDX-License-Identifier: AGPL-3.0-only
import { UNDO_ICON } from '../ui/icons'

/**
 * Doodles in the note: a ```` ```doodle attachments/plan-doodle-x1y2z.svg ````
 * fence is a drawing, kept in the SVG file it names, that everyone in a
 * live note draws on at once.
 *
 * It is a code block like any other (`ezcodeBlock`, language `doodle`, a
 * file), as a terminal is (terminal.ts): the window's bar and its tab (the
 * file's name in the field), "+" and ×, a group with the fences beside it,
 * folding, and its Markdown, the fence with the file's text as its body,
 * as any named fence has. Codeblock reads and writes the file (through the
 * version log), live mode carries the body in the note's document and its
 * writer writes it through to the file (live/fence-files.ts). Only the
 * node view differs (codeblock.ts): the code is hidden and the drawing is
 * drawn where it stood, from the code's text, and a stroke drawn is a line
 * of that text.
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

/** The tab's glyph and the slash command's: Font Awesome's pencil. */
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

/** The widths, in the sheet's units (some 0.7 px each at a note's width). */
export const WIDTHS: readonly { width: number; label: string }[] = [
    { width: 3, label: 'Fine' },
    { width: 6, label: 'Medium' },
    { width: 12, label: 'Bold' },
]

export interface Stroke {
    /** Who drew it: the start of the device key (live, shared), or the
     *  editor's author. */
    author: string
    /** When, in ms since the epoch: with `author`, the stroke's identity. */
    t: number
    /** An `INKS` name, or `''` for a colour the file gives some other way. */
    ink: string
    /** The file's literal colour (`stroke`). */
    colour: string
    width: number
    /** The path's data: `M x y L x y x y …`, whole units of the sheet. */
    d: string
}

export const strokeKey = (stroke: Pick<Stroke, 'author' | 't'>) => `${stroke.author}/${stroke.t}`

/** A new doodle's file: the sheet, the dark scheme's ink, no strokes. */
export function emptyDoodle(): string {
    return [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${DOODLE_WIDTH} ${DOODLE_HEIGHT}" width="${DOODLE_WIDTH}" height="${DOODLE_HEIGHT}" data-doodle="1">`,
        '<style>@media (prefers-color-scheme: dark) { [data-ink="ink"] { stroke: #e6e6e6 } }</style>',
        '</svg>',
        '',
    ].join('\n')
}

/** Path data the drawing takes from a file: moves and lines in numbers,
 *  nothing else (a peer's file is drawn from its attributes alone, never
 *  put into the page as markup). */
const SAFE_D = /^[MLml0-9.\s,-]+$/
const SAFE_COLOUR = /^#[0-9a-f]{3,8}$/i
const SAFE_WORD = /^[\w-]{1,64}$/

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** A stroke as its line of the file. */
export function strokeMarkup(stroke: Stroke): string {
    return `<path data-author="${escapeAttr(stroke.author)}" data-t="${stroke.t}" data-ink="${escapeAttr(stroke.ink)}" stroke="${escapeAttr(stroke.colour)}" stroke-width="${stroke.width}" fill="none" stroke-linecap="round" stroke-linejoin="round" d="${stroke.d}"/>`
}

const PATH = /<path\b([^>]*?)\/?>/g
const ATTR = /([\w:-]+)\s*=\s*"([^"]*)"/g

/** The strokes of a doodle's text, in the file's order (the order drawn).
 *  A path the drawing cannot take (no author or time, data other than
 *  moves and lines) is skipped, and stays in the file as it is. */
export function parseDoodle(text: string): Stroke[] {
    const strokes: Stroke[] = []
    const seen = new Set<string>()
    for (const match of text.matchAll(PATH)) {
        const attrs: Record<string, string> = {}
        for (const [, name, value] of match[1].matchAll(ATTR)) attrs[name] = value
        const t = Number(attrs['data-t'])
        const author = attrs['data-author'] ?? ''
        const d = attrs.d ?? ''
        if (!SAFE_WORD.test(author) || !Number.isFinite(t) || !SAFE_D.test(d)) continue
        const key = `${author}/${t}`
        if (seen.has(key)) continue
        seen.add(key)
        const ink = INKS.some((i) => i.name === attrs['data-ink']) ? attrs['data-ink'] : ''
        const colour = SAFE_COLOUR.test(attrs.stroke ?? '') ? attrs.stroke : INKS[0].file
        const width = Math.min(64, Math.max(0.5, Number(attrs['stroke-width']) || WIDTHS[1].width))
        strokes.push({ author, t, ink, colour, width, d })
    }
    return strokes
}

/**
 * A doodle's text as a file may hold it: the sheet and its strokes alone,
 * each stroke written again from what `parseDoodle` takes of it (the
 * known attributes, checked). Live mode's writer writes a doodle's file
 * through this (live/fence-files.ts): a peer's client controls the text
 * of the note's fence, and its lines would otherwise reach the sharer's
 * vault as they stand (an `<image onerror>`, a `<foreignObject>`, a
 * `javascript:` link), to be shown later by whatever opens the file. A
 * file this editor wrote is its own clean form: written again unchanged.
 */
export function cleanDoodle(text: string): string {
    const sheet = emptyDoodle().split('\n')
    const lines = [sheet[0], sheet[1], ...parseDoodle(text).map(strokeMarkup), '</svg>']
    return lines.join('\n') + (text.endsWith('\n') ? '\n' : '')
}

/** A change to a doodle's text: CodeMirror's shape. */
export interface TextChange {
    from: number
    to: number
    insert: string
}

/** The change that adds `stroke`: its line before the last `</svg>` (so
 *  two added at once are two insertions at one place, both kept). An
 *  empty doodle gets the sheet around it; text with no `</svg>` (a file
 *  cut short elsewhere) gets the line at its end, nothing of it taken. */
export function addStroke(text: string, stroke: Stroke): TextChange {
    const line = strokeMarkup(stroke) + '\n'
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
 *  of theirs), its whole line; null when they have none. */
export function removeLastStroke(text: string, author: string): TextChange | null {
    let best: { from: number; to: number; t: number } | null = null
    for (const match of text.matchAll(PATH)) {
        const attrs: Record<string, string> = {}
        for (const [, name, value] of match[1].matchAll(ATTR)) attrs[name] = value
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
export function pathData(points: readonly (readonly [number, number])[]): string {
    const [first, ...rest] = points
    const xy = ([x, y]: readonly [number, number]) => `${Math.round(x)} ${Math.round(y)}`
    return `M${xy(first)}L${(rest.length ? rest : [first]).map(xy).join(' ')}`
}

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

/**
 * Draw a doodle into `box` from `host`'s text, and take pointer strokes on
 * it. The surface is an SVG in the sheet's coordinates; a stroke being
 * drawn is a path of its own until it is let go, then a line of the text,
 * drawn from there as every other stroke (in the same task, so the stroke
 * never blinks). Under the sheet, a row of tools: the inks, the widths,
 * and Undo (⌘Z / Ctrl+Z on the sheet), which takes away this author's
 * last stroke only.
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
    pending.setAttribute('fill', 'none')
    pending.setAttribute('stroke-linecap', 'round')
    pending.setAttribute('stroke-linejoin', 'round')
    surface.append(strokesLayer, pending)

    // The tools: the inks and widths as radio rows (one chosen), Undo, and
    // the line a refusal says (hidden until a press is refused).
    let ink = INKS[0]
    let width = WIDTHS[1]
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
    const inkButtons = INKS.map((each) => {
        const b = button(each.label, 'ezco-mde-doodle-ink', () => choose(each, width))
        b.dataset.ink = each.name
        return b
    })
    const widthButtons = WIDTHS.map((each) => {
        const b = button(`${each.label} line`, 'ezco-mde-doodle-width', () => choose(ink, each))
        b.dataset.width = String(each.width)
        return b
    })
    const undo = button('Undo your last stroke', 'ezco-mde-doodle-undo', () => undoOwn())
    undo.innerHTML = UNDO_ICON
    const notice = document.createElement('span')
    notice.className = 'ezco-mde-doodle-notice'
    notice.hidden = true
    const group = (label: string, items: HTMLElement[]) => {
        const g = document.createElement('span')
        g.className = 'ezco-mde-doodle-group'
        g.setAttribute('role', 'radiogroup')
        g.setAttribute('aria-label', label)
        g.append(...items)
        return g
    }
    tools.append(group('Ink', inkButtons), group('Width', widthButtons), undo, notice)
    box.replaceChildren(surface, tools)

    const choose = (nextInk: (typeof INKS)[number], nextWidth: (typeof WIDTHS)[number]) => {
        ink = nextInk
        width = nextWidth
        for (const b of inkButtons) b.setAttribute('aria-checked', String(b.dataset.ink === ink.name))
        for (const b of widthButtons) b.setAttribute('aria-checked', String(Number(b.dataset.width) === width.width))
        inkButtons.forEach((b) => b.setAttribute('role', 'radio'))
        widthButtons.forEach((b) => b.setAttribute('role', 'radio'))
        pending.dataset.ink = ink.name
        pending.setAttribute('stroke-width', String(width.width))
    }
    choose(ink, width)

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
                el = document.createElementNS(SVG_NS, 'path')
                el.setAttribute('fill', 'none')
                el.setAttribute('stroke-linecap', 'round')
                el.setAttribute('stroke-linejoin', 'round')
                el.setAttribute('d', stroke.d)
                el.setAttribute('stroke-width', String(stroke.width))
                el.dataset.author = stroke.author
                el.dataset.t = String(stroke.t)
                // An ink of the palette is drawn in the chrome's colour
                // (styles.ts); any other in the file's own.
                if (stroke.ink) el.dataset.ink = stroke.ink
                else el.style.stroke = stroke.colour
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
    }

    // A reader who may not draw is offered no tools (a press says why).
    // Asked again by the host whenever that may change (a share's role
    // learnt, the input held while live mode starts).
    const access = () => {
        const readOnly = host.refusal() !== null
        if (box.hasAttribute('data-read-only') !== readOnly) box.toggleAttribute('data-read-only', readOnly)
    }

    // ── Drawing ────────────────────────────────────────────────────────
    let points: [number, number][] | null = null
    let pointer: number | null = null
    const at = (event: PointerEvent): [number, number] | null => {
        const matrix = surface.getScreenCTM()
        if (!matrix) return null
        const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
        return [Math.min(DOODLE_WIDTH, Math.max(0, p.x)), Math.min(DOODLE_HEIGHT, Math.max(0, p.y))]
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
        surface.focus({ preventScroll: true })
        const refused = host.refusal()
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
        const p = at(event)
        if (!p || host.reading()) return
        points = [p]
        pointer = event.pointerId
        surface.setPointerCapture?.(event.pointerId)
        pending.setAttribute('d', pathData(points))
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
        pending.setAttribute('d', pathData(points))
    })
    let lastT = 0
    const finish = (event: PointerEvent) => {
        if (!points || event.pointerId !== pointer) return
        const stroke: Stroke = {
            author: host.author(),
            // Unique per author: two strokes in one millisecond are two.
            t: (lastT = Math.max(Date.now(), lastT + 1)),
            ink: ink.name,
            colour: ink.file,
            width: width.width,
            d: pathData(points),
        }
        points = null
        pointer = null
        delete box.dataset.drawing
        host.change(addStroke(host.text(), stroke))
        // The text's change has drawn it (redraw, in this task): the stroke
        // being drawn goes only now.
        redraw()
        pending.removeAttribute('d')
    }
    surface.addEventListener('pointerup', finish)
    surface.addEventListener('pointercancel', finish)
    surface.addEventListener('lostpointercapture', finish)

    const undoOwn = () => {
        if (host.refusal()) return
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

    redraw()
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
 *  never taken again. Short, so the window's tab shows it whole (its
 *  field stops at 28ch); the note it is drawn in is not in the name (a
 *  note named after a doodle repeated the word). */
export function doodleFileName(_note?: string | null): string {
    return `attachments/doodle-${Math.random().toString(36).slice(2, 8)}.svg`
}
