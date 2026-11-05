// SPDX-License-Identifier: AGPL-3.0-only
import { Node, mergeAttributes } from '@tiptap/core'
import type { MarkdownNodeSpec } from 'tiptap-markdown'
import { eachToken, setupOnce } from './markdown-it'

/**
 * Paragraph with empty-paragraph round-tripping.
 *
 * Drop-in replacement for StarterKit's paragraph (same name/schema/commands),
 * with one behaviour added: a run of *empty* paragraphs — deliberate vertical
 * spacing the user typed — survives a Markdown save+reload.
 *
 * The problem: an empty paragraph serializes to a bare blank line, and
 * CommonMark collapses consecutive blank lines into a single paragraph break.
 * So `A ⏎ ⏎ ⏎ ⏎ B` round-trips to just `A\n\nB` and the spacing is lost.
 *
 * The fix: serialize each empty paragraph as a single non-breaking space, so it
 * survives re-parsing as its own block; a markdown-it core rule then strips
 * that NBSP back out on load so the editor still sees a *truly* empty paragraph
 * (no stray whitespace to trip over when the user starts typing in it).
 * Empty paragraphs at the very end of the document are not spacing and
 * write nothing.
 *
 * A blank paragraph read as an entity (`&nbsp;`, `&#160;`) is empty the
 * same way, and keeps the entity (`blank`) to be written with again: the
 * note stays as it was typed. One made in the editor is written as the
 * character itself.
 */
const BLANK_ENTITY = /^&(?:nbsp|#160|#[xX][aA]0);$/

export const Paragraph = Node.create({
    name: 'paragraph',
    priority: 1000,

    addOptions() {
        return {
            HTMLAttributes: {},
        }
    },

    group: 'block',
    content: 'inline*',

    parseHTML() {
        return [{ tag: 'p' }]
    },

    addAttributes() {
        return {
            // How a blank paragraph was written when it was read as an
            // entity; null for the character, or for any other paragraph.
            // Not carried to the half a split makes.
            blank: {
                default: null,
                rendered: false,
                keepOnSplit: false,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-md-blank'),
            },
        }
    },

    renderHTML({ HTMLAttributes }) {
        return ['p', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0]
    },

    addKeyboardShortcuts() {
        return {
            'Mod-Alt-0': () => this.editor.commands.setParagraph(),
        }
    },

    addCommands() {
        return {
            setParagraph:
                () =>
                ({ commands }) =>
                    commands.setNode(this.name),
        }
    },

    addStorage() {
        return {
            markdown: {
                serialize(state, node, parent, index) {
                    // Empty paragraphs after the last content are where the
                    // caret sits at the end of the note, not spacing between
                    // blocks: they write nothing (so a note emptied, or holding
                    // only front matter, does not save a stray NBSP line).
                    // The same goes for the top of a copied slice, whose
                    // parent is a Fragment (no type): what is copied ends
                    // with its last content, not a blank.
                    const atTop = !parent || !('type' in parent) || parent.type.name === 'doc'
                    if (node.content.size === 0 && atTop) {
                        let trailing = true
                        for (let i = index; i < parent.childCount && trailing; i++) {
                            const next = parent.child(i)
                            trailing = next.type === node.type && next.content.size === 0
                        }
                        if (trailing) return
                    }
                    if (node.content.size === 0) {
                        // NBSP keeps an otherwise-empty paragraph from
                        // collapsing into adjacent blank lines on re-parse.
                        state.write(node.attrs.blank ?? '\u00A0')
                        state.closeBlock(node)
                        return
                    }
                    // Same as prosemirror-markdown's default paragraph.
                    state.renderInline(node)
                    state.closeBlock(node)
                },
                parse: {
                    setup: (markdownit: any) => setupOnce(markdownit, 'emptyParagraph', () => {
                        // Reverse of the serializer: a paragraph that is just
                        // our NBSP marker becomes a truly empty paragraph. The
                        // separate block token still survives, so the blank line
                        // (the user's spacing) is preserved.
                        eachToken(markdownit, 'ezco_empty_paragraph', 'inline', (token) => {
                            if (token.content === '\u00A0') {
                                token.content = ''
                                token.children = []
                            }
                        })
                        // The entity's form: the same empty paragraph, with
                        // the entity kept on its open token (a paragraph a
                        // tight list hides has no element to carry it, and
                        // stays the text it was).
                        markdownit.core.ruler.push('ezco_blank_entity', (state: any) => {
                            const tokens = state.tokens
                            for (let i = 1; i < tokens.length; i++) {
                                const open = tokens[i - 1]
                                if (tokens[i].type !== 'inline' || open.type !== 'paragraph_open' || open.hidden) continue
                                if (!BLANK_ENTITY.test(tokens[i].content)) continue
                                open.attrSet('data-md-blank', tokens[i].content)
                                tokens[i].content = ''
                                tokens[i].children = []
                            }
                        })
                    }),
                },
            } as MarkdownNodeSpec,
        }
    },
})
