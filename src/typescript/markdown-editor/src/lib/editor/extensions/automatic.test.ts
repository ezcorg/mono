// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { automaticState, settingsOf } from '../index'
import { frames, md, trackEditors } from '../../../test/utils'

/**
 * The one rule every automatic transaction keeps (automatic.ts), per rule,
 * with real keys: the key fires the rule; ⌘Z (Ctrl+Z here) right after
 * gives the note back as it was before the key; the same key right after
 * is typed plain; and with anything in between (a caret moved away and
 * back), the same key fires the rule again.
 */

const { typing } = trackEditors()

interface Row {
    /** The rule's name (the test surface's `automatic.last`). */
    rule: string
    /** Typed first (userEvent keys), then the selection made by `select`. */
    before: string
    /** Keys that select what the key is typed over (a wrap). */
    select?: string
    /** The key that fires it. */
    key: string
    /** The Markdown with the rule fired. */
    fired: string
    /** The Markdown after ⌘Z. */
    undone: string
    /** The Markdown with the same key typed plain right after. */
    plain: string
    /** Keys that are "something in between" and bring the caret (and the
     *  selection) back to where the key fires again. */
    between?: string
}

const ROWS: Row[] = [
    { rule: 'typography.emDash', before: 'Wait--', key: ' ', fired: 'Wait— ', undone: 'Wait--', plain: 'Wait-- ' },
    { rule: 'typography.ellipsis', before: 'and so..', key: '.', fired: 'and so…', undone: 'and so..', plain: 'and so...' },
    { rule: 'typography.doubleQuotes', before: 'she said ', key: '"', fired: 'she said “', undone: 'she said ', plain: 'she said "' },
    { rule: 'typography.doubleQuotes', before: 'a “word', key: '"', fired: 'a “word”', undone: 'a “word', plain: 'a “word"' },
    { rule: 'typography.singleQuotes', before: 'it', key: "'", fired: 'it’', undone: 'it', plain: "it'" },
    { rule: 'wrap-quotes', before: 'pick this', select: '{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}', key: '"', fired: 'pick “this”', undone: 'pick this', plain: 'pick "', between: '{ArrowRight}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}' },
    { rule: 'wrap-brackets', before: 'pick this', select: '{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}', key: '[[', fired: 'pick \\[this\\]', undone: 'pick this', plain: 'pick \\[', between: '{ArrowRight}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}' },
    { rule: 'wrap-code', before: 'pick this', select: '{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}', key: '`', fired: 'pick `this`', undone: 'pick this', plain: 'pick \\`', between: '{ArrowRight}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}' },
    { rule: 'input-rule', before: '- ', key: 'x', fired: '-', undone: '-', plain: '\\- x' },
    { rule: 'input-rule', before: '1.', key: ' ', fired: '1.', undone: '1.', plain: '1\\. ' },
    { rule: 'input-rule', before: '#', key: ' ', fired: '#', undone: '#', plain: '\\# ' },
    // Fired by Enter (Tiptap runs the input rules on Enter with `\n`): the
    // armed Enter is Enter's own commands, without the rules.
    { rule: 'input-rule', before: '#', key: '{Enter}', fired: '#', undone: '#', plain: '\\#' },
    { rule: 'input-rule', before: '>', key: ' ', fired: '>', undone: '\\>', plain: '\\> ' },
    { rule: 'input-rule', before: 'a **bold*', key: '*', fired: 'a **bold**', undone: 'a \\*\\*bold\\*', plain: 'a \\*\\*bold\\*\\*' },
]

/** What the note holds, as the reader would check it: the Markdown, its
 *  trailing whitespace kept for the dash's and the quote's space. */
const text = (editor: Parameters<typeof md>[0]) => md(editor).replace(/\n+$/, '')

/** The kind of the first block (a list, a heading, a quote fired). */
const firstKind = (editor: { state: { doc: { firstChild: { type: { name: string } } | null } } }) => editor.state.doc.firstChild?.type.name

describe('An undone automatic transaction is not done again by the same next key', () => {
    it.each(ROWS.map((row, i) => [`${i} ${row.rule}: ${JSON.stringify(row.before)} + ${JSON.stringify(row.key)}`, row] as const))('%s', async (_name, row) => {
        const { editor } = await typing()
        await settingsOf(editor)!.ready
        await userEvent.keyboard(row.before)
        if (row.select) await userEvent.keyboard(row.select)
        const kind = firstKind(editor)
        // Fired.
        await userEvent.keyboard(row.key)
        await frames()
        expect(automaticState(editor.state).last).toBe(row.rule)
        if (row.rule === 'input-rule' && !row.before.includes('*')) expect(firstKind(editor)).not.toBe(kind)
        else expect(text(editor)).toBe(row.fired)
        // ⌘Z right after: as before the key.
        await userEvent.keyboard('{Control>}z{/Control}')
        await frames()
        expect(automaticState(editor.state).armed).toBe(row.rule)
        expect(firstKind(editor)).toBe(kind)
        if (row.rule !== 'input-rule') expect(text(editor)).toBe(row.undone)
        // The same key: typed plain.
        await userEvent.keyboard(row.key)
        await frames()
        expect(firstKind(editor)).toBe(kind)
        expect(text(editor)).toBe(row.plain)
        expect(automaticState(editor.state)).toEqual({ last: null, armed: null })
        // Something in between, and the same key fires the rule again: the
        // plain key taken back (Backspace), the caret moved away and back.
        await userEvent.keyboard(`{Backspace}`)
        if (row.select) await userEvent.keyboard(row.before.slice(-4))
        await userEvent.keyboard(row.between ?? '{ArrowLeft}{ArrowRight}')
        await userEvent.keyboard(row.key)
        await frames()
        expect(automaticState(editor.state).last).toBe(row.rule)
    })

    it('leaves the history its own: a second Ctrl+Z after the automatic undo is history’s', async () => {
        const { editor } = await typing()
        await settingsOf(editor)!.ready
        await userEvent.keyboard('One two-- ')
        await userEvent.keyboard('{Control>}z{/Control}')
        expect(text(editor)).toBe('One two--')
        await userEvent.keyboard('{Control>}z{/Control}')
        // History's own step: the typing before (grouped by time) undone,
        // never the dash brought back.
        expect(text(editor).length).toBeLessThan('One two--'.length)
        expect(text(editor)).not.toContain('—')
    })

    it('takes an Edit menu’s Undo (`historyUndo`) right after an automatic change as its own', async () => {
        const { editor } = await typing()
        await settingsOf(editor)!.ready
        await userEvent.keyboard('Wait-- ')
        expect(text(editor)).toBe('Wait— ')
        const event = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true })
        editor.view.dom.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(true)
        expect(text(editor)).toBe('Wait--')
        await userEvent.keyboard(' ')
        expect(text(editor)).toBe('Wait-- ')
    })
})
