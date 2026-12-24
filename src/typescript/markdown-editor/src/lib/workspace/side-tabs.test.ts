// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { commands, userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, type Workspace, type WorkspacePane } from './index'
import { settingsOf } from '../editor/settings'
import { setTabsPlacement, tabsPlacement } from '../editor/ui/tabs-placement'
import { openToolbarField } from '../editor/extensions/toolbar'
import { keyFor, keyLabel } from '../editor/keys'
import { frames, mod, waitFor } from '../../test/utils'

declare module 'vitest/browser' {
    interface BrowserCommands {
        /** vitest.config.ts: a press carried through `points` and left held. */
        pointerHold(points: [number, number][]): Promise<void>
        pointerRelease(): Promise<void>
    }
}

/**
 * A pane's tabs as a list in its side panel (`layout.tabs: side`, mission
 * 10 item 4; side-tabs.ts): measured in Chromium and driven as a person
 * would, by clicks, a pointer's drag and keys.
 */

const LONG = 'quarterly-planning-review-notes-for-the-whole-editor-team-26.md'
const NOTE = (name: string) => `# ${name}\n\n## One\n\ntext of ${name}\n\n## Two\n\nmore\n`
const FILES: Record<string, string> = {
    'a.md': NOTE('A'),
    'b.md': NOTE('B'),
    'c.md': NOTE('C'),
    'work/notes.md': NOTE('Work'),
    'home/notes.md': NOTE('Home'),
    [LONG]: NOTE('Long'),
    'code.ts': 'export const text = "text of code"\n',
    // No heading: no outline, so its rail draws nothing of its own.
    'plain.md': 'text of plain, a note without a heading\n',
    'sections.md': `# Sections\n\ntext of sections\n\n${Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\n${'A paragraph of the part. '.repeat(12)}\n`).join('\n')}`,
    ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`many/n${String(i + 1).padStart(2, '0')}.md`, NOTE(`N${i + 1}`)])),
}

let made: { workspace: Workspace; element: HTMLElement; vault: Vault }[] = []
afterEach(async () => {
    for (const { workspace, element, vault } of made.splice(0)) {
        // A choice written in one test is the next one's too (the settings'
        // files are localStorage's): taken back, not set to the default.
        for (const editor of workspace.panes().flatMap((pane) => pane.editors())) {
            const settings = settingsOf(editor)
            if (!settings) continue
            await settings.unset('layout.tabs').catch(() => {})
            await settings.unset('layout.sidePanel').catch(() => {})
            await settings.unset('files.autosave').catch(() => {})
            break
        }
        workspace.destroy()
        element.remove()
        vault.close()
    }
})

async function open(options: { width?: number; height?: number; tabs?: string[]; side?: boolean; host?: 'side'; made?: (element: HTMLElement) => void; vault?: Vault; outline?: boolean } = {}) {
    const vault = options.vault ?? (await Vault.open(memoryVfs(FILES), { watch: false }))
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${options.width ?? 1200}px`, height: `${options.height ?? 600}px` })
    document.body.appendChild(element)
    options.made?.(element)
    const workspace = createWorkspace({
        element,
        open: 'a.md',
        tabsPlacement: options.host,
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, links: { resolver: vault.links, index: vault.links }, search: vault.search, files: vault.files, ...(options.outline === false ? {} : { sidebar: {} }), fileTree: {} }),
    })
    made.push({ workspace, element, vault })
    const pane = workspace.panes()[0]
    await waitFor(() => pane.editor.getText().includes('text of A'), 5000)
    await waitFor(() => !!bar(pane)?.querySelector('.cm-toolbar-input'), 5000)
    await settingsOf(pane.editor)!.ready
    for (const path of options.tabs ?? ['b.md', 'c.md']) await openTab(workspace, pane, path)
    if (options.side !== false) await toSide(pane)
    return { workspace, element, vault, pane }
}

/** `path` in a new tab of `pane`, shown and loaded. */
async function openTab(workspace: Workspace, pane: WorkspacePane, path: string) {
    workspace.open(path, { newTab: true, pane })
    // (A file shown as code is in its code view, not in the note.)
    await waitFor(() => pane.tabs.active()?.path === path && (pane.editor.getText().includes('text of') || !!body(pane)?.querySelector('.cm-content')?.textContent?.includes('text of')), 5000)
}

/** The setting written as the menu's row and the page's control write it. */
async function toSide(pane: WorkspacePane) {
    expect(setTabsPlacement(pane.editor, 'side')).toBe(true)
    // (In a pane with room the list is drawn; in a narrow one it waits in
    // the rail for the drawer.)
    const narrow = pane.element.getBoundingClientRect().width < 720
    await waitFor(() => rows(pane).length === pane.tabs.tabs().length && (narrow || !!section(pane)?.getClientRects().length), 5000)
}

