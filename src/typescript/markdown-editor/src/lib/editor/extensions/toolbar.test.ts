// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { filepath, focusNote, getMarkdownContent, mod, trackEditors, waitFor } from '../../../test/utils'
import { COMMAND_ICON } from '@joinezco/codeblock'
import { reservingBrowser } from '../keys'
import { persistenceOf } from './filesystem'
import { settingsOf } from '../settings'

const { make } = trackEditors()

const FILES = {
    'index.md': '# Index\n\nStart here.',
    'notes/animals.md': '# Animals\n\nThe quick brown fox jumps over the lazy dog.\n\nAnd a quokka.',
    'notes/plan.md': '# Plan\n\nNothing about foxes.',
}

const input = (c: HTMLElement) => c.querySelector('.cm-toolbar-input') as HTMLInputElement
const results = (c: HTMLElement) => [...c.querySelectorAll('.cm-search-result')] as HTMLElement[]

describe('The toolbar as a command palette', () => {
    it('finds notes by their text, shows where, and opens them at the match', async () => {
        const vault = await Vault.open(memoryVfs(FILES), { watch: false })
        const { editor, container } = make({
            fs: { fs: vault.fs, filepath: 'index.md' },
            search: vault.search,
            files: vault.files,
            links: { resolver: vault.links },
        })
        await waitFor(() => editor.getText().includes('Start here'), 3000)
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'quokka')
        await waitFor(() => results(container).some((r) => r.textContent?.includes('notes/animals.md')), 3000)
        const hit = results(container).find((r) => r.textContent?.includes('notes/animals.md'))!
        expect(hit.querySelector('.cm-search-result-snippet')?.textContent).toBe('5: And a quokka.')
        hit.click()
        await waitFor(() => filepath(editor) === 'notes/animals.md', 3000)
        await waitFor(() => editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to) === 'quokka', 3000)
    })

    it('makes and opens a new file as one step: the field keeps the open name, and keys typed meanwhile go into the new file, none lost', async () => {
        const vault = await Vault.open(memoryVfs(FILES), { watch: false })
        // A slow disk: making the file takes a while.
        const files = { ...vault.files, create: async (...args: Parameters<typeof vault.files.create>) => {
            await new Promise((resolve) => setTimeout(resolve, 700))
            return vault.files.create(...args)
        } }
        const { editor, container } = make({ fs: { fs: vault.fs, filepath: 'index.md' }, search: vault.search, files })
        await waitFor(() => editor.getText().includes('Start here'), 3000)
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'fresh.md')
        const row = () => results(container).find((r) => r.querySelector('.cm-search-result-label')?.textContent === 'Create new file "fresh.md"')
        await waitFor(() => !!row(), 3000)
        row()!.click()
        // While it is made: the field names the open file, and takes no keys.
        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(input(container).value).toBe('index.md')
        expect(input(container).readOnly).toBe(true)
        // Typed at once, with the focus still in the field: kept.
        await userEvent.keyboard('ab')
        // Then in the note: kept too, Enter and Backspace with them.
        editor.view.dom.focus()
        await userEvent.keyboard('cd{Backspace}e{Enter}f')
        await waitFor(() => filepath(editor) === 'fresh.md', 4000)
        await waitFor(() => input(container).value === 'fresh.md', 2000)
        expect(input(container).readOnly).toBe(false)
        // Every key in the new file, in order; none in the one left.
        await waitFor(() => editor.getText().includes('abce'), 2000).catch(() => { throw new Error(JSON.stringify(editor.getText())) })
        expect(editor.getText().replace(/\n+/g, '|')).toContain('abce|f')
        expect(await vault.fs.readFile('index.md')).not.toMatch(/ab|ce/)
    })

    it('opens on ⌘P, the input focused with nothing typed', async () => {
        const vault = await Vault.open(memoryVfs(FILES), { watch: false })
        const { editor, container } = make({
            fs: { fs: vault.fs, filepath: 'index.md' },
            search: vault.search,
            files: vault.files,
        })
        await waitFor(() => editor.getText().includes('Start here'), 3000)
        await focusNote(container)
        await userEvent.keyboard(mod('p'))
        expect(document.activeElement).toBe(input(container))
        expect(input(container).value).toBe('')
    })

    it('lists the editor’s commands after ⇧⌘P (the command mode), narrowed by what is typed', async () => {
        const vault = await Vault.open(memoryVfs(FILES), { watch: false })
        const { editor, container } = make({
            fs: { fs: vault.fs, filepath: 'index.md' },
            search: vault.search,
            files: vault.files,
        })
        await waitFor(() => editor.getText().includes('Start here'), 3000)
        // Real focus in the last paragraph (not `focus()`, which refocuses the
        // note a frame later, after the key has opened the toolbar): the
        // command chosen below acts on that block.
        await userEvent.click(container.querySelector('.ezco-mde-body p') as HTMLElement)
        await waitFor(() => editor.isFocused, 2000)
        // The commands' key: ⇧⌘P, or ⌥⌘P where the browser keeps ⇧⌘P.
        await userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        expect(document.activeElement).toBe(input(container))
        // The command mode: the field empty, "Commands" in it, the
        // commands by their names (no `> ` before them) with its glyph.
        expect(input(container).value).toBe('')
        expect(input(container).placeholder).toBe('Commands')
        const labels = () => results(container).map((r) => r.querySelector('.cm-search-result-label')?.textContent)
        // Actions only: saving and the like, never a block to insert
        // (those are the `/` menu's).
        await waitFor(() => labels().includes('Save'), 3000)
        expect(labels()).not.toContain('Callout')
        expect(labels()).not.toContain('Heading 1')
        // (The toolbar's own file commands and Settings keep their glyphs.)
        const own = ['Open file', 'Create new file', 'Import file(s)', 'Import folder', 'Settings']
        expect(results(container).filter((r) => !own.includes(r.querySelector('.cm-search-result-label')?.textContent ?? '')).every((r) => r.querySelector('.cm-search-result-icon')?.textContent === COMMAND_ICON)).toBe(true)
        // The host gave no `autoSave`: "Save as you type" is offered, and runs.
        await userEvent.keyboard('save as')
        await waitFor(() => labels().join() === 'Save as you type', 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => persistenceOf(editor)?.autoSave() === true, 3000)
        await settingsOf(editor)?.config?.unset('files.autosave', 'device')
    })

    it('without the host’s search, searches a vault of its own over the filesystem', async () => {
        const fs = memoryVfs(FILES)
        const { editor, container } = make({ fs: { fs, filepath: 'index.md', autoSave: true } })
        await waitFor(() => editor.getText().includes('Start here'), 3000)
        // A note written through the editor is found by what it says.
        editor.commands.focus('end')
        editor.commands.insertContent(' Zebras live here.')
        await new Promise((r) => setTimeout(r, 700))
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'zebras')
        await waitFor(() => results(container).some((r) => r.textContent?.includes('index.md')), 3000)
        expect(getMarkdownContent(editor)).toContain('Zebras')
    })

    it('renames an open code file or image, carrying what is in it (autosave off)', async () => {
        const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])
        const fs = memoryVfs({ 'main.ts': 'export const x = 1;\n', 'pic.png': png })
        const { editor, container } = make({ fs: { fs, filepath: 'main.ts' } })
        const persistence = (editor.storage as any).persistence
        await waitFor(() => !!persistence.codeView?.state.doc.toString().includes('x = 1'), 3000)
        persistence.codeView.dispatch({ changes: { from: 0, insert: '// edited\n' }, userEvent: 'input.type' })

        const rename = async (to: string) => {
            input(container).focus()
            input(container).value = to
            input(container).dispatchEvent(new Event('input', { bubbles: true }))
            await waitFor(() => results(container).some((r) => r.textContent?.includes(`Rename to "${to}"`)), 3000)
            results(container).find((r) => r.textContent?.includes(`Rename to "${to}"`))!.click()
            await waitFor(() => filepath(editor) === to, 3000)
        }
        await rename('moved.ts')
        expect(await fs.readFile('moved.ts')).toBe('// edited\nexport const x = 1;\n')

        await persistence.loadFile('pic.png')
        await waitFor(() => !!container.querySelector('.cm-image-preview'), 3000)
        await rename('renamed.png')
        expect([...(await fs.readBytes('renamed.png'))]).toEqual([...png])
    })

    it('deletes the open note, putting it down unsaved first', async () => {
        const vault = await Vault.open(memoryVfs(FILES), { watch: false })
        const { editor, container } = make({
            fs: { fs: vault.fs, filepath: 'notes/plan.md', autoSave: true },
            search: vault.search,
            files: vault.files,
        })
        const persistence = (editor.storage as any).persistence
        const events: Array<{ type: string; path: string }> = []
        persistence.subscribe((event: { type: string; path: string }) => events.push({ type: event.type, path: event.path }))
        await waitFor(() => editor.getText().includes('Nothing about foxes'), 3000)
        // An edit still inside the autosave debounce.
        editor.commands.focus('end')
        editor.commands.insertContent(' More.')
        const key = (k: string) => input(container).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
        input(container).focus()
        input(container).value = 'plan'
        input(container).dispatchEvent(new Event('input', { bubbles: true }))
        await waitFor(() => !!container.querySelector('.cm-file-result'), 3000)
        for (let i = 0; i < 5 && !container.querySelector('.cm-file-result.selected'); i++) key('ArrowDown')
        key('Delete')
        key('Enter')
        await waitFor(() => events.some((e) => e.type === 'close'), 3000)
        await new Promise((r) => setTimeout(r, 700))
        expect(await vault.fs.exists('notes/plan.md')).toBe(false)
        expect(filepath(editor)).toBeUndefined()
        expect(events.filter((e) => e.path === 'notes/plan.md').map((e) => e.type)).toEqual(['load', 'close'])
    })

    it('finds a file where a host’s link index moved it', async () => {
        const store = memoryVfs(FILES)
        // A host that renames itself (icanhaz's links capability), outside the editor.
        const index = {
            backlinks: async () => [],
            unresolved: async () => [],
            rename: async (from: string, to: string) => (await store.rename(from, to), 0),
        }
        const { editor, container } = make({ fs: { fs: store, filepath: 'index.md' }, links: { index } })
        await waitFor(() => editor.getText().includes('Start here'), 3000)
        await index.rename('notes/plan.md', 'notes/roadmap.md')
        // Searched again until the editor's vault has heard of the move.
        const shows = async (query: string, path: string) => {
            for (let i = 0; i < 30; i++) {
                input(container).focus()
                input(container).value = query
                input(container).dispatchEvent(new Event('input', { bubbles: true }))
                await new Promise((r) => setTimeout(r, 100))
                if (results(container).some((r) => r.textContent?.includes(path))) return true
            }
            return false
        }
        expect(await shows('roadmap', 'notes/roadmap.md')).toBe(true)
        expect(await shows('plan', 'notes/plan.md')).toBe(false)
    })
})
