// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { EditorView } from '@codemirror/view'
import { memoryVfs } from '@joinezco/storage'
import { fileChangeBus, getFileIcon } from '@joinezco/codeblock'
import { Vault } from '@joinezco/vault'
import { createEditor } from '../index'
import { removeStaleStandIns } from './codeblock'
import { createTestContainer, getMarkdownContent, trackEditors, waitFor } from '../../../test/utils'

/**
 * An unnamed fence (```` ```ts ````) gets a stand-in file for its language
 * services: hidden beside the note, written from the fence, never named in
 * the note.
 */

const { created, openVault } = trackEditors()

const NOTE = ['# Code', '', '```ts', 'const a = 1', '```', '', 'Between.', '', '```ts', 'const b = 2', '```', '', '```sh', 'ls', '```', '', '```src/lib.ts', 'export {}', '```'].join('\n')

const open = () =>
    openVault({ 'notes/plan.md': NOTE, 'src/lib.ts': 'export {}\n' }, {
        path: 'notes/plan.md',
        autoSave: true,
        codeblock: { standIns: true },
        until: (editor) => editor.getText().includes('Between'),
    })

describe('An unnamed code fence', () => {
    it('is opened as a hidden stand-in file beside the note, one per fence, and stays unnamed', async () => {
        const { editor, vault, container } = await open()
        await waitFor(async () => (await vault.fs.exists('notes/.plan.1.ts')) && (await vault.fs.exists('notes/.plan.2.ts')), 5000)
        expect(await vault.fs.readFile('notes/.plan.1.ts')).toBe('const a = 1')
        expect(await vault.fs.readFile('notes/.plan.2.ts')).toBe('const b = 2')
        // A language without services, and a named fence, get none.
        expect(await vault.fs.exists('notes/.plan.1.sh')).toBe(false)
        expect(await vault.fs.exists('notes/.plan.3.ts')).toBe(false)
        // The note is as it was: the fences unnamed.
        expect(getMarkdownContent(editor)).toBe(NOTE)
        // The block's toolbar names the language, not the stand-in.
        await waitFor(() => [...container.querySelectorAll<HTMLInputElement>('.cm-toolbar-input')].some((i) => i.value === 'ts'), 3000)
        const inputs = [...container.querySelectorAll<HTMLInputElement>('.cm-toolbar-input')].map((i) => i.value)
        expect(inputs.some((v) => v.includes('.plan.'))).toBe(false)
        expect(inputs).toContain('src/lib.ts')
        // Hidden files are not the vault's business.
        expect(vault.paths().some((p) => p.includes('.plan.'))).toBe(false)
    })

    it('numbers a fence inside a list item with the rest, so it never shares a stand-in with a fence at the top level', async () => {
        const NESTED = ['# Code', '', '- An item', '', '  ```ts', '  const n = 1', '  ```', '', '```ts', 'const t = 2', '```', '', 'Between.'].join('\n')
        const { editor, vault } = await openVault({ 'notes/plan.md': NESTED }, {
            path: 'notes/plan.md',
            autoSave: true,
            codeblock: { standIns: true },
            until: (editor) => editor.getText().includes('Between'),
        })
        await waitFor(async () => (await vault.fs.exists('notes/.plan.1.ts')) && (await vault.fs.exists('notes/.plan.2.ts')), 5000)
        expect(await vault.fs.readFile('notes/.plan.1.ts')).toBe('const n = 1')
        expect(await vault.fs.readFile('notes/.plan.2.ts')).toBe('const t = 2')
        // Neither fence took the other's text (the first was both fences'
        // stand-in once, and the second's text overwrote the first's).
        await new Promise((r) => setTimeout(r, 300))
        expect(getMarkdownContent(editor)).toBe(NESTED)
    })

    it('writes nothing to the note when a stand-in is only read into its fence', async () => {
        const vault = await Vault.open(memoryVfs({ 'notes/plan.md': NOTE, 'src/lib.ts': 'export {}\n' }), { watch: false })
        const container = createTestContainer(`shadow-${created.length}`)
        const events: string[] = []
        const trs: string[] = []
        const editor = createEditor({
            element: container,
            fs: { fs: vault.fs, filepath: 'notes/plan.md', autoSave: true },
            links: { resolver: vault.links, index: vault.links },
            search: vault.search,
            files: vault.files,
            codeblock: { standIns: true },
            onTransaction: ({ transaction }) => {
                if (transaction.docChanged) trs.push(JSON.stringify(transaction.steps.map((s) => s.toJSON())).slice(0, 240))
            },
        })
        created.push({ editor, container })
        ;(editor.storage as any).persistence.subscribe((e: { type: string }) => events.push(e.type))
        await waitFor(() => editor.getText().includes('Between'), 3000)
        await waitFor(async () => vault.fs.exists('notes/.plan.1.ts'), 5000)
        await new Promise((r) => setTimeout(r, 1200))
        // The stand-ins were read into their fences, and the named fence's
        // file into its own: none of that is an edit of the note.
        expect(events.filter((e) => e === 'save')).toEqual([])
        expect(trs.length).toBeGreaterThan(0)
    })

    it('removes stand-ins the note has no fence for any more, when it opens', async () => {
        const { editor, vault } = await open()
        await waitFor(async () => (await vault.fs.exists('notes/.plan.1.ts')) && (await vault.fs.exists('notes/.plan.2.ts')), 5000)
        // The second fence goes, and the note is reopened: its stand-in is gone.
        const md = getMarkdownContent(editor).replace('```ts\nconst b = 2\n```\n\n', '')
        await vault.fs.writeFile('notes/plan.md', md)
        await (editor.storage as any).persistence.loadFile('src/lib.ts')
        await (editor.storage as any).persistence.loadFile('notes/plan.md')
        await waitFor(async () => !(await vault.fs.exists('notes/.plan.2.ts')), 5000)
        expect(await vault.fs.exists('notes/.plan.1.ts')).toBe(true)
    })

    it('follows the fence as it is edited', async () => {
        const { editor, vault, container } = await open()
        await waitFor(() => vault.fs.exists('notes/.plan.1.ts'), 5000)
        const cm = container.querySelector('.cm-content') as HTMLElement
        await waitFor(() => cm.textContent?.includes('const a = 1') ?? false, 3000)
        // Type into the first block through its CodeMirror view.
        const view = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
        expect(view).toBeTruthy()
        view.dispatch({ changes: { from: view.state.doc.length, insert: '\nconst c = 3' }, userEvent: 'input.type' })
        await waitFor(() => getMarkdownContent(editor).includes('const a = 1\nconst c = 3'), 3000)
        await waitFor(async () => (await vault.fs.readFile('notes/.plan.1.ts')) === 'const a = 1\nconst c = 3', 5000)
        expect(getMarkdownContent(editor)).toContain('```ts\nconst a = 1\nconst c = 3\n```')
    })

    // ── Mission 2, 3c: the window drawn at once; nested stand-ins kept ──
    it('is drawn as its window before its stand-in is written, then opens the fence’s text, not an older file’s', async () => {
        // A stand-in an earlier session left, with other text; its write held.
        const store = memoryVfs({ 'notes/plan.md': '# Code\n\n- An item\n\n  ```ts\n  const a = 1\n  ```\n\nAfter.', 'notes/.plan.1.ts': 'const stale = 0' })
        let release = () => {}
        const held = new Promise<void>((resolve) => { release = resolve })
        const fs = new Proxy(store, {
            get(target, prop) {
                const value = Reflect.get(target, prop, target)
                if (prop === 'writeFile') return async (path: string, text: string) => { if (path.endsWith('.plan.1.ts')) await held; return target.writeFile(path, text) }
                return typeof value === 'function' ? value.bind(target) : value
            },
        })
        const { editor, container } = await openVault({}, { on: fs, path: 'notes/plan.md', autoSave: true, codeblock: { standIns: true }, until: (e) => e.getText().includes('After') })
        // While the write waits: the window, with its bar, tab and line numbers.
        await waitFor(() => !!container.querySelector('.cm-editor[data-fence] .cm-toolbar-input'), 3000)
        const block = container.querySelector<HTMLElement>('.cm-editor[data-fence]')!
        expect(block.closest('li')).not.toBeNull()
        expect(block.querySelector<HTMLInputElement>('.cm-toolbar-input')!.value).toBe('ts')
        expect(block.querySelector('.cm-toolbar-tabs, .cm-toolbar-strip')).not.toBeNull()
        expect(block.querySelector('.cm-lineNumbers')).not.toBeNull()
        expect(getComputedStyle(block.querySelector('.cm-scroller')!).borderTopWidth).toBe('1px')
        expect(parseFloat(getComputedStyle(block.querySelector('.cm-content')!).fontSize)).toBe(16)
        expect(block.querySelector('.cm-content')!.textContent).toBe('const a = 1')
        // Written: the block opens the file, which holds the fence's text.
        release()
        await waitFor(async () => (await store.readFile('notes/.plan.1.ts')) === 'const a = 1', 3000)
        await new Promise((r) => setTimeout(r, 300))
        expect(block.querySelector('.cm-content')!.textContent).toBe('const a = 1')
        expect(getMarkdownContent(editor)).toContain('const a = 1')
        expect(getMarkdownContent(editor)).not.toContain('stale')
    })

    it('keeps the stand-ins of fences in lists and quotes when the note opens, and removes only those past them', async () => {
        const NESTED = ['- An item', '', '  ```ts', '  const a = 1', '  ```', '', '> ```ts', '> const b = 2', '> ```', '', 'After.'].join('\n')
        const { editor, vault } = await openVault({ 'notes/plan.md': NESTED, 'notes/.plan.3.ts': 'gone' }, {
            path: 'notes/plan.md',
            codeblock: { standIns: true },
            until: (e) => e.getText().includes('After'),
        })
        await waitFor(async () => !(await vault.fs.exists('notes/.plan.3.ts')), 3000)
        await new Promise((r) => setTimeout(r, 300))
        expect(await vault.fs.readFile('notes/.plan.1.ts')).toBe('const a = 1')
        expect(await vault.fs.readFile('notes/.plan.2.ts')).toBe('const b = 2')
        // The count itself: two nested `ts` fences, nothing of theirs removed.
        expect(await removeStaleStandIns(vault.fs, 'notes/plan.md', editor.state.doc, editor.schema.nodes.ezcodeBlock)).toEqual([])
    })

    // ── Mission 2, 3d: the field keeps the language ──
    it('keeps the language in its field, not the stand-in’s name, whatever is pressed, and still searches files', async () => {
        const JS = ['# Code', '', '```javascript', 'console.log(1)', '```', '', 'After.'].join('\n')
        const { container } = await openVault({ 'notes/test.md': JS, 'src/lib.ts': 'export {}\n' }, {
            path: 'notes/test.md',
            codeblock: { standIns: true },
            until: (e) => e.getText().includes('After'),
        })
        await waitFor(() => container.querySelector<HTMLInputElement>('.cm-editor[data-fence] .cm-toolbar-input')?.value === 'javascript', 3000)
        const block = container.querySelector<HTMLElement>('.cm-editor[data-fence]')!
        const field = block.querySelector<HTMLInputElement>('.cm-toolbar-input')!
        const code = block.querySelector<HTMLElement>('.cm-content')!
        const steps: [string, string][] = []
        const look = async (step: string) => {
            await new Promise((r) => setTimeout(r, 150))
            steps.push([step, field.value])
        }
        await userEvent.click(field); await look('field clicked')
        await userEvent.keyboard('{Escape}'); await look('Escape in the field')
        await userEvent.click(code); await look('code clicked')
        await userEvent.click(field); await look('field clicked again')
        await userEvent.click(code); await look('back in the code')
        await userEvent.keyboard('{Escape}'); await look('Escape in the code')
        await userEvent.click(container.querySelector('.ezco-mde-body > h1')!); await look('away')
        await userEvent.click(field); await userEvent.keyboard('x'); await userEvent.keyboard('{Escape}'); await look('typed and Escaped')
        await userEvent.click(field); await userEvent.keyboard('{Escape}'); await userEvent.keyboard('{Escape}'); await look('Escape twice')
        await userEvent.click(container.querySelector('.ezco-mde-body > h1')!); await look('away again')
        expect(steps.filter(([, value]) => value !== 'javascript')).toEqual([])
        // At rest, the language's icon (its file's, `.js`), not a blank page.
        await userEvent.unhover(block)
        await waitFor(() => block.querySelector('.cm-toolbar-state-icon')!.textContent === getFileIcon('a.js').glyph, 2000)
        // Typing in it still looks for files.
        await userEvent.click(field)
        await userEvent.keyboard('{Control>}a{/Control}lib')
        await waitFor(() => [...block.querySelectorAll('.cm-search-result')].some((r) => r.textContent?.includes('src/lib.ts')), 3000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => field.value === 'javascript', 2000)
    })

    // ── Review of 3c: a stand-in the store will not take ──
    for (const failing of ['once', 'always'] as const) {
        it(`keeps the fence's code when its stand-in's write fails ${failing}, and takes what is typed`, async () => {
            const NOTE = '# Code\n\n- An item\n\n  ```ts\n  const a = 1\n  ```\n\nAfter.'
            const store = memoryVfs({ 'notes/plan.md': NOTE })
            let failed = 0
            const warnings: unknown[][] = []
            const errors: unknown[][] = []
            const warn = console.warn
            const error = console.error
            console.warn = (...args: unknown[]) => { warnings.push(args); warn(...args) }
            console.error = (...args: unknown[]) => { errors.push(args); error(...args) }
            try {
                const fs = new Proxy(store, {
                    get(target, prop) {
                        const value = Reflect.get(target, prop, target)
                        if (prop === 'writeFile') return async (path: string, text: string) => {
                            if (path.endsWith('.plan.1.ts') && (failing === 'always' || failed === 0)) {
                                failed++
                                throw new Error('the store is full')
                            }
                            return target.writeFile(path, text)
                        }
                        return typeof value === 'function' ? value.bind(target) : value
                    },
                })
                const { editor, container } = await openVault({}, { on: fs, path: 'notes/plan.md', autoSave: true, codeblock: { standIns: true }, until: (e) => e.getText().includes('After') })
                await waitFor(() => !!container.querySelector('.cm-editor[data-fence] .cm-toolbar-input'), 3000)
                const block = container.querySelector<HTMLElement>('.cm-editor[data-fence]')!
                await new Promise((r) => setTimeout(r, 500))
                expect(block.querySelector('.cm-content')!.textContent).toBe('const a = 1')
                expect(getMarkdownContent(editor)).toBe(NOTE)
                // Typed at the code's end: in the block and in the note.
                await userEvent.click(block.querySelector('.cm-line')!)
                await userEvent.keyboard('{End};')
                await waitFor(() => getMarkdownContent(editor).includes('const a = 1;'), 2000)
                await new Promise((r) => setTimeout(r, 1500))
                expect(block.querySelector('.cm-content')!.textContent).toBe('const a = 1;')
                expect(getMarkdownContent(editor)).toBe(NOTE.replace('const a = 1', 'const a = 1;'))
                if (failing === 'once') {
                    // The store took the save after.
                    await waitFor(async () => (await store.readFile('notes/.plan.1.ts').catch(() => '')) === 'const a = 1;', 3000)
                } else {
                    expect(await store.exists('notes/.plan.1.ts')).toBe(false)
                    expect(failed).toBeGreaterThan(1)
                    // Said once, not on every save.
                    expect(warnings.filter((w) => String(w[0]).includes('stand-in')).length).toBe(1)
                    expect(errors.filter((e) => String(e[0]).includes('Failed to save')).length).toBe(0)
                }
            } finally {
                console.warn = warn
                console.error = error
            }
        })
    }

    it('tells the other views of its stand-in on the same store what it saves', async () => {
        const { vault, container } = await openVault({ 'notes/plan.md': '```ts\nconst a = 1\n```\n\nAfter.' }, {
            path: 'notes/plan.md',
            autoSave: true,
            codeblock: { standIns: true },
            until: (e) => e.getText().includes('After'),
        })
        await waitFor(async () => await vault.fs.exists('notes/.plan.1.ts'), 3000)
        // Another view of the file, over the store itself (not the block's wrapper).
        const other = new EditorView()
        const heard: string[] = []
        const off = fileChangeBus.subscribe(vault.fs, 'notes/.plan.1.ts', other, (content) => heard.push(content))
        try {
            const block = container.querySelector<HTMLElement>('.cm-editor[data-fence]')!
            await userEvent.click(block.querySelector('.cm-line')!)
            await userEvent.keyboard('{End};')
            await waitFor(() => heard.includes('const a = 1;'), 4000)
        } finally {
            off()
            other.destroy()
        }
    })
})

