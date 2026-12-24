// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Merges the version log may make in place of a conflict copy.
 *
 * Two replicas that wrote one file apart get, by default, the log's
 * conflict copy beside the file (versions.ts, "the tie-break"): nobody's
 * work is lost, and a person reconciles the two. Some files are made of
 * parts that are independent by construction, and for those the
 * reconciliation is mechanical: the log merges them itself, as a version
 * whose parents are both sides, and no copy is made.
 *
 * A merge must be a pure function of its three inputs (the fork's bytes,
 * the winning side's, the losing side's), so that every replica holding
 * the same versions makes the same merge version, with the same id (a
 * version's id is a hash of its bytes, path and parents): the merges two
 * replicas make apart are one version once they meet, never a new fork.
 */

/** The three sides of a merge: what both started from (null: the file was
 *  made on both sides apart), the side the tie-break chose, the other. */
export interface MergeSides {
    base: Uint8Array | null
    ours: Uint8Array
    theirs: Uint8Array
}

/** A merge: the merged bytes, or null to keep the conflict copy. */
export type Merge = (path: string, sides: MergeSides) => Uint8Array | null | Promise<Uint8Array | null>

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// ==============================================================================
// Doodles: the union of strokes
// ==============================================================================

// A doodle (the markdown-editor's `/doodle`, its extensions/doodle.ts) is an
// SVG, `data-doodle="1"` on its root, holding one `<path>` per stroke on a
// line of its own, each keyed by `data-author` and `data-t`, and one
// `<defs>` per brush tip, keyed by its `id`. Strokes are only ever added (a
// person's Undo takes away a line of their own), so two replicas' versions
// of one doodle merge as sets of lines: every line either side added since
// the fork is kept, and a line the fork held that one side took away stays
// away (the fork is the delete's record: no tombstone in the file).
//
// The merge reads lines, not SVG: storage knows the doodle's keys and
// nothing else of it, and a line it does not know is kept as a line (the
// editor draws only what its own checks take, so a line kept here is
// never trusted by being kept).

const DOODLE_ROOT = /^<svg\b[^>]*\bdata-doodle="1"/
const STROKE = /^<path\b(?=[^>]*\bdata-author="([^"]*)")(?=[^>]*\bdata-t="([^"]*)")/
const TIP = /^<defs\b[^>]*?\bid="([^"]*)"|^<defs>\s*<path\b[^>]*?\bid="([^"]*)"/

// The merge writes a doodle in its clean form only, whatever the sides
// held (a foreign file's `<script>`, an `on*` attribute, an `<image>`): a
// root with the sheet's attributes, the editor's dark-scheme `<style>`,
// and paths with the doodle's attributes, each value checked and the line
// written again from them. A line that is none of these is not kept (the
// editor's `cleanDoodle` is the same rule, for its own writes).
const ROOT_ATTRS = new Set(['xmlns', 'viewBox', 'width', 'height', 'data-doodle'])
const PATH_ATTRS = new Set(['id', 'data-author', 'data-t', 'data-ink', 'data-tip', 'data-size', 'stroke', 'stroke-width', 'fill', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'd'])
const SAFE_VALUE: Record<string, RegExp> = {
    xmlns: /^http:\/\/www\.w3\.org\/2000\/svg$/,
    d: /^[MLZmlz0-9.\s,-]*$/,
    stroke: /^(#[0-9a-f]{3,8}|none)$/i,
    fill: /^(#[0-9a-f]{3,8}|none)$/i,
}
const PLAIN_VALUE = /^[\w .,#-]{0,64}$/
const STYLE = /^<style>@media \(prefers-color-scheme: dark\) \{[^<>@\\]*\}<\/style>$/
const ELEMENT_ATTR = /([\w:-]+)\s*=\s*"([^"]*)"/g

/** `<tag a="…" …>` written again from its allowed attributes (null: an
 *  attribute not allowed, or a value not plain). */
function rebuilt(tag: string, source: string, allowed: Set<string>, close: string): string | null {
    const parts: string[] = []
    let rest = source
    for (const [whole, name, value] of source.matchAll(ELEMENT_ATTR)) {
        if (!allowed.has(name) || !(SAFE_VALUE[name] ?? PLAIN_VALUE).test(value)) return null
        parts.push(`${name}="${value}"`)
        rest = rest.replace(whole, '')
    }
    // Anything but the attributes taken (an unquoted one, a stray `<`): no.
    if (rest.trim() !== '') return null
    return `<${tag}${parts.length ? ' ' + parts.join(' ') : ''}${close}`
}

function cleanLine(line: string): string | null {
    let m = /^<path\b([^<>]*?)\/>$/.exec(line)
    if (m) return rebuilt('path', m[1], PATH_ATTRS, '/>')
    m = /^<defs>\s*<path\b([^<>]*?)\/>\s*<\/defs>$/.exec(line)
    if (m) {
        const path = rebuilt('path', m[1], PATH_ATTRS, '/>')
        return path ? `<defs>${path}</defs>` : null
    }
    return null
}

interface DoodleLines {
    root: string
    style: string | null
    /** Every keyed line: `s <t> <author>` for a stroke (so keys sort by
     *  time, then author), `d <id>` for a tip. */
    items: Map<string, string>
    newline: boolean
}

function doodleLines(text: string): DoodleLines | null {
    const lines = text.split('\n').map((line) => line.replace(/\r$/, ''))
    const rootIndex = lines.findIndex((line) => line.trim() !== '')
    if (rootIndex < 0 || !DOODLE_ROOT.test(lines[rootIndex].trim())) return null
    const rootTag = /^<svg\b([^<>]*)>$/.exec(lines[rootIndex].trim())
    const root = rootTag ? rebuilt('svg', rootTag[1], ROOT_ATTRS, '>') : null
    // A root with anything else on it is a file this merge is not sure of.
    if (!root) return null
    const out: DoodleLines = { root, style: null, items: new Map(), newline: text.endsWith('\n') }
    for (const raw of lines.slice(rootIndex + 1)) {
        const trimmed = raw.trim()
        if (!trimmed || trimmed === '</svg>') continue
        if (STYLE.test(trimmed)) {
            if (out.style === null) out.style = trimmed
            continue
        }
        // Only the doodle's own lines, written again from what is checked.
        const line = cleanLine(trimmed)
        if (!line) continue
        const stroke = STROKE.exec(line)
        if (stroke) {
            // Zero-padded, so the keys' text order is the strokes' time order.
            const t = Number(stroke[2])
            const key = Number.isFinite(t) && t >= 0 ? `s ${String(Math.round(t)).padStart(16, '0')} ${stroke[1]}` : `s ~ ${stroke[2]} ${stroke[1]}`
            if (!out.items.has(key)) out.items.set(key, line)
            continue
        }
        const tip = TIP.exec(line)
        // A path that is neither a stroke nor a tip is no part of the drawing.
        if (!tip) continue
        const key = `d ${tip[1] ?? tip[2]}`
        if (!out.items.has(key)) out.items.set(key, line)
    }
    return out
}

/**
 * The doodle merge: the union of both sides' strokes and tips, less what
 * one side took away from the fork's; strokes ordered by time, then
 * author (the order they were drawn in, the same on every replica).
 * Null for anything that is not a doodle on both sides.
 */
export function mergeDoodle(path: string, { base, ours, theirs }: MergeSides): Uint8Array | null {
    if (!/\.svg$/i.test(path)) return null
    const a = doodleLines(decoder.decode(ours))
    const b = doodleLines(decoder.decode(theirs))
    if (!a || !b) return null
    const fork = base ? doodleLines(decoder.decode(base)) : null
    const kept = new Map<string, string>()
    for (const side of [a, b]) {
        const other = side === a ? b : a
        for (const [key, line] of side.items) {
            if (kept.has(key)) continue
            // In the fork and gone from either side: taken away.
            if (fork?.items.has(key) && !other.items.has(key)) continue
            kept.set(key, line)
        }
    }
    // Tips first (a stroke names one), then the strokes; each in key order.
    const rank = (key: string) => (key.startsWith('d ') ? 0 : 2)
    const keys = [...kept.keys()].sort((x, y) => rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0))
    const style = a.style ?? b.style
    const lines = [a.root, ...(style ? [style] : []), ...keys.map((key) => kept.get(key)!), '</svg>']
    return encoder.encode(lines.join('\n') + (a.newline ? '\n' : ''))
}

// ==============================================================================
// A note holding doodles
// ==============================================================================

// A doodle's fence in a note holds the drawing's SVG as its body (the
// editor's named fences hold their file's text), so two replicas drawing
// apart change the note too, and the note forks with its doodle. When the
// note's two versions differ only inside doodle fences (or the rest of
// the note changed on one side alone), its doodles' bodies are merged as
// the doodles are, and the note with them; any other difference is a
// person's to reconcile, and keeps the copy.

// A fence is read as CommonMark reads one: an opening line of three or
// more backticks or tildes (three spaces in, or as far as the list item it
// is in: its body must stand as far in), `doodle <file>.svg`
// as its info, and the fence closed by the first line of the same
// character, at least as long, at most three spaces further in, with nothing after
// it but spaces. A doodle whose closing line is not there, or whose body
// does not end in `</svg>`, is a note this merge is not sure of: no merge,
// the copy as before (a lazy match once ran on to the next fence and took
// the prose between into the drawing).
const DOODLE_OPEN = /^ *(`{3,}|~{3,})doodle[ \t]+(\S+\.svg)(?:[ \t][^\n]*)?$/i

interface NoteParts {
    /** The note with each doodle body taken out (a NUL where it stood). */
    rest: string
    /** Each doodle's body with its fence's indentation taken off (`body`),
     *  and that indentation (`indent`: a list item's, say). */
    fences: { file: string; body: string; indent: string }[]
}

/** The note's doodle fences and the rest of it, or null when a doodle's
 *  fence cannot be told for sure. */
function noteParts(text: string): NoteParts | null {
    const fences: NoteParts['fences'] = []
    const lines = text.split('\n')
    const out: string[] = []
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const open = DOODLE_OPEN.exec(line.replace(/\r$/, ''))
        // A backtick fence's info may hold no backtick (CommonMark).
        if (!open || (open[1][0] === '`' && line.slice(line.indexOf('doodle')).includes('`'))) {
            out.push(line)
            continue
        }
        const marker = open[1]
        const indent = /^ */.exec(line)![0]
        const closer = new RegExp(`^ {0,${indent.length + 3}}${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*\\r?$`)
        let end = i + 1
        while (end < lines.length && !closer.test(lines[end])) end++
        if (end >= lines.length) return null
        // A fence in a list item is indented as the item's text is, and so
        // is every line of its body (the editor writes it so). The body is
        // merged without that indentation (the doodle merge writes its lines
        // from column 0) and given it back after: a merged note once lost
        // it, the fence's body left the list, and the editor, reading the
        // note again, built the list anew (the doodle's view with it,
        // dropping the stroke being drawn). A body line short of it is not
        // a body this merge is sure of.
        const bodyLines = lines.slice(i + 1, end)
        if (bodyLines.some((l) => l.trim() !== '' && !l.startsWith(indent))) return null
        const last = [...bodyLines].reverse().find((l) => l.trim() !== '')
        if (last?.trim() !== '</svg>') return null
        fences.push({ file: open[2], indent, body: bodyLines.map((l) => (l.trim() === '' ? '' : l.slice(indent.length)) + '\n').join('') })
        out.push(line, '\0', lines[end])
        i = end
    }
    return { rest: out.join('\n'), fences }
}

/** The note merge: its doodles' bodies merged, the rest taken from the side
 *  that changed it (null when both did, or the doodles do not match up). */
export function mergeNoteDoodles(path: string, { base, ours, theirs }: MergeSides): Uint8Array | null {
    if (!/\.(md|markdown)$/i.test(path)) return null
    const a = noteParts(decoder.decode(ours))
    const b = noteParts(decoder.decode(theirs))
    if (!a || !b || !a.fences.length || a.fences.length !== b.fences.length || a.fences.some((f, i) => f.file !== b.fences[i].file || f.indent !== b.fences[i].indent)) return null
    const fork = base ? noteParts(decoder.decode(base)) : null
    const forkFences = fork && fork.fences.length === a.fences.length && fork.fences.every((f, i) => f.file === a.fences[i].file) ? fork.fences : null
    const rest = a.rest === b.rest ? a.rest : fork && a.rest === fork.rest ? b.rest : fork && b.rest === fork.rest ? a.rest : null
    if (rest === null) return null
    const bodies: string[] = []
    for (let i = 0; i < a.fences.length; i++) {
        const { body: ourBody, indent } = a.fences[i]
        const theirBody = b.fences[i].body
        // Each line given its fence's indentation back, as the editor writes
        // a fence in a list item (an empty line too).
        const indented = (body: string) => body.split('\n').map((l, at, all) => (at === all.length - 1 ? l : indent + l)).join('\n')
        if (ourBody === theirBody) {
            bodies.push(indented(ourBody))
            continue
        }
        const baseBody = forkFences?.[i].body
        const merged = mergeDoodle(a.fences[i].file, { base: baseBody === undefined ? null : encoder.encode(baseBody), ours: encoder.encode(ourBody), theirs: encoder.encode(theirBody) })
        if (!merged) return null
        // The body's empty lines before its closing fence kept as the
        // winning side wrote them (a doodle's text ending in a newline is
        // one such line in the note): the doodle merge ends on `</svg>`.
        const tail = /\n*$/.exec(ourBody)![0]
        bodies.push(indented(decoder.decode(merged).replace(/\n*$/, tail)))
    }
    // Each body ends in its newline; the NUL stands on a line of its own.
    let at = 0
    return encoder.encode(rest.replace(/\0\n/g, () => bodies[at++]))
}

/** The merges a version log makes unless told otherwise: doodles', and
 *  notes whose doodles alone were drawn on apart. */
export const defaultMerge: Merge = (path, sides) => mergeDoodle(path, sides) ?? mergeNoteDoodles(path, sides)
