// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, createTabGroup, type Workspace } from './index'
import { persistenceOf } from '../editor/extensions/filesystem'
import { mod, waitFor } from '../../test/utils'

/**
 * The workspace (workspace.ts): panes of editors, each pane's tabs drawn by
 * codeblock's own strip in its editor's toolbar, the code window's look;
 * the keys; splits placed by logical properties (RTL); the last tab's rules.
 */

const FILES = {
    'a.md': '# A\n\nBefore.\n\n```ts\nconst a = 1\n```\n\n```css\n.b { color: red; }\n```\n\nAfter.\n',
    'b.md': '# B\n\nThe second note.\n',
    'c.md': '# C\n\nThe third.\n',
}

let made: { workspace: Workspace; element: HTMLElement; vault: Vault }[] = []
afterEach(async () => {
    for (const { workspace, element, vault } of made.splice(0)) {
        workspace.destroy()
        element.remove()
        vault.close()
    }
})

async function open(options: { dir?: 'rtl'; keys?: 'native'; path?: string | null } = {}) {
    const vault = await Vault.open(memoryVfs(FILES), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: '1200px', height: '700px' })
    if (options.dir) element.dir = options.dir
    document.body.appendChild(element)
    const workspace = createWorkspace({
        element,
        open: options.path === undefined ? 'a.md' : options.path,
        keys: options.keys,
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, search: vault.search, files: vault.files, settings: false }),
    })
    made.push({ workspace, element, vault })
    const first = workspace.panes()[0]
    if (options.path !== null) await waitFor(() => first.editor.getText().includes('Before.'), 5000)
    await waitFor(() => !!head(element, 0)?.querySelector('.cm-toolbar-input'), 3000)
    return { workspace, element, vault }
}

const panes = (element: HTMLElement) => [...element.querySelectorAll<HTMLElement>(':scope > .ezco-mde-pane')]
const head = (element: HTMLElement, i: number) => panes(element)[i]?.querySelector<HTMLElement>('.ezco-mde-pane-head')
const field = (element: HTMLElement, i: number) => head(element, i)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!
const strip = (element: HTMLElement, i: number) =>
    [...head(element, i)!.querySelectorAll<HTMLElement>('.cm-toolbar-tab, .cm-toolbar-input')].map((e) =>
        e.classList.contains('cm-toolbar-input') ? `[${(e as HTMLInputElement).value}]` : e.classList.contains('cm-toolbar-tab-add') ? '+' : e.querySelector('.cm-toolbar-tab-label')!.textContent,
    )

