// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { page, userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, type Workspace } from '../../workspace'
import { createAppMenu, type AppMenu } from './app-menu'
import { settingsOf } from '../settings'
import { sidePanelShown } from '../extensions/rail'
import { tabsPlacement } from './tabs-placement'
import { focusedLabel, itemLabel, trackEditors, waitFor } from '../../../test/utils'

/**
 * The app's menu (ui/app-menu.ts; mission 10, item 1): the chevron where a
 * host's theme switch stood, and what is under it. Driven by real keys and
 * presses, in a workspace as the hosts have it and with a single editor.
 * The theme is a setting the *host* applies: a host is stood in for here
 * by `applier`, which does what the demo and eznote do (a `data-theme` on
 * the root from `appearance.theme`).
 */

const FILES = {
    'a.md': '# A\n\n## One\n\nBefore.\n\n## Two\n\nAfter.\n',
    'b.md': '# B\n\nThe second note.\n',
}

interface Made {
    workspace: Workspace
    element: HTMLElement
    bar: HTMLElement
    vault: Vault
    menu: AppMenu
    stop: () => void
}
let made: Made[] = []
const { openVault } = trackEditors()
afterEach(async () => {
    for (const { workspace, element, bar, vault, menu, stop } of made.splice(0)) {
        stop()
        menu.destroy()
        workspace.destroy()
        element.remove()
        bar.remove()
        vault.close()
    }
    document.documentElement.removeAttribute('data-theme')
    await page.viewport(1280, 720)
})

/** A host's window: a bar with the menu's button at its end, a workspace
 *  under it, and the theme applied from the setting as a host applies it. */
async function open(width = 1200) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const bar = document.createElement('div')
    Object.assign(bar.style, { width: `${width}px`, height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', boxSizing: 'border-box', padding: '0 14px' })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '600px' })
    document.body.append(bar, element)
    const workspace = createWorkspace({
        element,
        open: 'a.md',
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, toolbar: { fs: vault.fs }, search: vault.search, files: vault.files, fileTree: {}, sidebar: {} }),
    })
    const menu = createAppMenu({ workspace: () => workspace, about: 'demo 1.2.3' })
    bar.appendChild(menu.element)
    const applier = () => {
        const theme = workspace.settings.get('appearance.theme') ?? 'auto'
        if (theme === 'auto') document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', theme)
    }
    const stop = workspace.settings.subscribe(applier)
    made.push({ workspace, element, bar, vault, menu, stop })
    const editor = workspace.focused().editor
    await waitFor(() => editor.getText().includes('Before.'), 5000)
    await settingsOf(editor)!.ready
    await waitFor(() => !!element.querySelector('.ezco-mde-rail .ezco-mde-sidebar-item'), 5000)
    return { workspace, element, bar, vault, menu, button: menu.element, editor }
}

const menuOf = () => document.querySelector<HTMLElement>('.ezco-mde-app-menu')
const rows = () => [...menuOf()!.querySelectorAll<HTMLElement>(':scope > .ezco-mde-context-menu-item')]
const row = (label: string) => rows().find((r) => itemLabel(r) === label)!
const labels = () => rows().map(itemLabel)
const segment = (name: string) => menuOf()!.querySelector<HTMLButtonElement>(`.ezco-mde-segment[aria-label="${name}"]`)!
const chosen = () => menuOf()!.querySelector<HTMLElement>('.ezco-mde-segment[aria-checked="true"]')!.getAttribute('aria-label')
const shortcut = (label: string) => row(label).querySelector('.ezco-mde-context-menu-shortcut')?.textContent ?? null
const box = (el: Element) => el.getBoundingClientRect()
/** The menu shown and holding the focus (on a row, or on itself when the
 *  pointer opened it). */
const opened = async () => {
    await waitFor(() => !!menuOf() && menuOf()!.contains(document.activeElement), 2000)
    return menuOf()!
}
/** The button's menu opened from the keys (Enter): its first row chosen. */
const openByKey = async (button: HTMLElement) => {
    button.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => !!menuOf() && focusedLabel() !== null, 2000)
    return menuOf()!
}
/** What draws a keyboard's ring in the menu now. */
const ringed = () => [...menuOf()!.querySelectorAll<HTMLElement>('*')].filter((el) => getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0)
/** The rows drawn with a fill (the menus' highlight). */
const filled = () => rows().filter((r) => getComputedStyle(r).backgroundColor !== 'rgba(0, 0, 0, 0)').map(itemLabel)
const closed = () => waitFor(() => !menuOf(), 2000)

