// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createEditor, type MarkdownEditor } from '../index'
import { createWorkspace, type Workspace } from '../../workspace'
import { settingsOf } from '../settings'
import { sidePanelShown } from './rail'
import { frames, mod, trackEditors, waitFor } from '../../../test/utils'

/**
 * The side panel (the rail: the outline, the file tree) is shown and
 * hidden by a button at the toolbar's start, a key and a setting
 * (mission 10, item 3): measured and driven as a person would.
 */

const { created } = trackEditors()

const NOTE = '# Review\n\n## One\n\ntext\n\n## Two\n\nmore\n'

async function single(options: { panels?: boolean; note?: string; width?: number } = {}) {
    const vault = await Vault.open(memoryVfs({ 'Review.md': options.note ?? NOTE, 'Other.md': '# Other\n' }), { watch: false })
    const container = document.createElement('div')
    container.style.cssText = `width: ${options.width ?? 900}px; height: 600px; overflow-y: auto;`
    document.body.append(container)
    const editor = createEditor({
        element: container,
        fs: { fs: vault.fs, filepath: 'Review.md', autoSave: false },
        links: { resolver: vault.links, index: vault.links },
        search: vault.search,
        files: vault.files,
        ...(options.panels === false ? {} : { sidebar: {}, fileTree: {} }),
    })
    created.push({ editor, container, vault })
    await waitFor(() => editor.getText().length > 0, 5000)
    await waitFor(() => !!container.querySelector('.cm-toolbar-input'), 5000)
    return { editor, container, vault }
}

const box = (el: Element) => {
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }
}
/** The button drawn now: in a workspace every tab's toolbar has one, in a
 *  bar that is `hidden` while its tab is not shown. */
const toggleOf = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('.ezco-mde-side-toggle:not([hidden])')].find((b) => !b.closest('.ezco-mde-pane-bar[hidden]')) ?? null
const shown = (rail: HTMLElement) => getComputedStyle(rail).display !== 'none'
/** ⌥⌘B (Ctrl+Alt+B off a Mac), the default `keys.sidePanel`. */
const sidePanelKey = () => userEvent.keyboard(mod('{Alt>}b{/Alt}'))

