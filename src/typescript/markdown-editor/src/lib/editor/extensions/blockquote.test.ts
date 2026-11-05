// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { getMarkdownContent, trackEditors } from '../../../test/utils'

/** A quote read right under a paragraph is written there again. */
const { make } = trackEditors()
const roundTrip = (text: string) => getMarkdownContent(make(text).editor)

describe('A quote', () => {
    it.each([
        '> Outer\n> > Inner, nested.',
        '> Outer\n>\n> > Inner, after a blank quoted line.',
        'A paragraph\n> and a quote under it.',
        '# A heading\n> and a quote under it.',
        'A paragraph\n\n> and a quote after a blank line.',
        '> > Nested from the start.',
        '* A list\n\n> A quote after it.',
    ])('round-trips %j', (text) => {
        expect(roundTrip(text)).toBe(text)
    })

    it('made in the editor after a paragraph has a blank line before it', () => {
        const { editor } = make('Para.\n\nNext.')
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 2)
        editor.commands.toggleBlockquote()
        expect(getMarkdownContent(editor)).toBe('Para.\n\n> Next.')
    })
})
