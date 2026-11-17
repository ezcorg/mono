// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { createWorkspace, createTabGroup, type TabGroup, type Workspace } from './index'
import { persistenceOf } from '../editor/extensions/filesystem'
import { userEvent } from 'vitest/browser'
import { frames, waitFor } from '../../test/utils'
// The demo's own sheet: C2 measures the demo's title bar as it is laid out.
import '../../App.css'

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
        // (No border: its rect, whose width is not rounded as `clientWidth`.)
        expect(strip.clientLeft).toBe(0)
        const visible = { left: s.left, right: s.right, top: s.top, bottom: s.bottom }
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

// ==============================================================================
// C6. The pane bar when there is no room
// ==============================================================================
//
// The lead's design: (a) room for all, tabs at their natural width, a label
// capped at 22ch; (b) not enough, the tabs that are not the field shrink
// together to a floor (icon, four characters, close), the field last to a
// higher one (fourteen characters, or the strip's width); (c) every tab at
// its floor, the strip scrolls, the shown tab wholly in view. "+" stands
// after the strip, never over a tab; the reserved insets stay clear.
// Measured at five widths, five sets of tabs, the shown tab first, in the
// middle and last, the demo's insets and none, one pane and two.

const LONG = 'the quarterly planning notes for the editor team, with every decision we took and why we took it, in order of when.md'
const SETS: Record<string, string[]> = {
    short: ['a.md'],
    long: [LONG],
    mixed: ['notes.md', 'a rather longer file name.md', 'x.ts'],
    eight: ['alpha.md', 'beta notes.md', 'gamma.ts', 'delta.md', 'epsilon readme.md', 'zeta.css', 'eta.md', 'theta.md'],
    twenty: Array.from({ length: 20 }, (_, i) => `note ${i + 1} of twenty.md`),
}
/** The demo's insets (App.css): the lights' 72px, the switch's 98px. */
const DEMO_INSETS = { start: 72, end: 98 }

/** A workspace in `chrome: 'window'` whose panes come with `sets` (one
 *  per pane, in order) already open, `shown` the index shown in each. */
async function openWith(sets: string[][], shown: (count: number) => number, width: number, insets: { start: number; end: number } | null) {
    const files: Record<string, string> = {}
    for (const set of sets) for (const path of set) files[path] = `# ${path}\n`
    const vault = await Vault.open(memoryVfs(files), { watch: false })
    const element = document.createElement('div')
    Object.assign(element.style, { width: `${width}px`, height: '400px' })
    if (insets) {
        element.style.setProperty('--ezco-mde-head-inset-start', `${insets.start}px`)
        element.style.setProperty('--ezco-mde-head-inset-end', `${insets.end}px`)
    }
    document.body.appendChild(element)
    const queue = [...sets]
    const groups: TabGroup[] = []
    const workspace = createWorkspace({
        element,
        chrome: 'window',
        tabs: (init) => {
            // The pane comes with its tabs (a host's model, restored).
            const group = createTabGroup(init)
            const set = queue.shift() ?? []
            for (const path of set) group.open(path, { newTab: true })
            if (set.length) group.activate(group.tabs()[shown(set.length)].id)
            groups.push(group)
            return group
        },
        editor: () => ({ fs: { fs: vault.fs, autoSave: false }, search: vault.search, files: vault.files, settings: false }),
    })
    made.push({ workspace, element, vault })
    for (let i = 1; i < sets.length; i++) workspace.split('row', workspace.panes()[i - 1])
    for (const pane of workspace.panes()) {
        await waitFor(() => !!bar(pane.element)?.querySelector('.cm-toolbar-input') && persistenceOf(pane.editor)?.options.filepath === pane.tabs.active()?.path, 5000)
    }
    // A split's new pane opens its field: put the focus away, as at rest.
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    await settled(element)
    return { workspace, element }
}

/** Every bar laid out and still: the strips' scroll and every tab's box
 *  the same over two looks a few frames apart (the strip settles a frame
 *  after a change and once more after 80 ms). */
