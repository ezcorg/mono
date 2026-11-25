// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A save the host did not take is said in the window (mission 11, D fix
 * F1): the host goes away or refuses under a note being written, and the
 * note says so over itself, keeps its words, shows its tab unsaved, and is
 * not closed without a question.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { createEditor, type MarkdownEditor } from './index'
import { createWorkspace, type Workspace } from '../workspace'
import { persistenceOf } from './extensions/filesystem'
import { createAppMenu } from './ui/app-menu'
import type { EditorHost, HostState } from './host'

/** A host whose files take saves until it goes (`go`), as a daemon's do:
 *  the call fails and the host's state says why. */
function hostThatGoes() {
    const files = memoryVfs({ '/note.md': '# On the host\n\nFirst line.\n' })
    let state: HostState = { status: 'ready' }
    const listeners = new Set<() => void>()
    const done = { chosen: 0 }
    const host: EditorHost = {
        label: 'icanhaz on this computer',
        fs: {
            ...files,
            async writeFile(path: string, data: string) {
                if (state.status !== 'ready') throw new Error(state.detail)
                return files.writeFile(path, data)
            },
        } as typeof files,
        state: () => state,
        subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
        actions: () => (state.status === 'ready' ? [] : [{ label: 'Choose the host again', run: () => void done.chosen++ }]),
    }
    const go = (next: HostState) => {
        state = next
        for (const listener of [...listeners]) listener()
    }
    return { host, files, go, done }
}

const notice = () => document.querySelector<HTMLElement>('.ezco-mde-host-notice:not([hidden])')
const asking = () => document.querySelector<HTMLElement>('.ezco-mde-host-ask')
const buttonOf = (within: Element, label: string) => [...within.querySelectorAll('button')].find((b) => b.textContent === label)