describe('The app menu’s button', () => {
    it('is a chevron in a 28×20px target at the bar’s end, named, with a ring from the keyboard', async () => {
        const { button, bar } = await open()
        expect([box(button).width, box(button).height]).toEqual([28, 20])
        expect(box(bar).right - box(button).right).toBeCloseTo(14, 0)
        expect(Math.abs(box(button).top + 10 - (box(bar).top + 20))).toBeLessThanOrEqual(0.5)
        expect(button.getAttribute('aria-label')).toBe('Menu')
        expect(button.title).toBe('Menu')
        expect(button.getAttribute('aria-haspopup')).toBe('menu')
        expect(button.getAttribute('aria-expanded')).toBe('false')
        const icon = button.querySelector('svg')!
        expect([box(icon).width, box(icon).height]).toEqual([16, 16])
        expect(button.textContent).toBe('')
        const style = getComputedStyle(button)
        expect(style.borderRadius).toBe('6px')
        expect(style.borderTopWidth).toBe('0px')
        // A shape at rest: the pill drawn, a step under the row tint (85%
        // of it), the chevron in the full ink.
        const atRest = style.backgroundColor
        expect(atRest).not.toBe('rgba(0, 0, 0, 0)')
        const alpha = (colour: string) => Number(/[\d.]+(?=\)$)/.exec(colour.replace(/\s/g, ''))?.[0] ?? 1)
        const probe = document.createElement('i')
        probe.style.cssText = 'background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg)'
        button.parentElement!.appendChild(probe)
        const [tint, ink] = [getComputedStyle(probe).backgroundColor, getComputedStyle(probe).color]
        probe.remove()
        expect(alpha(atRest) / alpha(tint)).toBeCloseTo(0.85, 1)
        expect(style.color).toBe(ink)
        // Pointed at: the menus' full row tint.
        await userEvent.hover(button)
        await waitFor(() => getComputedStyle(button).backgroundColor === tint, 2000)
        // Its box is as it was, at rest and pointed at.
        expect([box(button).width, box(button).height]).toEqual([28, 20])
        await userEvent.unhover(button)
        // Reached by Tab (from the element before it): a 2px ring.
        const before = document.createElement('button')
        bar.insertBefore(before, button)
        before.focus()
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(button)
        expect(getComputedStyle(button).outlineStyle).not.toBe('none')
        expect(getComputedStyle(button).outlineWidth).toBe('2px')
    })

    it('opens by a press with nothing chosen and no ring; by Enter, Space and ↓ with the first row’s keys; a second press closes', async () => {
        const { button } = await open()
        await userEvent.click(button)
        await opened()
        expect(button.getAttribute('aria-expanded')).toBe('true')
        // The pointer has pointed at nothing yet: no row lit, no ring, the
        // focus on the menu itself (its keys still work).
        expect(focusedLabel()).toBeNull()
        expect(document.activeElement).toBe(menuOf())
        expect(filled()).toEqual([])
        expect(ringed()).toEqual([])
        // ↓ from there goes to the first row, ↑ to the last.
        await userEvent.keyboard('{ArrowUp}')
        expect(focusedLabel()).toBe(ROWS.at(-1))
        await userEvent.click(button)
        await closed()
        expect(button.getAttribute('aria-expanded')).toBe('false')
        for (const key of ['{Enter}', ' ', '{ArrowDown}']) {
            button.focus()
            await userEvent.keyboard(key)
            await opened()
            // The keyboard's opening: the Theme row has the keys, shown
            // as the ring on its chosen segment; the row takes no fill.
            expect(focusedLabel(), key).toBe('Theme')
            expect(document.activeElement, key).toBe(segment('Auto'))
            expect(ringed(), key).toEqual([segment('Auto')])
            expect(filled(), key).toEqual([])
            await userEvent.keyboard('{Escape}')
            await closed()
            expect(document.activeElement, key).toBe(button)
        }
    })
})

