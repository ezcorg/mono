// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, SETTINGS_TAB, type Workspace } from '../../workspace'
import { createAppMenu, type AppMenu } from '../ui/app-menu'
import { editorSettingsJsonSchema, settingsOf } from '../settings'
import { LEFT_TO_FILES, SECTIONS, keycaps, settingsPageOf } from './settings-page'
import { tabsPlacement } from '../ui/tabs-placement'
import { persistenceOf } from './filesystem'
import { frames, itemLabel, mod, trackEditors, waitFor } from '../../../test/utils'

/**
 * The settings page (settings-page.ts; mission 10, item 1): opened from
 * the app's menu and by its key as a tab of a workspace, its sections and
 * controls driven by real presses and keys, what a control writes read
 * back from the settings and from the file, and the layout measured. A
 * host is stood in for by `applier` (the theme from the setting onto the
 * root), as in app-menu.test.ts.
 */

const FILES = {
    'a.md': '# A\n\nBefore.\n',
    'b.md': '# B\n\nThe second note.\n',
}

interface Made {
    workspace: Workspace
    element: HTMLElement
    bar: HTMLElement
    vault: Vault
    menu: AppMenu
}
let made: Made[] = []
const { openVault } = trackEditors()
afterEach(() => {
    for (const { workspace, element, bar, vault, menu } of made.splice(0)) {
        menu.destroy()
        workspace.destroy()
        element.remove()
        bar.remove()
        vault.close()
    }
    document.documentElement.removeAttribute('data-theme')
})

async function open(width = 1200, extra: Record<string, unknown> = {}) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const bar = document.createElement('div')
    Object.assign(bar.style, { width: `${width}px`, height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '640px' })
    document.body.append(bar, element)
    const workspace = createWorkspace({
        element,
        open: 'a.md',
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, toolbar: { fs: vault.fs }, search: vault.search, files: vault.files, ...extra }),
    })
    const menu = createAppMenu({ workspace: () => workspace, about: 'demo 1.2.3' })
    bar.appendChild(menu.element)
    workspace.settings.subscribe(() => {
        const theme = workspace.settings.get('appearance.theme') ?? 'auto'
        if (theme === 'auto') document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', theme)
    })
    made.push({ workspace, element, bar, vault, menu })
    const editor = workspace.focused().editor
    await waitFor(() => editor.getText().includes('Before.'), 5000)
    await settingsOf(editor)!.ready
    return { workspace, element, vault, menu, button: menu.element, note: editor, pane: workspace.panes()[0] }
}

const menuOf = () => document.querySelector<HTMLElement>('.ezco-mde-app-menu')
const menuRow = (label: string) => [...menuOf()!.querySelectorAll<HTMLElement>(':scope > .ezco-mde-context-menu-item')].find((r) => itemLabel(r) === label)!
/** The menu opened and the row `label` pressed. */
async function viaMenu(button: HTMLElement, label: string) {
    await userEvent.click(button)
    await waitFor(() => !!menuOf(), 2000)
    await userEvent.click(menuRow(label))
    await waitFor(() => !menuOf(), 2000)
}
const box = (el: Element) => el.getBoundingClientRect()
/** The page drawn in `element` (the shown tab's). */
const pageOf = (element: HTMLElement) => element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .ezco-mde-settings-page')
const tabsOf = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('[role="tab"]')]
const sectionOf = (page: HTMLElement) => page.querySelector('.ezco-mde-settings-title')!.textContent
const rowAt = (page: HTMLElement, path: string) => page.querySelector<HTMLElement>(`.ezco-mde-settings-row[data-path="${path}"]`)!
const switchAt = (page: HTMLElement, path: string) => rowAt(page, path).querySelector<HTMLElement>('[role="switch"]')!
/** Where an element's words start (its text, not its box). */
const textLeft = (el: Element) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return range.getBoundingClientRect().left
}
const ringOn = (el: Element) => getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0
const chosenTab = (page: HTMLElement) => tabsOf(page).find((tab) => tab.getAttribute('aria-selected') === 'true')!
/** The editor whose page is shown in `element`. */
const pageEditor = (element: HTMLElement) => made.find((each) => each.element === element)!.workspace.focused().editor
const titles = (workspace: Workspace) => workspace.state().groups[0].tabs.map((tab) => tab.title)
/** The page shown, at `section` (pressed in the sidebar). */
async function settingsAt(button: HTMLElement, element: HTMLElement, section?: string): Promise<HTMLElement> {
    await viaMenu(button, 'Settings…')
    await waitFor(() => !!pageOf(element), 3000)
    const page = pageOf(element)!
    if (section) {
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === section)!)
        await waitFor(() => sectionOf(page) === section, 2000)
    }
    return page
}

