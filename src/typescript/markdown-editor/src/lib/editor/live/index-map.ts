// SPDX-License-Identifier: AGPL-3.0-only
import type { Mark, Node as PMNode, Schema } from '@tiptap/pm/model'
import { next as am } from '@automerge/automerge/slim'
import { pmDocFromSpans, type SchemaAdapter } from '@automerge/prosemirror'
import { AUTOMERGE_ATTRS, immutable, markValue, parseMarkValue, plain } from './automerge-adapter'

// ==============================================================================
// The document as Automerge's rich text holds it, computed from ProseMirror
// ==============================================================================
//
// With every node a block of its own (`AutomergeSchema`'s default), the
// Automerge text of a note is a function of its ProseMirror document: one
// *unit* per node (its block marker, at the node's opening token) and one
// per character, in document order; closing tokens have none. So the
// Automerge index of a ProseMirror position is the number of units before
// it, which needs no call into Automerge at all:
//
//     amIndex(pos) = Σ over the ancestors of pos: 1 (its marker, the doc
//                    excepted) + the units of the siblings before it
//                    + the offset into a text node
//
// A node's unit count is cached by node (`WeakMap`): ProseMirror shares
// every unchanged node between a document and the next, so after an edit
// only the path from the root to the edit is counted again. This is the
// incremental index map: no `spans` per keystroke, which is what cost the
// published binding 30 to 149 ms (docs/agent-2026-10-26/a-bakeoff.md).
//
// The same walk produces the units of a range (`collect`), which is how a
// local change becomes Automerge operations (`diffOps`: the two documents'
// units over the range that changed, compared) and how a remote change
// becomes a ProseMirror transaction (`regionFromPatches`: the units of the
// top-level blocks a patch touches, the patches applied to them, read back
// with the binding's `pmDocFromSpans`).

/** A character, with its marks as Automerge holds them (name → value). */
export interface TextUnit {
    kind: 't'
    ch: string
    marks: Record<string, am.MarkValue>
    /** The marks, as a string to compare. */
    key: string
}

/** A block marker: a node's type, its ancestors' types, its attrs. */
export interface BlockUnit {
    kind: 'b'
    type: string
    parents: string[]
    attrs: Record<string, any>
    isEmbed: boolean
    key: string
}

export type Unit = TextUnit | BlockUnit

/** What the units need from the schema: the marks' Automerge values and
 *  whether a mark extends over text typed at its end. */
export interface UnitSchema {
    schema: Schema
    inclusive: (mark: string) => boolean
    /** Expand config for `updateSpans` and `mark`: `after` for an
     *  inclusive mark, as ProseMirror extends it; `none` otherwise. */
    expand: (mark: string) => 'after' | 'none'
}

export function unitSchema(schema: Schema): UnitSchema {
    const inclusive = (mark: string) => schema.marks[mark]?.spec.inclusive !== false
    return { schema, inclusive, expand: (mark) => (inclusive(mark) ? 'after' : 'none') }
}

const internal = new Set<string>(AUTOMERGE_ATTRS)

/** The marks of a text node as Automerge names them. */
export function amMarks(marks: readonly Mark[]): Record<string, am.MarkValue> {
    const out: Record<string, am.MarkValue> = {}
    for (const mark of marks) {
        if (mark.type.name === 'unknownMark') {
            for (const [name, value] of Object.entries(mark.attrs.unknownMarks ?? {})) out[name.startsWith(UNREADABLE) ? name.slice(UNREADABLE.length) : name] = value as am.MarkValue
        }
        else out[mark.type.name] = markValue(mark)
    }
    return out
}

const marksKey = (marks: Record<string, unknown>) => JSON.stringify(Object.keys(marks).sort().map((name) => [name, marks[name]]))

/**
 * Inline nodes with content held as an embed, their text in an attr: the
 * content of an inline node has no end in Automerge's model (a marker
 * opens a node, the next marker closes it), so `$x$` read back swallowed
 * the rest of its paragraph. As an embed with the TeX in `tex` and no text
 * after its marker, a region read back is the region written. The price:
 * an edit inside the formula replaces the attr whole (no character merge
 * inside one formula).
 */
export const EMBEDDED_TEXT: Record<string, string> = { mathInline: 'tex' }
const embedsText = (node: PMNode) => !node.isText && node.isInline && EMBEDDED_TEXT[node.type.name] !== undefined

