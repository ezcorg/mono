// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Runs of code blocks: fences standing next to each other, nothing between
 * them, as siblings of one parent: at the top of the note, inside a list
 * item, a quote, a callout or a table cell alike. A run is drawn as one
 * window with a tab per fence (code-tabs.ts), folds as one block
 * (folding.ts), and is copied or commented on whole (block-actions.ts).
 * Shared here so folding need not know about tabs. An empty paragraph
 * (written as a non-breaking space) between two fences keeps them apart,
 * and so does a doodle, which is always a run of its own.
 *
 * Runs are per parent: a fence in a list item and one right after the
 * list are not siblings, so they are not one window, however the Markdown
 * reads.
 */
import type { Node as PMNode } from '@tiptap/pm/model'
import { isDoodle } from './doodle'

export const CODE_BLOCK = 'ezcodeBlock'

export interface CodeRun {
    /** The start of the first block and the end of the last. */
    from: number
    to: number
    blocks: { pos: number; node: PMNode }[]
}

/** The runs of `doc`, in document order, at any depth; a lone fence is a
 *  run of one. */
export function codeRuns(doc: PMNode): CodeRun[] {
    const runs: CodeRun[] = []
    // `base` is the position of `parent`'s first child: 0 for the
    // document, the parent's own position plus one for any other node.
    const walk = (parent: PMNode, base: number) => {
        let run: CodeRun | null = null
        parent.forEach((node, offset) => {
            const pos = base + offset
            if (node.type.name !== CODE_BLOCK) {
                run = null
                // A fence holds only text; anything else with block
                // children may hold fences of its own.
                if (node.isBlock && !node.isTextblock && node.childCount) walk(node, pos + 1)
                return
            }
            // A doodle is a drawing in its own frame, never a tab of a
            // window (doodle.ts): a run of one, and the fences on either
            // side of it are not one run across it.
            if (isDoodle(node.attrs)) {
                runs.push({ from: pos, to: pos + node.nodeSize, blocks: [{ pos, node }] })
                run = null
                return
            }
            if (!run) runs.push((run = { from: pos, to: pos + node.nodeSize, blocks: [] }))
            run.blocks.push({ pos, node })
            run.to = pos + node.nodeSize
        })
    }
    walk(doc, 0)
    return runs
}

/** The run holding the block at `pos`, if that is a code block. (Runs never
 *  nest: a code block has no blocks inside it.) */
export function codeRunAt(doc: PMNode, pos: number): CodeRun | null {
    return codeRuns(doc).find((run) => pos >= run.from && pos < run.to) ?? null
}
