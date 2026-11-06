// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { EditorView } from '@codemirror/view'
import { NodeSelection } from '@tiptap/pm/state'
import { getFileIcon } from '@joinezco/codeblock'
import { foldRangeFor, foldsOf } from './folding'
import { codeRuns } from './code-runs'
import type { MarkdownEditor } from '../index'
import { getMarkdownContent, posOf, trackEditors, waitFor } from '../../../test/utils'

/**
 * Fences standing next to each other are one window with tabs
 * (code-tabs.ts): one shown, the others hidden; a tab shows its block, its
 * × deletes it, "+" adds one with its field open; the caret never lands in
 * a hidden block; a fence typed after a group stands apart from it.
 */
const { make, openVault } = trackEditors()

const GROUP = '# Tabs\n\nBefore.\n\n```ts\nconst a = 1\n```\n\n```css\n.card { display: flex; }\n```\n\n```json\n{ "a": 1 }\n```\n\nAfter.'

const blocks = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.ezco-mde-body > .cm-editor')]
const shown = (c: HTMLElement) => blocks(c).filter((b) => b.getAttribute('data-tab-hidden') !== 'true')
const tabs = (b: HTMLElement) => [...b.querySelectorAll<HTMLElement>('.cm-toolbar-tab')].map((t) => (t.classList.contains('cm-toolbar-tab-add') ? '+' : t.querySelector('.cm-toolbar-tab-label')!.textContent))
const field = (b: HTMLElement) => b.querySelector<HTMLInputElement>('.cm-toolbar-input')!
const kinds = (editor: MarkdownEditor) => editor.state.doc.content.content.map((n) => n.type.name)

async function open(content = GROUP) {
    const made = make({ content, size: { width: 900, height: 600, scroll: true } })
    await waitFor(() => blocks(made.container).length === 3 && blocks(made.container).every((b) => !!b.querySelector('.cm-toolbar-input')), 5000)
    await waitFor(() => shown(made.container).length === 1, 2000)
    return made
}