/** A node's marker: what `pmNodeToSpans` writes for it (the attrs the
 *  binding keeps left out, the ones the schema does not know merged in). */
export function blockUnit(node: PMNode, parents: string[]): BlockUnit {
    if (node.attrs.unknownBlock) {
        const block = node.attrs.unknownBlock
        return makeBlock(String(block.type), (block.parents ?? []).map(String), { ...block.attrs }, !!block.isEmbed)
    }
    const attrs: Record<string, any> = {}
    for (const [key, value] of Object.entries(node.attrs)) if (!internal.has(key)) attrs[key] = value === undefined ? null : value
    if (node.attrs.unknownAttrs) Object.assign(attrs, node.attrs.unknownAttrs)
    if (embedsText(node)) {
        attrs[EMBEDDED_TEXT[node.type.name]] = node.textContent
        if (node.marks.length > 0) attrs[EMBED_MARKS] = amMarks(node.marks)
        return makeBlock(node.type.name, parents, attrs, true)
    }
    const embed = node.isInline && node.isLeaf
    if (embed && node.marks.length > 0) attrs[EMBED_MARKS] = amMarks(node.marks)
    return makeBlock(node.type.name, parents, attrs, embed)
}

/**
 * An inline node's marks, carried in its marker's attrs (name → the
 * mark's Automerge value): Automerge's marks are over characters, and an
 * inline node (a wikilink, an image, a formula) is one marker with no
 * character, so `**[[link]]**` came back from a peer as `**` `[[link]]`
 * `**`, the bold lost (the bake-off's known loss, and the components
 * suite's "a bold wikilink"). Read back by `fromSpans`.
 */
export const EMBED_MARKS = '$marks'

function makeBlock(type: string, parents: string[], attrs: Record<string, any>, isEmbed: boolean): BlockUnit {
    const sorted = Object.keys(attrs).sort().map((key) => [key, attrs[key]])
    return { kind: 'b', type, parents, attrs, isEmbed, key: JSON.stringify([type, parents, sorted, isEmbed]) }
}

// ------------------------------------------------------------------------------
// A marker's attributes changed in place
// ------------------------------------------------------------------------------
//
// Automerge's `updateBlock` puts a new marker where the old one stood (it
// deletes the old element and inserts another). Text another replica typed
// at the same place meanwhile (the end of the block before: the host
// retyping task A while a joiner ticked task B) is ordered against the new
// marker by op id, and came after it when the ticker's id won: the host's
// words were drawn as a paragraph of task B, the two tasks one ticked item
// on both sides (critic5-first-click-other-made-twin, the twin cases of m4;
// block-merge.test.ts). A change of attributes alone (the same type,
// parents and kind) is written into the marker's own `attrs` map instead,
// so the marker, and whatever was typed beside it, stay where they are.
// A value that is not a scalar (an object, a list) goes through
// `updateBlock` as before.

const AM_STATE = Symbol.for('_am_meta')
const AM_CLEAR_CACHE = Symbol.for('_am_clearCache')

type Scalar = string | number | boolean | null

/** A marker attribute's Automerge value as a scalar, or undefined when it
 *  is not one. */
function scalarOf(value: unknown): Scalar | undefined {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
    if (value instanceof am.ImmutableString) return value.val
    return undefined
}

/** Update the marker at `index` from `was` to `now`: in place when only
 *  scalar attributes changed (above), else by `updateBlock`. */
export function updateMarker(doc: any, index: number, was: BlockUnit, now: BlockUnit): void {
    const block = amBlock(now)
    const sameBlock = was.type === now.type && was.isEmbed === now.isEmbed && JSON.stringify(was.parents) === JSON.stringify(now.parents)
    if (sameBlock) {
        try {
            const handle = Reflect.get(doc, AM_STATE)?.handle
            const text = am.getObjectId(doc, PATH[0])
            const element = handle && text ? handle.getWithType(text, index) : null
            const attrs = element?.[0] === 'map' ? handle.getWithType(element[1], 'attrs') : null
            const next = block.attrs as Record<string, unknown>
            const values = Object.entries(next).map(([key, value]) => [key, scalarOf(value)] as const)
            if (attrs?.[0] === 'map' && values.every(([, value]) => value !== undefined)) {
                Reflect.set(doc, AM_CLEAR_CACHE, true)
                for (const key of handle.keys(attrs[1]) as string[]) if (!(key in next)) handle.delete(attrs[1], key)
                for (const [key, value] of values) {
                    const before = handle.getWithType(attrs[1], key)
                    if (before && before[0] !== 'map' && before[0] !== 'list' && before[0] !== 'text' && before[1] === value) continue
                    handle.put(attrs[1], key, value as Scalar)
                }
                return
            }
        } catch {
            // (the document's internals not as expected: the public way)
        }
    }
    am.updateBlock(doc, PATH, index, block)
}

