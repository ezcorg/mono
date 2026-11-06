// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// What an entry of the history changed, drawn as suggestions are
// ==============================================================================
//
// A history entry is two texts of the note, before and after. It is shown
// as live mode shows a suggestion (live/workspace.ts): the note as it was,
// what the entry took out struck in the danger colour, what it put in
// drawn where it went, tinted, as the structure it is (inline inside a
// paragraph; whole blocks as blocks; code inside a fence by the code block
// itself). A suggestion has one stretch; an entry may have several (a word
// changed at the top, a paragraph added at the end), so the two documents
// are compared block by block first (a longest common subsequence of the
// children, recursing into a pair of the same container), then, inside a
// pair of textblocks, word by word, and each difference is a region.

import { Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { diffArrays } from 'diff'
import { CODE_SUGGESTION, type CodeSuggestionSpec } from './code-inner'
import { codeDiff, suggestionSerializer } from '../live/workspace'
import { WORD_TOKENS } from './history'

const FENCE = 'ezcodeBlock'

/** One difference: `from`–`to` of the earlier document taken out (struck),
 *  `content` of the later put in at `to`. */
export interface Region {
    shape: 'inline' | 'block' | 'code'
    from: number
    to: number
    content: Fragment
    /** For `code`: the fence's text after. */
    code?: string
}

/** Comparing more than this many pairs of children (or words) at once takes
 *  the whole stretch as one difference instead. */
const MAX_PAIRS = 400_000

// ------------------------------------------------------------------------------
// Blocks
// ------------------------------------------------------------------------------

/** How alike two blocks' texts are (0 to 1): their common start and end
 *  against the longer. Cheap, and enough to pair a paragraph edited with
 *  its earlier self rather than with its neighbour. */
function likeness(a: PMNode, b: PMNode): number {
    const x = a.textContent
    const y = b.textContent
    if (!x.length && !y.length) return 1
    let start = 0
    while (start < x.length && start < y.length && x[start] === y[start]) start++
    let end = 0
    while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++
    return (start + end) / Math.max(x.length, y.length)
}

/** Children of `a` (whose content starts at `posA`) against those of `b`. */
function diffChildren(a: PMNode, b: PMNode, posA: number, posB: number, out: Region[]): void {
    const ca: PMNode[] = []
    const cb: PMNode[] = []
    a.forEach((node) => ca.push(node))
    b.forEach((node) => cb.push(node))
    // Positions of each child's start.
    const startsA: number[] = []
    const startsB: number[] = []
    ca.reduce((at, node) => (startsA.push(at), at + node.nodeSize), posA)
    cb.reduce((at, node) => (startsB.push(at), at + node.nodeSize), posB)
    const endA = posA + a.content.size
    const startA = (i: number) => (i < ca.length ? startsA[i] : endA)

    // Equal children paired first; what lies between is a gap of each side.
    const gaps: { i0: number; i1: number; j0: number; j1: number }[] = []
    if (ca.length * cb.length > MAX_PAIRS) {
        gaps.push({ i0: 0, i1: ca.length, j0: 0, j1: cb.length })
    } else {
        let i = 0
        let j = 0
        let gap: { i0: number; i1: number; j0: number; j1: number } | null = null
        for (const change of diffArrays(ca, cb, { comparator: (x, y) => x.eq(y) })) {
            const n = change.count ?? change.value.length
            if (!change.added && !change.removed) {
                if (gap) gaps.push(gap)
                gap = null
                i += n
                j += n
                continue
            }
            gap ??= { i0: i, i1: i, j0: j, j1: j }
            if (change.removed) gap.i1 = i += n
            else gap.j1 = j += n
        }
        if (gap) gaps.push(gap)
    }

    for (const { i0, i1, j0, j1 } of gaps) {
        // Inside a gap, blocks of one type alike enough are one block
        // changed: compared within. The rest is taken out or put in whole.
        const left = ca.slice(i0, i1)
        const right = cb.slice(j0, j1)
        const pairs = left.length * right.length > MAX_PAIRS ? [] : pairUp(left, right)
        let i = 0
        let j = 0
        const flush = (iTo: number, jTo: number) => {
            if (iTo === i && jTo === j) return
            const from = startA(i0 + i)
            const to = startA(i0 + iTo)
            const content = b.content.cut(startsB[j0 + j] - posB, (jTo + j0 < cb.length ? startsB[j0 + jTo] : posB + b.content.size) - posB)
            out.push({ shape: 'block', from, to, content })
            i = iTo
            j = jTo
        }
        for (const [pi, pj] of pairs) {
            flush(pi, pj)
            changedBlock(ca[i0 + pi], cb[j0 + pj], startA(i0 + pi), startsB[j0 + pj], out)
            i = pi + 1
            j = pj + 1
        }
        flush(left.length, right.length)
    }
}

/** Pairs (an increasing match) of blocks of one type alike enough. */
function pairUp(left: PMNode[], right: PMNode[]): [number, number][] {
    const alike = (x: PMNode, y: PMNode) => x.type === y.type && (x.isTextblock ? likeness(x, y) >= 0.3 || x.type.name === FENCE : true)
    const out: [number, number][] = []
    for (const change of matchOrder(left, right, alike)) out.push(change)
    return out
}

/** A longest increasing matching of `left` to `right` under `alike`. */
function matchOrder(left: PMNode[], right: PMNode[], alike: (x: PMNode, y: PMNode) => boolean): [number, number][] {
    const out: [number, number][] = []
    let i = 0
    let j = 0
    for (const change of diffArrays(left, right, { comparator: alike })) {
        const n = change.count ?? change.value.length
        if (!change.added && !change.removed) {
            for (let k = 0; k < n; k++) out.push([i + k, j + k])
            i += n
            j += n
        } else if (change.removed) i += n
        else j += n
    }
    return out
}

/** One block changed: its two versions start at `posA` and `posB`. */
function changedBlock(a: PMNode, b: PMNode, posA: number, posB: number, out: Region[]): void {
    if (a.type.name === FENCE || a.type.spec.code) {
        // A fence's code: drawn by the code block, as a suggestion's is.
        if (a.textContent !== b.textContent || !a.sameMarkup(b)) {
            if (!a.sameMarkup(b) && a.attrs.file !== b.attrs.file) out.push({ shape: 'block', from: posA, to: posA + a.nodeSize, content: Fragment.from(b) })
            else out.push({ shape: 'code', from: posA + 1, to: posA + 1 + a.content.size, content: b.content, code: b.textContent })
        }
        return
    }
    if (a.isTextblock && b.isTextblock) {
        if (!a.sameMarkup(b)) {
            out.push({ shape: 'block', from: posA, to: posA + a.nodeSize, content: Fragment.from(b) })
            return
        }
        diffInline(a, b, posA + 1, posB + 1, out)
        return
    }
    if (a.isLeaf || b.isLeaf || !a.sameMarkup(b)) {
        out.push({ shape: 'block', from: posA, to: posA + a.nodeSize, content: Fragment.from(b) })
        return
    }
    diffChildren(a, b, posA + 1, posB + 1, out)
}

// ------------------------------------------------------------------------------
// Words
// ------------------------------------------------------------------------------

/** A textblock's content as words and spaces (each with its marks), and
 *  inline nodes, with where each starts. */
function tokens(block: PMNode, pos: number): { key: string; from: number; to: number }[] {
    const out: { key: string; from: number; to: number }[] = []
    block.forEach((node, offset) => {
        const at = pos + offset
        const marks = node.marks.map((mark) => `${mark.type.name}${JSON.stringify(mark.attrs)}`).join(',')
        if (!node.isText) {
            out.push({ key: `\u0000${node.type.name}${JSON.stringify(node.attrs)}${node.textContent}|${marks}`, from: at, to: at + node.nodeSize })
            return
        }
        for (const match of node.text!.matchAll(WORD_TOKENS)) {
            out.push({ key: `${match[0]}|${marks}`, from: at + match.index!, to: at + match.index! + match[0].length })
        }
    })
    return out
}

function diffInline(a: PMNode, b: PMNode, posA: number, posB: number, out: Region[]): void {
    const ta = tokens(a, posA)
    const tb = tokens(b, posB)
    const endA = posA + a.content.size
    const endB = posB + b.content.size
    if (ta.length * tb.length > MAX_PAIRS) {
        out.push({ shape: 'inline', from: posA, to: endA, content: b.content })
        return
    }
    let i = 0
    let j = 0
    let open: { i0: number; j0: number } | null = null
    const close = () => {
        if (!open) return
        const from = open.i0 < ta.length ? ta[open.i0].from : endA
        const to = i < ta.length ? ta[i].from : endA
        const bFrom = open.j0 < tb.length ? tb[open.j0].from : endB
        const bTo = j < tb.length ? tb[j].from : endB
        out.push({ shape: 'inline', from, to, content: b.content.cut(bFrom - posB, bTo - posB) })
        open = null
    }
    for (const change of diffArrays(ta, tb, { comparator: (x, y) => x.key === y.key })) {
        const n = change.count ?? change.value.length
        if (!change.added && !change.removed) {
            close()
            i += n
            j += n
            continue
        }
        open ??= { i0: i, j0: j }
        if (change.removed) i += n
        else j += n
    }
    close()
}

/** Where `after` differs from `before`, as regions of `before`, in order. */
export function diffDocs(before: PMNode, after: PMNode): Region[] {
    const out: Region[] = []
    diffChildren(before, after, 0, 0, out)
    return out.sort((x, y) => x.from - y.from || x.to - y.to)
}

// ------------------------------------------------------------------------------
// The drawing
// ------------------------------------------------------------------------------

/** A properties block's change: its lines after, those put in marked,
 *  those taken out struck in place. */
function propertiesCard(before: string, after: string, tag: Record<string, string>): HTMLElement {
    const card = document.createElement('div')
    card.className = 'ezco-mde-suggestion-fence ezco-mde-suggestion-ins is-block ezco-mde-suggestion-properties'
    card.contentEditable = 'false'
    for (const [name, value] of Object.entries(tag)) card.setAttribute(name, value)
    const head = document.createElement('div')
    head.className = 'ezco-mde-suggestion-fence-head'
    const name = document.createElement('span')
    name.className = 'ezco-mde-suggestion-fence-name'
    name.textContent = 'properties'
    head.append(name)
    const code = document.createElement('pre')
    code.className = 'ezco-mde-suggestion-fence-code'
    const was = new Set(before.split('\n'))
    const now = new Set(after.split('\n'))
    const lines = [...after.split('\n').map((line) => ({ line, kind: was.has(line) ? '' : 'is-changed' })), ...before.split('\n').filter((line) => !now.has(line)).map((line) => ({ line, kind: 'ezco-mde-suggestion-del' }))]
    lines.forEach(({ line, kind }, i) => {
        if (i > 0) code.append('\n')
        const span = document.createElement('span')
        span.textContent = line
        if (kind) span.className = kind
        code.append(span)
    })
    card.append(head, code)
    return card
}

/**
 * The regions drawn over `before` (the document shown) as suggestions are:
 * taken out struck (`ezco-mde-suggestion-del`, blocks by node decoration),
 * put in as widgets after it (`ezco-mde-suggestion-ins`, whole blocks drawn
 * as the blocks they are), code by the fence's code block. Every drawn part
 * carries `data-history` (the region's index) for the panel's stepping.
 */
export function historyDecorations(before: PMNode, regions: Region[], schema: Schema, title: string): DecorationSet {
    const serializer = suggestionSerializer(schema, [])
    const decorations: Decoration[] = []
    regions.forEach((region, index) => {
        const tag = { 'data-history': String(index), title }
        if (region.shape === 'code') {
            const $at = before.resolve(region.from)
            const fence = $at.parent
            if (fence.type.name !== FENCE) {
                // The properties (front matter): their text is hidden at
                // rest (a line stands in), so a change in them is drawn as
                // live mode draws a suggestion there: a card after the
                // block, the properties as they read after, the lines put
                // in marked and those taken out struck.
                decorations.push(Decoration.widget($at.after(), () => propertiesCard(fence.textContent, region.code ?? '', tag), { side: 1, key: `history-props-${index}`, ignoreSelection: true }))
                return
            }
            const parts = codeDiff(fence.textContent, region.code ?? '')
            parts.forEach((part, k) => {
                const signature = `history-${index}-${k}-${part.from}-${part.to}-${part.insert.length}`
                const spec: CodeSuggestionSpec = { id: `history-${index}`, length: part.to - part.from, insert: part.insert, attributes: tag, signature }
                decorations.push(Decoration.widget(region.from + part.to, () => document.createElement('span'), { side: 1, key: signature, ignoreSelection: true, [CODE_SUGGESTION]: spec }))
            })
            return
        }
        if (region.shape === 'inline') {
            if (region.to > region.from) decorations.push(Decoration.inline(region.from, region.to, { class: 'ezco-mde-suggestion-del', ...tag }))
            if (region.content.size > 0) {
                decorations.push(Decoration.widget(region.to, () => {
                    const ins = document.createElement('span')
                    ins.className = 'ezco-mde-suggestion-ins'
                    ins.contentEditable = 'false'
                    for (const [name, value] of Object.entries(tag)) ins.setAttribute(name, value)
                    ins.append(serializer.serializeFragment(region.content))
                    return ins
                }, { side: 1, key: `history-ins-${index}`, ignoreSelection: true }))
            }
            return
        }
        before.nodesBetween(region.from, region.to, (node, pos) => {
            if (pos < region.from) return true
            // An empty paragraph (the empty note a first version follows)
            // is nothing taken out.
            if (node.isTextblock && node.content.size === 0) return false
            decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'ezco-mde-suggestion-del is-block', ...tag }))
            return false
        })
        let k = 0
        region.content.forEach((node) => {
            const i = k++
            decorations.push(Decoration.widget(region.to, () => {
                let dom = serializer.serializeNode(node) as HTMLElement
                if (/^(HR|IMG|BR)$/.test(dom.tagName) || dom.nodeType !== 1) {
                    const wrap = document.createElement('div')
                    wrap.append(dom)
                    dom = wrap
                }
                dom.classList.add('ezco-mde-suggestion-ins', 'is-block')
                dom.contentEditable = 'false'
                for (const [name, value] of Object.entries(tag)) dom.setAttribute(name, value)
                return dom
            }, { side: 1 + i, key: `history-block-${index}-${i}`, ignoreSelection: true }))
        })
    })
    return DecorationSet.create(before, decorations)
}