describe('Code tabs', () => {
    it('draws adjacent fences as one window: the first shown with every tab, the rest hidden; a tab shows its block', async () => {
        const { editor, container } = await open()
        expect(shown(container)).toEqual([blocks(container)[0]])
        expect(tabs(shown(container)[0])).toEqual(['css', 'json', '+'])
        expect(field(shown(container)[0]).value).toBe('ts')
        expect(shown(container)[0].querySelector('.cm-toolbar-input-container .cm-toolbar-tab-close')?.hasAttribute('hidden')).toBe(false)
        // The note is written as it was: fences, one after another.
        expect(getMarkdownContent(editor)).toBe(GROUP)
        // The second tab pressed: its block shown, the first a tab before it.
        ;(shown(container)[0].querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab') as HTMLElement).click()
        await waitFor(() => shown(container)[0] === blocks(container)[1], 2000)
        expect(field(shown(container)[0]).value).toBe('css')
        expect(tabs(shown(container)[0])).toEqual(['ts', 'json', '+'])
        expect(shown(container)[0].querySelectorAll('.cm-toolbar-tabs-before .cm-toolbar-tab')).toHaveLength(1)
        expect(getMarkdownContent(editor)).toBe(GROUP)
    })

    it('keeps the caret out of hidden blocks: down out of the shown block leaves the group, up into the group enters the shown block', async () => {
        const { editor, container } = await open()
        await userEvent.click(shown(container)[0].querySelector('.cm-content') as HTMLElement)
        const view = EditorView.findFromDOM(shown(container)[0])!
        await waitFor(() => view.hasFocus, 2000)
        await userEvent.keyboard('{End}{ArrowDown}')
        await waitFor(() => editor.state.selection.$from.parent.textContent === 'After.', 2000)
        expect(document.activeElement).toBe(editor.view.dom)
        // Up from the paragraph after: into the shown block (the first), not the hidden last one.
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => EditorView.findFromDOM(blocks(container)[0])!.hasFocus, 2000)
        expect(shown(container)).toEqual([blocks(container)[0]])
        // A tab chosen while the caret is in the group: the caret goes to the block shown.
        // (The note's selection is on the block, or in it once the code
        // editor's focus has been forwarded.)
        await waitFor(() => {
            const sel = editor.state.selection
            return sel instanceof NodeSelection ? sel.node.type.name === 'ezcodeBlock' : sel.$from.parent.type.name === 'ezcodeBlock'
        }, 2000)
        ;(shown(container)[0].querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab') as HTMLElement).click()
        await waitFor(() => shown(container)[0] === blocks(container)[1], 2000)
        const $from = editor.state.selection.$from
        expect($from.depth >= 1 ? $from.node(1).attrs.language : null).toBe('css')
        // And the focus with it: typing goes into the block shown, not the hidden one.
        await waitFor(() => EditorView.findFromDOM(blocks(container)[1])!.hasFocus, 2000)
        await userEvent.keyboard('x')
        await waitFor(() => blocks(container)[1].querySelector('.cm-content')!.textContent!.startsWith('x'), 2000)
        expect(blocks(container)[0].querySelector('.cm-content')!.textContent).toBe('const a = 1')
    })

    it('adds a block to the group from "+", shown, its field open; × deletes a block, the tab beside it shown', async () => {
        const { editor, container } = await open()
        ;(shown(container)[0].querySelector('.cm-toolbar-tab-add') as HTMLElement).click()
        await waitFor(() => blocks(container).length === 4, 3000)
        await waitFor(() => blocks(container).map((b) => b.getAttribute('data-tab-hidden')).join() === 'true,true,true,false', 3000)
        expect(kinds(editor).slice(0, 7)).toEqual(['heading', 'paragraph', 'ezcodeBlock', 'ezcodeBlock', 'ezcodeBlock', 'ezcodeBlock', 'paragraph'])
        expect(tabs(shown(container)[0])).toEqual(['ts', 'css', 'json', '+'])
        // The new block's field is focused with its dropdown open, as a typed fence's is.
        await waitFor(() => document.activeElement === field(shown(container)[0]), 3000)
        await waitFor(() => shown(container)[0].querySelectorAll('.cm-search-result').length > 0, 3000)
        // × on the shown (new, last) block: gone, the one before it shown.
        ;(shown(container)[0].querySelector('.cm-toolbar-input-container .cm-toolbar-tab-close') as HTMLElement).click()
        await waitFor(() => blocks(container).length === 3, 3000)
        await waitFor(() => shown(container)[0] === blocks(container)[2], 2000)
        expect(field(shown(container)[0]).value).toBe('json')
        expect(tabs(shown(container)[0])).toEqual(['ts', 'css', '+'])
        // × on another tab: that block gone, the shown one kept.
        ;(shown(container)[0].querySelector('.cm-toolbar-tabs-before .cm-toolbar-tab .cm-toolbar-tab-close') as HTMLElement).click()
        await waitFor(() => blocks(container).length === 2, 3000)
        await waitFor(() => tabs(shown(container)[0]).join() === 'css,+', 2000)
        expect(field(shown(container)[0]).value).toBe('json')
        expect(getMarkdownContent(editor)).toBe('# Tabs\n\nBefore.\n\n```css\n.card { display: flex; }\n```\n\n```json\n{ "a": 1 }\n```\n\nAfter.')
        // Escape in a new, empty block's field gives the block up, as for a typed fence.
        ;(shown(container)[0].querySelector('.cm-toolbar-tab-add') as HTMLElement).click()
        await waitFor(() => blocks(container).length === 3, 3000)
        await waitFor(() => document.activeElement === field(shown(container)[0]), 3000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => blocks(container).length === 2, 3000)
    })

    it('keeps a fence typed right after a group apart from it, and one the slash command makes; a group folds as one', async () => {
        const { editor, container } = await open()
        // The paragraph after the group made a fence by typing: the
        // group's "+" is the way in, so an empty paragraph keeps it apart.
        editor.commands.focus(posOf(editor, 'After.'))
        await userEvent.keyboard('```')
        await waitFor(() => blocks(container).length === 4, 3000)
        // (A paragraph follows the last block: the note's trailing one.)
        expect(kinds(editor).slice(0, 7).join()).toBe('heading,paragraph,ezcodeBlock,ezcodeBlock,ezcodeBlock,paragraph,ezcodeBlock')
        expect(codeRuns(editor.state.doc).map((r) => r.blocks.length)).toEqual([3, 1])
        await waitFor(() => shown(container).length === 2, 2000)
        expect(getMarkdownContent(editor)).toContain('```\n\n \n\n```')
        // The group folds as one block: its three fences.
        const run = codeRuns(editor.state.doc)[0]
        expect(foldRangeFor(editor.state.doc, run.blocks[1].pos)).toEqual({ from: run.from, to: run.to })
    })

    it('keeps the new tab shown once it is given a file, and a merged tab’s icon on the pointer', async () => {
        const { editor, container } = await open()
        ;(shown(container)[0].querySelector('.cm-toolbar-tab-add') as HTMLElement).click()
        await waitFor(() => blocks(container).length === 4 && shown(container)[0] === blocks(container)[3], 3000)
        await waitFor(() => document.activeElement === field(shown(container)[0]), 3000)
        await waitFor(() => shown(container)[0].querySelectorAll('.cm-search-result').length > 0, 3000)
        // "Create new file", named: the block is given the file, and stays the shown one.
        const create = [...shown(container)[0].querySelectorAll<HTMLElement>('.cm-search-result')].find((r) => r.textContent?.includes('Create new file'))!
        create.click()
        await userEvent.keyboard('made.ts{Enter}')
        await waitFor(() => getMarkdownContent(editor).includes('```made.ts'), 4000)
        await waitFor(() => tabs(shown(container)[0]).join() === 'ts,css,json,+', 3000)
        expect(blocks(container).map((b) => b.getAttribute('data-tab-hidden')).join()).toBe('true,true,true,false')
        expect(field(shown(container)[0]).value).toBe('made.ts')
        // Pointed at, a tab that joined a group keeps its icon (the search glyph while over the field).
        const icon = shown(container)[0].querySelector('.cm-toolbar-state-icon') as HTMLElement
        field(shown(container)[0]).blur()
        await waitFor(() => icon.textContent === getFileIcon('made.ts').glyph, 2000)
        const atRest = icon.textContent
        shown(container)[0].querySelector('.cm-toolbar-tabs-before')!.dispatchEvent(new PointerEvent('pointerenter'))
        expect(icon.textContent).toBe(atRest)
        shown(container)[0].querySelector('.cm-toolbar-input-container')!.dispatchEvent(new PointerEvent('pointerenter'))
        expect(icon.textContent).not.toBe('')
        expect(icon.textContent).not.toBe(atRest)
        shown(container)[0].querySelector('.cm-toolbar-input-container')!.dispatchEvent(new PointerEvent('pointerleave'))
        expect(icon.textContent).toBe(atRest)
    })

    it('scrolls the tabs sideways once they outgrow the bar, bringing the shown tab into view, the wheel scrolling them', async () => {
        const many = Array.from({ length: 14 }, (_, i) => `\`\`\`file-number-${i}.ts\nconst v${i} = ${i}\n\`\`\``).join('\n\n')
        const made = make({ content: `# Many\n\n${many}\n\nAfter.`, size: { width: 560, height: 500, scroll: true } })
        const { editor, container } = made
        await waitFor(() => blocks(container).length === 14 && blocks(container).every((b) => !!b.querySelector('.cm-toolbar-input')), 8000)
        await waitFor(() => shown(container).length === 1, 2000)
        const strip = () => shown(container)[0].querySelector('.cm-toolbar-strip') as HTMLElement
        await waitFor(() => strip().scrollWidth > strip().clientWidth, 2000)
        await new Promise((r) => requestAnimationFrame(r))
        // Nothing past the block: the strip clips and scrolls; more lies to the right.
        const block = shown(container)[0].getBoundingClientRect()
        expect(strip().getBoundingClientRect().right).toBeLessThanOrEqual(block.right + 1)
        expect(strip().scrollWidth).toBeGreaterThan(strip().clientWidth + 200)
        expect(strip().scrollLeft).toBe(0)
        // The last tab shown: the strip scrolled to it, the field in view.
        let at = 0
        editor.state.doc.forEach((_n, o, i) => {
            if (i === 2) at = o
        })
        editor.commands.activateCodeTab(at, 13)
        await waitFor(() => shown(container)[0] === blocks(container)[13], 3000)
        await waitFor(() => strip().scrollLeft > 0, 3000)
        const f = field(shown(container)[0]).getBoundingClientRect()
        const r = strip().getBoundingClientRect()
        expect(f.left).toBeGreaterThanOrEqual(r.left)
        expect(f.right).toBeLessThanOrEqual(r.right + 1)
        // The dropdown hangs from the field where it is now shown.
        field(shown(container)[0]).focus()
        field(shown(container)[0]).click()
        await waitFor(() => shown(container)[0].querySelectorAll('.cm-search-result').length > 0, 3000)
        const drop = shown(container)[0].querySelector('.cm-search-results')!.getBoundingClientRect()
        expect(Math.abs(drop.left - shown(container)[0].querySelector('.cm-toolbar-input-container')!.getBoundingClientRect().left)).toBeLessThanOrEqual(1)
        await userEvent.keyboard('{Escape}')
        // The wheel, turned down, scrolls the strip back.
        const before = strip().scrollLeft
        strip().dispatchEvent(new WheelEvent('wheel', { deltaY: -200, deltaX: 0, bubbles: true, cancelable: true }))
        await waitFor(() => strip().scrollLeft < before, 2000)
    })

    it('keeps the slash command’s fence apart from a group too', async () => {
        // Asked for in the empty paragraph right after the group, the fence
        // goes after that paragraph, which stays between.
        const { editor, container } = await open(GROUP.replace(/\n\nAfter\.$/, '\n\n\u00A0'))
        expect(kinds(editor).slice(2)).toEqual(['ezcodeBlock', 'ezcodeBlock', 'ezcodeBlock', 'paragraph'])
        editor.commands.focus('end')
        await userEvent.keyboard('/code')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu .ezco-mde-slash-item'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => blocks(container).length === 4, 3000)
        expect(codeRuns(editor.state.doc).map((r) => r.blocks.length)).toEqual([3, 1])
        expect(kinds(editor).slice(2, 7)).toEqual(['ezcodeBlock', 'ezcodeBlock', 'ezcodeBlock', 'paragraph', 'ezcodeBlock'])
    })
})

/**
 * Runs are per parent (code-runs.ts): a fence inside a list item (a quote,
 * a callout) is drawn as the window too, and adjacent fences there are one
 * window with tabs, with the same caret rules, fold, "+" and ×; a fence
 * typed or asked for right after a nested group is kept apart by the same
 * empty paragraph.
 */
const NESTED = [
    '# Nested',
    '',
    '1. One fence:',
    '',
    '   ```sh',
    '   pnpm install',
    '   ```',
    '',
    '2. Two fences:',
    '',
    '   ```ts',
    '   export const b = 2',
    '   ```',
    '',
    '   ```css',
    '   .card { display: flex; }',
    '   ```',
    '',
    '   Tail.',
    '',
    '3. Then a paragraph.',
    '',
    'After.',
].join('\n')

const fences = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.ezco-mde-body .cm-editor[data-fence]')]
const shownFences = (c: HTMLElement) => fences(c).filter((b) => b.getAttribute('data-tab-hidden') !== 'true')
/** The children of the `n`th list item of the first list, by kind. */
const itemKinds = (editor: MarkdownEditor, n: number) => {
    const list = editor.state.doc.content.content.find((node) => node.type.name === 'orderedList')!
    return list.child(n).content.content.map((node) => node.type.name)
}

async function openNested(content = NESTED) {
    const made = make({ content, size: { width: 900, height: 700, scroll: true } })
    await waitFor(() => fences(made.container).length === 3 && fences(made.container).every((b) => !!b.querySelector('.cm-toolbar-input')), 5000)
    await waitFor(() => shownFences(made.container).length === 2, 2000)
    return made
}

describe('Code tabs inside a list item', () => {
    it('draws a nested fence as the window, adjacent nested fences as one window with tabs, the first tab’s glyph on the line numbers’ column; the note as written', async () => {
        const { editor, container } = await openNested()
        expect(getMarkdownContent(editor)).toBe(NESTED)
        const [sh, ts, css] = fences(container)
        expect(fences(container).map((f) => f.closest('li') !== null)).toEqual([true, true, true])
        // The window's chrome on the lone nested fence: a close button on
        // its tab, "+" after it, and the bar in the flow of the block (the
        // plain rendering's bar is sticky).
        expect(sh.querySelector('.cm-toolbar-input-container .cm-toolbar-tab-close')?.hasAttribute('hidden')).toBe(false)
        expect(sh.querySelector('.cm-toolbar-tab-add')).not.toBeNull()
        expect(getComputedStyle(sh.querySelector('.cm-panels-top')!).position).toBe('static')
        // The two adjacent ones: the first shown with the second's tab, the second not drawn.
        expect(shownFences(container)).toEqual([sh, ts])
        expect(tabs(ts)).toEqual(['css', '+'])
        expect(field(ts).value).toBe('ts')
        expect(getComputedStyle(css).display).toBe('none')
        expect(css.getBoundingClientRect().height).toBe(0)
        // The first tab's glyph stands on the line numbers' column: right
        // edges level, as for a fence at the top level (layout.test.ts).
        await waitFor(() => [...ts.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].some((c) => (c.textContent?.trim().length ?? 0) > 0), 3000)
        await new Promise((r) => requestAnimationFrame(r))
        const glyph = ts.querySelector<HTMLElement>('.cm-toolbar-state-icon')!
        const numbered = [...ts.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')].find((c) => (c.textContent?.trim().length ?? 0) > 0)!
        expect(Math.abs(glyph.getBoundingClientRect().right - numbered.getBoundingClientRect().right)).toBeLessThanOrEqual(1)
        // The window stands in the item, right of its number.
        const item = ts.closest('li')!
        expect(ts.getBoundingClientRect().left).toBeGreaterThanOrEqual(item.getBoundingClientRect().left)
        expect(ts.getBoundingClientRect().left).toBeGreaterThan(item.querySelector('p')!.getBoundingClientRect().left - 1)
        // Runs: one per parent, so the three fences are two runs, and the
        // top-level paragraphs around the list are in none.
        expect(codeRuns(editor.state.doc).map((r) => r.blocks.length)).toEqual([1, 2])
        // A tab pressed shows its block, the first now a tab before it.
        ;(ts.querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab') as HTMLElement).click()
        await waitFor(() => shownFences(container)[1] === css, 2000)
        expect(tabs(css)).toEqual(['ts', '+'])
        expect(getComputedStyle(ts).display).toBe('none')
        expect(getMarkdownContent(editor)).toBe(NESTED)
    })

    it('keeps the caret out of a hidden nested block: down out of the shown one leaves the group, up into it enters the shown one', async () => {
        const { editor, container } = await openNested()
        const ts = fences(container)[1]
        await userEvent.click(ts.querySelector('.cm-content') as HTMLElement)
        const view = EditorView.findFromDOM(ts)!
        await waitFor(() => view.hasFocus, 2000)
        await userEvent.keyboard('{End}{ArrowDown}')
        await waitFor(() => editor.state.selection.$from.parent.textContent === 'Tail.', 2000)
        expect(document.activeElement).toBe(editor.view.dom)
        // Up from the paragraph after: into the shown block, not the hidden last one.
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => EditorView.findFromDOM(ts)!.hasFocus, 2000)
        expect(shownFences(container)[1]).toBe(ts)
        // (The note's selection is on the block, or in it once the code
        // editor's focus has been forwarded.)
        const inTs = () => {
            const sel = editor.state.selection
            return sel instanceof NodeSelection ? sel.node.attrs.language === 'ts' : sel.$from.parent.type.name === 'ezcodeBlock' && sel.$from.parent.attrs.language === 'ts'
        }
        await waitFor(inTs, 2000)
        // A tab chosen while the caret is in the group: the caret goes to the block shown.
        ;(ts.querySelector('.cm-toolbar-tabs-after .cm-toolbar-tab') as HTMLElement).click()
        await waitFor(() => shownFences(container)[1] === fences(container)[2], 2000)
        const $from = editor.state.selection.$from
        expect($from.parent.type.name === 'ezcodeBlock' ? $from.parent.attrs.language : null).toBe('css')
        // And the focus with it: typing goes into the block shown, not the hidden one.
        await waitFor(() => EditorView.findFromDOM(fences(container)[2])!.hasFocus, 2000)
        await userEvent.keyboard('x')
        await waitFor(() => fences(container)[2].querySelector('.cm-content')!.textContent!.startsWith('x'), 2000)
        expect(fences(container)[1].querySelector('.cm-content')!.textContent).toBe('export const b = 2')
    })

    it('adds a block to a nested group from "+", inside the item; × deletes one, the note written without it', async () => {
        const { editor, container } = await openNested()
        const ts = fences(container)[1]
        ;(ts.querySelector('.cm-toolbar-tab-add') as HTMLElement).click()
        await waitFor(() => fences(container).length === 4, 3000)
        expect(itemKinds(editor, 1)).toEqual(['paragraph', 'ezcodeBlock', 'ezcodeBlock', 'ezcodeBlock', 'paragraph'])
        await waitFor(() => shownFences(container)[1] === fences(container)[3], 2000)
        expect(tabs(shownFences(container)[1])).toEqual(['ts', 'css', '+'])
        await waitFor(() => document.activeElement === field(shownFences(container)[1]), 3000)
        // × on the new, shown block: gone, the one before it shown.
        ;(shownFences(container)[1].querySelector('.cm-toolbar-input-container .cm-toolbar-tab-close') as HTMLElement).click()
        await waitFor(() => fences(container).length === 3, 3000)
        await waitFor(() => shownFences(container)[1] === fences(container)[2], 2000)
        expect(field(shownFences(container)[1]).value).toBe('css')
        // × on the other tab: that block gone, the shown one kept, the note without it.
        ;(shownFences(container)[1].querySelector('.cm-toolbar-tabs-before .cm-toolbar-tab .cm-toolbar-tab-close') as HTMLElement).click()
        await waitFor(() => fences(container).length === 2, 3000)
        expect(itemKinds(editor, 1)).toEqual(['paragraph', 'ezcodeBlock', 'paragraph'])
        expect(getMarkdownContent(editor)).toBe(NESTED.replace('   ```ts\n   export const b = 2\n   ```\n\n', ''))
    })

    it('keeps a fence typed right after a nested group apart from it, and one the slash command makes', async () => {
        const { editor, container } = await openNested()
        // "Tail." made a fence by typing: an empty paragraph keeps it apart.
        editor.commands.focus(posOf(editor, 'Tail.'))
        await userEvent.keyboard('```')
        await waitFor(() => fences(container).length === 4, 3000)
        expect(itemKinds(editor, 1)).toEqual(['paragraph', 'ezcodeBlock', 'ezcodeBlock', 'paragraph', 'ezcodeBlock'])
        expect(codeRuns(editor.state.doc).map((r) => r.blocks.length)).toEqual([1, 2, 1])
        await waitFor(() => shownFences(container).length === 3, 2000)
        // The empty paragraph is written as a non-breaking space, indented with the item.
        expect(getMarkdownContent(editor)).toContain('   ```\n\n    \n\n   ```')
        // Asked for by the slash command in an empty paragraph right after
        // the group: the fence goes after that paragraph, which stays between.
        const { editor: e2, container: c2 } = await openNested(NESTED.replace('   Tail.', '    '))
        expect(itemKinds(e2, 1)).toEqual(['paragraph', 'ezcodeBlock', 'ezcodeBlock', 'paragraph'])
        let empty = -1
        e2.state.doc.descendants((node, pos) => {
            if (node.type.name === 'paragraph' && node.textContent.trim() === '' && e2.state.doc.resolve(pos).depth > 0) empty = pos
        })
        expect(empty).toBeGreaterThan(0)
        e2.commands.focus(empty + 1)
        await userEvent.keyboard('/code')
        await waitFor(() => !!document.querySelector('.ezco-mde-slash-menu .ezco-mde-slash-item'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => fences(c2).length === 4, 3000)
        expect(itemKinds(e2, 1)).toEqual(['paragraph', 'ezcodeBlock', 'ezcodeBlock', 'paragraph', 'ezcodeBlock'])
        expect(codeRuns(e2.state.doc).map((r) => r.blocks.length)).toEqual([1, 2, 1])
    })

    it('folds a nested group as one block: the second fence hidden behind the first’s bar, the rest of the list untouched', async () => {
        const { editor, container } = await openNested()
        const run = codeRuns(editor.state.doc)[1]
        expect(foldRangeFor(editor.state.doc, run.blocks[1].pos)).toEqual({ from: run.from, to: run.to })
        expect(editor.commands.foldBlock(run.blocks[0].pos)).toBe(true)
        // The fold is the group, not the list it stands in.
        expect(foldsOf(editor.state)).toEqual([{ from: run.from, to: run.to }])
        const [, ts, css] = fences(container)
        await waitFor(() => ts.getAttribute('data-fold') === 'head' && css.getAttribute('data-fold') === 'hidden', 2000)
        expect(ts.querySelector('.cm-scroller')!.getBoundingClientRect().height).toBe(0)
        expect(ts.querySelector('.cm-toolbar-panel')!.getBoundingClientRect().height).toBeGreaterThan(0)
        expect(getComputedStyle(css).display).toBe('none')
        const tail = [...container.querySelectorAll('li p')].find((p) => p.textContent === 'Tail.')!
        expect(tail.getBoundingClientRect().height).toBeGreaterThan(0)
        // The ellipsis after the bar opens it again.
        const mark = container.querySelector<HTMLElement>('.ezco-mde-fold-mark .ezco-mde-fold-ellipsis')
        expect(mark).not.toBeNull()
        expect(getComputedStyle(mark!.parentElement!).position).toBe('absolute')
        mark!.click()
        await waitFor(() => foldsOf(editor.state).length === 0, 2000)
        await waitFor(() => ts.querySelector('.cm-scroller')!.getBoundingClientRect().height > 0, 2000)
        expect(getMarkdownContent(editor)).toBe(NESTED)
    })
})

/**
 * Mission 2, 3c: the maintainer saw fences in lists drawn plain in Firefox.
 * They were: an unnamed fence of a language with services waited for its
 * stand-in's write before it was built (1.3 to 2.6s in Firefox's OPFS), and
 * the note's load removed nested fences' stand-ins as stale. Measured here
 * as the demo has it (`standIns: true`, over a vault), at every depth.
 */
describe('The window at every depth, with stand-ins', () => {
    const DEEP = [
        '# Nested', '',
        '* bullet', '', '  ```ts', '  const bullet = 1', '  ```', '',
        '1. ordered', '', '   ```ts', '   const ordered = 1', '   ```', '',
        '* [ ] task', '', '  ```ts', '  const task = 1', '  ```', '',
        'a. lettered', '', '   ```ts', '   const lettered = 1', '   ```', '',
        '> quote', '>', '> ```ts', '> const quote = 1', '> ```', '',
        '> [!note]', '> callout', '>', '> ```ts', '> const callout = 1', '> ```', '',
        // (Written with the blank line the editor writes between an item and
        // a loose list in it: SESSION.md.)
        '* outer', '', '  * inner', '', '    ```ts', '    const deep = 1', '    ```', '',
        'After.',
    ].join('\n')

    /** What makes a fence a window, measured; `null` where it is one. */
    const notWindow = (b: HTMLElement): string | null => {
        const scroller = getComputedStyle(b.querySelector('.cm-scroller')!)
        const problems = [
            scroller.borderTopWidth !== '1px' && `border ${scroller.borderTopWidth}`,
            scroller.borderTopRightRadius !== '8px' && `radius ${scroller.borderTopRightRadius}`,
            getComputedStyle(b.querySelector('.cm-panels-top')!).position !== 'static' && 'bar not static',
            !b.querySelector('.cm-toolbar-strip') && 'no strip',
            b.querySelector('.cm-toolbar-input-container .cm-toolbar-tab-close')?.hasAttribute('hidden') !== false && 'no ×',
            !b.querySelector('.cm-toolbar-tab-add') && 'no +',
            parseFloat(getComputedStyle(b.querySelector('.cm-content')!).fontSize) !== 16 && 'not the code’s size',
        ].filter(Boolean)
        const glyph = b.querySelector('.cm-toolbar-state-icon')!.getBoundingClientRect()
        const numbered = [...b.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find((c) => (c.textContent?.trim().length ?? 0) > 0)
        if (!numbered) problems.push('no line numbers')
        else if (Math.abs(glyph.right - numbered.getBoundingClientRect().right) > 1) problems.push(`glyph ${glyph.right} off the numbers ${numbered.getBoundingClientRect().right}`)
        return problems.length ? `${b.querySelector('.cm-content')!.textContent}: ${problems.join(', ')}` : null
    }

    it('draws every fence in a list, a quote and a callout, at depth one and two, as a window as soon as the note is in, light and dark', async () => {
        const { editor, container } = await openVault({ 'notes/deep.md': DEEP }, {
            path: 'notes/deep.md',
            codeblock: { standIns: true },
            size: { width: 900, height: 700, scroll: true },
            until: (e) => e.getText().includes('After'),
        })
        // Within a moment of the note's text: no waiting on the files.
        await waitFor(() => fences(container).length === 7 && fences(container).every((b) => !!b.querySelector('.cm-toolbar-input') && !!b.querySelector('.cm-lineNumbers .cm-gutterElement')), 1000)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        expect(fences(container).map((b) => b.parentElement!.closest('li, blockquote, .ezco-mde-callout')?.tagName ?? 'top')).not.toContain('top')
        expect(fences(container).map(notWindow).filter(Boolean)).toEqual([])
        editor.commands.setCodeblockTheme({ dark: true })
        container.setAttribute('data-theme', 'dark')
        await new Promise((r) => setTimeout(r, 100))
        expect(fences(container).map(notWindow).filter(Boolean)).toEqual([])
        expect(fences(container).every((b) => b.getAttribute('data-theme') === 'dark')).toBe(true)
        // And they stay windows once their stand-ins are written and opened.
        await new Promise((r) => setTimeout(r, 800))
        expect(fences(container).map(notWindow).filter(Boolean)).toEqual([])
        expect(getMarkdownContent(editor)).toBe(DEEP)
    })

    it('draws a fence typed in a list item as a window', async () => {
        const { editor, container } = await openVault({ 'notes/typed.md': '# Typed\n\n* first\n* second\n\nAfter.' }, {
            path: 'notes/typed.md',
            codeblock: { standIns: true },
            size: { width: 900, height: 700, scroll: true },
            until: (e) => e.getText().includes('After'),
        })
        await new Promise((r) => requestAnimationFrame(r))
        editor.commands.setTextSelection(posOf(editor, 'second') + 'second'.length)
        editor.view.focus()
        await userEvent.keyboard('{Enter}{Tab}```')
        await waitFor(() => fences(container).length === 1 && !!fences(container)[0].querySelector('.cm-toolbar-input'), 2000)
        const block = fences(container)[0]
        expect(block.closest('li')).not.toBeNull()
        await userEvent.keyboard('{Escape}')
        await waitFor(() => fences(container).length === 0, 2000)
        // Given up with Escape when empty (the rule); typed again, with code.
        await userEvent.keyboard('```')
        await waitFor(() => fences(container).length === 1 && document.activeElement === fences(container)[0].querySelector('.cm-toolbar-input'), 2000)
        fences(container)[0].querySelector<HTMLElement>('.cm-content')!.focus()
        await userEvent.keyboard('const typed = 1')
        await waitFor(() => !!fences(container)[0].querySelector('.cm-lineNumbers .cm-gutterElement'), 2000)
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        expect(notWindow(fences(container)[0])).toBeNull()
    })

    it('puts a fence typed in a new empty item under the item before it, leaving no empty bullet', async () => {
        const { editor, container } = await openVault({ 'notes/typed.md': '# Typed\n\n* first\n* second\n\nAfter.' }, {
            path: 'notes/typed.md',
            codeblock: { standIns: true },
            size: { width: 900, height: 700, scroll: true },
            until: (e) => e.getText().includes('After'),
        })
        await new Promise((r) => requestAnimationFrame(r))
        editor.commands.setTextSelection(posOf(editor, 'second') + 'second'.length)
        editor.view.focus()
        await userEvent.keyboard('{Enter}```')
        await waitFor(() => fences(container).length === 1 && document.activeElement === fences(container)[0].querySelector('.cm-toolbar-input'), 2000)
        const list = editor.state.doc.content.content.find((node) => node.type.name === 'bulletList')!
        // Two items still: the empty third one gave its place to the fence.
        expect(list.childCount).toBe(2)
        expect(list.child(1).content.content.map((node) => node.type.name)).toEqual(['paragraph', 'ezcodeBlock'])
        expect(fences(container)[0].closest('li')?.textContent).toContain('second')
        fences(container)[0].querySelector<HTMLElement>('.cm-content')!.focus()
        await userEvent.keyboard('const typed = 1')
        await waitFor(() => getMarkdownContent(editor).includes('const typed = 1'), 2000)
        const md = getMarkdownContent(editor)
        expect(md).not.toMatch(/^\s*[*-]\s*$/m)
        expect(md).toMatch(/\* second\n\n {2}```[^\n]*\n {2}const typed = 1\n {2}```/)
    })
})

