import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createEditor, type MarkdownEditor } from '../index'
import { persistenceOf } from './filesystem'
import { settingsOf } from '../settings'
import { createTestContainer, frames, waitFor } from '../../../test/utils'

/**
 * A note whose fences show files, set again (its file read back, the demo's
 * seed writes; or `setContent` with the same note): the files are not
 * written, and the blocks still show them. The demo once lost `src/App.tsx`
 * (written empty) and `example.ts` (its region's lines cut) this way.
 */

const APP = 'export function App() {\n    return 1\n}\n'
const EXAMPLE = ['// one', '// two', 'const three = 3', 'const four = 4', '// five', ''].join('\n')
const NOTE = ['# Files', '', '```src/App.tsx', '```', '', '```example.ts#L3-L4', '```', ''].join('\n')

const made: { editor: MarkdownEditor; container: HTMLElement; vault: Vault }[] = []
afterEach(() => {
    for (const { editor, container, vault } of made.splice(0)) {
        editor.destroy()
        container.remove()
        vault.close()
    }
})

async function open(): Promise<{ editor: MarkdownEditor; container: HTMLElement; vault: Vault }> {
    const vault = await Vault.open(memoryVfs({ 'note.md': NOTE, 'src/App.tsx': APP, 'example.ts': EXAMPLE }))
    const container = createTestContainer('codeblock-refresh')
    const editor = createEditor({ element: container, fs: { fs: vault.fs, filepath: 'note.md', autoSave: true }, versions: vault.versions, toolbar: false }) as MarkdownEditor
    made.push({ editor, container, vault })
    await frames(3)
    return { editor, container, vault }
}

const shown = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.ezco-mde-body .cm-editor[data-fence] .cm-content')].map((el) => el.innerText.replace(/\n$/, ''))
const loaded = (container: HTMLElement) => {
    const [app, region] = shown(container)
    return !!app?.includes('return 1') && !!region?.includes('const three = 3')
}

describe('A note with fences that show files, set again', () => {
    it('by its file read back (a refresh): the files unchanged, the blocks still showing them', async () => {
        const { editor, container, vault } = await open()
        await waitFor(() => loaded(container), 5000)
        const versions = async () => (await vault.versions.history('src/App.tsx')).length + (await vault.versions.history('example.ts')).length
        const before = await versions()
        // The note's file written again as it is (a seed write, a sync),
        // and the note read back from it.
        await vault.fs.writeFile('note.md', NOTE + '\n')
        await persistenceOf(editor)!.refresh()
        await frames(3)
        await new Promise((resolve) => setTimeout(resolve, 1500))
        expect(await vault.fs.readFile('src/App.tsx')).toBe(APP)
        expect(await vault.fs.readFile('example.ts')).toBe(EXAMPLE)
        expect(await versions()).toBe(before)
        expect(loaded(container)).toBe(true)
    })

    it('by `setContent` with the same note: nothing written', async () => {
        const { editor, container, vault } = await open()
        await waitFor(() => loaded(container), 5000)
        editor.commands.setContent(NOTE)
        await frames(3)
        await new Promise((resolve) => setTimeout(resolve, 1500))
        expect(await vault.fs.readFile('src/App.tsx')).toBe(APP)
        expect(await vault.fs.readFile('example.ts')).toBe(EXAMPLE)
        expect(loaded(container)).toBe(true)
    })

    it('a save of the note with an unchanged body writes no file, and an edit in the block still does', async () => {
        const { editor, container, vault } = await open()
        await waitFor(() => loaded(container), 5000)
        const history = async () => (await vault.versions.history('src/App.tsx')).length
        const before = await history()
        // Typing in the prose, saved (and every block persisted with it).
        editor.commands.focus('end')
        await userEvent.keyboard(' More.')
        await persistenceOf(editor)!.save()
        await new Promise((resolve) => setTimeout(resolve, 1200))
        expect(await vault.fs.readFile('src/App.tsx')).toBe(APP)
        expect(await history()).toBe(before)
        // A real edit in the block is still written.
        const line = container.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-line') as HTMLElement
        await userEvent.click(line)
        await userEvent.keyboard('{End}// edited')
        await waitFor(async () => (await vault.fs.readFile('src/App.tsx')).includes('// edited'), 4000)
    })
})

describe('The save key in a code block', () => {
    it('saves the note and keeps the browser’s Save Page from running, the focus in a fence', async () => {
        const { editor, container, vault } = await open()
        await waitFor(() => loaded(container), 5000)
        await settingsOf(editor)!.ready
        await settingsOf(editor)!.set('files.autosave', false)
        try {
            editor.commands.focus('end')
            await userEvent.keyboard(' Unsaved.')
            await new Promise((resolve) => setTimeout(resolve, 700))
            expect(await vault.fs.readFile('note.md')).not.toContain('Unsaved.')
            // Into the first fence, then the key.
            const line = container.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-line') as HTMLElement
            await userEvent.click(line)
            await waitFor(() => !!document.activeElement?.closest('.cm-editor[data-fence]'), 2000)
            let prevented: boolean | null = null
            const seen = (event: KeyboardEvent) => {
                if (event.key === 's') prevented = event.defaultPrevented
            }
            window.addEventListener('keydown', seen)
            await userEvent.keyboard('{Control>}s{/Control}')
            window.removeEventListener('keydown', seen)
            expect(prevented).toBe(true)
            await waitFor(async () => (await vault.fs.readFile('note.md')).includes('Unsaved.'), 3000)
        } finally {
            await settingsOf(editor)!.config!.unset('files.autosave', 'device')
        }
    })
})
