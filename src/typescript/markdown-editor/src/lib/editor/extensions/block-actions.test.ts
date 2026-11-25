// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import type { JSONContent } from '@tiptap/core'
import { actionsForNode } from './block-actions'
import { MarkdownEditor } from '../index'
import { createTestContainer, createTestEditor, findNode, focusedLabel, frames, getMarkdownContent, itemLabel, menuItem, menuLabels, trackEditors, waitFor } from '../../../test/utils'

/**
 * Exercises every block-action a node type offers (run via `actionsForNode`),
 * asserting each produces the expected transformation, plus the multi-block
 * "spanning" selection behaviour; then the menu as a person reaches it: a
 * glyph pressed in the gutter, an item pressed or chosen with the keys.
 */
describe('Block actions', () => {
    const { created } = trackEditors()

    /** Place the cursor inside (or onto) the node so selection-based actions
     *  have a valid target, then run the named action. */
    async function makeEditor(content: string): Promise<MarkdownEditor> {
        const container = createTestContainer(`ba-${created.length}`)
        const editor = await createTestEditor(container, { content })
        created.push({ editor, container })
        return editor
    }

    function runAction(
        editor: MarkdownEditor,
        typeName: string,
        label: string,
        selectInside?: string,
    ): void {
        const target = findNode(editor, typeName)
        if (!target) throw new Error(`no ${typeName} node in document`)
        const { node, pos } = target

        // Position the selection so selection-based actions apply. For tables
        // we drop the cursor into an inner paragraph (a cell); otherwise just
        // inside the block (or onto it, for leaf/atom nodes).
        if (selectInside) {
            const inner = findNode(editor, selectInside)
            if (inner) editor.commands.setTextSelection(inner.pos + 1)
        } else if (node.isLeaf || node.isAtom) {
            editor.commands.setNodeSelection(pos)
        } else {
            editor.commands.setTextSelection(Math.min(pos + 1, editor.state.doc.content.size - 1))
        }

        // (A folding row's own rows count: "Heading 3" stands behind
        // "Turn into heading" since mission 11.)
        const actions = actionsForNode(node, editor).flatMap((a) => [a, ...(a.children ?? [])])
        const action = actions.find((a) => a.label === label)
        if (!action) {
            throw new Error(
                `no action "${label}" for ${typeName}; available: ${actions.map((a) => a.label).join(', ')}`,
            )
        }
        action.run({ editor, pos, node })
    }

    const firstBlock = (editor: MarkdownEditor) => editor.getJSON().content?.[0]

    // ── Paragraph ────────────────────────────────────────────────
    it('paragraph: converts to each heading, list type, quote, and deletes', async () => {
        const cases: Array<[string, (b: any) => void]> = [
            ['Heading 1', (b) => expect(b).toMatchObject({ type: 'heading', attrs: { level: 1 } })],
            ['Heading 2', (b) => expect(b).toMatchObject({ type: 'heading', attrs: { level: 2 } })],
            ['Heading 3', (b) => expect(b).toMatchObject({ type: 'heading', attrs: { level: 3 } })],
            ['Heading 4', (b) => expect(b).toMatchObject({ type: 'heading', attrs: { level: 4 } })],
            ['Heading 5', (b) => expect(b).toMatchObject({ type: 'heading', attrs: { level: 5 } })],
            ['Heading 6', (b) => expect(b).toMatchObject({ type: 'heading', attrs: { level: 6 } })],
            ['Bullets', (b) => expect(b).toMatchObject({ type: 'bulletList', attrs: { marker: 'bullet' } })],
            ['Dashes', (b) => expect(b).toMatchObject({ type: 'bulletList', attrs: { marker: 'dash' } })],
            ['Numbers', (b) => expect(b.type).toBe('orderedList')],
            ['Tasks', (b) => expect(b.type).toBe('taskList')],
            ['Quote', (b) => expect(b.type).toBe('blockquote')],
        ]
        for (const [label, assert] of cases) {
            const editor = await makeEditor('Hello paragraph')
            runAction(editor, 'paragraph', label)
            assert(firstBlock(editor))
        }
        const editor = await makeEditor('Hello paragraph')
        runAction(editor, 'paragraph', 'Delete')
        expect(editor.getText().trim()).toBe('')
    })

    // ── Heading ──────────────────────────────────────────────────
    it('heading: re-levels, converts to paragraph, and deletes', async () => {
        let editor = await makeEditor('# Title')
        runAction(editor, 'heading', 'Heading 3')
        expect(firstBlock(editor)).toMatchObject({ type: 'heading', attrs: { level: 3 } })

        editor = await makeEditor('# Title')
        runAction(editor, 'heading', 'Text')
        expect(firstBlock(editor)?.type).toBe('paragraph')

        editor = await makeEditor('# Title')
        runAction(editor, 'heading', 'Delete')
        expect(editor.getText().trim()).toBe('')
    })

    // ── Bullet list (star) ───────────────────────────────────────
    it('bullet list: dashes, ordered, task, lift, delete', async () => {
        let editor = await makeEditor('* one\n* two')
        runAction(editor, 'bulletList', 'Dashes')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'dash' } })

        editor = await makeEditor('* one\n* two')
        runAction(editor, 'bulletList', 'Numbers')
        expect(firstBlock(editor)?.type).toBe('orderedList')

        editor = await makeEditor('* one\n* two')
        runAction(editor, 'bulletList', 'Tasks')
        expect(firstBlock(editor)?.type).toBe('taskList')

        editor = await makeEditor('* one\n* two')
        runAction(editor, 'bulletList', 'Lift to paragraphs')
        expect(editor.getJSON().content?.every((n) => n.type === 'paragraph')).toBe(true)

        editor = await makeEditor('* one\n* two')
        runAction(editor, 'bulletList', 'Delete')
        expect(editor.getText().trim()).toBe('')
    })

    // ── Dash list ────────────────────────────────────────────────
    it('dash list: offers conversion back to a bullet (disc) list', async () => {
        const editor = await makeEditor('- one\n- two')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'dash' } })
        runAction(editor, 'bulletList', 'Bullets')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'bullet' } })
    })

    // ── Ordered list ─────────────────────────────────────────────
    it('ordered list: bullet, dashed, task, lift, delete', async () => {
        let editor = await makeEditor('1. one\n2. two')
        runAction(editor, 'orderedList', 'Bullets')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'bullet' } })

        editor = await makeEditor('1. one\n2. two')
        runAction(editor, 'orderedList', 'Dashes')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'dash' } })

        editor = await makeEditor('1. one\n2. two')
        runAction(editor, 'orderedList', 'Tasks')
        expect(firstBlock(editor)?.type).toBe('taskList')

        editor = await makeEditor('1. one\n2. two')
        runAction(editor, 'orderedList', 'Lift to paragraphs')
        expect(editor.getJSON().content?.every((n) => n.type === 'paragraph')).toBe(true)

        editor = await makeEditor('1. one\n2. two')
        runAction(editor, 'orderedList', 'Delete')
        expect(editor.getText().trim()).toBe('')
    })

    // ── Task list ────────────────────────────────────────────────
    it('task list: bullet, dashed, ordered, mark all, lift, delete', async () => {
        let editor = await makeEditor('- [ ] one\n- [ ] two')
        runAction(editor, 'taskList', 'Bullets')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'bullet' } })

        editor = await makeEditor('- [ ] one\n- [ ] two')
        runAction(editor, 'taskList', 'Dashes')
        expect(firstBlock(editor)).toMatchObject({ type: 'bulletList', attrs: { marker: 'dash' } })

        editor = await makeEditor('- [ ] one\n- [ ] two')
        runAction(editor, 'taskList', 'Numbers')
        expect(firstBlock(editor)?.type).toBe('orderedList')

        editor = await makeEditor('- [ ] one\n- [x] two')
        runAction(editor, 'taskList', 'Mark all complete')
        expect(firstBlock(editor)?.content?.every((i: any) => i.attrs.checked === true)).toBe(true)

        editor = await makeEditor('- [x] one\n- [x] two')
        runAction(editor, 'taskList', 'Mark all incomplete')
        expect(firstBlock(editor)?.content?.every((i: any) => i.attrs.checked === false)).toBe(true)

        editor = await makeEditor('- [ ] one\n- [ ] two')
        runAction(editor, 'taskList', 'Lift to paragraphs')
        expect(editor.getJSON().content?.every((n) => n.type === 'paragraph')).toBe(true)

        editor = await makeEditor('- [ ] one\n- [ ] two')
        runAction(editor, 'taskList', 'Delete')
        expect(editor.getText().trim()).toBe('')
    })

    // ── Blockquote ───────────────────────────────────────────────
    it('blockquote: unwrap (whole quote), to paragraph, delete', async () => {
        // The cursor sits in the first quoted paragraph; "Unwrap quote" must
        // lift the *entire* quote out (both paragraphs), leaving no blockquote
        // — not just the cursor's block.
        let editor = await makeEditor('> para one\n>\n> para two')
        expect(findNode(editor, 'blockquote')).not.toBeNull()
        runAction(editor, 'blockquote', 'Unwrap quote')
        expect(findNode(editor, 'blockquote')).toBeNull()
        const paras = (editor.getJSON().content ?? []).filter((n) => n.type === 'paragraph')
        expect(paras.length).toBeGreaterThanOrEqual(2)

        editor = await makeEditor('> quoted')
        runAction(editor, 'blockquote', 'Paragraph')
        expect(firstBlock(editor)?.type).toBe('paragraph')

        editor = await makeEditor('> quoted')
        runAction(editor, 'blockquote', 'Delete')
        expect(editor.getText().trim()).toBe('')
    })

    it('blockquote: unwrap preserves the caret position', async () => {
        const editor = await makeEditor('> para one\n>\n> para two')
        const bq = findNode(editor, 'blockquote')!
        // Put the caret inside the *second* quoted paragraph.
        let secondParaPos = -1
        let seen = 0
        editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'paragraph') {
                seen++
                if (seen === 2) secondParaPos = pos
            }
        })
        editor.commands.setTextSelection(secondParaPos + 3)
        const action = actionsForNode(bq.node).find((a) => a.label === 'Unwrap quote')!
        action.run({ editor, pos: bq.pos, node: bq.node })
        // The caret should still sit in the (now top-level) "para two".
        const $from = editor.state.doc.resolve(editor.state.selection.from)
        expect($from.parent.textContent).toBe('para two')
    })

    // ── Callout ──────────────────────────────────────────────────
    it('callout: the common kinds (its own checked), whether it folds, a plain quote or paragraphs instead', async () => {
        const editor = await makeEditor('> [!warning] Mind\n> body')
        const callout = () => findNode(editor, 'callout')!
        const actions = actionsForNode(callout().node, editor)
        // The kinds stand behind one row, "Callout kind" (mission 11, A4).
        expect(actions.find((a) => a.label === 'Callout kind')!.children!.map((a) => `${a.label}${a.selected ? '*' : ''}`)).toEqual(['Note', 'Info', 'Tip', 'Warning*', 'Danger', 'Example', 'Quote', 'Other kind…'])
        expect(actions.map((a) => a.label).slice(0, 4)).toEqual(['Callout kind', 'Collapsible', 'Plain quote', 'Paragraphs'])
        expect(actions.find((a) => a.label === 'Collapsible')?.checked).toBe(false)
        runAction(editor, 'callout', 'Danger')
        expect(getMarkdownContent(editor)).toBe('> [!danger] Mind\n> body')
        runAction(editor, 'callout', 'Collapsible')
        expect(getMarkdownContent(editor)).toBe('> [!danger]+ Mind\n> body')
        expect(actionsForNode(callout().node, editor).find((a) => a.label === 'Collapsible')?.checked).toBe(true)
        runAction(editor, 'callout', 'Plain quote')
        expect(getMarkdownContent(editor)).toBe('> Mind\n>\n> body')
        // A quote becomes a callout again (its kind asked for in the menu under its title).
        runAction(editor, 'blockquote', 'Callout')
        await frames()
        expect(getMarkdownContent(editor)).toBe('> [!note]\n> Mind\n>\n> body')
        expect(document.querySelector('.ezco-mde-callout-menu')).not.toBeNull()
        await userEvent.keyboard('{Escape}')
        runAction(editor, 'callout', 'Paragraphs')
        expect(getMarkdownContent(editor)).toBe('Mind\n\nbody')
    })

    // ── Code block ───────────────────────────────────────────────
    it('code block: copy contents writes the source to the clipboard and keeps the block; delete removes it', async () => {
        let editor = await makeEditor('```js\nconst a = 1;\nconst b = 2;\n```')
        const markdown = getMarkdownContent(editor)
        // The browser's clipboard is not readable here: the write is caught
        // on its way, and restored after.
        const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
        try {
            runAction(editor, 'ezcodeBlock', 'Copy contents')
            expect(writeText).toHaveBeenCalledTimes(1)
            expect(writeText).toHaveBeenCalledWith('const a = 1;\nconst b = 2;')
            expect(findNode(editor, 'ezcodeBlock')).not.toBeNull()
            expect(getMarkdownContent(editor)).toBe(markdown)
            // A rejected write (no permission) is swallowed, the block untouched.
            writeText.mockRejectedValueOnce(new DOMException('Write permission denied.', 'NotAllowedError'))
            runAction(editor, 'ezcodeBlock', 'Copy contents')
            await new Promise((r) => setTimeout(r, 0))
            expect(writeText).toHaveBeenCalledTimes(2)
            expect(getMarkdownContent(editor)).toBe(markdown)
        } finally {
            writeText.mockRestore()
        }

        editor = await makeEditor('```js\nconst a = 1;\n```')
        runAction(editor, 'ezcodeBlock', 'Delete')
        expect(findNode(editor, 'ezcodeBlock')).toBeNull()
    })

    // ── Horizontal rule ──────────────────────────────────────────
    it('horizontal rule: delete', async () => {
        const editor = await makeEditor('before\n\n---\n\nafter')
        expect(findNode(editor, 'horizontalRule')).not.toBeNull()
        runAction(editor, 'horizontalRule', 'Delete')
        expect(findNode(editor, 'horizontalRule')).toBeNull()
    })

    // ── Table ────────────────────────────────────────────────────
    it('table: each action leaves the cells it should, run from the first header cell', async () => {
        const md = '| A | B |\n| --- | --- |\n| 1 | 2 |'
        /** The table's cells, row by row, as text. */
        const cells = (e: MarkdownEditor): string[][] | null => {
            const table = findNode(e, 'table')
            if (!table) return null
            const rows: string[][] = []
            table.node.forEach((row) => {
                const texts: string[] = []
                row.forEach((cell) => texts.push(cell.textContent))
                rows.push(texts)
            })
            return rows
        }
        /** Whether the first row is all header cells. */
        const headed = (e: MarkdownEditor): boolean => {
            const first = findNode(e, 'table')!.node.firstChild!
            let all = true
            first.forEach((cell) => { if (cell.type.name !== 'tableHeader') all = false })
            return all
        }
        // (The cursor goes into the first paragraph, which is the A header cell's.)
        const cases: Array<[string, string[][] | null, boolean | null]> = [
            ['Add row above', [['', ''], ['A', 'B'], ['1', '2']], false],
            ['Add row below', [['A', 'B'], ['', ''], ['1', '2']], true],
            ['Add column before', [['', 'A', 'B'], ['', '1', '2']], true],
            ['Add column after', [['A', '', 'B'], ['1', '', '2']], true],
            ['Delete row', [['1', '2']], false],
            ['Delete column', [['B'], ['2']], true],
            ['Toggle header row', [['A', 'B'], ['1', '2']], false],
            ['Delete table', null, null],
        ]
        for (const [label, expected, header] of cases) {
            const editor = await makeEditor(md)
            expect(cells(editor)).toEqual([['A', 'B'], ['1', '2']])
            expect(headed(editor)).toBe(true)
            runAction(editor, 'table', label, 'paragraph')
            expect(cells(editor), label).toEqual(expected)
            if (header !== null) expect(headed(editor), label).toBe(header)
            // The note is still a note (and the caret in it, the action's chain focusing).
            expect(() => editor.state.doc.check()).not.toThrow()
            expect(editor.isFocused).toBe(true)
        }
        // Toggled twice, the header row is back; a row added above it then
        // serializes as the table's first row, the header after.
        const editor = await makeEditor(md)
        runAction(editor, 'table', 'Toggle header row', 'paragraph')
        runAction(editor, 'table', 'Toggle header row', 'paragraph')
        expect(headed(editor)).toBe(true)
        expect(getMarkdownContent(editor).trimEnd()).toBe(md)
        runAction(editor, 'table', 'Add row below', 'paragraph')
        expect(getMarkdownContent(editor).trimEnd()).toBe('| A | B |\n| --- | --- |\n|  |  |\n| 1 | 2 |')
    })

    // ── Multi-block (spanning) selection ─────────────────────────
    it('shows a spanning indicator (✳) when the selection crosses blocks', async () => {
        const editor = await makeEditor('first paragraph\n\nsecond paragraph')
        editor.commands.focus()
        // Select from inside the first paragraph into the second.
        const doc = editor.state.doc
        const firstPara = findNode(editor, 'paragraph')!
        let secondParaPos = -1
        let seen = 0
        doc.descendants((node, pos) => {
            if (node.type.name === 'paragraph') {
                seen++
                if (seen === 2) secondParaPos = pos
            }
        })
        editor.commands.setTextSelection({ from: firstPara.pos + 2, to: secondParaPos + 3 })
        // Force the indicator to recompute against the new selection.
        const view = (editor.storage as any).blockActions.blockActionsView
        view.update(editor.view)
        await new Promise((r) => requestAnimationFrame(() => r(null)))

        const icon = document
            .querySelector('.ezco-mde-block-action-btn-icon')
        expect(icon?.textContent).toBe('✳')
        // The spanned blocks' own glyphs fold into the star; the others stay.
        const container = created[created.length - 1].container
        const spanned = [...container.querySelectorAll<HTMLElement>('.ezco-mde-gutter .ezco-mde-block-icon')]
        expect(spanned.map((g) => g.classList.contains('is-spanned'))).toEqual([true, true])
        await waitFor(() => spanned.every((g) => getComputedStyle(g).opacity === '0'), 2000)
        editor.commands.setTextSelection(firstPara.pos + 2)
        view.update(editor.view)
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        expect(spanned.some((g) => g.classList.contains('is-spanned'))).toBe(false)
    })

    it('applies a block conversion across every block in a multi-block selection', async () => {
        const editor = await makeEditor('alpha\n\nbravo')
        const doc = editor.state.doc
        const firstPara = findNode(editor, 'paragraph')!
        let secondParaPos = -1
        let seen = 0
        doc.descendants((node, pos) => {
            if (node.type.name === 'paragraph') {
                seen++
                if (seen === 2) secondParaPos = pos
            }
        })
        editor.commands.setTextSelection({ from: firstPara.pos + 2, to: secondParaPos + 3 })
        // This is exactly what the spanning menu's "Heading 2" runs.
        editor.chain().focus().setHeading({ level: 2 }).run()
        const blocks = editor.getJSON().content ?? []
        expect(blocks.length).toBeGreaterThanOrEqual(2)
        expect(blocks.slice(0, 2).every((b) => b.type === 'heading' && b.attrs?.level === 2)).toBe(true)
    })

    // ── The gutter ───────────────────────────────────────────────
    const glyphs = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>('.ezco-mde-gutter .ezco-mde-block-icon')]

    it('shows a glyph for every block in the gutter, soft, the active block’s strong beside the indicator’s line; a glyph opens its block’s menu', async () => {
        const editor = await makeEditor('# Title\n\nA paragraph.\n\n* an item')
        const container = created[created.length - 1].container
        await frames()
        // One per block, but none for a blank line (the editor may keep an
        // empty paragraph after the list) unless it is the active block.
        const blank = editor.state.doc.content.content.filter((n) => n.type.name === 'paragraph' && n.content.size === 0).length
        expect(glyphs(container).length).toBe(editor.state.doc.childCount - blank)
        expect(glyphs(container).slice(0, 3).map((g) => g.querySelector('svg') ? 'drawn' : g.textContent)).toEqual(['H1', 'drawn', '•'])
        if (blank) {
            editor.commands.focus('end')
            await frames()
            expect(editor.state.selection.$from.parent.content.size).toBe(0)
            expect(glyphs(container).length).toBe(editor.state.doc.childCount)
            editor.commands.focus('start')
            await frames()
            expect(glyphs(container).length).toBe(editor.state.doc.childCount - blank)
        }
        // Soft, all but the active block's (the note takes focus as it is made).
        expect(glyphs(container).filter((g) => !g.classList.contains('is-active')).every((g) => parseFloat(getComputedStyle(g).opacity) < 0.5)).toBe(true)
        // A glyph stays where its block is: nothing of it slides between lines.
        expect(getComputedStyle(glyphs(container)[0]).transitionProperty).not.toContain('top')
        // Each within its block's first line (the active block's is hidden: not measured).
        const blocks = [...editor.view.dom.children].map((b) => b.getBoundingClientRect())
        glyphs(container).forEach((g, i) => {
            if (g.classList.contains('is-active')) return
            const top = g.getBoundingClientRect().top
            expect(top).toBeGreaterThanOrEqual(blocks[i].top - 1)
            expect(top).toBeLessThan(blocks[i].top + Math.max(blocks[i].height, 20))
        })
        // A paragraph's pilcrow is set as its text is (face, size, line), the
        // bullet as the list's first bullet: the glyph's box is the line's box.
        const p = editor.view.dom.querySelector('p') as HTMLElement
        const pilcrow = glyphs(container)[1]
        expect(getComputedStyle(pilcrow).fontSize).toBe(getComputedStyle(p).fontSize)
        expect(getComputedStyle(pilcrow).fontFamily).toBe(getComputedStyle(p).fontFamily)
        expect(Math.abs(pilcrow.getBoundingClientRect().top - p.getBoundingClientRect().top)).toBeLessThan(0.1)
        expect(Math.abs(pilcrow.getBoundingClientRect().height - parseFloat(getComputedStyle(p).lineHeight))).toBeLessThan(1)
        // The pilcrow is drawn as tall as the text's capitals, on the text's
        // baseline: its bottom where the text's is, its top at the cap line
        // (the face's own ¶ would hang under the baseline).
        const charRect = (root: HTMLElement) => {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
            let text: Text | null
            while ((text = walker.nextNode() as Text | null)) if (text.textContent!.trim()) break
            const range = document.createRange()
            range.setStart(text!, 0)
            range.setEnd(text!, 1)
            return range.getClientRects()[0]
        }
        const measure = document.createElement('canvas').getContext('2d')!
        measure.font = `${getComputedStyle(p).fontSize} ${getComputedStyle(p).fontFamily}`
        const metrics = measure.measureText('H')
        const text = charRect(p)
        const baseline = text.top + metrics.fontBoundingBoxAscent
        const drawing = (pilcrow.querySelector('svg') as SVGElement).getBoundingClientRect()
        expect(Math.abs(drawing.bottom - baseline)).toBeLessThan(1)
        expect(Math.abs(drawing.height - metrics.actualBoundingBoxAscent)).toBeLessThan(1)
        expect(drawing.bottom).toBeLessThan(text.bottom)
        const li = editor.view.dom.querySelector('ul > li') as HTMLElement
        const bullet = glyphs(container)[2]
        expect(getComputedStyle(bullet).fontSize).toBe(getComputedStyle(li, '::before').fontSize)
        // To the subpixel: the two bullets stand on one line, so they are
        // drawn alike.
        expect(Math.abs(bullet.getBoundingClientRect().top - li.getBoundingClientRect().top)).toBeLessThan(0.05)
        expect(Math.abs(charRect(bullet).top - charRect(li).top)).toBeLessThan(0.05)
        // A heading's level keeps the chrome's small label, centred on its line.
        const h1 = editor.view.dom.querySelector('h1') as HTMLElement
        const level = glyphs(container)[0]
        expect(parseFloat(getComputedStyle(level).fontSize)).toBeLessThan(parseFloat(getComputedStyle(h1).fontSize) / 2)
        const centre = (el: HTMLElement) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2
        expect(Math.abs(centre(level) - centre(h1))).toBeLessThan(2)
        // The active block's glyph stands at full strength; the indicator
        // beside it is its line alone, its own glyph not shown.
        editor.commands.focus()
        editor.commands.setTextSelection(findNode(editor, 'paragraph')!.pos + 1)
        await frames()
        expect(glyphs(container).map((g) => g.classList.contains('is-active'))).toEqual(glyphs(container).map((_, i) => i === 1))
        await waitFor(() => parseFloat(getComputedStyle(glyphs(container)[1]).opacity) > 0.8, 2000)
        const indicator = container.querySelector('.ezco-mde-block-action-btn') as HTMLElement
        expect(getComputedStyle(indicator.querySelector('.ezco-mde-block-action-btn-icon') as HTMLElement).visibility).toBe('hidden')
        // The indicator's line stands between the glyph and the text, as far
        // from the glyph's edge as from the text (within a pixel or two, a
        // glyph being as wide as its drawing), and the glyphs are centred on
        // the indicator's own centre (where its star stands for a span).
        await waitFor(() => indicator.style.opacity === '1', 2000)
        const line = indicator.getBoundingClientRect().right - parseFloat(getComputedStyle(indicator).borderRightWidth)
        const drawn = (pilcrow.querySelector('svg') as SVGElement).getBoundingClientRect()
        const toLine = line - drawn.right
        const toText = text.left - indicator.getBoundingClientRect().right
        expect(toText).toBeGreaterThan(4)
        expect(Math.abs(toLine - toText)).toBeLessThan(2.5)
        const mid = (r: DOMRect) => r.left + r.width / 2
        const content = indicator.getBoundingClientRect()
        const inner = { left: content.left + parseFloat(getComputedStyle(indicator).paddingLeft), right: line - parseFloat(getComputedStyle(indicator).paddingRight) }
        expect(Math.abs(mid(pilcrow.getBoundingClientRect()) - (inner.left + inner.right) / 2)).toBeLessThan(1)
        // Clicking the list's glyph makes the list active and opens its menu.
        glyphs(container)[2].click()
        await frames()
        expect(editor.state.selection.$from.node(1).type.name).toBe('bulletList')
        const menu = document.querySelector('.ezco-mde-block-action-menu')
        // (An item's text is its glyph and its label.)
        const labels = [...menu!.querySelectorAll('.ezco-mde-context-menu-item')].map((i) => i.textContent?.trim() ?? '')
        expect(labels.some((l) => l.endsWith('Turn into list'))).toBe(true)
        expect(labels.some((l) => l.endsWith('Fold'))).toBe(true)
        ;(editor.storage as any).blockActions.blockActionsView.closeMenu()
    })

    // ── The menu, as a person reaches it ─────────────────────────
    const menu = () => document.querySelector<HTMLElement>('.ezco-mde-block-action-menu')
    /** The label of the item holding the focus, if one does. */
    const focused = focusedLabel
    /** The glyph of block `index` (not the active one, whose glyph stands
     *  under the indicator) pressed: its menu open, the first item focused. */
    const openGlyph = async (container: HTMLElement, index: number): Promise<HTMLElement> => {
        await frames()
        await userEvent.click(glyphs(container)[index])
        await waitFor(() => !!menu(), 2000)
        await waitFor(() => focused() !== null, 2000)
        return menu()!
    }
    /** The indicator (the active block's own handle) pressed: its menu open. */
    const openIndicator = async (container: HTMLElement): Promise<HTMLElement> => {
        const indicator = container.querySelector('.ezco-mde-block-action-btn') as HTMLElement
        await waitFor(() => indicator.style.opacity === '1', 2000)
        await userEvent.click(indicator)
        await waitFor(() => !!menu(), 2000)
        await waitFor(() => focused() !== null, 2000)
        return menu()!
    }

    /** "Turn into list" pressed open in the block menu and the kind
     *  `label` pressed in it; the menu gone. `kinds`, when given, is what
     *  the fold must list (the list's own kind starred). */
    const kind = async (label: string, kinds?: string[]) => {
        const fold = menuItem('Turn into list', menu()!)!
        await userEvent.click(fold)
        await waitFor(() => !!menu()?.querySelector('.ezco-mde-context-submenu') && fold.getAttribute('aria-expanded') === 'true', 2000)
        const sub = menu()!.querySelector<HTMLElement>('.ezco-mde-context-submenu')!
        if (kinds) expect([...sub.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')].map((row) => `${itemLabel(row)}${row.getAttribute('aria-checked') === 'true' ? '*' : ''}`)).toEqual(kinds)
        await userEvent.click(menuItem(label, sub)!)
        await waitFor(() => !menu(), 2000)
    }

    it('a glyph pressed opens its block’s menu; an item pressed converts the block and the note keeps the focus', async () => {
        const editor = await makeEditor('# Title\n\n* one\n* two')
        const container = created[created.length - 1].container
        const open = await openGlyph(container, 1)
        // The items in sections by what they are for, a line between: what
        // the list can become, what a list can do, what any block can.
        expect(open.querySelectorAll('.ezco-mde-context-menu-separator').length).toBe(2)
        expect(open.querySelector('.ezco-mde-context-menu-separator')?.nextElementSibling).toBe(menuItem('Lift to paragraphs', open))
        expect(menuLabels(open)).toEqual(['Turn into list', 'Lift to paragraphs', 'Fold', 'Delete'])
        expect(focused()).toBe('Turn into list')
        // Under the glyph, in its column (the indicator's icon stands on
        // it now: the case after this measures that).
        const glyph = glyphs(container)[1].getBoundingClientRect()
        expect(open.getBoundingClientRect().top).toBeGreaterThan(glyph.top)
        // The kinds behind the row (mission 11, A4): pressed open, the
        // list's own marked; a kind pressed converts.
        await kind('Numbers', ['Bullets*', 'Dashes', 'Numbers', 'Letters', 'Tasks'])
        expect(editor.getJSON().content?.[1]?.type).toBe('orderedList')
        expect(getMarkdownContent(editor)).toBe('# Title\n\n1. one\n2. two')
        expect(editor.isFocused).toBe(true)
        // The list's glyph says so now. Back in the list (see the case below
        // for where the caret went), the list is the active block and its
        // handle is the indicator: pressed, it opens the way back.
        await frames()
        expect(glyphs(container)[1].textContent).toBe('1.')
        editor.commands.setTextSelection(findNode(editor, 'orderedList')!.pos + 3)
        const again = await openIndicator(container)
        expect(menuLabels(again)).toEqual(['Turn into list', 'Lift to paragraphs', 'Fold', 'Delete'])
        await kind('Tasks', ['Bullets', 'Dashes', 'Numbers*', 'Letters', 'Tasks'])
        // (A task list writes itself loose, `* [ ]`: lists.test.ts.)
        const tasks: JSONContent = editor.getJSON().content![1]
        expect(tasks.type).toBe('taskList')
        expect(tasks.content!.map((i) => [i.type, i.attrs?.checked, i.content?.[0]?.content?.[0]?.text])).toEqual([['taskItem', false, 'one'], ['taskItem', false, 'two']])
    })

    it('hangs the menu a few pixels under the indicator’s icon, from the indicator and from another block’s glyph, tall blocks too', async () => {
        const long = 'A paragraph long enough to wrap over several lines of the note, so that its block is tall and its glyph stands on its first line only, far above its last. '.repeat(3)
        const editor = await makeEditor(`# The title\n\n## A heading of its own\n\nOne line.\n\n${long.trim()}\n\n* one\n* two\n* three`)
        const container = created[created.length - 1].container
        const icon = () => container.querySelector('.ezco-mde-block-action-btn-icon')!.getBoundingClientRect()
        const indicator = () => container.querySelector<HTMLElement>('.ezco-mde-block-action-btn')!
        /** The menu's gap under the icon, once the indicator has come to rest. */
        const gap = async () => {
            await waitFor(() => !!menu(), 2000)
            await new Promise((r) => setTimeout(r, 250))
            const open = menu()!.getBoundingClientRect()
            // Below the icon, or above it where the page has no room below.
            const placement = menu()!.closest('[data-tippy-root]')?.firstElementChild?.getAttribute('data-placement')
            return placement === 'top-start' ? icon().top - open.bottom : open.top - icon().bottom
        }
        const close = async () => {
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu(), 2000)
        }
        // The caret in the title, as the maintainer had it.
        await frames()
        await userEvent.click(container.querySelector('.ezco-mde-body > h1')!)
        await waitFor(() => indicator().style.opacity === '1', 2000)
        // Every other block's glyph: the heading (a tall line), the one-line
        // paragraph, the long paragraph, the list.
        for (const [index, type] of [[1, 'heading'], [2, 'paragraph'], [3, 'paragraph'], [4, 'bulletList']] as const) {
            await frames()
            const glyph = glyphs(container)[index]
            expect(glyph.dataset.blockType).toBe(type)
            // Pressed at its top, as a person aims at the glyph.
            const box = glyph.getBoundingClientRect()
            await userEvent.click(glyph, { position: { x: box.width / 2, y: 2 } })
            const g = await gap()
            expect(g, `${type} at ${index}`).toBeGreaterThanOrEqual(4)
            expect(g, `${type} at ${index}`).toBeLessThanOrEqual(8)
            await close()
        }
        // The indicator pressed on its icon: the same place.
        await frames()
        const at = icon()
        const button = indicator().getBoundingClientRect()
        await userEvent.click(indicator(), { position: { x: at.left + at.width / 2 - button.left, y: at.top + at.height / 2 - button.top } })
        const g = await gap()
        expect(g).toBeGreaterThanOrEqual(4)
        expect(g).toBeLessThanOrEqual(8)
        await close()
        // Pressed low on a tall block's indicator: the menu opens by the press.
        editor.commands.setTextSelection(findNode(editor, 'bulletList')!.pos + 3)
        await new Promise((r) => setTimeout(r, 250))
        const tall = indicator().getBoundingClientRect()
        expect(tall.height).toBeGreaterThan(60)
        await userEvent.click(indicator(), { position: { x: tall.width / 2, y: tall.height - 4 } })
        await waitFor(() => !!menu(), 2000)
        const low = menu()!.getBoundingClientRect()
        const below = menu()!.closest('[data-tippy-root]')?.firstElementChild?.getAttribute('data-placement') === 'bottom-start'
        expect(Math.abs(below ? low.top - (tall.bottom - 4 + 6) : (tall.bottom - 4 - 6) - low.bottom)).toBeLessThanOrEqual(2)
        await close()
    })

    it('hangs the menu under the next block’s icon when the indicator’s icon was pinned in a tall block scrolled past', async () => {
        const container = createTestContainer(`ba-${created.length}`)
        container.style.height = '500px'
        container.style.overflowY = 'auto'
        const long = Array.from({ length: 40 }, (_, i) => `Sentence ${i} of a paragraph that runs far taller than the scroll area it stands in.`).join(' ')
        const editor = await createTestEditor(container, { content: `# Title\n\n${long}\n\nOne line.\n\nAnother line.` })
        created.push({ editor, container })
        await frames()
        const paragraph = container.querySelector<HTMLElement>('.ezco-mde-body > p')!
        expect(paragraph.getBoundingClientRect().height).toBeGreaterThan(1000)
        // The caret in the tall paragraph, scrolled so its end shows: the
        // indicator's icon is pinned at the scroll area's top.
        await userEvent.click(paragraph)
        container.scrollTop = paragraph.offsetTop + paragraph.offsetHeight - 300
        await new Promise((r) => setTimeout(r, 300))
        const iconEl = container.querySelector<HTMLElement>('.ezco-mde-block-action-btn-icon')!
        expect(Math.abs(iconEl.getBoundingClientRect().top - container.getBoundingClientRect().top - 6)).toBeLessThanOrEqual(2)
        const scrolled = container.scrollTop
        // The next one-line paragraph's glyph pressed.
        await frames()
        const glyph = glyphs(container).find((g) => g.dataset.blockType === 'paragraph' && Number(g.dataset.pos) > findNode(editor, 'paragraph')!.pos)!
        const box = glyph.getBoundingClientRect()
        expect(box.top).toBeGreaterThan(container.getBoundingClientRect().top)
        await userEvent.click(glyph, { position: { x: box.width / 2, y: 2 } })
        await waitFor(() => !!menu(), 2000)
        await new Promise((r) => setTimeout(r, 250))
        expect(Math.abs(container.scrollTop - scrolled)).toBeLessThanOrEqual(2)
        const open = menu()!.getBoundingClientRect()
        const icon = iconEl.getBoundingClientRect()
        const placement = menu()!.closest('[data-tippy-root]')?.firstElementChild?.getAttribute('data-placement')
        const gap = placement === 'top-start' ? icon.top - open.bottom : open.top - icon.bottom
        expect(gap).toBeGreaterThanOrEqual(4)
        expect(gap).toBeLessThanOrEqual(8)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
    })

    // Bug: `convertList` replaces the list with `replaceRangeWith` and never
    // maps the caret into the new list, so it lands in the block after it.
    it('a list converted from its menu keeps the caret in the list', async () => {
        const editor = await makeEditor('# Title\n\n* one\n* two')
        const container = created[created.length - 1].container
        const open = await openGlyph(container, 1)
        expect(editor.state.selection.$from.parent.textContent).toBe('one')
        expect(menuItem('Turn into list', open)).not.toBeNull()
        await kind('Numbers')
        expect(getMarkdownContent(editor)).toBe('# Title\n\n1. one\n2. two')
        expect(editor.state.selection.$from.node(1).type.name).toBe('orderedList')
        expect(editor.state.selection.$from.parent.textContent).toBe('one')
    })

    it('the arrows move the focused item (Home and End to the ends), Enter runs it', async () => {
        const editor = await makeEditor('# Title\n\nA paragraph.')
        const container = created[created.length - 1].container
        await openGlyph(container, 1)
        expect(focused()).toBe('Turn into heading')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Turn into list')
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        expect(focused()).toBe('Callout')
        await userEvent.keyboard('{ArrowUp}')
        expect(focused()).toBe('Quote')
        await userEvent.keyboard('{End}')
        expect(focused()).toBe('Delete')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Turn into heading')
        await userEvent.keyboard('{Home}{ArrowUp}')
        expect(focused()).toBe('Delete')
        // The keys went to the menu, not the note.
        expect(editor.state.doc.textContent).toBe('TitleA paragraph.')
        // → opens the levels (mission 11, A3), the first chosen.
        // (On the block's own kind, "Text" in a paragraph; ↓ goes round
        // to the first level.)
        await userEvent.keyboard('{Home}{ArrowRight}')
        await waitFor(() => focused() === 'Text', 2000)
        await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(editor)).toBe('# Title\n\n### A paragraph.')
        expect(editor.isFocused).toBe(true)
        expect(editor.state.selection.$from.parent.type.name).toBe('heading')
    })

    it('Escape closes the menu and puts the caret back where it was, the note focused and unchanged', async () => {
        const editor = await makeEditor('# Title\n\nA paragraph.')
        const container = created[created.length - 1].container
        const markdown = getMarkdownContent(editor)
        await openGlyph(container, 1)
        // The glyph put the caret into its block before opening.
        const at = editor.state.selection.from
        expect(editor.state.selection.$from.parent.textContent).toBe('A paragraph.')
        expect(editor.isFocused).toBe(false)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
        expect(editor.isFocused).toBe(true)
        expect(editor.state.selection.from).toBe(at)
        expect(editor.state.selection.empty).toBe(true)
        expect(getMarkdownContent(editor)).toBe(markdown)
        // Typing goes on in the note, at the caret.
        await userEvent.keyboard('X')
        expect(editor.state.selection.$from.parent.textContent).toBe('XA paragraph.')
    })

    it('folds a block to its first line, and the blocks a selection spans behind the first; the ellipsis, the caret in what is hidden, or the chevron opens it again', async () => {
        const editor = await makeEditor('# Title\n\nFirst paragraph here, long enough that it wraps onto a second line in the narrow note the tests are run in.\n\nSecond.\n\nThird.')
        const container = created[created.length - 1].container
        const markdown = editor.storage.markdown.getMarkdown()
        const paragraphs = () => [...editor.view.dom.querySelectorAll('p')]
        const mark = () => editor.view.dom.querySelector('.ezco-mde-fold-mark') as HTMLElement | null
        const ellipsis = () => mark()?.querySelector('.ezco-mde-fold-ellipsis') as HTMLElement | null
        const lineBox = (p: Element) => {
            const range = document.createRange()
            range.selectNodeContents(p)
            return range.getClientRects()[0]
        }
        editor.commands.focus()
        runAction(editor, 'paragraph', 'Fold')
        await frames()
        // The paragraph stays, its first line alone, nothing gone; the caret stays in it.
        const head = paragraphs()[0]
        expect(head.getAttribute('data-fold')).toBe('head')
        expect(getComputedStyle(head).overflow).toBe('hidden')
        expect(head.getBoundingClientRect().height).toBeLessThan(lineBox(head).height * 1.5)
        expect(editor.storage.markdown.getMarkdown()).toBe(markdown)
        expect(editor.state.selection.$from.parent).toBe(editor.state.doc.child(1))
        // The ellipsis after the first line's end (or, where the line runs
        // to the block's edge, over its last word rather than outside the
        // note), centred on the line.
        const box = ellipsis()!.getBoundingClientRect()
        const line = lineBox(head)
        expect(box.left).toBeGreaterThanOrEqual(Math.min(line.right, head.getBoundingClientRect().right - box.width) - 1)
        expect(box.left).toBeLessThan(line.right + 20)
        expect(Math.abs((box.top + box.bottom) / 2 - (line.top + line.bottom) / 2)).toBeLessThan(3)
        expect(ellipsis()!.title).toBe('Unfold')
        // The gutter marks the head with a chevron.
        expect(glyphs(container).map((g) => (g.classList.contains('is-fold') ? 'chevron' : g.querySelector('svg') ? 'drawn' : g.textContent))).toEqual(['H1', 'chevron', 'drawn', 'drawn'])
        // The head is the active block, so the indicator stands over its
        // chevron: a press there opens the fold, not the block's menu.
        const indicator = container.querySelector('.ezco-mde-block-action-btn') as HTMLButtonElement
        await waitFor(() => indicator.style.opacity === '1', 2000)
        indicator.click()
        await frames()
        expect(mark()).toBeNull()
        expect(menu()).toBeNull()
        expect(paragraphs()[0].hasAttribute('data-fold')).toBe(false)
        runAction(editor, 'paragraph', 'Fold')
        await frames()
        ellipsis()!.click()
        await frames()
        expect(mark()).toBeNull()
        expect(paragraphs()[0].hasAttribute('data-fold')).toBe(false)
        // Two blocks spanned, folded behind the first: the caret, in what is
        // hidden, is moved out; back in the head it is left alone; arrowed
        // into what is hidden, it opens the fold.
        const second = paragraphs()[1]
        editor.commands.setTextSelection({ from: editor.view.posAtDOM(paragraphs()[0], 0) + 1, to: editor.view.posAtDOM(second, 0) + 2 })
        expect(editor.commands.foldSelection()).toBe(true)
        await frames()
        expect(ellipsis()?.title).toBe('Unfold: 1 block hidden')
        expect(getComputedStyle(paragraphs()[1]).display).toBe('none')
        expect(getComputedStyle(paragraphs()[0]).display).not.toBe('none')
        expect(editor.state.selection.$from.parent.textContent).toBe('Third.')
        editor.commands.setTextSelection(editor.view.posAtDOM(paragraphs()[0], 0) + 1)
        await frames()
        expect(mark()).not.toBeNull()
        editor.commands.setTextSelection(editor.view.posAtDOM(paragraphs()[1], 0) + 1)
        await frames()
        expect(mark()).toBeNull()
        // A heading folds its section (the whole note here); the chevron in the gutter opens it.
        runAction(editor, 'heading', 'Fold')
        await frames()
        expect(ellipsis()?.title).toBe('Unfold: 3 blocks hidden')
        expect(paragraphs().every((p) => getComputedStyle(p).display === 'none')).toBe(true)
        expect(glyphs(container).map((g) => g.classList.contains('is-fold'))).toEqual([true])
        glyphs(container)[0].click()
        await frames()
        expect(mark()).toBeNull()
        expect(editor.view.dom.querySelector('h1')).not.toBeNull()
    })

    it('offers a comment on a block when there is an author, quoting the block', async () => {
        const container = createTestContainer(`ba-${created.length}`)
        const editor = await createTestEditor(container, { content: 'One.\n\nTwo.', comments: { author: 'theo' } })
        created.push({ editor, container })
        const para = findNode(editor, 'paragraph')!
        const labels = actionsForNode(para.node, editor).map((a) => a.label)
        expect(labels.slice(-3)).toEqual(['Comment', 'Fold', 'Delete'])
        expect(actionsForNode(para.node).map((a) => a.label)).not.toContain('Comment')
        runAction(editor, 'paragraph', 'Comment')
        await frames()
        const draft = (editor.storage as any).comments.draft()
        expect(draft?.ranges).toEqual([{ from: para.pos + 1, to: para.pos + 1 + 'One.'.length }])
    })
})

