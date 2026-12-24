// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { focusNote, frames, mod, trackEditors, waitFor } from '../../test/utils'
import { COMMAND_ICON } from '@joinezco/codeblock'
import { browserKeyDefault, effectiveKey, keyLabel, matchesKey, reservingBrowser } from './keys'
import type { KeyPath } from './keys'

/**
 * The palette's keys as settings (`keys.*`, keys.ts): each pressed as a
 * person presses it, the effect read from the toolbar (the field focused,
 * in its command mode or not). Firefox keeps ⇧⌘P for a private window, so
 * there (and in Safari) the commands' default is ⌥⌘P; a user agent is
 * stubbed to see that default chosen in Chromium too.
 */

const { openVault } = trackEditors()

const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:155.0) Gecko/20100101 Firefox/155.0'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

/** `navigator.userAgent` said to be `ua` until the test ends. */
function stubUserAgent(ua: string) {
    Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true })
}
afterEach(() => {
    // The instance's own property gone, the browser's own shows again.
    delete (navigator as unknown as Record<string, unknown>).userAgent
})

async function open() {
    const made = await openVault({ 'index.md': '# Index\n\nStart here.\n' }, {
        path: 'index.md',
        identity: 'theo',
        settings: { instance: 'keys' },
        until: (editor) => editor.getText().includes('Start here'),
    })
    const settings = made.settings!
    await settings.ready
    await frames(1)
    return { ...made, settings }
}
const input = (c: HTMLElement) => c.querySelector('.cm-toolbar-input') as HTMLInputElement
const stateGlyph = (c: HTMLElement) => c.querySelector('.cm-toolbar-state-icon')?.textContent ?? ''

/** The keys `binding` names, as `userEvent.keyboard` presses them. */
function press(binding: string): string {
    const parts = binding.split('-')
    const key = parts.pop()!
    const held = parts.map((p) => (p === 'Mod' ? null : p === 'Ctrl' ? 'Control' : p))
    let keys = key
    for (const name of held.reverse()) if (name) keys = `{${name}>}${keys}{/${name}}`
    return parts.includes('Mod') ? mod(keys) : keys
}

/** Press `binding` in the note; whether the toolbar's command mode opened. */
async function opensCommands(container: HTMLElement, binding: string): Promise<boolean> {
    await userEvent.keyboard('{Escape}')
    await focusNote(container)
    await userEvent.keyboard(press(binding))
    await frames(2)
    return document.activeElement === input(container) && input(container).placeholder === 'Commands' && stateGlyph(container) === COMMAND_ICON
}