describe('The app menu', () => {
    it('lists its rows in order, each with a drawn icon, the build as a quiet last line', async () => {
        const { button } = await open()
        const menu = await openByKey(button)
        expect(labels()).toEqual(ROWS)
        expect(menu.getAttribute('role')).toBe('menu')
        // A line between the theme, the layout, the ways on, and the build.
        expect(menu.querySelectorAll('.ezco-mde-context-menu-separator').length).toBe(3)
        // The icon column: one box, one weight, one ink, and one size of
        // drawing in it (each glyph's lines 10.5 to 12.5 units wide in the
        // 16-unit box: a 14px drawing with its stroke).
        const inks = new Set<string>()
        for (const r of rows()) {
            const icon = r.querySelector<SVGSVGElement>('.ezco-mde-context-menu-item-icon > svg')!
            expect([box(icon).width, box(icon).height], itemLabel(r)).toEqual([16, 16])
            const drawn = icon.getBBox()
            expect(drawn.width, `${itemLabel(r)}: ${drawn.width} wide`).toBeGreaterThanOrEqual(10.5)
            expect(drawn.width, `${itemLabel(r)}: ${drawn.width} wide`).toBeLessThanOrEqual(12.5)
            expect(drawn.height, itemLabel(r)).toBeLessThanOrEqual(12.5)
            for (const part of icon.querySelectorAll('[stroke]')) expect(part.getAttribute('stroke-width'), itemLabel(r)).toBe('1.5')
            inks.add(getComputedStyle(icon).color)
        }
        expect(inks.size).toBe(1)
        // The keyboard's ring on the chosen segment stays inside the track.
        const ring = ringed()[0]
        const reach = parseFloat(getComputedStyle(ring).outlineWidth) + parseFloat(getComputedStyle(ring).outlineOffset)
        const track = box(ring.closest('.ezco-mde-segmented')!)
        expect(box(ring).right + reach).toBeLessThanOrEqual(track.right + 0.01)
        expect(box(ring).left - reach).toBeGreaterThanOrEqual(track.left - 0.01)
        // The theme: three radios of the menu, named, with a title each.
        const radios = [...menu.querySelectorAll<HTMLElement>('.ezco-mde-segment')]
        expect(radios.map((r) => [r.getAttribute('role'), r.getAttribute('aria-label'), r.title])).toEqual([
            ['menuitemradio', 'Light', 'Light'],
            ['menuitemradio', 'Dark', 'Dark'],
            ['menuitemradio', 'Auto', 'Auto'],
        ])
        expect(chosen()).toBe('Auto')
        // The build: said, not an item (the arrows pass it).
        const note = menu.querySelector<HTMLElement>('.ezco-mde-context-menu-note')!
        expect(note.textContent).toBe('demo 1.2.3')
        expect(note.matches('button, [role^="menuitem"], [tabindex]')).toBe(false)
        expect(getComputedStyle(note).fontSize).toBe('12px')
        expect(menu.lastElementChild).toBe(note)
        // On the labels' left edge.
        const textLeft = (el: Element) => {
            const range = document.createRange()
            range.selectNodeContents([...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!)
            return range.getBoundingClientRect().left
        }
        expect(textLeft(note)).toBeCloseTo(textLeft(row('Settings…')), 0)
        // The Theme row: its glyph, its label and its control on one line.
        const theme = row('Theme')
        const middle = (r: DOMRect) => r.top + r.height / 2
        const label = document.createRange()
        label.selectNodeContents([...theme.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!)
        const middles = [middle(box(theme.querySelector('.ezco-mde-context-menu-item-icon > svg')!)), middle(label.getBoundingClientRect()), middle(box(theme.querySelector('.ezco-mde-segmented')!))]
        expect(Math.max(...middles) - Math.min(...middles), `glyph, label, control at ${middles.join(', ')} in a row at ${box(theme).top}..${box(theme).bottom}`).toBeLessThanOrEqual(0.75)
        // A pointer on a row lights that row alone, the menus' one way;
        // on the Theme row it lights nothing.
        await userEvent.hover(row('Settings…'))
        await waitFor(() => focusedLabel() === 'Settings…', 2000)
        expect(filled()).toEqual(['Settings…'])
        await userEvent.hover(theme)
        await waitFor(() => focusedLabel() === null, 2000)
        expect(filled()).toEqual([])
        expect(ringed()).toEqual([])
        await userEvent.unhover(theme)
        theme.querySelector<HTMLElement>('[aria-checked="true"]')!.focus()
        await userEvent.keyboard('{ArrowUp}')
        expect(focusedLabel()).toBe(ROWS.at(-1))
        await userEvent.keyboard('{ArrowDown}')
        expect(focusedLabel()).toBe('Theme')
    })

    it('changes the theme by ←/→ and by a press, at once, and stays open; the host applies the setting', async () => {
        const { button, workspace, editor, vault } = await open()
        await openByKey(button)
        expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
        // Auto is the last of the three: ← to Dark, ← to Light.
        await userEvent.keyboard('{ArrowLeft}')
        await waitFor(() => document.documentElement.getAttribute('data-theme') === 'dark', 2000)
        expect(chosen()).toBe('Dark')
        expect(workspace.settings.get('appearance.theme')).toBe('dark')
        expect(menuOf()).not.toBeNull()
        expect(focusedLabel()).toBe('Theme')
        await userEvent.keyboard('{ArrowLeft}')
        await waitFor(() => document.documentElement.getAttribute('data-theme') === 'light', 2000)
        // No further than the first; → back along.
        await userEvent.keyboard('{ArrowLeft}')
        expect(chosen()).toBe('Light')
        await userEvent.keyboard('{ArrowRight}{ArrowRight}')
        await waitFor(() => !document.documentElement.hasAttribute('data-theme'), 2000)
        expect(chosen()).toBe('Auto')
        // Enter and Space on the row do nothing more, and do not close it.
        await userEvent.keyboard('{Enter}')
        await userEvent.keyboard(' ')
        expect(menuOf()).not.toBeNull()
        // A press on a segment: chosen, the menu still open.
        await userEvent.click(segment('Dark'))
        await waitFor(() => document.documentElement.getAttribute('data-theme') === 'dark', 2000)
        expect(menuOf()).not.toBeNull()
        expect(chosen()).toBe('Dark')
        // Written to the settings (this device's file), read back by the
        // editor's own settings.
        await waitFor(() => settingsOf(editor)!.chosen('appearance.theme') === 'dark' && settingsOf(editor)!.writing === 0, 3000)
        const file = settingsOf(editor)!.file('device')!
        await waitFor(async () => /theme:\s*dark/.test(String(await vault.fs.readFile(file))), 3000)
        // Opened again: the choice is the one shown.
        await userEvent.keyboard('{Escape}')
        await closed()
        await userEvent.click(button)
        await opened()
        expect(chosen()).toBe('Dark')
        await workspace.settings.unset('appearance.theme')
    })

    it('reaches every editor of the workspace at once: a tab made before the choice and one shown after it', async () => {
        const { workspace, button } = await open()
        const pane = workspace.panes()[0]
        pane.tabs.open('b.md', { newTab: true })
        await waitFor(() => pane.editor.getText().includes('second'), 5000)
        const [first, second] = pane.editors()
        await settingsOf(second)!.ready
        // Chosen with the second tab shown; the first tab's editor has it
        // by the time the write has landed (no wait for the files' watch).
        await userEvent.click(button)
        await opened()
        await userEvent.click(segment('Light'))
        await waitFor(() => settingsOf(second)!.chosen('appearance.theme') === 'light' && settingsOf(second)!.writing === 0, 3000)
        await waitFor(() => settingsOf(first)!.get('appearance.theme') === 'light', 1000)
        await userEvent.keyboard('{Escape}')
        // Back on the first tab: the host still paints light.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => workspace.focused().editor === first, 2000)
        expect(workspace.settings.get('appearance.theme')).toBe('light')
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')
        await workspace.settings.unset('appearance.theme')
    })

    it('hides and shows the side panel, its row saying which, and writes the wish', async () => {
        const { button, editor } = await open()
        expect(sidePanelShown(editor)).toBe(true)
        await userEvent.click(button)
        await opened()
        expect(labels()).toContain('Hide side panel')
        await userEvent.click(row('Hide side panel'))
        await closed()
        await waitFor(() => !sidePanelShown(editor) && settingsOf(editor)!.get('layout.sidePanel') === false, 3000)
        await userEvent.click(button)
        await opened()
        expect(labels()).toContain('Show side panel')
        expect(labels()).not.toContain('Hide side panel')
        // By the keys: down to it, Enter.
        for (let i = 0; i < 10 && focusedLabel() !== 'Show side panel'; i++) await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{Enter}')
        await closed()
        await waitFor(() => sidePanelShown(editor) && settingsOf(editor)!.get('layout.sidePanel') === true, 3000)
        await settingsOf(editor)!.unset('layout.sidePanel')
    })

    it('opens the palette at its commands, and shows each row’s key as the settings have it', async () => {
        const { button, editor, element } = await open()
        const settings = settingsOf(editor)!
        await userEvent.click(button)
        await opened()
        expect(shortcut('Command palette…')).toBe('Ctrl+Shift+P')
        expect(shortcut('Hide side panel')).toBe('Ctrl+Alt+B')
        expect(shortcut('Settings…')).toBe('Ctrl+,')
        expect(shortcut('Keyboard shortcuts')).toBeNull()
        await userEvent.click(row('Command palette…'))
        await closed()
        const field = element.querySelector<HTMLInputElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')!
        await waitFor(() => document.activeElement === field && field.placeholder === 'Commands', 3000)
        await userEvent.keyboard('{Escape}')
        // A key of the reader's own is the one shown.
        await settings.set('keys.commands', 'Mod-Shift-k' as never, 'global')
        try {
            await waitFor(() => settings.chosen('keys.commands') === 'Mod-Shift-k' && settings.writing === 0, 3000)
            await userEvent.click(button)
            await opened()
            expect(shortcut('Command palette…')).toBe('Ctrl+Shift+K')
            await userEvent.keyboard('{Escape}')
            await closed()
        } finally {
            await settings.config!.unset('keys.commands', 'global')
        }
    })

    it('closes on Escape with the focus back on the button, on a press elsewhere, and on Tab', async () => {
        const { button, element } = await open()
        await userEvent.click(button)
        await opened()
        await userEvent.keyboard('{ArrowDown}{Escape}')
        await closed()
        expect(document.activeElement).toBe(button)
        await userEvent.click(button)
        await opened()
        await userEvent.click(element.querySelector('.ezco-mde-body h1')!)
        await closed()
        button.focus()
        await userEvent.keyboard('{Enter}')
        await opened()
        await userEvent.keyboard('{Tab}')
        await closed()
        expect(document.activeElement).toBe(button)
    })

    it('leaves the keys working after it: a row chosen gives the focus back to the note, Escape to the button, and the workspace hears both', async () => {
        const { button, workspace, editor, element } = await open()
        const tabs = () => workspace.state().groups[0].tabs.map((tab) => tab.title)
        // The caret in the note; the menu opened by the pointer (the
        // button takes no focus), a row chosen: the caret is the note's
        // again, and ⌘, opens the settings tab.
        editor.commands.focus('end')
        await waitFor(() => editor.view.hasFocus(), 2000)
        await userEvent.click(button)
        await opened()
        await userEvent.click(row('Hide side panel'))
        await closed()
        await waitFor(() => editor.view.hasFocus(), 2000)
        await userEvent.keyboard('{Control>},{/Control}')
        await waitFor(() => tabs().includes('Settings'), 3000)
        expect(tabs()).toEqual(['a.md', 'Settings'])
        workspace.closeTab()
        await waitFor(() => tabs().length === 1, 2000)
        // Opened and put away by Escape: the focus is the button's, which
        // stands outside the workspace's element; its keys are still the
        // workspace's (a new tab by its key).
        await userEvent.click(button)
        await opened()
        await userEvent.keyboard('{Escape}')
        await closed()
        expect(document.activeElement).toBe(button)
        expect(element.contains(button)).toBe(false)
        await userEvent.keyboard('{Control>}{Alt>}n{/Alt}{/Control}')
        await waitFor(() => tabs().length === 2, 3000)
        // And ⌘, from the button.
        button.focus()
        await userEvent.keyboard('{Control>},{/Control}')
        await waitFor(() => tabs().includes('Settings'), 3000)
        await settingsOf(editor)!.unset('layout.sidePanel')
    })

    for (const width of [1400, 700, 480]) {
        it(`hangs under the button, about 260px wide, inside a ${width}px window`, async () => {
            await page.viewport(width, 720)
            const { button } = await open(width)
            await userEvent.click(button)
            const menu = await opened()
            const [m, b] = [box(menu), box(button)]
            // No narrower than 260px, no wider than its longest row needs;
            // no row's words on two lines.
            expect(m.width).toBeGreaterThanOrEqual(260)
            expect(m.width).toBeLessThanOrEqual(300)
            for (const r of rows()) expect(box(r).height, itemLabel(r)).toBeCloseTo(30.9, 0)
            // 6px under it, their right edges together.
            expect(m.top - b.bottom).toBeCloseTo(6, 0)
            expect(m.right).toBeCloseTo(b.right, 0)
            expect(m.left).toBeGreaterThanOrEqual(8)
            expect(m.right).toBeLessThanOrEqual(width - 8)
            expect(m.bottom).toBeLessThanOrEqual(720 - 8)
        })
    }
})

describe('The app menu with a single editor', () => {
    it('moves the tabs to the side panel and back, its row saying which (item 4), and writes `layout.tabs`', async () => {
        const { button, editor, element } = await open()
        const strip = () => [...element.querySelectorAll('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab:not(.cm-toolbar-tab-add)')].length
        const list = () => element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .ezco-mde-side-tabs-list')
        expect(tabsPlacement(editor)).toBe('top')
        await userEvent.click(button)
        await opened()
        // Under the side panel's own row, in the layout's group.
        expect(labels().indexOf('Show tabs in side panel')).toBe(labels().indexOf('Hide side panel') + 1)
        await userEvent.click(row('Show tabs in side panel'))
        await closed()
        await waitFor(() => tabsPlacement(editor) === 'side' && !!list() && list()!.querySelectorAll('[role="tab"]').length >= 1, 3000)
        await waitFor(() => settingsOf(editor)!.get('layout.tabs') === 'side', 3000)
        expect(strip()).toBe(0)
        // The settings tab is a row of the list like any other, with its cog.
        await userEvent.click(button)
        await opened()
        await userEvent.click(row('Settings…'))
        await closed()
        await waitFor(() => list()?.querySelector('.ezco-mde-side-tabs-row[aria-selected="true"]')?.textContent?.includes('Settings') ?? false, 3000)
        expect(list()!.querySelector('.ezco-mde-side-tabs-row[aria-selected="true"] svg')).not.toBeNull()
        expect(strip()).toBe(0)
        // The row's words now say the way back; by the keys.
        await userEvent.click(button)
        await opened()
        expect(labels()).toContain('Show tabs in top bar')
        expect(labels()).not.toContain('Show tabs in side panel')
        for (let i = 0; i < 10 && focusedLabel() !== 'Show tabs in top bar'; i++) await userEvent.keyboard('{ArrowDown}')
        await userEvent.keyboard('{Enter}')
        await closed()
        await waitFor(() => tabsPlacement(editor) === 'top' && !list(), 3000)
        await waitFor(() => settingsOf(editor)!.get('layout.tabs') === 'top', 3000)
        // Back in the bar: the note's tab and the settings tab.
        await waitFor(() => strip() === 2 || element.querySelectorAll('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab:not(.cm-toolbar-tab-add), .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container').length === 2, 3000)
        await settingsOf(editor)!.unset('layout.tabs')
    })

    it('acts on the editor it is given: the theme into its settings, no side panel row without a side panel', async () => {
        const { editor, container } = await openVault({ 'index.md': '# Index\n\nStart here.\n' }, { path: 'index.md', settings: { instance: 'app-menu' }, until: (e) => e.getText().includes('Start here') })
        await settingsOf(editor)!.ready
        const menu = createAppMenu({ editor: () => editor, about: 'single 0.0.1' })
        container.prepend(menu.element)
        try {
            await openByKey(menu.element)
            expect(labels()).not.toContain('Hide side panel')
            // Nor a row about tabs: an editor alone has none.
            expect(labels().some((label) => label.startsWith('Show tabs in'))).toBe(false)
            expect(labels()).not.toContain('Show side panel')
            expect(labels()).toEqual(['Theme', 'Command palette…', 'Keyboard shortcuts', 'Settings…'])
            await userEvent.keyboard('{ArrowLeft}')
            await waitFor(() => settingsOf(editor)!.get('appearance.theme') === 'dark', 2000)
            await userEvent.keyboard('{Escape}')
            await closed()
            await waitFor(() => settingsOf(editor)!.writing === 0, 3000)
        } finally {
            await settingsOf(editor)!.unset('appearance.theme')
            menu.destroy()
        }
    })
})

/** The menu's rows in a workspace whose editors have a side panel. */
const ROWS = ['Theme', 'Hide side panel', 'Show tabs in side panel', 'Command palette…', 'Keyboard shortcuts', 'Settings…']
