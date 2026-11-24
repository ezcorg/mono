// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { commands, userEvent } from '@vitest/browser/context'
import { addStroke, cleanDoodle, customTip, customTipOf, emptyDoodle, hull, outlineData, parseDoodle, parseTips, pressureScale, removeLastStroke, strokeKey, strokeMarkup, TIPS, type Stroke } from './doodle'
import { fileOperations, mergeDoodle, type FileOperations, type VfsInterface } from '@joinezco/storage'
import { getMarkdownContent, trackEditors, waitFor } from '../../../test/utils'
import { settingsOf } from '../settings'
import { persistenceOf } from './filesystem'

declare module 'vitest/browser' {
    interface BrowserCommands {
        /** vitest.config.ts: a stroke by the browser's own mouse. */
        pointerStroke(points: [number, number][]): Promise<void>
    }
}

/**
 * Doodles (doodle.ts): a ```doodle <file> fence drawn as a sheet, its
 * strokes lines of the file's SVG. The format's rules first (a stroke is a
 * line, two added at once both kept, an undo takes one's own), then the
 * block in the editor with real pointer input, its file and its Markdown.
 */
const { openVault } = trackEditors()

const stroke = (author: string, t: number, d = 'M10 10L20 20'): Stroke => ({ author, t, ink: 'ink', colour: '#1e1e1e', width: 6, d })
const apply = (text: string, change: { from: number; to: number; insert: string }) => text.slice(0, change.from) + change.insert + text.slice(change.to)