/** A block as `splitBlock`/`updateBlock` take it: strings immutable (see
 *  `markerAttrs` in automerge-adapter.ts for why). */
export function amBlock(unit: BlockUnit): Record<string, am.MaterializeValue> {
    const attrs = immutable(unit.attrs) as Record<string, am.MaterializeValue>
    const block: Record<string, am.MaterializeValue> = {
        type: new am.ImmutableString(unit.type),
        parents: unit.parents.map((parent) => new am.ImmutableString(parent)),
        attrs,
    }
    if (unit.isEmbed) block.isEmbed = true
    return block
}

// ------------------------------------------------------------------------------
// Counting units
// ------------------------------------------------------------------------------

const sizes = new WeakMap<PMNode, number>()
const prefixes = new WeakMap<PMNode, number[]>()

/** The units of a node: its marker (none for the doc) and all inside it. */
export function amSize(node: PMNode): number {
    if (node.isText) return node.text!.length
    if (embedsText(node)) return 1
    let size = sizes.get(node)
    if (size === undefined) {
        size = node.type.name === 'doc' ? 0 : 1
        for (let i = 0; i < node.childCount; i++) size += amSize(node.child(i))
        sizes.set(node, size)
    }
    return size
}

/** The units of a node's children before each child (and the total last). */
export function prefix(node: PMNode): number[] {
    let sums = prefixes.get(node)
    if (!sums) {
        sums = [0]
        for (let i = 0; i < node.childCount; i++) sums.push(sums[i] + amSize(node.child(i)))
        prefixes.set(node, sums)
    }
    return sums
}

/** The Automerge index of a ProseMirror position: the units before it. */
export function amIndex(doc: PMNode, pos: number): number {
    const $pos = doc.resolve(pos)
    let index = 0
    for (let depth = 0; depth <= $pos.depth; depth++) {
        // Inside a node held as one embed: the embed's own index.
        if (depth > 0 && embedsText($pos.node(depth))) return index
        if (depth > 0) index += 1
        index += prefix($pos.node(depth))[$pos.index(depth)]
    }
    return index + $pos.textOffset
}

/**
 * The ProseMirror position of the unit at Automerge index `index`: before
 * the character, or before the node whose marker it is (`amIndex`'s
 * inverse). Past the end, the end of the document.
 */
export function pmPosition(doc: PMNode, index: number): number {
    let node = doc
    let start = 0 // where `node`'s content starts
    let left = index
    for (;;) {
        let pos = start
        let descended = false
        for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i)
            const size = amSize(child)
            if (left < size) {
                if (child.isText) return pos + left
                if (left === 0 || child.isLeaf || embedsText(child)) return pos
                node = child
                start = pos + 1
                left -= 1
                descended = true
                break
            }
            left -= size
            pos += child.nodeSize
        }
        if (!descended) return start + node.content.size
    }
}

/** The units of `[from, to)`: a marker for every node opening in it,
 *  every character in it, each marker naming its ancestors. */
export function collect(doc: PMNode, from: number, to: number): Unit[] {
    const out: Unit[] = []
    const walk = (parent: PMNode, contentStart: number, parents: string[]) => {
        for (let i = 0, offset = 0; i < parent.childCount; i++) {
            const child = parent.child(i)
            const start = contentStart + offset
            const end = start + child.nodeSize
            offset += child.nodeSize
            if (end <= from) continue
            if (start >= to) break
            if (child.isText) {
                const marks = amMarks(child.marks)
                const key = marksKey(marks)
                const text = child.text!
                for (let k = Math.max(from, start) - start; k < Math.min(to, end) - start; k++) out.push({ kind: 't', ch: text[k], marks, key })
            } else {
                if (start >= from) out.push(blockUnit(child, parents))
                if (!child.isLeaf && !embedsText(child)) walk(child, start + 1, [...parents, child.type.name])
            }
        }
    }
    walk(doc, 0, [])
    return out
}

