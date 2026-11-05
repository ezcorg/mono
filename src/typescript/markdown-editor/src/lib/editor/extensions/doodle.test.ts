// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { commands, userEvent } from '@vitest/browser/context'
import { addStroke, cleanDoodle, emptyDoodle, parseDoodle, removeLastStroke, strokeKey, type Stroke } from './doodle'
import { getMarkdownContent, trackEditors, waitFor } from '../../../test/utils'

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
        // The window's tab names the file; the code is hidden, the sheet drawn.
        expect(fence.querySelector<HTMLInputElement>('.cm-toolbar-input')!.value).toContain('plan-doodle-ab12c.svg')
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
