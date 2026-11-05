// SPDX-License-Identifier: AGPL-3.0-only
import { InputRule, nodeInputRule } from '@tiptap/core'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import { asksForFrontMatter } from './front-matter'
import { setupOnce } from './markdown-it'

/**
 * Wraps markdown-it's `hr` rule so each divider's token carries its line as
 * written (`***`, `___`, `- - -`), which the node keeps as `markup`:
 * prosemirror-markdown's divider serializer writes `markup` when there is
 * one and `---` otherwise. A block rule, not a core rule: only the block
 * state knows where a line's content starts inside a quote or a list item.
 */
const rememberRuleMarkup = (md: any) => setupOnce(md, 'hrMarkup', () => {
    const rule = md.block.ruler.__rules__.find((r: any) => r.name === 'hr')
    if (!rule) return
    const original = rule.fn
    md.block.ruler.at('hr', (state: any, startLine: number, endLine: number, silent: boolean) => {
        const from = state.tokens.length
        const ok = original(state, startLine, endLine, silent)
        if (!ok || silent) return ok
        const token = state.tokens[from]
        if (token?.type === 'hr') {
            token.attrSet('data-md-markup', state.src.slice(state.bMarks[startLine] + state.tShift[startLine], state.eMarks[startLine]).trim())
        }
        return ok
    }, { alt: rule.alt })
})

/**
 * StarterKit's divider, with its input rule held off for `---` typed as the
 * first line of a note that has no front matter: there the dashes may be
 * the start of the note's properties, which are written the same way, so
 * they stay text and the front matter extension asks which was meant
 * (front-matter.ts). Anywhere else `---`, `___` and `***` make a divider as
 * they always did.
 *
 * A divider read from the note is written back as it was typed (`***` stays
 * `***`); one made in the editor is written `---`.
 */
export const ExtendedHorizontalRule = HorizontalRule.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            markup: {
                default: null,
                rendered: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-md-markup'),
            },
        }
    },

    addStorage() {
        return {
            ...this.parent?.(),
            markdown: {
                serialize(state: any, node: any) {
                    state.write(node.attrs.markup || '---')
                    state.closeBlock(node)
                },
                parse: { setup: rememberRuleMarkup },
            },
        }
    },

    addInputRules() {
        const rule = nodeInputRule({ find: /^(?:---|—-|___\s|\*\*\*\s)$/, type: this.type })
        return [
            new InputRule({
                find: rule.find,
                handler: (props) => (asksForFrontMatter(props.state, props.range, props.match[0]) ? null : rule.handler(props)),
            }),
        ]
    },
})
