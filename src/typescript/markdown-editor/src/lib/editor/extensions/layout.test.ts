// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { memoryVfs, type VfsInterface } from '@joinezco/storage'
import { createEditor, MarkdownEditor } from '../index'
import {
    createTestContainer,
    createTestEditor,
    cleanupEditor,
    trackEditors,
    waitFor,
} from '../../../test/utils'
import { userEvent } from '@vitest/browser/context'

/**
 * Pixel-precise layout assertions for markdown-editor elements rendered
 * onto real DOM. These tests rely on the playwright browser provider
 * (configured via `browser.enabled: true` in vitest.config.ts) for
 * actual computed styles and bounding rects — happy-dom returns zero
 * rects, so the assertions only make sense in a real browser.
 *
 * The relationships under test are *relative* — e.g. "the right edge
 * of element A must align with the right edge of element B" — rather
 * than absolute pixel positions, so they remain stable across font
 * stacks, scrollbars, and zoom changes.
 */
describe('MarkdownEditor layout alignment', () => {
    let container: HTMLElement
    let editor: MarkdownEditor

    beforeEach(async () => {
        container = createTestContainer()
        // Use a codeblock-heavy document so the toolbar + line-number
        // gutter both render and can be measured against each other.
        editor = await createTestEditor(container, {
            content:
                '# Layout test\n\n```js\nconst hello = "world";\nconsole.log(hello);\n```\n',
        })
    })

    afterEach(() => {
        cleanupEditor(editor, container)
    })

    /**
     * Get a single element inside the editor, or `null` if absent.
     * Defaults to searching anywhere in the test container; pass `root`
     * to scope to a specific subtree (essential when the document-level
     * markdown-editor toolbar and the per-codeblock toolbar both render
     * `.cm-toolbar-state-icon-container` and we need the codeblock one).
     */
    function find<T extends Element = Element>(
        selector: string,
        root: Element = container,
    ): T | null {
        return root.querySelector<T>(selector)
    }

    /** Wait until the first matching element (scoped to `root`) has a non-zero rect. */
    async function waitForRect(selector: string, root: Element = container): Promise<void> {
        await waitFor(() => {
            const el = find(selector, root)
            if (!el) return false
            const r = el.getBoundingClientRect()
            return r.width > 0 && r.height > 0
        })
    }

    /** Wait for the embedded codeblock's `.cm-editor` to mount and have a non-zero rect. */
    async function getCodeblockEditor(): Promise<HTMLElement> {
        await waitForRect('.cm-editor')
        return container.querySelector<HTMLElement>('.cm-editor')!
    }

    describe('Codeblock toolbar, in its window’s title bar', () => {
        it('keeps the glyph on the line numbers’ column, the field’s text on the code’s', async () => {
            const cmEditor = await getCodeblockEditor()
            await waitForRect('.cm-toolbar-state-icon-container', cmEditor)
            await waitForRect('.cm-lineNumbers', cmEditor)
            // Wait for at least one visible line-number cell. CM may
            // render an invisible "spacer" cell before real lines; pick
            // the first cell with text content.
            await waitFor(() => {
                const cells = cmEditor.querySelectorAll('.cm-lineNumbers .cm-gutterElement')
                return Array.from(cells).some(c => c.textContent?.trim().length! > 0)
            })
            // Let the gutter-width ResizeObserver publish its vars and the
            // layout settle for a frame before comparing edges.
            await new Promise(r => requestAnimationFrame(() => r(null)))

            const stateIcon = find<HTMLElement>('.cm-toolbar-state-icon', cmEditor)!
            const input = find<HTMLInputElement>('.cm-toolbar-input', cmEditor)!
            const firstNumberedCell = Array.from(
                cmEditor.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement'),
            ).find(c => c.textContent?.trim().length! > 0)!
            const line = find<HTMLElement>('.cm-line', cmEditor)!

            // The glyph's right edge on the line numbers' (both 3px in from
            // their column's edge), whichever glyph it is: the file's icon at
            // rest, the search's when the field is focused.
            const numberRight = firstNumberedCell.getBoundingClientRect().right
            expect(Math.abs(stateIcon.getBoundingClientRect().right - numberRight)).toBeLessThanOrEqual(1)
            // At rest: the pointer (left over the bar by an earlier test,
            // perhaps) off it, the field unfocused, so the glyph is the file's.
            const panel = find<HTMLElement>('.cm-toolbar-panel', cmEditor)!
            panel.dispatchEvent(new Event('pointerleave'))
            if (document.activeElement === input) input.blur()
            await new Promise(r => requestAnimationFrame(() => r(null)))
            const atRest = stateIcon.textContent
            input.focus()
            await new Promise(r => requestAnimationFrame(() => r(null)))
            expect(stateIcon.textContent).not.toBe(atRest)
            expect(Math.abs(stateIcon.getBoundingClientRect().right - numberRight)).toBeLessThanOrEqual(1)
            // The field's text starts where the code does.
            const textLeft = (el: HTMLElement) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)
            expect(Math.abs(textLeft(input) - textLeft(line))).toBeLessThanOrEqual(1)
            input.blur()
        })

        it('aligns the spinner right edge with the line-number column right edge', async () => {
            // The spinner is the one the block's toolbar shows while a file it
            // opens is read: an editor of its own over a vault whose read of
            // that file is held until the spinner has been measured.
            const store = memoryVfs({ 'note.md': '# Layout\n\n```js\nconst a = 1\n```\n', 'src/lib.ts': 'export const x = 1\n' })
            let release = () => {}
            const fs: VfsInterface = {
                ...store,
                readBytes: (path) =>
                    path === 'src/lib.ts'
                        ? new Promise((resolve) => {
                              release = () => resolve(store.readBytes(path))
                          })
                        : store.readBytes(path),
            }
            const host = createTestContainer('layout-spinner')
            const slow = createEditor({ element: host, fs: { fs, filepath: 'note.md' } })
            try {
                await waitFor(() => !!host.querySelector('.ezco-mde-body > .cm-editor .cm-toolbar-input'))
                const cmEditor = host.querySelector('.ezco-mde-body > .cm-editor') as HTMLElement
                const input = cmEditor.querySelector('.cm-toolbar-input') as HTMLInputElement
                // The file, picked from the block's toolbar (asked again until
                // the editor's vault has indexed it).
                const hit = () => cmEditor.querySelector('.cm-search-result.cm-file-result') as HTMLElement | null
                for (let i = 0; i < 30 && !hit(); i++) {
                    input.focus()
                    input.value = 'src/lib.ts'
                    input.dispatchEvent(new Event('input', { bubbles: true }))
                    await new Promise((r) => setTimeout(r, 100))
                }
                expect(hit()?.textContent).toContain('src/lib.ts')
                hit()!.click()
                await waitForRect('.cm-toolbar-state-icon-container .cm-loading', cmEditor)
                await waitForRect('.cm-lineNumbers', cmEditor)
                await new Promise(r => requestAnimationFrame(() => r(null)))

                // The spinner spins: its box as drawn turns with it, up to
                // 4px wider at the diagonal. Its resting box is what lines up.
                const spinner = find<HTMLElement>('.cm-loading', cmEditor)!
                spinner.getAnimations().forEach((a) => a.cancel())
                const spinnerRect = spinner.getBoundingClientRect()
                const lineNumbers = find('.cm-lineNumbers', cmEditor)!.getBoundingClientRect()

                // The spinner sits inside a flex container sized to the FULL
                // gutter width. `margin-left: auto` pushes it right, and
                // `margin-right: calc(--cm-gutter-width - --cm-gutter-lineno-width)`
                // pulls its right edge back off the far gutter edge onto the
                // line-number column's right edge — so the loading indicator
                // stays in the same column as the file-type glyph it replaces.
                // 2px tolerance: `--cm-gutter-lineno-width` is republished from a
                // ResizeObserver and lags the gutter's min-width widening by a hair
                // in the headless provider (it lines up exactly once settled).
                expect(Math.abs(spinnerRect.right - lineNumbers.right)).toBeLessThanOrEqual(2)

                // The read done, the spinner goes and the file is in the block.
                release()
                await waitFor(() => !cmEditor.querySelector('.cm-loading'), 3000)
                await waitFor(() => cmEditor.querySelector('.cm-content')?.textContent?.includes('x = 1') ?? false, 3000)
            } finally {
                cleanupEditor(slow, host)
            }
        })
    })
})

