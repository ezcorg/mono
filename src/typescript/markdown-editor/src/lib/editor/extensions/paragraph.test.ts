// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { getMarkdownContent, trackEditors } from '../../../test/utils'

const editors = trackEditors()
const make = (content: string) => editors.make(content).editor

describe('Paragraph spacing', () => {
    it('keeps empty paragraphs between blocks across a save and load', () => {
        const md = 'A\n\n \n\n \n\nB'
        const editor = make(md)
        expect(editor.state.doc.childCount).toBe(4)
        expect(getMarkdownContent(editor)).toBe(md)
    })

    it('writes nothing for empty paragraphs at the end of the note', () => {
        const editor = make('A')
        editor.commands.focus('end')
        editor.commands.enter()
        editor.commands.enter()
        expect(editor.state.doc.childCount).toBe(3)
        expect(getMarkdownContent(editor)).toBe('A')
        editor.commands.setContent('')
        expect(getMarkdownContent(editor)).toBe('')
    })

    it.each(['&nbsp;', '&#160;'])('reads a blank line written %s as an empty paragraph and writes it back so', (entity) => {
        const md = `One.\n\n${entity}\n\nTwo.`
        const editor = make(md)
        expect(editor.state.doc.childCount).toBe(3)
        expect(editor.state.doc.child(1).content.size).toBe(0)
        expect(getMarkdownContent(editor)).toBe(md)
        // Typed into, it is a paragraph like any other.
        editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize + 1, 'x')
        expect(getMarkdownContent(editor)).toBe('One.\n\nx\n\nTwo.')
    })

    it('writes a blank paragraph made in the editor as the character, not the entity', () => {
        const editor = make('One.\n\n&nbsp;\n\nTwo.')
        editor.commands.focus(editor.state.doc.child(0).nodeSize + 1)
        editor.commands.enter()
        expect(getMarkdownContent(editor)).toBe('One.\n\n&nbsp;\n\n\u00A0\n\nTwo.')
    })
})
