// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs, type VfsInterface } from '@joinezco/storage'
import { trackEditors, waitFor } from '../../../test/utils'

/**
 * A note's code blocks read their files after the note is shown (seconds
 * later in Firefox's OPFS). A read landing must leave the focus, the caret
 * and the scroll where they are: it used to move the note's caret into the
 * block, and with the note focused (it takes the focus on mount, or the
 * reader had just clicked) the block's toolbar field took the focus, the
 * page scrolled to it, and what the reader typed went into the field
 * (acceptance F3/G4, `m3-focus.md`).
 */

const { openVault } = trackEditors()

const FILLER = Array.from({ length: 30 }, (_, i) => `Filler paragraph ${i + 1}, to put the code blocks below the fold.`)
const NOTE = ['# Focus', '', 'The line to click.', '', ...FILLER.flatMap((line) => [line, '']), '```src/App.tsx', '```', '', 'Between the fences.', '', '```', '```', '', 'The end.'].join('\n')
const APP = 'export const App = () => null\n'

/** A filesystem whose reads of `src/App.tsx` wait for `release()`: the
 *  file's text arriving when the test says, after the note is shown. */
function slowReads(files: Record<string, string>): { fs: VfsInterface; release: () => void } {
    const inner = memoryVfs(files)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const fs = new Proxy(inner, {
        get(target, key, receiver) {
            const value = Reflect.get(target, key, receiver)
            // The code block reads its file with `readBytes`.
            if (key === 'readFile' || key === 'readBytes') {
                return async (path: string, ...rest: unknown[]) => {
                    if (String(path).endsWith('App.tsx')) await gate
                    return (value as (...a: unknown[]) => unknown).call(target, path, ...rest)
                }
            }
            return typeof value === 'function' ? value.bind(target) : value
        },
    })
    return { fs, release }
}

const frames = async (n = 3) => {
    for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r))
}

/** The scroll offsets of the container and the page, for "nothing moved". */
const scrollOf = (container: HTMLElement) => ({ container: container.scrollTop, page: document.scrollingElement?.scrollTop ?? 0 })

const appBlockRead = (container: HTMLElement) =>
    [...container.querySelectorAll('.cm-editor')].some((e) => e.querySelector<HTMLInputElement>('.cm-toolbar-input')?.value === 'src/App.tsx' && (e.querySelector('.cm-content')?.textContent ?? '').includes('export const App'))

async function open(note = NOTE) {
    const { fs, release } = slowReads({ 'note.md': note, 'src/App.tsx': APP })
    const opened = await openVault({}, {
        on: fs,
        path: 'note.md',
        size: { width: 700, height: 400, scroll: true },
        until: (editor) => editor.getText().includes('The end.') || editor.getText().includes('Only code'),
    })
    // Tiptap mounts (and takes the focus) after a tick.
    await frames()
    return { ...opened, release }
}

describe('A code block reading its file as the note opens', () => {
    it('leaves the focus with the note and the scroll where it was', async () => {
        const { editor, container, release } = await open()
        const before = scrollOf(container)
        const focusBefore = document.activeElement
        release()
        await waitFor(() => appBlockRead(container), 5000)
        await frames(5)
        expect(document.activeElement?.classList.contains('cm-toolbar-input')).toBe(false)
        expect(document.activeElement).toBe(focusBefore)
        expect(scrollOf(container)).toEqual(before)
        // The caret is not in a code block.
        expect(editor.state.selection.$from.parent.type.name).not.toBe('ezcodeBlock')
    })

    it('leaves the caret where the reader clicked, and what they type lands there', async () => {
        const { editor, container, release } = await open()
        const line = [...container.querySelectorAll('.ezco-mde-body p')].find((p) => p.textContent === 'The line to click.') as HTMLElement
        await userEvent.click(line)
        await userEvent.keyboard('{End}')
        await waitFor(() => editor.state.selection.$from.parent.textContent === 'The line to click.', 2000)
        const before = scrollOf(container)
        // The file's text arrives after the click.
        release()
        await waitFor(() => appBlockRead(container), 5000)
        await frames(5)
        await userEvent.keyboard(' Typed after.')
        await waitFor(() => editor.getText().includes('The line to click. Typed after.'), 2000)
        expect(document.activeElement).toBe(editor.view.dom)
        const fields = [...container.querySelectorAll<HTMLInputElement>('.cm-toolbar-input')].map((f) => f.value)
        expect(fields.some((f) => f.includes('Typed'))).toBe(false)
        expect(scrollOf(container)).toEqual(before)
    })

    it('leaves a lone empty fence read from the note without the focus', async () => {
        const { editor, container, release } = await open()
        release()
        await waitFor(() => appBlockRead(container), 5000)
        await frames(5)
        // The empty fence stands alone (a paragraph before it), not a tab.
        const empty = [...container.querySelectorAll<HTMLInputElement>('.cm-toolbar-input')].find((f) => f.value === '')
        expect(empty).toBeTruthy()
        expect(empty!.closest('[data-tab-hidden="true"]')).toBeNull()
        expect(document.activeElement).not.toBe(empty)
        expect(document.activeElement).toBe(editor.view.dom)
        expect(container.scrollTop).toBe(0)
    })

    it('starts the caret at the first text when the note starts with a code block, not in the block', async () => {
        const FIRST = ['```src/App.tsx', '```', '', 'Only code before this line.', '', ...FILLER.flatMap((line) => [line, ''])].join('\n')
        const { editor, container, release } = await open(FIRST)
        release()
        await waitFor(() => appBlockRead(container), 5000)
        await frames(5)
        expect(document.activeElement?.classList.contains('cm-toolbar-input')).toBe(false)
        expect(document.activeElement).toBe(editor.view.dom)
        expect(editor.state.selection.$from.parent.textContent).toBe('Only code before this line.')
        expect(container.scrollTop).toBe(0)
    })

    it('still opens the field of a fence typed with ```', async () => {
        const { editor, container, release } = await open()
        release()
        await waitFor(() => appBlockRead(container), 5000)
        const line = [...container.querySelectorAll('.ezco-mde-body p')].find((p) => p.textContent === 'The line to click.') as HTMLElement
        await userEvent.click(line)
        await userEvent.keyboard('{End}{Enter}```')
        await waitFor(() => (document.activeElement as HTMLElement | null)?.classList.contains('cm-toolbar-input') === true, 3000)
        expect(editor.state.doc.child(2).type.name).toBe('ezcodeBlock')
    })

    it('opens a note that starts with a code block with the caret at its first text, where typing lands', async () => {
        // Opened as the title bar opens it (`loadFile`, focusing the note),
        // not as the first note: the focus went to 'start', inside the
        // block, and its field took it (`jsHello`).
        const FIRST = ['```js', 'let first = 1', '```', '', 'After the block.'].join('\n')
        const { editor, container, persistence } = await openVault({ 'other.md': 'Another note.', 'first.md': FIRST }, { path: 'other.md' })
        await frames()
        await persistence.loadFile('first.md')
        await waitFor(() => editor.getText().includes('After the block.'), 3000)
        await frames(5)
        expect(document.activeElement?.classList.contains('cm-toolbar-input')).toBe(false)
        expect(document.activeElement).toBe(editor.view.dom)
        await userEvent.keyboard('Hello ')
        await waitFor(() => editor.getText().includes('Hello After the block.'), 2000)
        expect(container.querySelector<HTMLInputElement>('.ezco-mde-body .cm-toolbar-input')!.value).toBe('js')
    })
})