/** A pane's shown tab's bar and body (a pane keeps one of each per tab). */
const bar = (pane: WorkspacePane) => pane.element.querySelector<HTMLElement>('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])')
const body = (pane: WorkspacePane) => pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-body:not([hidden])')!
const rail = (pane: WorkspacePane) => body(pane).querySelector<HTMLElement>('.ezco-mde-rail')!
const section = (pane: WorkspacePane) => body(pane).querySelector<HTMLElement>('.ezco-mde-rail > .ezco-mde-side-tabs')
const list = (pane: WorkspacePane) => section(pane)!.querySelector<HTMLElement>('[role="tablist"]')!
const rows = (pane: WorkspacePane) => [...(section(pane)?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
const names = (pane: WorkspacePane) => rows(pane).map((row) => row.querySelector('.ezco-mde-side-tabs-name')!.textContent)
const paths = (pane: WorkspacePane) => pane.tabs.tabs().map((tab) => tab.path)
const newRow = (pane: WorkspacePane) => section(pane)!.querySelector<HTMLElement>('.ezco-mde-side-tabs-new')!
const drawn = (element: Element | null | undefined) => !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'
/** The strip's tabs drawn in the pane's bar, and its "+". */
const stripTabs = (pane: WorkspacePane) => [...bar(pane)!.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')].filter(drawn)
const stripAdd = (pane: WorkspacePane) => [...bar(pane)!.querySelectorAll<HTMLElement>('.cm-toolbar-tab-add')].filter(drawn)
const middle = (element: Element): [number, number] => {
    const r = element.getBoundingClientRect()
    return [r.left + r.width / 2, r.top + r.height / 2]
}

/** The bar's search pill (mission 11, A2) and the toolbar's field it rests. */
const pill = (pane: WorkspacePane) => bar(pane)!.querySelector<HTMLElement>('.ezco-mde-bar-search')
const field = (pane: WorkspacePane) => bar(pane)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!
/** Whether a person sees `element`: laid out, and neither it nor a box
 *  it stands in hidden, wholly transparent or clipped to nothing. */
const shown = (element: Element | null | undefined): boolean => {
    if (!element || !element.getClientRects().length) return false
    for (let el: Element | null = element; el; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.opacity === '0' || style.clipPath === 'inset(50%)') return false
    }
    return true
}
/** What `element` itself says to a reader: its own text, a field's value
 *  and placeholder, its label and its title. */
const says = (element: Element) => {
    const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join('')
    const typed = element instanceof HTMLInputElement ? `${element.value} ${element.placeholder}` : ''
    return `${own} ${typed} ${element.getAttribute('aria-label') ?? ''} ${element.getAttribute('title') ?? ''}`
}
/** The parts of the pane's head a person sees. */
const seenInHead = (pane: WorkspacePane) => [...pane.element.querySelectorAll<HTMLElement>(':scope > .ezco-mde-pane-head *')].filter(shown)
const box = (element: Element) => {
    const r = element.getBoundingClientRect()
    return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100)
}

describe('Tabs in the side panel: the list', () => {
    it('with `side` the bar keeps the field alone and the panel lists every tab, 28px a row, the shown one selected', async () => {
        // (Wide enough that the row has room to spare: the note is centred
        // in it, and the panel is not.)
        const { pane } = await open({ side: false, width: 1600 })
        // The default: the strip, and no list.
        expect(stripTabs(pane).length).toBe(2)
        expect(stripAdd(pane).length).toBe(1)
        expect(section(pane)).toBeNull()
        expect(tabsPlacement(pane.editor)).toBe('top')
        const noteBefore = pane.editor.view.dom.getBoundingClientRect().left
        // (With the tabs in the bar the panel is centred with the note.)
        expect(rail(pane).getBoundingClientRect().left).toBeGreaterThan(pane.element.getBoundingClientRect().left + 20)

        await toSide(pane)
        expect(tabsPlacement(pane.editor)).toBe('side')
        await waitFor(() => stripTabs(pane).length === 0, 3000)
        expect(stripAdd(pane).length).toBe(0)
        // (What the bar then holds is "the bar" below: mission 11, A2.)
        expect(drawn(bar(pane)!.querySelector('.ezco-mde-side-toggle'))).toBe(true)

        // The list: first in the rail, one row a tab in the model's order.
        expect(rail(pane).firstElementChild).toBe(section(pane))
        expect(list(pane).getAttribute('aria-orientation')).toBe('vertical')
        expect(list(pane).getAttribute('aria-label')).toBe('Tabs')
        expect(names(pane)).toEqual(['a.md', 'b.md', 'c.md'])
        for (const row of rows(pane)) expect(row.getBoundingClientRect().height).toBe(28)
        expect(rows(pane).map((row) => row.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true'])
        // No heading (the owner's rule), and the rows in the chrome's face.
        expect(section(pane)!.querySelector('h1, h2, h3, h4, [role="heading"]')).toBeNull()
        expect(getComputedStyle(rows(pane)[0]).fontSize).toBe('13px')
        // Inside the rail's width, each row's parts on one line.
        const r = rail(pane).getBoundingClientRect()
        for (const row of rows(pane)) {
            const box = row.getBoundingClientRect()
            expect(box.left).toBeGreaterThanOrEqual(r.left)
            expect(box.right).toBeLessThanOrEqual(r.right + 0.5)
        }
        // The panel stands at the pane's start edge, under its button; the
        // note has not moved.
        expect(r.left).toBe(pane.element.getBoundingClientRect().left)
        expect(pane.editor.view.dom.getBoundingClientRect().left).toBe(noteBefore)
        const toggle = bar(pane)!.querySelector<HTMLElement>('.ezco-mde-side-toggle')!.getBoundingClientRect()
        expect(toggle.right).toBeLessThanOrEqual(r.right)
        // The outline is under it, a hairline between.
        const outline = rail(pane).querySelector<HTMLElement>('.ezco-mde-sidebar')!
        expect(outline.getBoundingClientRect().top).toBeGreaterThanOrEqual(section(pane)!.getBoundingClientRect().bottom - 0.5)
        // (The hairline is the section's last item, inset as the rows.)
        const rule = getComputedStyle(section(pane)!, '::after')
        expect([rule.content, rule.height]).toEqual(['""', '1px'])
    })

    it('one tab, the pane’s first: the bar is the single editor’s field, no × and no "+"', async () => {
        const { pane } = await open({ tabs: [] })
        expect(names(pane)).toEqual(['a.md'])
        await waitFor(() => stripAdd(pane).length === 0, 3000)
        expect(stripTabs(pane).length).toBe(0)
        expect(drawn(bar(pane)!.querySelector('.cm-toolbar-tab-close'))).toBe(false)
        expect(bar(pane)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!.value).toBe('a.md')
        // Another tab opened and the first shown again: its bar still.
        await userEvent.click(newRow(pane))
        await waitFor(() => rows(pane).length === 2, 3000)
        await userEvent.click(rows(pane)[0])
        await waitFor(() => pane.tabs.active()?.path === 'a.md' && bar(pane)!.querySelector<HTMLInputElement>('.cm-toolbar-input')?.value === 'a.md', 3000)
        expect(stripTabs(pane).length).toBe(0)
        expect(stripAdd(pane).length).toBe(0)
    })

    it('a click shows a tab, the row pressed standing where it stood; the focus goes to its note', async () => {
        const { pane } = await open()
        const row = rows(pane)[0]
        const before = row.getBoundingClientRect()
        await userEvent.click(row)
        await waitFor(() => pane.tabs.active()?.path === 'a.md' && pane.editor.getText().includes('text of A'), 3000)
        await waitFor(() => rows(pane)[0]?.getAttribute('aria-selected') === 'true', 3000)
        // The same element, in the shown tab's rail, at the same place.
        expect(rows(pane)[0]).toBe(row)
        const after = row.getBoundingClientRect()
        expect([after.left, after.top, after.width, after.height]).toEqual([before.left, before.top, before.width, before.height])
        expect(rows(pane).map((r) => r.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
        await waitFor(() => pane.editor.view.hasFocus(), 3000)
        // The bar's field names the tab shown.
        expect(bar(pane)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!.value).toBe('a.md')
    })

    it('a note’s tab and a code file’s: the list stands in one place', async () => {
        const { pane } = await open({ tabs: ['code.ts'], width: 1600 })
        expect(names(pane)).toEqual(['a.md', 'code.ts'])
        const code = section(pane)!.getBoundingClientRect()
        expect(code.left).toBe(pane.element.getBoundingClientRect().left)
        const row = rows(pane)[0]
        const before = row.getBoundingClientRect()
        await userEvent.click(row)
        await waitFor(() => pane.tabs.active()?.path === 'a.md' && row.getAttribute('aria-selected') === 'true', 3000)
        const after = row.getBoundingClientRect()
        expect([after.left, after.top, after.width]).toEqual([before.left, before.top, before.width])
        expect(section(pane)!.getBoundingClientRect().left).toBe(code.left)
    })

    it('a tab not shown keeps its note where it will stand when shown, with an outline or without', async () => {
        const { pane } = await open({ tabs: ['plain.md'], width: 1600 })
        const hosts = () => [...pane.element.querySelectorAll<HTMLElement>(':scope > .ezco-mde-pane-body .ezco-mde-body-host')]
        expect(hosts().length).toBe(2)
        const shownLeft = () => body(pane).querySelector<HTMLElement>('.ezco-mde-body-host')!.getBoundingClientRect().left
        const plain = shownLeft()
        // Both bodies are laid out (the one not shown is only hidden):
        // their notes' columns start at one place.
        expect(hosts().map((host) => host.getBoundingClientRect().left)).toEqual([plain, plain])
        await userEvent.click(rows(pane)[0])
        await waitFor(() => pane.tabs.active()?.path === 'a.md' && pane.editor.getText().includes('text of A'), 3000)
        expect(shownLeft()).toBe(plain)
        expect(hosts().map((host) => host.getBoundingClientRect().left)).toEqual([plain, plain])
    })

    it('a host with the file tree alone (no outline): the list makes the panel, and a tab not shown still keeps its note’s place', async () => {
        // (Its rails hold only the closed tree: nothing is drawn in one
        // until the list is moved into it.)
        const { pane } = await open({ tabs: ['b.md'], width: 1600, outline: false })
        expect(names(pane)).toEqual(['a.md', 'b.md'])
        expect(drawn(section(pane))).toBe(true)
        expect(stripTabs(pane).length).toBe(0)
        const hosts = () => [...pane.element.querySelectorAll<HTMLElement>(':scope > .ezco-mde-pane-body .ezco-mde-body-host')].map((host) => host.getBoundingClientRect().left)
        const [first, second] = hosts()
        expect(first).toBe(second)
        // The note is centred as with the tabs in the bar, not pushed
        // against the panel.
        expect(first).toBeGreaterThan(section(pane)!.getBoundingClientRect().right + 60)
        await userEvent.click(rows(pane)[0])
        await waitFor(() => pane.tabs.active()?.path === 'a.md' && rows(pane)[0].getAttribute('aria-selected') === 'true', 3000)
        expect(hosts()).toEqual([first, first])
    })

    it('the outline’s lit entry is kept clear of the list pinned over it', async () => {
        const { pane } = await open({ tabs: ['sections.md'], height: 420 })
        const scroller = body(pane)
        const lit = () => rail(pane).querySelector<HTMLElement>('.ezco-mde-sidebar-link.is-active')
        const partTop = (n: number) => [...scroller.querySelectorAll('h2')][n - 1].getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
        // Read to the end, then back up to an earlier part: the outline
        // scrolls its lit entry back into view from above.
        scroller.scrollTop = scroller.scrollHeight
        await waitFor(() => lit()?.textContent === 'Part 40', 5000)
        // (The rail's own smooth scroll to its end over first: a jump of
        // the note in the middle of it leaves the rail where that scroll
        // was going, with or without the list. SESSION.md.)
        await waitFor(() => rail(pane).scrollTop >= rail(pane).scrollHeight - rail(pane).clientHeight - 2, 5000)
        scroller.scrollTop = partTop(12) + 4
        await waitFor(() => lit()?.textContent === 'Part 12', 5000)
        const pinned = () => section(pane)!.getBoundingClientRect().bottom
        await waitFor(() => lit()!.getBoundingClientRect().top >= pinned() - 0.5 && lit()!.getBoundingClientRect().bottom <= rail(pane).getBoundingClientRect().bottom + 0.5, 5000)
        // And it stays there once the scroll has come to rest.
        await frames(20)
        expect(lit()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(pinned() - 0.5)
        // The list itself has not moved: pinned at the panel's top.
        expect(section(pane)!.getBoundingClientRect().top).toBe(rail(pane).getBoundingClientRect().top)
    })

    it('× closes a tab, a middle click too; "New tab" opens one', async () => {
        const { pane } = await open()
        // The shown row's × is drawn at rest; another row's on hover.
        const shown = rows(pane)[2]
        expect(drawn(shown.querySelector('.ezco-mde-side-tabs-close'))).toBe(true)
        const other = rows(pane)[1]
        expect(drawn(other.querySelector('.ezco-mde-side-tabs-close'))).toBe(false)
        await userEvent.hover(other)
        await waitFor(() => drawn(other.querySelector('.ezco-mde-side-tabs-close')), 2000)
        await userEvent.click(other.querySelector('.ezco-mde-side-tabs-close')!)
        await waitFor(() => paths(pane).join() === 'a.md,c.md', 3000)
        expect(names(pane)).toEqual(['a.md', 'c.md'])
        // Closing a tab that was not shown shows no other.
        expect(pane.tabs.active()?.path).toBe('c.md')

        rows(pane)[0].dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
        await waitFor(() => paths(pane).join() === 'c.md', 3000)

        expect(newRow(pane).textContent).toBe('New tab')
        expect(newRow(pane).title).toMatch(/^New tab \(.+\)$/)
        await userEvent.click(newRow(pane))
        await waitFor(() => paths(pane).length === 2 && paths(pane)[1] === null, 3000)
        await waitFor(() => rows(pane).length === 2 && rows(pane)[1].getAttribute('aria-selected') === 'true', 3000)
        // (An empty tab is "Untitled" in the list: "New tab" is the row
        // under it.)
        expect(names(pane)[1]).toBe('Untitled')
        // An empty tab asks what to open: its field, in the bar, and the
        // list it opens hangs beside the tabs, not over them.
        await waitFor(() => document.activeElement === bar(pane)!.querySelector('.cm-toolbar-input'), 3000)
        const dropdown = () => bar(pane)!.querySelector<HTMLElement>('.cm-search-results')
        await waitFor(() => drawn(dropdown()), 3000)
        expect(dropdown()!.getBoundingClientRect().left).toBeGreaterThanOrEqual(section(pane)!.getBoundingClientRect().right)
    })

    it('the dirty dot shows on an edited tab and gives way to × on hover', async () => {
        const { pane } = await open()
        await settingsOf(pane.editor)!.set('files.autosave', false)
        pane.editor.commands.focus('end')
        await userEvent.keyboard(' edited')
        await waitFor(() => pane.tabs.active()?.dirty === true, 3000)
        const row = rows(pane)[2]
        const dot = row.querySelector<HTMLElement>('.ezco-mde-side-tabs-dot')!
        const close = row.querySelector<HTMLElement>('.ezco-mde-side-tabs-close')!
        // The pointer elsewhere: the dot, in the slot at the row's end.
        await userEvent.hover(rows(pane)[0])
        await waitFor(() => drawn(dot) && !drawn(close), 2000)
        const slot = dot.parentElement!.getBoundingClientRect()
        expect([slot.width, slot.height]).toEqual([16, 16])
        expect(row.getBoundingClientRect().right - slot.right).toBeLessThanOrEqual(12)
        await userEvent.hover(row)
        await waitFor(() => !drawn(dot) && drawn(close), 2000)
        // The × stands where the dot stood.
        const c = close.getBoundingClientRect()
        expect(Math.abs(c.left + c.width / 2 - (slot.left + 8))).toBeLessThanOrEqual(0.5)
        expect(Math.abs(c.top + c.height / 2 - (slot.top + 8))).toBeLessThanOrEqual(0.5)
        // A clean tab has no dot at all.
        expect(drawn(rows(pane)[0].querySelector('.ezco-mde-side-tabs-dot'))).toBe(false)
    })

    it('a long name is cut with an ellipsis, its path in the title; two tabs of one name show their folders', async () => {
        const { pane } = await open({ tabs: [LONG, 'work/notes.md', 'home/notes.md'] })
        const [, long, work, home] = rows(pane)
        const name = long.querySelector<HTMLElement>('.ezco-mde-side-tabs-name')!
        expect(name.textContent).toBe(LONG)
        expect(name.scrollWidth).toBeGreaterThan(name.clientWidth)
        expect(getComputedStyle(name).textOverflow).toBe('ellipsis')
        expect(long.title).toBe(LONG)
        expect(long.getBoundingClientRect().height).toBe(28)
        expect(long.getBoundingClientRect().right).toBeLessThanOrEqual(rail(pane).getBoundingClientRect().right + 0.5)

        expect(work.querySelector('.ezco-mde-side-tabs-name')!.textContent).toBe('notes.md')
        expect(work.querySelector('.ezco-mde-side-tabs-folder')!.textContent).toBe('work/')
        expect(home.querySelector('.ezco-mde-side-tabs-folder')!.textContent).toBe('home/')
        expect(work.title).toBe('work/notes.md')
        // A name that is the only one of its kind shows no folder.
        expect(drawn(long.querySelector('.ezco-mde-side-tabs-folder'))).toBe(false)
        // One of the two closed: the other's folder goes.
        pane.tabs.close(pane.tabs.tabs()[3].id)
        await waitFor(() => rows(pane).length === 3, 2000)
        expect(drawn(rows(pane)[2].querySelector('.ezco-mde-side-tabs-folder'))).toBe(false)
    })

    it('thirty tabs: the section is no taller than 40% of the panel and scrolls; the outline stays in view; the scroll is kept across a switch', async () => {
        const many = Array.from({ length: 29 }, (_, i) => `many/n${String(i + 1).padStart(2, '0')}.md`)
        const { pane, workspace } = await open({ tabs: [], side: false })
        // (Opened in the model alone: a tab's editor is made when shown.)
        for (const path of many) pane.tabs.open(path, { newTab: true })
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor.getText().includes('text of A'), 5000)
        await toSide(pane)
        expect(rows(pane).length).toBe(30)
        // The section's cap is of the rail's height, measured a frame later.
        await waitFor(() => !!rail(pane).style.getPropertyValue('--ezco-mde-rail-height'), 2000)

        const panel = body(pane).clientHeight
        const height = section(pane)!.getBoundingClientRect().height
        expect(height).toBeLessThanOrEqual(panel * 0.4 + 0.5)
        // At least five rows of it.
        expect(height).toBeGreaterThanOrEqual(5 * 28)
        expect(list(pane).scrollHeight).toBeGreaterThan(list(pane).clientHeight)
        // "New tab" under the list, in view whatever the scroll.
        const foot = newRow(pane).getBoundingClientRect()
        expect(foot.bottom).toBeLessThanOrEqual(section(pane)!.getBoundingClientRect().bottom)
        expect(foot.top).toBeGreaterThanOrEqual(list(pane).getBoundingClientRect().bottom - 0.5)
        // The outline's first row under the section, in the pane.
        const first = rail(pane).querySelector<HTMLElement>('.ezco-mde-sidebar-link')!.getBoundingClientRect()
        expect(first.top).toBeGreaterThanOrEqual(section(pane)!.getBoundingClientRect().bottom - 0.5)
        expect(first.bottom).toBeLessThanOrEqual(body(pane).getBoundingClientRect().bottom)

        // Scrolled, then a row pressed: the list stays where it was.
        list(pane).scrollTop = 300
        await frames(2)
        const row = rows(pane).find((r) => r.getBoundingClientRect().top > list(pane).getBoundingClientRect().top + 30)!
        const before = row.getBoundingClientRect().top
        await userEvent.click(row)
        await waitFor(() => row.getAttribute('aria-selected') === 'true' && pane.editor.getText().includes('text of'), 5000)
        await frames(2)
        expect(list(pane).scrollTop).toBe(300)
        expect(row.getBoundingClientRect().top).toBe(before)

        // Shown by key: the shown row is brought into view.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => rows(pane)[0].getAttribute('aria-selected') === 'true', 3000)
        await waitFor(() => rows(pane)[0].getBoundingClientRect().top >= list(pane).getBoundingClientRect().top - 0.5, 3000)
        workspace.cycleTab(-1, pane)
        await waitFor(() => rows(pane)[29].getAttribute('aria-selected') === 'true', 3000)
        await waitFor(() => rows(pane)[29].getBoundingClientRect().bottom <= list(pane).getBoundingClientRect().bottom + 0.5, 3000)
    })
})

describe('Tabs in the side panel: the order', () => {
    it('a row dragged below the third: the model follows, and the strip back in `top`', async () => {
        const { pane } = await open({ tabs: ['b.md', 'c.md', 'work/notes.md'] })
        const [first, , third] = rows(pane)
        const from = middle(first)
        const to = third.getBoundingClientRect()
        await commands.pointerHold([from, [from[0] + 6, from[1] + 8], [from[0] + 6, to.bottom - 4]])
        // Under way: the line where it will land, after the third row.
        const line = section(pane)!.querySelector<HTMLElement>('.ezco-mde-side-tabs-line')!
        await waitFor(() => drawn(line), 2000)
        const l = line.getBoundingClientRect()
        expect(l.height).toBe(2)
        expect(Math.abs(l.top + 1 - (to.bottom + 0.5))).toBeLessThanOrEqual(1)
        expect(first.classList.contains('is-dragging')).toBe(true)
        // Nothing moved yet.
        expect(paths(pane)).toEqual(['a.md', 'b.md', 'c.md', 'work/notes.md'])
        await commands.pointerRelease()
        await waitFor(() => paths(pane).join() === 'b.md,c.md,a.md,work/notes.md', 3000)
        expect(names(pane)).toEqual(['b.md', 'c.md', 'a.md', 'notes.md'])
        expect(drawn(line)).toBe(false)
        // The release is no click: the tab shown is the one that was.
        expect(pane.tabs.active()?.path).toBe('work/notes.md')

        expect(setTabsPlacement(pane.editor, 'top')).toBe(true)
        await waitFor(() => stripTabs(pane).length === 3, 3000)
        const strip = [...bar(pane)!.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add), .cm-toolbar-input')].map((e) => (e instanceof HTMLInputElement ? e.value : e.querySelector('.cm-toolbar-tab-label')!.textContent))
        expect(strip).toEqual(['b.md', 'c.md', 'a.md', 'work/notes.md'])
        expect(section(pane)).toBeNull()
    })

    it('Escape during a drag cancels it; a press that does not move 4px is a click', async () => {
        const { pane } = await open()
        const [first, , third] = rows(pane)
        const from = middle(first)
        await commands.pointerHold([from, [from[0], third.getBoundingClientRect().bottom - 4]])
        const line = section(pane)!.querySelector<HTMLElement>('.ezco-mde-side-tabs-line')!
        await waitFor(() => drawn(line), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !drawn(line) && !first.classList.contains('is-dragging'), 2000)
        await commands.pointerRelease()
        await frames(2)
        expect(paths(pane)).toEqual(['a.md', 'b.md', 'c.md'])
        expect(pane.tabs.active()?.path).toBe('c.md')

        await commands.pointerStroke([from, [from[0] + 2, from[1] + 2]])
        await waitFor(() => pane.tabs.active()?.path === 'a.md', 3000)
        expect(paths(pane)).toEqual(['a.md', 'b.md', 'c.md'])
    })

    it('Alt+↓ and Alt+↑ move the focused row, the focus kept on it', async () => {
        const { pane } = await open()
        rows(pane)[0].focus()
        await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
        await waitFor(() => paths(pane).join() === 'b.md,a.md,c.md', 3000)
        expect(names(pane)).toEqual(['b.md', 'a.md', 'c.md'])
        expect(document.activeElement).toBe(rows(pane)[1])
        await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
        await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
        await waitFor(() => paths(pane).join() === 'b.md,c.md,a.md', 3000)
        await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
        await waitFor(() => paths(pane).join() === 'b.md,a.md,c.md', 3000)
        expect(document.activeElement).toBe(rows(pane)[1])
        expect(document.activeElement!.querySelector('.ezco-mde-side-tabs-name')!.textContent).toBe('a.md')
    })
})

describe('Tabs in the side panel: the keys', () => {
    it('a held Delete or Backspace closes one tab, not tab after tab (host review m118, 9)', async () => {
        const { pane } = await open({ tabs: ['b.md', 'c.md', 'work/notes.md'] })
        const before = paths(pane).join()
        // The key's own repeats, as a held key sends them: nothing closes.
        for (const key of ['Delete', 'Backspace']) {
            rows(pane)[1].focus()
            for (let i = 0; i < 3; i++) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }))
            await frames(4)
            expect(paths(pane).join(), `a repeating ${key}`).toBe(before)
        }
        // The press itself closes the one tab; the repeats after it, on the
        // row that took its place, close no more.
        rows(pane)[1].focus()
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
        await waitFor(() => paths(pane).length === 3, 3000)
        await waitFor(() => document.activeElement === rows(pane)[1], 3000)
        for (let i = 0; i < 3; i++) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', repeat: true, bubbles: true, cancelable: true }))
        await frames(6)
        expect(paths(pane).length).toBe(3)
    })

    it('one Tab stop; arrows, Home and End move the focus; Enter shows; Delete closes and keeps the focus in the list', async () => {
        const { pane } = await open({ tabs: ['b.md', 'c.md', 'work/notes.md'] })
        // One stop: the shown tab's row.
        expect(rows(pane).map((row) => row.tabIndex)).toEqual([-1, -1, -1, 0])
        expect(newRow(pane).tabIndex).toBe(-1)
        rows(pane)[3].focus()
        await userEvent.keyboard('{ArrowUp}')
        expect(document.activeElement).toBe(rows(pane)[2])
        // The arrows move the focus alone.
        expect(pane.tabs.active()?.path).toBe('work/notes.md')
        await userEvent.keyboard('{Home}')
        expect(document.activeElement).toBe(rows(pane)[0])
        await userEvent.keyboard('{End}')
        expect(document.activeElement).toBe(rows(pane)[3])
        await userEvent.keyboard('{ArrowDown}')
        expect(document.activeElement).toBe(newRow(pane))
        await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}')
        expect(document.activeElement).toBe(rows(pane)[1])

        await userEvent.keyboard('{Enter}')
        await waitFor(() => pane.tabs.active()?.path === 'b.md', 3000)
        await waitFor(() => pane.editor.view.hasFocus(), 3000)

        // Delete on a row that is not shown: gone, the focus on the row
        // that took its place.
        rows(pane)[2].focus()
        await userEvent.keyboard('{Delete}')
        await waitFor(() => paths(pane).join() === 'a.md,b.md,work/notes.md', 3000)
        await waitFor(() => document.activeElement === rows(pane)[2], 3000)
        expect(pane.tabs.active()?.path).toBe('b.md')
        // Backspace on the shown one: the next is shown, the focus still
        // in the list, on the row in its place.
        rows(pane)[1].focus()
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => paths(pane).join() === 'a.md,work/notes.md', 3000)
        await waitFor(() => pane.tabs.active()?.path === 'work/notes.md', 3000)
        await waitFor(() => document.activeElement === rows(pane)[1], 3000)
        await frames(4)
        expect(document.activeElement).toBe(rows(pane)[1])
        // Space shows too.
        rows(pane)[0].focus()
        await userEvent.keyboard(' ')
        await waitFor(() => pane.tabs.active()?.path === 'a.md', 3000)
    })

    it('the tab keys work as ever, from the list too', async () => {
        const { pane } = await open()
        pane.editor.commands.focus()
        const count = paths(pane).length
        await userEvent.keyboard(mod('{Alt>}n{/Alt}'))
        await waitFor(() => paths(pane).length === count + 1, 3000)
        await waitFor(() => rows(pane).length === count + 1 && rows(pane)[count].getAttribute('aria-selected') === 'true', 3000)
        await userEvent.keyboard(mod('{Alt>}w{/Alt}'))
        await waitFor(() => paths(pane).length === count, 3000)
        await waitFor(() => rows(pane).length === count, 3000)
        // The next and the previous tab, with the focus on a row.
        const shown = () => paths(pane).indexOf(pane.tabs.active()!.path)
        await waitFor(() => shown() === count - 1, 3000)
        rows(pane)[count - 1].focus()
        await userEvent.keyboard(mod('{Alt>},{/Alt}'))
        await waitFor(() => shown() === count - 2, 3000)
        await waitFor(() => rows(pane)[count - 2].getAttribute('aria-selected') === 'true', 3000)
        await userEvent.keyboard(mod('{Alt>}.{/Alt}'))
        await waitFor(() => shown() === count - 1, 3000)
    })
})

