// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { trackEditors, waitFor } from '../../../test/utils'
import { userCssOf } from './user-css'

/**
 * Critic cases (m4 text-and-chrome): ways a `url()` to a host outside the
 * vault might get through the loader. Each sheet names example.org; the
 * written sheet must not.
 */

const { openVault } = trackEditors()
const sheet = () => document.querySelector<HTMLStyleElement>('style[data-ezco-mde-user-css]')

const ATTACKS: Record<string, string> = {
    'an escaped url( in a custom property, used through var()': ':root { --bg: \\75 rl(https://example.org/var-escaped.png) } p { background-image: var(--bg) }',
    'an escaped image-set( in a custom property': ':root { --bg: \\69 mage-set("https://example.org/var-imageset.png" 1x) } p { background-image: var(--bg) }',
    'image-set after a nested rule (nested declarations)': 'p { & em { color: red } background-image: image-set("https://example.org/nested-decl.png" 1x) }',
    'url in a custom property inside @supports': '@supports (display: grid) { @media screen { p { --x: \\000075rl(https://example.org/deep.png); background: var(--x) } } }',
}

describe('critic: no remote fetch through the reader\'s sheet', () => {
    for (const [name, css] of Object.entries(ATTACKS)) {
        it(name, async () => {
            const made = await openVault({ 'Note.md': '# Note\n\nSome text.\n', 'theme.css': css }, {
                path: 'Note.md', identity: 'theo', watch: true, settings: { instance: 'test' },
                until: (editor) => editor.getText().includes('Some text'),
            })
            await made.settings!.ready
            await made.settings!.set('editor.css', 'theme.css', 'instance')
            await waitFor(() => userCssOf(made.editor)!.state().applied && !userCssOf(made.editor)!.state().busy, 3000)
            const text = sheet()!.textContent!
            const p = made.editor.view.dom.querySelector('p')!
            const computed = getComputedStyle(p).backgroundImage
            console.log(name, '\n  SHEET:', text.replace(/\s+/g, ' '), '\n  COMPUTED:', computed)
            expect(computed).not.toMatch(/example\.org/)
            expect(text).not.toMatch(/example\.org/)
            await made.settings!.unset('editor.css', 'instance')
        })
    }

    it('keeps a shorthand that uses var()', async () => {
        const made = await openVault({ 'Note.md': '# Note\n\nSome text.\n', 'theme.css': ':root { --c: rgb(1, 2, 3) } p { border: 3px solid var(--c) }' }, {
            path: 'Note.md', identity: 'theo', watch: true, settings: { instance: 'test' },
            until: (editor) => editor.getText().includes('Some text'),
        })
        await made.settings!.ready
        await made.settings!.set('editor.css', 'theme.css', 'instance')
        await waitFor(() => userCssOf(made.editor)!.state().applied && !userCssOf(made.editor)!.state().busy, 3000)
        const p = made.editor.view.dom.querySelector('p')!
        console.log('SHORTHAND SHEET:', sheet()!.textContent!.replace(/\s+/g, ' '))
        expect(getComputedStyle(p).borderTopWidth).toBe('3px')
        await made.settings!.unset('editor.css', 'instance')
    })
})
