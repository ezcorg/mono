// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryNetwork, memoryVfs } from '@joinezco/storage'
import { Vault, deviceKey } from '@joinezco/vault'
import { COG_ICON, COMMAND_ICON, FOLDER_OPEN_ICON, SEARCH_ICON } from '@joinezco/codeblock'
import { createEditor, type MarkdownEditor } from '../index'
import { shareOf } from '../live/share'
import { liveOf } from '../live/live'
import { settingsOf } from '../settings'
import { persistenceOf } from './filesystem'
import { defaultSlashCommands } from '../commands'
import { paletteCommands } from '../commands/palette'
import { reservingBrowser } from '../keys'
import { foldsOf } from './folding'
import { createTestContainer, focusNote, frames, getMarkdownContent, mod, trackEditors, waitFor } from '../../../test/utils'

/**
 * The toolbar as a palette, typed in as a person types: `>` puts the field
 * in its command mode (the `>` taken off, the commands by name under the
 * command glyph), Backspace or Delete on an empty field leaves any mode for
 * the plain palette, and a share link pasted is offered at once as the
 * thing to open.
 */

const { openVault } = trackEditors()

const FILES = {
    'index.md': '# Index\n\nStart here.\n',
    'notes/animals.md': '# Animals\n\nThe quick brown fox.\n',
}

async function open() {
    const made = await openVault(FILES, {
        path: 'index.md',
        identity: 'theo',
        settings: { instance: 'palette' },
        until: (editor) => editor.getText().includes('Start here'),
    })
    await frames(1)
    return made
}
const input = (c: HTMLElement) => c.querySelector('.cm-toolbar-input') as HTMLInputElement
const rows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.cm-search-result')]
const labels = (c: HTMLElement) => rows(c).map((r) => r.querySelector('.cm-search-result-label')?.firstChild?.textContent ?? '')
/** The row labelled `label`. */
const row = (c: HTMLElement, label: string) => rows(c).find((r) => r.querySelector('.cm-search-result-label')?.firstChild?.textContent === label)
const glyph = (c: HTMLElement) => c.querySelector('.cm-toolbar-state-icon')?.textContent ?? ''

/** The plain palette, as ⌘P opens it: the field empty, the file commands. */
async function isPlainPalette(c: HTMLElement) {
    await waitFor(() => labels(c).includes('Create new file'), 2000)
    expect(input(c).value).toBe('')
    expect(input(c).placeholder).toBe('')
    expect(document.activeElement).toBe(input(c))
    expect(glyph(c)).toBe(SEARCH_ICON)
}

/** ⌘P from the note: the plain palette. */
async function palette(c: HTMLElement) {
    await focusNote(c)
    await userEvent.keyboard(mod('p'))
    await isPlainPalette(c)
}

describe('The command mode', () => {
    it('is entered by typing `>`, which is taken off; Escape leaves it', async () => {
        const { container } = await open()
        await palette(container)
        await userEvent.keyboard('>')
        await waitFor(() => input(container).placeholder === 'Commands', 2000)
        expect(input(container).value).toBe('')
        expect(glyph(container)).toBe(COMMAND_ICON)
        await waitFor(() => labels(container).includes('Save'), 2000)
        // Every row a command, by its name, under the command glyph (not
        // the terminal's).
        expect(labels(container).some((l) => l.startsWith('>'))).toBe(false)
        // (The toolbar's own file commands and Settings keep their glyphs.)
        const own = ['Open file', 'Create new file', 'Import file(s)', 'Import folder', 'Settings']
        expect(rows(container).filter((r) => !own.includes(r.querySelector('.cm-search-result-label')?.firstChild?.textContent ?? '')).every((r) => r.querySelector('.cm-search-result-icon')?.textContent === COMMAND_ICON)).toBe(true)
        expect(COMMAND_ICON).not.toBe('')
        // A space after the `>` is not the name's; the name narrows the list.
        await userEvent.keyboard(' toggle co')
        await waitFor(() => labels(container).join() === 'Toggle comments panel', 2000)
        expect(input(container).value).toBe('toggle co')
        // Escape: out of the mode, the field names the open file again.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => input(container).value === 'index.md', 2000)
        expect(rows(container)).toHaveLength(0)
        expect(input(container).placeholder).not.toBe('Commands')
    })

    it('is entered by pasting a copied `> Save`, the name searched for', async () => {
        const { container } = await open()
        // A copied `> Callout`, through the browser's clipboard.
        const scratch = document.createElement('input')
        scratch.value = '> Save'
        document.body.append(scratch)
        // Focused first, and a frame for the selection (Firefox copies
        // from the focused element's drawn selection only).
        scratch.focus()
        scratch.select()
        await frames(2)
        await userEvent.copy()
        scratch.remove()
        await palette(container)
        await userEvent.paste()
        await waitFor(() => input(container).placeholder === 'Commands', 2000)
        expect(input(container).value).toBe('Save')
        await waitFor(() => labels(container)[0] === 'Save', 2000)
    })
})

