// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import type { JSONContent } from '@tiptap/core'
import { AllSelection } from '@tiptap/pm/state'
import { MarkdownEditor, MarkdownEditorOptions } from '../index'
import { createTestContainer, createTestEditor, getMarkdownContent, focusedLabel, menuItem, menuLabels, tick, trackEditors, waitFor } from '../../../test/utils'

/**
 * The contextual selection menu surfaces a button (`.ezco-mde-selection-menu-btn`,
 * opacity 1 when shown) at the end of a non-empty prose selection. This pins the
 * regression where select-all — which yields an `AllSelection`, not a
 * `TextSelection` — failed to surface it.
 *
 * The second half drives the menu as a person does: the button pressed, an
 * item pressed or chosen with the keys, and what each action leaves in the
 * note.
 */
describe('Selection menu', () => {
    const { created } = trackEditors()

    async function make(content: string, options: Partial<MarkdownEditorOptions> = {}): Promise<{ editor: MarkdownEditor; container: HTMLElement }> {
        const container = createTestContainer(`sel-${created.length}`)
        const editor = await createTestEditor(container, { content, ...options })
        created.push({ editor, container })
        return { editor, container }
    }

    const button = (container: HTMLElement) => container.querySelector('.ezco-mde-selection-menu-btn') as HTMLElement
    const btnOpacity = (container: HTMLElement) => button(container)?.style.opacity
    const menu = () => document.querySelector<HTMLElement>('.ezco-mde-selection-menu')
    /** The label of the item holding the focus, if one does. */
    const focused = focusedLabel

    /** `from`–`to` selected in a focused note, the button shown. */
    async function select(editor: MarkdownEditor, container: HTMLElement, from: number, to: number) {
        await new Promise((r) => requestAnimationFrame(r))
        editor.view.focus()
        editor.commands.setTextSelection({ from, to })
        await waitFor(() => btnOpacity(container) === '1', 2000)
    }

    /** The button pressed: the menu open with its first item focused. */
    async function openMenu(container: HTMLElement): Promise<HTMLElement> {
        await userEvent.click(button(container))
        await waitFor(() => !!menu(), 2000)
        await waitFor(() => focused() !== null, 2000)
        return menu()!
    }

    /** `label` pressed in the open menu; the menu gone. */
    async function choose(label: string) {
        const item = menuItem(label, menu()!)
        if (!item) throw new Error(`No "${label}" in the menu: ${menuLabels(menu()!).join(', ')}`)
        await userEvent.click(item)
        await waitFor(() => !menu(), 2000)
    }

    // "Hello world paragraph.": the paragraph opens at 0, so "world" is 7–12.
    const PARA = 'Hello world paragraph.'
    const WORLD = { from: 7, to: 12 }

    it('shows for select-all (AllSelection — Cmd/Ctrl-A)', async () => {
        const { editor, container } = await make('# Title\n\nHello world paragraph.')
        editor.view.focus()
        // Exactly what the Mod-a baseKeymap binding produces.
        editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
        await tick(60)
        expect(btnOpacity(container)).toBe('1')
    })

    it('shows for an ordinary range selection', async () => {
        const { editor, container } = await make('# Title\n\nHello world paragraph.')
        editor.view.focus()
        editor.commands.setTextSelection({ from: 2, to: 6 })
        await tick(60)
        expect(btnOpacity(container)).toBe('1')
    })

    it('is hidden for a collapsed caret', async () => {
        const { editor, container } = await make('# Title\n\nHello world paragraph.')
        editor.view.focus()
        editor.commands.setTextSelection(3)
        await tick(60)
        expect(btnOpacity(container)).toBe('0')
    })

    it('opens on a press with the inline, block and clearing actions in order, the first focused, and marks the active ones', async () => {
        const { editor, container } = await make(`Hello **world** paragraph.`)
        await select(editor, container, WORLD.from, WORLD.to)
        const open = await openMenu(container)
        // In sections, a line between: the text's own actions (its marks,
        // and clearing them), then what the block can become, then the rest
        // (a footnote of it).
        expect(open.querySelectorAll('.ezco-mde-context-menu-separator').length).toBe(2)
        expect(open.querySelector('.ezco-mde-context-menu-separator')?.nextElementSibling).toBe(menuItem('Heading 1', open))
        expect(menuLabels(open)).toEqual(['Bold ✓', 'Italic', 'Strikethrough', 'Inline code', 'Link', 'Clear formatting', 'Heading 1', 'Heading 2', 'Quote', 'Footnote'])
        expect(focused()).toBe('Bold ✓')
        // The menu stands to the right of the button, in the reading flow.
        expect(open.getBoundingClientRect().left).toBeGreaterThanOrEqual(button(container).getBoundingClientRect().right)
        // Bold ✓ chosen takes the bold off.
        await choose('Bold ✓')
        expect(getMarkdownContent(editor)).toBe(PARA)
    })

    it('Bold, Italic, Strikethrough and Inline code mark the selection', async () => {
        for (const [label, expected] of [
            ['Bold', 'Hello **world** paragraph.'],
            ['Italic', 'Hello *world* paragraph.'],
            ['Strikethrough', 'Hello ~~world~~ paragraph.'],
            ['Inline code', 'Hello `world` paragraph.'],
        ] as const) {
            const { editor, container } = await make(PARA)
            await select(editor, container, WORLD.from, WORLD.to)
            await openMenu(container)
            await choose(label)
            expect(getMarkdownContent(editor)).toBe(expected)
            // The action's chain focuses the note again, the selection kept.
            expect(editor.isFocused).toBe(true)
            expect([editor.state.selection.from, editor.state.selection.to]).toEqual([WORLD.from, WORLD.to])
        }
    })

    it('Link opens the link popover with its input focused; a URL typed and Enter make the link', async () => {
        const { editor, container } = await make(PARA)
        await select(editor, container, WORLD.from, WORLD.to)
        await openMenu(container)
        await choose('Link')
        await waitFor(() => !!document.querySelector('.ezco-mde-link-popover'), 2000)
        const popover = document.querySelector('.ezco-mde-link-popover') as HTMLElement
        const input = popover.querySelector('.ezco-mde-link-popover-input') as HTMLInputElement
        await waitFor(() => document.activeElement === input, 2000)
        expect(input.value).toBe('')
        // One Apply glyph, lit once something is typed.
        const apply = popover.querySelector<HTMLElement>('.ezco-mde-link-popover-apply')!
        expect(apply.getAttribute('aria-label')).toBe('Apply')
        await userEvent.keyboard('https://example.com{Enter}')
        await waitFor(() => getMarkdownContent(editor).includes('example.com'), 2000)
        expect(getMarkdownContent(editor)).toBe('Hello [world](https://example.com) paragraph.')
        await waitFor(() => editor.isFocused)
        // And the Apply glyph does the same as Enter.
        const again = await make(PARA)
        await select(again.editor, again.container, WORLD.from, WORLD.to)
        await openMenu(again.container)
        await choose('Link')
        await waitFor(() => document.activeElement?.classList.contains('ezco-mde-link-popover-input') === true, 2000)
        await userEvent.keyboard('https://example.org')
        await userEvent.click(document.querySelector<HTMLElement>('.ezco-mde-link-popover-apply')!)
        await waitFor(() => getMarkdownContent(again.editor).includes('example.org'), 2000)
        expect(getMarkdownContent(again.editor)).toBe('Hello [world](https://example.org) paragraph.')
    })

    it('Heading 1, Heading 2 and Quote make the block', async () => {
        for (const [label, expected] of [
            ['Heading 1', '# Hello world paragraph.'],
            ['Heading 2', '## Hello world paragraph.'],
            ['Quote', '> Hello world paragraph.'],
        ] as const) {
            const { editor, container } = await make(PARA)
            await select(editor, container, WORLD.from, WORLD.to)
            await openMenu(container)
            await choose(label)
            expect(getMarkdownContent(editor)).toBe(expected)
            expect(editor.isFocused).toBe(true)
        }
        // Quote on a quote (Quote ✓) takes the quote off.
        const { editor, container } = await make('> Hello world paragraph.')
        await select(editor, container, WORLD.from + 1, WORLD.to + 1)
        const open = await openMenu(container)
        expect(menuLabels(open)).toContain('Quote ✓')
        await choose('Quote ✓')
        expect(getMarkdownContent(editor)).toBe(PARA)
    })

    it('Indent nests a list selection and Outdent lifts it; neither is offered outside a list', async () => {
        const { editor, container } = await make('* one\n* two')
        const twoAt = editor.state.doc.textContent.indexOf('two')
        // The second item's text: found by position, the list's wrappers aside.
        let from = -1
        editor.state.doc.descendants((node, pos) => {
            if (from < 0 && node.isText && node.text === 'two') from = pos
        })
        expect(twoAt).toBeGreaterThan(0)
        await select(editor, container, from, from + 3)
        // The second item can go under the first, or out of the list.
        let open = await openMenu(container)
        expect(menuLabels(open)).toContain('Indent')
        expect(menuLabels(open)).toContain('Outdent')
        await choose('Indent')
        expect(getMarkdownContent(editor)).toBe('* one\n  * two')
        const list = (): JSONContent => editor.getJSON().content![0]
        const nested = list().content![0].content!
        expect(nested.map((n) => n.type)).toEqual(['paragraph', 'bulletList'])
        // Nested now: Outdent offered, Indent not (nothing to go under).
        await waitFor(() => btnOpacity(container) === '1', 2000)
        open = await openMenu(container)
        expect(menuLabels(open)).toContain('Outdent')
        expect(menuLabels(open)).not.toContain('Indent')
        await choose('Outdent')
        expect(getMarkdownContent(editor)).toBe('* one\n* two')
        expect(list().content!.map((n) => n.content!.map((c) => c.type))).toEqual([['paragraph'], ['paragraph']])
        // Outdent at the top level takes the item out of the list.
        await waitFor(() => btnOpacity(container) === '1', 2000)
        await openMenu(container)
        await choose('Outdent')
        expect(getMarkdownContent(editor)).toBe('* one\n\ntwo')

        const plain = await make(PARA)
        await select(plain.editor, plain.container, WORLD.from, WORLD.to)
        open = await openMenu(plain.container)
        expect(menuLabels(open)).not.toContain('Indent')
        expect(menuLabels(open)).not.toContain('Outdent')
    })

    // m8 C3: "'Nested list to […]' belongs in the selection menu, not the
    // block action menu". Typed and selected with the keys, chosen with a
    // press, as a person does.
    describe('a nested list’s kind', () => {
        /** A note typed in, the caret at the end of its last line. */
        async function typed(keys: string) {
            const made = await make('')
            await new Promise((r) => requestAnimationFrame(r))
            made.editor.commands.focus()
            await new Promise((r) => requestAnimationFrame(r))
            await userEvent.keyboard(keys)
            return made
        }
        /** The current line selected from its start, with the keys. */
        async function selectLine(container: HTMLElement) {
            await userEvent.keyboard('{Shift>}{Home}{/Shift}')
            await waitFor(() => btnOpacity(container) === '1', 2000)
        }
        const nestedLabels = (open: HTMLElement) => menuLabels(open).filter((l) => l.startsWith('Nested list to'))

        it('is offered for a selection in a nested list, the other kinds after Indent and Outdent; each converts that list alone', async () => {
            const { editor, container } = await typed('* one{Enter}{Tab}two{Enter}three{Enter}{Shift>}{Tab}{/Shift}four')
            expect(getMarkdownContent(editor)).toBe('* one\n  * two\n  * three\n* four')
            await userEvent.keyboard('{ArrowUp}{ArrowUp}{End}')
            await waitFor(() => editor.state.selection.$from.parent.textContent === 'two', 2000)
            await selectLine(container)
            let open = await openMenu(container)
            expect(nestedLabels(open)).toEqual(['Nested list to dashes', 'Nested list to numbers', 'Nested list to letters', 'Nested list to tasks'])
            // In the list's section, after its depth.
            const labels = menuLabels(open)
            expect(labels.indexOf('Nested list to dashes')).toBeGreaterThan(labels.indexOf('Outdent'))
            await choose('Nested list to numbers')
            expect(getMarkdownContent(editor)).toBe('* one\n  1. two\n  2. three\n* four')
            expect(editor.state.selection.$from.parent.textContent).toBe('two')
            await waitFor(() => btnOpacity(container) === '1', 2000)
            open = await openMenu(container)
            expect(nestedLabels(open)).toEqual(['Nested list to bullets', 'Nested list to dashes', 'Nested list to letters', 'Nested list to tasks'])
            await choose('Nested list to tasks')
            expect(getMarkdownContent(editor)).toBe('* one\n  * [ ] two\n  * [ ] three\n* four')
        })

        it('converts the innermost list at depth 3, the two above it kept; a selection over the list from outside it counts', async () => {
            const { editor, container } = await typed('1. one{Enter}{Tab}two{Enter}{Tab}three{Enter}deeper')
            expect(getMarkdownContent(editor)).toBe('1. one\n   1. two\n      1. three\n      2. deeper')
            await selectLine(container)
            await openMenu(container)
            await choose('Nested list to letters')
            expect(getMarkdownContent(editor)).toBe('1. one\n   1. two\n      a. three\n      b. deeper')
            // From the middle item's text into the innermost list: the
            // selection's start is in the middle list, so that is the one.
            await userEvent.keyboard('{ArrowUp}{ArrowUp}{Home}{Shift>}{ArrowDown}{End}{/Shift}')
            await waitFor(() => btnOpacity(container) === '1', 2000)
            await openMenu(container)
            await choose('Nested list to dashes')
            expect(getMarkdownContent(editor)).toBe('1. one\n   - two\n     a. three\n     b. deeper')
        })

        it('is offered for a list in a quote', async () => {
            const { editor, container } = await typed('> - quoted{Enter}item')
            expect(getMarkdownContent(editor)).toBe('> - quoted\n> - item')
            await selectLine(container)
            await openMenu(container)
            await choose('Nested list to numbers')
            expect(getMarkdownContent(editor)).toBe('> 1. quoted\n> 2. item')
        })

        // Host review H1: reachable without a pointer. ⇧F10 (or the menu
        // key) opens the selection menu where there is a selection; the
        // palette lists the conversions too.
        it('opens by ⇧F10 with the keys alone, and converts', async () => {
            const { editor } = await typed('* one{Enter}{Tab}two{Enter}three{Enter}{Shift>}{Tab}{/Shift}four')
            await userEvent.keyboard('{ArrowUp}{ArrowUp}{End}{Shift>}{Home}{/Shift}')
            await waitFor(() => !editor.state.selection.empty, 2000)
            await userEvent.keyboard('{Shift>}{F10}{/Shift}')
            await waitFor(() => !!menu() && focused() !== null, 2000)
            for (let i = 0; i < 30 && focused() !== 'Nested list to numbers'; i++) await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Nested list to numbers')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => !menu(), 2000)
            expect(getMarkdownContent(editor)).toBe('* one\n  1. two\n  2. three\n* four')
        })

        it('is in the palette while the selection is in a nested list, and not elsewhere', async () => {
            const { paletteCommands } = await import('../commands/palette')
            const offered = (editor: MarkdownEditor) => paletteCommands().filter((c) => c.title.startsWith('Nested list to') && (!c.when || c.when(editor as never))).map((c) => c.title)
            const { editor } = await typed('* one{Enter}{Tab}two{Enter}three')
            await userEvent.keyboard('{Shift>}{Home}{/Shift}')
            expect(offered(editor)).toEqual(['Nested list to dashes', 'Nested list to numbers', 'Nested list to letters', 'Nested list to tasks'])
            // The caret in the top-level item: nothing offered (set, not
            // keyed: what is tested is the palette's `when`).
            let one = -1
            editor.state.doc.descendants((node, pos) => {
                if (one < 0 && node.isText && node.text === 'one') one = pos
            })
            editor.commands.setTextSelection(one + 1)
            expect(offered(editor)).toEqual([])
            const run = paletteCommands().find((c) => c.title === 'Nested list to tasks')!
            let three = -1
            editor.state.doc.descendants((node, pos) => {
                if (three < 0 && node.isText && node.text === 'three') three = pos
            })
            editor.commands.setTextSelection(three + 1)
            run.command({ editor } as never)
            expect(getMarkdownContent(editor)).toBe('* one\n  * [ ] two\n  * [ ] three')
        })

        // Critique C+D 10: "in or over": a selection from a parent's item
        // to a later one runs over the nested list between them.
        it('is offered for a selection over a nested list from the parent’s items; over two, it converts both', async () => {
            const one = await make('* one\n  * two\n  * three\n* four')
            const at = (editor: MarkdownEditor, text: string) => {
                let pos = -1
                editor.state.doc.descendants((node, p) => {
                    if (pos < 0 && node.isText && node.text === text) pos = p
                })
                return pos
            }
            await select(one.editor, one.container, at(one.editor, 'one'), at(one.editor, 'four') + 4)
            let open = await openMenu(one.container)
            expect(menuLabels(open)).toContain('Nested list to numbers')
            await choose('Nested list to numbers')
            expect(getMarkdownContent(one.editor)).toBe('* one\n  1. two\n  2. three\n* four')
            const two = await make('* a\n  * b\n* c\n  * d\n* e')
            await select(two.editor, two.container, at(two.editor, 'a'), at(two.editor, 'e') + 1)
            open = await openMenu(two.container)
            await choose('Nested list to tasks')
            expect(getMarkdownContent(two.editor)).toBe('* a\n  * [ ] b\n* c\n  * [ ] d\n* e')
        })

        it('is not offered in a top-level list, nor outside a list', async () => {
            const { container } = await typed('* one{Enter}two')
            await selectLine(container)
            let open = await openMenu(container)
            expect(nestedLabels(open)).toEqual([])
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu(), 2000)
            const plain = await make(PARA)
            await select(plain.editor, plain.container, WORLD.from, WORLD.to)
            open = await openMenu(plain.container)
            expect(nestedLabels(open)).toEqual([])
        })
    })

    it('Clear formatting takes every mark off the selection', async () => {
        const { editor, container } = await make('Hello ***world*** paragraph.')
        expect(getMarkdownContent(editor)).toBe('Hello ***world*** paragraph.')
        await select(editor, container, WORLD.from, WORLD.to)
        await openMenu(container)
        await choose('Clear formatting')
        expect(getMarkdownContent(editor)).toBe(PARA)
    })

    it('gives way to the comment composer: Comment chosen, the button goes and the composer stands by the selection', async () => {
        const { editor, container } = await make('# Title\n\nHello world paragraph.', { comments: { author: 'theo' } })
        // The heading takes 0–7: "Hello world" is 8–19.
        await select(editor, container, 8, 19)
        const btn = button(container)
        const open = await openMenu(container)
        // Comment is offered only when the host says who is writing.
        expect(menuLabels(open)).toContain('Comment')
        await choose('Comment')
        await waitFor(() => !!container.querySelector('.ezco-mde-comment-over .ezco-mde-comment-card'), 2000)
        await waitFor(() => btn.style.opacity === '0', 2000)
        expect(btn.style.pointerEvents).toBe('none')
        const composer = container.querySelector('.ezco-mde-comment-over .ezco-mde-comment-card') as HTMLElement
        await waitFor(() => composer.style.top !== '')
        // The composer by the end of the selection, where the button was,
        // which it does not cover since the button is gone.
        const end = editor.view.coordsAtPos(19, -1)
        expect(composer.getBoundingClientRect().top).toBeGreaterThanOrEqual(end.bottom)
        expect(composer.getBoundingClientRect().top - end.bottom).toBeLessThan(16)
        // The selection is the draft's range, drawn as such.
        expect([editor.state.selection.from, editor.state.selection.to]).toEqual([8, 19])
        expect([...editor.view.dom.querySelectorAll('.ezco-mde-comment.is-draft')].map((e) => e.textContent).join('')).toBe('Hello world')
        // The composer gone, the button is back for the same selection.
        editor.commands.cancelComment()
        editor.commands.focus()
        editor.commands.setTextSelection({ from: 8, to: 19 })
        await waitFor(() => btn.style.opacity === '1')
        // And without an author, no Comment.
        const { editor: anon, container: anonContainer } = await make(PARA)
        await select(anon, anonContainer, WORLD.from, WORLD.to)
        expect(menuLabels(await openMenu(anonContainer))).not.toContain('Comment')
    })

    it('the arrows move the focused item, Enter runs it', async () => {
        const { editor, container } = await make(PARA)
        await select(editor, container, WORLD.from, WORLD.to)
        await openMenu(container)
        expect(focused()).toBe('Bold')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Italic')
        await userEvent.keyboard('{ArrowDown}')
        expect(focused()).toBe('Strikethrough')
        await userEvent.keyboard('{ArrowUp}')
        expect(focused()).toBe('Italic')
        // Up from the first wraps to the last (the line between is passed over).
        await userEvent.keyboard('{ArrowUp}{ArrowUp}')
        expect(focused()).toBe('Footnote')
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        expect(focused()).toBe('Italic')
        // The keys went to the menu, not the note: nothing typed, nothing moved.
        expect(editor.state.doc.textContent).toBe(PARA)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !menu(), 2000)
        expect(getMarkdownContent(editor)).toBe('Hello *world* paragraph.')
        expect(editor.isFocused).toBe(true)
    })

    it('Escape closes the menu and returns the focus to the note with the selection kept', async () => {
        const { editor, container } = await make(PARA)
        await select(editor, container, WORLD.from, WORLD.to)
        await openMenu(container)
        expect(editor.isFocused).toBe(false)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
        expect(editor.isFocused).toBe(true)
        expect([editor.state.selection.from, editor.state.selection.to]).toEqual([WORLD.from, WORLD.to])
        expect(getMarkdownContent(editor)).toBe(PARA)
        // The button is still there for the selection.
        expect(btnOpacity(container)).toBe('1')
        // Typing goes over the selection, as it would have.
        await userEvent.keyboard('there')
        expect(getMarkdownContent(editor)).toBe('Hello there paragraph.')
    })

    it('Tab from the note focuses the button for a non-list selection, and Enter on it opens the menu', async () => {
        const { editor, container } = await make(PARA)
        await select(editor, container, WORLD.from, WORLD.to)
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).toBe(button(container))
        // The button holding the focus, the selection and the button stay.
        expect([editor.state.selection.from, editor.state.selection.to]).toEqual([WORLD.from, WORLD.to])
        expect(btnOpacity(container)).toBe('1')
        expect(editor.state.doc.textContent).toBe(PARA)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!menu(), 2000)
        await waitFor(() => focused() === 'Bold', 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
        expect(editor.isFocused).toBe(true)

        // In a list, Tab is the list's: it indents the item and the button
        // keeps out of the way.
        const list = await make('* one\n* two')
        let from = -1
        list.editor.state.doc.descendants((node, pos) => {
            if (from < 0 && node.isText && node.text === 'two') from = pos
        })
        await select(list.editor, list.container, from, from + 3)
        await userEvent.keyboard('{Tab}')
        expect(document.activeElement).not.toBe(button(list.container))
        expect(list.editor.isFocused).toBe(true)
        expect(getMarkdownContent(list.editor)).toBe('* one\n  * two')
    })

    it('anchors at the end of the text on select-all (not the editor corner)', async () => {
        // The doc ends with a horizontal rule, so the document's very end (what
        // the button used to track on select-all) sits below/after the last
        // text — dropping the menu away from the content.
        const { editor, container } = await make('# Title\n\nThe last line of text.\n\n---')
        editor.view.focus()
        editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
        await tick(60)

        const btn = container.querySelector('.ezco-mde-selection-menu-btn') as HTMLElement
        expect(btn?.style.opacity).toBe('1')

        let lastTextEnd = -1
        editor.state.doc.descendants((node, pos) => {
            if (node.isText) lastTextEnd = pos + node.nodeSize
            return true
        })
        // The trailing rule really is past the last text.
        expect(lastTextEnd).toBeGreaterThan(0)
        expect(lastTextEnd).toBeLessThan(editor.state.doc.content.size)

        // The button is anchored just below the end of the last *text* line,
        // not down at the rule / editor bottom-right.
        const wrapper = (editor.view.dom.parentElement as HTMLElement).getBoundingClientRect()
        const textCoords = editor.view.coordsAtPos(lastTextEnd, -1)
        const expectedTop = textCoords.bottom - wrapper.top + 3
        expect(Math.abs(parseFloat(btn.style.top) - expectedTop)).toBeLessThan(8)
    })

    describe('Footnote', () => {
        /** The menu reached by keys alone: Tab to the button, Enter, ↑ to
         *  the last item (Footnote), Enter. */
        async function footnoteByKeys() {
            await userEvent.keyboard('{Tab}')
            await waitFor(() => document.activeElement?.classList.contains('ezco-mde-selection-menu-btn') ?? false, 2000)
            await userEvent.keyboard('{Enter}')
            await waitFor(() => !!menu() && focused() !== null, 2000)
            for (let i = 0; i < 12 && focused() !== 'Footnote'; i++) await userEvent.keyboard('{ArrowUp}')
            expect(focused()).toBe('Footnote')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => !menu(), 2000)
        }

        it('moves the selected text into a numbered footnote at the end, a reference in its place, the caret after the moved text', async () => {
            // " (Smith 2020)" selected, its leading space too: the reference
            // goes on "blue", the note's text is what was in brackets.
            const { editor, container } = await make('The sky is blue (Smith 2020).\n\nMore text.')
            const text = 'The sky is blue'
            await select(editor, container, 1 + text.length, 1 + text.length + ' (Smith 2020)'.length)
            await footnoteByKeys()
            await waitFor(() => editor.view.hasFocus(), 2000)
            // Typing goes on in the footnote, after the moved text.
            await userEvent.keyboard(', p. 4')
            const md = 'The sky is blue[^1].\n\nMore text.\n\n[^1]: (Smith 2020), p. 4'
            expect(getMarkdownContent(editor)).toBe(md)
            // What it wrote reads back as written (a reference and its
            // definition, numbered 1).
            const again = await make(md)
            expect(getMarkdownContent(again.editor)).toBe(md)
            await waitFor(() => again.container.querySelector('sup.ezco-mde-footnote-ref')?.textContent === '1', 2000)
            expect(again.container.querySelector('section.ezco-mde-footnote-def')?.textContent).toContain('(Smith 2020), p. 4')
        })

        it('keeps the moved text’s marks, numbers after the note’s footnotes, attaches to the word before, and leaves a space after the selection in place', async () => {
            const { editor, container } = await make('One[^1] and *two words* here.\n\n[^1]: first')
            // "*two words* " selected (its trailing space too).
            const start = 1 + 'One'.length + 1 + ' and '.length
            await select(editor, container, start, start + 'two words '.length)
            await openMenu(container)
            await choose('Footnote')
            expect(getMarkdownContent(editor)).toBe('One[^1] and[^2] here.\n\n[^1]: first\n\n[^2]: *two words*')
            const { $head } = editor.state.selection
            expect($head.node(1).type.name).toBe('footnoteDefinition')
            expect($head.parentOffset).toBe($head.parent.content.size)
        })

        it('puts a footnote made earlier in the text before the later one’s definition', async () => {
            const { editor, container } = await make('Early words here.\n\nLate words here.')
            let late = -1
            editor.state.doc.descendants((node, pos) => {
                if (node.isText && node.text!.startsWith('Late')) late = pos
            })
            // The later paragraph's first, then the earlier one's.
            await select(editor, container, late + 'Late '.length, late + 'Late words'.length)
            await openMenu(container)
            await choose('Footnote')
            await select(editor, container, 1 + 'Early '.length, 1 + 'Early words'.length)
            await openMenu(container)
            await choose('Footnote')
            expect(getMarkdownContent(editor)).toBe('Early[^2] here.\n\nLate[^1] here.\n\n[^2]: words\n\n[^1]: words')
        })

        it('is not offered over a reference, inside a definition, or across blocks', async () => {
            const { editor, container } = await make('A claim[^1] here.\n\nNext one.\n\n[^1]: the note text')
            // Over the reference.
            await select(editor, container, 3, 11)
            await openMenu(container)
            expect(menuLabels(menu()!)).not.toContain('Footnote')
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu(), 2000)
            // Inside the definition: "note".
            let note = -1
            editor.state.doc.descendants((node, pos) => {
                if (node.isText && node.text!.includes('the note text')) note = pos + 'the '.length
            })
            expect(editor.state.doc.resolve(note).node(1).type.name).toBe('footnoteDefinition')
            await select(editor, container, note, note + 'note'.length)
            await openMenu(container)
            expect(menuLabels(menu()!)).not.toContain('Footnote')
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu(), 2000)
            // From the first paragraph into the second.
            await select(editor, container, 14, 22)
            await openMenu(container)
            expect(menuLabels(menu()!)).not.toContain('Footnote')
        })
    })
})
