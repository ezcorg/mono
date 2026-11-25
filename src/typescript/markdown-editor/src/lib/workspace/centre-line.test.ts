// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { cdp } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, type Workspace, type WorkspacePane } from './index'
import { settingsOf } from '../editor/settings'
import { setTabsPlacement } from '../editor/ui/tabs-placement'
import { frames, waitFor } from '../../test/utils'

/**
 * Mission 11, A6: what a row holds is on the row's centre line.
 *
 * The maintainer: "The eznote panel (and potentially markdown-editor?) has
 * more padding above the interactive elements than below (they should
 * appear vertically centered)." Read as the top row (a pane's head: the
 * side panel's button, the tabs, "+", the search pill), and swept through
 * the side panel's rows and the settings page's in case he meant another.
 *
 * The measure, everywhere: a part's box has its middle within half a
 * pixel of its row's. A row is its box inside its own borders (a pane's
 * head over its hairline). Text is measured by its line (a `Range` over
 * it: the face's ascent and descent, which is what a line centres), not
 * by its ink, which no layout knows.
 */

const NOTE = (name: string) => `# ${name}\n\n## One\n\ntext of ${name}\n\n## Two\n\nmore\n\n### Three\n\nlast\n`
const FILES: Record<string, string> = {
    'a.md': NOTE('A'),
    'b.md': NOTE('B'),
    'notes/c.md': NOTE('C'),
    'code.ts': 'export const text = "text of code"\n',
}

let made: { workspace: Workspace; element: HTMLElement; vault: Vault }[] = []
afterEach(async () => {
    document.documentElement.removeAttribute('data-theme')
    for (const { workspace, element, vault } of made.splice(0)) {
        for (const editor of workspace.panes().flatMap((pane) => pane.editors())) {
            const settings = settingsOf(editor)
            if (!settings) continue
            await settings.unset('layout.tabs').catch(() => {})
            break
        }
        workspace.destroy()
        element.remove()
        vault.close()
    }
})

