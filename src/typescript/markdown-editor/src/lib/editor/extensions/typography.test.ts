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

/** An editor to type in, its settings read (the replacements are on by
 *  default since m5). */
async function typing(content = '') {
    const made = await plain(content)
    await settingsOf(made.editor)!.ready
    return made
}

const line = (editor: { state: { selection: { $from: { parent: { textContent: string } } } } }) => editor.state.selection.$from.parent.textContent

describe('Typing replacements', () => {
    it('makes an em dash on the key after `--`, and an ellipsis on the third dot', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('Wait-- then... more one--two')
        expect(line(editor)).toBe('Wait— then… more one—two')
        expect(md(editor).trim()).toBe('Wait— then… more one—two')
    })

    it('leaves an arrow, an HTML comment and a flag alone', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('a --> b and <!-- c <-- d, use --verbose or -- x')
        expect(line(editor)).toBe('a --> b and <!-- c <-- d, use --verbose or — x')
    })

    it('leaves three hyphens alone (a divider’s, the front matter’s)', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('a---b')
        expect(line(editor)).toBe('a---b')
    })

    it('curls quotes: opening after a space, a bracket or the start, closing after a word; an apostrophe inside one', async () => {
        const { editor } = await typing()
        await userEvent.keyboard(`"Yes," she said ('it's "done"') and 'so'.`)
        expect(line(editor)).toBe('“Yes,” she said (‘it’s “done”’) and ‘so’.')
    })

    it.each([
        ["see [[it's--here]] ok", "[[it's--here]]"],
        ["the $f'(x)...$ ok", "$f'(x)...$"],
        ['go https://ex.com/a--b ok', 'https://ex.com/a--b'],
        ['[a link](https://ex.com/it\'s--x) ok', "(https://ex.com/it's--x)"],
        ['<span title="it\'s--x">', 'title="it\'s--x"'],
    ])('leaves syntax that is not prose alone: %s', async (typed, kept) => {
        const { editor } = await typing()
        await userEvent.keyboard(typed.replace(/\[/g, '[['))
        expect(md(editor) + editor.state.doc.textContent).toContain(kept)
    })

    it('opens a quote after a dash made by the same key: said--"no"', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('said--"no"')
        expect(line(editor)).toBe('said—“no”')
    })

    it('a price is not math: the quotes after `$5` still curl', async () => {
        const { editor } = await typing()
        await userEvent.keyboard(`costs $5 and it's "fine"`)
        expect(line(editor)).toBe('costs $5 and it’s “fine”')
    })

    it('wraps a selection ending in inline code in quotes outside the code', async () => {
        const { editor } = await typing('x `code`')
        editor.commands.setTextSelection({ from: 1, to: 1 + editor.state.doc.firstChild!.content.size })
        await userEvent.keyboard('"')
        expect(md(editor).trim()).toBe('“x `code`”')
    })

    it('gives the characters typed back on Backspace right after (and they stay as typed)', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('Wait-- ')
        expect(line(editor)).toBe('Wait— ')
        await userEvent.keyboard('{Backspace}')
        expect(line(editor)).toBe('Wait-- ')
        await userEvent.keyboard('x')
        expect(line(editor)).toBe('Wait-- x')
    })

    it('touches no code: a code span as it is typed, and typed into after', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('`a -- b... "c"` d')
        expect(md(editor).trim()).toBe('`a -- b... "c"` d')
        // Into the made span, before its last character.
        await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}-- x... \'y\'')
        expect(md(editor).trim()).toBe('`a -- b... "c-- x... \'y\'"` d')
    })

    it('touches no fence and no front matter', async () => {
        const { editor } = await typing('---\ntitle: x\n---\n\ntext')
        editor.commands.editFrontMatter()
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        await userEvent.keyboard('{End} "a" -- b...')
        expect(editor.state.doc.firstChild!.textContent).toContain('"a" -- b...')
    })

    it('is on by default, and each off as the settings say', async () => {
        const { editor } = await typing()
        const settings = settingsOf(editor)!
        await userEvent.keyboard('a-- "b"... c')
        expect(line(editor)).toBe('a— “b”… c')
        await settings.set('typography.emDash', false, 'instance')
        await settings.set('typography.doubleQuotes', false, 'instance')
        await userEvent.keyboard(' a-- "b"')
        expect(line(editor)).toBe('a— “b”… c a-- "b"')
        await settings.set('typography.ellipsis', false, 'instance')
        await settings.set('typography.singleQuotes', false, 'instance')
        await userEvent.keyboard(" d... it's")
        expect(line(editor)).toBe('a— “b”… c a-- "b" d... it\'s')
    })

    it.each([false, true])('refuses the platform’s substitution of `--` (ours on: %s)', async (on) => {
        const { editor } = await typing()
        if (!on) await settingsOf(editor)!.set('typography.emDash', false, 'instance')
        await userEvent.keyboard('a--')
        const text = editor.view.dom.querySelector('p')!.firstChild as Text
        const range = new StaticRange({ startContainer: text, startOffset: 1, endContainer: text, endOffset: 3 })
        const event = new InputEvent('beforeinput', { inputType: 'insertReplacementText', data: '\u2014', targetRanges: [range], bubbles: true, cancelable: true })
        editor.view.dom.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(true)
        expect(line(editor)).toBe('a--')
    })

    it('writes the code mark with the platform’s replacements and spellcheck off', async () => {
        const { editor } = await typing('`code` here')
        const code = editor.view.dom.querySelector('code')!
        expect(code.getAttribute('spellcheck')).toBe('false')
        expect(code.getAttribute('autocorrect')).toBe('off')
        expect(md(editor).trim()).toBe('`code` here')
    })
})