describe('A command whose key is a setting', () => {
    // Host review m118 ("Smaller"): the side panel's command said "(⌥⌘B)"
    // in its words, a Mac's spelling of a key that is now a setting
    // (`keys.sidePanel`): wrong off a Mac and wrong once changed. The
    // button's title and the window's menu say the key in effect; the
    // palette's words say none.
    it('names no key in its words: the side panel’s', () => {
        const command = paletteCommands().find((each) => each.title === 'Toggle side panel')!
        expect(command).toBeDefined()
        expect(command.description).not.toMatch(/[⌘⌥⇧⌃]|Ctrl|Alt\+/)
    })
})

describe('The Commands hold actions, the `/` menu the insertions', () => {
    const insertions = defaultSlashCommands.map((command) => command.title)

    it('lists no block to insert after the commands’ key, and runs an action by Enter', async () => {
        const { editor, container } = await open()
        await focusNote(container)
        // ⇧⌘P, or ⌥⌘P where the browser keeps ⇧⌘P.
        await userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        await waitFor(() => input(container).placeholder === 'Commands' && labels(container).includes('Save'), 2000)
        const listed = labels(container)
        expect(listed.filter((label) => insertions.includes(label))).toEqual([])
        // Saving, by state: the one of the pair that applies.
        const auto = persistenceOf(editor)!.autoSave()
        expect(listed).toContain(auto ? 'Stop saving as you type' : 'Save as you type')
        expect(listed).not.toContain(auto ? 'Save as you type' : 'Stop saving as you type')
        // An insertion's name finds nothing to insert.
        await userEvent.keyboard('heading')
        await frames(2)
        expect(labels(container).filter((label) => insertions.includes(label))).toEqual([])
        // Choosing the switch turns it, and the list says the other next time.
        await userEvent.keyboard('{Backspace>7/}')
        await userEvent.keyboard(auto ? 'stop saving' : 'save as')
        await waitFor(() => labels(container)[0] === (auto ? 'Stop saving as you type' : 'Save as you type'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => persistenceOf(editor)!.autoSave() === !auto, 2000)
        await focusNote(container)
        await userEvent.keyboard(mod('p'))
        await userEvent.keyboard('>')
        await waitFor(() => labels(container).includes(auto ? 'Save as you type' : 'Stop saving as you type'), 2000)
        await settingsOf(editor)!.config!.unset('files.autosave', 'device')
    })

    // The final pass of mission 11: the commands' key pressed again right
    // after a command had run did nothing. The field keeps the focus when
    // a command leaves it there, the note's name back in it and
    // unselected, and the key was the note's keymap's alone, so "lines"
    // typed next gave "index.mdlines" and a "Create new file" row. Older
    // than the mission (the same with the tabs in the bar and no pill).
    it('opens the commands by its key every time: again right after a command has run, the focus still in the field', async () => {
        const { editor, container } = await open()
        const commandsKey = () => userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        const auto = persistenceOf(editor)!.autoSave()
        await focusNote(container)
        await commandsKey()
        await waitFor(() => input(container).placeholder === 'Commands' && labels(container).includes('Save'), 2000)
        await userEvent.keyboard(auto ? 'stop saving' : 'save as')
        await waitFor(() => labels(container)[0] === (auto ? 'Stop saving as you type' : 'Save as you type'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => persistenceOf(editor)!.autoSave() === !auto, 2000)
        // The command ran and left the focus in the field, which holds the
        // note's name again: selected, so what is typed replaces it.
        expect(document.activeElement).toBe(input(container))
        expect(input(container).value).toBe('index.md')
        expect([input(container).selectionStart, input(container).selectionEnd]).toEqual([0, 'index.md'.length])
        // The key again, from the field: the commands, not the file's name.
        await commandsKey()
        await waitFor(() => input(container).placeholder === 'Commands' && labels(container).includes('Save'), 2000)
        expect(input(container).value).toBe('')
        await userEvent.keyboard(auto ? 'save as' : 'stop saving')
        await waitFor(() => labels(container)[0] === (auto ? 'Save as you type' : 'Stop saving as you type'), 2000)
        expect(labels(container).some((label) => label.startsWith('Create new file'))).toBe(false)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => persistenceOf(editor)!.autoSave() === auto, 2000)
        // And the palette's own key from the field: the plain palette.
        await userEvent.keyboard(mod('p'))
        await isPlainPalette(container)
    })

    // The final pass again: the palette's key, then Escape, left the focus
    // on nothing (the field blurs), so the key, and typing, did nothing
    // until the note was pressed.
    it('Escape from the field gives the focus back to the note: the key again opens it, and typing after Escape goes into the note', async () => {
        const { editor, container } = await open()
        await focusNote(container)
        await userEvent.keyboard(mod('p'))
        await isPlainPalette(container)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => editor.view.hasFocus(), 2000)
        expect(labels(container).length).toBe(0)
        // The key again, at once.
        await userEvent.keyboard(mod('p'))
        await isPlainPalette(container)
        // With something typed first, Escape still returns to the note,
        // and what is typed next is the note's.
        await userEvent.keyboard('anim')
        await waitFor(() => labels(container).some((label) => label.includes('animals')), 3000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => editor.view.hasFocus(), 2000)
        const before = editor.getText()
        await userEvent.keyboard('typed')
        expect(editor.getText()).not.toBe(before)
        expect(editor.getText()).toContain('typed')
        // And the commands' key, Escape, the commands' key.
        const commandsKey = () => userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        await commandsKey()
        await waitFor(() => input(container).placeholder === 'Commands', 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => editor.view.hasFocus(), 2000)
        await commandsKey()
        await waitFor(() => input(container).placeholder === 'Commands' && labels(container).includes('Save'), 2000)
    })

    it('offers the file commands and the settings among the Commands, and folding', async () => {
        const { editor, container } = await open()
        await focusNote(container)
        await userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        await waitFor(() => labels(container).includes('Settings'), 2000)
        for (const name of ['Open file', 'Create new file', 'Import file(s)', 'Import folder', 'Settings', 'Fold this block']) expect(labels(container)).toContain(name)
        expect(labels(container)).not.toContain('Unfold all')
        // Settings runs as in the plain palette: the settings mode. It
        // comes after "Open settings" (m10 item 1: the settings page, an
        // editor's action, and those are listed first).
        await userEvent.keyboard('settings')
        await waitFor(() => labels(container)[0] === 'Open settings' && labels(container)[1] === 'Settings', 2000)
        await userEvent.keyboard('{ArrowDown}{Enter}')
        await waitFor(() => input(container).value.startsWith('settings/'), 2000)
        expect(glyph(container)).toBe(COG_ICON)
        await userEvent.keyboard('{Escape}')
        // Fold this block, then Unfold all, by name.
        await focusNote(container)
        await userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        await userEvent.keyboard('fold this')
        await waitFor(() => labels(container)[0] === 'Fold this block', 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => foldsOf(editor.state).length === 1, 2000)
        await focusNote(container)
        await userEvent.keyboard(mod(reservingBrowser() ? '{Alt>}p{/Alt}' : '{Shift>}p{/Shift}'))
        await userEvent.keyboard('unfold')
        await waitFor(() => labels(container)[0] === 'Unfold all', 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => foldsOf(editor.state).length === 0, 2000)
    })

    it('offers no insertion in the plain palette either', async () => {
        const { container } = await open()
        await palette(container)
        await userEvent.keyboard('heading')
        await frames(3)
        expect(labels(container).filter((label) => insertions.includes(label))).toEqual([])
    })

    it('leaves the insertions to `/`, which offers no action', async () => {
        const { editor, container } = await open()
        await focusNote(container)
        editor.commands.focus('end')
        await frames(1)
        await userEvent.keyboard('{Enter}/')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu .ezco-mde-slash-item'), 2000)
        const titles = [...document.querySelectorAll('.ezco-mde-slash-item-title')].map((t) => t.textContent)
        expect(titles).toEqual(insertions)
        await userEvent.keyboard('save')
        await frames(2)
        expect([...document.querySelectorAll('.ezco-mde-slash-item-title')].map((t) => t.textContent)).not.toContain('Save')
        await userEvent.keyboard('{Escape}')
    })
})

