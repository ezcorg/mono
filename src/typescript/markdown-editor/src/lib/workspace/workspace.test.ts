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
    'd.md': '# D\n\nA [link](https://example.org/d) in it.\n',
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
    if (options.path === undefined) await waitFor(() => first.editor.getText().includes('Before.'), 5000)
    else if (options.path !== null) await waitFor(() => first.editor.getText().length > 0, 5000)
    await waitFor(() => !!head(element, 0)?.querySelector('.cm-toolbar-input'), 3000)
    return { workspace, element, vault }
}

const panes = (element: HTMLElement) => [...element.querySelectorAll<HTMLElement>(':scope > .ezco-mde-pane')]
/** Pane `i`'s shown tab's bar in its head (a pane keeps a toolbar per tab). */
const head = (element: HTMLElement, i: number) => panes(element)[i]?.querySelector<HTMLElement>('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])')
const field = (element: HTMLElement, i: number) => head(element, i)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!
const strip = (element: HTMLElement, i: number) =>
    [...head(element, i)!.querySelectorAll<HTMLElement>('.cm-toolbar-tab, .cm-toolbar-input')].map((e) =>
        e.classList.contains('cm-toolbar-input') ? `[${(e as HTMLInputElement).value}]` : e.classList.contains('cm-toolbar-tab-add') ? '+' : e.querySelector('.cm-toolbar-tab-label')!.textContent,
    )

describe('A file the host opens in an empty tab', () => {
    it('answers the tab’s question: the tab named, its list put away, the focus in the note', async () => {
        // An empty first tab asks what to open (its field focused, its
        // list shown); `workspace.open` then opens a file in it, as a host
        // does once its vault is ready. The field once stayed empty with
        // its list over the note that had loaded under it.
        const { workspace, element } = await open({ path: null })
        const input = field(element, 0)
        await waitFor(() => document.activeElement === input && !!head(element, 0)!.querySelector('.cm-search-result'), 5000)
        expect(input.value).toBe('')
        workspace.open('b.md')
        const pane = workspace.panes()[0]
        await waitFor(() => pane.editor.getText().includes('second'), 5000)
        await waitFor(() => pane.editor.view.hasFocus(), 3000)
        await waitFor(() => input.value === 'b.md', 3000)
        expect(head(element, 0)!.querySelector('.cm-search-result')).toBeNull()
        expect(strip(element, 0)).toEqual(['[b.md]', '+'])
        // What is being typed in the field is not taken from it.
        workspace.newTab()
        await waitFor(() => workspace.state().groups[0].tabs.length === 2 && document.activeElement === field(element, 0), 5000)
        await userEvent.keyboard('c.')
        workspace.open('a.md')
        await waitFor(() => workspace.panes()[0].editor.getText().includes('Before.'), 5000)
        expect(document.activeElement).toBe(field(element, 0))
        expect(field(element, 0).value).toBe('c.')
    })
})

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
        // A code window's tabs stand on its bar's floor, the shown one
        // joined to the code across the hairline; a pane's are boxes on
        // the row's centre line, equal air over and under (mission 11,
        // A6). What the two differ in is said here, and nothing else.
        const standing = { tabHeight: 28, tabRadius: '7px', tabBorder: ['1px', '1px', '0px'], shownHeight: 31, shownRadius: '7px', shownBorder: ['1px', 'none'], shownMarginBottom: '-1px', addHeight: theirs.addHeight }
        const centred = { tabHeight: 26, tabRadius: '6px', tabBorder: ['1px', '1px', '1px'], shownHeight: 26, shownRadius: '6px', shownBorder: ['1px', 'solid'], shownMarginBottom: '0px', addHeight: 22 }
        expect(theirs).toEqual({ ...theirs, ...standing })
        expect(ours).toEqual({ ...theirs, ...centred })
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

describe('A hidden tab', () => {
    /** The popovers drawn on the page (tippy's roots, on <body>). */
    const floating = () => [...document.querySelectorAll<HTMLElement>('[data-tippy-root]')].filter((el) => el.isConnected && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().height > 0)

    // Each of the note's floating chrome opened in d.md's tab, then the
    // other tab shown: nothing of d.md's stays on the page, and its note is
    // as it was (a press on a menu left there edited the hidden note).
    const cases: [string, (editor: import('../editor/index').MarkdownEditor) => Promise<void>][] = [
        ['the slash menu', async () => { await userEvent.keyboard('{Enter}/') }],
        ['the emoji picker', async () => { await userEvent.keyboard(' :smi') }],
        // (Its button stands in the editor's box; its menu floats.)
        ['the selection menu', async (editor) => {
            await userEvent.keyboard('{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}')
            const button = () => (editor.options.element as HTMLElement).querySelector<HTMLElement>('.ezco-mde-selection-menu-btn')
            await waitFor(() => !!button() && button()!.getBoundingClientRect().width > 0, 3000)
            // (Pressed by the DOM: the button slides in, never "stable" for a
            // pointer press while the selection is read.)
            button()!.click()
        }],
        ['the block menu', async () => { await userEvent.keyboard(mod('/')) }],
        ['the link popover', async (editor) => { await userEvent.click(editor.view.dom.querySelector('a')!) }],
    ]
    for (const [what, act] of cases) {
        it(`takes ${what} with it`, async () => {
            const { workspace } = await open({ path: 'd.md' })
            const pane = workspace.panes()[0]
            const editor = pane.editor
            editor.commands.focus('end')
            await waitFor(() => editor.view.hasFocus(), 2000)
            const before = floating().length
            await act(editor)
            await waitFor(() => floating().length > before, 3000).catch(() => { throw new Error(`none opened; roots: ${document.querySelectorAll("[data-tippy-root]").length}, menus: ${document.querySelectorAll(".ezco-mde-selection-menu").length}`) })
            const text = editor.storage.markdown.getMarkdown()
            workspace.open('b.md', { newTab: true })
            await waitFor(() => pane.editor !== editor && pane.editor.getText().includes('second'), 5000)
            await waitFor(() => floating().length === 0, 2000).catch(() => { throw new Error(`left: ${floating().map((e) => (e.querySelector(".tippy-content")?.firstElementChild?.className ?? "") + " " + e.textContent.slice(0, 80)).join(" | ")}`) })
            expect(editor.storage.markdown.getMarkdown()).toBe(text)
        })
    }
})

describe('The default tab model', () => {
    it('opens at the end, shows the next one when the shown closes, and moves', () => {
        const group = createTabGroup({ id: 'g' })
        const events: string[] = []
        group.subscribe((e) => events.push(`${e.type}:${e.tab.path}`))
        const a = group.open('a.md')
        const b = group.open('b.md', { newTab: true })
        group.activate(a.id)
        const c = group.open('c.md', { newTab: true })
        // At the end, though a.md is shown (m5-tabs-2.md).
        expect(group.tabs().map((t) => t.path)).toEqual(['a.md', 'b.md', 'c.md'])
        group.open('d.md')
        expect(group.tabs().map((t) => t.path)).toEqual(['a.md', 'b.md', 'd.md'])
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
