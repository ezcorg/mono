// SPDX-License-Identifier: AGPL-3.0-only
import { Blockquote } from '@tiptap/extension-blockquote'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { MarkdownNodeSpec } from 'tiptap-markdown'
import { setupOnce } from './markdown-it'

/**
 * A quote, written as prosemirror-markdown writes one, except that a quote
 * read right under a paragraph's last line (no blank line between, which a
 * quote may do: it interrupts a paragraph) is written there again.
 * `> Outer\n> > Inner` used to gain a `>` line between the two.
 *
 * A core rule marks each quote's token whose line before is not blank
 * (`data-md-joined`; a line of only `>` and spaces is a blank line in a
 * quote), which the node keeps as `joined`. Only a quote after a paragraph
 * or a heading is written joined: after a list, a fence or a table the next
 * line could be read as part of them.
 */
const rememberJoined = (md: any) => setupOnce(md, 'quoteJoined', () => {
    md.core.ruler.push('ezco_quote_joined', (state: any) => {
        const lines: string[] = state.src.split('\n')
        for (const token of state.tokens) {
            if (token.type !== 'blockquote_open' || !token.map || token.map[0] === 0) continue
            if (!/^[ \t>]*$/.test(lines[token.map[0] - 1])) token.attrSet('data-md-joined', 'true')
        }
    })
})

/** The blocks a quote may stand right under: a paragraph (which it
 *  interrupts) and a heading (one line, ended by its line's end). */
const JOINS = new Set(['paragraph', 'heading'])

export const MarkdownBlockquote = Blockquote.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            joined: {
                default: false,
                rendered: false,
                keepOnSplit: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-md-joined') === 'true',
            },
        }
    },

    addStorage() {
        return {
            ...this.parent?.(),
            markdown: {
                serialize(state: any, node: PMNode) {
                    // One newline, not the blank line `wrapBlock` would put
                    // down: the quote goes on the paragraph's next line.
                    if (node.attrs.joined && JOINS.has(state.closed?.type.name)) state.flushClose(1)
                    state.wrapBlock('> ', null, node, () => state.renderContent(node))
                },
                parse: { setup: rememberJoined },
            } as MarkdownNodeSpec,
        }
    },
})
