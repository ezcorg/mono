// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What a comment's first bubble quotes of its words, in the panel (m5
 * comments-3, after study 01's margin cards): one line of italic text until
 * the thread is looked at, wrapped (and folded after a few lines) then.
 *
 * A range is not always plain prose. What it holds is said in one line of
 * text, each kind as it reads best in one (the decision of record, in
 * docs/agent-2026-10-26/m5-comments-3.md):
 *
 * - prose, a heading, a list item, a quote, a callout: the words, marks
 *   and syntax left out, the blocks joined by a space;
 * - a code block (or the front matter): its first line quoted, in
 *   monospace, "…" after it when more lines are quoted;
 * - a table: the cells' words, joined by " · ";
 * - an embed (`![[file]]`) or an image: its name, set apart (an image by
 *   its alt text, else its file's name);
 * - a link, a wikilink, a footnote's mark: their text as the note shows it.
 */
import type { Node as PMNode } from '@tiptap/pm/model'

export interface QuotePart {
    /** Words (`text`), the first line of code (`code`), or the name of
     *  something embedded (`embed`). */
    kind: 'text' | 'code' | 'embed'
    text: string
}

/** The words between `from` and `to` in `doc`, as the quote shows them. */
export function quotedParts(doc: PMNode, from: number, to: number): QuotePart[] {
    const parts: QuotePart[] = []
    const push = (kind: QuotePart['kind'], text: string) => {
        if (!text) return
        const last = parts.at(-1)
        if (kind === 'text' && last?.kind === 'text') last.text += text
        else parts.push({ kind, text })
    }
    // Between two blocks (or a block and what came before): one space.
    const gap = () => {
        const last = parts.at(-1)
        if (last && !(last.kind === 'text' && /\s$/.test(last.text))) push('text', ' ')
    }
    /** `node`'s content (it starts at `pos`) that lies in the range. */
    const inside = (node: PMNode, pos: number) => node.textBetween(Math.max(0, from - pos - 1), Math.max(0, Math.min(node.content.size, to - pos - 1)), ' ', leaf)
    doc.nodesBetween(from, to, (node, pos) => {
        if (node.isText) {
            push('text', (node.text ?? '').slice(Math.max(0, from - pos), Math.max(0, to - pos)))
            return false
        }
        if (node.isTextblock && node.type.spec.code) {
            gap()
            const lines = inside(node, pos).split('\n')
            const first = lines.find((line) => line.trim()) ?? ''
            push('code', first.trim() + (lines.filter((line) => line.trim()).length > 1 ? ' …' : ''))
            return false
        }
        if (node.type.name === 'table') {
            gap()
            const cells: string[] = []
            node.descendants((cell, at) => {
                if (cell.type.name !== 'tableCell' && cell.type.name !== 'tableHeader') return true
                const text = inside(cell, pos + 1 + at).trim()
                if (text) cells.push(text)
                return false
            })
            push('text', cells.join(' · '))
            return false
        }
        if (node.isInline) {
            if (node.type.name === 'image') push('embed', String(node.attrs.alt || basenameOf(String(node.attrs.src ?? ''))))
            else if (node.type.name === 'embed') push('embed', leaf(node))
            else if (node.type.name === 'hardBreak') push('text', ' ')
            else push('text', leaf(node))
            return false
        }
        if (node.isTextblock) gap()
        return true
    })
    // The quote's ends trimmed, its spaces as one.
    for (const part of parts) if (part.kind === 'text') part.text = part.text.replace(/\s+/g, ' ')
    if (parts[0]?.kind === 'text') parts[0].text = parts[0].text.trimStart()
    const last = parts.at(-1)
    if (last?.kind === 'text') last.text = last.text.trimEnd()
    return parts.filter((part) => part.text)
}

/** An inline leaf as the note reads it (a wikilink's label, an embed's). */
function leaf(node: PMNode): string {
    const spec = node.type.spec as { leafText?: (node: PMNode) => string }
    if (spec.leafText) return spec.leafText(node)
    const { alias, target } = node.attrs as { alias?: string | null; target?: string | null }
    return String(alias || target || '')
}

function basenameOf(src: string): string {
    const path = src.split(/[?#]/)[0]
    return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)) || src
}

/** The quote as one string (what a signature of it, or a test, compares). */
export const quoteText = (parts: QuotePart[]) => parts.map((part) => part.text).join('')
