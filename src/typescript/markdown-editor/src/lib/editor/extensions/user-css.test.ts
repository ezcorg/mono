// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { trackEditors, waitFor } from '../../../test/utils'
import { userCssOf } from './user-css'
import type { MarkdownEditor } from '../index'

/**
 * The reader's style sheet (`editor.css`, user-css.ts): read from the
 * vault, scoped to this editor, after the library's styles, read again as
 * the file and the setting change, its fetches refused, its trouble said
 * in the save dot, taken out with the editor.
 */

const { openVault } = trackEditors()

const NOTE = '# Note\n\nSome text in the note.\n'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

async function open(files: Record<string, string | Uint8Array>) {
    const made = await openVault({ 'Note.md': NOTE, ...files }, {
        path: 'Note.md',
        identity: 'theo',
        watch: true,
        settings: { instance: 'test' },
        until: (editor) => editor.getText().includes('Some text'),
    })
    await made.settings!.ready
    return made
}

const paragraph = (editor: MarkdownEditor) => editor.view.dom.querySelector('p') as HTMLElement
const sheet = () => document.querySelector<HTMLStyleElement>('style[data-ezco-mde-user-css]')
const settled = (editor: MarkdownEditor) => waitFor(() => !userCssOf(editor)!.state().busy, 3000)

describe('A style sheet from the vault', () => {
    it('colours the note as the file says, wins over the library, follows the file and the setting, and goes with the editor', async () => {
        const { editor, vault, settings } = await open({
            'theme.css': ':root { --ezco-mde-accent: rgb(9, 8, 7) } p { color: rgb(1, 2, 3) }',
            'other.css': 'p { color: rgb(4, 5, 6) }',
        })
        const before = getComputedStyle(paragraph(editor)).color
        await settings!.set('editor.css', 'theme.css', 'instance')
        await waitFor(() => getComputedStyle(paragraph(editor)).color === 'rgb(1, 2, 3)', 3000)
        expect(before).not.toBe('rgb(1, 2, 3)')
        // `:root` is the editor's own root: the variable set there.
        const root = editor.view.dom.closest('.ezco-mde') as HTMLElement
        expect(getComputedStyle(root).getPropertyValue('--ezco-mde-accent').trim()).toBe('rgb(9, 8, 7)')
        // After the library's sheet in the head.
        const styles = [...document.head.querySelectorAll('style')]
        expect(styles.indexOf(sheet()!)).toBe(styles.length - 1)
        expect(userCssOf(editor)!.state()).toMatchObject({ path: 'theme.css', applied: true, problems: [] })
        // The file changes: read again.
        await vault!.fs.writeFile('theme.css', 'p { color: rgb(10, 20, 30) }')
        await waitFor(() => getComputedStyle(paragraph(editor)).color === 'rgb(10, 20, 30)', 3000)
        // The setting changes: the other file.
        await settings!.set('editor.css', 'other.css', 'instance')
        await waitFor(() => getComputedStyle(paragraph(editor)).color === 'rgb(4, 5, 6)', 3000)
        // Unset: the library's colour back, the sheet gone.
        await settings!.unset('editor.css', 'instance')
        await waitFor(() => getComputedStyle(paragraph(editor)).color === before, 3000)
        expect(sheet()).toBeNull()
        await settings!.set('editor.css', 'other.css', 'instance')
        await waitFor(() => !!sheet(), 3000)
        editor.destroy()
        expect(sheet()).toBeNull()
    })

    it('scopes its rules to this editor: another editor on the page keeps its colours', async () => {
        const one = await open({ 'theme.css': 'p { color: rgb(1, 2, 3) }' })
        const two = await open({})
        await one.settings!.set('editor.css', 'theme.css', 'instance')
        await waitFor(() => getComputedStyle(paragraph(one.editor)).color === 'rgb(1, 2, 3)', 3000)
        expect(getComputedStyle(paragraph(two.editor)).color).not.toBe('rgb(1, 2, 3)')
        await one.settings!.unset('editor.css', 'instance')
    })

    it('says a missing file in the toolbar’s field, and throws nothing', async () => {
        const { editor, settings, container } = await open({})
        await settings!.set('editor.css', 'nowhere.css', 'instance')
        await waitFor(() => userCssOf(editor)!.state().problems.length > 0, 3000)
        expect(userCssOf(editor)!.trouble()).toBe('Style sheet nowhere.css: nowhere.css not found')
        // (The save dot that said it is gone: the field's status line says it.)
        await waitFor(() => [...container.ownerDocument.querySelectorAll('.cm-search-status')].some((line) => line.textContent?.includes('nowhere.css not found')), 3000)
        await settings!.unset('editor.css', 'instance')
    })

    it('follows no @import and no url() outside the vault; a vault url() is the file’s object URL', async () => {
        const css = [
            '@import url("https://example.org/a.css");',
            '@import "https://example.org/b.css";',
            'p { color: rgb(1, 2, 3); background-image: url("https://example.org/track.png") }',
            'h1 { background-image: url(img/dot.png) }',
            'h1 { cursor: url(//example.org/c.cur), auto }',
            'em { background: image-set("https://example.org/x.png" 1x) }',
            '@font-face { font-family: Theirs; src: url(https://example.org/f.woff2) }',
            '@font-face { font-family: Ours; src: url(/fonts/ours.woff2) }',
            'strong { background: url(data:image/png;base64,AAAA) }',
            // An escape for the function's name is still `url(`.
            'code { background: \\75 rl(https://example.org/escaped.png) }',
        ].join('\n')
        const { editor, settings } = await open({ 'styles/theme.css': css, 'styles/img/dot.png': PNG, 'fonts/ours.woff2': PNG })
        await settings!.set('editor.css', 'styles/theme.css', 'instance')
        await waitFor(() => userCssOf(editor)!.state().applied, 3000)
        await settled(editor)
        const text = sheet()!.textContent!
        expect(text, userCssOf(editor)!.trouble() ?? '').not.toMatch(/example\.org|@import|data:/)
        expect(text, userCssOf(editor)!.trouble() ?? '').toMatch(/blob:/)
        expect(text).toContain('rgb(1, 2, 3)')
        // The note's colour still applied: the refused declaration alone went.
        await waitFor(() => getComputedStyle(paragraph(editor)).color === 'rgb(1, 2, 3)', 3000)
        const said = userCssOf(editor)!.trouble()!
        expect(said).toContain('@import is not followed')
        expect(said).toContain('not fetched')
        await settings!.unset('editor.css', 'instance')
    })
})
