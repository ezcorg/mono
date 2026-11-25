// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { createEditor, type MarkdownEditor } from './index'
import { createAppMenu, type AppMenu } from './ui/app-menu'
import { hostOf, overHost, type EditorHost, type HostState } from './host'
import type { Inference } from './inference'
import type { TerminalHost } from './extensions/terminal'

/** A model that says one word. */
const model = (word: string): Inference => ({
    async *complete() {
        yield { type: 'text', text: word }
    },
})

/** A terminal host that opens nothing. */
const shells = (): TerminalHost => ({ open: () => Promise.reject(new Error('no shell in a test')) })

function daemonLike(over: Partial<EditorHost> = {}): EditorHost {
    return { label: 'icanhaz on this computer', fs: memoryVfs({ '/note.md': '# On the host\n' }), terminal: shells(), inference: model('host'), ...over }
}

describe('One host for everything', () => {
    let element: HTMLElement
    let editor: MarkdownEditor | null = null
    let menu: AppMenu | null = null

    const mount = () => {
        element = document.createElement('div')
        document.body.appendChild(element)
        return element
    }
    afterEach(() => {
        menu?.destroy()
        menu = null
        editor?.destroy()
        editor = null
        element?.remove()
    })

    it('takes the files, the terminals and the model from the host it was given', async () => {
        const host = daemonLike()
        editor = createEditor({ element: mount(), host, fs: { filepath: '/note.md' } })
        await expect.poll(() => editor!.storage.markdown.getMarkdown()).toContain('On the host')
        // The prose actions are offered: the model is the host's.
        expect((editor.storage as unknown as { proseAI: { inference: unknown } }).proseAI.inference).toBe(host.inference)
        expect(hostOf(editor)).toBe(host)
    })

    it('refuses a terminal from somewhere else beside a host', () => {
        expect(() => createEditor({ element: mount(), host: daemonLike(), terminal: shells() })).toThrow(/One host for everything/)
    })

    it('refuses a model from somewhere else beside a host', () => {
        expect(() => createEditor({ element: mount(), host: daemonLike(), inference: model('elsewhere') })).toThrow(/`inference` was also given/)
    })

    it('refuses files from somewhere else beside a host, the toolbar’s too', () => {
        const other = memoryVfs({})
        expect(() => createEditor({ element: mount(), host: daemonLike(), fs: { fs: other } })).toThrow(/`fs\.fs` was also given/)
        expect(() => createEditor({ element: mount(), host: daemonLike(), toolbar: { fs: other } })).toThrow(/`toolbar\.fs` was also given/)
    })

    it('does not borrow what the host lacks: no model on the host, no prose actions', () => {
        editor = createEditor({ element: mount(), host: daemonLike({ inference: undefined }) })
        expect((editor.storage as unknown as { proseAI: { inference: unknown } }).proseAI.inference).toBeUndefined()
    })

    it('lets a shell lay a view over the host’s own files, and nothing else', async () => {
        const host = daemonLike()
        // A view made from the host's files: here, one that marks what it reads.
        const over = overHost(host, (fs) => ({ ...fs, readFile: async (path: string) => `${await fs.readFile(path)}\nseen through the vault\n` }) as typeof fs)
        expect(over.terminal).toBe(host.terminal)
        expect(over.inference).toBe(host.inference)
        editor = createEditor({ element: mount(), host: over, toolbar: { fs: over.fs }, fs: { filepath: '/note.md' } })
        expect(hostOf(editor)!.label).toBe('icanhaz on this computer')
        // What the editor shows was read from the host's files, through the view.
        await expect.poll(() => editor!.storage.markdown.getMarkdown()).toContain('seen through the vault')
        expect(editor.storage.markdown.getMarkdown()).toContain('On the host')
    })

    it('cannot check what a vault supplies: `files` beside a host is taken as the host’s (a known limit)', () => {
        // `files`, `versions`, `search`, `links` carry no filesystem the
        // editor can compare: they are the host's only when the vault
        // was opened over the host's files (`overHost`). Held here so the
        // limit is a written one.
        const files = { create: async () => {}, move: async () => {}, remove: async () => {} }
        editor = createEditor({ element: mount(), host: daemonLike(), files: files as never })
        expect(hostOf(editor)).not.toBeNull()
    })

    it('says which host it is on at the foot of the app’s menu, and what is wrong with it', async () => {
        let state: HostState = { status: 'ready' }
        const listeners = new Set<() => void>()
        let asked = 0
        const host = daemonLike({
            state: () => state,
            subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
            actions: () => (state.status === 'ready' ? [] : [{ label: 'Ask again', run: () => void asked++ }]),
        })
        editor = createEditor({ element: mount(), host })
        menu = createAppMenu({ editor: () => editor, about: 'test 0.0.0' })
        document.body.appendChild(menu.element)

        await userEvent.click(menu.element)
        const notes = () => [...document.querySelectorAll('.ezco-mde-app-menu .ezco-mde-context-menu-note')].map((n) => n.textContent)
        expect(notes()).toContain('Host: icanhaz on this computer')
        await userEvent.keyboard('{Escape}')

        // The daemon revokes the files: the line says so, and offers the way on.
        state = { status: 'refused', detail: 'icanhaz revoked the files for this application, and this sentence is long enough that it would widen a menu whose notes did not wrap inside the width its rows give' }
        for (const listener of listeners) listener()
        await userEvent.click(menu.element)
        // Its line stays short (a menu's rows do not wrap); the sentence
        // stands under it, inside the menu's width.
        expect(notes()).toContain('Host: icanhaz on this computer (refused)')
        expect(notes().some((note) => note?.startsWith('icanhaz revoked the files'))).toBe(true)
        // The sentence did not widen the menu past its rows.
        expect(document.querySelector('.ezco-mde-app-menu')!.getBoundingClientRect().width).toBeLessThan(400)
        const menuBox = document.querySelector('.ezco-mde-app-menu')!.getBoundingClientRect()
        for (const note of document.querySelectorAll('.ezco-mde-app-menu .ezco-mde-context-menu-note')) {
            expect(note.getBoundingClientRect().right).toBeLessThanOrEqual(menuBox.right)
        }
        const again = [...document.querySelectorAll<HTMLElement>('.ezco-mde-app-menu [role="menuitem"]')].find((row) => row.textContent?.includes('Ask again'))
        expect(again).toBeTruthy()
        await userEvent.click(again!)
        expect(asked).toBe(1)
    })

    it('says it on the settings page too: the host, what it gives, what it lacks', async () => {
        let state: HostState = { status: 'ready' }
        const listeners = new Set<() => void>()
        const host = daemonLike({
            detail: 'Notes in /srv/notes',
            inference: undefined,
            state: () => state,
            subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
            actions: () => [{ label: 'Choose the host again', run: () => {} }],
        })
        editor = createEditor({ element: mount(), host, settings: {} })
        ;(editor.commands as unknown as { openSettings(section: string): boolean }).openSettings('advanced')
        const row = () => document.querySelector('.ezco-mde-settings-host')
        await expect.poll(() => row()?.querySelector('.ezco-mde-settings-label')?.textContent).toBe('icanhaz on this computer')
        expect(row()!.textContent).toContain('Notes in /srv/notes. Gives the files and terminals; no writing help on this host.')
        expect(row()!.querySelector('button')!.textContent).toBe('Choose the host again')
        // The words have the row's width; the buttons stand under them.
        const words = row()!.querySelector('.ezco-mde-settings-row-text')!.getBoundingClientRect()
        const buttons = row()!.querySelector('.ezco-mde-settings-control')!.getBoundingClientRect()
        expect(buttons.top).toBeGreaterThanOrEqual(words.bottom)
        expect(words.width).toBeGreaterThan(row()!.getBoundingClientRect().width * 0.8)
        expect(Math.abs(buttons.left - words.left)).toBeLessThan(1)

        state = { status: 'away', detail: 'icanhaz is not answering' }
        for (const listener of listeners) listener()
        await expect.poll(() => row()!.textContent).toContain('icanhaz is not answering. Notes in /srv/notes.')
    })
})