async function settled(element: HTMLElement) {
    const look = () => JSON.stringify([...element.querySelectorAll<HTMLElement>('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-strip')].map((strip) => [strip.scrollLeft, strip.className, [...strip.parentElement!.querySelectorAll('.cm-toolbar-tab, .cm-toolbar-input-container')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.width] })]))
    let last = ''
    await waitFor(async () => {
        await frames(4)
        await new Promise((r) => setTimeout(r, 100))
        const now = look()
        const same = now === last
        last = now
        return same
    }, 30000)
}

type Box = { left: number; right: number; top: number; bottom: number }
const boxOf = (e: Element): Box => {
    const r = e.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
}
const EPS = 0.5
const meets = (a: Box, b: Box) => a.left < b.right - EPS && b.left < a.right - EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS
const clip = (a: Box, b: Box): Box | null => {
    const c = { left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) }
    return c.right - c.left > EPS && c.bottom - c.top > EPS ? c : null
}
const inside = (a: Box, b: Box) => a.left >= b.left - EPS && a.right <= b.right + EPS && a.top >= b.top - EPS && a.bottom <= b.bottom + EPS

/** The width of `n` characters in `el`'s font. */
function chars(el: Element, n: number): number {
    const probe = document.createElement('span')
    probe.textContent = '0'.repeat(n)
    const cs = getComputedStyle(el)
    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', font: cs.font, letterSpacing: cs.letterSpacing })
    document.body.appendChild(probe)
    const w = probe.getBoundingClientRect().width
    probe.remove()
    return w
}

/** A part's natural width: what it holds less its text, plus the text's
 *  whole width (measured on the text, whatever is drawn). */
function natural(box: HTMLElement, text: HTMLElement): { width: number; rest: number; pad: number; text: number } {
    const cs = getComputedStyle(text)
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
    let textWidth: number
    if (text instanceof HTMLInputElement) {
        const probe = document.createElement('span')
        probe.textContent = text.value || text.placeholder
        Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', font: cs.font, letterSpacing: cs.letterSpacing })
        document.body.appendChild(probe)
        // Being typed in or empty, the field keeps room to type (its own
        // `min-width`).
        textWidth = Math.max(probe.getBoundingClientRect().width, (parseFloat(cs.minWidth) || 0) - pad)
        probe.remove()
    } else {
        const range = document.createRange()
        range.selectNodeContents(text)
        textWidth = range.getBoundingClientRect().width
    }
    const rest = box.getBoundingClientRect().width - text.getBoundingClientRect().width
    return { width: rest + pad + textWidth, rest, pad, text: textWidth }
}