describe('A save the host did not take', () => {
    let element: HTMLElement | null = null
    let editor: MarkdownEditor | null = null
    let workspace: Workspace | null = null

    const mount = (width = '900px') => {
        element = document.createElement('div')
        Object.assign(element.style, { width, height: '600px' })
        document.body.appendChild(element)
        return element
    }
    afterEach(() => {
        workspace?.destroy()
        workspace = null
        if (editor && !editor.isDestroyed) editor.destroy()
        editor = null
        element?.remove()
        document.querySelectorAll('.ezco-mde-host-ask').forEach((each) => each.remove())
    })

    /** Type at the end of the note, as a person. */
    async function type(target: MarkdownEditor, words: string) {
        target.commands.focus('end')
        await userEvent.keyboard(words)
    }

    for (const gone of [
        { status: 'refused', detail: 'the files’ grant for eznote is no longer good (revoked at the tray, or lapsed)' },
        { status: 'away', detail: 'icanhaz is not answering (the daemon stopped)' },
    ] as HostState[]) {
        it(`is said over the note and its words are kept: the host ${gone.status}`, async () => {
            const { host, files, go, done } = hostThatGoes()
            editor = createEditor({ element: mount(), host, fs: { filepath: '/note.md', autoSave: true } })
            await expect.poll(() => editor!.getText()).toContain('First line.')
            // While the host is there a save lands, and nothing is said.
            await type(editor, ' Saved words.')
            await expect.poll(() => files.readFile('/note.md'), { timeout: 5000 }).toContain('Saved words.')
            expect(notice()).toBeNull()

            // The host goes; the next words cannot be saved.
            go(gone)
            await type(editor, ' Words the host never took.')
            await expect.poll(() => notice()?.textContent ?? '', { timeout: 5000 }).toContain('Not saved')
            expect(notice()!.textContent).toContain(gone.detail!)
            expect(notice()!.getAttribute('role')).toBe('alert')
            // The words are in the window still, and known unsaved.
            expect(editor.getText()).toContain('Words the host never took.')
            await expect.poll(() => persistenceOf(editor!)!.unsaved(), { timeout: 5000 }).toBe(true)
            expect(await files.readFile('/note.md')).not.toContain('never took')

            // The line stays: more typing does not take it away.
            await type(editor, ' More.')
            expect(notice()).not.toBeNull()
            // What the host offers is on it, and a way to take the words out.
            await userEvent.click(buttonOf(notice()!, 'Choose the host again')!)
            expect(done.chosen).toBe(1)
            expect(buttonOf(notice()!, 'Copy this note’s text')).toBeTruthy()
            // Once every save that set out has failed, the note is still
            // known unsaved (a failed save does not leave it marked saved).
            await expect.poll(() => persistenceOf(editor!)!.saving === 0 && persistenceOf(editor!)!.saveTimeout === null, { timeout: 5000 }).toBe(true)
            expect(persistenceOf(editor)!.unsaved()).toBe(true)
        })
    }

    it('marks the menu’s button while the host is not ready, with nothing pressed', async () => {
        const { host, go } = hostThatGoes()
        editor = createEditor({ element: mount(), host, fs: { filepath: '/note.md', autoSave: true } })
        const menu = createAppMenu({ editor: () => editor })
        document.body.appendChild(menu.element)
        try {
            await expect.poll(() => editor!.getText()).toContain('First line.')
            expect(menu.element.classList.contains('is-host-trouble')).toBe(false)
            // The host goes: the button says so by itself (a mark, and
            // its name for a screen reader), before any menu is opened.
            go({ status: 'away', detail: 'icanhaz is not answering (the daemon stopped)' })
            await expect.poll(() => menu.element.classList.contains('is-host-trouble')).toBe(true)
            expect(menu.element.getAttribute('aria-label')).toBe('Menu (the host is not answering)')
            expect(getComputedStyle(menu.element, '::after').content).not.toBe('none')
            go({ status: 'ready' })
            await expect.poll(() => menu.element.classList.contains('is-host-trouble')).toBe(false)
            expect(menu.element.getAttribute('aria-label')).toBe('Menu')
        } finally {
            menu.destroy()
        }
    })

    it('the gutter’s glyphs follow the note down when the line appears, and back when it goes', async () => {
        // (Fix 40a72646, seen in the running eznote: the line pushed the
        // note down and the glyphs stayed where the blocks had been.)
        const { host, go } = hostThatGoes()
        editor = createEditor({ element: mount(), host, fs: { filepath: '/note.md', autoSave: true } })
        await expect.poll(() => editor!.getText()).toContain('First line.')
        const glyphs = () => [...document.querySelectorAll<HTMLElement>('.ezco-mde-block-icon')]
        const blocks = () => [...editor!.view.dom.children] as HTMLElement[]
        /** How far each glyph stands from the top of its block. */
        const offsets = () =>
            glyphs()
                .slice(0, blocks().length)
                // (`+ 0`: a rounded -0.2 is -0, which is not 0 to `toEqual`.)
                .map((glyph, i) => Math.round(glyph.getBoundingClientRect().top - blocks()[i]!.getBoundingClientRect().top) + 0)
        await expect.poll(() => glyphs().length).toBeGreaterThan(1)
        const placed = offsets()
        const top = blocks()[0]!.getBoundingClientRect().top

        go({ status: 'away', detail: 'icanhaz is not answering (the daemon stopped)' })
        await expect.poll(() => notice()).not.toBeNull()
        // The note moved down by the line's height: the glyphs with it.
        expect(blocks()[0]!.getBoundingClientRect().top).toBeGreaterThan(top + 10)
        await expect.poll(offsets).toEqual(placed)

        go({ status: 'ready' })
        await expect.poll(() => notice()).toBeNull()
        await expect.poll(() => Math.round(blocks()[0]!.getBoundingClientRect().top)).toBe(Math.round(top))
        await expect.poll(offsets).toEqual(placed)
    })

    it('shows the tab unsaved, and a tab with such words is not closed without a question', async () => {
        const { host, go } = hostThatGoes()
        workspace = createWorkspace({ element: mount('1100px'), open: 'note.md', editor: () => ({ host, fs: { autoSave: true }, settings: false }) })
        const pane = workspace.panes()[0]!
        await expect.poll(() => pane.editor.getText()).toContain('First line.')
        go({ status: 'away', detail: 'icanhaz is not answering (the daemon stopped)' })
        await type(pane.editor, ' Words the host never took.')
        // The tab's unsaved mark.
        await expect.poll(() => pane.tabs.tabs()[0]!.dirty, { timeout: 5000 }).toBe(true)
        await expect.poll(() => notice()?.textContent ?? '', { timeout: 5000 }).toContain('Not saved')

        // The tab's own close button: asked first, the tab still there.
        const close = element!.querySelector<HTMLElement>('.cm-toolbar-tab-close')!
        await userEvent.click(close)
        await expect.poll(() => asking()?.textContent ?? '', { timeout: 5000 }).toContain('icanhaz is not answering')
        expect(pane.tabs.tabs().map((tab) => tab.path)).toEqual(['note.md'])
        await userEvent.click(buttonOf(asking()!, 'Cancel')!)
        expect(asking()).toBeNull()
        expect(pane.editor.getText()).toContain('Words the host never took.')

        // Asked again, and closed only by the press that says so.
        await userEvent.click(element!.querySelector<HTMLElement>('.cm-toolbar-tab-close')!)
        await expect.poll(() => asking(), { timeout: 5000 }).not.toBeNull()
        expect(buttonOf(asking()!, 'Copy this note’s text')).toBeTruthy()
        await userEvent.click(buttonOf(asking()!, 'Close without them')!)
        await expect.poll(() => workspace!.panes()[0]!.tabs.tabs().some((tab) => tab.path === 'note.md')).toBe(false)
    })

    it('closes a tab at once when its words can still be saved', async () => {
        const { host, files } = hostThatGoes()
        workspace = createWorkspace({ element: mount('1100px'), open: 'note.md', editor: () => ({ host, fs: { autoSave: true }, settings: false }) })
        const pane = workspace.panes()[0]!
        await expect.poll(() => pane.editor.getText()).toContain('First line.')
        await type(pane.editor, ' Typed and closed.')
        await userEvent.click(element!.querySelector<HTMLElement>('.cm-toolbar-tab-close')!)
        expect(asking()).toBeNull()
        await expect.poll(() => files.readFile('/note.md'), { timeout: 5000 }).toContain('Typed and closed.')
        await expect.poll(() => workspace!.panes()[0]!.tabs.tabs().some((tab) => tab.path === 'note.md')).toBe(false)
    })
})