/** Units as Automerge spans (`updateSpans` and `pmDocFromSpans` take them). */
export function toSpans(units: Unit[]): am.Span[] {
    const spans: am.Span[] = []
    for (const unit of units) {
        if (unit.kind === 'b') {
            spans.push({ type: 'block', value: amBlock(unit) } as am.Span)
            continue
        }
        const last = spans[spans.length - 1] as any
        if (last?.type === 'text' && last.key === unit.key) last.value += unit.ch
        else spans.push({ type: 'text', value: unit.ch, marks: unit.marks, key: unit.key } as any)
    }
    for (const span of spans as any[]) {
        if (span.type !== 'text') continue
        delete span.key
        if (Object.keys(span.marks).length === 0) delete span.marks
    }
    return spans
}

// ------------------------------------------------------------------------------
// A local change: two documents in, Automerge operations out
// ------------------------------------------------------------------------------

/** An operation on the Automerge document, run inside `change`. */
export type Op = (doc: unknown) => void

const PATH = ['text']

/** The last unit of a node's subtree, if it is a character (its marks matter). */
function lastText(node: PMNode | null | undefined): TextUnit | null {
    while (node && !node.isText) {
        if (node.isLeaf || node.childCount === 0) return null
        node = node.lastChild
    }
    if (!node) return null
    const marks = amMarks(node.marks)
    return { kind: 't', ch: node.text![node.text!.length - 1], marks, key: marksKey(marks) }
}

/** The unit just before and just after a position, where they are characters. */
function neighbours(doc: PMNode, pos: number): { before: TextUnit | null; after: TextUnit | null } {
    const $pos = doc.resolve(pos)
    const before = $pos.nodeBefore ? lastText($pos.nodeBefore) : null
    const next = $pos.nodeAfter
    let after: TextUnit | null = null
    if (next?.isText) {
        const marks = amMarks(next.marks)
        after = { kind: 't', ch: next.text![0], marks, key: marksKey(marks) }
    }
    return { before, after }
}

/**
 * The operations that turn the Automerge text of `before` into that of
 * `after`: the range that changed (ProseMirror's own diff of two documents,
 * which skips shared nodes), its units on both sides, a common prefix and
 * suffix trimmed, and the middle written as:
 *
 * - the same characters both sides (a mark added or taken off, a node
 *   wrapped, lifted, split, joined or given new attrs): markers updated,
 *   inserted or deleted between the characters, marks set on characters,
 *   so the characters keep their identity (and a concurrent edit to them
 *   survives);
 * - otherwise: the old middle deleted and the new one inserted, a marker
 *   at a time and a run of characters at a time, each run's marks made
 *   what ProseMirror has (Automerge gives typed text the marks it extends
 *   over it: an inclusive mark from the character before; see `inherited`).
 *
 * The operations are only computed here; they run in the change at the
 * next pause, in order, so each index is right for the text the previous
 * ones left.
 */
/** A position moved out of any node held as one embed, before it or after it. */
function outOf(doc: PMNode, pos: number, side: -1 | 1): number {
    const $pos = doc.resolve(pos)
    for (let depth = 1; depth <= $pos.depth; depth++) {
        if (embedsText($pos.node(depth))) return side < 0 ? $pos.before(depth) : $pos.after(depth)
    }
    return pos
}

export function diffOps(before: PMNode, after: PMNode, us: UnitSchema): Op[] {
    let start = before.content.findDiffStart(after.content)
    if (start == null) return []
    let { a: endA, b: endB } = before.content.findDiffEnd(after.content)!
    const overlap = start - Math.min(endA, endB)
    if (overlap > 0) {
        endA += overlap
        endB += overlap
    }
    // A change inside a node held as one embed is a change of the whole node.
    start = outOf(before, start, -1)
    endA = outOf(before, endA, 1)
    endB = outOf(after, endB, 1)
    const base = amIndex(before, start)
    const old = collect(before, start, endA)
    const next = collect(after, start, endB)

    let p = 0
    while (p < old.length && p < next.length && sameUnit(old[p], next[p])) p++
    let s = 0
    while (s < old.length - p && s < next.length - p && sameUnit(old[old.length - 1 - s], next[next.length - 1 - s])) s++
    const o = old.slice(p, old.length - s)
    const n = next.slice(p, next.length - s)
    if (o.length === 0 && n.length === 0) return []

    const around = neighbours(before, start)
    const unitBefore: Unit | null = p > 0 ? old[p - 1] : around.before
    const unitAfter: Unit | null = s > 0 ? old[old.length - s] : neighbours(before, endA).after
    const at = base + p

    const textOf = (units: Unit[]) => units.filter((unit): unit is TextUnit => unit.kind === 't').map((unit) => unit.ch).join('')
    const blocks = (units: Unit[]) => units.filter((unit) => unit.kind === 'b').length
    if (blocks(o) === blocks(n)) return segmentOps(o, n, at, unitBefore, unitAfter, us)
    if (textOf(o) === textOf(n)) return alignedOps(o, n, at, us)
    return replaceOps(o, n, at, unitBefore, unitAfter, us)
}

