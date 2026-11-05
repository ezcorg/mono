// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { settingsOf } from '../index'
import { md, trackEditors } from '../../../test/utils'

/**
 * Typing replacements (extensions/typography.ts), with real keys: `--` and
 * `...` replaced in prose, never in code, each a setting, and an undo of a
 * replacement that sticks while one types on.
 */

const { typing: plain } = trackEditors()

/** An editor to type in, with both replacements turned on (they are off
 *  by default). */
async function typing(content = '') {
    const made = await plain(content)
    const settings = settingsOf(made.editor)!
    await settings.ready
    await settings.set('typography.emDash', true, 'instance')
    await settings.set('typography.ellipsis', true, 'instance')
    return made
}

const line = (editor: { state: { selection: { $from: { parent: { textContent: string } } } } }) => editor.state.selection.$from.parent.textContent

describe('Typing replacements', () => {
    it('makes an em dash on the key after `--`, and an ellipsis on the third dot', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('Wait-- then... more')
        expect(line(editor)).toBe('Wait— then… more')
        expect(md(editor).trim()).toBe('Wait— then… more')
    })

    it('leaves an arrow and an HTML comment alone', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('a --> b and <!-- c <-- d')
        expect(line(editor)).toBe('a --> b and <!-- c <-- d')
    })

    it('leaves three hyphens alone (a divider’s, the front matter’s)', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('a---b')
        expect(line(editor)).toBe('a---b')
    })

    it.each(['{Control>}z{/Control}', '{Backspace}'])('gives the typed characters back on %s, and they stay as one types on', async (undo) => {
        const { editor } = await typing()
        await userEvent.keyboard('Wait-- ')
        expect(line(editor)).toBe('Wait— ')
        await userEvent.keyboard(undo)
        expect(line(editor)).toBe('Wait-- ')
        // Typing on, then taking the space away and typing it again: the
        // rule would match the same `--` there, and must not.
        await userEvent.keyboard('x{Backspace}{Backspace} and so...')
        expect(line(editor)).toBe('Wait-- and so…')
        await userEvent.keyboard(undo)
        await userEvent.keyboard('. on')
        expect(line(editor)).toBe('Wait-- and so.... on')
        expect(md(editor).trim()).toBe('Wait-- and so.... on')
    })

    it('a second Ctrl+Z goes on undoing as before (never back to the dash)', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('One two-- ')
        await userEvent.keyboard('{Control>}z{/Control}')
        expect(line(editor)).toBe('One two-- ')
        await userEvent.keyboard('{Control>}z{/Control}')
        // History's own step: the typing before (grouped by time) undone.
        expect(line(editor).length).toBeLessThan('One two-- '.length)
        expect(line(editor)).not.toContain('\u2014')
    })

    it('touches no code: a code span as it is typed, and typed into after', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('`a -- b... c` d')
        expect(md(editor).trim()).toBe('`a -- b... c` d')
        // Into the made span, before its last character.
        await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}-- x...')
        expect(md(editor).trim()).toBe('`a -- b... -- x...c` d')
    })

    it('is off by default, and each off as the settings say', async () => {
        const { editor: fresh } = await plain()
        await settingsOf(fresh)!.ready
        await userEvent.keyboard('a-- b... c')
        expect(line(fresh)).toBe('a-- b... c')
        fresh.destroy()
        const { editor } = await typing()
        const settings = settingsOf(editor)!
        await settings.set('typography.emDash', false, 'instance')
        await userEvent.keyboard('a-- b... c')
        expect(line(editor)).toBe('a-- b\u2026 c')
        await settings.set('typography.ellipsis', false, 'instance')
        await userEvent.keyboard(' d...')
        expect(line(editor)).toBe('a-- b\u2026 c d...')
    })

    it.each([false, true])('refuses the platform’s substitution of `--` (ours on: %s)', async (on) => {
        const { editor } = on ? await typing() : await plain()
        await settingsOf(editor)!.ready
        await userEvent.keyboard('a--')
        const text = editor.view.dom.querySelector('p')!.firstChild as Text
        const range = new StaticRange({ startContainer: text, startOffset: 1, endContainer: text, endOffset: 3 })
        const event = new InputEvent('beforeinput', { inputType: 'insertReplacementText', data: '\u2014', targetRanges: [range], bubbles: true, cancelable: true })
        editor.view.dom.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(true)
        expect(line(editor)).toBe('a--')
    })

    it('takes an Edit menu’s Undo (`historyUndo`) right after a replacement as its own', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('Wait-- ')
        expect(line(editor)).toBe('Wait\u2014 ')
        const event = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true })
        editor.view.dom.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(true)
        expect(line(editor)).toBe('Wait-- ')
        await userEvent.keyboard('x{Backspace}{Backspace} ')
        expect(line(editor)).toBe('Wait-- ')
    })

    it('writes the code mark with the platform’s replacements and spellcheck off', async () => {
        const { editor } = await typing('`code` here')
        const code = editor.view.dom.querySelector('code')!
        expect(code.getAttribute('spellcheck')).toBe('false')
        expect(code.getAttribute('autocorrect')).toBe('off')
        expect(md(editor).trim()).toBe('`code` here')
    })
})
