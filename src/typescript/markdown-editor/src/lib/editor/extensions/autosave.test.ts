// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, afterEach } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'
import { FileSystem } from './filesystem'
import { frames, waitFor } from '../../../test/utils'
import { Testing, testingOf } from '../testing'
import { userEvent } from '@vitest/browser/context'

/**
 * Autosave + file-navigation race.
 *
 * Repro of the reported bug: with `autoSave: true`, opening a second file
 * (test.md → README.md) could write the *newly loaded* file's content to the
 * *previous* file's path — the debounced save fired against a stale filepath.
 */

type Files = Record<string, string>

function makeMockFs(initial: Files) {
    const files: Files = { ...initial }
    const writes: Array<{ path: string; data: string }> = []
    const fs: any = {
        readFile: async (p: string) => {
            if (!(p in files)) throw new Error('ENOENT: ' + p)
            return files[p]
        },
        writeFile: async (p: string, data: string) => {
            files[p] = data
            writes.push({ path: p, data })
        },
        // Unused by these tests, but VfsInterface-shaped so nothing throws.
        watch: async function* () {},
        mkdir: async () => {},
        readDir: async () => [],
        exists: async (p: string) => p in files,
        stat: async () => ({}),
        unlink: async (p: string) => { delete files[p] },
    }
    return { fs, files, writes }
}

function makeEditor(fs: any, filepath: string, autoSave: boolean) {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const editor = new Editor({
        element: el,
        extensions: [
            StarterKit,
            Markdown.configure({ html: false }),
            FileSystem.configure({ fs, filepath, autoSave }),
            // The test surface: what these tests wait on instead of the
            // clock (a load done, a save scheduled and written).
            Testing,
        ],
    })
    return { editor, el }
}

/** Until the editor has loaded its file and nothing is under way (was
 *  `tick(150)`, "the initial load settles"). */
async function loaded(editor: Editor): Promise<void> {
    await waitFor(() => !!testingOf(editor) && (editor.storage as any).markdown.getMarkdown().length > 0, 3000, 10)
    await idle(editor)
}

/** Until nothing is under way: no load, no save scheduled (autosave's
 *  500 ms pause) or being written. It stands for the `tick(700)`s ("let the
 *  debounced autosave fire") and the `tick(50)`s after a leave. */
const idle = (editor: Editor) => testingOf(editor)!.whenIdle({ timeout: 5000 })