describe('The palette’s keys', () => {
    it('knows the browsers that keep ⇧⌘P and gives them ⌥⌘P for the commands', () => {
        expect(reservingBrowser(FIREFOX_UA)).toBe('firefox')
        expect(reservingBrowser(SAFARI_UA)).toBe('safari')
        expect(reservingBrowser(CHROME_UA)).toBeNull()
        expect(browserKeyDefault('keys.commands', FIREFOX_UA)).toBe('Mod-Alt-p')
        expect(browserKeyDefault('keys.commands', CHROME_UA)).toBeUndefined()
        expect(browserKeyDefault('keys.palette', FIREFOX_UA)).toBeUndefined()
        expect(keyLabel('Mod-Alt-p', true)).toBe('⌥⌘P')
        expect(keyLabel('Mod-Shift-p', false)).toBe('Ctrl+Shift+P')
        expect(keyLabel('Mod-/', true)).toBe('⌘/')
    })

    it('opens the palette and its commands on the defaults, this browser’s for the commands', async () => {
        const { container, settings } = await open()
        const commands = effectiveKey(settings, 'keys.commands')
        // In this engine: Firefox's default where the suite runs in Firefox.
        expect(commands).toBe(reservingBrowser() ? 'Mod-Alt-p' : 'Mod-Shift-p')
        await focusNote(container)
        await userEvent.keyboard(mod('p'))
        expect(document.activeElement).toBe(input(container))
        expect(input(container).placeholder).not.toBe('Commands')
        expect(await opensCommands(container, commands)).toBe(true)
        // The field's title says the keys in effect.
        expect(input(container).title).toContain(keyLabel(commands))
    })

    it('takes a chosen key at once, and the old one no longer opens the commands', async () => {
        const { container, settings } = await open()
        const before = effectiveKey(settings, 'keys.commands')
        await settings.set('keys.commands', 'Mod-Shift-k' as never, 'global')
        try {
            await waitFor(() => effectiveKey(settings, 'keys.commands') === 'Mod-Shift-k', 2000)
            expect(await opensCommands(container, 'Mod-Shift-k')).toBe(true)
            expect(await opensCommands(container, before)).toBe(false)
            await waitFor(() => input(container).title.includes(keyLabel('Mod-Shift-k')), 2000)
            // And the palette's own key, chosen too.
            await settings.set('keys.palette', 'Mod-j' as never, 'global')
            await userEvent.keyboard('{Escape}')
            await focusNote(container)
            await userEvent.keyboard(mod('j'))
            expect(document.activeElement).toBe(input(container))
        } finally {
            // Unset, not set back (a choice left would reach the next editor).
            await settings.config!.unset('keys.commands', 'global')
            await settings.config!.unset('keys.palette', 'global')
        }
    })

    it('gives a Firefox user agent ⌥⌘P for the commands, unless the reader chose a key', async () => {
        stubUserAgent(FIREFOX_UA)
        const { container, settings } = await open()
        expect(effectiveKey(settings, 'keys.commands')).toBe('Mod-Alt-p')
        expect(await opensCommands(container, 'Mod-Alt-p')).toBe(true)
        expect(await opensCommands(container, 'Mod-Shift-p')).toBe(false)
        // The toolbar's settings say the key in effect, not the schema's.
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        // (`setting` enters the settings mode; what follows narrows it.)
        await userEvent.type(input(container), 'setting')
        await waitFor(() => input(container).value === 'settings/', 2000)
        await userEvent.type(input(container), 'keys')
        await waitFor(() => [...container.querySelectorAll('.cm-search-result-label')].some((l) => l.textContent === 'Keys › Commands: Mod-Alt-p'), 2000)
        // The reader's choice wins over the browser's default.
        await settings.set('keys.commands', 'Mod-Shift-p' as never, 'global')
        try {
            await waitFor(() => effectiveKey(settings, 'keys.commands') === 'Mod-Shift-p', 2000)
            expect(await opensCommands(container, 'Mod-Shift-p')).toBe(true)
        } finally {
            await settings.config!.unset('keys.commands', 'global')
        }
    })

    it('takes a name that is no key (`Mod-Foo`) for no choice: the default stands', async () => {
        const { container, settings } = await open()
        const before = effectiveKey(settings, 'keys.commands')
        // Written by hand into the file: the schema's pattern refuses it.
        await settings.set('keys.commands', 'Mod-Foo' as never, 'global')
        try {
            await frames(3)
            expect(effectiveKey(settings, 'keys.commands')).toBe(before)
            // A stand-in that keeps the value: still the default.
            expect(effectiveKey({ chosen: () => 'Mod-Foo' as never, get: () => 'Mod-Shift-p' as never }, 'keys.commands')).toBe(browserKeyDefault('keys.commands') ?? 'Mod-Shift-p')
            expect(await opensCommands(container, before)).toBe(true)
        } finally {
            await settings.config!.unset('keys.commands', 'global')
        }
        // Typed in the toolbar, it is refused.
        await userEvent.keyboard('{Escape}')
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'setting')
        await waitFor(() => input(container).value === 'settings/', 2000)
        await userEvent.type(input(container), 'keys')
        const row = () => [...container.querySelectorAll<HTMLElement>('.cm-search-result')].find((r) => r.textContent?.includes('Keys › Commands'))
        await waitFor(() => !!row(), 2000)
        row()!.click()
        await waitFor(() => input(container).value === before, 2000)
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'Mod-Foo{Enter}')
        await frames(5)
        expect(settings.chosen('keys.commands')).toBeUndefined()
    })

    it('opens the block menu on a chosen key', async () => {
        const { container, settings } = await open()
        const menu = () => document.querySelector('.ezco-mde-context-menu')
        await settings.set('keys.blockMenu', 'Mod-Alt-u' as never, 'global')
        try {
            await focusNote(container)
            await userEvent.keyboard(mod('/'))
            await frames(2)
            expect(menu()).toBeNull()
            await userEvent.keyboard(press('Mod-Alt-u'))
            await waitFor(() => !!menu(), 2000)
            await userEvent.keyboard('{Escape}')
        } finally {
            await settings.config!.unset('keys.blockMenu', 'global')
        }
    })

    it('refuses a key typed in the toolbar that the keymap cannot read', async () => {
        const { container, settings } = await open()
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'setting')
        await waitFor(() => input(container).value === 'settings/', 2000)
        await userEvent.type(input(container), 'block')
        const row = () => [...container.querySelectorAll<HTMLElement>('.cm-search-result')].find((r) => r.textContent?.includes('Keys › Block menu'))
        await waitFor(() => !!row(), 2000)
        row()!.click()
        await waitFor(() => input(container).value === (effectiveKey(settings, 'keys.blockMenu' as KeyPath)), 2000)
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'Mod-Shift- p{Enter}')
        await frames(5)
        expect(settings.chosen('keys.blockMenu')).toBeUndefined()
    })
})

describe('A key taken outside ProseMirror', () => {
    it('is not a letter’s key without its Shift', () => {
        const key = (key: string, shiftKey: boolean) => new KeyboardEvent('keydown', { key, shiftKey, ctrlKey: true, keyCode: 83 } as KeyboardEventInit)
        // Caps Lock with Shift: the letter arrives small.
        expect(matchesKey('Ctrl-s', key('s', true))).toBe(false)
        expect(matchesKey('Ctrl-s', key('S', true))).toBe(false)
        expect(matchesKey('Ctrl-s', key('s', false))).toBe(true)
        expect(matchesKey('Ctrl-Shift-s', key('S', true))).toBe(true)
    })
})