describe('The settings page, as a tab', () => {
    it('opens from the menu and by its key as one tab titled Settings, shown again when asked for again, closed like a tab', async () => {
        const { workspace, element, button, note, pane } = await open()
        await viaMenu(button, 'Settings…')
        await waitFor(() => !!pageOf(element), 3000)
        expect(titles(workspace)).toEqual(['a.md', 'Settings'])
        const tab = workspace.state().groups[0].tabs[1]
        expect(tab).toMatchObject({ path: SETTINGS_TAB, active: true, dirty: false })
        // The tab's editor holds no file: nothing is read or written by
        // the reserved name.
        const editor = pane.editor
        expect(editor).not.toBe(note)
        expect(persistenceOf(editor)?.options.filepath ?? null).toBeNull()
        expect(settingsPageOf(editor)!.shown).toBe(true)
        // The page in the note's place: the note's column is not drawn,
        // the field says Settings and does not ask for a file.
        const page = pageOf(element)!
        expect(box(page).width).toBeGreaterThan(600)
        const body = element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden])')!
        expect(getComputedStyle(body.querySelector('.ezco-mde-body-host')!).display).toBe('none')
        const field = element.querySelector<HTMLInputElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')!
        await waitFor(() => field.value === 'Settings', 2000)
        expect(element.querySelector('.ezco-mde-pane-bar:not([hidden]) .cm-search-result')).toBeNull()
        // The focus is the page's own (S2): the chosen section is filled,
        // and nothing wears a ring it was not given by a key.
        expect(document.activeElement).toBe(page)
        expect(ringOn(page)).toBe(false)
        expect(ringOn(chosenTab(page))).toBe(false)
        expect(sectionOf(page)).toBe('Appearance')

        // Back on the note, the key: the same tab, not a second.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor === note && !pageOf(element), 2000)
        note.commands.focus()
        await waitFor(() => note.isFocused, 2000)
        await userEvent.keyboard(mod(','))
        await waitFor(() => !!pageOf(element), 2000)
        expect(titles(workspace)).toEqual(['a.md', 'Settings'])
        // Opened by a key: still no ring on the sidebar (the key was not
        // pressed on it).
        await waitFor(() => document.activeElement === pageOf(element), 2000)
        await frames(3)
        expect(document.activeElement).toBe(pageOf(element))
        expect(ringOn(chosenTab(pageOf(element)!))).toBe(false)
        // "Keyboard shortcuts": the same tab again, at that section.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => !pageOf(element), 2000)
        await viaMenu(button, 'Keyboard shortcuts')
        await waitFor(() => !!pageOf(element) && sectionOf(pageOf(element)!) === 'Shortcuts', 2000)
        expect(titles(workspace)).toEqual(['a.md', 'Settings'])
        // And the palette's command.
        expect((await import('../commands/palette')).paletteCommands().some((c) => c.title === 'Open settings')).toBe(true)
        // Closed like any tab (its ×).
        const close = [...element.querySelectorAll<HTMLElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab-close')].at(-1)!
        await userEvent.click(close)
        await waitFor(() => titles(workspace).length === 1, 2000)
        expect(titles(workspace)).toEqual(['a.md'])
        expect(pageOf(element)).toBeNull()
    })

    it('is taken over by a file opened in its tab, as a note’s tab is', async () => {
        const { workspace, element, button, pane } = await open()
        await settingsAt(button, element)
        const editor = pane.editor
        // The file asked for in the tab's own field, as a person does.
        const field = element.querySelector<HTMLInputElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')!
        // (The field holds "Settings": selected whole, then typed over.)
        await userEvent.click(field)
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('b.md')
        const result = () => [...element.querySelectorAll<HTMLElement>('.ezco-mde-pane-bar:not([hidden]) .cm-search-result')].find((r) => r.querySelector('.cm-search-result-label')?.textContent === 'b.md')
        await waitFor(() => !!result(), 5000)
        await userEvent.click(result()!)
        await waitFor(() => editor.getText().includes('second'), 5000)
        expect(pageOf(element)).toBeNull()
        expect(settingsPageOf(editor)!.shown).toBe(false)
        expect(titles(workspace)).toEqual(['a.md', 'b.md'])
        expect(getComputedStyle(element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body-host')!).display).not.toBe('none')
    })

    it('lists its sections by name in one Tab stop: the chosen one filled, with no ring until a key moves the focus there; ↑/↓ move between them', async () => {
        const { element, button } = await open()
        const page = await settingsAt(button, element)
        // What this editor offers: comments (on in the tests), no link
        // previews, no sharing, no browser storage.
        expect(tabsOf(page).map((tab) => tab.textContent)).toEqual(['Appearance', 'Layout', 'Typing', 'Notes', 'Comments', 'Links and media', 'Shortcuts', 'Advanced'])
        expect(page.querySelector('[role="tablist"]')!.getAttribute('aria-orientation')).toBe('vertical')
        expect(tabsOf(page).filter((tab) => tab.tabIndex === 0).length).toBe(1)
        // At rest: the chosen section's row is filled (the menus' whole
        // hover fill), its label at the others' weight (mission 11, A5:
        // nothing chosen is bold), its icon in the accent; no ring.
        const first = tabsOf(page)[0]
        expect(document.activeElement).toBe(page)
        expect(ringOn(first)).toBe(false)
        const probe = document.createElement('i')
        probe.style.cssText = 'background: color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent); color: var(--ezco-mde-accent)'
        page.appendChild(probe)
        expect(getComputedStyle(first).backgroundColor).toBe(getComputedStyle(probe).backgroundColor)
        // And the selected row's bar at its start, in the accent.
        expect(getComputedStyle(first).boxShadow).toBe(`${getComputedStyle(probe).color} 2px 0px 0px 0px inset`)
        expect(getComputedStyle(tabsOf(page)[1]).boxShadow).toBe('none')
        probe.remove()
        expect(getComputedStyle(first).fontWeight).toBe('400')
        expect(getComputedStyle(tabsOf(page)[1]).fontWeight).toBe('400')
        // Pressed with the pointer: chosen, still no ring.
        await userEvent.click(tabsOf(page)[2])
        expect(sectionOf(page)).toBe('Typing')
        expect(ringOn(tabsOf(page)[2])).toBe(false)
        await userEvent.click(first)
        // Tab from the page: the chosen section's row, ringed now.
        settingsPageOf(pageEditor(element))!.focus()
        expect(document.activeElement).toBe(page)
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(first)
        expect(ringOn(first)).toBe(true)
        // The arrows work from the page itself too (nothing to Tab to first).
        settingsPageOf(pageEditor(element))!.focus()
        await userEvent.keyboard('{ArrowDown}')
        expect(sectionOf(page)).toBe('Layout')
        expect(document.activeElement).toBe(tabsOf(page)[1])
        expect(tabsOf(page)[1].getAttribute('aria-selected')).toBe('true')
        expect(getComputedStyle(tabsOf(page)[1]).outlineStyle).not.toBe('none')
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        expect(sectionOf(page)).toBe('Notes')
        await userEvent.keyboard('{ArrowUp}')
        expect(sectionOf(page)).toBe('Typing')
        await userEvent.keyboard('{End}')
        expect(sectionOf(page)).toBe('Advanced')
        await userEvent.keyboard('{ArrowDown}')
        expect(sectionOf(page)).toBe('Advanced')
        await userEvent.keyboard('{Home}')
        expect(sectionOf(page)).toBe('Appearance')
        // The shown section's row is filled (the tiles carry the colour:
        // the next case).
        const shown = tabsOf(page)[0]
        expect(getComputedStyle(shown).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    })

    it('draws each section’s icon white in a coloured 20px tile, legible in light and dark; the chosen row is the side panels’ selected row', async () => {
        const { workspace, element, button } = await open()
        const page = await settingsAt(button, element)
        const tiles = () => tabsOf(page).map((tab) => tab.querySelector<HTMLElement>('.ezco-mde-settings-tab-icon')!)
        /** A computed colour's channels, 0 to 1 (`rgb(…)` or, from a
         *  `color-mix`, `color(srgb …)`). */
        const channels = (colour: string): number[] => {
            const numbers = colour.match(/-?\d*\.?\d+(e-?\d+)?/g)!.map(Number)
            return colour.startsWith('color(') ? numbers.slice(0, 3) : numbers.slice(0, 3).map((n) => n / 255)
        }
        const luminance = (colour: string) => {
            const [r, g, b] = channels(colour).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const contrast = (a: string, b: string) => {
            const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
            return (hi + 0.05) / (lo + 0.05)
        }
        for (const theme of ['light', 'dark'] as const) {
            await workspace.settings.set('appearance.theme', theme)
            await waitFor(() => document.documentElement.getAttribute('data-theme') === theme, 2000)
            const fills = tiles().map((tile) => getComputedStyle(tile).backgroundColor)
            for (const [index, tile] of tiles().entries()) {
                const name = `${tabsOf(page)[index].textContent} in ${theme}`
                expect([box(tile).width, box(tile).height], name).toEqual([20, 20])
                expect(getComputedStyle(tile).borderRadius, name).toBe('5px')
                const glyph = tile.querySelector('svg')!
                expect([box(glyph).width, box(glyph).height], name).toEqual([13, 13])
                // White on the fill, at 3:1 or better.
                expect(channels(getComputedStyle(tile).color), name).toEqual([1, 1, 1])
                expect(contrast(getComputedStyle(tile).color, fills[index]), `${name}: ${fills[index]}`).toBeGreaterThanOrEqual(3)
            }
            // A colour a section: only the last two (Shortcuts, Advanced:
            // the neutral grey) share one.
            expect(new Set(fills).size).toBe(fills.length - 1)
            expect(fills.at(-1)).toBe(fills.at(-2))
            // The chosen row: the side panels' selected-row style (A fix 4:
            // a pale tint of the accent, as the outline's current heading
            // under a tab list; the menus' neutral fill read as a hover);
            // its tile is as the others' (no accent of its own).
            const probe = document.createElement('i')
            probe.style.cssText = 'background: color-mix(in srgb, var(--ezco-mde-accent) 12%, transparent); color: var(--ezco-mde-accent)'
            page.appendChild(probe)
            expect(getComputedStyle(chosenTab(page)).backgroundColor).toBe(getComputedStyle(probe).backgroundColor)
            probe.remove()
        }
        await workspace.settings.unset('appearance.theme')
    })
})

describe('The settings page’s controls', () => {
    it('a switch flipped by a press and by Space writes the setting, the file holds it, and the feature follows; Reset puts it back', async () => {
        const { element, button, note, pane, vault } = await open()
        const page = await settingsAt(button, element, 'Typing')
        const settings = settingsOf(note)!
        const dash = switchAt(page, 'typography.emDash')
        expect(dash.getAttribute('aria-checked')).toBe('true')
        const reset = rowAt(page, 'typography.emDash').querySelector<HTMLElement>('.ezco-mde-settings-reset')!
        expect(reset.hidden).toBe(true)
        await userEvent.click(dash)
        await waitFor(() => dash.getAttribute('aria-checked') === 'false', 2000)
        // Read back through the note's own settings (another editor of
        // the workspace), and from the file's text.
        await waitFor(() => settings.get('typography.emDash') === false, 3000)
        const file = settings.file('device')!
        await waitFor(async () => /emDash:\s*false/.test(String(await vault.fs.readFile(file))), 3000)
        // The rule is off: two hyphens typed stay two hyphens.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor === note, 2000)
        note.commands.focus('end')
        await waitFor(() => note.isFocused, 2000)
        await userEvent.keyboard(' one--two ')
        expect(note.getText()).toContain('one--two')
        // By the keyboard: Tab from the sidebar to the switch, Space.
        pane.tabs.activate(pane.tabs.tabs()[1].id)
        await waitFor(() => !!pageOf(element), 2000)
        const again = pageOf(element)!
        // (The tab shown takes the focus a frame after the switch.)
        await waitFor(() => document.activeElement === again, 2000)
        await frames(3)
        // The sidebar's one stop, then the row's Reset (there now: a
        // choice was made), then the switch.
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(chosenTab(again))
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(rowAt(again, 'typography.emDash').querySelector('.ezco-mde-settings-reset'))
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(switchAt(again, 'typography.emDash'))
        expect(getComputedStyle(document.activeElement!).outlineStyle).not.toBe('none')
        await userEvent.keyboard(' ')
        await waitFor(() => settings.get('typography.emDash') === true && switchAt(again, 'typography.emDash').getAttribute('aria-checked') === 'true', 3000)
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor === note, 2000)
        note.commands.focus('end')
        await waitFor(() => note.isFocused, 2000)
        await userEvent.keyboard('three--four ')
        expect(note.getText()).toContain('three—four')
        // Reset: the choice taken out of the file's scope, the default again.
        pane.tabs.activate(pane.tabs.tabs()[1].id)
        await waitFor(() => !!pageOf(element), 2000)
        const last = pageOf(element)!
        await waitFor(() => settings.chosen('typography.emDash') === true && settings.writing === 0, 2000)
        const undo = rowAt(last, 'typography.emDash').querySelector<HTMLElement>('.ezco-mde-settings-reset')!
        expect(undo.hidden).toBe(false)
        await userEvent.click(undo)
        await waitFor(() => settings.chosen('typography.emDash') === undefined, 3000)
        await waitFor(() => undo.hidden, 2000)
        expect(switchAt(last, 'typography.emDash').getAttribute('aria-checked')).toBe('true')
        await waitFor(async () => !/emDash/.test(String(await vault.fs.readFile(file))), 3000)
    })

    it('the theme’s control and the menu’s agree, and the host paints what either chose', async () => {
        const { workspace, element, button } = await open()
        const page = await settingsAt(button, element, 'Appearance')
        const segment = (name: string) => rowAt(page, 'appearance.theme').querySelector<HTMLElement>(`.ezco-mde-segment[aria-label="${name}"]`)!
        expect(segment('Auto').getAttribute('aria-checked')).toBe('true')
        expect(segment('Auto').getAttribute('role')).toBe('radio')
        expect(segment('Dark').textContent).toBe('Dark')
        await userEvent.click(segment('Dark'))
        await waitFor(() => document.documentElement.getAttribute('data-theme') === 'dark', 2000)
        expect(workspace.settings.get('appearance.theme')).toBe('dark')
        // The menu shows the same choice; Light chosen there shows here.
        await userEvent.click(button)
        await waitFor(() => !!menuOf(), 2000)
        const inMenu = (name: string) => menuOf()!.querySelector<HTMLElement>(`.ezco-mde-segment[aria-label="${name}"]`)!
        expect(inMenu('Dark').getAttribute('aria-checked')).toBe('true')
        await userEvent.click(inMenu('Light'))
        await waitFor(() => segment('Light').getAttribute('aria-checked') === 'true', 2000)
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')
        await userEvent.keyboard('{Escape}')
        // ←/→ on the page's control, as a radio group's.
        segment('Light').focus()
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => workspace.settings.get('appearance.theme') === 'dark', 2000)
        await workspace.settings.unset('appearance.theme')
    })

    it('shows a value set in the file, and writes a pop-up and a number; the slider says Narrow and Wide and no bare number', async () => {
        const { element, button, note, vault, pane } = await open()
        const settings = settingsOf(note)!
        const page = await settingsAt(button, element, 'Typing')
        // Written into the vault's own (global) file by hand; the editors
        // read it again (this vault is not watched).
        const file = settings.file('global')!
        await vault.fs.mkdir(file.split('/').slice(0, -1).join('/'), { recursive: true }).catch(() => {})
        await vault.fs.writeFile(file, 'typography:\n  ellipsis: false\nfrontMatter:\n  summary: count\n')
        await Promise.all(pane.editors().map((editor) => settingsOf(editor)!.config!.reload()))
        await waitFor(() => switchAt(page, 'typography.ellipsis').getAttribute('aria-checked') === 'false', 2000)
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Notes')!)
        const select = rowAt(page, 'frontMatter.summary').querySelector('select')!
        expect(select.value).toBe('count')
        expect([...select.options].map((o) => o.textContent)).toEqual(['A blank line', 'The values', 'How many', 'No line at all'])
        await userEvent.selectOptions(select, 'none')
        await waitFor(() => settings.get('frontMatter.summary') === 'none', 3000)
        const gap = rowAt(page, 'history.gap').querySelector<HTMLInputElement>('input[type="number"]')!
        expect(gap.value).toBe('5')
        await userEvent.fill(gap, '12')
        await userEvent.keyboard('{Enter}')
        gap.blur()
        await waitFor(() => settings.get('history.gap') === 12, 3000)
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Appearance')!)
        const width = rowAt(page, 'editor.measure').querySelector<HTMLInputElement>('input[type="range"]')!
        expect([width.min, width.max, width.value]).toEqual(['20', '120', '38'])
        // One slider look (ui/range.ts), its ends in words, no number.
        expect(width.classList.contains('ezco-mde-range')).toBe(true)
        expect(rowAt(page, 'editor.measure').querySelector('.ezco-mde-settings-control')!.textContent).toBe('NarrowWide')
    })

    it('the note’s font is a pop-up: each choice written as a font-family list, Custom… a field under the row, and another value in the file shown as Custom', async () => {
        const { element, button, note } = await open()
        const settings = settingsOf(note)!
        const page = await settingsAt(button, element, 'Appearance')
        const row = rowAt(page, 'editor.font')
        const select = row.querySelector('select')!
        const field = row.querySelector<HTMLInputElement>('input[type="text"]')!
        const option = (label: string) => [...select.options].find((o) => o.textContent === label)!
        const shown = () => select.selectedOptions[0].textContent
        const root = note.view.dom.closest<HTMLElement>('.ezco-mde')!
        expect([...select.options].map((o) => o.textContent)).toEqual(['Default (Source Serif 4)', 'Serif', 'Sans-serif', 'Monospace', 'Custom…'])
        expect(shown()).toBe('Default (Source Serif 4)')
        expect(field.getClientRects().length).toBe(0)
        for (const [label, value] of [
            ['Serif', 'ui-serif, Georgia, serif'],
            ['Sans-serif', 'ui-sans-serif, system-ui, sans-serif'],
            ['Monospace', 'ui-monospace, Menlo, monospace'],
        ]) {
            await userEvent.selectOptions(select, option(label))
            await waitFor(() => settings.get('editor.font') === value, 3000)
            // The note is set in it (the token on its editor's root).
            await waitFor(() => root.style.getPropertyValue('--ezco-mde-font') === value, 2000)
            expect(shown()).toBe(label)
            expect(field.getClientRects().length).toBe(0)
        }
        // Custom…: a field under the row's label and pop-up, the focus in
        // it, its text in the ink (not a placeholder's grey).
        await userEvent.selectOptions(select, option('Custom…'))
        await waitFor(() => field.getClientRects().length > 0 && document.activeElement === field, 2000)
        expect(box(field).top).toBeGreaterThanOrEqual(box(select).bottom)
        expect(box(field).left).toBeCloseTo(box(row.querySelector('.ezco-mde-settings-label')!).left, 0)
        await userEvent.fill(field, 'Georgia')
        field.blur()
        await waitFor(() => settings.get('editor.font') === 'Georgia', 3000)
        expect(shown()).toBe('Custom…')
        expect(field.value).toBe('Georgia')
        expect(getComputedStyle(field).color).toBe(getComputedStyle(row.querySelector('.ezco-mde-settings-label')!).color)
        // Default: the editor's own face again, the field gone.
        await userEvent.selectOptions(select, option('Default (Source Serif 4)'))
        await waitFor(() => settings.get('editor.font') === '', 3000)
        await waitFor(() => field.getClientRects().length === 0, 2000)
        // A value the file holds that is none of the four: Custom, shown.
        await settings.set('editor.font', 'Iowan Old Style, serif', 'device')
        await waitFor(() => shown() === 'Custom…' && field.value === 'Iowan Old Style, serif' && field.getClientRects().length > 0, 3000)
        // And one of the four from the file: its name.
        await settings.set('editor.font', 'ui-serif, Georgia, serif', 'device')
        await waitFor(() => shown() === 'Serif' && field.getClientRects().length === 0, 3000)
        await settings.unset('editor.font', 'device')
    })

    it('refuses a choice while the settings file, open as code in another tab, holds a half-typed line: nothing written, said on the row; taken once the line is finished (host review m118, 3)', async () => {
        const { workspace, element, button, note, pane, vault } = await open()
        const settings = settingsOf(note)!
        const page = await settingsAt(button, element, 'Typing')
        // A first choice, so the device's file is there with its group.
        await userEvent.click(switchAt(page, 'typography.emDash'))
        const file = settings.file('device')!
        const disk = async () => String(await vault.fs.readFile(file))
        await waitFor(async () => /emDash:\s*false/.test(await disk()), 3000)
        // The file as code in a tab of its own, a line half typed in it
        // (`s`, before its colon): unsaved, and it does not parse.
        workspace.open(file, { newTab: true })
        await waitFor(() => persistenceOf(pane.editor)?.options.filepath === file && !!persistenceOf(pane.editor)!.codeView, 5000)
        const persistence = persistenceOf(pane.editor)!
        const code = persistence.codeView!
        await waitFor(() => /emDash: false/.test(code.state.doc.toString()), 3000)
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}s')
        await waitFor(() => persistence.codeDirty && /\ns$/.test(code.state.doc.toString()), 2000)
        const typed = code.state.doc.toString()
        const before = await disk()
        // Back on the page (another tab's editor), a switch flipped.
        pane.tabs.activate(pane.tabs.tabs()[1].id)
        await waitFor(() => !!pageOf(element), 2000)
        const again = pageOf(element)!
        const status = () => rowAt(again, 'typography.ellipsis').querySelector<HTMLElement>('.ezco-mde-settings-status')!
        await userEvent.click(switchAt(again, 'typography.ellipsis'))
        // Refused, with words on the row; or (the finding) written anyway.
        let changed = false
        await waitFor(async () => (changed = (await disk()) !== before) || (!status().hidden && /does not parse/.test(status().textContent ?? '')), 15000)
        expect(changed, 'the file was written under the half-typed line').toBe(false)
        expect(await disk()).toBe(before)
        expect(code.state.doc.toString()).toBe(typed)
        await waitFor(() => switchAt(again, 'typography.ellipsis').getAttribute('aria-checked') === 'true', 2000)
        expect(settings.get('typography.ellipsis')).toBe(true)
        // The line finished (a comment: it parses), the choice is taken:
        // the file gets it, the view gets it under its unsaved line.
        pane.tabs.activate(pane.tabs.tabs()[2].id)
        await waitFor(() => persistenceOf(pane.editor) === persistence, 2000)
        code.focus()
        await userEvent.keyboard('{Backspace}# mine')
        await waitFor(() => /\n# mine$/.test(code.state.doc.toString()), 2000)
        pane.tabs.activate(pane.tabs.tabs()[1].id)
        await waitFor(() => !!pageOf(element), 2000)
        await userEvent.click(switchAt(pageOf(element)!, 'typography.ellipsis'))
        await waitFor(async () => /ellipsis:\s*false/.test(await disk()), 5000)
        expect(await disk()).not.toContain('# mine')
        await waitFor(() => /ellipsis: false/.test(code.state.doc.toString()) && code.state.doc.toString().includes('# mine'), 3000)
        await waitFor(() => status().hidden || !pageOf(element)!.contains(status()), 3000)
        await waitFor(() => settings.get('typography.ellipsis') === false, 3000)
    })

    it('Reset clears a choice from every scope that holds it, and a row says when a more particular scope hides what is written (host review m118, 5)', async () => {
        const { element, button, note, vault } = await open()
        const settings = settingsOf(note)!
        // Chosen for the whole vault (Everywhere), by another device say;
        // the page edits this device.
        await settings.set('typography.emDash', false, 'global')
        const page = await settingsAt(button, element, 'Typing')
        const row = () => rowAt(page, 'typography.emDash')
        const undo = () => row().querySelector<HTMLElement>('.ezco-mde-settings-reset')!
        const over = () => row().querySelector<HTMLElement>('.ezco-mde-settings-over')!
        await waitFor(() => switchAt(page, 'typography.emDash').getAttribute('aria-checked') === 'false' && !undo().hidden, 3000)
        // Reset is shown: it must do something. The default again.
        await userEvent.click(undo())
        await waitFor(() => settings.chosen('typography.emDash') === undefined, 3000)
        await waitFor(() => switchAt(page, 'typography.emDash').getAttribute('aria-checked') === 'true' && undo().hidden, 3000)
        await waitFor(async () => !/emDash/.test(String(await vault.fs.readFile(settings.file('global')!))), 3000)

        // This device has a choice of its own; the page set to write
        // Everywhere. The row says whose choice is used here.
        await settings.set('typography.emDash', false, 'device')
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Advanced')!)
        await userEvent.selectOptions(page.querySelector<HTMLSelectElement>('select[aria-label="Apply changes to"]')!, 'global')
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Typing')!)
        await waitFor(() => !over().hidden, 3000)
        expect(over().textContent).toBe('This device has its own choice, which is the one used here. Reset clears it.')
        // Flipped: written Everywhere, and hidden by the device's (the
        // switch is back where the device has it), which the row says.
        await userEvent.click(switchAt(page, 'typography.emDash'))
        await waitFor(async () => /emDash:\s*true/.test(String(await vault.fs.readFile(settings.file('global')!))), 3000)
        await waitFor(() => settings.writing === 0 && switchAt(page, 'typography.emDash').getAttribute('aria-checked') === 'false', 3000)
        expect(over().hidden).toBe(false)
        // Reset: both scopes' choices gone, nothing hidden any more.
        await userEvent.click(undo())
        await waitFor(() => settings.chosen('typography.emDash') === undefined, 3000)
        await waitFor(async () => !/emDash/.test(String(await vault.fs.readFile(settings.file('global')!))) && !/emDash/.test(String(await vault.fs.readFile(settings.file('device')!))), 3000)
        await waitFor(() => over().hidden && undo().hidden && switchAt(page, 'typography.emDash').getAttribute('aria-checked') === 'true', 3000)
        // A row whose only choice is in the scope being edited says nothing.
        await userEvent.click(switchAt(page, 'typography.ellipsis'))
        await waitFor(() => settings.chosen('typography.ellipsis') === false, 3000)
        expect(rowAt(page, 'typography.ellipsis').querySelector<HTMLElement>('.ezco-mde-settings-over')!.hidden).toBe(true)
        await settings.unset('typography.ellipsis', 'global')
    })

    it('writes nothing for a number field left empty or half typed, and shows the setting again (host review m118, 7)', async () => {
        const { element, button, note } = await open()
        const settings = settingsOf(note)!
        const page = await settingsAt(button, element, 'Notes')
        const gap = rowAt(page, 'history.gap').querySelector<HTMLInputElement>('input[type="number"]')!
        expect(gap.value).toBe('5')
        const title = page.querySelector<HTMLElement>('.ezco-mde-settings-title')!
        // Emptied, then left (a press elsewhere on the page).
        await userEvent.click(gap)
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('{Backspace}')
        expect(gap.value).toBe('')
        await userEvent.click(title)
        await waitFor(() => document.activeElement !== gap && settings.writing === 0, 2000)
        await frames(3)
        expect(settings.chosen('history.gap')).toBeUndefined()
        expect(settings.get('history.gap')).toBe(5)
        expect(gap.value).toBe('5')
        // Half a number ("1e": the field holds no number), Enter.
        await userEvent.click(gap)
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('1e{Enter}')
        await frames(3)
        await waitFor(() => settings.writing === 0, 2000)
        expect(settings.chosen('history.gap')).toBeUndefined()
        expect(settings.get('history.gap')).toBe(5)
        expect(gap.value).toBe('5')
        // A number is written as before; zero is one (typed, not read
        // from an empty field).
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('0{Enter}')
        await waitFor(() => settings.get('history.gap') === 0 && settings.chosen('history.gap') === 0, 3000)
        await settings.unset('history.gap', 'device')
    })

    it('shows the shortcuts as keycaps, the keys in effect, and opens the settings file as code in a tab of its own', async () => {
        const { workspace, element, button, note } = await open()
        const settings = settingsOf(note)!
        const page = await settingsAt(button, element, 'Shortcuts')
        const caps = (path: string) => [...rowAt(page, path).querySelectorAll('.ezco-mde-keycap')].map((cap) => cap.textContent)
        expect(caps('keys.commands')).toEqual(['Ctrl', 'Shift', 'P'])
        expect(caps('keys.settings')).toEqual(['Ctrl', ','])
        expect(rowAt(page, 'keys.newTab').querySelector('.ezco-mde-settings-label')!.textContent).toBe('New tab')
        // Read-only: a row holds no control but its keys.
        expect(rowAt(page, 'keys.bold').querySelector('button, input, select')).toBeNull()
        expect(keycaps('Mod-Alt-p', true)).toEqual(['⌥', '⌘', 'P'])
        await settings.set('keys.bold', 'Mod-Shift-y' as never, 'global')
        try {
            await waitFor(() => caps('keys.bold').join('+') === 'Ctrl+Shift+Y', 3000)
        } finally {
            await settings.config!.unset('keys.bold', 'global')
        }
        // The technical editor of the file stays reachable.
        await userEvent.click([...page.querySelectorAll<HTMLElement>('.ezco-mde-settings-button')].find((b) => b.textContent === 'Change in the settings file')!)
        await waitFor(() => titles(workspace).length === 3, 3000)
        expect(workspace.state().groups[0].tabs[2].path).toBe(settings.file('device'))
    })

    it('has a row for every setting of the schema, or leaves it to the files on purpose', () => {
        const groups = (editorSettingsJsonSchema.properties ?? {}) as Record<string, { properties?: Record<string, unknown> }>
        const all = Object.entries(groups).flatMap(([group, spec]) => Object.keys(spec.properties ?? {}).map((key) => `${group}.${key}`))
        const rows = new Set<string>([...SECTIONS.flatMap((section) => section.cards.flatMap((card) => card.rows.map((row) => row.path))), 'storage.backend'])
        // The keys are all on the page (Shortcuts), read-only.
        const without = all.filter((path) => !rows.has(path) && !path.startsWith('keys.')).sort()
        expect(without).toEqual(LEFT_TO_FILES.map((entry) => entry.path).sort())
        // And no row for a setting that is not in the schema.
        expect([...rows].filter((path) => !all.includes(path))).toEqual([])
    })
})

describe('The settings page’s layout', () => {
    for (const width of [1400, 1000]) {
        it(`is a settings window at ${width}px: a sidebar the height of the page at its left edge, on the page’s own ground, the cards a centred column of at most 640px`, async () => {
            const { element, button } = await open(width)
            const page = await settingsAt(button, element, 'Notes')
            const host = box(page)
            const body = box(element.querySelector('.ezco-mde-pane-body:not([hidden])')!)
            const sideEl = page.querySelector<HTMLElement>('.ezco-mde-settings-side')!
            const side = box(sideEl)
            const pane = box(page.querySelector('.ezco-mde-settings-pane')!)
            const column = box(page.querySelector('.ezco-mde-settings-column')!)
            // The sidebar: on the page's left edge (the workspace's here:
            // these editors have no side panel), 220px, top to bottom.
            expect(host.left).toBeCloseTo(box(element).left, 0)
            expect(side.left).toBeCloseTo(host.left, 0)
            expect(side.width).toBeCloseTo(220, 0)
            expect(side.top).toBeCloseTo(body.top, 0)
            expect(side.bottom).toBeGreaterThanOrEqual(body.bottom - 1)
            // One ground, the note's (mission 11, A7: the page and its
            // sidebar had tints of their own, "distinct from the editor's
            // and any other side panels"): the page and the sidebar are on
            // it, the side panels' hairline at the sidebar's inner edge,
            // and the cards alone have a fill.
            const ground = (el: Element) => getComputedStyle(el).backgroundColor
            const probe = document.createElement('i')
            probe.style.cssText = 'background: var(--ezco-mde-bg); border-right: 1px solid var(--ezco-mde-divider)'
            page.appendChild(probe)
            const [note, hairline] = [getComputedStyle(probe).backgroundColor, getComputedStyle(probe).borderRightColor]
            probe.remove()
            const card = page.querySelector('.ezco-mde-settings-card')!
            // (The page paints nothing: what is under it is the note's.)
            expect(ground(page)).toBe('rgba(0, 0, 0, 0)')
            expect(ground(sideEl)).toBe(note)
            expect(ground(card)).not.toBe('rgba(0, 0, 0, 0)')
            expect(ground(card)).not.toBe(note)
            expect(getComputedStyle(sideEl).borderRightWidth).toBe('1px')
            expect(getComputedStyle(sideEl).borderRightColor).toBe(hairline)
            for (const tab of tabsOf(page)) {
                expect(box(tab).height).toBe(28)
                expect(box(tab).left - side.left).toBeCloseTo(8, 0)
                expect(side.right - box(tab).right).toBeCloseTo(9, 0)
            }
            // No stray row over the first section (it was 32px of padding,
            // to level the row with the pane's title): the list begins the
            // rows' own inset under the sidebar's top, as every side
            // panel's list does, and nothing is drawn in between.
            const sidebar = page.querySelector<HTMLElement>('.ezco-mde-settings-sidebar')!
            expect(sideEl.firstElementChild).toBe(sidebar)
            expect(sidebar.firstElementChild).toBe(tabsOf(page)[0])
            expect(getComputedStyle(sidebar, '::before').content).toBe('none')
            expect(box(tabsOf(page)[0]).top - side.top).toBe(4)
            // The pane fills the rest; its column is centred in it, 32px down.
            expect(pane.left).toBeCloseTo(side.right, 0)
            expect(pane.right).toBeCloseTo(host.right, 0)
            expect(column.width).toBeLessThanOrEqual(640.5)
            if (width === 1400) expect(column.width).toBeCloseTo(640, 0)
            expect(Math.abs(column.left - pane.left - (pane.right - column.right))).toBeLessThanOrEqual(1)
            expect(column.top - pane.top).toBeCloseTo(32, 0)
            const cards = [...page.querySelectorAll('.ezco-mde-settings-card')].map(box)
            // (Saving, Properties, Terminal since mission 11, History.)
            expect(cards.length).toBe(4)
            expect(new Set(cards.map((c) => Math.round(c.width))).size).toBe(1)
            expect(new Set(cards.map((c) => Math.round(c.left))).size).toBe(1)
            expect(cards[0].left).toBeCloseTo(column.left, 0)
            const rows = [...page.querySelectorAll<HTMLElement>('.ezco-mde-settings-row:not([hidden])')]
            for (const row of rows) expect(box(row).height).toBeGreaterThanOrEqual(44)
            // One left edge for every word of the pane (S8): the title's,
            // the captions', the labels'.
            const lefts = [page.querySelector('.ezco-mde-settings-title')!, ...page.querySelectorAll('.ezco-mde-settings-caption'), ...rows.map((row) => row.querySelector('.ezco-mde-settings-label')!)].map((el) => Math.round(textLeft(el)))
            expect(new Set(lefts).size, String(lefts)).toBe(1)
            const rights = rows.map((row) => Math.round(box(row.querySelector('.ezco-mde-settings-control')!.lastElementChild!).right))
            expect(new Set(rights).size).toBe(1)
            // A pop-up is 148px at least (one width in a section).
            expect(box(rowAt(page, 'frontMatter.summary').querySelector('select')!).width).toBeGreaterThanOrEqual(148)
            // A switch is on its row's centre line, as the row's words are
            // as one block (mission 11, A6: it was level with the label's
            // line, over the row's middle); the type is the chrome's.
            const row = rowAt(page, 'files.autosave')
            const words = box(row.querySelector('.ezco-mde-settings-row-text')!)
            const control = box(row.querySelector('[role="switch"]')!)
            const middle = box(row).top + box(row).height / 2
            expect(Math.abs(words.top + words.height / 2 - middle)).toBeLessThanOrEqual(0.5)
            expect(Math.abs(control.top + control.height / 2 - middle)).toBeLessThanOrEqual(0.5)
            expect([control.width, control.height]).toEqual([36, 20])
            expect(getComputedStyle(row.querySelector('.ezco-mde-settings-label')!).fontSize).toBe('13px')
            expect(getComputedStyle(page.querySelector('.ezco-mde-settings-title')!).fontSize).toBe('20px')
            expect(getComputedStyle(page).fontFamily).not.toContain('Source Serif')
        })
    }

    it('stands at the editor’s left edge beside a side panel that has nothing to show (a settings page has no outline), and beside the tabs’ list where the tabs are kept there', async () => {
        const { workspace, element, button, note } = await open(1300, { sidebar: {}, fileTree: {} })
        // The note has an outline: its side panel is drawn.
        await waitFor(() => !!element.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail .ezco-mde-sidebar-item'), 5000)
        const page = await settingsAt(button, element)
        const side = () => box(page.querySelector('.ezco-mde-settings-side')!)
        const body = () => box(element.querySelector('.ezco-mde-pane-body:not([hidden])')!)
        expect(side().left).toBeCloseTo(body().left, 0)
        expect(box(page).right).toBeCloseTo(body().right, 0)
        // The tabs kept in the side panel: their list is there, the page
        // beside it.
        await settingsOf(note)!.set('layout.tabs', 'side', 'device')
        const list = () => element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .ezco-mde-rail .ezco-mde-side-tabs')
        await waitFor(() => !!list() && list()!.getClientRects().length > 0, 3000)
        await waitFor(() => Math.abs(side().left - box(list()!).right) <= 1, 2000)
        expect(side().left - body().left).toBeGreaterThan(200)
        expect(workspace.state().groups[0].tabs.map((tab) => tab.title)).toEqual(['a.md', 'Settings'])
        await settingsOf(note)!.unset('layout.tabs', 'device')
    })

    it('says its examples in the monospace face with an arrow, and its hints in a reader’s words', async () => {
        const { element, button } = await open()
        const page = await settingsAt(button, element, 'Typing')
        const hint = (path: string) => rowAt(page, path).querySelector<HTMLElement>('.ezco-mde-settings-hint')!
        expect(hint('typography.emDash').textContent).toBe('-- → —')
        expect(hint('typography.ellipsis').textContent).toBe('... → …')
        expect(hint('typography.doubleQuotes').textContent).toBe('"x" → “x”')
        expect(hint('typography.singleQuotes').textContent).toBe('it\'s → it’s')
        // What is typed in the code's face, what the note shows for it in
        // the note's own face a size up (a dash and two hyphens differ at
        // a glance); the whole line in the quiet colour of every hint.
        const typed = hint('typography.emDash').querySelector('code')!
        const shown = hint('typography.emDash').querySelector<HTMLElement>('.ezco-mde-settings-result')!
        expect([typed.textContent, shown.textContent]).toEqual(['--', '—'])
        expect(getComputedStyle(typed).fontFamily).toMatch(/mono/i)
        expect(getComputedStyle(shown).fontFamily).toContain('Source Serif')
        expect(parseFloat(getComputedStyle(shown).fontSize)).toBeGreaterThan(parseFloat(getComputedStyle(typed).fontSize))
        const quiet = getComputedStyle(hint('typography.emDash')).color
        expect([getComputedStyle(typed).color, getComputedStyle(shown).color]).toEqual([quiet, quiet])
        expect(quiet).not.toBe(getComputedStyle(rowAt(page, 'typography.emDash').querySelector('.ezco-mde-settings-label')!).color)
        // A row's rule is inset at both ends.
        const rule = getComputedStyle(rowAt(page, 'typography.ellipsis'), '::before')
        expect([rule.left, rule.right]).toEqual(['16px', '16px'])
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Comments')!)
        expect(rowAt(page, 'comments.beside').querySelector('.ezco-mde-settings-label')!.textContent).toBe('Open a comment beside its paragraph')
        expect(hint('comments.beside').textContent).toBe('Off: under the paragraph.')
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Advanced')!)
        // Advanced: the scopes' meanings in the pop-up's own choices, a
        // hint of one line each, the file's path whole in its title.
        // (In the list: the pop-up at rest shows the name alone, and is
        // no wider for the meanings.)
        const scopes = page.querySelector<HTMLSelectElement>('select[aria-label="Apply changes to"]')!
        expect([...scopes.options].map((o) => o.textContent)).toEqual(['Everywhere', 'This device'])
        const atRest = box(scopes).width
        expect(atRest).toBeLessThanOrEqual(170)
        scopes.focus()
        expect([...scopes.options].map((o) => o.textContent)).toEqual(['Everywhere (every device that opens this vault)', 'This device (only here)'])
        expect(box(scopes).width).toBeCloseTo(atRest, 0)
        scopes.blur()
        expect([...scopes.options].map((o) => o.textContent)).toEqual(['Everywhere', 'This device'])
        const hints = [...page.querySelectorAll<HTMLElement>('.ezco-mde-settings-pane .ezco-mde-settings-hint')].filter((h) => h.getClientRects().length > 0)
        expect(hints.map((h) => h.textContent)).toEqual(['For changes made on this page.', 'A few settings have no control on this page: they are in this file.'])
        for (const each of hints) expect(box(each).height, each.textContent!).toBeLessThanOrEqual(17)
        const path = page.querySelector<HTMLElement>('.ezco-mde-settings-path')!
        expect(path.textContent).toMatch(/^\.settings\/.+\.yaml$/)
        expect(path.title).toBe(path.textContent)
        expect(box(path).height).toBeLessThanOrEqual(17)
    })

    it('puts the sections in one row of pills over the pane where the page is under 720px wide, and no control leaves its card', async () => {
        // (A sidebar still, in a page of 720px or more.)
        const wide = await open(820)
        const beside = await settingsAt(wide.button, wide.element)
        expect(box(beside).width).toBeGreaterThanOrEqual(720)
        expect(getComputedStyle(beside.querySelector('.ezco-mde-settings-sidebar')!).flexDirection, `a page of ${box(beside).width}px`).toBe('column')
        for (const control of beside.querySelectorAll('.ezco-mde-settings-control > :last-child')) expect(box(control).right).toBeLessThanOrEqual(box(control.closest('.ezco-mde-settings-card')!).right - 15)
        const { element, button } = await open(700)
        const page = await settingsAt(button, element)
        const sidebar = page.querySelector<HTMLElement>('.ezco-mde-settings-sidebar')!
        const pane = page.querySelector<HTMLElement>('.ezco-mde-settings-pane')!
        expect(box(page).width).toBeLessThan(720)
        for (const control of page.querySelectorAll('.ezco-mde-settings-control > :last-child')) expect(box(control).right).toBeLessThanOrEqual(box(control.closest('.ezco-mde-settings-card')!).right - 15)
        expect(getComputedStyle(sidebar).flexDirection).toBe('row')
        expect(box(sidebar).bottom).toBeLessThanOrEqual(box(pane).top)
        // The row of pills on the cards' two edges; the tiles at 16px; no
        // title under the pills (the chosen pill is it).
        const firstCard = box(page.querySelector('.ezco-mde-settings-card')!)
        expect(box(tabsOf(page)[0]).left).toBeCloseTo(firstCard.left, 0)
        expect(box(sidebar).right - 2).toBeCloseTo(firstCard.right, 0)
        expect(box(tabsOf(page)[0].querySelector('.ezco-mde-settings-tab-icon')!).width).toBe(16)
        expect(page.querySelector<HTMLElement>('.ezco-mde-settings-title')!.getClientRects().length).toBe(0)
        // Choosing another section moves no pill: the chosen one's label
        // is the weight of the others.
        const lefts = () => tabsOf(page).map((tab) => Math.round(box(tab).left * 10) / 10 + sidebar.scrollLeft)
        const asChosen = lefts()
        await userEvent.click(tabsOf(page)[2])
        await waitFor(() => sectionOf(page) === 'Typing', 2000)
        expect(lefts()).toEqual(asChosen)
        await userEvent.click(tabsOf(page)[0])
        await waitFor(() => sectionOf(page) === 'Appearance', 2000)
        // Narrow and Wide stay beside the slider at every width.
        expect([...rowAt(page, 'editor.measure').querySelectorAll<HTMLElement>('.ezco-mde-slider-end')].map((end) => (end.getClientRects().length ? end.textContent : ''))).toEqual(['Narrow', 'Wide'])
        const tabs = tabsOf(page).map(box)
        expect(new Set(tabs.map((t) => Math.round(t.top))).size).toBe(1)
        // Never wider than the page (at 700px they fit; narrower, the row
        // scrolls sideways and the page does not).
        expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth + 1)
        const narrow = await open(420)
        const small = await settingsAt(narrow.button, narrow.element)
        const row = small.querySelector<HTMLElement>('.ezco-mde-settings-sidebar')!
        expect(row.scrollWidth).toBeGreaterThan(row.clientWidth)
        expect(small.scrollWidth).toBeLessThanOrEqual(small.clientWidth + 1)
        // More pills past the right edge: the row fades there, and only
        // there (it is at its start).
        await waitFor(() => row.dataset.more === 'end', 2000)
        expect(getComputedStyle(row).maskImage).toContain('linear-gradient')
        for (const control of small.querySelectorAll('.ezco-mde-settings-control > :last-child')) expect(box(control).right).toBeLessThanOrEqual(box(control.closest('.ezco-mde-settings-card')!).right - 15)
        // ←/→ move along the row, the pill shown brought into view.
        await userEvent.keyboard('{End}')
        expect(sectionOf(small)).toBe('Advanced')
        const lastPill = box(tabsOf(small).at(-1)!)
        expect(lastPill.right).toBeLessThanOrEqual(box(row).right + 1)
        expect(lastPill.left).toBeGreaterThanOrEqual(box(row).left)
        await waitFor(() => row.dataset.more === 'start', 2000)
        await userEvent.keyboard('{ArrowLeft}')
        expect(sectionOf(small)).toBe('Shortcuts')
        // A pill in the middle, chosen: in view, more at both edges.
        await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}')
        expect(sectionOf(small)).toBe('Notes')
        const mid = box(chosenTab(small))
        expect(mid.left).toBeGreaterThanOrEqual(box(row).left)
        expect(mid.right).toBeLessThanOrEqual(box(row).right)
        await waitFor(() => row.dataset.more === 'both', 2000)
    })
})