describe('A workspace’s tabs', () => {
    it('are a code window’s tabs: the same elements, classes and metrics', async () => {
        const { workspace, element } = await open()
        const pane = workspace.panes()[0]
        pane.tabs.open('b.md', { newTab: true })
        await waitFor(() => persistenceOf(pane.editor)?.options.filepath === 'b.md' && pane.editor.getText().includes('second'), 5000)
        // Back to a.md: its code window and the pane's strip side by side.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor.getText().includes('Before.'), 5000)
        const shownFence = () => element.querySelector<HTMLElement>('.cm-editor[data-fence]:not([data-tab-hidden="true"])')
        await waitFor(() => !!shownFence(), 5000)
        const fence = shownFence()!
        await waitFor(() => !!fence.querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)'), 3000)
        expect(strip(element, 0)).toEqual(['[a.md]', 'b.md', '+'])

        // The same parts, the same classes.
        const paneHead = head(element, 0)!
        const parts = (root: HTMLElement) => ({
            strip: root.querySelector('.cm-toolbar-strip')!.className,
            tab: root.querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)')!.className,
            tabParts: [...root.querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)')!.children].map((c) => c.className),
            add: root.querySelector('.cm-toolbar-tab-add')!.className,
            shown: [...root.querySelector('.cm-toolbar-input-container')!.children].map((c) => c.className),
        })
        expect(parts(paneHead)).toEqual(parts(fence))

        // The same metrics: the tabs' heights, edges, corners, type and the
        // columns the icons stand in.
        const metrics = (root: HTMLElement) => {
            const tab = root.querySelector<HTMLElement>('.cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)')!
            const shown = root.querySelector<HTMLElement>('.cm-toolbar-input-container')!
            const ts = getComputedStyle(tab)
            const ss = getComputedStyle(shown)
            const icon = tab.querySelector<HTMLElement>('.cm-toolbar-tab-icon')!
            const label = getComputedStyle(tab.querySelector<HTMLElement>('.cm-toolbar-tab-label')!)
            return {
                tabHeight: tab.getBoundingClientRect().height,
                tabRadius: ts.borderTopLeftRadius,
                tabBorder: [ts.borderTopWidth, ts.borderLeftWidth, ts.borderBottomWidth],
                tabOpacity: ts.opacity,
                shownHeight: shown.getBoundingClientRect().height,
                shownRadius: ss.borderTopLeftRadius,
                shownBorder: [ss.borderTopWidth, ss.borderBottomStyle],
                shownMarginBottom: ss.marginBottom,
                iconWidth: icon.getBoundingClientRect().width,
                labelPadding: label.paddingLeft,
                labelFont: [label.fontFamily, label.fontSize],
                addHeight: root.querySelector<HTMLElement>('.cm-toolbar-tab-add')!.getBoundingClientRect().height,
            }
        }
        const ours = metrics(paneHead)
        const theirs = metrics(fence)
        expect(ours).toEqual(theirs)
        expect(ours.tabHeight).toBe(28)
        expect(ours.shownHeight).toBe(31)
        // The tab after the shown one stands in the tabs' own 26px column.
        expect(ours.iconWidth).toBe(26)
    })

    it('opens a new empty tab by key, its field focused with the dropdown open; a file chosen there is the tab’s', async () => {
        const { workspace, element } = await open()
        const pane = workspace.panes()[0]
        pane.editor.commands.focus()
        await waitFor(() => pane.editor.view.hasFocus(), 2000)
        await userEvent.keyboard(mod('{Alt>}n{/Alt}'))
        await waitFor(() => pane.tabs.tabs().length === 2, 2000)
        expect(pane.tabs.active()?.path).toBeNull()
        await waitFor(() => document.activeElement === field(element, 0) && head(element, 0)!.querySelectorAll('.cm-search-results .cm-search-result').length > 0, 3000)
        await waitFor(() => persistenceOf(pane.editor)?.options.filepath == null, 3000)
        await userEvent.keyboard('c.md')
        await waitFor(() => [...head(element, 0)!.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent?.includes('c.md')), 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => pane.tabs.active()?.path === 'c.md' && pane.editor.getText().includes('The third'), 5000)
        expect(pane.tabs.tabs().map((t) => t.path)).toEqual(['a.md', 'c.md'])
    })

    it('closes the last tab of a pane with the pane; the last pane keeps an empty tab', async () => {
        const { workspace, element } = await open()
        const right = workspace.split('row')
        expect(panes(element)).toHaveLength(2)
        workspace.closeTab(undefined, right)
        await waitFor(() => panes(element).length === 1, 2000)
        expect(workspace.panes()).toHaveLength(1)
        // The first pane fills the room again, and nothing of the split is left.
        expect(panes(element)[0].getBoundingClientRect().width).toBe(1200)
        expect(element.querySelectorAll('.ezco-mde-split-handle')).toHaveLength(0)
        const only = workspace.panes()[0]
        workspace.closeTab(undefined, only)
        await waitFor(() => only.tabs.tabs().length === 1 && only.tabs.active()?.path === null && persistenceOf(only.editor)?.options.filepath == null, 3000)
        await waitFor(() => document.activeElement === field(element, 0), 3000)
    })
})