describe('FileSystem autosave / file navigation', () => {
    let editor: Editor | undefined
    let el: HTMLElement | undefined
    afterEach(() => {
        editor?.destroy()
        el?.remove()
        editor = undefined
        el = undefined
    })

    it('does not write the newly-opened file content to the previous file path', async () => {
        const { fs, files, writes } = makeMockFs({ 'test.md': '# Test\n', 'README.md': '# Readme\n' })
        ;({ editor, el } = makeEditor(fs, 'test.md', true))
        await loaded(editor!)

        // Replicate a file open: swap in the new content, then point the
        // persistence layer at the new path (the order the toolbar uses).
        const readme = await fs.readFile('README.md')
        editor!.commands.setContent(readme)
        ;(editor!.storage as any).persistence.options.filepath = 'README.md'

        await idle(editor!) // the debounced autosave fired

        // The bug writes README's content into test.md.
        expect(writes.some((w) => w.path === 'test.md' && /Readme/.test(w.data))).toBe(false)
        expect(files['test.md']).toBe('# Test\n')
    })

    it('flushes unsaved edits to the outgoing file before loading the next', async () => {
        const { fs, files } = makeMockFs({ 'test.md': '# Test\n', 'README.md': '# Readme\n' })
        ;({ editor, el } = makeEditor(fs, 'test.md', true))
        await loaded(editor!)

        // Edit test.md (schedules a debounced save) then immediately navigate.
        editor!.commands.setContent('# Test edited\n')
        await (editor!.storage as any).persistence.loadFile('README.md')
        await idle(editor!)

        // The outgoing edit must be persisted to test.md — not lost, and never
        // written to README.
        expect(files['test.md']).toMatch(/Test edited/)
        expect(files['test.md']).not.toMatch(/Readme/)
        expect(files['README.md']).toBe('# Readme\n')
    })

    // "Save as you type" off means no write per keystroke, not that edits
    // are dropped on the way out: leaving a file, closing the editor or the
    // page going away writes them.
    for (const [how, leave] of [
        ['another file is opened', (ed: Editor) => (ed.storage as any).persistence.loadFile('README.md')],
        ['the file is closed', (ed: Editor) => (ed.storage as any).persistence.close()],
        ['the page goes away', async () => {
            window.dispatchEvent(new Event('pagehide'))
        }],
    ] as const) {
        it(`with autosave off, writes the unsaved edits when ${how}`, async () => {
            const { fs, files } = makeMockFs({ 'test.md': '# Test\n', 'README.md': '# Readme\n' })
            ;({ editor, el } = makeEditor(fs, 'test.md', false))
            await loaded(editor!)
            editor!.commands.focus('end')
            await frames(1)
            await userEvent.keyboard(' kept')
            // Idle with autosave off: no save scheduled, so none is coming.
            await idle(editor!)
            // Not written as typed.
            expect(files['test.md']).toBe('# Test\n')
            expect((editor!.storage as any).persistence.dirty).toBe(true)
            await leave(editor!)
            await idle(editor!)
            expect(files['test.md']).toMatch(/kept/)
            expect(files['README.md']).toBe('# Readme\n')
        })
    }

    it('with autosave on, still writes nothing on leaving when nothing is unsaved', async () => {
        const { fs, writes } = makeMockFs({ 'test.md': '# Test\n', 'README.md': '# Readme\n' })
        ;({ editor, el } = makeEditor(fs, 'test.md', true))
        await loaded(editor!)
        await (editor!.storage as any).persistence.loadFile('README.md')
        await idle(editor!)
        expect(writes).toEqual([])
    })

    it('keeps the last edits when the open file is opened again', async () => {
        const { fs, files } = makeMockFs({ 'test.md': '# Test\n' })
        ;({ editor, el } = makeEditor(fs, 'test.md', true))
        await loaded(editor!)

        // Within the debounce, open the same file again (from the file tree, the palette).
        editor!.commands.setContent('# Test edited\n')
        await (editor!.storage as any).persistence.loadFile('test.md')

        expect((editor!.storage as any).markdown.getMarkdown()).toMatch(/Test edited/)
        await idle(editor!)
        expect(files['test.md']).toMatch(/Test edited/)
    })

    it('keeps opening a file out of the undo history', async () => {
        const { fs, files } = makeMockFs({ 'test.md': '# Test\n', 'README.md': '# Readme\n' })
        ;({ editor, el } = makeEditor(fs, 'test.md', true))
        await loaded(editor!)
        await (editor!.storage as any).persistence.loadFile('README.md')
        // Undo must not bring back the file shown before (for autosave to write
        // into this one), nor empty the file just opened.
        editor!.commands.undo()
        editor!.commands.undo()
        expect((editor!.storage as any).markdown.getMarkdown()).toBe('# Readme')
        await idle(editor!)
        expect(files['README.md']).toBe('# Readme\n')
    })

    it('autosaves edits to the newly opened file, not the previous one', async () => {
        const { fs, files } = makeMockFs({ 'test.md': '# Test\n', 'README.md': '# Readme\n' })
        ;({ editor, el } = makeEditor(fs, 'test.md', true))
        await loaded(editor!)

        await (editor!.storage as any).persistence.loadFile('README.md')
        editor!.commands.setContent('# Readme edited\n') // edit the now-current file
        await idle(editor!)

        expect(files['README.md']).toMatch(/Readme edited/)
        expect(files['test.md']).toBe('# Test\n') // untouched
    })

    it('writes a note read with CRLF line endings back with CRLF, and one read with LF with LF', async () => {
        const { fs, files } = makeMockFs({ 'crlf.md': '# Title\r\n\r\nOne.\r\n\r\nTwo.', 'lf.md': '# Title\n\nOne.' })
        ;({ editor, el } = makeEditor(fs, 'crlf.md', true))
        await loaded(editor!)
        // The editor holds LF, as markdown-it reads it.
        expect((editor!.storage as any).markdown.getMarkdown()).toBe('# Title\n\nOne.\n\nTwo.')
        editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, ' More.')
        await idle(editor!)
        expect(files['crlf.md']).toBe('# Title\r\n\r\nOne.\r\n\r\nTwo. More.')
        await (editor!.storage as any).persistence.loadFile('lf.md')
        editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, ' More.')
        await idle(editor!)
        expect(files['lf.md']).toBe('# Title\n\nOne. More.')
    })

    it('keeps the newline a note ended with, through an edit undone', async () => {
        const { fs, files } = makeMockFs({ 'end.md': '# Title\n\nOne.\n', 'crlf.md': 'One.\r\n' })
        ;({ editor, el } = makeEditor(fs, 'end.md', true))
        await loaded(editor!)
        editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, ' More.')
        editor!.commands.undo()
        await idle(editor!)
        expect(files['end.md']).toBe('# Title\n\nOne.\n')
        await (editor!.storage as any).persistence.loadFile('crlf.md')
        editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, ' More.')
        await idle(editor!)
        expect(files['crlf.md']).toBe('One. More.\r\n')
    })

    it('writes a note with only lone CR endings with LF', async () => {
        const { fs, files } = makeMockFs({ 'mac.md': 'One.\r\rTwo.' })
        ;({ editor, el } = makeEditor(fs, 'mac.md', true))
        await loaded(editor!)
        editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, ' More.')
        await idle(editor!)
        expect(files['mac.md']).toBe('One.\n\nTwo. More.')
    })
})
