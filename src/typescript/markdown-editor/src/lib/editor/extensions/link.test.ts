// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { endOf, frames, getMarkdownContent, posOf, trackEditors } from '../../../test/utils'

/** Links are written back as they were read (`LinkForm`, link.ts). */
const { make, typing } = trackEditors()

describe('A link is written as it was read', () => {
    const roundTrips = [
        'https://youtu.be/x',
        '<https://youtu.be/x>',
        '[https://youtu.be/x](https://youtu.be/x)',
        'see https://youtu.be/x now',
        'https://www.youtube.com/watch?v=abc&t=10',
        'www.example.com and a@b.co',
        'https://x.com/a_b_c',
        '[t](https://x.com "T") and **https://x.com**',
        '(https://x.com) and https://x.com.',
        // Percent-encoded and IDN URLs keep their text as written.
        'https://example.com/caf%C3%A9 and <https://example.com/a%20b>',
        'https://xn--mnchen-3ya.de/ and https://münchen.de/',
    ]

    it.each(roundTrips)('round-trips %j byte for byte', async (md) => {
        const { editor } = make({ content: md })
        await frames(1)
        expect(getMarkdownContent(editor)).toBe(md)
    })

    it('writes `<url>` once text typed against a bare URL would change it', async () => {
        const { editor } = await typing('See https://x.com here')
        editor.commands.setTextSelection(endOf(editor, 'https://x.com'))
        await userEvent.keyboard('abc')
        // `https://x.comabc` would be another link.
        expect(getMarkdownContent(editor)).toBe('See <https://x.com>abc here')
    })

    it('writes `<url>` once the space before a bare URL is gone', async () => {
        const { editor } = await typing('word https://x.com')
        editor.commands.setTextSelection(posOf(editor, 'https://'))
        await userEvent.keyboard('{Backspace}')
        // `wordhttps://x.com` would be no link at all.
        expect(getMarkdownContent(editor)).toBe('word<https://x.com>')
        const again = make({ content: getMarkdownContent(editor) }).editor
        expect(again.view.dom.querySelector('a')?.getAttribute('href')).toBe('https://x.com')
    })
})