describe('A nested list’s kind is not the block menu’s (m8 C3: the selection menu’s)', () => {
    const { typing } = trackEditors()
    const menu = () => document.querySelector<HTMLElement>('.ezco-mde-block-action-menu')
    /** Ctrl+/ where the caret is: the menu's labels, then the menu closed. */
    const labelsHere = async () => {
        await userEvent.keyboard('{Control>}/{/Control}')
        await waitFor(() => !!menu(), 2000)
        const labels = menuLabels(menu()!)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
        return labels
    }

    it('lists the top-level list’s kinds and none for the nested list the caret is in', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('* one{Enter}{Tab}two{Enter}three{Enter}{Shift>}{Tab}{/Shift}four')
        expect(getMarkdownContent(editor)).toBe('* one\n  * two\n  * three\n* four')
        await userEvent.keyboard('{ArrowUp}{ArrowUp}')
        await waitFor(() => editor.state.selection.$from.parent.textContent === 'two', 2000)
        const labels = await labelsHere()
        // The top-level list's own conversions still there (behind one row).
        expect(labels).toContain('Turn into list')
        expect(labels.some((l) => l.startsWith('Nested'))).toBe(false)
    })

    it('lists none for a list in a quote', async () => {
        const { editor } = await typing()
        await userEvent.keyboard('> - quoted{Enter}{Tab}deeper')
        expect(getMarkdownContent(editor)).toBe('> - quoted\n>   - deeper')
        expect((await labelsHere()).some((l) => l.startsWith('Nested'))).toBe(false)
    })
})