describe('`>` where there are no commands', () => {
    it('is text in a fence’s own toolbar, not an empty command mode', async () => {
        const made = await openVault({ 'index.md': '# Index\n\n```ts\nconst a = 1\n```\n' }, {
            path: 'index.md',
            until: (editor) => editor.getText().includes('Index'),
        })
        const fence = await (async () => {
            await waitFor(() => !!made.container.querySelector('.ezco-mde-body .cm-toolbar-input'), 3000)
            return made.container.querySelector('.ezco-mde-body .cm-toolbar-input') as HTMLInputElement
        })()
        await userEvent.click(fence)
        await userEvent.clear(fence)
        await userEvent.keyboard('>')
        await frames(3)
        expect(fence.value).toBe('>')
        expect(fence.placeholder).not.toBe('Commands')
        expect(made.container.querySelector('.ezco-mde-body .cm-toolbar-state-icon')?.textContent).not.toBe(COMMAND_ICON)
    })
})

describe('Backspace or Delete on an empty field', () => {
    it('leaves the command mode for the plain palette', async () => {
        const { container } = await open()
        await palette(container)
        await userEvent.keyboard('>ca')
        await waitFor(() => input(container).value === 'ca', 2000)
        // Backspace deletes the name first, as typed; then, empty, the mode.
        await userEvent.keyboard('{Backspace}{Backspace}')
        expect(input(container).placeholder).toBe('Commands')
        await userEvent.keyboard('{Backspace}')
        await isPlainPalette(container)
        // Delete does the same.
        await userEvent.keyboard('>')
        await waitFor(() => input(container).placeholder === 'Commands', 2000)
        await userEvent.keyboard('{Delete}')
        await isPlainPalette(container)
    })

    it('leaves the settings mode at `settings/`', async () => {
        const { container } = await open()
        await palette(container)
        await userEvent.keyboard('setting')
        await waitFor(() => input(container).value === 'settings/', 2000)
        expect(glyph(container)).toBe(COG_ICON)
        await userEvent.keyboard('k')
        await waitFor(() => input(container).value === 'settings/k', 2000)
        // The filter first; then the mode.
        await userEvent.keyboard('{Backspace}')
        expect(glyph(container)).toBe(COG_ICON)
        // The caret inside `settings/`: Backspace deletes a character there,
        // and the mode stays.
        await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{Backspace}')
        expect(input(container).value).toBe('settins/')
        expect(glyph(container)).toBe(COG_ICON)
        expect(input(container).placeholder).toBe('')
        // Back to `settings/`, the caret at its end: out of the mode.
        await userEvent.clear(input(container))
        await userEvent.keyboard('settings/')
        await waitFor(() => input(container).value === 'settings/' && glyph(container) === COG_ICON, 2000)
        await userEvent.keyboard('{Backspace}')
        await isPlainPalette(container)
    })

    it('goes up a folder in the browse mode, and leaves it at the root', async () => {
        const { container } = await open()
        await palette(container)
        await userEvent.keyboard('notes/')
        await waitFor(() => labels(container).includes('animals.md'), 2000)
        expect(glyph(container)).toBe(FOLDER_OPEN_ICON)
        // At `notes/`: Backspace goes up (as it did), still browsing.
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => input(container).value === '/', 2000)
        expect(glyph(container)).toBe(FOLDER_OPEN_ICON)
        await waitFor(() => labels(container).includes('notes/'), 2000)
        // At the root: out of the mode.
        await userEvent.keyboard('{Backspace}')
        await isPlainPalette(container)
    })

    it('cancels naming a new file', async () => {
        const { container } = await open()
        await palette(container)
        row(container, 'Create new file')!.click()
        await waitFor(() => input(container).placeholder === 'filename', 2000)
        await userEvent.keyboard('{Backspace}')
        await isPlainPalette(container)
        // A name typed is deleted first.
        row(container, 'Create new file')!.click()
        await waitFor(() => input(container).placeholder === 'filename', 2000)
        await userEvent.keyboard('a{Backspace}')
        expect(input(container).placeholder).toBe('filename')
        await userEvent.keyboard('{Delete}')
        await isPlainPalette(container)
    })

    it('deletes the field’s selected text with Delete, never the file on the selected row', async () => {
        const { container, vault } = await open()
        await palette(container)
        await userEvent.keyboard('animals')
        await waitFor(() => labels(container)[0] === 'notes/animals.md', 3000)
        // All of it selected, then Delete (what `userEvent.clear` does).
        await userEvent.keyboard('{Shift>}{Home}{/Shift}{Delete}')
        await frames(2)
        expect(input(container).value).toBe('')
        expect(input(container).placeholder.startsWith('Delete')).toBe(false)
        expect(await vault.fs.exists('notes/animals.md')).toBe(true)
    })

    it('still asks to delete a file with Delete on its row, and Backspace then cancels', async () => {
        const { container, vault } = await open()
        await palette(container)
        await userEvent.keyboard('animals')
        await waitFor(() => labels(container)[0] === 'notes/animals.md', 3000)
        await userEvent.keyboard('{Delete}')
        // Asked in the list (mission 4): the act and "Cancel" as rows; the
        // field keeps the file's name, read-only (mission 5).
        await waitFor(() => input(container).readOnly && input(container).value === 'notes/animals.md', 2000)
        expect(input(container).placeholder).not.toBe('Delete?')
        expect(labels(container)).toEqual(['Delete "notes/animals.md"', 'Cancel'])
        await userEvent.keyboard('{Backspace}')
        await isPlainPalette(container)
        expect(await vault.fs.exists('notes/animals.md')).toBe(true)
    })
})