/**
 * As many markers both sides (typing, a node's attrs, both at once, the
 * commonest case by far): marker by marker, each updated in place when it
 * differs (so a concurrent change to the same block is one marker, not
 * two), and the text between two markers diffed on its own.
 */
function segmentOps(o: Unit[], n: Unit[], at: number, before: Unit | null, after: Unit | null, us: UnitSchema): Op[] {
    const split = (units: Unit[]) => {
        const segments: Unit[][] = [[]]
        const markers: BlockUnit[] = []
        for (const unit of units) {
            if (unit.kind === 'b') {
                markers.push(unit)
                segments.push([])
            } else segments[segments.length - 1].push(unit)
        }
        return { segments, markers }
    }
    const was = split(o)
    const now = split(n)
    const ops: Op[] = []
    let index = at
    let previous = before
    for (let k = 0; k < now.segments.length; k++) {
        const so = was.segments[k]
        const sn = now.segments[k]
        // The unit after this segment: the next marker, or what follows the middle.
        const next = k < now.markers.length ? was.markers[k] : after
        let p = 0
        while (p < so.length && p < sn.length && sameUnit(so[p], sn[p])) p++
        let q = 0
        while (q < so.length - p && q < sn.length - p && sameUnit(so[so.length - 1 - q], sn[sn.length - 1 - q])) q++
        const innerOld = so.slice(p, so.length - q)
        const innerNew = sn.slice(p, sn.length - q)
        if (innerOld.length > 0 || innerNew.length > 0) {
            const textOld = innerOld.map((unit) => (unit as TextUnit).ch).join('')
            const textNew = innerNew.map((unit) => (unit as TextUnit).ch).join('')
            const unitBefore = p > 0 ? so[p - 1] : previous
            const unitAfter = q > 0 ? so[so.length - q] : next
            ops.push(...(textOld === textNew ? alignedOps(innerOld, innerNew, index + p, us) : replaceOps(innerOld, innerNew, index + p, unitBefore, unitAfter, us)))
        }
        index += sn.length
        previous = sn.length > 0 ? sn[sn.length - 1] : previous
        if (k < now.markers.length) {
            const marker = now.markers[k]
            const here = index
            if (was.markers[k].key !== marker.key) {
                const before = was.markers[k]
                ops.push((doc) => updateMarker(doc, here, before, marker))
            }
            index++
            previous = marker
        }
    }
    return ops
}

const sameUnit = (a: Unit, b: Unit) => a.kind === b.kind && a.key === b.key && (a.kind === 'b' || a.ch === (b as TextUnit).ch)

/** Same characters both sides: markers and marks between and on them. */
function alignedOps(o: Unit[], n: Unit[], at: number, us: UnitSchema): Op[] {
    const ops: Op[] = []
    const markChanges: { index: number; name: string; value: am.MarkValue | undefined }[] = []
    let i = 0
    let j = 0
    let index = at
    while (i < o.length || j < n.length) {
        const blocksOld: BlockUnit[] = []
        const blocksNew: BlockUnit[] = []
        while (i < o.length && o[i].kind === 'b') blocksOld.push(o[i++] as BlockUnit)
        while (j < n.length && n[j].kind === 'b') blocksNew.push(n[j++] as BlockUnit)
        for (let k = 0; k < Math.max(blocksOld.length, blocksNew.length); k++) {
            const was = blocksOld[k]
            const now = blocksNew[k]
            const here = index
            if (was && now) {
                if (was.key !== now.key) ops.push((doc) => updateMarker(doc, here, was, now))
                index++
            } else if (was) {
                ops.push((doc) => am.splice(doc as any, PATH, here, 1))
            } else {
                ops.push((doc) => am.splitBlock(doc as any, PATH, here, amBlock(now)))
                index++
            }
        }
        if (i < o.length && j < n.length) {
            const was = o[i++] as TextUnit
            const now = n[j++] as TextUnit
            if (was.key !== now.key) {
                for (const name of new Set([...Object.keys(was.marks), ...Object.keys(now.marks)])) {
                    if (was.marks[name] !== now.marks[name]) markChanges.push({ index, name, value: now.marks[name] })
                }
            }
            index++
        }
    }
    // Consecutive characters given the same change are one mark operation.
    markChanges.sort((a, b) => (a.name === b.name ? a.index - b.index : a.name < b.name ? -1 : 1))
    for (let k = 0; k < markChanges.length; ) {
        const first = markChanges[k]
        let end = first.index + 1
        let m = k + 1
        while (m < markChanges.length && markChanges[m].name === first.name && markChanges[m].value === first.value && markChanges[m].index === end) {
            end++
            m++
        }
        const range = { start: first.index, end, expand: us.expand(first.name) }
        ops.push(first.value === undefined
            ? (doc) => am.unmark(doc as any, PATH, range, first.name)
            : (doc) => am.mark(doc as any, PATH, range, first.name, first.value!))
        k = m
    }
    return ops
}