/**
 * The note's column against the row's right edge. Under the measure the
 * column used to run to the row's edge (the window's, in a host), so the
 * text, code windows and cards touched it; it keeps an 8px inset now,
 * while a column that fits keeps its measure, centred, and the gutter on
 * its left is where it was.
 */
describe('The note’s right inset', () => {
    async function at(width: number, options: Partial<Parameters<typeof createEditor>[0]> = {}) {
        const host = createTestContainer(`inset-${width}`)
        host.style.width = `${width}px`
        const editor = createEditor({
            element: host,
            content: '# Inset\n\nA paragraph long enough to wrap across the whole of the note’s column at any of these widths, so its lines reach the column’s right edge.\n\n```ts\nconst a = 1\n```\n',
            ...options,
        })
        await waitFor(() => (host.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-scroller')?.getBoundingClientRect().width ?? 0) > 0)
        const rect = (selector: string) => host.querySelector(selector)!.getBoundingClientRect()
        return { editor, host, rect }
    }

    for (const width of [1000, 800, 600]) {
        it(`keeps 8px between the note and the row's right edge at ${width} wide`, async () => {
            const { editor, host, rect } = await at(width, { comments: false })
            try {
                const row = rect('.ezco-mde-content')
                const body = rect('.ezco-mde-body')
                const gutter = rect('.ezco-mde-gutter')
                const window_ = rect('.ezco-mde-body .cm-editor[data-fence] .cm-scroller')
                // Where the row has less than the gutter, the measure and the
                // inset, the column shrinks and the inset stays 8px; where it
                // has more, the column is centred and the gap is wider.
                const measure = parseFloat(getComputedStyle(host.querySelector('.ezco-mde-body-host')!).maxWidth)
                if (row.width < gutter.width + measure + 8) {
                    expect(body.width).toBeLessThan(measure)
                    expect(row.right - body.right).toBeCloseTo(8, 0)
                } else expect(row.right - body.right).toBeGreaterThanOrEqual(8)
                // The code window and the paragraph's lines stop at the body's edge.
                expect(row.right - window_.right).toBeGreaterThanOrEqual(7.5)
                const paragraph = host.querySelector('.ezco-mde-body > p')!
                const lines = [...paragraph.getClientRects()].map((r) => r.right)
                expect(Math.max(...lines)).toBeLessThanOrEqual(body.right + 0.5)
                // The gutter is unmoved: the note right of it, and at the
                // row's left edge once the column fills the row.
                if (row.width < gutter.width + measure + 8) expect(gutter.left).toBeCloseTo(row.left, 0)
                expect(body.left).toBeCloseTo(gutter.right, 0)
            } finally {
                cleanupEditor(editor, host)
            }
        })
    }

    it('keeps the measure when the column fits, centred in the row', async () => {
        const { editor, host, rect } = await at(1400, { comments: false })
        try {
            const row = rect('.ezco-mde-content')
            const body = rect('.ezco-mde-body')
            const gutter = rect('.ezco-mde-gutter')
            const measure = parseFloat(getComputedStyle(host.querySelector('.ezco-mde-body-host')!).maxWidth)
            expect(body.width).toBeCloseTo(measure, 0)
            // The gutter, the column and its inset centred as one.
            expect(Math.abs((gutter.left - row.left) - (row.right - body.right - 8))).toBeLessThanOrEqual(1)
        } finally {
            cleanupEditor(editor, host)
        }
    })

    it('leaves the inset to the annotation column when comments are on', async () => {
        const { editor, host, rect } = await at(600)
        try {
            const annotations = rect('.ezco-mde-annotations')
            const body = rect('.ezco-mde-body')
            expect(getComputedStyle(host.querySelector('.ezco-mde-body-host')!).paddingRight).toBe('0px')
            expect(annotations.left).toBeCloseTo(body.right, 0)
        } finally {
            cleanupEditor(editor, host)
        }
    })
})

describe('The inset of a file shown as code', () => {
    const { openVault } = trackEditors()
    it('keeps 8px off the row’s right edge with comments on, the annotation column hidden', async () => {
        const { container } = await openVault({ 'notes/a.md': '# A\n\nText.', 'src/lib.ts': 'export const answer = 42\n' }, {
            path: 'notes/a.md',
            size: { width: 600, height: 500, scroll: true },
        })
        expect(container.querySelector('.ezco-mde-annotations')).not.toBeNull()
        // The file picked from the editor's toolbar, as a person opens it.
        const field = container.querySelector<HTMLInputElement>('.ezco-mde-toolbar .cm-toolbar-input, .cm-toolbar-input')!
        await userEvent.click(field)
        await userEvent.clear(field)
        // Browsed to: `src/` lists the folder.
        await userEvent.type(field, 'src/')
        const hit = () => [...container.querySelectorAll<HTMLElement>('.cm-search-result')].find((r) => r.textContent?.trim().endsWith('lib.ts'))
        await waitFor(() => !!hit(), 4000)
        await userEvent.click(hit()!)
        await waitFor(() => !!container.querySelector('.ezco-mde--code-file .ezco-mde-code-host .cm-content')?.textContent?.includes('answer'), 4000)
        const row = container.querySelector('.ezco-mde-content')!.getBoundingClientRect()
        const host = container.querySelector<HTMLElement>('.ezco-mde-body-host')!
        expect(getComputedStyle(container.querySelector('.ezco-mde-annotations')!).display).toBe('none')
        expect(getComputedStyle(host).paddingRight).toBe('8px')
        const code = container.querySelector('.ezco-mde-code-host')!.getBoundingClientRect()
        expect(row.right - code.right).toBeGreaterThanOrEqual(7.5)
    })
})