describe('Tabs in the side panel: panes, and the panel not there', () => {
    it('a split: each pane lists its own tabs only; a narrow pane keeps its strip', async () => {
        const { workspace, pane } = await open({ width: 1600 })
        const second = workspace.split('row', pane)
        await openTab(workspace, second, 'work/notes.md')
        workspace.open('home/notes.md', { pane: second, newTab: true })
        await waitFor(() => second.tabs.active()?.path === 'home/notes.md' && rows(second).length === 3, 5000)
        // Each 800px: both have room for their panel.
        expect(names(pane)).toEqual(['a.md', 'b.md', 'c.md'])
        expect(names(second).slice(1)).toEqual(['notes.md', 'notes.md'])
        expect(section(pane)).not.toBe(section(second))
        expect(stripTabs(pane).length).toBe(0)
        expect(stripTabs(second).length).toBe(0)
        // The same name in the other pane asks no folder of this one's rows.
        expect(drawn(rows(pane)[0].querySelector('.ezco-mde-side-tabs-folder'))).toBe(false)

        // The second pane split again: it and the third are 400px, under
        // the 720px a side panel needs, so each has its strip; the first
        // keeps its list.
        const third = workspace.split('row', second)
        await waitFor(() => second.element.getBoundingClientRect().width < 720 && stripTabs(second).length === 2, 5000)
        expect(stripAdd(second).length).toBe(1)
        expect(drawn(section(second))).toBe(false)
        expect(drawn(section(pane))).toBe(true)
        expect(stripTabs(pane).length).toBe(0)
        expect(third.tabs.tabs().length).toBe(1)
    })

    it('the side panel hidden: the strip is back with every tab, and gone again when the panel is shown', async () => {
        const { pane } = await open()
        expect(stripTabs(pane).length).toBe(0)
        const toggle = bar(pane)!.querySelector<HTMLElement>('.ezco-mde-side-toggle')!
        await userEvent.click(toggle)
        await waitFor(() => stripTabs(pane).length === 2 && stripAdd(pane).length === 1, 3000)
        expect(drawn(section(pane))).toBe(false)
        // The strip as it ever was: the shown tab the field, saying its
        // name, and no search pill beside it (mission 11, A2).
        expect(shown(pill(pane))).toBe(false)
        expect(shown(field(pane))).toBe(true)
        expect(field(pane).value).toBe('c.md')
        // The wish is the reader's still.
        expect(tabsPlacement(pane.editor)).toBe('side')
        await userEvent.click(bar(pane)!.querySelector<HTMLElement>('.ezco-mde-side-toggle')!)
        await waitFor(() => stripTabs(pane).length === 0 && drawn(section(pane)), 3000)
        expect(rows(pane).length).toBe(3)
        await waitFor(() => shown(pill(pane)) && !shown(field(pane)), 3000)
    })

    it('a 700px pane: the strip stays in the bar, and the drawer lists the tabs too', async () => {
        const { pane } = await open({ width: 700 })
        expect(stripTabs(pane).length).toBe(2)
        expect(stripAdd(pane).length).toBe(1)
        expect(drawn(section(pane))).toBe(false)
        // The drawer (item 3): the list in it, the strip kept.
        await userEvent.click(bar(pane)!.querySelector<HTMLElement>('.ezco-mde-side-toggle')!)
        await waitFor(() => drawn(section(pane)) && rows(pane).length === 3, 3000)
        expect(stripTabs(pane).length).toBe(2)
        const drawer = rail(pane).getBoundingClientRect()
        for (const row of rows(pane)) expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(drawer.right)
        // A tab chosen in it: shown, and the drawer put away.
        await userEvent.click(rows(pane)[0])
        await waitFor(() => pane.tabs.active()?.path === 'a.md', 3000)
        await waitFor(() => !drawn(section(pane)), 3000)
    })
})