/** What is wrong with the bars of `element`, by the design's rules. */
function problemsIn(element: HTMLElement, insets: { start: number; end: number } | null, where: string): string[] {
    const problems: string[] = []
    const say = (what: string) => problems.push(`${where}: ${what}`)
    for (const pane of element.querySelectorAll<HTMLElement>(':scope > .ezco-mde-pane')) {
        const head = pane.querySelector<HTMLElement>(':scope > .ezco-mde-pane-head')!
        const b = bar(pane)!
        const strip = b.querySelector<HTMLElement>('.cm-toolbar-strip')!
        const add = b.querySelector<HTMLElement>('.cm-toolbar-tab-add')!
        const field = b.querySelector<HTMLElement>('.cm-toolbar-input-container')!
        const input = field.querySelector<HTMLInputElement>('.cm-toolbar-input')!
        const tabs = [...strip.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')]
        const s = boxOf(strip)
        const visible: Box = s
        const h = boxOf(head)
        // "+" is outside the strip, after it.
        if (strip.contains(add)) say('"+" inside the strip')
        // The parts, in order: the tabs and the field.
        const parts: { el: HTMLElement; box: Box; field: boolean }[] = [
            ...tabs.map((el) => ({ el, box: boxOf(el), field: false })),
            { el: field, box: boxOf(field), field: true },
        ]
        for (let i = 0; i < parts.length; i++) {
            for (let j = i + 1; j < parts.length; j++) if (meets(parts[i].box, parts[j].box)) say(`tabs ${i} and ${j} overlap`)
        }
        const a = boxOf(add)
        if (!inside(a, h)) say('"+" outside the bar')
        for (const part of parts) {
            const seen = clip(part.box, visible)
            if (seen && meets(seen, a)) say(`"+" over ${part.field ? 'the field' : part.el.title}`)
        }
        // The reserved room at a top pane's ends.
        const edges = pane.dataset.edges ?? ''
        if (insets && edges.includes('top')) {
            const reserved: Box[] = []
            if (edges.includes('start')) reserved.push({ left: h.left, right: h.left + insets.start, top: h.top, bottom: h.bottom })
            if (edges.includes('end')) reserved.push({ left: h.right - insets.end, right: h.right, top: h.top, bottom: h.bottom })
            for (const r of reserved) {
                if (meets(r, a)) say('"+" in the reserved room')
                if (meets(r, visible)) say('the strip in the reserved room')
                for (const part of parts) {
                    const seen = clip(part.box, visible)
                    if (seen && meets(r, seen)) say('a tab in the reserved room')
                }
            }
        }
        // The shown tab wholly in view.
        if (!inside(boxOf(field), visible)) say(`the field not wholly in view (${JSON.stringify(boxOf(field))} in ${JSON.stringify(visible)})`)
        // Floors: never narrower; and overflow only with every tab at it.
        // Four characters and the ellipsis (H8), a pixel spare.
        const pad4 = (el: HTMLElement) => chars(el, 5) + 1
        let allAtFloor = true
        const above: string[] = []
        for (const tab of tabs) {
            const label = tab.querySelector<HTMLElement>('.cm-toolbar-tab-label')!
            const n = natural(tab, label)
            const floor = Math.min(n.width, n.rest + n.pad + pad4(label))
            const w = tab.getBoundingClientRect().width
            if (w < floor - EPS) say(`${tab.title} under its floor (${w} < ${floor})`)
            if (w > floor + 1.5) {
                allAtFloor = false
                above.push(`${tab.title} ${w.toFixed(1)} > ${floor.toFixed(1)}`)
            }
            // A label cut shows an ellipsis.
            if (label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow !== 'ellipsis') say(`${tab.title} cut without an ellipsis`)
        }
        const fn = natural(field, input)
        // Capped at the strip less its two fades (H2).
        const fieldFloor = Math.min(fn.width, fn.rest + fn.pad + chars(input, 14), strip.getBoundingClientRect().width - parseFloat(getComputedStyle(strip).paddingLeft) - parseFloat(getComputedStyle(strip).paddingRight) - 32)
        const fw = field.getBoundingClientRect().width
        if (fw < fieldFloor - EPS) say(`the field under its floor (${fw} < ${fieldFloor})`)
        if (fw > fieldFloor + 1.5) {
            allAtFloor = false
            above.push(`the field ${fw.toFixed(1)} > ${fieldFloor.toFixed(1)}`)
        }
        if (input.scrollWidth > input.clientWidth && getComputedStyle(input).textOverflow !== 'ellipsis') say('the field cut without an ellipsis')
        // Stage (a): with room left in the bar after "+", no name is cut.
        const panel = strip.parentElement!
        const room = panel.getBoundingClientRect().right - a.right
        if (room > 1) {
            for (const label of [...strip.querySelectorAll<HTMLElement>('.cm-toolbar-tab-label'), input]) {
                // (A name at its 22ch cap is cut by design.)
                const capped = label.getBoundingClientRect().width >= parseFloat(getComputedStyle(label).maxWidth) - 0.5
                if (label.scrollWidth > label.clientWidth && !capped && (label !== input || !label.matches(':focus'))) say(`"${label instanceof HTMLInputElement ? label.value : label.textContent}" cut with ${room.toFixed(1)}px to spare`)
            }
        }
        if (strip.scrollWidth > strip.clientWidth + 1 && !allAtFloor) say(`the strip scrolls (${strip.scrollWidth} > ${strip.clientWidth}) before every tab is at its floor (${above.join(', ')})`)
    }
    return problems
}

describe('The pane bar with little room', () => {
    const WIDTHS = [1400, 1000, 700, 480, 360]
    const SHOWN: Record<string, (n: number) => number> = { first: () => 0, middle: (n) => Math.floor(n / 2), last: (n) => n - 1 }

    for (const [setName, set] of Object.entries(SETS)) {
        it(`one pane, ${setName}: every width, the shown tab first, in the middle and last, with the demo's insets and none`, async () => {
            const problems: string[] = []
            for (const [shownName, shown] of Object.entries(SHOWN)) {
                if (set.length === 1 && shownName !== 'first') continue
                for (const insets of [DEMO_INSETS, null]) {
                    const { element } = await openWith([set], shown, WIDTHS[0], insets)
                    for (const width of WIDTHS) {
                        element.style.width = `${width}px`
                        await settled(element)
                        problems.push(...problemsIn(element, insets, `${width}px, ${shownName}, ${insets ? 'insets' : 'no insets'}`))
                    }
                    const done = made.pop()!
                    done.workspace.destroy()
                    done.element.remove()
                    done.vault.close()
                }
            }
            expect(problems).toEqual([])
        }, 180_000)
    }

    for (const width of [1000, 700]) {
        it(`two panes side by side at ${width}px: eight and three, the shown tab last`, async () => {
            const problems: string[] = []
            for (const insets of [DEMO_INSETS, null]) {
                const { element } = await openWith([SETS.eight, SETS.mixed], SHOWN.last, width, insets)
                expect(element.querySelectorAll(':scope > .ezco-mde-pane')).toHaveLength(2)
                problems.push(...problemsIn(element, insets, `${width}px, ${insets ? 'insets' : 'no insets'}`))
                const done = made.pop()!
                done.workspace.destroy()
                done.element.remove()
                done.vault.close()
            }
            expect(problems).toEqual([])
        }, 60_000)
    }

    it('keeps the shown tab in view when a tab opens, and a long path typed in the field scrolls inside it, never under "+" (480px)', async () => {
        const { workspace, element } = await openWith([SETS.eight], SHOWN.first, 480, DEMO_INSETS)
        const pane = workspace.panes()[0]
        pane.tabs.open('theta.md', { newTab: false })
        // A new tab at the end, shown: in view.
        pane.tabs.open(null, { newTab: true })
        await waitFor(() => !!bar(pane.element)?.querySelector('.cm-toolbar-input') && document.activeElement === bar(pane.element)!.querySelector('.cm-toolbar-input'), 5000)
        await settled(element)
        expect(problemsIn(element, DEMO_INSETS, 'a new tab')).toEqual([])
        const input = bar(pane.element)!.querySelector<HTMLInputElement>('.cm-toolbar-input')!
        await userEvent.keyboard('notes/projects/2026/the quarterly planning notes for the editor team with every decision')
        await settled(element)
        expect(input.value.length).toBeGreaterThan(60)
        // Scrolls inside the field: its text wider than it.
        expect(input.scrollWidth).toBeGreaterThan(input.clientWidth)
        expect(problemsIn(element, DEMO_INSETS, 'typing')).toEqual([])
        await userEvent.keyboard('{Escape}')
    }, 60_000)

    it('fades an end of the strip only while there is more past it', async () => {
        const { workspace, element } = await openWith([SETS.twenty], SHOWN.middle, 700, null)
        const strip = bar(workspace.panes()[0].element)!.querySelector<HTMLElement>('.cm-toolbar-strip')!
        expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth)
        expect(strip.classList.contains('cm-toolbar-strip-more-left')).toBe(true)
        expect(strip.classList.contains('cm-toolbar-strip-more-right')).toBe(true)
        expect(getComputedStyle(strip).maskImage).toContain('linear-gradient')
        // Both ends: one mask fading both.
        expect(getComputedStyle(strip).maskImage).toMatch(/^linear-gradient\(to right,.*100%/)
        strip.scrollLeft = 0
        await waitFor(() => !strip.classList.contains('cm-toolbar-strip-more-left'), 3000)
        expect(strip.classList.contains('cm-toolbar-strip-more-right')).toBe(true)
        // The end only (critique C+D 4: each one-end mask asserted, not
        // only the both-ends one).
        expect(getComputedStyle(strip).maskImage).toMatch(/^linear-gradient\(to left,/)
        strip.scrollLeft = strip.scrollWidth
        await waitFor(() => !strip.classList.contains('cm-toolbar-strip-more-right'), 3000)
        expect(strip.classList.contains('cm-toolbar-strip-more-left')).toBe(true)
        // The start only.
        const start = getComputedStyle(strip).maskImage
        expect(start).toMatch(/^linear-gradient\(to right,/)
        expect(start).not.toContain('100%')
        // Wide: nothing past either end, no fade.
        element.style.width = '6000px'
        await settled(element)
        expect(strip.scrollWidth).toBeLessThanOrEqual(strip.clientWidth)
        expect(getComputedStyle(strip).maskImage).toBe('none')
    }, 60_000)
})

// ==============================================================================
// C2. One centre line: the tabs' names, the traffic lights, the theme switch
// ==============================================================================
//
// In the demo's title bar (`?tabs`: the top panes' heads under the bar's
// lights and switch), the tabs' names (their text, a Range over it; the
// field's text, its content box) and the lights' and the switch's centres
// are one line, within half a pixel. Before: the lights and the switch at
// 20px down the 40px bar, the names at 25px (the tabs stand on the bar's
// floor), 5px apart. The demo's own window, built as App.tsx builds it,
// in its sheet (App.css).

describe('The demo’s title bar', () => {
    it('has the tabs’ names, the lights and the theme switch on one centre line', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.md': '# A\n', 'b note.md': '# B\n', 'c.ts': 'const c = 1\n' }), { watch: false })
        const window = document.createElement('div')
        window.className = 'mac-window mac-window--tabs'
        Object.assign(window.style, { width: '1000px', height: '400px' })
        window.innerHTML = `
            <div class="mac-titlebar">
                <span class="mac-lights" aria-hidden="true"><span class="mac-light mac-light--close"></span><span class="mac-light mac-light--min"></span><span class="mac-light mac-light--max"></span></span>
                <div class="mac-titlebar-toolbar"></div>
                <div class="theme-toggle" role="radiogroup"><button type="button"><span>☀</span></button><button type="button" class="is-active"><span>◐</span></button><button type="button"><span>☾</span></button></div>
            </div>
            <div class="mac-workspace"></div>`
        document.body.appendChild(window)
        const element = window.querySelector<HTMLElement>('.mac-workspace')!
        const workspace = createWorkspace({
            element,
            chrome: 'window',
            open: 'a.md',
            editor: () => ({ fs: { fs: vault.fs, autoSave: false }, search: vault.search, files: vault.files, settings: false }),
        })
        made.push({ workspace, element: window, vault })
        const pane = workspace.panes()[0]
        await waitFor(() => pane.editor.getText().includes('A'), 5000)
        pane.tabs.open('b note.md', { newTab: true })
        pane.tabs.open('c.ts', { newTab: true })
        pane.tabs.activate(pane.tabs.tabs()[1].id)
        await waitFor(() => persistenceOf(pane.editor)?.options.filepath === 'b note.md', 5000)
        ;(document.activeElement as HTMLElement | null)?.blur?.()
        await settled(element)

        const mid = (r: { top: number; height: number }) => r.top + r.height / 2
        const lights = [...window.querySelectorAll('.mac-light')].map((l) => mid(l.getBoundingClientRect()))
        const toggle = mid(window.querySelector('.theme-toggle')!.getBoundingClientRect())
        const b = bar(pane.element)!
        const names = [...b.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add) > .cm-toolbar-tab-label')].map((label) => {
            const range = document.createRange()
            range.selectNodeContents(label)
            return mid(range.getBoundingClientRect())
        })
        expect(names).toHaveLength(2)
        // The field's text: its content box (an input has no text node).
        const input = b.querySelector<HTMLInputElement>('.cm-toolbar-input')!
        const r = input.getBoundingClientRect()
        const cs = getComputedStyle(input)
        const top = r.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop)
        const bottom = r.bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom)
        const field = (top + bottom) / 2
        const line = { lights, toggle, names, field }
        const all = [...lights, toggle, ...names, field]
        expect(Math.max(...all) - Math.min(...all), JSON.stringify(line)).toBeLessThanOrEqual(0.5)
    })
})