/**
 * The marks Automerge gives text inserted after `before` and before
 * `after`: an inclusive mark (`expand: after`) of the character before,
 * and a non-inclusive one when both neighbours have it (an insertion inside
 * its range). The second is a guess (two adjacent ranges of one mark look
 * the same), so a non-inclusive mark is always set explicitly when wanted
 * and taken off explicitly when it may have been inherited.
 */
function inherited(before: Unit | null, after: Unit | null, us: UnitSchema): { surely: Record<string, am.MarkValue>; maybe: Record<string, am.MarkValue> } {
    const surely: Record<string, am.MarkValue> = {}
    const maybe: Record<string, am.MarkValue> = {}
    if (before?.kind !== 't') return { surely, maybe }
    for (const [name, value] of Object.entries(before.marks)) {
        if (us.inclusive(name)) surely[name] = value
        else if (after?.kind === 't' && after.marks[name] === value) maybe[name] = value
    }
    return { surely, maybe }
}

/** Different characters: the old middle deleted, the new one inserted. */
function replaceOps(o: Unit[], n: Unit[], at: number, before: Unit | null, after: Unit | null, us: UnitSchema): Op[] {
    const ops: Op[] = []
    if (o.length > 0) ops.push((doc) => am.splice(doc as any, PATH, at, o.length))
    let index = at
    let previous = before
    for (let k = 0; k < n.length; ) {
        const unit = n[k]
        if (unit.kind === 'b') {
            const here = index
            ops.push((doc) => am.splitBlock(doc as any, PATH, here, amBlock(unit)))
            index++
            k++
            previous = unit
            continue
        }
        let text = ''
        let m = k
        while (m < n.length && n[m].kind === 't' && (n[m] as TextUnit).key === unit.key) text += (n[m++] as TextUnit).ch
        const range = { start: index, end: index + text.length }
        const { surely, maybe } = inherited(previous, after, us)
        const here = index
        ops.push((doc) => am.splice(doc as any, PATH, here, 0, text))
        for (const [name, value] of Object.entries(unit.marks)) {
            if (surely[name] !== value) ops.push((doc) => am.mark(doc as any, PATH, { ...range, expand: us.expand(name) }, name, value))
        }
        for (const name of new Set([...Object.keys(surely), ...Object.keys(maybe)])) {
            if (!(name in unit.marks)) ops.push((doc) => am.unmark(doc as any, PATH, { ...range, expand: us.expand(name) }, name))
        }
        index += text.length
        k = m
        previous = n[m - 1]
    }
    return ops
}

// ------------------------------------------------------------------------------
// A remote change: patches in, the region of the document they rewrite out
// ------------------------------------------------------------------------------

