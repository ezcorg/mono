// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { getMarkdownContent, trackEditors } from '../../../test/utils'

/** A divider is written back as it was typed; one the editor made as `---`. */
const { make } = trackEditors()
const roundTrip = (text: string) => getMarkdownContent(make(text).editor)

describe('A divider', () => {
    it.each([
        'Above.\n\n***\n\nBelow.',
        'Above.\n\n___\n\nBelow.',
        'Above.\n\n- - -\n\nBelow.',
        'Above.\n\n---\n\nBelow.',
        '> Quoted.\n>\n> * * *\n>\n> Still quoted.',
    ])('round-trips %j', (text) => {
        expect(roundTrip(text)).toBe(text)
    })

    it('made in the editor is written `---`', () => {
        const { editor } = make('Above.')
        editor.commands.focus('end')
        editor.commands.setHorizontalRule()
        expect(getMarkdownContent(editor)).toMatch(/^Above\.\n\n---/)
    })
})