// ==============================================================================
// m8 D3: nothing over the note holds the wheel on the main thread
// ==============================================================================
//
// A non-passive `wheel` listener makes its element a region whose wheel
// events the page must see before anything scrolls: the browser cannot
// scroll on its own thread there. Every code window's tab strip had one
// (to turn the wheel into its sideways scroll), though a fence's strip
// almost never overflows. It is there now only while its strip overflows.

describe('The wheel over the note', () => {
    /** Non-passive wheel listeners added and not removed, by element. */
    function watchWheel() {
        const live = new Map<EventTarget, number>()
        const add = EventTarget.prototype.addEventListener
        const remove = EventTarget.prototype.removeEventListener
        const passive = (o: unknown) => typeof o === 'object' && o !== null && !!(o as AddEventListenerOptions).passive
        EventTarget.prototype.addEventListener = function (type: string, listener: any, options?: any) {
            if (type === 'wheel' && !passive(options)) live.set(this, (live.get(this) ?? 0) + 1)
            return add.call(this, type, listener, options)
        }
        EventTarget.prototype.removeEventListener = function (type: string, listener: any, options?: any) {
            if (type === 'wheel' && live.has(this)) live.set(this, Math.max(0, live.get(this)! - 1))
            return remove.call(this, type, listener, options)
        }
        return {
            within: (root: Element) => [...live].filter(([target, n]) => n > 0 && target instanceof Node && root.contains(target)).map(([target]) => (target as Element).className),
            stop: () => {
                EventTarget.prototype.addEventListener = add
                EventTarget.prototype.removeEventListener = remove
            },
        }
    }

    it('has no non-passive wheel listener inside a pane’s scroller (code windows with tabs included); an overflowing strip still scrolls sideways by the wheel', async () => {
        const watch = watchWheel()
        try {
            const many: Record<string, string> = { ...FILES }
            for (let i = 0; i < 20; i++) many[`note ${i} with a longer name.md`] = `# ${i}\n`
            const { workspace, element } = await open(many, 'a.md', { width: 700, height: 500 })
            const pane = workspace.panes()[0]
            await waitFor(() => !!pane.element.querySelector('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence] .cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)'), 5000)
            // The fence's strip settled (critique C+D 9: a state, not a
            // fixed wait): its tabs measured, which its settle does with
            // its edge marks and wheel listener.
            const fenceTab = () => pane.element.querySelector<HTMLElement>('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence] .cm-toolbar-tabs-after .cm-toolbar-tab:not(.cm-toolbar-tab-add)')
            await waitFor(() => !!fenceTab()?.style.getPropertyValue('--cm-tab-natural'), 5000)
            await frames(2)
            const body = pane.element.querySelector('.ezco-mde-pane-body:not([hidden])')!
            expect(watch.within(body)).toEqual([])
            // Twenty tabs: the head's strip overflows, and the wheel turns it.
            for (const name of Object.keys(many).filter((n) => n.startsWith('note '))) pane.tabs.open(name, { newTab: true })
            await waitFor(() => persistenceOf(pane.editor)?.options.filepath === 'note 19 with a longer name.md', 10000)
            const strip = bar(pane.element)!.querySelector<HTMLElement>('.cm-toolbar-strip')!
            await waitFor(() => strip.scrollWidth > strip.clientWidth && strip.classList.contains('cm-toolbar-strip-more-left'), 5000)
            await frames(4)
            const before = strip.scrollLeft
            strip.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }))
            expect(strip.scrollLeft).toBeLessThan(before)
            const head = pane.element.querySelector('.ezco-mde-pane-head')!
            expect(watch.within(head)).toContain('cm-toolbar-strip cm-toolbar-strip-more-left')
            // Critique C+D 3: room for every tab again, the strip no longer
            // overflows, and its wheel listener comes off.
            element.style.width = '8000px'
            await waitFor(() => strip.scrollWidth <= strip.clientWidth && !strip.classList.contains('cm-toolbar-strip-more-left') && !strip.classList.contains('cm-toolbar-strip-more-right'), 5000)
            await waitFor(() => watch.within(head).length === 0, 5000).catch(() => {})
            expect(watch.within(head)).toEqual([])
        } finally {
            watch.stop()
        }
    }, 60_000)
})

