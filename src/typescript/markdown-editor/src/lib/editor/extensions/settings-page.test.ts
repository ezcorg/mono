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

async function open(width = 1200) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const bar = document.createElement('div')
    Object.assign(bar.style, { width: `${width}px`, height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '640px' })
    document.body.append(bar, element)
    const workspace = createWorkspace({
        element,
        open: 'a.md',
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, toolbar: { fs: vault.fs }, search: vault.search, files: vault.files }),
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
        expect(document.activeElement).toBe(tabsOf(page)[0])
        expect(sectionOf(page)).toBe('Appearance')

        // Back on the note, the key: the same tab, not a second.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor === note && !pageOf(element), 2000)
        note.commands.focus()
        await waitFor(() => note.isFocused, 2000)
        await userEvent.keyboard(mod(','))
        await waitFor(() => !!pageOf(element), 2000)
        expect(titles(workspace)).toEqual(['a.md', 'Settings'])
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

    it('lists its sections by name in one Tab stop; ↑/↓ move between them', async () => {
        const { element, button } = await open()
        const page = await settingsAt(button, element)
        // What this editor offers: comments (on in the tests), no link
        // previews, no sharing, no browser storage.
        expect(tabsOf(page).map((tab) => tab.textContent)).toEqual(['Appearance', 'Layout', 'Typing', 'Notes', 'Comments', 'Links and media', 'Shortcuts', 'Advanced'])
        expect(page.querySelector('[role="tablist"]')!.getAttribute('aria-orientation')).toBe('vertical')
        expect(tabsOf(page).filter((tab) => tab.tabIndex === 0).length).toBe(1)
        expect(document.activeElement).toBe(tabsOf(page)[0])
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
        // The shown section's row is filled, its icon in the accent.
        const shown = tabsOf(page)[0]
        expect(getComputedStyle(shown).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        expect(getComputedStyle(shown.querySelector('.ezco-mde-settings-tab-icon')!).color).not.toBe(getComputedStyle(tabsOf(page)[1].querySelector('.ezco-mde-settings-tab-icon')!).color)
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
        await waitFor(() => document.activeElement === tabsOf(again).find((tab) => tab.getAttribute('aria-selected') === 'true'), 2000)
        await frames(3)
        // The row's Reset is there now (a choice was made): the switch
        // is the stop after it.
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

    it('shows a value set in the file, and writes a pop-up, a number and a field', async () => {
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
        expect([...select.options].map((o) => o.textContent)).toEqual(['Nothing', 'The values', 'A count', 'No line'])
        await userEvent.selectOptions(select, 'none')
        await waitFor(() => settings.get('frontMatter.summary') === 'none', 3000)
        const gap = rowAt(page, 'history.gap').querySelector<HTMLInputElement>('input[type="number"]')!
        expect(gap.value).toBe('5')
        await userEvent.fill(gap, '12')
        await userEvent.keyboard('{Enter}')
        gap.blur()
        await waitFor(() => settings.get('history.gap') === 12, 3000)
        await userEvent.click(tabsOf(page).find((tab) => tab.textContent === 'Appearance')!)
        const font = rowAt(page, 'editor.font').querySelector<HTMLInputElement>('input[type="text"]')!
        expect(font.placeholder).toBe('Source Serif 4')
        await userEvent.fill(font, 'Georgia')
        font.blur()
        await waitFor(() => settings.get('editor.font') === 'Georgia', 3000)
        const width = rowAt(page, 'editor.measure').querySelector<HTMLInputElement>('input[type="range"]')!
        expect([width.min, width.max, width.value]).toEqual(['20', '120', '38'])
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
    it('is a block of at most 860px, a 200px sidebar and a pane of cards: labels on one left edge, controls on one right edge', async () => {
        const { element, button } = await open(1300)
        const page = await settingsAt(button, element, 'Notes')
        const block = box(page.querySelector('.ezco-mde-settings')!)
        const host = box(page)
        expect(block.width).toBeCloseTo(860, 0)
        expect(Math.abs(block.left - host.left - (host.right - block.right))).toBeLessThanOrEqual(1)
        expect(block.top - host.top).toBeCloseTo(32, 0)
        const sidebar = box(page.querySelector('.ezco-mde-settings-sidebar')!)
        const pane = box(page.querySelector('.ezco-mde-settings-pane')!)
        expect(sidebar.width).toBeCloseTo(200, 0)
        expect(pane.left - sidebar.right).toBeCloseTo(32, 0)
        for (const tab of tabsOf(page)) expect(box(tab).height).toBe(28)
        const cards = [...page.querySelectorAll('.ezco-mde-settings-card')].map(box)
        expect(cards.length).toBe(3)
        expect(new Set(cards.map((c) => Math.round(c.width))).size).toBe(1)
        expect(new Set(cards.map((c) => Math.round(c.left))).size).toBe(1)
        const rows = [...page.querySelectorAll<HTMLElement>('.ezco-mde-settings-row:not([hidden])')]
        for (const row of rows) expect(box(row).height).toBeGreaterThanOrEqual(44)
        const lefts = rows.map((row) => Math.round(box(row.querySelector('.ezco-mde-settings-label')!).left))
        expect(new Set(lefts).size).toBe(1)
        const rights = rows.map((row) => Math.round(box(row.querySelector('.ezco-mde-settings-control')!.lastElementChild!).right))
        expect(new Set(rights).size).toBe(1)
        // A switch is level with its label's line; the type is the chrome's.
        const row = rowAt(page, 'files.autosave')
        const label = box(row.querySelector('.ezco-mde-settings-label')!)
        const control = box(row.querySelector('[role="switch"]')!)
        expect(Math.abs(label.top + label.height / 2 - (control.top + control.height / 2))).toBeLessThanOrEqual(1)
        expect([control.width, control.height]).toEqual([36, 20])
        expect(getComputedStyle(row.querySelector('.ezco-mde-settings-label')!).fontSize).toBe('13px')
        expect(getComputedStyle(page.querySelector('.ezco-mde-settings-title')!).fontSize).toBe('20px')
        expect(getComputedStyle(page).fontFamily).not.toContain('Source Serif')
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
        for (const control of small.querySelectorAll('.ezco-mde-settings-control > :last-child')) expect(box(control).right).toBeLessThanOrEqual(box(control.closest('.ezco-mde-settings-card')!).right - 15)
        // ←/→ move along the row, the pill shown brought into view.
        await userEvent.keyboard('{End}')
        expect(sectionOf(small)).toBe('Advanced')
        const lastPill = box(tabsOf(small).at(-1)!)
        expect(lastPill.right).toBeLessThanOrEqual(box(row).right + 1)
        await userEvent.keyboard('{ArrowLeft}')
        expect(sectionOf(small)).toBe('Shortcuts')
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