// ==============================================================================
// A share link in the field
// ==============================================================================

// ==============================================================================
// Mission 11, A4: a command that folds its kinds
// ==============================================================================
//
// The maintainer: "'Nested list to <x>' (and anything similar) should have
// the same treatment as the heading conversion". Mission 10 folded those
// rows in the selection menu; in the palette they were still five commands
// in a row. One command now, which opens its kinds in the list's place.
describe('A command that folds its kinds (mission 11, A4)', () => {
    const NOTE = '* one\n  * two\n  * three\n* four\n'
    async function nested() {
        const made = await openVault({ 'list.md': NOTE }, { path: 'list.md', identity: 'theo', settings: { instance: 'palette-fold' }, until: (editor) => editor.getText().includes('three') })
        await frames(1)
        let two = -1
        made.editor.state.doc.descendants((node, pos) => {
            if (two < 0 && node.isText && node.text === 'two') two = pos
        })
        made.editor.chain().focus().setTextSelection(two + 1).run()
        await waitFor(() => made.editor.view.hasFocus(), 2000)
        return made
    }
    /** The Commands, filtered to `name`. */
    async function commands(c: HTMLElement, name: string) {
        await userEvent.keyboard(mod('p'))
        await waitFor(() => document.activeElement === input(c), 2000)
        await userEvent.keyboard(`>${name}`)
        await waitFor(() => labels(c).includes('Turn nested list into…'), 3000)
    }
    const mark = (r: HTMLElement | undefined) => r?.querySelector('.cm-search-result-mark')?.textContent ?? null
    const selected = (c: HTMLElement) => rows(c).find((r) => r.classList.contains('selected'))?.querySelector('.cm-search-result-label')?.firstChild?.textContent ?? null

    it('is one row with a chevron where five commands stood; → or Enter opens the kinds, the list’s own marked and selected', async () => {
        const { container } = await nested()
        await commands(container, 'nested')
        // One row, and no kind beside it.
        expect(labels(container).filter((label) => /nested list/i.test(label))).toEqual(['Turn nested list into…'])
        const fold = row(container, 'Turn nested list into…')!
        expect(mark(fold)).toBe('›')
        expect(fold.getAttribute('aria-haspopup')).toBe('true')
        expect(selected(container)).toBe('Turn nested list into…')
        // → opens it: the kinds in the list's place, the field saying
        // what they are for and taking no typing.
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => labels(container).includes('Numbers'), 2000)
        expect(labels(container)).toEqual(['Bullets', 'Dashes', 'Numbers', 'Letters', 'Tasks'])
        expect(rows(container).map(mark)).toEqual(['✓', null, null, null, null])
        // Each kind carries its own drawn mark (the menus' fold's), not
        // the commands' one glyph five times (A fix 9).
        const marks = rows(container).map((r) => r.querySelector('.cm-search-result-icon > svg')?.innerHTML ?? null)
        expect(marks.every((drawing) => !!drawing)).toBe(true)
        expect(new Set(marks).size).toBe(5)
        expect(selected(container)).toBe('Bullets')
        expect(input(container).placeholder).toBe('Turn nested list into…')
        expect(input(container).value).toBe('')
        expect(input(container).readOnly).toBe(true)
        expect(document.activeElement).toBe(input(container))
    })

    it('← and Escape go back to the commands with the folding row selected; a kind chosen turns that list alone', async () => {
        const { editor, container } = await nested()
        await commands(container, 'nested')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => labels(container).includes('Numbers'), 2000)
        await userEvent.keyboard('{ArrowLeft}')
        await waitFor(() => labels(container).includes('Turn nested list into…'), 2000)
        expect(selected(container)).toBe('Turn nested list into…')
        expect(input(container).readOnly).toBe(false)
        expect(input(container).value).toBe('nested')
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => labels(container).includes('Numbers'), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => labels(container).includes('Turn nested list into…'), 2000)
        expect(document.activeElement).toBe(input(container))
        // Opened again, ↓ twice to Numbers, Enter: the nested list alone.
        await userEvent.keyboard('{Enter}')
        await waitFor(() => labels(container).includes('Numbers'), 2000)
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        expect(selected(container)).toBe('Numbers')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(editor).includes('1. two'), 3000)
        expect(getMarkdownContent(editor).trim()).toBe('* one\n  1. two\n  2. three\n* four')
        expect(rows(container).length).toBe(0)
        expect(input(container).readOnly).toBe(false)
        // The kinds by a press too: the row pressed opens them, a kind
        // pressed is taken, the one in force now marked.
        await waitFor(() => editor.view.hasFocus(), 3000)
        await commands(container, 'nested')
        await userEvent.click(row(container, 'Turn nested list into…')!)
        await waitFor(() => labels(container).includes('Tasks'), 2000)
        expect(rows(container).map(mark)).toEqual([null, null, '✓', null, null])
        expect(selected(container)).toBe('Numbers')
        await userEvent.click(row(container, 'Tasks')!)
        await waitFor(() => getMarkdownContent(editor).includes('[ ] two'), 3000)
        expect(getMarkdownContent(editor).trim()).toBe('* one\n  * [ ] two\n  * [ ] three\n* four')
    })

    it('is not offered outside a nested list', async () => {
        const { container } = await open()
        await focusNote(container)
        await userEvent.keyboard(mod('p'))
        await waitFor(() => document.activeElement === input(container), 2000)
        await userEvent.keyboard('>')
        await waitFor(() => labels(container).length > 3, 3000)
        expect(labels(container).filter((label) => /nested list/i.test(label))).toEqual([])
    })
})