// Host review H2: at a phone's width the shown tab was as wide as the
// strip, the reveal kept no room for the fade, and the start's fade drew
// over the shown tab's left hairline (C1's defect back at 360px). The
// shown tab is never under a fade: its hairline painted at 360 and 480.
describe('The shown tab at narrow widths', () => {
    for (const width of [360, 480]) {
        it(`keeps its left hairline painted, clear of the fades, at ${width}px`, async () => {
            const { workspace, element } = await openWith([['test.md', 'a short one.md', 'example of a longer name.ts']], (n: number) => n - 1, width, DEMO_INSETS)
            const pane = workspace.panes()[0]
            const b = bar(pane.element)!
            const strip = b.querySelector<HTMLElement>('.cm-toolbar-strip')!
            expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth)
            const field = b.querySelector<HTMLElement>('.cm-toolbar-input-container')!
            const f = field.getBoundingClientRect()
            const s = strip.getBoundingClientRect()
            // Clear of a fade at either end that is on.
            if (strip.classList.contains('cm-toolbar-strip-more-left')) expect(f.left).toBeGreaterThanOrEqual(s.left + 16 - 0.5)
            if (strip.classList.contains('cm-toolbar-strip-more-right')) expect(f.right).toBeLessThanOrEqual(s.right - 16 + 0.5)
            const head = pane.element.querySelector<HTMLElement>('.ezco-mde-pane-head')!
            const line = await pixelAt(head, f.left + 0.5, f.top + 12)
            const inside = await pixelAt(head, f.left + 3.5, f.top + 12)
            expect(line.some((c, i) => Math.abs(c - inside[i]) > 6), `hairline ${line} vs surface ${inside}`).toBe(true)
            void element
        }, 60_000)
    }
})