describe('The doodle’s file', () => {
    it('is written by live mode in its clean form: the sheet and its strokes, nothing else a peer wrote', () => {
        let text = emptyDoodle()
        text = apply(text, addStroke(text, stroke('ann', 1)))
        expect(cleanDoodle(text)).toBe(text)
        const hostile = text.replace('</svg>', '<image href="x" onerror="window.__pwned=1"/>\n<foreignObject><img src="x" onerror="x()"/></foreignObject>\n<a href="javascript:x()"><path data-author="eve" data-t="2" onload="x()" stroke="url(javascript:x())" d="M1 1L2 2"/></a>\n</svg>')
        const clean = cleanDoodle(hostile)
        expect(clean).not.toMatch(/onerror|onload|javascript|foreignObject|<image|<a /)
        expect(parseDoodle(clean).map(strokeKey)).toEqual(['ann/1', 'eve/2'])
    })


    it('adds a stroke as a line of its own before </svg>, the sheet around the first', () => {
        const first = apply('', addStroke('', stroke('ann', 1)))
        expect(first.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
        expect(first.trimEnd().endsWith('</svg>')).toBe(true)
        const second = apply(first, addStroke(first, stroke('bob', 2)))
        const lines = second.split('\n')
        expect(lines.filter((l) => l.startsWith('<path ')).length).toBe(2)
        expect(lines.at(-2)).toBe('</svg>')
        expect(lines.slice(0, -1).every((l) => l !== '')).toBe(true)
        expect(parseDoodle(second).map(strokeKey)).toEqual(['ann/1', 'bob/2'])
    })

    it('keeps both strokes added at once at the same place (the live merge: two insertions at one offset)', () => {
        const base = emptyDoodle()
        const a = addStroke(base, stroke('ann', 5))
        const b = addStroke(base, stroke('bob', 5))
        expect(a.from).toBe(b.from)
        // Both insertions at one offset, as Automerge keeps them: one run, then the other.
        const merged = base.slice(0, a.from) + a.insert + b.insert + base.slice(a.from)
        expect(parseDoodle(merged).map(strokeKey)).toEqual(['ann/5', 'bob/5'])
    })

    it('takes away only the author’s own last stroke, its whole line', () => {
        let text = emptyDoodle()
        for (const s of [stroke('ann', 1), stroke('bob', 2), stroke('ann', 3), stroke('bob', 4)]) text = apply(text, addStroke(text, s))
        const undone = apply(text, removeLastStroke(text, 'ann')!)
        expect(parseDoodle(undone).map(strokeKey)).toEqual(['ann/1', 'bob/2', 'bob/4'])
        expect(undone.split('\n').every((line) => line === '' || line.startsWith('<'))).toBe(true)
        expect(removeLastStroke(emptyDoodle(), 'ann')).toBeNull()
    })

    it('draws only moves and lines from a file: anything else in a path is skipped and left in the file', () => {
        const text = emptyDoodle().replace('</svg>', '<path data-author="eve" data-t="1" d="M0 0" onload="alert(1)"/>\n<path data-author="eve" data-t="2" d="M0 0C1 1 2 2 3 3"/>\n<path data-t="3" d="M0 0L1 1"/>\n</svg>')
        // The first is drawn from its attributes alone (no handler reaches
        // the page); the curve and the author-less one are not drawn.
        expect(parseDoodle(text).map(strokeKey)).toEqual(['eve/1'])
    })
})

describe('The brush in the file', () => {
    const line = (points: [number, number, number][]) => points
    const square = TIPS.find((t) => t.name === 'square')!
    const nib = TIPS.find((t) => t.name === 'nib')!

    it('writes a picked colour, an opacity and each tip as data, and reads every one back as written', () => {
        const strokes: Stroke[] = [
            { ...stroke('ann', 1), ink: '', colour: '#1a9e5c', opacity: 0.5 },
            { ...stroke('ann', 2), tip: 'square', width: 12, d: outlineData(line([[10, 10, 1], [100, 40, 1]]), square, 12) },
            { ...stroke('bob', 3), ink: 'blue', colour: '#2490e9', tip: 'nib', width: 20, opacity: 0.75, d: outlineData(line([[50, 50, 1], [60, 90, 1], [90, 95, 1]]), nib, 20) },
        ]
        const custom = customTip([[0, 0], [10, 0], [5, 8]])!
        strokes.push({ ...stroke('bob', 4), tip: custom.name, width: 16, d: outlineData(line([[200, 200, 1], [260, 210, 1]]), custom, 16) })
        let text = emptyDoodle()
        text = apply(text, addStroke(text, strokes[0]))
        text = apply(text, addStroke(text, strokes[1], square))
        text = apply(text, addStroke(text, strokes[2], nib))
        text = apply(text, addStroke(text, strokes[3], custom))
        // A second square stroke declares nothing again.
        const again = addStroke(text, { ...strokes[1], t: 5 }, square)
        expect(again.insert.includes('<defs>')).toBe(false)
        // Each stroke read back is what was written, and written again is its line.
        const read = parseDoodle(text)
        expect(read).toEqual(strokes)
        for (const each of read) expect(text).toContain(strokeMarkup(each))
        expect(parseTips(text).map((t) => t.name)).toEqual(['square', 'nib', custom.name])
        expect(parseTips(text)[2].d).toBe(custom.d)
        // The file is its own clean form (live mode's writer keeps it whole).
        expect(cleanDoodle(text)).toBe(text)
        expect(text).toContain('stroke="#1a9e5c" ')
        expect(text).toContain('opacity="0.5"')
        expect(text).toContain(`<defs><path id="tip-${custom.name}" data-tip="${custom.name}" d="${custom.d}"/></defs>`)
    })

    it('stamps a square tip square (MS Paint’s brush): a diagonal is as wide as the square’s corners', () => {
        const d = outlineData([[100, 100, 1], [200, 200, 1]], square, 20)
        // One polygon per step, closed: the hull of the square at both ends.
        expect(d.match(/Z/g)!.length).toBe(1)
        const numbers = d.match(/-?\d+(\.\d+)?/g)!.map(Number)
        const xs = numbers.filter((_, i) => i % 2 === 0)
        const ys = numbers.filter((_, i) => i % 2 === 1)
        expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([90, 210, 90, 210])
        // Six corners: the squares' outer ones, the edges along the diagonal.
        expect(xs.length).toBe(6)
    })

    it('keeps one turning sense for every hull, so the polygons of one outline fill as a union', () => {
        const turn = (pts: [number, number][]) => pts.reduce((sum, [x, y], i) => sum + (x * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * y), 0)
        const a = hull([[0, 0], [5, 0], [5, 5], [0, 5], [2, 2]])
        const b = hull([[10, 10], [0, 3], [7, -4], [3, 3]])
        expect(a.length).toBe(4)
        expect(Math.sign(turn(a))).toBe(Math.sign(turn(b)))
    })

    it('makes a custom tip of what was drawn: its hull in the box from -1 to 1, the same name for the same shape', () => {
        const tip = customTip([[10, 10], [30, 10], [30, 20], [10, 20], [20, 15]])!
        expect(tip.name).toMatch(/^c[a-z0-9]{1,6}$/)
        expect(tip.d).toBe('M-1 -0.5L1 -0.5 1 0.5 -1 0.5Z')
        expect(customTip([[110, 110], [130, 110], [130, 120], [110, 120]])!.name).toBe(tip.name)
        expect(customTip([[0, 0], [1, 1]])).toBeNull()
        // A flat bar, its rounded shape on one line: kept, and the same tip
        // read back from the setting (the acceptance pass's chisel).
        const bar = customTip([[0, 0], [100, 0], [100, 0.3], [0, 0.3]])!
        expect(bar).not.toBeNull()
        expect(customTipOf(bar.d)).toEqual(bar)
    })

    it('scales the tip by a pen’s pressure: a mouse’s 0.5 is the size chosen', () => {
        expect(pressureScale(0.5)).toBe(1)
        expect(pressureScale(0)).toBeCloseTo(1 / 3)
        expect(pressureScale(1)).toBe(1.5)
        const light = outlineData([[100, 100, pressureScale(0.1)]], TIPS[0], 20)
        const heavy = outlineData([[100, 100, pressureScale(0.9)]], TIPS[0], 20)
        const span = (d: string) => {
            const xs = d.match(/-?\d+(\.\d+)?/g)!.map(Number).filter((_, i) => i % 2 === 0)
            return Math.max(...xs) - Math.min(...xs)
        }
        expect(span(heavy)).toBeGreaterThan(span(light) * 2)
    })

    it('merges two replicas’ doodles drawn apart as storage does: both sides’ strokes and tips, in time order', () => {
        const enc = (text: string) => new TextEncoder().encode(text)
        let base = emptyDoodle()
        base = apply(base, addStroke(base, stroke('ann', 1)))
        let ours = apply(base, addStroke(base, { ...stroke('ann', 5), tip: 'square', d: outlineData([[1, 1, 1]], square, 6) }, square))
        ours = apply(ours, removeLastStroke(ours, 'ann')!)
        ours = apply(ours, addStroke(ours, stroke('ann', 6)))
        const theirs = apply(base, addStroke(base, stroke('bob', 3)))
        const merged = new TextDecoder().decode(mergeDoodle('a.svg', { base: enc(base), ours: enc(ours), theirs: enc(theirs) })!)
        expect(parseDoodle(merged).map(strokeKey)).toEqual(['ann/1', 'bob/3', 'ann/6'])
        expect(parseTips(merged).map((t) => t.name)).toEqual(['square'])
        expect(cleanDoodle(merged)).toBe(merged)
    })
})

const SKETCH = 'attachments/plan-doodle-ab12c.svg'
const sheetOf = (c: HTMLElement) => c.querySelector<SVGSVGElement>('.ezco-mde-doodle-sheet')
/** The code blocks' files read (a press waits for its file: `DoodleHost.reading`). */
const read = (editor: { storage: any }) => editor.storage.testing.state().blocks.loading === 0
const strokesOf = (c: HTMLElement) => [...c.querySelectorAll<SVGPathElement>('.ezco-mde-doodle-sheet g > path')]

/** Points across the sheet, in the test frame's coordinates. */
function across(sheet: Element, from: [number, number], to: [number, number], n = 6): [number, number][] {
    const r = sheet.getBoundingClientRect()
    return Array.from({ length: n }, (_, i) => {
        const f = i / (n - 1)
        return [r.left + r.width * (from[0] + (to[0] - from[0]) * f), r.top + r.height * (from[1] + (to[1] - from[1]) * f)] as [number, number]
    })
}

describe('A doodle in the note', () => {
    it('reads ```doodle <file> as a sheet drawing the file, and writes the Markdown back as it was', async () => {
        let svg = emptyDoodle()
        svg = apply(svg, addStroke(svg, stroke('ann', 1, 'M100 100L300 200 500 100')))
        const NOTE = `# Plan\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\`\n\nAfter.`
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => strokesOf(container).length === 1, 5000)
        const block = editor.state.doc.child(1)
        expect(block.attrs.language).toBe('doodle')
        expect(block.attrs.file).toBe(SKETCH)
        const fence = container.querySelector<HTMLElement>('.cm-editor[data-fence][data-doodle]')!
        // The tools' row names the file; the code is hidden, the sheet drawn.
        expect(fence.querySelector<HTMLElement>('.ezco-mde-doodle-name')!.textContent).toBe('plan-doodle-ab12c.svg')
        expect(fence.querySelector<HTMLElement>(':scope > .cm-scroller')!.getBoundingClientRect().height).toBe(0)
        const sheet = sheetOf(container)!.getBoundingClientRect()
        expect(sheet.width).toBeGreaterThan(400)
        expect(Math.round(sheet.width / sheet.height)).toBe(2)
        expect(container.querySelector('.cm-svg-preview')).toBeNull()
        expect(getMarkdownContent(editor)).toBe(NOTE)
    })

    it('writes a doodle fence’s info string back whole, and a doodle naming no .svg is a plain fence', async () => {
        const svg = emptyDoodle()
        const NOTE = `\`\`\`doodle ${SKETCH} kept words\n${svg}\`\`\`\n\nAfter.`
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container), 5000)
        expect(getMarkdownContent(editor)).toBe(NOTE)
        const other = await openVault({ 'other.md': '```doodle notes.md\nplain\n```\n\nAfter.', 'notes.md': 'plain' }, { size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!other.container.querySelector('.cm-editor[data-fence] .cm-toolbar-input'), 5000)
        expect(other.container.querySelector('.ezco-mde-doodle')).toBeNull()
    })

    it('draws a stroke from real pointer input, writes it to the file, and Ctrl+Z takes it back', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { editor, container, fs } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { autoSave: true, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        await commands.pointerStroke(across(sheetOf(container)!, [0.1, 0.2], [0.6, 0.8]))
        await waitFor(() => strokesOf(container).length === 1, 3000)
        const [drawn] = parseDoodle(editor.state.doc.child(1).textContent)
        expect(drawn.ink).toBe('ink')
        // Several points along the move, in the sheet's units.
        expect(drawn.d.split(/[ML]/).join(' ').trim().split(/\s+/).length).toBeGreaterThan(6)
        // The file follows (codeblock's save, as for any named fence).
        await waitFor(async () => parseDoodle(String(await fs.readFile(SKETCH))).length === 1, 5000)
        expect(getMarkdownContent(editor)).toContain('```doodle ' + SKETCH + '\n<svg')

        // A red stroke, then the sheet's Undo key: the red one goes.
        container.querySelector<HTMLButtonElement>('.ezco-mde-doodle-ink[data-ink="red"]')!.click()
        await commands.pointerStroke(across(sheetOf(container)!, [0.7, 0.2], [0.9, 0.9]))
        await waitFor(() => strokesOf(container).length === 2, 3000)
        expect(strokesOf(container)[1].dataset.ink).toBe('red')
        expect(document.activeElement).toBe(sheetOf(container))
        await userEvent.keyboard('{Control>}z{/Control}')
        await waitFor(() => strokesOf(container).length === 1, 3000)
        expect(strokesOf(container)[0].dataset.ink).toBe('ink')
        await waitFor(async () => parseDoodle(String(await fs.readFile(SKETCH))).length === 1, 5000)
    })

    it('draws in a picked colour, kept as a recent one, with a square tip from the brush’s panel, and a pen’s pressure as the width', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        const box = container.querySelector<HTMLElement>('.ezco-mde-doodle')!
        // The colour picker is the last swatch of the colours.
        const swatches = [...box.querySelectorAll('.ezco-mde-doodle-tools [role="radiogroup"]')[0].children]
        expect(swatches.at(-1)!.classList.contains('ezco-mde-doodle-picker')).toBe(true)
        const input = box.querySelector<HTMLInputElement>('.ezco-mde-doodle-picker input[type="color"]')!
        input.value = '#1a9e5c'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        await waitFor(() => JSON.stringify(settingsOf(editor)!.get('doodle.colours')) === '["#1a9e5c"]', 3000)
        const recent = box.querySelector<HTMLElement>('.ezco-mde-doodle-recent:not([hidden])')!
        expect(recent.dataset.colour).toBe('#1a9e5c')
        expect(recent.getAttribute('aria-checked')).toBe('true')

        // The brush's panel: hidden until asked, then the square tip.
        const panel = box.querySelector<HTMLElement>('.ezco-mde-doodle-brush')!
        expect(panel.hidden).toBe(true)
        await userEvent.click(box.querySelector<HTMLElement>('.ezco-mde-doodle-brush-button')!)
        expect(panel.hidden).toBe(false)
        await userEvent.click(panel.querySelector<HTMLElement>('.ezco-mde-doodle-tip[data-tip="square"]')!)
        await commands.pointerStroke(across(sheetOf(container)!, [0.1, 0.2], [0.6, 0.8]))
        await waitFor(() => strokesOf(container).length === 1, 3000)
        const [square] = parseDoodle(editor.state.doc.child(1).textContent)
        expect(square).toMatchObject({ ink: '', colour: '#1a9e5c', tip: 'square' })
        expect(parseTips(editor.state.doc.child(1).textContent).map((t) => t.name)).toEqual(['square'])
        const drawn = strokesOf(container)[0]
        expect(drawn.dataset.tip).toBe('square')
        expect(getComputedStyle(drawn).fill).toBe('rgb(26, 158, 92)')
        expect(getComputedStyle(drawn).stroke).toBe('none')

        // A pen, its pressure rising: a round tip drawn as an outline, wider
        // where it was pressed harder.
        await userEvent.click(panel.querySelector<HTMLElement>('.ezco-mde-doodle-tip[data-tip="round"]')!)
        const sheet = sheetOf(container)!
        const r = sheet.getBoundingClientRect()
        const pen = (type: string, f: number, pressure: number) =>
            sheet.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'pen', button: 0, buttons: 1, pressure, clientX: r.left + r.width * (0.1 + f * 0.8), clientY: r.top + r.height * 0.5 }))
        pen('pointerdown', 0, 0.1)
        for (let i = 1; i <= 10; i++) pen('pointermove', i / 10, 0.1 + i * 0.08)
        pen('pointerup', 1, 0.9)
        await waitFor(() => strokesOf(container).length === 2, 3000)
        const pressed = parseDoodle(editor.state.doc.child(1).textContent)[1]
        expect(pressed.tip).toBe('round')
        const polygons = pressed.d.split('Z').filter(Boolean)
        const height = (d: string) => {
            const ys = d.match(/-?\d+(\.\d+)?/g)!.map(Number).filter((_, i) => i % 2 === 1)
            return Math.max(...ys) - Math.min(...ys)
        }
        expect(height(polygons.at(-1)!)).toBeGreaterThan(height(polygons[0]) * 2)
        await settingsOf(editor)!.unset('doodle.colours')
    })

    it('keeps a stroke being drawn when the note is read again meanwhile, the list around it built anew', async () => {
        // The final pass's `final-m5-doodle-2-n-made-live-peer-first`: a
        // peer's note came in during a stroke, the list holding the doodle
        // was read with other attributes and built anew, and the new sheet
        // never saw the pen go down: the stroke was dropped. The note is
        // taken once the pen is up (filesystem.ts, `refresh`).
        const svg = emptyDoodle()
        const listed = (first: number) => `${first}. Plan.\n${first + 1}. Sketch:\n\n   \`\`\`doodle ${SKETCH}\n${svg.replace(/^(?=[^\n])/gm, '   ')}   \`\`\`\n`
        const { editor, container, fs } = await openVault({ 'plan.md': listed(1), [SKETCH]: svg }, { autoSave: true, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        const sheet = sheetOf(container)!
        const r = sheet.getBoundingClientRect()
        const pointer = (type: string, f: number) =>
            sheetOf(container)!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, buttons: 1, clientX: r.left + r.width * (0.1 + f * 0.6), clientY: r.top + r.height * 0.4 }))
        pointer('pointerdown', 0)
        for (let i = 1; i <= 5; i++) pointer('pointermove', i / 10)
        // Another replica's note: the list starting at 3, its markup changed.
        await fs.writeFile('plan.md', listed(3))
        await persistenceOf(editor)!.refresh()
        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(sheetOf(container)).toBe(sheet)
        for (let i = 6; i <= 10; i++) pointer('pointermove', i / 10)
        pointer('pointerup', 1)
        await waitFor(() => strokesOf(container).length === 1, 3000)
        await waitFor(async () => parseDoodle(String(await fs.readFile(SKETCH))).length === 1, 5000)
        // (What becomes of the note's own change is the note's save's
        // business, merged by a version log or not: not asserted here.)
    })

    it('writes a foreign file’s first stroke as the clean file: its script and on* attributes go', async () => {
        const svg = emptyDoodle().replace('</svg>', '<script>window.__pwned = 1</script>\n<path data-author="eve" data-t="2" d="M1 1L50 50" onload="window.__pwned = 2"/>\n<image href="x" onerror="window.__pwned = 3"/>\n</svg>')
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { editor, container, fs } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { autoSave: true, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        await commands.pointerStroke(across(sheetOf(container)!, [0.1, 0.2], [0.6, 0.8]))
        await waitFor(() => strokesOf(container).length === 2, 3000)
        await waitFor(async () => parseDoodle(String(await fs.readFile(SKETCH))).length === 2, 5000)
        const written = String(await fs.readFile(SKETCH))
        expect(written).not.toMatch(/script|onload|onerror|<image/)
        expect(written).toBe(cleanDoodle(written))
        expect(editor.state.doc.child(1).textContent).not.toMatch(/script|onload|onerror/)
        expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
    })

    it('writes a missing file from the fence’s sheet, rather than opening it empty', async () => {
        let svg = emptyDoodle()
        svg = apply(svg, addStroke(svg, stroke('ann', 7)))
        const NOTE = `Brought from elsewhere:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { container, fs } = await openVault({ 'plan.md': NOTE }, { size: { width: 900, height: 700, scroll: true } })
        // The fence's text (a fence's body holds no last newline).
        await waitFor(async () => (await fs.exists(SKETCH)) && String(await fs.readFile(SKETCH)) === svg.trimEnd(), 5000)
        await waitFor(() => strokesOf(container).length === 1, 3000)
    })

    it('in a note only shown: no tools, and a press says why', async () => {
        const svg = emptyDoodle()
        const { container } = await openVault({ 'plan.md': `Shown:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``, [SKETCH]: svg }, { editable: false, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && container.querySelector('.ezco-mde-doodle')!.hasAttribute('data-read-only'), 5000)
        const tools = container.querySelector<HTMLElement>('.ezco-mde-doodle-tools')!
        expect(getComputedStyle(tools.querySelector('.ezco-mde-doodle-undo')!).display).toBe('none')
        await commands.pointerStroke(across(sheetOf(container)!, [0.2, 0.2], [0.5, 0.5]))
        await waitFor(() => !!tools.querySelector<HTMLElement>('.ezco-mde-doodle-notice:not([hidden])'), 3000)
        expect(strokesOf(container).length).toBe(0)
    })
})

