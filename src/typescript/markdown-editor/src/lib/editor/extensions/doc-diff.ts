// SPDX-License-Identifier: AGPL-3.0-only
import type { Fragment, Mark, Node as PMNode } from '@tiptap/pm/model'

// ==============================================================================
// A position carried across a document read in whole
// ==============================================================================
//
// Live mode's first sight of a joined note replaces the whole document
// (one step from 0 to its end), which maps no position. What a person did
// just before (a caret placed: live.ts `keepCaret`; a control pressed:
// filesystem.ts `heldPress`) is carried across it by where the two
// documents agree, attributes aside.

/** Where a position of `before` is in `after`, a document read in over it:
 *  the same before their first difference, moved by the difference after
 *  their last, and null inside what differs. A difference of attributes
 *  alone (a list's spacing read from the file, not from the live document)
 *  moves no position, so it is not one here. */
export function keptPosition(before: PMNode, after: PMNode): (pos: number) => number | null {
    const range = diffRange(before, after)
    if (!range) return (pos) => pos
    const { start, endA, endB } = range
    return (pos) => (pos <= start ? pos : pos >= endA ? pos + endB - endA : null)
}

/** Where `before` and `after` differ, attributes aside: from `start` (the
 *  same in both) to `endA` in `before` and `endB` in `after`; null when
 *  they do not. */
export function diffRange(before: PMNode, after: PMNode): { start: number; endA: number; endB: number } | null {
    const start = shapeDiffStart(before.content, after.content, 0)
    if (start === null) return null
    const end = shapeDiffEnd(before.content, after.content, before.content.size, after.content.size)
    let endA = end?.a ?? before.content.size
    let endB = end?.b ?? after.content.size
    // The two ends may overlap the start (a repeated run): as ProseMirror's
    // own reading of a DOM change does, the ends pushed past it.
    const overlap = start - Math.min(endA, endB)
    if (overlap > 0) {
        endA += overlap
        endB += overlap
    }
    return { start, endA, endB }
}

/** The same marks, attributes aside (a link's `form`, read from the file,
 *  is not the live document's). */
const sameMarks = (a: readonly Mark[], b: readonly Mark[]) => a.length === b.length && a.every((mark, i) => mark.type === b[i].type)
/** Nodes of one shape: the same type, marks and text (attributes aside). */
const sameShape = (a: PMNode, b: PMNode) => a.type === b.type && sameMarks(a.marks, b.marks) && (!a.isText || a.text === b.text)

/** `Fragment.findDiffStart`, attributes aside. */
function shapeDiffStart(a: Fragment, b: Fragment, pos: number): number | null {
    for (let i = 0; ; i++) {
        if (i === a.childCount || i === b.childCount) return a.childCount === b.childCount ? null : pos
        const childA = a.child(i)
        const childB = b.child(i)
        if (childA === childB) {
            pos += childA.nodeSize
            continue
        }
        if (!sameShape(childA, childB)) {
            if (childA.isText && childB.isText && sameMarks(childA.marks, childB.marks)) {
                let j = 0
                while (childA.text![j] === childB.text![j]) j++
                return pos + j
            }
            return pos
        }
        if (childA.content.size || childB.content.size) {
            const inner = shapeDiffStart(childA.content, childB.content, pos + 1)
            if (inner !== null) return inner
        }
        pos += childA.nodeSize
    }
}

/** `Fragment.findDiffEnd`, attributes aside. */
function shapeDiffEnd(a: Fragment, b: Fragment, posA: number, posB: number): { a: number; b: number } | null {
    for (let iA = a.childCount, iB = b.childCount; ; ) {
        if (iA === 0 || iB === 0) return iA === iB ? null : { a: posA, b: posB }
        const childA = a.child(--iA)
        const childB = b.child(--iB)
        const size = childA.nodeSize
        if (childA === childB) {
            posA -= size
            posB -= size
            continue
        }
        if (!sameShape(childA, childB)) {
            if (childA.isText && childB.isText && sameMarks(childA.marks, childB.marks)) {
                let same = 0
                const min = Math.min(childA.text!.length, childB.text!.length)
                while (same < min && childA.text![childA.text!.length - same - 1] === childB.text![childB.text!.length - same - 1]) {
                    same++
                    posA--
                    posB--
                }
                return { a: posA, b: posB }
            }
            return { a: posA, b: posB }
        }
        if (childA.content.size || childB.content.size) {
            const inner = shapeDiffEnd(childA.content, childB.content, posA - 1, posB - 1)
            if (inner) return inner
        }
        posA -= size
        posB -= size
    }
}