/**
 * Mission 10, item 6b gave the *selection* menu new icons, shortcuts and
 * two folds, and the shared menu (ui/context-menu.ts) the rows for them;
 * the block menu was to stay as it was, and this held its entries, their
 * order and their glyphs as they stood on the base.
 *
 * Mission 11 changes it on purpose (A3; the maintainer: "why wouldn't
 * other heading levels be applicable"): the heading levels are one row,
 * "Turn into heading", that opens all six with the block's own marked and
 * "Text" for a heading. The flat rows it replaces are gone (a paragraph's
 * "Heading 1" to "Heading 3"; a heading's five other levels and
 * "Paragraph"). A4 folds what is like them the same way: the list kinds
 * behind "Turn into list" (a paragraph's five rows, a list's four) and a
 * callout's kinds behind "Callout kind". Everything else is held as it
 * was.
 */
describe('The block menu’s rows, order and glyphs (m10 item 6b; the folds, m11 A3 and A4)', () => {
    const { created } = trackEditors()
    const menu = () => document.querySelector<HTMLElement>('.ezco-mde-block-action-menu')
    /** Each of the menu's own rows as [its glyph's text ("drawn" for a
     *  drawn icon), its label], in order. */
    const rows = (open: HTMLElement) =>
        [...open.querySelectorAll<HTMLElement>(':scope > .ezco-mde-context-menu-item')].map((row) => {
            const icon = row.querySelector('.ezco-mde-context-menu-item-icon')
            return [icon?.querySelector('svg') ? 'drawn' : (icon?.textContent ?? null), itemLabel(row)]
        })
    /** The menu of the block the caret is put in, by its key. */
    async function menuAt(content: string, text: string): Promise<HTMLElement> {
        const container = createTestContainer(`ba-same-${created.length}`)
        const editor = await createTestEditor(container, { content, comments: { author: 'theo' } })
        created.push({ editor, container })
        await frames()
        let pos = -1
        editor.state.doc.descendants((node, p) => {
            if (pos < 0 && node.isText && node.text?.includes(text)) pos = p
        })
        editor.chain().focus().setTextSelection(pos + 1).run()
        await frames()
        await userEvent.keyboard('{Control>}/{/Control}')
        await waitFor(() => !!menu() && focusedLabel() !== null, 2000)
        return menu()!
    }
    const close = async () => {
        for (let i = 0; i < 2 && menu(); i++) await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
    }
    const submenu = () => menu()?.querySelector<HTMLElement>('.ezco-mde-context-submenu') ?? null
    /** The rows behind the folding row `label`, opened by a press: each as
     *  [drawn or its glyph, its label, whether it is marked]. */
    async function unfold(label: string) {
        const row = menuItem(label, menu()!)!
        await userEvent.click(row)
        await waitFor(() => !!submenu() && row.getAttribute('aria-expanded') === 'true', 2000)
        return [...submenu()!.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')].map((item) => {
            const icon = item.querySelector('.ezco-mde-context-menu-item-icon')
            return [icon?.querySelector('svg') ? 'drawn' : (icon?.textContent ?? null), itemLabel(item), item.getAttribute('aria-checked') === 'true']
        })
    }
    const LEVELS = [1, 2, 3, 4, 5, 6].map((level) => `Heading ${level}`)

    it('a paragraph’s, a heading’s and a list’s: the rows, their order and their glyphs', async () => {
        expect(rows(await menuAt('One.\n\nTwo.', 'One.'))).toEqual([
            ['drawn', 'Turn into heading'], ['drawn', 'Turn into list'],
            ['drawn', 'Quote'], ['drawn', 'Callout'],
            ['drawn', 'Comment'], ['drawn', 'Fold'], ['drawn', 'Delete'],
        ])
        await close()
        expect(rows(await menuAt('## Title\n\nTwo.', 'Title'))).toEqual([
            ['drawn', 'Turn into heading'],
            ['drawn', 'Comment'], ['drawn', 'Fold'], ['drawn', 'Delete'],
        ])
        await close()
        expect(rows(await menuAt('* one\n* two', 'one'))).toEqual([
            ['drawn', 'Turn into list'],
            ['drawn', 'Lift to paragraphs'],
            ['drawn', 'Comment'], ['drawn', 'Fold'], ['drawn', 'Delete'],
        ])
        await close()
        expect(rows(await menuAt('> [!tip] Mind\n> body', 'body'))).toEqual([
            ['drawn', 'Callout kind'], ['drawn', 'Collapsible'],
            ['drawn', 'Plain quote'], ['drawn', 'Paragraphs'],
            ['drawn', 'Comment'], ['drawn', 'Fold'], ['drawn', 'Delete'],
        ])
    })

    it('"Turn into list" opens the five kinds: none marked for a paragraph, the list’s own for a list; "Callout kind" the kinds, its own marked', async () => {
        const KINDS = ['Bullets', 'Dashes', 'Numbers', 'Letters', 'Tasks']
        await menuAt('One.\n\nTwo.', 'One.')
        expect(await unfold('Turn into list')).toEqual(KINDS.map((label) => ['drawn', label, false]))
        await close()
        await menuAt('- one\n- two', 'one')
        expect(await unfold('Turn into list')).toEqual(KINDS.map((label) => ['drawn', label, label === 'Dashes']))
        await close()
        await menuAt('a. one\nb. two', 'one')
        expect(await unfold('Turn into list')).toEqual(KINDS.map((label) => ['drawn', label, label === 'Letters']))
        // A kind chosen converts the whole list; its own, chosen, changes nothing.
        await userEvent.click(menuItem('Letters', submenu()!)!)
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(created[created.length - 1].editor)).toBe('a. one\nb. two')
        await userEvent.keyboard('{Control>}/{/Control}')
        await waitFor(() => !!menu() && focusedLabel() !== null, 2000)
        await unfold('Turn into list')
        await userEvent.click(menuItem('Tasks', submenu()!)!)
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(created[created.length - 1].editor)).toContain('[ ] one')
        await menuAt('> [!tip] Mind\n> body', 'body')
        expect((await unfold('Callout kind')).map(([, label, marked]) => `${label}${marked ? '*' : ''}`)).toEqual(['Note', 'Info', 'Tip*', 'Warning', 'Danger', 'Example', 'Quote', 'Other kind…'])
        await userEvent.click(menuItem('Warning', submenu()!)!)
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(created[created.length - 1].editor)).toBe('> [!warning] Mind\n> body')
    })

    it('every row of every block’s menu has a drawn icon: no character stands in the icon column (A fix 5)', async () => {
        const blocks: [string, string][] = [
            ['One.\n\nTwo.', 'One.'],
            ['## Title\n\nTwo.', 'Title'],
            ['* one\n* two', 'one'],
            ['- [ ] one\n- [x] two', 'one'],
            ['> quoted\n\nTwo.', 'quoted'],
            ['> [!tip] Mind\n> body', 'body'],
            ['| a | b |\n|---|---|\n| c | d |', 'c'],
            ['---\ntitle: T\n---\n\nOne.', 'title'],
        ]
        for (const [content, text] of blocks) {
            const listed = rows(await menuAt(content, text))
            expect(listed.length).toBeGreaterThan(2)
            expect(listed.filter(([glyph]) => glyph !== 'drawn')).toEqual([])
            await close()
        }
    })

    it('"Turn into heading" opens every level and "Text": "Text" marked in a paragraph, the block’s own level in a heading', async () => {
        await menuAt('One.\n\nTwo.', 'One.')
        expect(await unfold('Turn into heading')).toEqual([...LEVELS.map((label) => ['drawn', label, false]), ['drawn', 'Text', true]])
        await close()
        // The maintainer's case: a note with one H1.
        await menuAt('# Title\n\nTwo.', 'Title')
        expect(await unfold('Turn into heading')).toEqual([...LEVELS.map((label) => ['drawn', label, label === 'Heading 1']), ['drawn', 'Text', false]])
        await close()
        await menuAt('#### Title\n\nTwo.', 'Title')
        expect(await unfold('Turn into heading')).toEqual([...LEVELS.map((label) => ['drawn', label, label === 'Heading 4']), ['drawn', 'Text', false]])
        // One set of icons: each a drawing in the menus' 16px box, no two alike.
        const icons = [...submenu()!.querySelectorAll<SVGElement>('.ezco-mde-context-menu-item-icon > svg')]
        expect(icons.map((svg) => [svg.getBoundingClientRect().width, svg.getBoundingClientRect().height])).toEqual(icons.map(() => [16, 16]))
        expect(new Set(icons.map((svg) => svg.innerHTML)).size).toBe(7)
    })

    it('a level chosen from the fold makes the heading, the one it already is changes nothing, and "Text" turns it back', async () => {
        for (const level of [1, 2, 3, 4, 5, 6]) {
            await menuAt('One.\n\nTwo.', 'One.')
            await unfold('Turn into heading')
            await userEvent.click(menuItem(`Heading ${level}`, submenu()!)!)
            await waitFor(() => !menu(), 2000)
            const { editor } = created[created.length - 1]
            expect(getMarkdownContent(editor)).toBe(`${'#'.repeat(level)} One.\n\nTwo.`)
            expect(editor.isFocused).toBe(true)
        }
        await menuAt('### Title\n\nTwo.', 'Title')
        const { editor } = created[created.length - 1]
        await unfold('Turn into heading')
        await userEvent.click(menuItem('Heading 3', submenu()!)!)
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(editor)).toBe('### Title\n\nTwo.')
        await userEvent.keyboard('{Control>}/{/Control}')
        await waitFor(() => !!menu() && focusedLabel() !== null, 2000)
        await unfold('Turn into heading')
        await userEvent.click(menuItem('Text', submenu()!)!)
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(editor)).toBe('Title\n\nTwo.')
    })

    it('several blocks selected: the levels are folded the same way, with "Text"', async () => {
        const container = createTestContainer(`ba-same-${created.length}`)
        const editor = await createTestEditor(container, { content: 'One.\n\nTwo.\n\nThree.' })
        created.push({ editor, container })
        await frames()
        editor.chain().focus().setTextSelection({ from: 2, to: 9 }).run()
        await frames()
        await userEvent.keyboard('{Control>}/{/Control}')
        await waitFor(() => !!menu() && focusedLabel() !== null, 2000)
        expect(menuLabels(menu()!).filter((label) => label.startsWith('Heading'))).toEqual([])
        expect(await unfold('Turn into heading')).toEqual([...LEVELS.map((label) => ['drawn', label, false]), ['drawn', 'Text', true]])
        await userEvent.click(menuItem('Heading 5', submenu()!)!)
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(editor)).toBe('##### One.\n\n##### Two.\n\nThree.')
    })

    it('has no key at a row’s end, Delete in the rows’ own colour, and the rows’ box as it was', async () => {
        const open = await menuAt('One.\n\nTwo.', 'One.')
        // Two rows fold (the levels, the list kinds): a chevron at the
        // end of each, nothing open.
        expect([...open.querySelectorAll('[aria-haspopup]')].map((row) => itemLabel(row as HTMLElement))).toEqual(['Turn into heading', 'Turn into list'])
        expect(open.querySelectorAll('.ezco-mde-context-menu-shortcut, .ezco-mde-context-submenu').length).toBe(0)
        // Two lines between three sections, as before.
        expect(open.querySelectorAll('.ezco-mde-context-menu-separator').length).toBe(1)
        expect(open.querySelector('.ezco-mde-context-menu-separator')?.nextElementSibling).toBe(menuItem('Comment', open))
        // → on a row that folds nothing opens nothing.
        await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}')
        expect(focusedLabel()).toBe('Quote')
        expect(open.querySelector('.ezco-mde-context-submenu')).toBeNull()
        expect(getComputedStyle(menuItem('Delete', open)!).color).toBe(getComputedStyle(menuItem('Fold', open)!).color)
        // The rows' height and the glyph column's place, as measured
        // before: 30.9px rows, a 20px column 10px in.
        const first = menuItem('Quote', open)!
        expect(first.getBoundingClientRect().height).toBeCloseTo(30.9, 0)
        const column = first.querySelector('.ezco-mde-context-menu-item-icon')!.getBoundingClientRect()
        expect(column.width).toBeCloseTo(20, 0)
        expect(column.left - first.getBoundingClientRect().left).toBeCloseTo(10, 0)
    })
})