const shares: { editor: MarkdownEditor; container: HTMLElement; close: () => void }[] = []
afterEach(() => {
    for (const { editor, container, close } of shares.splice(0)) {
        shareOf(editor)?.close()
        editor.destroy()
        container.remove()
        close()
    }
})

/** Two editors sharing over a network in memory, as the `?peer` demo:
 *  the left on a note, the right on an empty vault of its own. */
async function sharing(toolbar: { joinTimeout?: number } = {}) {
    const network = memoryNetwork()
    const side = async (name: string, files: Record<string, string>, filepath?: string) => {
        const device = deviceKey()
        const transport = network.transport(device.id)
        const vault = await Vault.open(memoryVfs(files), { versions: { signer: device.signer } })
        const container = createTestContainer(`palette-share-${name}`)
        container.style.width = '900px'
        const stores = new Map<string, ReturnType<typeof memoryVfs>>()
        const editor = createEditor({
            element: container,
            fs: { fs: vault.fs, autoSave: true, ...(filepath ? { filepath } : {}) },
            files: vault.files,
            versions: vault.versions,
            toolbar,
            share: { vault, device, transport, store: async (id: string) => stores.get(id) ?? (stores.set(id, memoryVfs()), stores.get(id)!) },
        }) as MarkdownEditor
        shares.push({ editor, container, close: () => (transport.close(), vault.close()) })
        return { editor, container, vault }
    }
    const left = await side('left', { 'shared.md': '# Shared\n\nA note to share.\n' }, 'shared.md')
    const right = await side('right', {})
    await frames(3)
    await waitFor(() => getMarkdownContent(left.editor).includes('A note to share'), 3000)
    const link = await shareOf(left.editor)!.make({ scope: 'note', rights: 'edit' })
    return { left, right, link }
}

