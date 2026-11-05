// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from 'vitest/browser'
import { EditorView } from '@codemirror/view'
import { currentFileField } from '@joinezco/codeblock'
import { getMarkdownContent, trackEditors, waitFor } from '../../../test/utils'
import { clip } from '../../../test/utils/clipboard'
import { namesNote } from './codeblock'

/**
 * A fence naming the note it is in (a self-fence, codeblock.ts "Self-fences"):
 * a read-only window on the note's Markdown as the editor holds it, never the
 * file; its body never shown, nothing typed in it kept, a pasted one empty, a
 * read one written back as read.
 */

const { openVault } = trackEditors()

const fence = (info: string, body: string) => '```' + info + '\n' + (body ? body + '\n' : '') + '```'
const PLAN = '# Plan\n\nFirst the words.'

/** The self-fence's CodeMirror view in `container`, once it shows the note. */
const windowIn = (container: HTMLElement) => {
    const dom = container.querySelector<HTMLElement>('.ProseMirror .cm-editor[data-self-fence]')
    return dom ? EditorView.findFromDOM(dom) : null
}
const shown = (container: HTMLElement) => windowIn(container)?.state.doc.toString() ?? null

async function open(note: string, files: Record<string, string> = {}) {
    const made = await openVault({ 'plan.md': note, 'other.md': '# Other\n', ...files }, {
        path: 'plan.md',
        autoSave: true,
        until: (_, { container }) => (shown(container) ?? '').includes('# Plan'),
    })
    return made
}