/** The index a patch on the text acts at, and how it moves what follows. */
function patchExtent(patch: am.Patch): { lo: number; hi: number; inserted: number; deleted: number } | null {
    if (patch.path[0] !== PATH[0]) return null
    if (patch.path.length === 1) {
        if (patch.action !== 'mark') return null
        const marks = (patch as any).marks as { start: number; end: number }[]
        if (marks.length === 0) return null
        return { lo: Math.min(...marks.map((m) => m.start)), hi: Math.max(...marks.map((m) => m.end)), inserted: 0, deleted: 0 }
    }
    const index = patch.path[1] as number
    if (patch.path.length > 2) return { lo: index, hi: index + 1, inserted: 0, deleted: 0 }
    if (patch.action === 'splice') return { lo: index, hi: index, inserted: (patch as any).value.length, deleted: 0 }
    if (patch.action === 'insert') return { lo: index, hi: index, inserted: (patch as any).values.length, deleted: 0 }
    if (patch.action === 'del') return { lo: index, hi: index, inserted: 0, deleted: (patch as any).length ?? 1 }
    return { lo: index, hi: index + 1, inserted: 0, deleted: 0 }
}

/**
 * The window of the old text that a list of patches rewrites, in the old
 * text's indexes: grown patch by patch (each patch's indexes are those of
 * the text the previous patches left), positions after it shifted by what
 * was inserted and deleted so far.
 */
export function patchWindow(patches: am.Patch[]): { lo: number; hi: number } | null {
    let lo = Infinity
    let hi = -Infinity
    let delta = 0
    for (const patch of patches) {
        const extent = patchExtent(patch)
        if (!extent) continue
        const { lo: a, hi: b, inserted, deleted } = extent
        if (lo === Infinity) {
            lo = a
            hi = Math.max(a, b) + inserted
        } else {
            lo = Math.min(lo, a)
            if (deleted) hi = Math.max(hi, a + deleted) - deleted
            else if (inserted) hi = Math.max(hi, a) + inserted
            else hi = Math.max(hi, b)
        }
        delta += inserted - deleted
    }
    return lo === Infinity ? null : { lo, hi: hi - delta }
}

/** Patches applied to a list of units starting at Automerge index `offset`. */
export function applyPatches(units: Unit[], patches: am.Patch[], offset: number): Unit[] {
    // Blocks under construction keep their raw object; keys are made at the end.
    const raw = new Map<Unit, any>()
    const touched = new Set<Unit>()
    for (const patch of patches) {
        if (patch.path[0] !== PATH[0]) continue
        if (patch.path.length === 1) {
            if (patch.action !== 'mark') continue
            for (const mark of (patch as any).marks as { name: string; value: am.MarkValue | null; start: number; end: number }[]) {
                for (let i = mark.start - offset; i < mark.end - offset; i++) {
                    const unit = units[i]
                    if (unit?.kind !== 't') continue
                    const marks = { ...unit.marks }
                    if (mark.value === null || mark.value === undefined) delete marks[mark.name]
                    else marks[mark.name] = mark.value
                    units[i] = { kind: 't', ch: unit.ch, marks, key: marksKey(marks) }
                }
            }
            continue
        }
        const i = (patch.path[1] as number) - offset
        if (patch.path.length === 2) {
            if (patch.action === 'splice') {
                const marks = { ...((patch as any).marks ?? {}) }
                for (const name of Object.keys(marks)) if (marks[name] === null) delete marks[name]
                const key = marksKey(marks)
                const chars = [...(patch as any).value as string].flatMap((c) => c.split(''))
                units.splice(i, 0, ...chars.map((ch): TextUnit => ({ kind: 't', ch, marks, key })))
            } else if (patch.action === 'insert') {
                const blocks = ((patch as any).values as any[]).map(() => {
                    const unit = { kind: 'b' } as BlockUnit
                    raw.set(unit, { type: 'paragraph', parents: [], attrs: {} })
                    touched.add(unit)
                    return unit
                })
                units.splice(i, 0, ...blocks)
            } else if (patch.action === 'del') {
                units.splice(i, (patch as any).length ?? 1)
            }
            continue
        }
        // A property of the block at `i`: a put, an insertion into or a
        // deletion from one of its lists or maps.
        const unit = units[i]
        if (unit?.kind !== 'b') continue
        if (!raw.has(unit)) raw.set(unit, { type: unit.type, parents: [...unit.parents], attrs: plain(unit.attrs), isEmbed: unit.isEmbed })
        touched.add(unit)
        const target = raw.get(unit)
        const rest = patch.path.slice(2)
        let holder = target
        for (const key of rest.slice(0, -1)) holder = holder[key as any]
        const last = rest[rest.length - 1] as any
        if (patch.action === 'put') holder[last] = plain((patch as any).value)
        else if (patch.action === 'insert') holder.splice(last, 0, ...plain((patch as any).values))
        else if (patch.action === 'del') {
            if (Array.isArray(holder)) holder.splice(last, (patch as any).length ?? 1)
            else delete holder[last]
        } else if (patch.action === 'splice') {
            const before = String(holder[last] ?? '')
            holder[last] = before.slice(0, Number(rest[rest.length - 1])) + (patch as any).value
        }
    }
    return units.map((unit) => {
        if (!touched.has(unit)) return unit
        const block = raw.get(unit)
        const attrs: Record<string, any> = plain(block.attrs ?? {})
        return makeBlock(String(plain(block.type)), (block.parents ?? []).map((parent: any) => String(plain(parent))), attrs, !!block.isEmbed)
    })
}