/**
 * Mission 10, item 6a: a doodle is framed as a drawing, not as a code
 * window. No tab, no ×, no "+", no `</>` in the gutter, no bar at its left;
 * one rounded frame holding the sheet (a faint dot grid on it, the editor's
 * alone) and one 36px row of tools, the file's name at its end.
 */
describe('A doodle framed as a drawing', () => {
    const tools = (c: HTMLElement) => c.querySelector<HTMLElement>('.ezco-mde-doodle-tools')!
    /** The tools a person can press: every button and the picker, drawn
     *  (not the file's name at the row's end: a button too, of its own width). */
    const pressable = (c: HTMLElement) => [...tools(c).querySelectorAll<HTMLElement>('button:not(.ezco-mde-doodle-name), .ezco-mde-doodle-picker')].filter((b) => b.getClientRects().length > 0)
    const brush = (c: HTMLElement) => JSON.parse(c.querySelector<HTMLElement>('.ezco-mde-doodle')!.dataset.brush!) as { ink: string; size: number }
    const drawn = (el: Element | null) => !!el && el.getClientRects().length > 0

    it('wears no code window: no tab, no "+", no </> in the gutter, no bar at its left; a fence beside it keeps its own', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\`\n\n\`\`\`js\nlet a = 1\n\`\`\`\n\nAfter.`
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 900, height: 900, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor) && container.querySelectorAll('.ezco-mde-block-icon[data-block-type="ezcodeBlock"]').length === 2, 5000)
        const doodle = container.querySelector<HTMLElement>('.cm-editor[data-fence][data-doodle]')!
        const code = container.querySelector<HTMLElement>('.cm-editor[data-fence]:not([data-doodle])')!
        // Nothing of the window's bar is drawn on the doodle.
        for (const part of ['.cm-panels-top', '.cm-toolbar-panel', '.cm-toolbar-input', '.cm-toolbar-tab', '.cm-toolbar-tab-add', '.cm-toolbar-tab-close']) {
            for (const el of doodle.querySelectorAll(part)) expect(drawn(el), part).toBe(false)
        }
        // The fence right after it is a window of its own: both are shown
        // (neither a tab hidden behind the other), its bar holds its own
        // field and "+" and no tab for the drawing.
        expect(doodle.getBoundingClientRect().height).toBeGreaterThan(100)
        expect(code.getBoundingClientRect().height).toBeGreaterThan(20)
        expect(code.getBoundingClientRect().top).toBeGreaterThanOrEqual(doodle.getBoundingClientRect().bottom)
        expect(drawn(code.querySelector('.cm-toolbar-input'))).toBe(true)
        expect(drawn(code.querySelector('.cm-toolbar-tab-add'))).toBe(true)
        expect([...code.querySelectorAll('.cm-toolbar-tab:not(.cm-toolbar-tab-add)')].filter(drawn).length).toBe(0)
        // The gutter: the fence keeps its </>, the doodle has a drawn mark.
        const [doodleGlyph, codeGlyph] = [...container.querySelectorAll<HTMLElement>('.ezco-mde-block-icon[data-block-type="ezcodeBlock"]')]
        expect(codeGlyph.textContent).toBe('</>')
        expect(doodleGlyph.textContent).not.toContain('</>')
        expect(doodleGlyph.querySelector('svg')).not.toBeNull()
        // One rounded frame: every corner, the first too (a tab stood on it).
        const frame = getComputedStyle(container.querySelector('.ezco-mde-doodle')!)
        expect([frame.borderTopLeftRadius, frame.borderTopRightRadius, frame.borderBottomLeftRadius, frame.borderBottomRightRadius]).toEqual(['8px', '8px', '8px', '8px'])
        // With the doodle the block in hand, the indicator draws no line
        // down its left (the fence's does).
        const indicator = container.querySelector<HTMLElement>('.ezco-mde-block-action-btn')!
        sheetOf(container)!.focus()
        await waitFor(() => indicator.style.opacity === '1' && indicator.hasAttribute('data-doodle'), 3000)
        expect(getComputedStyle(indicator).borderRightColor).toBe('rgba(0, 0, 0, 0)')
        code.querySelector<HTMLElement>('.cm-content')!.focus()
        await waitFor(() => indicator.style.opacity === '1' && !indicator.hasAttribute('data-doodle'), 3000)
        expect(getComputedStyle(indicator).borderRightColor).not.toBe('rgba(0, 0, 0, 0)')
    })

    it('draws a faint dot grid on the sheet, which is never in the file; none for a reader who may not draw', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { editor, container, fs } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { autoSave: true, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        expect(getComputedStyle(sheetOf(container)!).backgroundImage).toContain('radial-gradient')
        await commands.pointerStroke(across(sheetOf(container)!, [0.1, 0.2], [0.6, 0.8]))
        await waitFor(async () => parseDoodle(String(await fs.readFile(SKETCH))).length === 1, 5000)
        // The file is the sheet, its style and the stroke: nothing of a grid.
        const written = String(await fs.readFile(SKETCH))
        expect(written).toBe(cleanDoodle(written))
        expect(written).not.toMatch(/gradient|pattern|circle|grid|background/)
        expect(written.split('\n').filter(Boolean).length).toBe(4)
        expect(editor.state.doc.child(1).textContent).not.toMatch(/gradient|pattern|circle|grid|background/)
        // Nor in the drawing's own element: the strokes' layer and the
        // stroke being drawn, nothing else.
        expect([...sheetOf(container)!.children].map((c) => c.tagName)).toEqual(['g', 'path'])

        const shown = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { editable: false, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(shown.container) && shown.container.querySelector('.ezco-mde-doodle')!.hasAttribute('data-read-only'), 5000)
        expect(getComputedStyle(sheetOf(shown.container)!).backgroundImage).toBe('none')
        // The file's name still shows there.
        expect(drawn(shown.container.querySelector('.ezco-mde-doodle-name'))).toBe(true)
    })

    it('keeps the tools in one 36px row, every tool one box, each named, the file’s name at the row’s end', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        const row = tools(container).getBoundingClientRect()
        expect(row.height).toBe(36)
        const boxes = pressable(container).map((b) => b.getBoundingClientRect())
        // The four inks, the picker, three widths, the brush, Undo.
        expect(boxes.length).toBe(10)
        for (const box of boxes) {
            expect([box.width, box.height]).toEqual([28, 28])
            // Centred in the row.
            expect(Math.abs(box.top + box.height / 2 - (row.top + row.height / 2))).toBeLessThanOrEqual(0.5)
        }
        // Each is named for a reader and a pointer, and holds a picture
        // (or is one: a swatch, a dot), never a word.
        for (const tool of pressable(container)) {
            const named = tool.matches('label') ? tool.querySelector('input')! : tool
            expect(named.getAttribute('aria-label'), tool.className).toBeTruthy()
            expect(tool.title, tool.className).toBeTruthy()
            expect(tool.textContent!.trim(), tool.className).toBe('')
        }
        const brushButton = tools(container).querySelector<HTMLElement>('.ezco-mde-doodle-brush-button')!
        expect(brushButton.querySelector('svg')).not.toBeNull()
        // Icons of one box.
        const icons = [...tools(container).querySelectorAll<SVGElement>('button > svg, label > svg')].map((i) => i.getBoundingClientRect())
        expect(icons.length).toBe(3)
        for (const icon of icons) expect([icon.width, icon.height]).toEqual([16, 16])
        // The name: the file's own, quiet, at the row's end; the path whole in its title.
        const name = tools(container).querySelector<HTMLElement>('.ezco-mde-doodle-name')!
        expect(name.textContent).toBe('plan-doodle-ab12c.svg')
        expect(name.title).toBe(`Rename ${SKETCH}`)
        const nameBox = name.getBoundingClientRect()
        expect(row.right - nameBox.right).toBeLessThanOrEqual(13)
        expect(nameBox.left).toBeGreaterThan(boxes.at(-1)!.right)
        expect(getComputedStyle(name).color).toBe(getComputedStyle(tools(container)).color)
        // The widths are dots of three sizes.
        const dots = [...tools(container).querySelectorAll<HTMLElement>('.ezco-mde-doodle-width')].map((b) => getComputedStyle(b, '::before'))
        expect(dots.map((d) => d.borderRadius)).toEqual(['50%', '50%', '50%'])
        const sizes = dots.map((d) => parseFloat(d.width))
        expect(sizes[0]).toBeLessThan(sizes[1])
        expect(sizes[1]).toBeLessThan(sizes[2])
        expect(dots.map((d) => d.height)).toEqual(dots.map((d) => d.width))
    })

    it('renames the file and the fence together from the name in the row: Enter renames, Escape and an unchanged name do not, a taken or bad name is said', async () => {
        let svg = emptyDoodle()
        svg = apply(svg, addStroke(svg, stroke('ann', 1, 'M100 100L300 200 500 100')))
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const TAKEN = 'attachments/taken.svg'
        const NEW = 'attachments/orchard-map.svg'
        const { editor, container, fs } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg, [TAKEN]: emptyDoodle() }, { autoSave: true, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => strokesOf(container).length === 1 && read(editor), 5000)
        const row = tools(container)
        const name = row.querySelector<HTMLButtonElement>('button.ezco-mde-doodle-name')!
        const field = row.querySelector<HTMLInputElement>('.ezco-mde-doodle-name-field')!
        const notice = row.querySelector<HTMLElement>('.ezco-mde-doodle-notice')!
        const fence = () => editor.state.doc.child(1)
        expect(name.title).toBe(`Rename ${SKETCH}`)
        expect(field.hidden).toBe(true)
        // A stroke of this reader's, so Undo is a stop: the name is the
        // row's last, after it, with a ring.
        await commands.pointerStroke(across(sheetOf(container)!, [0.1, 0.2], [0.6, 0.8]))
        await waitFor(() => strokesOf(container).length === 2, 3000)
        row.querySelector<HTMLButtonElement>('.ezco-mde-doodle-undo')!.focus()
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(name)
        expect(getComputedStyle(name).outlineStyle).not.toBe('none')

        // Enter: a field in the name's place, holding the name, its stem
        // selected. Escape puts the name back and renames nothing.
        await userEvent.keyboard('{Enter}')
        await waitFor(() => document.activeElement === field, 2000)
        expect(name.hidden).toBe(true)
        expect(field.value).toBe('plan-doodle-ab12c.svg')
        expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'plan-doodle-ab12c'.length])
        await userEvent.keyboard('elsewhere{Escape}')
        expect(field.hidden).toBe(true)
        expect(document.activeElement).toBe(name)
        expect(name.textContent).toBe('plan-doodle-ab12c.svg')
        expect(fence().attrs.file).toBe(SKETCH)
        // Left with the name as it was: put back, nothing renamed.
        await userEvent.click(name)
        await waitFor(() => document.activeElement === field, 2000)
        field.blur()
        expect(field.hidden).toBe(true)
        expect(await fs.exists(SKETCH)).toBe(true)

        // A name that is no name, a file that is no drawing's, a name
        // taken: each said in the row, the field kept, nothing moved.
        await userEvent.click(name)
        await waitFor(() => document.activeElement === field, 2000)
        for (const [typed, said] of [['a/b', /cannot hold/], ['notes.md', /\.svg/], ['taken', /taken\.svg is taken already/]] as const) {
            await userEvent.fill(field, typed)
            await userEvent.keyboard('{Enter}')
            await waitFor(() => !notice.hidden && said.test(notice.textContent ?? ''), 3000)
            expect(field.hidden).toBe(false)
            expect(fence().attrs.file).toBe(SKETCH)
        }
        expect(String(await fs.readFile(TAKEN))).toBe(emptyDoodle())

        // A new name (typed without its .svg) and Enter: the file moved,
        // the fence renamed, the name shown, the drawing as it was.
        await userEvent.fill(field, 'orchard-map')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => fence().attrs.file === NEW, 5000)
        expect(fence().attrs.language).toBe('doodle')
        expect(await fs.exists(NEW)).toBe(true)
        expect(await fs.exists(SKETCH)).toBe(false)
        expect(field.hidden).toBe(true)
        expect(notice.hidden).toBe(true)
        expect(name.textContent).toBe('orchard-map.svg')
        expect(name.title).toBe(`Rename ${NEW}`)
        expect(document.activeElement).toBe(name)
        expect(getMarkdownContent(editor)).toContain('```doodle ' + NEW + '\n<svg')
        expect(getMarkdownContent(editor)).not.toContain('plan-doodle-ab12c')
        await waitFor(() => strokesOf(container).length === 2 && read(editor), 5000)
        expect(parseDoodle(String(await fs.readFile(NEW))).map((s) => s.author)).toContain('ann')

        // A stroke after: written to the file under its new name; the old
        // name is not written again.
        await commands.pointerStroke(across(sheetOf(container)!, [0.7, 0.2], [0.9, 0.9]))
        await waitFor(() => strokesOf(container).length === 3, 3000)
        await waitFor(async () => parseDoodle(String(await fs.readFile(NEW))).length === 3, 5000)
        await waitFor(() => editor.storage.testing.state().busy === false, 5000).catch(() => {})
        expect(await fs.exists(SKETCH)).toBe(false)
    })

    /** The host's file operations with a `rename` held until `release()`:
     *  a move that takes a while (a real disk, the links to the file
     *  rewritten). `over(fs)` once the vault is open. */
    const slowRename = () => {
        let ops: FileOperations | null = null
        const gate = { asked: 0, release: () => {}, over: (fs: VfsInterface) => void (ops = fileOperations(fs)) }
        let held = new Promise<void>((resolve) => (gate.release = resolve))
        const files: FileOperations = {
            create: (...args) => ops!.create(...args),
            mkdir: (...args) => ops!.mkdir(...args),
            remove: (...args) => ops!.remove(...args),
            rename: async (from, to) => {
                gate.asked++
                await held
                held = new Promise<void>((resolve) => (gate.release = resolve))
                return ops!.rename(from, to)
            },
        }
        return { files, gate }
    }

    it('takes no stroke while its file is being renamed, and the press that leaves the name’s field draws nothing: no stroke lost, none written to the old name (host review m118, 4)', async () => {
        let svg = emptyDoodle()
        svg = apply(svg, addStroke(svg, stroke('ann', 1, 'M100 100L300 200 500 100')))
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const NEW = 'attachments/orchard-map.svg'
        const { files, gate } = slowRename()
        const { editor, container, fs } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { autoSave: true, files, services: ['resolver', 'index', 'search'], size: { width: 900, height: 700, scroll: true } })
        gate.over(fs)
        await waitFor(() => strokesOf(container).length === 1 && read(editor), 5000)
        const row = tools(container)
        const name = row.querySelector<HTMLButtonElement>('button.ezco-mde-doodle-name')!
        const field = row.querySelector<HTMLInputElement>('.ezco-mde-doodle-name-field')!
        const notice = row.querySelector<HTMLElement>('.ezco-mde-doodle-notice')!
        const fence = () => editor.state.doc.child(1)
        const onDisk = async (path: string) => parseDoodle(String(await fs.readFile(path))).length
        // Nothing loading, no save scheduled or under way: none is coming.
        const quiet = () => editor.storage.testing.whenIdle({ timeout: 5000 })

        // Enter on a new name: the move under way. A stroke drawn now is
        // not taken, and the row says why.
        await userEvent.click(name)
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.fill(field, 'orchard-map')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => gate.asked === 1, 3000)
        await commands.pointerStroke(across(sheetOf(container)!, [0.7, 0.2], [0.9, 0.9]))
        expect(strokesOf(container).length).toBe(1)
        expect(notice.hidden).toBe(false)
        expect(notice.textContent).toBe('The file is being renamed')
        gate.release()
        await waitFor(() => fence().attrs.file === NEW, 5000)
        await waitFor(() => strokesOf(container).length === 1 && read(editor), 5000)
        await quiet()
        expect(await fs.exists(SKETCH)).toBe(false)
        expect(await onDisk(NEW)).toBe(1)
        // Renamed, a stroke is taken again, into the file under its new name.
        await commands.pointerStroke(across(sheetOf(container)!, [0.7, 0.2], [0.9, 0.9]))
        await waitFor(() => strokesOf(container).length === 2, 3000)
        await waitFor(async () => (await onDisk(NEW)) === 2, 5000)

        // A name typed and the sheet pressed: the press leaves the field
        // (which asks for the name) and draws nothing, whatever the move
        // takes; the drawing is whole under the name after.
        await userEvent.click(name)
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.fill(field, 'back-again')
        await commands.pointerStroke(across(sheetOf(container)!, [0.2, 0.7], [0.5, 0.9]))
        await waitFor(() => gate.asked === 2, 3000)
        expect(strokesOf(container).length).toBe(2)
        gate.release()
        await waitFor(() => fence().attrs.file === 'attachments/back-again.svg', 5000)
        await waitFor(() => strokesOf(container).length === 2 && read(editor), 5000)
        await quiet()
        expect(await onDisk('attachments/back-again.svg')).toBe(2)
        expect(await fs.exists(NEW)).toBe(false)
        expect(await fs.exists(SKETCH)).toBe(false)
    }, 20_000)

    it('renames the fence through the note when the block’s view went while its file was being moved (host review m118, 4)', async () => {
        let svg = emptyDoodle()
        svg = apply(svg, addStroke(svg, stroke('ann', 1, 'M100 100L300 200 500 100')))
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const NEW = 'attachments/orchard-map.svg'
        const { files, gate } = slowRename()
        const { editor, container, fs } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { autoSave: true, files, services: ['resolver', 'index', 'search'], size: { width: 900, height: 700, scroll: true } })
        gate.over(fs)
        await waitFor(() => strokesOf(container).length === 1 && read(editor), 5000)
        const row = tools(container)
        const field = row.querySelector<HTMLInputElement>('.ezco-mde-doodle-name-field')!
        const fence = () => editor.state.doc.child(1)
        await userEvent.click(row.querySelector<HTMLButtonElement>('button.ezco-mde-doodle-name')!)
        await waitFor(() => document.activeElement === field, 2000)
        await userEvent.fill(field, 'orchard-map')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => gate.asked === 1, 3000)
        // The block cut and put back while the file moves (an undo, a
        // paste): the view that asked for the move is gone, another draws
        // the fence.
        const at = editor.state.doc.child(0).nodeSize
        const block = fence()
        const asked = sheetOf(container)
        editor.view.dispatch(editor.state.tr.delete(at, at + block.nodeSize))
        editor.view.dispatch(editor.state.tr.insert(at, block))
        await waitFor(() => !!sheetOf(container) && sheetOf(container) !== asked, 5000)
        gate.release()
        // The file is under its new name: the fence names it, and draws it.
        await waitFor(() => fence().attrs.file === NEW, 5000)
        expect(fence().attrs.language).toBe('doodle')
        await waitFor(() => strokesOf(container).length === 1 && read(editor), 5000)
        await editor.storage.testing.whenIdle({ timeout: 5000 })
        expect(await fs.exists(NEW)).toBe(true)
        expect(parseDoodle(String(await fs.readFile(NEW))).length).toBe(1)
        expect(await fs.exists(SKETCH)).toBe(false)
        expect(getMarkdownContent(editor)).toContain('```doodle ' + NEW + '\n<svg')
    })

    it('leaves the name as words for a reader who may not draw', async () => {
        const svg = emptyDoodle()
        const { container } = await openVault({ 'plan.md': `Shown:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``, [SKETCH]: svg }, { editable: false, size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && container.querySelector('.ezco-mde-doodle')!.hasAttribute('data-read-only'), 5000)
        const name = tools(container).querySelector<HTMLElement>('.ezco-mde-doodle-name')!
        await userEvent.click(name)
        expect(tools(container).querySelector<HTMLInputElement>('.ezco-mde-doodle-name-field')!.hidden).toBe(true)
        expect(getComputedStyle(name).cursor).toBe('default')
    })

    it('lays the brush’s panel out in one row at a 700px window’s width: two sliders of one look, and a pad that says it is to be drawn in', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        // (A note's column in a 700px window is some 615px.)
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 620, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        await userEvent.click(tools(container).querySelector<HTMLElement>('.ezco-mde-doodle-brush-button')!)
        const panel = container.querySelector<HTMLElement>('.ezco-mde-doodle-brush')!
        await waitFor(() => !panel.hidden && !!panel.querySelector('.ezco-mde-doodle-tip'), 2000)
        // One row: every part's middle on one line, none wrapped under.
        const parts = [...panel.children].map((part) => part.getBoundingClientRect())
        expect(parts.length).toBe(4)
        const middles = parts.map((r) => Math.round(r.top + r.height / 2))
        expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1)
        expect(parts.at(-1)!.right).toBeLessThanOrEqual(panel.getBoundingClientRect().right)
        // Both sliders the chrome's: the fill ends where the value is.
        const [size, opacity] = [...panel.querySelectorAll<HTMLInputElement>('input[type="range"]')]
        for (const input of [size, opacity]) {
            expect(input.classList.contains('ezco-mde-range')).toBe(true)
            expect(getComputedStyle(input).appearance).toBe('none')
            expect(input.getBoundingClientRect().width).toBeGreaterThanOrEqual(40)
        }
        expect(parseFloat(size.style.getPropertyValue('--ezco-mde-range-at'))).toBeCloseTo((5 / 63) * 100, 1)
        expect(opacity.style.getPropertyValue('--ezco-mde-range-at')).toBe('100.00%')
        // The pad, empty: a dashed edge and a faint stroke in it; drawn
        // in, they go and the tip is shown.
        const pad = panel.querySelector<SVGSVGElement>('.ezco-mde-doodle-pad')!
        const hint = pad.querySelector<SVGPathElement>('.ezco-mde-doodle-pad-hint')!
        expect(pad.hasAttribute('data-empty')).toBe(true)
        expect(getComputedStyle(pad).borderTopStyle).toBe('dashed')
        expect(getComputedStyle(hint).display).not.toBe('none')
        const r = pad.getBoundingClientRect()
        const pen = (type: string, x: number, y: number) => pad.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 5, pointerType: 'mouse', button: 0, buttons: 1, clientX: r.left + r.width * x, clientY: r.top + r.height * y }))
        pen('pointerdown', 0.2, 0.2)
        expect(pad.hasAttribute('data-empty')).toBe(false)
        pen('pointermove', 0.8, 0.3)
        pen('pointermove', 0.5, 0.8)
        pen('pointerup', 0.5, 0.8)
        await waitFor(() => !!pad.querySelector('.ezco-mde-doodle-pad-tip')!.getAttribute('d'), 2000)
        expect(pad.hasAttribute('data-empty')).toBe(false)
        expect(getComputedStyle(pad).borderTopStyle).toBe('solid')
        expect(getComputedStyle(hint).display).toBe('none')
        await settingsOf(editor)!.unset('doodle.customTip')
    })

    it('reaches every tool by Tab, in the row’s order, each with a ring; Enter and Space act', async () => {
        const svg = emptyDoodle()
        const NOTE = `Sketch:\n\n\`\`\`doodle ${SKETCH}\n${svg}\`\`\``
        const { editor, container } = await openVault({ 'plan.md': NOTE, [SKETCH]: svg }, { size: { width: 900, height: 700, scroll: true } })
        await waitFor(() => !!sheetOf(container) && read(editor), 5000)
        // A stroke first, so there is one of this reader's to undo.
        await commands.pointerStroke(across(sheetOf(container)!, [0.1, 0.2], [0.6, 0.8]))
        await waitFor(() => strokesOf(container).length === 1, 3000)
        expect(document.activeElement).toBe(sheetOf(container))
        const label = () => document.activeElement?.getAttribute('aria-label')
        const order = ['Ink', 'Blue', 'Red', 'Amber', 'Pick a colour', 'Fine line', 'Medium line', 'Bold line', 'Brush', 'Undo your last stroke']
        const ringed = () => {
            // The focused tool's own ring, or its swatch's (the picker's input is unseen).
            const active = document.activeElement as HTMLElement
            const el = active.closest('.ezco-mde-doodle-picker') ?? active
            // A swatch is round, and so is its ring: drawn round its dot
            // (in the accent, outside the chosen swatch's own ring), not
            // as a square outline on its box.
            if (el.classList.contains('ezco-mde-doodle-ink')) {
                const dot = getComputedStyle(el, '::before')
                const accent = getComputedStyle(el).getPropertyValue('--ezco-mde-accent').trim()
                const probe = document.createElement('i')
                probe.style.color = accent
                document.body.append(probe)
                const rgb = getComputedStyle(probe).color
                probe.remove()
                const rings = dot.boxShadow.split(rgb).length - 1
                return getComputedStyle(el).outlineStyle === 'none' && dot.borderRadius === '50%' && rings === (el.getAttribute('aria-checked') === 'true' ? 2 : 1)
            }
            const s = getComputedStyle(el)
            return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2
        }
        const act: Record<string, () => Promise<void>> = {
            // Enter on a swatch chooses its ink.
            Red: async () => {
                await userEvent.keyboard('{Enter}')
                await waitFor(() => brush(container).ink === 'red', 2000)
            },
            // Space on a width chooses it.
            'Bold line': async () => {
                await userEvent.keyboard(' ')
                await waitFor(() => brush(container).size === 12, 2000)
            },
            // Enter on the brush opens its panel, and again closes it.
            Brush: async () => {
                const panel = container.querySelector<HTMLElement>('.ezco-mde-doodle-brush')!
                await userEvent.keyboard('{Enter}')
                await waitFor(() => !panel.hidden, 2000)
                expect(document.activeElement!.getAttribute('aria-expanded')).toBe('true')
                await userEvent.keyboard('{Enter}')
                await waitFor(() => panel.hidden, 2000)
            },
            // Enter on Undo takes the stroke away.
            'Undo your last stroke': async () => {
                await userEvent.keyboard('{Enter}')
                await waitFor(() => strokesOf(container).length === 0, 2000)
            },
        }
        for (const name of order) {
            await userEvent.keyboard('{Tab}')
            await waitFor(() => label() === name, 2000).catch(() => { throw new Error(`Tab reached "${label()}", not "${name}"`) })
            expect(ringed(), `${name}'s ring`).toBe(true)
            await act[name]?.()
            // The key acted on the tool and left the focus on it (Undo
            // with nothing left to undo is disabled, and holds none).
            if (!name.startsWith('Undo')) expect(label()).toBe(name)
        }
        // Nothing of it reached the note.
        expect(editor.state.doc.child(0).textContent).toBe('Sketch:')
    })
})