describe('Tabs in the side panel: the setting', () => {
    it('changed in the settings, the tabs move without a reload; every pane follows', async () => {
        const { workspace, pane } = await open({ width: 1600, side: false })
        const second = workspace.split('row', pane)
        await openTab(workspace, second, 'work/notes.md')
        const settings = settingsOf(pane.editor)!
        expect(settings.get('layout.tabs')).toBe('top')
        // Written as the settings file's edit lands: through the settings.
        await settings.set('layout.tabs', 'side')
        await waitFor(() => drawn(section(pane)) && stripTabs(pane).length === 0, 5000)
        await waitFor(() => drawn(section(second)), 5000)
        expect(tabsPlacement(second.editor)).toBe('side')
        await settings.set('layout.tabs', 'top')
        await waitFor(() => section(pane) === null && stripTabs(pane).length === 2, 5000)
        await waitFor(() => section(second) === null, 5000)
    })

    it('a host’s copy of the choice: the window opens with its tabs in the panel, never in the bar first; the host is told of a change', async () => {
        // The choice in the files, from a window before this one.
        const first = await open({ tabs: [] })
        const settings = settingsOf(first.pane.editor)!
        await waitFor(() => settings.writing === 0 && settings.get('layout.tabs') === 'side', 3000)
        first.workspace.destroy()
        first.element.remove()
        made = []

        // Every frame from the workspace's making on: the strip's tabs and
        // "+" drawn in a bar (one tab: its × and "+" are what would show).
        let strips = 0
        let frames = 0
        let watching = true
        const { pane, workspace } = await open({
            tabs: [],
            side: false,
            host: 'side',
            // (The same vault: its files hold the choice.)
            vault: first.vault,
            made: (element) => {
                const sample = () => {
                    if (!watching) return
                    frames++
                    strips += [...element.querySelectorAll('.cm-toolbar-tab, .cm-toolbar-tab-close')].filter(drawn).length
                    requestAnimationFrame(sample)
                }
                requestAnimationFrame(sample)
            },
        })
        await waitFor(() => drawn(section(pane)) && rows(pane).length === 1, 5000)
        await waitFor(() => settingsOf(pane.editor)!.get('layout.tabs') === 'side', 5000)
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        watching = false
        expect(frames).toBeGreaterThan(3)
        expect(strips).toBe(0)
        expect(workspace.tabsPlacement()).toBe('side')

        const said: string[] = []
        workspace.subscribe((event) => {
            if (event.type === 'tabs') said.push(event.placement)
        })
        workspace.setTabsPlacement('top')
        workspace.setTabsPlacement('top')
        workspace.setTabsPlacement('side')
        expect(said).toEqual(['top', 'side'])
    })

    it('the palette’s command writes it, and names the other place after', async () => {
        const { pane } = await open({ side: false })
        const run = async (title: string) => {
            openToolbarField(pane.editor)
            const input = bar(pane)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!
            await waitFor(() => document.activeElement === input, 3000)
            await userEvent.keyboard(`>${title}`)
            const label = () => [...bar(pane)!.querySelectorAll<HTMLElement>('.cm-search-result-label')].find((l) => l.textContent === title)
            await waitFor(() => !!label(), 3000)
            await userEvent.click(label()!)
        }
        await run('Show tabs in side panel')
        await waitFor(() => drawn(section(pane)) && stripTabs(pane).length === 0, 5000)
        const settings = settingsOf(pane.editor)!
        await waitFor(() => settings.get('layout.tabs') === 'side', 3000)
        await run('Show tabs in top bar')
        await waitFor(() => section(pane) === null && stripTabs(pane).length === 2, 5000)
        await waitFor(() => settings.get('layout.tabs') === 'top', 3000)
    })
})