/** `text` pasted into `field` through the browser's clipboard, as a
 *  person's copy and ⌘V put it there. The copy is the harness's, not the
 *  editor's: run beside other test files, another file's focus can take
 *  the copy's keys (Firefox then copies nothing and pastes what the
 *  clipboard held), so the copy is tried again while the field did not
 *  receive the text. The paste itself is the real one each time. */
async function pasteInto(field: HTMLInputElement, text: string) {
    const before = field.value
    for (let attempt = 0; attempt < 4; attempt++) {
        const scratch = document.createElement('input')
        scratch.value = text
        document.body.append(scratch)
        // Focused first, and a frame for the selection to be drawn:
        // Firefox copies from the focused element's selection only.
        scratch.focus()
        scratch.select()
        await frames(2)
        await userEvent.copy()
        scratch.remove()
        await userEvent.click(field)
        await userEvent.paste()
        await frames(1)
        if (field.value.includes(text)) return
        // Not received (what was pasted may even have put the field in a
        // mode: a `> Callout` copied earlier): out of it, the field back
        // as it was, and again.
        await userEvent.keyboard('{Escape}{Escape}')
        await userEvent.click(field)
        await userEvent.clear(field)
        if (before) await userEvent.type(field, before)
    }
    throw new Error('the clipboard never carried the text')
}

