// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { exportVault, readZip } from '@joinezco/storage'
import { browserVfs, removeIdbVault, removeOpfsBucket } from '@joinezco/storage/browser'
import { focusNote, frames, mod, trackEditors, waitFor } from '../../test/utils'

/**
 * Export vault, Import vault, Clear vault (`vault-archive.ts`), as a person
 * reaches them: the Commands mode (`>` in the palette), the name typed,
 * Enter; Clear's confirmation read and answered with Escape, then Enter.
 * Over each browser store, through storage's workers. The archive is
 * handed to the test (`save`, `pick`) where a person would download and
 * choose a file.
 */

const { openVault } = trackEditors()

const FILES = {
    'index.md': '# Index\n\nStart here.\n',
    'notes/animals.md': '# Animals\n\nThe quick brown fox.\n',
    'comments/index/theo 2026-10-30 12.00.md': '![[index#:~:text=Start%20here]]\nWhere?\n',
}

const input = (c: HTMLElement) => c.querySelector('.cm-toolbar-input') as HTMLInputElement
const labels = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.cm-search-result')].map((r) => r.querySelector('.cm-search-result-label')?.firstChild?.textContent ?? '')
const status = (c: HTMLElement) => c.querySelector('.cm-search-status')?.textContent ?? ''

let n = 0
const run = Date.now().toString(36)

async function opened(backend: 'opfs' | 'indexeddb') {
    const name = `archive-${run}-${backend}-${n++}`
    const store = await browserVfs(name, { backend })
    for (const [path, text] of Object.entries(FILES)) {
        const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (dir) await store.mkdir(dir, { recursive: true })
        await store.writeFile(path, text)
    }
    const saved: { bytes: Uint8Array; name: string }[] = []
    /** What the host heard of each import: before it wrote anything (whether
     *  the note was there yet), and how it ended. */
    const heard: string[] = []
    let toPick: { bytes: Uint8Array; name: string } | null = null
    const made = await openVault(FILES, {
        on: store,
        path: 'index.md',
        identity: 'theo',
        settings: { instance: 'archive' },
        toolbar: {
            vault: {
                save: (bytes, filename) => void saved.push({ bytes, name: filename }),
                pick: async () => toPick,
                importing: async () => void heard.push(`importing, index.md ${(await store.exists('index.md')) ? 'there' : 'not there'}`),
                imported: (ok) => void heard.push(`imported ${ok}`),
            },
        },
        until: (editor) => editor.getText().includes('Start here'),
    })
    await made.settings?.ready
    await frames(1)
    return { ...made, store, name, saved, heard, pick: (archive: { bytes: Uint8Array; name: string }) => (toPick = archive) }
}

/** The Commands mode by its key, `name` typed, its row there. */
async function command(c: HTMLElement, name: string) {
    // What the last command said is put away first, as a person would.
    if (status(c)) {
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !status(c), 2000)
    }
    // Into the note (its heading, or the empty note once cleared).
    await userEvent.click((c.querySelector('.ezco-mde-body h1') ?? c.querySelector('.ProseMirror')) as HTMLElement)
    await waitFor(() => document.activeElement === c.querySelector('.ProseMirror'), 2000)
    await userEvent.keyboard(mod('p'))
    await waitFor(() => document.activeElement === input(c), 2000)
    await userEvent.keyboard('>')
    await waitFor(() => input(c).placeholder === 'Commands', 2000)
    await userEvent.keyboard(name)
    await waitFor(() => labels(c)[0] === name, 3000)
}

for (const backend of ['opfs', 'indexeddb'] as const) {
    describe(`The vault's archive (${backend})`, () => {
        it('lists the three commands after the import commands', async () => {
            const { container } = await opened(backend)
            await focusNote(container)
            await userEvent.keyboard(mod('p'))
            await waitFor(() => document.activeElement === input(container), 2000)
            await userEvent.keyboard('>')
            await waitFor(() => labels(container).includes('Clear vault'), 3000)
            const all = labels(container)
            const at = all.indexOf('Import folder')
            expect(all.slice(at, at + 4)).toEqual(['Import folder', 'Export vault', 'Import vault', 'Clear vault'])
            await userEvent.keyboard('{Escape}')
        })

        it('exports every file, clears after saying what goes, and imports back the same vault', async () => {
            const { container, editor, store, saved, heard, pick } = await opened(backend)
            const before = await exportVault(store)

            await command(container, 'Export vault')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => status(container).startsWith('Exported the vault as vault-'), 5000)
            expect(saved).toHaveLength(1)
            expect(saved[0].name).toMatch(/^vault-\d{4}-\d{2}-\d{2}\.zip$/)
            const entries = await readZip(saved[0].bytes)
            const paths = entries.map((e) => e.path)
            const fileCount = entries.filter((e) => e.kind === 'file').length
            expect(paths).toEqual(expect.arrayContaining(['index.md', 'notes/animals.md', 'comments/index/theo 2026-10-30 12.00.md']))
            expect([...saved[0].bytes]).toEqual([...before])

            // Not into a vault that holds anything.
            pick(saved[0])
            await command(container, 'Import vault')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => status(container).startsWith('Not imported: this vault holds 3 files (comments/index/theo 2026-10-30 12.00.md, index.md, notes/animals.md)'), 5000)

            // Clear: asked first, with what is about to be lost; Escape keeps it.
            await command(container, 'Clear vault')
            await userEvent.keyboard('{Enter}')
            // Asked in the list (mission 4): the field one word, the rows the
            // act (selected) and Cancel, what is about to be lost under them.
            await waitFor(() => input(container).placeholder === 'Clear vault?', 3000)
            expect([...container.querySelectorAll('.cm-search-result-label')].map((l) => l.textContent)).toEqual(['Clear vault', 'Cancel'])
            expect(status(container)).toBe('Deletes all 3 files of this vault: 3 notes and other files, 1 of them comment, 3 folders. Nothing brings them back; Export vault first to keep a copy. Enter clears it, Escape keeps it.')
            await userEvent.keyboard('{Escape}')
            await frames(2)
            expect(await store.readFile('index.md')).toBe(FILES['index.md'])
            // Enter clears.
            await command(container, 'Clear vault')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => input(container).placeholder.startsWith('Clear vault?'), 3000)
            await userEvent.keyboard('{Enter}')
            await waitFor(() => status(container).startsWith('Cleared the vault:'), 5000)
            expect((await store.readDir('')).filter(([name]) => name !== '.settings')).toEqual([])
            expect(editor.getText()).toBe('')

            // Into the cleared vault: the archive comes back whole.
            await command(container, 'Import vault')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => status(container).startsWith('Imported'), 5000)
            expect(status(container)).toBe(`Imported ${fileCount} files from ${saved[0].name}`)
            expect([...(await exportVault(store))]).toEqual([...before])
            // The host was told before the first write, and after.
            // The refused import asked for no archive and told the host nothing.
            expect(heard).toEqual(['importing, index.md not there', 'imported true'])
        })
    })
}

describe('Cleanup', () => {
    it('removes the test vaults', async () => {
        for (let i = 0; i < n; i++) {
            for (const backend of ['opfs', 'indexeddb']) {
                const name = `archive-${run}-${backend}-${i}`
                await removeOpfsBucket(name).catch(() => {})
                await removeIdbVault(name).catch(() => {})
            }
        }
    })
})