describe('The settings page in a single editor', () => {
    it('has the tabs’ place under Layout in a workspace (item 4): a segmented control that moves them', async () => {
        const { workspace, element, button } = await open()
        const page = await settingsAt(button, element, 'Layout')
        const row = rowAt(page, 'layout.tabs')
        expect(row.querySelector('.ezco-mde-settings-label')?.textContent ?? row.textContent).toContain('Tabs')
        const segment = (name: string) => row.querySelector<HTMLElement>(`.ezco-mde-segment[aria-label="${name}"]`)!
        expect(segment('Top bar').getAttribute('aria-checked')).toBe('true')
        const editor = workspace.focused().editor
        await userEvent.click(segment('Side panel'))
        await waitFor(() => tabsPlacement(editor) === 'side' && settingsOf(editor)!.get('layout.tabs') === 'side', 3000)
        await waitFor(() => segment('Side panel').getAttribute('aria-checked') === 'true', 2000)
        // (This workspace's editors have no side panel, so the bar keeps its
        // strip: the list itself is app-menu.test.ts's and side-tabs.test.ts's.)
        await userEvent.click(segment('Top bar'))
        await waitFor(() => tabsPlacement(editor) === 'top' && settingsOf(editor)!.get('layout.tabs') === 'top', 3000)
        await settingsOf(editor)!.unset('layout.tabs')
    })

    it('stops listening for a file opened in its editor when the editor goes (host review m118, smaller)', async () => {
        const { editor, container } = await openVault({ 'index.md': '# Index\n\nStart here.\n' }, { path: 'index.md', settings: { instance: 'settings-page-gone' }, until: (e) => e.getText().includes('Start here') })
        await settingsOf(editor)!.ready
        const persistence = persistenceOf(editor)!
        const page = settingsPageOf(editor)!
        // The page's listener, found by what it does: told of a file
        // loaded, it puts the page away.
        editor.commands.showSettingsPage()
        await waitFor(() => !!container.querySelector('.ezco-mde-settings-page') && page.shown, 2000)
        const mine = [...persistence.listeners].find((listener) => {
            if (!page.shown) return false
            listener({ type: 'load', path: 'another.md' } as never)
            return !page.shown
        })
        expect(mine).toBeDefined()
        expect(persistence.listeners.has(mine!)).toBe(true)
        editor.destroy()
        expect(persistence.listeners.has(mine!)).toBe(false)
    })

    it('stands in the note’s place, opened by its key, and Done brings the note back', async () => {
        const { editor, container } = await openVault({ 'index.md': '# Index\n\nStart here.\n' }, { path: 'index.md', settings: { instance: 'settings-page' }, until: (e) => e.getText().includes('Start here') })
        await settingsOf(editor)!.ready
        editor.commands.focus()
        await waitFor(() => editor.isFocused, 2000)
        await userEvent.keyboard(mod(','))
        await waitFor(() => !!container.querySelector('.ezco-mde-settings-page'), 2000)
        const page = container.querySelector<HTMLElement>('.ezco-mde-settings-page')!
        expect(settingsPageOf(editor)!.shown).toBe(true)
        // (An editor alone has no tabs: its Layout has no row for their place.)
        expect(page.ownerDocument.querySelector('.ezco-mde-settings-row[data-path="layout.tabs"]')).toBeNull()
        expect(editor.view.dom.getClientRects().length).toBe(0)
        // No workspace: no tabs' keys under Shortcuts, and a way back.
        const done = page.querySelector<HTMLElement>('.ezco-mde-settings-done')!
        expect(done.textContent).toBe('Done')
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Shortcuts')!)
        expect(page.querySelector('[data-path="keys.newTab"]')).toBeNull()
        expect(page.querySelector('[data-path="keys.bold"]')).not.toBeNull()
        await userEvent.click(page.querySelector<HTMLElement>('.ezco-mde-settings-done')!)
        await waitFor(() => !container.querySelector('.ezco-mde-settings-page'), 2000)
        expect(editor.view.dom.getClientRects().length).toBeGreaterThan(0)
        expect(editor.getText()).toContain('Start here')
    })
})