// Host review H8: a tab shrunk to its floor showed two letters ("al…"):
// the floor's four characters went to the ellipsis. The floor is four
// characters of text *and* the ellipsis.
describe('A tab at its floor', () => {
    it('shows four characters of its name and the ellipsis', async () => {
        const { workspace } = await openWith([SETS.eight], (n: number) => n - 1, 700, DEMO_INSETS)
        const strip = bar(workspace.panes()[0].element)!.querySelector<HTMLElement>('.cm-toolbar-strip')!
        expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth)
        const labels = [...strip.querySelectorAll<HTMLElement>('.cm-toolbar-tab:not(.cm-toolbar-tab-add) > .cm-toolbar-tab-label')].filter((l) => l.scrollWidth > l.clientWidth)
        expect(labels.length).toBeGreaterThan(0)
        for (const label of labels) {
            const cs = getComputedStyle(label)
            const content = label.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
            const probe = document.createElement('span')
            Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', font: cs.font })
            probe.textContent = (label.textContent ?? '').slice(0, 4) + '…'
            document.body.appendChild(probe)
            const want = probe.getBoundingClientRect().width
            probe.remove()
            expect(content, `${label.textContent}: ${content}px for "${probe.textContent}" (${want}px)`).toBeGreaterThanOrEqual(want - 0.5)
        }
    }, 60_000)
})