/**
 * The top-level blocks a window of the old text lies in, with one more on
 * each side (so a region never starts at front matter alone, which would
 * read back with a paragraph after it to fill the document): their
 * ProseMirror range and their Automerge range.
 */
export function topLevelRegion(doc: PMNode, window: { lo: number; hi: number }): { from: number; to: number; amFrom: number; amTo: number } {
    const sums = prefix(doc)
    const count = doc.childCount
    let first = 0
    while (first < count - 1 && sums[first + 1] <= window.lo) first++
    let last = first
    while (last < count - 1 && sums[last + 1] < window.hi) last++
    first = Math.max(0, first - 1)
    last = Math.min(count - 1, last + 1)
    let from = 0
    for (let i = 0; i < first; i++) from += doc.child(i).nodeSize
    let to = from
    for (let i = first; i <= last; i++) to += doc.child(i).nodeSize
    return { from, to, amFrom: sums[first], amTo: sums[last + 1] }
}

/**
 * Spans as the binding's `pmDocFromSpans` may read them: a mark of the
 * schema whose value is not its attrs as JSON (anything can arrive from a
 * peer) renamed so the binding keeps it as an unknown mark, and written
 * back under its own name (`amMarks` strips the prefix) rather than throw.
 */
export const UNREADABLE = 'unreadable:'
export function readable(spans: am.Span[], schema: Schema): am.Span[] {
    return spans.map((span) => {
        if (span.type !== 'text' || !span.marks) return span
        let marks: Record<string, am.MarkValue> | null = null
        for (const [name, value] of Object.entries(span.marks)) {
            const type = schema.marks[name]
            if (!type || Object.keys(type.spec.attrs ?? {}).length === 0 || value === null || parseMarkValue(value)) continue
            marks ??= { ...span.marks }
            delete marks[name]
            marks[UNREADABLE + name] = value
        }
        return marks ? { ...span, marks } : span
    })
}

/**
 * The binding's `pmDocFromSpans`, with what it cannot read made readable
 * (`readable`) and the nodes held as embeds given their text back (the
 * binding makes them empty, their text in `unknownAttrs`).
 */
export function fromSpans(adapter: SchemaAdapter, spans: am.Span[], schema: Schema): PMNode {
    const doc = pmDocFromSpans(adapter, readable(spans, schema))
    let restoring = false
    doc.descendants((node) => {
        if (restoring) return false
        if (EMBEDDED_TEXT[node.type.name] !== undefined || (node.isInline && node.attrs.unknownAttrs?.[EMBED_MARKS])) restoring = true
        return true
    })
    if (!restoring) return doc
    const marksOf = (held: Record<string, am.MarkValue>) => Object.entries(held)
        .filter(([name]) => schema.marks[name])
        .map(([name, value]) => ({ type: name, ...(value === true ? {} : { attrs: parseMarkValue(value) ?? {} }) }))
    const restore = (json: any): any => {
        const unknown = json.attrs?.unknownAttrs
        if (unknown && (EMBED_MARKS in unknown || EMBEDDED_TEXT[json.type] in unknown)) {
            const key = EMBEDDED_TEXT[json.type]
            const { [EMBED_MARKS]: held, ...rest } = unknown
            const text = key !== undefined ? rest[key] : undefined
            if (key !== undefined) delete rest[key]
            return {
                ...json,
                attrs: { ...json.attrs, unknownAttrs: Object.keys(rest).length > 0 ? rest : null },
                ...(held ? { marks: [...(json.marks ?? []), ...marksOf(held)] } : {}),
                ...(text ? { content: [{ type: 'text', text: String(text) }] } : {}),
            }
        }
        return json.content ? { ...json, content: json.content.map(restore) } : json
    }
    return schema.nodeFromJSON(restore(doc.toJSON()))
}
