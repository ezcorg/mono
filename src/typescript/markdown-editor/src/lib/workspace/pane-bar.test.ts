// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, type Workspace } from './index'
import { persistenceOf } from '../editor/extensions/filesystem'
import { frames, waitFor } from '../../test/utils'

/**
 * The pane bar's layout, measured in Chromium (mission 8, C): the strip of
 * tabs in a pane's head and in a code window, where each part stands and
 * what is painted. The workspace is mounted as a host mounts it.
 */

const FILES = {
    'a.md': '# A\n\nBefore.\n\n```ts\nconst a = 1\n```\n\n```css\n.b { color: red; }\n```\n\nAfter.\n',
    'b.md': '# B\n\nThe second note.\n',
}

let made: { workspace: Workspace; element: HTMLElement; vault: Vault }[] = []
afterEach(async () => {
    for (const { workspace, element, vault } of made.splice(0)) {
        workspace.destroy()
        element.remove()
        vault.close()
    }
})

async function open(files: Record<string, string> = FILES, path = 'a.md', size = { width: 1200, height: 600 }) {
    const vault = await Vault.open(memoryVfs(files), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${size.width}px`, height: `${size.height}px` })
    document.body.appendChild(element)
    const workspace = createWorkspace({
        element,
        open: path,
        editor: () => ({ fs: { fs: vault.fs, autoSave: true }, search: vault.search, files: vault.files, settings: false }),
    })
    made.push({ workspace, element, vault })
    const first = workspace.panes()[0]
    await waitFor(() => first.editor.getText().length > 0, 5000)
    await waitFor(() => !!bar(first.element)?.querySelector('.cm-toolbar-input'), 3000)
    return { workspace, element, vault }
}

/** A pane's shown tab's bar (a pane keeps a toolbar per tab). */
const bar = (pane: HTMLElement) => pane.querySelector<HTMLElement>('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden])')

/** The colour painted at (`x`, `y`) of the page, from a screenshot of
 *  `element` (the point inside it). */
async function pixelAt(element: HTMLElement, x: number, y: number): Promise<[number, number, number]> {
    const r = element.getBoundingClientRect()
    const shot = await page.screenshot({ element, base64: true, save: false }) as unknown as string | { base64: string }
    const base64 = typeof shot === 'string' ? shot : shot.base64
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    // The shot is of the element's box at the device's scale.
    const scale = bitmap.width / r.width
    const [red, green, blue] = context.getImageData(Math.floor((x - r.left) * scale), Math.floor((y - r.top) * scale), 1, 1).data
    return [red, green, blue]
}

// ==============================================================================
// C1. The shown first tab's hairline, whole
// ==============================================================================
//
// The shown tab (the field) stands a pixel to the inline-start of its icon
// column, so its hairline is where a tab's is; in a pane's head that pixel
// lay outside the strip, which clips (it scrolls sideways), and the shown
// first tab lost its left edge. Measured: its border box inside the strip's
// visible box, and its left hairline painted, with it shown and with
// another tab shown, the strip at scroll 0.

describe('The shown first tab', () => {
    /** The shown tab's border box against the strip's visible box, and the
     *  colour at its left hairline against the colour a pixel outside it. */
    async function edges(root: HTMLElement, head: HTMLElement) {
        const strip = root.querySelector<HTMLElement>('.cm-toolbar-strip')!
        const field = root.querySelector<HTMLElement>('.cm-toolbar-input-container')!
        expect(strip.scrollLeft).toBe(0)
        const s = strip.getBoundingClientRect()
        const f = field.getBoundingClientRect()
        const border = parseFloat(getComputedStyle(field).borderLeftWidth)
        expect(border).toBe(1)
        // The strip's visible box: its padding box (it clips there).
        const visible = { left: s.left + strip.clientLeft, right: s.left + strip.clientLeft + strip.clientWidth, top: s.top + strip.clientTop, bottom: s.top + strip.clientTop + strip.clientHeight }
        // Painted: the hairline's column differs from the surface beside it
        // (inside the tab, on its surface).
        const y = f.top + 12
        const line = await pixelAt(head, f.left + 0.5, y)
        const inside = await pixelAt(head, f.left + 3.5, y)
        const differs = line.some((c, i) => Math.abs(c - inside[i]) > 6)
        expect(differs, `hairline ${line} vs surface ${inside}`).toBe(true)
        expect(f.left).toBeGreaterThanOrEqual(visible.left)
        expect(f.right).toBeLessThanOrEqual(visible.right)
        expect(f.top).toBeGreaterThanOrEqual(visible.top)
        expect(f.bottom).toBeLessThanOrEqual(visible.bottom)
    }

    it('in a pane’s head: whole and painted, shown first, and first with another shown', async () => {
        const { workspace } = await open()
        const pane = workspace.panes()[0]
        const head = pane.element.querySelector<HTMLElement>('.ezco-mde-pane-head')!
        await frames(3)
        await edges(bar(pane.element)!, head)
        // Another tab shown: the first is a tab, its hairline its own.
        pane.tabs.open('b.md', { newTab: true })
        await waitFor(() => persistenceOf(pane.editor)?.options.filepath === 'b.md' && pane.editor.getText().includes('second'), 5000)
        await frames(3)
        const first = bar(pane.element)!.querySelector<HTMLElement>('.cm-toolbar-tabs-before > .cm-toolbar-tab')!
        const strip = bar(pane.element)!.querySelector<HTMLElement>('.cm-toolbar-strip')!
        strip.scrollLeft = 0
        await frames(2)
        const t = first.getBoundingClientRect()
        expect(t.left).toBeGreaterThanOrEqual(strip.getBoundingClientRect().left)
        const line = await pixelAt(head, t.left + 0.5, t.top + 12)
        const inside = await pixelAt(head, t.left + 3.5, t.top + 12)
        expect(line.some((c, i) => Math.abs(c - inside[i]) > 3), `hairline ${line} vs tint ${inside}`).toBe(true)
        // And back: the first shown again.
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await waitFor(() => pane.editor.getText().includes('Before.'), 5000)
        await frames(3)
        bar(pane.element)!.querySelector<HTMLElement>('.cm-toolbar-strip')!.scrollLeft = 0
        await frames(2)
        await edges(bar(pane.element)!, head)
    })

    it('in a code window: whole and painted, its gutter column kept', async () => {
        const { workspace, element } = await open()
        const pane = workspace.panes()[0]
        const fence = () => element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence]:not([data-tab-hidden="true"])')
        await waitFor(() => !!fence()?.querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)'), 5000)
        await frames(3)
        const window = fence()!
        await edges(window, window)
        expect(pane.tabs.tabs()).toHaveLength(1)
    })
})