describe('A workspace’s splits', () => {
    it('halve a pane by key, the new pane after it with its field open; right of it in LTR', async () => {
        const { workspace, element } = await open()
        workspace.panes()[0].editor.commands.focus()
        await waitFor(() => workspace.panes()[0].editor.view.hasFocus(), 2000)
        await userEvent.keyboard(mod('\\'))
        await waitFor(() => panes(element).length === 2, 2000)
        const [a, b] = panes(element).map((p) => p.getBoundingClientRect())
        expect([a.width, b.width]).toEqual([600, 600])
        expect(b.left).toBe(a.right)
        await waitFor(() => document.activeElement === field(element, 1), 3000)
        expect(workspace.focused()).toBe(workspace.panes()[1])
        // Down from the new pane: it is halved, stacked.
        await userEvent.keyboard(mod('{Shift>}\\{/Shift}'))
        await waitFor(() => panes(element).length === 3, 2000)
        const [, top, bottom] = panes(element).map((p) => p.getBoundingClientRect())
        expect([top.left, top.width, bottom.left, bottom.width]).toEqual([600, 600, 600, 600])
        expect(bottom.top).toBe(top.bottom)
        expect(workspace.state().splits.map((s) => [s.direction, s.fraction])).toEqual([['row', 0.5], ['column', 0.5]])
    })

    it('put the new pane inline-end: left of the first in a right-to-left page, and the handle drags the same way', async () => {
        const { workspace, element } = await open({ dir: 'rtl' })
        workspace.split('row')
        await waitFor(() => panes(element).length === 2, 2000)
        const [a, b] = panes(element).map((p) => p.getBoundingClientRect())
        expect(a.left).toBe(600)
        expect(b.right).toBe(600)
        // The handle dragged towards the inline end (left in RTL) grows the first pane.
        const handle = element.querySelector<HTMLElement>('.ezco-mde-split-handle')!
        const h = handle.getBoundingClientRect()
        const y = h.top + h.height / 2
        const at = (x: number, type: string) => handle.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, button: 0, isPrimary: true }))
        // (No pointer capture for a synthetic pointer: the events go to the handle.)
        handle.setPointerCapture = () => {}
        at(h.left + h.width / 2, 'pointerdown')
        at(element.getBoundingClientRect().left + 360, 'pointermove')
        at(element.getBoundingClientRect().left + 360, 'pointerup')
        expect(workspace.state().splits[0].fraction).toBeCloseTo(0.7, 2)
        expect(panes(element)[0].getBoundingClientRect().width).toBeCloseTo(840, 0)
    })

    it('take the native keys in a native host: Mod-t a new tab, Mod-w closes it', async () => {
        const { workspace } = await open({ keys: 'native' })
        const pane = workspace.panes()[0]
        pane.editor.commands.focus()
        await waitFor(() => pane.editor.view.hasFocus(), 2000)
        await userEvent.keyboard(mod('t'))
        await waitFor(() => pane.tabs.tabs().length === 2, 2000)
        await userEvent.keyboard(mod('w'))
        await waitFor(() => pane.tabs.tabs().length === 1 && pane.tabs.active()?.path === 'a.md', 3000)
    })
})

describe('The default tab model', () => {
    it('opens after the shown tab, shows the next one when the shown closes, and moves', () => {
        const group = createTabGroup({ id: 'g' })
        const events: string[] = []
        group.subscribe((e) => events.push(`${e.type}:${e.tab.path}`))
        const a = group.open('a.md')
        const b = group.open('b.md', { newTab: true })
        group.activate(a.id)
        const c = group.open('c.md', { newTab: true })
        expect(group.tabs().map((t) => t.path)).toEqual(['a.md', 'c.md', 'b.md'])
        group.open('d.md')
        expect(group.tabs().map((t) => t.path)).toEqual(['a.md', 'd.md', 'b.md'])
        expect(c.title).toBe('d.md')
        group.close(c.id)
        expect(group.active()).toBe(b)
        group.move(b.id, 0)
        expect(group.tabs().map((t) => t.path)).toEqual(['b.md', 'a.md'])
        group.close(b.id)
        expect(group.active()).toBe(a)
        expect(events).toEqual(['open:a.md', 'activate:a.md', 'open:b.md', 'activate:b.md', 'activate:a.md', 'open:c.md', 'activate:c.md', 'change:d.md', 'close:d.md', 'activate:b.md', 'move:b.md', 'close:b.md', 'activate:a.md'])
    })
})
