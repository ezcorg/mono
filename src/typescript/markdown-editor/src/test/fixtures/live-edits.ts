// SPDX-License-Identifier: AGPL-3.0-only
import { userEvent } from 'vitest/browser'
import { EditorView } from '@codemirror/view'
import type { MarkdownEditor } from '../../lib/editor'
import { frames } from '../utils'

/**
 * The live-mode edit round (`src/lib/editor/live/*.test.ts`): a note and
 * the edits made to it, each as a person or the editor's own command
 * makes it, applied alike to an editor with a live binding and one
 * without, whose Markdown is then compared.
 */

export const EDIT_NOTE = [
    '# Edits',
    '',
    'A paragraph to type into.',
    '',
    // A fence of a language, not of a file: with no filesystem a fence
    // named by a file empties itself (the file is the source of truth).
    '```ts',
    'const a = 1',
    '```',
    '',
    '* First item',
    '* Second item',
    '',
    '- [ ] A task',
    '- [ ] Another task',
    '',
    '> [!note] A callout',
    '> Its body.',
].join('\n')

/** The position just after `text` in the document. */
export function after(editor: MarkdownEditor, text: string): number {
    let found = -1
    editor.state.doc.descendants((node, pos) => {
        if (found >= 0) return false
        if (node.isText && node.text!.includes(text)) found = pos + node.text!.indexOf(text) + text.length
        return true
    })
    if (found < 0) throw new Error(`no ${JSON.stringify(text)} in the note`)
    return found
}

/** The start of the block whose text starts with `text`. */
export function blockOf(editor: MarkdownEditor, type: string, text: string): number {
    let found = -1
    editor.state.doc.descendants((node, pos) => {
        if (found >= 0) return false
        if (node.type.name === type && node.textContent.startsWith(text)) found = pos
        return true
    })
    if (found < 0) throw new Error(`no ${type} starting ${JSON.stringify(text)}`)
    return found
}

/**
 * The edits of the round, each as a person (or the editor's own command)
 * makes it: typed keys in a paragraph (a new one by Enter) and in the code
 * block's CodeMirror, a list item's text, a task's checkbox clicked (`setNodeMarkup`), the
 * callout's kind (`setCalloutKind`: an attribute step), the fence's language
 * (the toolbar's `setNodeMarkup`), and new structure: a divider, a table,
 * a list turned lettered (the gutter menu's commands).
 */
export const EDITS: [string, (editor: MarkdownEditor) => Promise<void>][] = [
    ['type in a paragraph', async (editor) => {
        editor.commands.focus()
        editor.commands.setTextSelection(after(editor, 'to type into.'))
        await frames()
        await userEvent.keyboard(' Typed here.')
    }],
    ['start a new paragraph', async (editor) => {
        editor.commands.focus()
        editor.commands.setTextSelection(after(editor, 'Typed here.'))
        await frames()
        await userEvent.keyboard('{Enter}A new paragraph.')
    }],
    ['type in the code block', async (editor) => {
        const content = editor.view.dom.querySelector('.cm-content') as HTMLElement
        const view = EditorView.findFromDOM(content)!
        view.focus()
        view.dispatch({ selection: { anchor: view.state.doc.length } })
        await frames()
        await userEvent.keyboard('{Enter}const b = 2')
        await frames()
    }],
    ['change a list item', async (editor) => {
        editor.view.dispatch(editor.state.tr.insertText(', changed', after(editor, 'Second item')))
    }],
    ['check a task', async (editor) => {
        const box = editor.view.dom.querySelectorAll('li[data-checked] input[type="checkbox"]')[1] as HTMLInputElement
        await userEvent.click(box)
    }],
    ['change the callout kind', async (editor) => {
        ;(editor.commands as any).setCalloutKind('warning', blockOf(editor, 'callout', 'A callout'))
    }],
    ['insert a divider', async (editor) => {
        editor.chain().setTextSelection(after(editor, 'A new paragraph.')).setHorizontalRule().run()
    }],
    ['insert a table', async (editor) => {
        editor.chain().setTextSelection(after(editor, 'A new paragraph.')).insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run()
    }],
    ['make the bullets a lettered list', async (editor) => {
        editor.chain().setTextSelection(after(editor, 'First item')).toggleOrderedList().updateAttributes('orderedList', { type: 'a' }).run()
    }],
    ['bold a word', async (editor) => {
        const end = after(editor, 'A new')
        editor.chain().setTextSelection({ from: end - 3, to: end }).toggleBold().run()
    }],
    ['size a table column', async (editor) => {
        const pos = blockOf(editor, 'tableHeader', '')
        const node = editor.state.doc.nodeAt(pos)!
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, colwidth: [120] }))
    }],
    ['change the fence\'s language', async (editor) => {
        const pos = blockOf(editor, 'ezcodeBlock', 'const a')
        const node = editor.state.doc.nodeAt(pos)!
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language: 'js' }))
    }],
]