describe('The side panel', () => {
    it('is shown and hidden by one button at the toolbar’s start, which never moves and covers no row of the outline', async () => {
        // (Wide enough for the panel's room and the whole note: there the
        // note's column is held in place whether the panel is drawn or not.)
        const { editor, container } = await single({ width: 1300 })
        await waitFor(() => !!container.querySelector('.ezco-mde-rail .ezco-mde-sidebar a'), 5000)
        await waitFor(() => !!toggleOf(container), 5000)
        const rail = container.querySelector('.ezco-mde-rail') as HTMLElement
        const toggle = toggleOf(container)!
        const field = container.querySelector('.cm-toolbar-input') as HTMLElement

        // The old chevron in the panel's corner is gone.
        expect(container.querySelector('.ezco-mde-rail-toggle')).toBeNull()
        // One button, 28 by 22, left of the field, named, saying its state.
        expect(container.querySelectorAll('.ezco-mde-side-toggle').length).toBe(1)
        expect(document.querySelectorAll('.ezco-mde-side-toggle').length).toBe(1)
        const at = box(toggle)
        expect([at.width, at.height]).toEqual([28, 22])
        expect(at.right).toBeLessThanOrEqual(box(field).x)
        expect(toggle.getAttribute('aria-label')).toBe('Side panel')
        expect(toggle.getAttribute('aria-pressed')).toBe('true')
        expect(toggle.title).toMatch(/^Hide the side panel \(/)
        expect(sidePanelShown(editor)).toBe(true)
        // Nothing stands over the outline's first row.
        const first = rail.querySelector('.ezco-mde-sidebar a') as HTMLElement
        const row = first.getBoundingClientRect()
        for (const x of [row.left + 4, row.left + row.width / 2, row.right - 4]) {
            expect(first.contains(document.elementFromPoint(x, row.top + row.height / 2)), `the row at x=${Math.round(x)}`).toBe(true)
        }

        // A click hides the panel: no room, nothing drawn, the wish written.
        const note = box(container.querySelector('.ezco-mde-body') as HTMLElement)
        await userEvent.click(toggle)
        await waitFor(() => !shown(rail), 2000)
        await frames(3)
        expect(toggle.getAttribute('aria-pressed')).toBe('false')
        expect(toggle.title).toMatch(/^Show the side panel \(/)
        expect(sidePanelShown(editor)).toBe(false)
        const settings = settingsOf(editor)!
        await waitFor(() => settings.writing === 0 && settings.get('layout.sidePanel') === false, 3000)
        // The button has not moved, and (in a row with room) neither has the note.
        expect(box(toggle)).toEqual(at)
        expect(box(container.querySelector('.ezco-mde-body') as HTMLElement).x).toBe(note.x)

        // And back, by the same button.
        await userEvent.click(toggle)
        await waitFor(() => shown(rail), 2000)
        await waitFor(() => settings.writing === 0 && settings.get('layout.sidePanel') === true, 3000)
        expect(toggle.getAttribute('aria-pressed')).toBe('true')
        expect(box(toggle)).toEqual(at)
    })

    it('follows its key as the settings have it, from the note and from the button', async () => {
        const { editor, container } = await single()
        await waitFor(() => !!toggleOf(container), 5000)
        const rail = container.querySelector('.ezco-mde-rail') as HTMLElement
        const settings = settingsOf(editor)!
        await settings.ready
        editor.commands.focus()
        await sidePanelKey()
        await waitFor(() => !shown(rail), 2000)
        // With the focus on the button too (the note's keymap does not hear it there).
        toggleOf(container)!.focus()
        await sidePanelKey()
        await waitFor(() => shown(rail), 2000)
        // Another key chosen: the old one does nothing, the new one does, and the title says it.
        await settings.set('keys.sidePanel', 'Mod-Alt-j')
        await waitFor(() => /J\)$/.test(toggleOf(container)!.title), 2000)
        editor.commands.focus()
        await sidePanelKey()
        await frames(3)
        expect(shown(rail)).toBe(true)
        await userEvent.keyboard(mod('{Alt>}j{/Alt}'))
        await waitFor(() => !shown(rail), 2000)
        // The command's older name still turns it.
        expect(editor.commands.toggleRail()).toBe(true)
        await waitFor(() => shown(rail), 2000)
    })

    it('comes back for a panel asked for while hidden, and opens the files when it would show nothing', async () => {
        const { editor, container } = await single()
        await waitFor(() => !!toggleOf(container), 5000)
        const rail = container.querySelector('.ezco-mde-rail') as HTMLElement
        const settings = settingsOf(editor)!
        await userEvent.click(toggleOf(container)!)
        await waitFor(() => !shown(rail), 2000)
        // ⌘⇧E: the files, and the panel with them.
        editor.commands.toggleFileTree()
        await waitFor(() => shown(rail) && !(container.querySelector('.ezco-mde-files') as HTMLElement).hidden, 2000)
        await waitFor(() => settings.writing === 0 && settings.get('layout.sidePanel') === true, 3000)
        expect(toggleOf(container)!.getAttribute('aria-pressed')).toBe('true')

        // A note with no headings and the files closed: the panel shown has
        // nothing in it, so showing it opens the files.
        const bare = await single({ note: 'No headings here.\n' })
        await waitFor(() => !!toggleOf(bare.container), 5000)
        const bareRail = bare.container.querySelector('.ezco-mde-rail') as HTMLElement
        await userEvent.click(toggleOf(bare.container)!)
        await waitFor(() => bareRail.classList.contains('is-collapsed'), 2000)
        await userEvent.click(toggleOf(bare.container)!)
        await waitFor(() => shown(bareRail) && !(bare.container.querySelector('.ezco-mde-files') as HTMLElement).hidden, 3000)
    })

    it('stands where a host says its chrome starts (`toolbar.start.mount`), not beside a field the host has centred', async () => {
        const vault = await Vault.open(memoryVfs({ 'Review.md': NOTE }), { watch: false })
        const bar = document.createElement('div')
        bar.style.cssText = 'display: flex; align-items: center; width: 1000px; height: 40px;'
        const start = document.createElement('div')
        const field = document.createElement('div')
        field.style.cssText = 'margin: 0 auto; width: 360px;'
        bar.append(start, field)
        const container = document.createElement('div')
        container.style.cssText = 'width: 1000px; height: 500px; overflow-y: auto;'
        document.body.append(bar, container)
        const editor = createEditor({
            element: container,
            fs: { fs: vault.fs, filepath: 'Review.md', autoSave: false },
            search: vault.search,
            files: vault.files,
            sidebar: {},
            fileTree: {},
            toolbar: { mount: () => field, start: { mount: () => start }, autoHide: false },
        })
        created.push({ editor, container, vault })
        try {
            await waitFor(() => !!toggleOf(bar), 5000)
            const toggle = toggleOf(bar)!
            expect(start.contains(toggle)).toBe(true)
            // At the bar's start, well clear of the centred field.
            expect(box(toggle).x - box(bar).x).toBeLessThan(8)
            expect(box(field).x - box(toggle).right).toBeGreaterThan(200)
            const rail = container.querySelector('.ezco-mde-rail') as HTMLElement
            await userEvent.click(toggle)
            await waitFor(() => !shown(rail), 2000)
        } finally {
            bar.remove()
        }
    })

    it('has no button in an editor without side panels', async () => {
        const { container } = await single({ panels: false })
        await frames(6)
        expect(toggleOf(container)).toBeNull()
        expect(container.querySelector('.ezco-mde-rail')).toBeNull()
    })
})

// ==============================================================================
// In a workspace: the start of each pane's bar; a drawer in a narrow pane
// ==============================================================================

let workspaces: { workspace: Workspace; element: HTMLElement; vault: Vault }[] = []
afterEach(() => {
    for (const { workspace, element, vault } of workspaces.splice(0)) {
        workspace.destroy()
        element.remove()
        vault.close()
    }
})

async function workspaceOf(width: number) {
    const vault = await Vault.open(memoryVfs({ 'a.md': NOTE, 'b.md': '# B\n\n## Second\n\nThe second note.\n' }), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '600px' })
    document.body.appendChild(element)
    const workspace = createWorkspace({
        element,
        open: 'a.md',
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, links: { resolver: vault.links, index: vault.links }, search: vault.search, files: vault.files, sidebar: {}, fileTree: {} }),
    })
    workspaces.push({ workspace, element, vault })
    const pane = workspace.panes()[0]
    await waitFor(() => pane.editor.getText().includes('text'), 5000)
    await waitFor(() => !!toggleOf(element), 5000)
    return { workspace, element, pane }
}

