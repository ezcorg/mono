// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { getMarkdownContent, trackEditors } from '../../../test/utils'

/** A line break is written back as it was typed; one made in the editor as `\`. */
const { make } = trackEditors()
const roundTrip = (text: string) => getMarkdownContent(make(text).editor)

describe('A line break', () => {
    it.each([
        'One line\nand the next.',
        'Two spaces  \nbefore the newline.',
        'Three spaces   \nbefore the newline.',
        'A backslash\\\nbefore the newline.',
        '> Quoted  \n> on two lines.',
        '* An item\n  on two lines.',
        'Mixed\nforms  \nin one\\\nparagraph.',
    ])('round-trips %j', (text) => {
        expect(roundTrip(text)).toBe(text)
    })

    // Text taken out from around a break written as a newline or as spaces
    // would leave a blank line (a split paragraph) or a lost break: such a
    // break is written `\` instead.
    const textNode = (editor: any, text: string) => {
        let at = -1
        editor.state.doc.descendants((node: any, pos: number) => {
            if (at < 0 && node.isText && node.text === text) at = pos
        })
        return at
    }
    it.each([
        ['a\nb\nc', 'b', 'a\\\n\\\nc'],
        ['a  \nb  \nc', 'b', 'a\\\n\\\nc'],
        ['a\nb', 'a', '\\\nb'],
    ])('in %j, with %j taken out, is written `\\`', (text, gone, written) => {
        const { editor } = make(text)
        const at = textNode(editor, gone)
        editor.view.dispatch(editor.state.tr.delete(at, at + gone.length))
        expect(editor.state.doc.childCount).toBe(1)
        expect(getMarkdownContent(editor)).toBe(written)
        // And it reads back as one paragraph with its breaks.
        const again = make(written).editor
        expect(again.state.doc.childCount).toBe(1)
        expect(getMarkdownContent(again)).toBe(written)
    })

    it('typed with Shift-Enter is written `\\`', async () => {
        const { editor } = make('Before')
        await new Promise((r) => requestAnimationFrame(r))
        editor.commands.focus('end')
        await userEvent.keyboard('{Shift>}{Enter}{/Shift}after')
        expect(getMarkdownContent(editor)).toBe('Before\\\nafter')
    })
})
