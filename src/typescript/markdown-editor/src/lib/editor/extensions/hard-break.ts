// SPDX-License-Identifier: AGPL-3.0-only
import { HardBreak } from '@tiptap/extension-hard-break'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { MarkdownNodeSpec } from 'tiptap-markdown'
import { setupOnce } from './markdown-it'

/**
 * A line break, written back the way it was typed. The editor reads with
 * `breaks: true` (markdown-options.ts), so every newline inside a paragraph
 * is a break: a plain newline, two or more trailing spaces, or `\`. Each
 * used to come back as `\` + newline (tiptap-markdown's serializer), which
 * rewrote every paragraph with a line in it on its first save.
 *
 * markdown-it's `newline` rule is wrapped to note the spaces before the
 * newline on the break's token (`data-md-break`: `''` for a plain newline,
 * `'  '` for two spaces), which the node keeps as `markup`; a `\` break
 * (markdown-it's `escape` rule) and one made in the editor (Shift-Enter)
 * have none, and are written `\` as before.
 */
const rememberBreaks = (md: any) => setupOnce(md, 'breakMarkup', () => {
    const rule = md.inline.ruler.__rules__.find((r: any) => r.name === 'newline')
    if (!rule) return
    const original = rule.fn
    md.inline.ruler.at('newline', (state: any, silent: boolean) => {
        let from = state.pos
        while (from > 0 && state.src.charCodeAt(from - 1) === 0x20) from--
        const spaces = state.src.slice(from, state.pos)
        const count = state.tokens.length
        const ok = original(state, silent)
        if (!ok || silent) return ok
        for (let i = count; i < state.tokens.length; i++) {
            const token = state.tokens[i]
            if (token.type === 'hardbreak' || token.type === 'softbreak') token.attrSet('data-md-break', spaces)
        }
        return ok
    }, { alt: rule.alt })
    // markdown-it's renderers write a bare `<br>`; these carry the form.
    // No newline after it: tiptap-markdown strips the one markdown-it adds
    // (`withoutNewLine`), and these replace those.
    const br = (token: any) => {
        const form = token.attrGet('data-md-break')
        return form == null ? '<br>' : `<br data-md-break="${form}">`
    }
    md.renderer.rules.hardbreak = (tokens: any[], idx: number) => br(tokens[idx])
    md.renderer.rules.softbreak = (tokens: any[], idx: number, options: any) => (options.breaks ? br(tokens[idx]) : '\n')
})

export const MarkdownHardBreak = HardBreak.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            markup: {
                default: null,
                rendered: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-md-break'),
            },
        }
    },

    addStorage() {
        return {
            ...this.parent?.(),
            markdown: {
                serialize(this: { editor: any }, state: any, node: PMNode, parent: PMNode, index: number) {
                    // As tiptap-markdown's: breaks that end their paragraph
                    // write nothing (Markdown has no way to say them). In a
                    // table's cell, whose row is one line, a break is a space,
                    // as the cell's blocks are (table.ts); tiptap-markdown
                    // wrote the marker `[hardBreak]` there with HTML off. No
                    // cell read from Markdown holds one: only Shift-Enter
                    // typed in a cell makes it.
                    //
                    // The form read (a plain newline, trailing spaces) says a
                    // break only between two pieces of text on the paragraph's
                    // lines: next to another break, or first in its paragraph,
                    // it would read back as a blank line (the paragraph split)
                    // or as nothing. There, and for a break with no form, `\`.
                    for (let i = index + 1; i < parent.childCount; i++) {
                        if (parent.child(i).type === node.type) continue
                        if (state.inTable) {
                            state.write(' ')
                            return
                        }
                        const between = index > 0 && parent.child(index - 1).type !== node.type && i === index + 1
                        state.write(`${between ? node.attrs.markup ?? '\\' : '\\'}\n`)
                        return
                    }
                },
                parse: { setup: rememberBreaks },
            } as MarkdownNodeSpec,
        }
    },
})