const railOf = (editor: MarkdownEditor) => (editor.view.dom.closest('.ezco-mde-pane-body') as HTMLElement).querySelector('.ezco-mde-rail') as HTMLElement

describe('The side panel in a workspace', () => {
    it('has its button at the start of the pane’s bar, before the first tab, and one wish for every tab', async () => {
        const { element, pane } = await workspaceOf(1200)
        const first = pane.editor
        pane.tabs.open('b.md', { newTab: true })
        await waitFor(() => pane.editor !== first && pane.editor.getText().includes('second note'), 5000)
        const second = pane.editor
        await waitFor(() => !!toggleOf(element) && !!railOf(second)?.querySelector('.ezco-mde-sidebar a'), 5000)
        const head = element.querySelector('.ezco-mde-pane-head') as HTMLElement
        const toggle = toggleOf(element)!
        const at = box(toggle)
        // Inside the bar, left of every tab and of the field.
        const bar = box(head)
        expect(at.x).toBeGreaterThanOrEqual(bar.x)
        expect(at.y).toBeGreaterThanOrEqual(bar.y)
        expect(at.bottom).toBeLessThanOrEqual(bar.bottom)
        const tabs = [...head.querySelectorAll<HTMLElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-tab:not(.cm-toolbar-tab-add), .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input-container')]
        expect(tabs.length).toBe(2)
        for (const tab of tabs) expect(at.right).toBeLessThanOrEqual(box(tab).x)

        // Hidden from the tab shown: the other tab's editor follows.
        await userEvent.click(toggle)
        await waitFor(() => !shown(railOf(second)), 2000)
        // At once (told directly, not a moment later by the files: two
        // panes side by side fold together), and then the files agree.
        expect(railOf(first).classList.contains('is-collapsed')).toBe(true)
        await waitFor(() => settingsOf(first)!.get('layout.sidePanel') === false && settingsOf(second)!.get('layout.sidePanel') === false, 5000)
        await frames(4)
        expect(railOf(first).classList.contains('is-collapsed')).toBe(true)
        // The other tab shown: its own button stands exactly there, and says the same.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor === first, 2000)
        await waitFor(() => !!toggleOf(element), 2000)
        expect(box(toggleOf(element)!)).toEqual(at)
        expect(toggleOf(element)!.getAttribute('aria-pressed')).toBe('false')
        expect(shown(railOf(first))).toBe(false)
        // Shown again from here: both.
        await userEvent.click(toggleOf(element)!)
        await waitFor(() => shown(railOf(first)), 2000)
        await waitFor(() => !railOf(second).classList.contains('is-collapsed'), 5000)
    })

    it('takes its key with the focus on nothing, as the workspace’s other keys are taken (found by the final pass)', async () => {
        const { element, pane } = await workspaceOf(1200)
        const rail = railOf(pane.editor)
        expect(shown(rail)).toBe(true)
        // The focus on nothing: a press on the button takes none, and after
        // Escape or a click on a pane's blank part it is the page's.
        ;(document.activeElement as HTMLElement | null)?.blur()
        expect(document.activeElement).toBe(document.body)
        await sidePanelKey()
        await waitFor(() => !shown(rail), 2000)
        expect(toggleOf(element)!.getAttribute('aria-pressed')).toBe('false')
        await sidePanelKey()
        await waitFor(() => shown(rail), 2000)
        // And from the note it is still one turn a press, not two (the
        // workspace takes the key before the note's own keymap hears it).
        pane.editor.commands.focus()
        await waitFor(() => pane.editor.view.hasFocus(), 2000)
        await sidePanelKey()
        await waitFor(() => !shown(rail), 2000)
        await frames(4)
        expect(shown(rail)).toBe(false)
        await sidePanelKey()
        await waitFor(() => shown(rail), 2000)
    })

    it('leaves Escape to what is open in the note under an open drawer: the slash menu first, then the drawer (host review m118, 8)', async () => {
        const { element, pane } = await workspaceOf(700)
        const editor = pane.editor
        const rail = railOf(editor)
        // Opened by the key from the note: the focus stays in the note.
        editor.commands.focus('end')
        await waitFor(() => editor.view.hasFocus(), 2000)
        await sidePanelKey()
        await waitFor(() => shown(rail) && rail.classList.contains('is-peek'), 2000)
        expect(editor.view.hasFocus()).toBe(true)
        // A slash menu opened in the note: Escape is the menu's.
        await userEvent.keyboard('{Enter}/')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu'), 3000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !document.querySelector('.ezco-mde-slash-menu'), 3000)
        expect(rail.classList.contains('is-peek')).toBe(true)
        // Nothing else open: Escape from the note closes the drawer.
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !shown(rail), 2000)
        expect(toggleOf(element)!.getAttribute('aria-pressed')).toBe('false')
    })

    for (const width of [700, 480]) {
        it(`opens over the note as a drawer in a ${width}px pane, and keeps the wish as it was`, async () => {
            const { element, pane } = await workspaceOf(width)
            const editor = pane.editor
            const rail = railOf(editor)
            const toggle = toggleOf(element)!
            const settings = settingsOf(editor)!
            await settings.ready
            // At rest: no panel, and the button in view saying so.
            expect(shown(rail)).toBe(false)
            expect(toggle.getAttribute('aria-pressed')).toBe('false')
            const at = box(toggle)
            expect(at.x).toBeGreaterThanOrEqual(0)
            expect(at.right).toBeLessThanOrEqual(window.innerWidth)
            const body = editor.view.dom.closest('.ezco-mde-pane-body') as HTMLElement
            const note = box(editor.view.dom)

            await userEvent.click(toggle)
            await waitFor(() => shown(rail) && rail.classList.contains('is-peek'), 2000)
            await waitFor(() => rail.getAnimations().every((a) => a.playState !== 'running'), 2000)
            expect(toggle.getAttribute('aria-pressed')).toBe('true')
            // Inside the pane, over the note, which has neither moved nor narrowed.
            const drawer = box(rail)
            const paneBox = box(body)
            expect(drawer.x).toBe(paneBox.x)
            expect(drawer.right).toBeLessThanOrEqual(paneBox.right - 56)
            expect(drawer.width).toBeGreaterThan(150)
            expect(box(editor.view.dom)).toEqual(note)
            expect(rail.contains(document.elementFromPoint(drawer.x + 20, drawer.y + 20))).toBe(true)
            // The wish (for a pane with room) is untouched.
            expect(settings.get('layout.sidePanel')).toBe(true)
            expect(settings.chosen('layout.sidePanel')).toBeUndefined()

            // Escape closes it; the focus stays where it was (a press on
            // the button takes none from the note).
            const before = document.activeElement
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !shown(rail), 2000)
            expect(document.activeElement).toBe(before)
            expect(toggle.getAttribute('aria-pressed')).toBe('false')
            // Opened from the keyboard, the focus on the button: Escape
            // closes it and the focus is still the button's.
            toggle.focus()
            await userEvent.keyboard('{Enter}')
            await waitFor(() => shown(rail), 2000)
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !shown(rail), 2000)
            expect(document.activeElement).toBe(toggle)

            // Open again: a press on the note closes it.
            await userEvent.click(toggle)
            await waitFor(() => shown(rail), 2000)
            await waitFor(() => rail.getAnimations().every((a) => a.playState !== 'running'), 2000)
            const free = box(body)
            await userEvent.click(body, { position: { x: free.width - 20, y: 200 } })
            await waitFor(() => !shown(rail), 2000)
            expect(settings.chosen('layout.sidePanel')).toBeUndefined()

            // Open again: choosing a section closes it (it was opened to go somewhere).
            await userEvent.click(toggle)
            await waitFor(() => shown(rail), 2000)
            await waitFor(() => rail.getAnimations().every((a) => a.playState !== 'running'), 2000)
            await userEvent.click(rail.querySelector('.ezco-mde-sidebar a') as HTMLElement)
            await waitFor(() => !shown(rail), 2000)
        })
    }
})