async function open(options: { width?: number; window?: boolean } = {}) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${options.width ?? 900}px`, height: '640px' })
    // A host's title bar: the height eznote and the demo give it.
    if (options.window) element.style.setProperty('--ezco-mde-head-height', '35px')
    document.body.appendChild(element)
    const workspace = createWorkspace({
        element,
        open: 'a.md',
        ...(options.window ? { chrome: 'window' as const } : {}),
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, links: { resolver: vault.links, index: vault.links }, search: vault.search, files: vault.files, sidebar: {}, fileTree: {} }),
    })
    made.push({ workspace, element, vault })
    const pane = workspace.panes()[0]
    await waitFor(() => pane.editor.getText().includes('text of A'), 5000)
    await waitFor(() => !!bar(pane)?.querySelector('.cm-toolbar-input'), 5000)
    await settingsOf(pane.editor)!.ready
    for (const path of ['code.ts', 'b.md']) {
        workspace.open(path, { newTab: true, pane })
        await waitFor(() => pane.tabs.active()?.path === path, 5000)
    }
    await waitFor(() => pane.editor.getText().includes('text of B'), 5000)
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    await frames(4)
    return { workspace, element, pane }
}

const bar = (pane: WorkspacePane) => pane.element.querySelector<HTMLElement>('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])')
const body = (pane: WorkspacePane) => pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-body:not([hidden])')!
/** Laid out, and neither hidden nor in a box clipped to nothing (the
 *  toolbar's panel under the search pill). */
const drawn = (element: Element | null | undefined): element is HTMLElement => {
    if (!element || !element.getClientRects().length || getComputedStyle(element).visibility === 'hidden') return false
    for (let el: Element | null = element; el; el = el.parentElement) if (getComputedStyle(el).clipPath === 'inset(50%)') return false
    return true
}
type Rect = { top: number; bottom: number; height: number }
const mid = (r: Rect) => r.top + r.height / 2
/** The line of `element`'s own text. */
const line = (element: Element): Rect => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect()
}
/** A box inside its own borders: a row as what stands in it sees it. */
const inner = (element: HTMLElement): Rect => {
    const r = element.getBoundingClientRect()
    return { top: r.top + element.clientTop, bottom: r.top + element.clientTop + element.clientHeight, height: element.clientHeight }
}
const round = (n: number) => Math.round(n * 100) / 100

/** Every part off its row's centre line by more than half a pixel, as
 *  "what: how far (the air over it / under it)". */
function off(row: Rect, parts: [string, Rect | null][], where: string): string[] {
    const out: string[] = []
    for (const [what, part] of parts) {
        if (!part || !part.height) continue
        const by = mid(part) - mid(row)
        if (Math.abs(by) > 0.5) out.push(`${where}: ${what} ${round(by)}px off (${round(part.top - row.top)} over, ${round(row.bottom - part.bottom)} under)`)
    }
    return out
}

/** The parts of a pane's head: the interactive ones' boxes, and the names' lines. */
function headParts(pane: WorkspacePane): [string, Rect | null][] {
    const b = bar(pane)!
    const parts: [string, Rect | null][] = []
    const add = (what: string, element: Element | null | undefined) => {
        if (drawn(element)) parts.push([what, element.getBoundingClientRect()])
    }
    add('the side panel’s button', b.querySelector('.ezco-mde-side-toggle'))
    ;[...b.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')].filter(drawn).forEach((tab, i) => {
        add(`tab ${i + 1}`, tab)
        parts.push([`tab ${i + 1}’s name`, line(tab.querySelector('.cm-toolbar-tab-label')!)])
        add(`tab ${i + 1}’s ×`, tab.querySelector('.cm-toolbar-tab-close'))
    })
    const field = b.querySelector<HTMLElement>('.cm-toolbar-input-container')
    add('the shown tab', field)
    if (drawn(field)) {
        // A field's text has no node to range over: its line is the
        // input's box inside its padding.
        const input = field.querySelector<HTMLInputElement>('.cm-toolbar-input')!
        const r = input.getBoundingClientRect()
        const style = getComputedStyle(input)
        const top = r.top + parseFloat(style.paddingTop)
        const bottom = r.bottom - parseFloat(style.paddingBottom)
        parts.push(['the shown tab’s name', { top, bottom, height: bottom - top }])
    }
    add('"+"', b.querySelector('.cm-toolbar-tab-add'))
    // Its mark's own box (a drawing: its box is its ink). The reader of
    // mission 11's shots saw the "+" 2.25px over the line while this test
    // passed on the button's box: the mark was the face's character then,
    // whose ink is not its line's middle.
    add('the mark of "+"', b.querySelector('.cm-toolbar-tab-add > svg'))
    const pill = b.querySelector<HTMLElement>('.ezco-mde-bar-search')
    add('the search pill', pill)
    if (drawn(pill)) {
        add('the pill’s magnifier', pill.querySelector('svg'))
        if (drawn(pill.querySelector('.ezco-mde-bar-search-label'))) parts.push(['the pill’s words', line(pill.querySelector('.ezco-mde-bar-search-label')!)])
        add('the pill’s keycap', pill.querySelector('.ezco-mde-bar-search-key'))
    }
    return parts
}

describe('Mission 11, A6: the top row’s controls are vertically centred', () => {
    for (const window of [true, false]) {
        it(`${window ? 'a window’s title bar (35px)' : 'a pane’s own head'}: every tab, name and button on the row’s centre line, equal air over and under, both themes, 900, 700 and 480px, 100% and 150%`, async () => {
            const { element, pane } = await open({ window })
            const head = pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-head')!
            const found: string[] = []
            const seen = new Set<string>()
            const session = cdp() as unknown as { send: (method: string, params?: object) => Promise<unknown> }
            try {
                for (const scale of [1, 1.5]) {
                    if (scale !== 1) {
                        await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: scale, mobile: false })
                        await frames(2)
                        expect(devicePixelRatio).toBe(scale)
                    }
                    for (const theme of ['light', 'dark']) {
                        document.documentElement.setAttribute('data-theme', theme)
                        for (const width of [900, 700, 480]) {
                            element.style.width = `${width}px`
                            await frames(6)
                            // At rest after a switch of tabs and back (each
                            // tab has a bar, and a "+", of its own).
                            const shown = pane.tabs.active()!.id
                            pane.tabs.activate(pane.tabs.tabs()[0].id)
                            await frames(3)
                            pane.tabs.activate(shown)
                            await waitFor(() => pane.tabs.active()?.id === shown && !!bar(pane)?.querySelector('.cm-toolbar-tab-add'), 3000)
                            await frames(6)
                            const row = inner(head)
                            const parts = headParts(pane)
                            for (const [what] of parts) seen.add(what)
                            found.push(...off(row, parts, `${scale * 100}%, ${theme}, ${width}px`))
                        }
                    }
                }
            } finally {
                await session.send('Emulation.clearDeviceMetricsOverride')
            }
            expect(found.join('\n')).toBe('')
            // What was measured: the button, three tabs (one the field), "+".
            for (const what of ['the side panel’s button', 'tab 1', 'tab 1’s name', 'tab 2', 'the shown tab', 'the shown tab’s name', '"+"', 'the mark of "+"']) expect([...seen]).toContain(what)
            // The row: 35px with its hairline in a window, 37px on its own.
            element.style.width = '900px'
            await frames(4)
            expect(head.getBoundingClientRect().height).toBe(window ? 35 : 37)
            // The tabs are boxes with equal air: 26px, the same 4px (5px in
            // a pane's own head) over and under each.
            const row = inner(head)
            for (const tab of [...bar(pane)!.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add), .cm-toolbar-input-container')].filter(drawn)) {
                const r = tab.getBoundingClientRect()
                expect([r.height, r.top - row.top, row.bottom - r.bottom]).toEqual(window ? [26, 4, 4] : [26, 5, 5])
            }
        })
    }

    it('with the tabs in the side panel: the button, the search pill and what it holds, and the field opened in its place', async () => {
        const { pane } = await open({ window: true })
        expect(setTabsPlacement(pane.editor, 'side')).toBe(true)
        await waitFor(() => drawn(bar(pane)!.querySelector('.ezco-mde-bar-search')), 5000)
        await frames(4)
        const head = pane.element.querySelector<HTMLElement>(':scope > .ezco-mde-pane-head')!
        const parts = headParts(pane)
        expect(parts.map(([what]) => what)).toEqual(['the side panel’s button', 'the search pill', 'the pill’s magnifier', 'the pill’s words', 'the pill’s keycap'])
        expect(off(inner(head), parts, 'tabs in the panel')).toEqual([])
        // The field, focused: a box of the tabs' height on the same line.
        bar(pane)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!.focus()
        await waitFor(() => drawn(bar(pane)!.querySelector('.cm-toolbar-panel')), 3000)
        await frames(2)
        const opened = headParts(pane)
        expect(opened.map(([what]) => what)).toContain('the shown tab')
        expect(off(inner(head), opened, 'the field in the pill’s place')).toEqual([])
    })
})

describe('Mission 11, A6: the side panel’s rows', () => {
    it('the tab list’s rows, "New tab", the outline’s rows and the file tree’s: icons and text on each row’s centre line', async () => {
        const { pane } = await open()
        expect(setTabsPlacement(pane.editor, 'side')).toBe(true)
        await waitFor(() => body(pane).querySelectorAll('.ezco-mde-side-tabs-row').length === 3 && drawn(body(pane).querySelector('.ezco-mde-side-tabs')), 5000)
        ;(pane.editor.commands as unknown as { toggleFileTree: () => boolean }).toggleFileTree()
        await waitFor(() => [...body(pane).querySelectorAll('.ezco-mde-files-list [role="treeitem"]')].some(drawn), 5000)
        await frames(4)
        const found: string[] = []
        const kinds = new Set<string>()
        const check = (kind: string, row: HTMLElement, parts: [string, Rect | null][]) => {
            if (!drawn(row)) return
            kinds.add(kind)
            // A row is a whole number of pixels tall: a fraction of one is
            // a line-height that is a fraction, whose half-leading the
            // browser floors, and the words then stand off the middle by
            // as much as the face's own metrics leave (the outline's rows
            // were 27.59px in the demo, their words 0.8px high).
            const tall = row.getBoundingClientRect().height
            if (Math.abs(tall - Math.round(tall)) > 0.01) found.push(`${kind}: a row ${round(tall)}px tall`)
            found.push(...off(inner(row), parts, `${kind} “${row.textContent!.trim().slice(0, 16)}”`))
        }
        const boxOf = (element: Element | null | undefined) => (drawn(element) ? element.getBoundingClientRect() : null)
        const lineOf = (element: Element | null | undefined) => (drawn(element) ? line(element) : null)
        for (const row of body(pane).querySelectorAll<HTMLElement>('.ezco-mde-side-tabs-row')) {
            check('a tab’s row', row, [
                ['its icon', boxOf(row.querySelector('.ezco-mde-side-tabs-icon'))],
                ['its name', lineOf(row.querySelector('.ezco-mde-side-tabs-name'))],
                ['its end slot', boxOf(row.querySelector('.ezco-mde-side-tabs-end'))],
            ])
        }
        const add = body(pane).querySelector<HTMLElement>('.ezco-mde-side-tabs-new')!
        check('"New tab"', add, [
            ['its icon', boxOf(add.querySelector('svg'))],
            ['its words', lineOf(add.querySelector('.ezco-mde-side-tabs-name') ?? add.lastElementChild)],
        ])
        for (const row of body(pane).querySelectorAll<HTMLElement>('.ezco-mde-sidebar a')) check('an outline row', row, [['its words', lineOf(row)]])
        for (const item of body(pane).querySelectorAll<HTMLElement>('.ezco-mde-files-list [role="treeitem"]')) {
            const row = item.querySelector<HTMLElement>('.ezco-mde-files-row') ?? item
            check('a file tree row', row, [
                ['its icon', boxOf(row.querySelector('.ezco-mde-files-icon'))],
                ['its name', lineOf(row.querySelector('.ezco-mde-files-name'))],
                ['its chevron', boxOf(row.querySelector('.ezco-mde-files-chevron'))],
            ])
        }
        expect(found.join('\n')).toBe('')
        expect([...kinds].sort()).toEqual(['"New tab"', 'a file tree row', 'a tab’s row', 'an outline row'])
    })
})

describe('Mission 11, A6: the settings page’s rows', () => {
    it('the sidebar’s rows (tile and label) and every card row (its label and hint as one block, its control) on the row’s centre line', async () => {
        const { workspace, pane } = await open({ width: 1200 })
        workspace.openSettings()
        await waitFor(() => drawn(body(pane).querySelector('.ezco-mde-settings')), 5000)
        const page = body(pane).querySelector<HTMLElement>('.ezco-mde-settings')!
        const found: string[] = []
        let rows = 0
        for (const tab of [...page.querySelectorAll<HTMLElement>('[role="tab"]')]) {
            found.push(
                ...off(inner(tab), [
                    ['its tile', tab.querySelector('.ezco-mde-settings-tab-icon')!.getBoundingClientRect()],
                    ['its label', line(tab.querySelector('.ezco-mde-settings-tab-label') ?? tab.lastElementChild ?? tab)],
                ], `the sidebar’s “${tab.textContent!.trim()}”`),
            )
        }
        // Every section's cards.
        for (const tab of [...page.querySelectorAll<HTMLElement>('[role="tab"]')]) {
            tab.click()
            await frames(3)
            for (const row of [...page.querySelectorAll<HTMLElement>('.ezco-mde-settings-row')].filter(drawn)) {
                const text = row.querySelector<HTMLElement>('.ezco-mde-settings-row-text')
                const control = [...(row.querySelector('.ezco-mde-settings-control')?.children ?? [])].filter(drawn)
                rows++
                found.push(
                    ...off(inner(row), [
                        ['its words', drawn(text) ? text.getBoundingClientRect() : null],
                        ...control.map((part): [string, Rect] => [`its control (${part.className.split(' ')[0]})`, part.getBoundingClientRect()]),
                    ], `${tab.textContent!.trim()}, “${row.querySelector('.ezco-mde-settings-label')?.textContent ?? ''}”`),
                )
            }
        }
        expect(found.join('\n')).toBe('')
        expect(rows).toBeGreaterThan(20)
    })
})