describe('A share link in the field', () => {
    it('is offered at once to open, selected, saying what it grants; Enter opens it', async () => {
        const { right, link } = await sharing()
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        const first = rows(right.container)[0]
        expect(first.classList.contains('selected')).toBe(true)
        expect(first.querySelector('.cm-search-result-snippet')?.textContent).toBe('may edit · shared.md')
        expect(first.querySelector('.cm-search-result-icon')?.textContent).toBe(String.fromCodePoint(0xf0497))
        // Not offered twice.
        expect(labels(right.container)).not.toContain('Open as share link')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(right.editor).includes('A note to share'), 8000)
        await waitFor(() => input(right.container).value === 'shared.md', 2000)
        // Live at once, as from the dialogs (`live.auto`).
        await waitFor(() => liveOf(right.editor)?.live === true, 4000)
    })

    it('opened with `live.auto` off, leaves live mode to “Edit live”', async () => {
        const { right, link } = await sharing()
        await settingsOf(right.editor)!.ready
        await settingsOf(right.editor)!.set('live.auto', false)
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(right.editor).includes('A note to share'), 8000)
        await new Promise((resolve) => setTimeout(resolve, 400))
        expect(liveOf(right.editor)?.live).toBe(false)
    })

    it('declined by Escape or by typing on, stays among the results as "Open as share link"', async () => {
        const { right, link } = await sharing()
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        // Escape: the list stays, the link an ordinary action, not selected.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => labels(right.container).includes('Open as share link'), 2000)
        expect(labels(right.container)[0]).not.toBe('Open share link')
        expect(row(right.container, 'Open as share link')!.classList.contains('selected')).toBe(false)
        expect(input(right.container).value).toBe(link)
        // A second Escape closes the list.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => rows(right.container).length === 0, 2000)

        // Typed on after the paste: declined too.
        await userEvent.click(input(right.container))
        await userEvent.clear(input(right.container))
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        await userEvent.keyboard('x')
        await waitFor(() => labels(right.container)[0] !== 'Open share link' && labels(right.container).includes('Open as share link'), 3000)
    })

    it('never offers the link as a name to create, save as or rename to, prompting or declined', async () => {
        const { right, link } = await sharing()
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        const named = () => labels(right.container).filter((l) => /^(Create new file|Save as|Rename to)/.test(l))
        expect(named()).toEqual([])
        // Declined: still none, and the row selected is no file command
        // with the link in it; Enter on it makes no file.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => labels(right.container).includes('Open as share link'), 2000)
        expect(named()).toEqual([])
        expect(labels(right.container)).toEqual(expect.arrayContaining(['Open file', 'Import file(s)']))
        const selected = rows(right.container).find((r) => r.classList.contains('selected'))
        expect(selected?.textContent ?? '').not.toContain('https://')
        await userEvent.keyboard('{Enter}')
        await frames(5)
        const made = (await right.vault.fs.readDir('/')).map(([name]) => name)
        expect(made.filter((name) => name.includes('http') || name.includes('#v='))).toEqual([])
        // Typed on: the same.
        await userEvent.keyboard('{Escape}')
        await userEvent.click(input(right.container))
        await userEvent.clear(input(right.container))
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        await userEvent.keyboard('x')
        await waitFor(() => labels(right.container).includes('Open as share link') && labels(right.container)[0] !== 'Open share link', 3000)
        expect(named()).toEqual([])
    })

    it('says "Joining…" with the link kept in the field, then why it was not opened', async () => {
        const { right, link } = await sharing()
        // The share host refuses the link (a share no one holds, say).
        shareOf(right.editor)!.open = () => new Promise((_, reject) => setTimeout(() => reject(new Error('the share is not known here')), 300))
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        const status = () => right.container.querySelector('.cm-search-status')?.textContent
        await waitFor(() => status() === 'Joining…', 1000)
        expect(input(right.container).value).toBe(link)
        expect(rows(right.container)).toHaveLength(0)
        await waitFor(() => status() === 'Not opened: the share is not known here', 3000)
        expect(input(right.container).value).toBe(link)
        // Escape puts the line away, the field back to what is open.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !status() && input(right.container).value === '', 2000)
    })

    it('gives up on a join no one answers, and says so', async () => {
        const { right, link } = await sharing({ joinTimeout: 500 })
        // A join that never settles (no peer holds the share).
        shareOf(right.editor)!.open = () => new Promise(() => {})
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        const status = () => right.container.querySelector('.cm-search-status')?.textContent
        await waitFor(() => status() === 'Joining…', 1000)
        await waitFor(() => status() === 'Not opened: no peer answered within 0.5 s', 3000)
        expect(input(right.container).value).toBe(link)
    })

    it('arrowing away leaves the prompt for another row', async () => {
        const { right, link } = await sharing()
        await pasteInto(input(right.container), link)
        await waitFor(() => labels(right.container)[0] === 'Open share link', 3000)
        // The pointer parked off the list: the arrow scrolls the page to
        // the row it selects, and a row brought under a resting pointer
        // takes the selection on `mouseenter`.
        const corner = document.createElement('div')
        corner.style.cssText = 'position: fixed; right: 0; top: 0; width: 8px; height: 8px;'
        document.body.append(corner)
        await userEvent.hover(corner)
        corner.remove()
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => rows(right.container)[1].classList.contains('selected'), 2000)
        expect(rows(right.container)[0].classList.contains('selected')).toBe(false)
        // Still offered, first: an arrow is no answer to it.
        expect(labels(right.container)[0]).toBe('Open share link')
    })

    it('opens by its key from a file shown as code, and from a note that may not be edited', async () => {
        const { editor, container, vault } = await open()
        editor.setEditable(false)
        // (A reader's note takes no focus: its selection is the page's.)
        ;(document.activeElement as HTMLElement | null)?.blur()
        document.getSelection()!.selectAllChildren(editor.view.dom.querySelector('p')!)
        await userEvent.keyboard(mod('p'))
        await waitFor(() => document.activeElement === input(container), 2000)
        await userEvent.keyboard('{Escape}')
        editor.setEditable(true)

        await vault.fs.writeFile('main.ts', 'export const x = 1\n')
        const persistence = persistenceOf(editor)!
        await persistence.loadFile('main.ts')
        await waitFor(() => !!persistence.codeView?.state.doc.toString().includes('x = 1'), 4000)
        persistence.codeView!.focus()
        await userEvent.keyboard(mod('p'))
        await waitFor(() => document.activeElement === input(container), 2000)
        expect(persistence.codeView!.state.doc.toString()).toBe('export const x = 1\n')
    })
})