describe('A fence naming its own note', () => {
    it('tells the note’s own path from others, however it is spelled', () => {
        expect(namesNote('plan.md', 'plan.md')).toBe(true)
        expect(namesNote('./plan.md', 'plan.md')).toBe(true)
        expect(namesNote('/notes/plan.md', 'notes/plan.md')).toBe(true)
        expect(namesNote('plan.md', 'notes/plan.md')).toBe(false)
        expect(namesNote('plan.md', null)).toBe(false)
        expect(namesNote(null, 'plan.md')).toBe(false)
    })

    it('shows the note’s Markdown, read-only, and the note is written as it was read', async () => {
        const note = `${PLAN}\n\n${fence('plan.md', '')}`
        const { editor, container, fs } = await open(note)
        const view = windowIn(container)!
        expect(view.state.readOnly).toBe(true)
        // The note's own text, its own fence one line of it: one level.
        expect(shown(container)).toBe(getMarkdownContent(editor))
        expect(shown(container)!.split('\n').filter((l) => l === '```plan.md').length).toBe(1)
        // Nothing was read into the note, nothing written for opening it.
        expect(getMarkdownContent(editor)).toBe(note)
        expect(String(await fs.readFile('plan.md'))).toBe(note)
        // The field names the note; no file is read for it.
        expect(view.state.field(currentFileField, false)?.path).toBe('plan.md')
    })

    it('drops what is typed in the window, and follows what is typed in the note', async () => {
        const note = `${PLAN}\n\n${fence('plan.md', '')}`
        const { editor, container } = await open(note)
        const view = windowIn(container)!
        view.focus()
        view.dispatch({ selection: { anchor: 2 } })
        await userEvent.keyboard('typed in the window')
        await userEvent.keyboard('{Backspace}')
        expect(getMarkdownContent(editor)).toBe(note)
        // Undo in the window undoes nothing of the note's.
        await userEvent.keyboard('{Control>}z{/Control}')
        expect(getMarkdownContent(editor)).toBe(note)
        expect(shown(container)).not.toContain('typed in the window')
        // Typed in the note (its first paragraph's end): the window follows.
        const paragraph = editor.state.doc.child(1)
        editor.chain().setTextSelection(editor.state.doc.child(0).nodeSize + paragraph.nodeSize - 1).run()
        editor.view.focus()
        await waitFor(() => editor.view.hasFocus(), 2000)
        await userEvent.keyboard(' And more.')
        await waitFor(() => (shown(container) ?? '').includes('First the words. And more.'), 3000)
        // Now with an edit in the note's history: Ctrl+Z in the window keeps it.
        view.focus()
        await userEvent.keyboard('{Control>}z{/Control}')
        expect(getMarkdownContent(editor)).toContain('First the words. And more.')
        expect(getMarkdownContent(editor)).toBe(`# Plan\n\nFirst the words. And more.\n\n${fence('plan.md', '')}`)
    })

    it('keeps a body read from the file, never showing it', async () => {
        const note = `${PLAN}\n\n${fence('plan.md', 'an old copy')}`
        const { editor, container } = await open(note)
        // The window shows the note with its self-fence empty.
        expect(shown(container)).toBe(`${PLAN}\n\n${fence('plan.md', '')}`)
        expect(getMarkdownContent(editor)).toBe(note)
    })

    it('writes an empty fence in a quote or a list item with no line for a body', async () => {
        // Any empty fence, not only a self-fence: the container's prefix
        // (`> `, the item's indent) once made a blank body line of its own.
        const note = `${PLAN}\n\n> ${'```'}plan.md\n> ${'```'}\n\n1. An item\n\n   ${'```'}plan.md\n   ${'```'}\n\n> ${'```'}other.md\n> ${'```'}`
        const made = await openVault({ 'plan.md': note, 'other.md': '' }, {
            path: 'plan.md',
            until: (_, { container }) => container.querySelectorAll('.ProseMirror .cm-editor[data-self-fence]').length === 2,
        })
        expect(getMarkdownContent(made.editor)).toBe(note)
    })

    it('shows a region of the note’s own lines, numbered as the note numbers them', async () => {
        const note = `${PLAN}\n\n${fence('plan.md#L1-L3', 'stale')}`
        const made = await openVault({ 'plan.md': note }, {
            path: 'plan.md',
            until: (_, { container }) => shown(container) === PLAN,
        })
        const view = windowIn(made.container)!
        const numbers = [...view.dom.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')].filter((el) => el.style.visibility !== 'hidden').map((el) => el.textContent)
        expect(numbers).toEqual(['1', '2', '3'])
        expect((made.container.querySelector('.ProseMirror .cm-toolbar-input') as HTMLInputElement).value).toBe('plan.md#L1-L3')
    })

    // A synthetic ClipboardEvent's data does not reach ProseMirror in
    // Firefox (CLAUDE.md): the harness's limit. The scenario
    // `sr-paste-with-a-body` pastes for real in both engines.
    it.skipIf(navigator.userAgent.includes('Firefox'))('comes in empty when pasted with a body', async () => {
        const { editor, container } = await openVault({ 'plan.md': PLAN, 'other.md': '# Other\n' }, { path: 'plan.md', autoSave: true })
        // On a line of its own, as a person pastes a block (pasted at the
        // end of a paragraph, a fence's code joins the paragraph: SESSION.md).
        editor.commands.focus('end')
        await userEvent.keyboard('{Enter}')
        clip(editor.view.dom, 'paste', { text: `${fence('plan.md', 'pasted body\nsecond line')}\n` })
        await waitFor(() => (shown(container) ?? '').includes('# Plan'), 3000).catch(() => {
            throw new Error(`no window; the note: ${JSON.stringify(getMarkdownContent(editor))}`)
        })
        const md = getMarkdownContent(editor)
        expect(md).not.toContain('pasted body')
        expect(md).toContain(fence('plan.md', ''))
    })

    it('becomes a window when an ordinary fence is named for the note in its field, and an ordinary fence again when named away', async () => {
        const made = await openVault({ 'plan.md': `${PLAN}\n\n${fence('other.md', '# Other')}`, 'other.md': '# Other' }, {
            path: 'plan.md',
            autoSave: true,
            until: (editor, { container }) => !!container.querySelector('.ProseMirror .cm-editor[data-fence] .cm-toolbar-input') && getMarkdownContent(editor).includes('# Other'),
        })
        const { editor, container } = made
        const field = () => container.querySelector('.ProseMirror .cm-toolbar-input') as HTMLInputElement
        await userEvent.click(field())
        await userEvent.clear(field())
        await userEvent.keyboard('plan.md')
        const row = () => [...container.querySelectorAll<HTMLElement>('.ProseMirror .cm-search-result-label')].find((el) => el.textContent?.trim() === 'plan.md')
        await waitFor(() => !!row(), 5000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => (shown(container) ?? '').includes('# Plan'), 5000)
        // Emptied as it became one, the note not read into itself.
        expect(getMarkdownContent(editor)).toBe(`${PLAN}\n\n${fence('plan.md', '')}`)
        // Named away: the other file's text, read as any fence reads it.
        await userEvent.click(field())
        await userEvent.clear(field())
        await userEvent.keyboard('other.md')
        const other = () => [...container.querySelectorAll<HTMLElement>('.ProseMirror .cm-search-result-label')].find((el) => el.textContent?.trim() === 'other.md')
        await waitFor(() => !!other(), 5000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(editor) === `${PLAN}\n\n${fence('other.md', '# Other')}`, 5000)
        expect(windowIn(container)).toBeNull()
    })
})