// ==============================================================================
// The fix round (a fresh reader's findings on the shots, and the operator's)
// ==============================================================================

/** A computed colour as [r, g, b, a], channels 0 to 1. */
const rgba = (colour: string): [number, number, number, number] => {
    const n = (colour.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)
    if (colour.startsWith('color(')) return [n[0], n[1], n[2], n[3] ?? 1]
    return [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1]
}
/** `top` painted over `under` (an opaque colour). */
const over = (top: string, under: [number, number, number]): [number, number, number] => {
    const [r, g, b, a] = rgba(top)
    return [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)]
}
/** WCAG's contrast ratio of two opaque colours. */
const ratio = (a: [number, number, number], b: [number, number, number]) => {
    const lum = ([r, g, bl]: [number, number, number]) => {
        const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl)
    }
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
}
/** A token's colour as the browser computes it at `at`. */
const token = (at: HTMLElement, value: string) => {
    const probe = document.createElement('span')
    probe.style.color = value
    at.append(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
}

// ==============================================================================
// Mission 11, A2: the bar while the tabs are in the side panel
// ==============================================================================
//
// The maintainer: "Enabling the side panel (and vertical tabs) still leaves
// a tab for the currently open item (despite it already existing in the
// side panel)." The bar then shows no tab and no title: a quiet search
// pill centred on it, which is the toolbar's field at rest.
describe('Tabs in the side panel: the bar (mission 11, A2)', () => {
    it('shows no tab and nothing that says the note’s name: a search pill, centred on the bar', async () => {
        const { pane } = await open()
        await waitFor(() => shown(pill(pane)), 3000)
        // Nothing a person sees in the bar is a tab, and nothing says the
        // shown tab's name: not its text, a field's value, a label or a title.
        const seen = seenInHead(pane)
        expect(seen.filter((el) => el.getAttribute('role') === 'tab' || el.classList.contains('cm-toolbar-tab')).map((el) => el.className)).toEqual([])
        expect(seen.filter((el) => says(el).includes('c.md')).map((el) => el.className)).toEqual([])
        expect(shown(field(pane))).toBe(false)

        // The pill: a magnifier, words that say what the field does, the
        // key that focuses it; a button, named by its words.
        const search = pill(pane)!
        expect(search.tagName).toBe('BUTTON')
        const glyph = search.querySelector('svg')!.getBoundingClientRect()
        expect([glyph.width, glyph.height]).toEqual([14, 14])
        expect(search.querySelector('.ezco-mde-bar-search-label')!.textContent).toBe('Search files and commands')
        // (Whole, never cut: a bar with less room says "Search" alone.)
        const sentence = search.querySelector<HTMLElement>('.ezco-mde-bar-search-label')!
        expect(sentence.scrollWidth).toBeLessThanOrEqual(sentence.clientWidth)
        expect(search.querySelector('.ezco-mde-bar-search-short')!.getClientRects().length).toBe(0)
        expect(search.querySelector('.ezco-mde-bar-search-key')!.textContent).toBe(keyLabel(keyFor(pane.editor, 'keys.palette')))
        expect(shown(search.querySelector('.ezco-mde-bar-search-key'))).toBe(true)
        expect(search.getAttribute('aria-label')).toBe('Search files and commands')
        // The row tint, no border; the words muted, in the chrome's face.
        const style = getComputedStyle(search)
        expect(style.borderTopWidth).toBe('0px')
        expect(style.backgroundColor).toBe(token(pane.element, 'color-mix(in srgb, var(--ezco-mde-context-menu-item-bg-hover) 85%, transparent)'))
        expect(style.color).toBe(token(pane.element, 'var(--ezco-mde-context-menu-item-color-muted)'))
        expect(style.fontSize).toBe('13px')
        // One face for the pill's words and the field's text they stand
        // for (A fix 3: the words were the chrome's sans, the field mono).
        const words = getComputedStyle(search.querySelector('.ezco-mde-bar-search-label')!)
        expect([words.fontFamily, words.fontSize]).toEqual([getComputedStyle(field(pane)).fontFamily, getComputedStyle(field(pane)).fontSize])
        // Pointed at: a step that can be seen, the tabs' own hover (it was
        // the last 15% of a 6% tint: 242 to 240 of 255).
        await userEvent.hover(search)
        await waitFor(() => getComputedStyle(search).backgroundColor === token(pane.element, 'var(--ezco-mde-surface-tab-hover)'), 3000)
        expect(getComputedStyle(search).color).toBe(token(pane.element, 'var(--ezco-mde-fg)'))
        await userEvent.unhover(search)
        // 24px tall, 320px wide (never more than 40% of the bar), its
        // middle the bar's middle.
        const head = pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-head')!.getBoundingClientRect()
        const r = search.getBoundingClientRect()
        expect(r.height).toBe(24)
        expect(r.width).toBe(320)
        expect(Math.abs((r.left + r.right) / 2 - (head.left + head.right) / 2)).toBeLessThanOrEqual(0.5)
        // Clear of the side panel's button.
        expect(r.left).toBeGreaterThan(bar(pane)!.querySelector('.ezco-mde-side-toggle')!.getBoundingClientRect().right)

        // A code file's tab, then a note's: the pill stands where it stood
        // (mission 10's title stepped between them).
        const stood = box(search)
        await userEvent.click(rows(pane)[0])
        await waitFor(() => pane.tabs.active()?.path === 'a.md' && shown(pill(pane)), 3000)
        expect(box(pill(pane)!)).toEqual(stood)
    })

    it('the pill is the same in a code file’s tab, and never wider than 40% of the bar', async () => {
        const { workspace, pane } = await open({ width: 760 })
        await waitFor(() => shown(pill(pane)), 3000)
        const head = pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-head')!
        const room = head.getBoundingClientRect().width - parseFloat(getComputedStyle(head).paddingLeft) - parseFloat(getComputedStyle(head).paddingRight)
        expect(pill(pane)!.getBoundingClientRect().width).toBeCloseTo(room * 0.4, 0)
        // 744px of bar: the sentence still fits beside the key.
        const sentence = pill(pane)!.querySelector<HTMLElement>('.ezco-mde-bar-search-label')!
        expect(sentence.getClientRects().length).toBe(1)
        expect(sentence.scrollWidth).toBeLessThanOrEqual(sentence.clientWidth)
        const stood = box(pill(pane)!)
        await openTab(workspace, pane, 'code.ts')
        await waitFor(() => rows(pane).length === 4 && shown(pill(pane)), 3000)
        expect(box(pill(pane)!)).toEqual(stood)
    })

    it('pressed, it is the field as it was: the path, its list, a file opened from it; Escape rests it', async () => {
        const { pane } = await open()
        await waitFor(() => shown(pill(pane)), 3000)
        await userEvent.click(pill(pane)!)
        // The field: focused, drawn, holding the path, its list under it;
        // the pill out of the way.
        await waitFor(() => document.activeElement === field(pane) && shown(field(pane)), 3000)
        expect(field(pane).value).toBe('c.md')
        await waitFor(() => [...bar(pane)!.querySelectorAll('.cm-search-result')].some(shown), 3000)
        expect(shown(pill(pane))).toBe(false)
        // Where the pill stood: the field's box holds the pill's middle.
        const tab = bar(pane)!.querySelector<HTMLElement>('.cm-toolbar-input-container')!.getBoundingClientRect()
        const head = pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-head')!.getBoundingClientRect()
        expect(tab.left).toBeLessThan((head.left + head.right) / 2)
        expect(tab.right).toBeGreaterThan((head.left + head.right) / 2)
        // The whole name is selected by the press (A fix 3: a field that
        // says "Search" replaces on typing, as a browser's address bar
        // does; typed after a press it was "c.mdb.md"). A name typed and
        // chosen: the file opens in this tab.
        expect([field(pane).selectionStart, field(pane).selectionEnd]).toEqual([0, 'c.md'.length])
        await userEvent.keyboard('b.md')
        expect(field(pane).value).toBe('b.md')
        await waitFor(() => [...bar(pane)!.querySelectorAll('.cm-search-result-label')].some((label) => label.textContent === 'b.md'), 5000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => pane.tabs.active()?.path === 'b.md' && pane.editor.getText().includes('text of B'), 5000)
        // At rest again: the pill, and no name.
        await waitFor(() => shown(pill(pane)) && !shown(field(pane)), 3000)
        expect(seenInHead(pane).filter((el) => says(el).includes('b.md'))).toEqual([])

        // Escape from the field puts it back to rest.
        await userEvent.click(pill(pane)!)
        await waitFor(() => document.activeElement === field(pane), 3000)
        await userEvent.keyboard('{Escape}')
        await userEvent.keyboard('{Escape}')
        await waitFor(() => shown(pill(pane)) && !shown(field(pane)), 3000)
    })

    it('the palette’s key focuses the field, and "New tab" in the list asks what to open in it', async () => {
        const { pane } = await open()
        await waitFor(() => shown(pill(pane)), 3000)
        pane.editor.commands.focus()
        await waitFor(() => pane.editor.view.hasFocus(), 3000)
        await userEvent.keyboard(mod('p'))
        await waitFor(() => document.activeElement === field(pane) && shown(field(pane)), 3000)
        expect(shown(pill(pane))).toBe(false)
        await userEvent.keyboard('{Escape}')
        await userEvent.keyboard('{Escape}')
        await waitFor(() => shown(pill(pane)), 3000)

        await userEvent.click(newRow(pane))
        await waitFor(() => rows(pane).length === 4, 3000)
        await waitFor(() => document.activeElement === field(pane) && shown(field(pane)), 3000)
        expect(field(pane).value).toBe('')
        await waitFor(() => [...bar(pane)!.querySelectorAll('.cm-search-result')].some(shown), 3000)
        expect(shown(pill(pane))).toBe(false)
    })

    it('under 720px of bar the pill says "Search" alone beside its key, whole', async () => {
        // 760px of pane less the head's 16px and 100px kept at its end.
        const { pane } = await open({ width: 760, made: (element) => element.style.setProperty('--ezco-mde-head-inset-end', '100px') })
        await waitFor(() => shown(pill(pane)), 3000)
        const [sentence, word] = [...pill(pane)!.querySelectorAll<HTMLElement>('.ezco-mde-bar-search-label')]
        expect(sentence.getClientRects().length).toBe(0)
        expect([word.textContent, word.getClientRects().length]).toEqual(['Search', 1])
        expect(word.scrollWidth).toBeLessThanOrEqual(word.clientWidth)
        expect(shown(pill(pane)!.querySelector('.ezco-mde-bar-search-key'))).toBe(true)
        expect(pill(pane)!.getAttribute('aria-label')).toBe('Search files and commands')
    })

    it('under 520px of bar the pill is the magnifier alone, a 28 by 20 button, and still the field when pressed', async () => {
        // A host's inset (a window's controls) takes the bar's room: 760px
        // of pane, 16px of the head's own padding, 260px kept at its end.
        const { pane } = await open({ width: 760, made: (element) => element.style.setProperty('--ezco-mde-head-inset-end', '260px') })
        await waitFor(() => shown(pill(pane)), 3000)
        const r = pill(pane)!.getBoundingClientRect()
        expect([r.width, r.height]).toEqual([28, 20])
        expect(shown(pill(pane)!.querySelector('svg'))).toBe(true)
        for (const label of pill(pane)!.querySelectorAll('.ezco-mde-bar-search-label')) expect(label.getClientRects().length).toBe(0)
        expect(pill(pane)!.querySelector('.ezco-mde-bar-search-key')!.getClientRects().length).toBe(0)
        await userEvent.click(pill(pane)!)
        await waitFor(() => document.activeElement === field(pane) && shown(field(pane)), 3000)
        expect(field(pane).value).toBe('c.md')
    })
})

// ==============================================================================
// Mission 11, A1: the side panel's button has one position
// ==============================================================================
//
// The maintainer: "The 'Show side panel' icon should not shift when it is
// enabled or disabled (it currently moves to the side slightly when the
// panel appears and 'Show tabs in side panel' is enabled, compared to
// when the panel is disabled)." Its box, to the pixel, in every state of
// the panel and the tabs.
describe('The side panel’s button (mission 11, A1)', () => {
    const toggle = (pane: WorkspacePane) => bar(pane)!.querySelector<HTMLElement>('.ezco-mde-side-toggle')!
    /** The panel shown or hidden by its button, the bar drawn again. */
    const press = async (pane: WorkspacePane, strip: number | null) => {
        await userEvent.click(toggle(pane))
        if (strip !== null) await waitFor(() => stripTabs(pane).length === strip, 3000)
        await frames(2)
    }
    const place = async (pane: WorkspacePane, where: 'top' | 'side', strip: number) => {
        expect(setTabsPlacement(pane.editor, where)).toBe(true)
        await waitFor(() => tabsPlacement(pane.editor) === where && stripTabs(pane).length === strip, 3000)
        await frames(2)
    }

    it('one box in a pane with room: the panel shown or hidden, the tabs in the bar or in the panel, whichever tab is shown', async () => {
        const { workspace, pane } = await open({ side: false })
        await openTab(workspace, pane, 'code.ts')
        // The tabs in the bar, the panel shown: where the button stands.
        const stood = box(toggle(pane))
        expect(stood.slice(2)).toEqual([28, 22])
        const states: Record<string, number[]> = {}
        // The tabs in the panel (the state he saw it move in).
        await place(pane, 'side', 0)
        states['tabs side, panel shown'] = box(toggle(pane))
        // Each tab has a bar and a button of its own: a note's, a code file's.
        await userEvent.click(rows(pane)[0])
        await waitFor(() => pane.tabs.active()?.path === 'a.md', 3000)
        await frames(2)
        states['tabs side, panel shown, another tab'] = box(toggle(pane))
        // The panel hidden: the strip is back.
        await press(pane, 3)
        states['tabs side, panel hidden'] = box(toggle(pane))
        await place(pane, 'top', 3)
        states['tabs top, panel hidden'] = box(toggle(pane))
        await press(pane, 3)
        states['tabs top, panel shown'] = box(toggle(pane))
        for (const [state, at] of Object.entries(states)) expect([state, at]).toEqual([state, stood])
    })

    it('one box in a pane under 720px: the drawer closed and open, the wish `top` and `side`', async () => {
        const { pane } = await open({ side: false, width: 700 })
        const stood = box(toggle(pane))
        const states: Record<string, number[]> = {}
        await press(pane, null)
        await waitFor(() => rail(pane).classList.contains('is-peek'), 3000)
        states['drawer open'] = box(toggle(pane))
        await press(pane, null)
        await waitFor(() => !rail(pane).classList.contains('is-peek'), 3000)
        expect(setTabsPlacement(pane.editor, 'side')).toBe(true)
        await waitFor(() => tabsPlacement(pane.editor) === 'side', 3000)
        await frames(2)
        states['wish side, drawer closed'] = box(toggle(pane))
        await press(pane, null)
        await waitFor(() => rail(pane).classList.contains('is-peek'), 3000)
        states['wish side, drawer open'] = box(toggle(pane))
        for (const [state, at] of Object.entries(states)) expect([state, at]).toEqual([state, stood])
    })

    it('one box a pane in a split: the first pane’s where it stood before the split, the second’s the same in every state', async () => {
        const { workspace, pane } = await open({ side: false, width: 1800 })
        const stood = box(toggle(pane))
        const second = workspace.split('row', pane)
        await waitFor(() => !!bar(second)?.querySelector('.ezco-mde-side-toggle') && second.editor.getText().length >= 0, 5000)
        await userEvent.keyboard('{Escape}')
        await frames(4)
        // (Each pane 900px: both keep a side panel beside the note.)
        expect(pane.element.getBoundingClientRect().width).toBeGreaterThan(720)
        const stoodSecond = box(toggle(second))
        const states: Record<string, number[][]> = { 'split, tabs top': [box(toggle(pane)), stoodSecond] }
        expect(setTabsPlacement(pane.editor, 'side')).toBe(true)
        await waitFor(() => pane.element.classList.contains('is-side-tabs') && second.element.classList.contains('is-side-tabs'), 5000)
        await frames(2)
        states['split, tabs side'] = [box(toggle(pane)), box(toggle(second))]
        await press(pane, null)
        await waitFor(() => !pane.element.classList.contains('is-side-tabs') && !second.element.classList.contains('is-side-tabs'), 5000)
        await frames(2)
        states['split, tabs side, panel hidden'] = [box(toggle(pane)), box(toggle(second))]
        for (const [state, at] of Object.entries(states)) expect([state, at]).toEqual([state, [stood, stoodSecond]])
    })
})

// ==============================================================================
// Mission 11, A7: the settings page's surfaces are the app's own
// ==============================================================================
//
// The maintainer: "The 'Settings' page side panel seems to have an
// inexplicable row of padding. It also doesn't entirely make sense for the
// panel and the page to have their own background color that is distinct
// from the editor's and any other side panels." Measured against a real
// side panel beside a real note, in both themes.
describe('The settings page beside the side panels (mission 11, A7)', () => {
    /** What a person sees behind `element`: the first ground painted, from it outwards. */
    const painted = (element: Element) => {
        for (let el: Element | null = element; el; el = el.parentElement) {
            const colour = getComputedStyle(el).backgroundColor
            if (colour !== 'rgba(0, 0, 0, 0)') return colour
        }
        return 'rgba(0, 0, 0, 0)'
    }
    for (const theme of ['light', 'dark'] as const) {
        it(`the page is on the note’s ground and its sidebar is a side panel like the others: ground, hairline, insets, rows (${theme})`, async () => {
            document.documentElement.setAttribute('data-theme', theme)
            try {
                const { workspace, pane } = await open({ width: 1400 })
                // A note with its side panel (the tab list over the outline).
                const note = {
                    ground: painted(pane.editor.view.dom),
                    panel: painted(section(pane)!),
                    hairline: [getComputedStyle(rail(pane)).borderInlineEndWidth, getComputedStyle(rail(pane)).borderInlineEndColor],
                    width: rail(pane).getBoundingClientRect().width,
                    first: rows(pane)[0].getBoundingClientRect().top - rail(pane).getBoundingClientRect().top,
                    inset: rows(pane)[0].getBoundingClientRect().left - rail(pane).getBoundingClientRect().left,
                    row: [rows(pane)[0].getBoundingClientRect().height, getComputedStyle(rows(pane)[0]).borderTopLeftRadius, getComputedStyle(rows(pane)[0]).paddingLeft],
                }
                workspace.openSettings()
                await waitFor(() => drawn(body(pane).querySelector('.ezco-mde-settings-tab')), 5000)
                await frames(2)
                const page = body(pane).querySelector<HTMLElement>('.ezco-mde-settings-page')!
                const side = body(pane).querySelector<HTMLElement>('.ezco-mde-settings-side')!
                const tabs = [...side.querySelectorAll<HTMLElement>('.ezco-mde-settings-tab')]
                expect({
                    ground: painted(page),
                    panel: painted(side),
                    hairline: [getComputedStyle(side).borderInlineEndWidth, getComputedStyle(side).borderInlineEndColor],
                    width: side.getBoundingClientRect().width,
                    first: tabs[0].getBoundingClientRect().top - side.getBoundingClientRect().top,
                    inset: tabs[0].getBoundingClientRect().left - side.getBoundingClientRect().left,
                    row: [tabs[0].getBoundingClientRect().height, getComputedStyle(tabs[0]).borderTopLeftRadius, getComputedStyle(tabs[0]).paddingLeft],
                }).toEqual(note)
                // Neither has a ground of its own any more: the page
                // paints none (it stands on whatever the note does), and
                // the sidebar's is the note's token, as the tab list's is.
                expect(getComputedStyle(page).backgroundColor).toBe('rgba(0, 0, 0, 0)')
                expect(getComputedStyle(side).backgroundColor).toBe(token(pane.element, 'var(--ezco-mde-bg)'))
                // The cards still read as cards on it: a fill that is not
                // the ground's, inside a hairline.
                const card = page.querySelector<HTMLElement>('.ezco-mde-settings-card')!
                expect(painted(card)).not.toBe(note.ground)
                expect(getComputedStyle(card).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
                expect(getComputedStyle(card).borderTopWidth).toBe('1px')
            } finally {
                document.documentElement.removeAttribute('data-theme')
            }
        })
    }
})

// ==============================================================================
// Mission 11, A fix 6: the side panel's rules
// ==============================================================================
//
// The reader: the rule under "New tab" was inset with 4px over it and 8
// under, the next (over the files) ran the panel's whole width, and with
// no outline the first hung over nothing. One rule style, equal gaps, and
// no rule when nothing follows it.
describe('The side panel’s rules (mission 11, A fix 6)', () => {
    const files = (pane: WorkspacePane) => rail(pane).querySelector<HTMLElement>('.ezco-mde-files')!
    const outline = (pane: WorkspacePane) => rail(pane).querySelector<HTMLElement>('.ezco-mde-sidebar')!
    const px = (value: string) => parseFloat(value) || 0

    it('the rule under the tab list and the rule over the files are one rule: a hairline of the section’s token, inset as the rows, 8px over it and 8px under', async () => {
        const { pane } = await open()
        ;(pane.editor.commands as unknown as { toggleFileTree: () => boolean }).toggleFileTree()
        await waitFor(() => drawn(files(pane).querySelector('[role="treeitem"]')), 5000)
        const line = token(pane.element, 'var(--ezco-mde-line-section)')
        // Under "New tab": the list's last item.
        const first = getComputedStyle(section(pane)!, '::after')
        expect([first.content, first.height, first.backgroundColor]).toEqual(['""', '1px', line])
        const gaps = {
            'over the first': px(first.marginTop) + px(getComputedStyle(section(pane)!).paddingBottom),
            'under the first': px(getComputedStyle(outline(pane)).paddingTop),
            'over the second': px(getComputedStyle(outline(pane)).paddingBottom),
            'under the second': px(getComputedStyle(files(pane)).paddingTop),
        }
        expect(gaps).toEqual({ 'over the first': 8, 'under the first': 8, 'over the second': 8, 'under the second': 8 })
        // Over the files: the same hairline, no border across the panel,
        // inset at both ends as the rows are (8px in a panel that lists
        // the tabs), as the first is by the list's own padding.
        const second = getComputedStyle(files(pane), '::before')
        expect(getComputedStyle(files(pane)).borderTopWidth).toBe('0px')
        expect([second.content, second.height, second.backgroundColor]).toEqual(['""', '1px', line])
        expect([second.left, second.right, second.top]).toEqual(['8px', '8px', '0px'])
        expect([getComputedStyle(section(pane)!).paddingLeft, getComputedStyle(section(pane)!).paddingRight]).toEqual(['8px', '8px'])
    })

    it('no rule under the tab list when nothing follows it: a note with no heading, the files closed', async () => {
        const { pane } = await open({ tabs: ['plain.md'] })
        await waitFor(() => pane.editor.getText().includes('text of plain'), 5000)
        await frames(4)
        expect(drawn(outline(pane).querySelector('.ezco-mde-sidebar-link'))).toBe(false)
        expect(getComputedStyle(section(pane)!, '::after').content).toBe('none')
        // The files opened: the rule is there, and the files 8px under it.
        ;(pane.editor.commands as unknown as { toggleFileTree: () => boolean }).toggleFileTree()
        await waitFor(() => drawn(files(pane).querySelector('[role="treeitem"]')), 5000)
        expect(getComputedStyle(section(pane)!, '::after').content).toBe('""')
        expect(getComputedStyle(files(pane)).paddingTop).toBe('8px')
        expect(getComputedStyle(files(pane), '::before').content).toBe('none')
    })
})

describe('Tabs in the side panel: the fix round', () => {
    for (const theme of ['light', 'dark'] as const) {
        it(`the shown tab is the strong mark and the outline’s current heading the quiet one; every name reads at 4.5:1 or better (${theme})`, async () => {
            document.documentElement.setAttribute('data-theme', theme)
            try {
                const { pane } = await open({ tabs: ['work/notes.md', 'home/notes.md'], side: false, width: 1600 })
                const current = () => rail(pane).querySelector<HTMLElement>('.ezco-mde-sidebar-link.is-active')
                await waitFor(() => !!current(), 3000)
                const accent = token(pane.element, 'var(--ezco-mde-accent)')
                // With the tabs in the bar the outline is as it was: the
                // accent's solid fill.
                // (Its fill fades in: waited for.)
                await waitFor(() => getComputedStyle(current()!).backgroundColor === accent, 3000)
                await toSide(pane)
                // The shown tab: the accent's fill, its name in the accent's
                // foreground, a weight up.
                const shown = rows(pane)[2]
                expect(getComputedStyle(shown).backgroundColor).toBe(accent)
                expect(getComputedStyle(shown).color).toBe(token(pane.element, 'var(--ezco-mde-accent-fg)'))
                // (At the others' weight: mission 11, A5.)
                expect(getComputedStyle(shown).fontWeight).toBe(getComputedStyle(rows(pane).find((row) => row !== shown)!).fontWeight)
                // The outline's current heading under it: a faint tint and
                // a bar at its start, its words in the ink; not the fill.
                await waitFor(() => !!current() && current()!.getAnimations().length === 0 && rgba(getComputedStyle(current()!).backgroundColor)[3] < 0.2, 3000)
                const quiet = getComputedStyle(current()!)
                expect(quiet.backgroundColor).not.toBe(accent)
                expect(rgba(quiet.backgroundColor)[3]).toBeLessThan(0.2)
                expect(rgba(quiet.backgroundColor)[3]).toBeGreaterThan(0)
                expect(quiet.color).toBe(token(pane.element, 'var(--ezco-mde-fg)'))
                expect(quiet.boxShadow).toContain('inset')
                expect(quiet.boxShadow).toContain('2px')
                // Every name that is not the shown one, on the page: 4.5:1
                // or better; the folder after a name is quieter than it.
                const page = rgba(token(pane.element, 'var(--ezco-mde-bg)')).slice(0, 3) as [number, number, number]
                for (const row of rows(pane).slice(0, 2)) {
                    const name = row.querySelector<HTMLElement>('.ezco-mde-side-tabs-name')!
                    expect(ratio(over(getComputedStyle(name).color, page), page), name.textContent!).toBeGreaterThanOrEqual(4.5)
                }
                const folder = rows(pane)[1].querySelector<HTMLElement>('.ezco-mde-side-tabs-folder')!
                expect(folder.textContent).toBe('work/')
                expect(getComputedStyle(folder).color).toBe(token(pane.element, 'var(--ezco-mde-context-menu-item-color-muted)'))
                expect(getComputedStyle(folder).color).not.toBe(getComputedStyle(rows(pane)[1].querySelector('.ezco-mde-side-tabs-name')!).color)
                // No icon has a colour of its own: the muted ink, and the
                // fill's foreground on the shown row.
                for (const row of rows(pane)) {
                    const icon = row.querySelector<HTMLElement>('.ezco-mde-side-tabs-icon')!
                    expect(icon.getAttribute('style') ?? '').toBe('')
                    expect(getComputedStyle(icon).color).toBe(row === shown ? getComputedStyle(shown).color : token(pane.element, 'var(--ezco-mde-context-menu-item-color-muted)'))
                }
            } finally {
                document.documentElement.removeAttribute('data-theme')
            }
        })
    }

    it('the panel is a column: a hairline down its inner edge the body’s whole height, the rows inset alike on both sides, one ring for rows and "New tab"', async () => {
        const { pane } = await open({ width: 1600 })
        const r = rail(pane)
        expect(getComputedStyle(r).borderInlineEndWidth).toBe('1px')
        expect(getComputedStyle(r).borderInlineEndColor).toBe(token(pane.element, 'var(--ezco-mde-divider)'))
        expect(Math.abs(r.getBoundingClientRect().height - body(pane).clientHeight)).toBeLessThanOrEqual(0.5)
        // The rows, and the outline's under them: 8px from the panel's
        // start and from its hairline.
        const inner = { left: r.getBoundingClientRect().left, right: r.getBoundingClientRect().right - 1 }
        for (const row of [...rows(pane), newRow(pane), r.querySelector<HTMLElement>('.ezco-mde-sidebar-link')!]) {
            const box = row.getBoundingClientRect()
            expect([Math.round(box.left - inner.left), Math.round(inner.right - box.right)], row.textContent ?? '').toEqual([8, 8])
        }
        // The keyboard's ring: the rows' own on "New tab", no outline.
        rows(pane)[0].focus()
        await userEvent.keyboard('{ArrowDown}')
        const ring = getComputedStyle(rows(pane)[1]).boxShadow
        expect(rows(pane)[1].matches(':focus-visible')).toBe(true)
        expect(ring).toContain('inset')
        await userEvent.keyboard('{End}{ArrowDown}')
        expect(document.activeElement).toBe(newRow(pane))
        expect(getComputedStyle(newRow(pane)).boxShadow).toBe(ring)
        expect(getComputedStyle(newRow(pane)).outlineStyle).toBe('none')
        // The side panel's button over the rows' icons: one centre line.
        const glyph = bar(pane)!.querySelector<HTMLElement>('.ezco-mde-side-toggle')!.getBoundingClientRect()
        const icon = rows(pane)[0].querySelector<HTMLElement>('.ezco-mde-side-tabs-icon')!.getBoundingClientRect()
        expect(Math.abs((glyph.left + glyph.right) / 2 - (icon.left + icon.right) / 2)).toBeLessThanOrEqual(0.5)
    })

    it('thirty tabs, the last one shown: its row is in the list’s box when the list is first drawn', async () => {
        const many = Array.from({ length: 29 }, (_, i) => `many/n${String(i + 1).padStart(2, '0')}.md`)
        const { pane } = await open({ tabs: [], side: false })
        for (const path of many) pane.tabs.open(path, { newTab: true })
        await waitFor(() => pane.tabs.active()?.path === many[28] && pane.editor.getText().includes('text of'), 5000)
        await toSide(pane)
        const last = rows(pane)[29]
        expect(last.getAttribute('aria-selected')).toBe('true')
        const l = list(pane).getBoundingClientRect()
        const b = last.getBoundingClientRect()
        expect(b.top).toBeGreaterThanOrEqual(l.top - 0.5)
        expect(b.bottom).toBeLessThanOrEqual(l.bottom + 0.5)
        // Five rows of it, and "New tab", still.
        expect(section(pane)!.getBoundingClientRect().height).toBeGreaterThanOrEqual(5 * 28 + 28)
    })
})

