// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { page, userEvent } from '@vitest/browser/context'
import type { JSONContent } from '@tiptap/core'
import { AllSelection } from '@tiptap/pm/state'
import { MarkdownEditor, MarkdownEditorOptions } from '../index'
import { createTestContainer, createTestEditor, getMarkdownContent, focusedLabel, itemLabel, menuItem, menuLabels, mod, tick, trackEditors, waitFor } from '../../../test/utils'
import { keyFor, keyLabel } from '../keys'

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
/** Where the menu and its button stood before mission 10's item 6b, in px:
 *  the button from the selection's end, the menu from the button. Measured
 *  on the base tree with this file's own case (see it). */
const BASE = { buttonLeft: -2, buttonTop: 3, menuLeft: 9.89, menuTop: -0.39 }

describe('Selection menu', () => {
    const { created, openVault } = trackEditors()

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

    /** The nested list standing open beside the menu, if one does. */
    const submenu = () => menu()?.querySelector<HTMLElement>('.ezco-mde-context-submenu') ?? null
    /** The menu's own rows (a submenu's, when one is open, left out). */
    const topLabels = (open: HTMLElement) => [...open.querySelectorAll<HTMLElement>(':scope > .ezco-mde-context-menu-item')].map(itemLabel)
    /** The row that folds `label` (m10 item 6b): the heading levels are
     *  behind "Turn into heading", a nested list's kinds behind "Turn
     *  into list". */
    const foldOf = (label: string) => (label.startsWith('Heading ') || label === 'Text' ? 'Turn into heading' : label.startsWith('Nested list to') ? 'Turn into list' : null)
    /** The folding row `fold` pressed, as a pointer opens it: its rows. */
    async function unfold(fold: string): Promise<HTMLElement> {
        const row = menuItem(fold, menu()!)
        if (!row) throw new Error(`No "${fold}" in the menu: ${menuLabels(menu()!).join(', ')}`)
        await userEvent.click(row)
        await waitFor(() => !!submenu() && row.getAttribute('aria-expanded') === 'true', 2000)
        return submenu()!
    }

    /** `label` pressed in the open menu (in its fold's nested list, opened
     *  by a press, when it stands behind one); the menu gone. */
    async function choose(label: string) {
        const fold = foldOf(label)
        const within = fold ? await unfold(fold) : menu()!
        // Under "Turn into list" a row's label is its kind alone
        // ("Numbers"); the sentence a test asks by is its title.
        const item = menuItem(label, within) ?? [...within.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')].find((row) => row.title === label)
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
        expect(open.querySelector('.ezco-mde-context-menu-separator')?.nextElementSibling).toBe(menuItem('Turn into heading', open))
        // The heading levels stand behind one row (m10 item 6b).
        expect(menuLabels(open)).toEqual(['Bold', 'Italic', 'Strikethrough', 'Inline code', 'Link', 'Clear formatting', 'Turn into heading', 'Quote', 'Footnote'])
        expect(focused()).toBe('Bold')
        expect(menuItem('Bold', open)!.getAttribute('aria-checked')).toBe('true')
        expect(menuItem('Italic', open)!.getAttribute('aria-checked')).toBe('false')
        // The menu stands to the right of the button, in the reading flow.
        expect(open.getBoundingClientRect().left).toBeGreaterThanOrEqual(button(container).getBoundingClientRect().right)
        // Bold, checked, chosen takes the bold off.
        await choose('Bold')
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
            await waitFor(() => editor.isFocused, 2000)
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

    it('every heading level and Quote make the block', async () => {
        for (const [label, expected] of [
            ['Heading 1', '# Hello world paragraph.'],
            ['Heading 2', '## Hello world paragraph.'],
            ['Heading 3', '### Hello world paragraph.'],
            ['Heading 4', '#### Hello world paragraph.'],
            ['Heading 5', '##### Hello world paragraph.'],
            ['Heading 6', '###### Hello world paragraph.'],
            ['Quote', '> Hello world paragraph.'],
        ] as const) {
            const { editor, container } = await make(PARA)
            await select(editor, container, WORLD.from, WORLD.to)
            await openMenu(container)
            await choose(label)
            expect(getMarkdownContent(editor)).toBe(expected)
            await waitFor(() => editor.isFocused, 2000)
        }
        // Quote on a quote (checked) takes the quote off.
        const { editor, container } = await make('> Hello world paragraph.')
        await select(editor, container, WORLD.from + 1, WORLD.to + 1)
        const open = await openMenu(container)
        expect(menuItem('Quote', open)!.getAttribute('aria-checked')).toBe('true')
        await choose('Quote')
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
        /** The kinds the list can become: the rows behind "Turn into list"
         *  (pressed open, and left open) less the one marked as the list's
         *  own (mission 11, A4: the kind in force is shown with a check,
         *  one at most), none when the menu has no such row. No kind is a
         *  row of the menu itself any more. */
        async function nestedLabels(open: HTMLElement): Promise<string[]> {
            expect(topLabels(open).filter((l) => l.startsWith('Nested list to'))).toEqual([])
            expect(topLabels(open).filter((l) => l === 'Turn into list').length).toBeLessThanOrEqual(1)
            if (!menuItem('Turn into list', open)) return []
            // By their sentences (each row's title, and its description
            // for a screen reader); the labels are the kinds alone.
            const rows = [...(await unfold('Turn into list')).querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')]
            for (const row of rows) {
                expect(row.title).toBe(`Nested list to ${itemLabel(row).toLowerCase()}`)
                expect(row.getAttribute('aria-description')).toBe(row.title)
                expect(row.getAttribute('role')).toBe('menuitemradio')
            }
            expect(rows.filter((row) => row.getAttribute('aria-checked') === 'true').length).toBeLessThanOrEqual(1)
            return rows.filter((row) => row.getAttribute('aria-checked') !== 'true').map((row) => row.title)
        }
        /** The kind marked as the list's own in the open fold, by its label. */
        const marked = () => [...(submenu()?.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item[aria-checked="true"]') ?? [])].map(itemLabel)

        it('is offered for a selection in a nested list, the other kinds after Indent and Outdent; each converts that list alone', async () => {
            const { editor, container } = await typed('* one{Enter}{Tab}two{Enter}three{Enter}{Shift>}{Tab}{/Shift}four')
            expect(getMarkdownContent(editor)).toBe('* one\n  * two\n  * three\n* four')
            await userEvent.keyboard('{ArrowUp}{ArrowUp}{End}')
            await waitFor(() => editor.state.selection.$from.parent.textContent === 'two', 2000)
            await selectLine(container)
            let open = await openMenu(container)
            // In the list's section, after its depth: one row for the kinds.
            const labels = topLabels(open)
            expect(labels.indexOf('Turn into list')).toBe(labels.indexOf('Outdent') + 1)
            expect(await nestedLabels(open)).toEqual(['Nested list to dashes', 'Nested list to numbers', 'Nested list to letters', 'Nested list to tasks'])
            // The list's own kind is in the fold, first, marked.
            expect(menuLabels(submenu()!)).toEqual(['Bullets', 'Dashes', 'Numbers', 'Letters', 'Tasks'])
            expect(marked()).toEqual(['Bullets'])
            await choose('Nested list to numbers')
            expect(getMarkdownContent(editor)).toBe('* one\n  1. two\n  2. three\n* four')
            expect(editor.state.selection.$from.parent.textContent).toBe('two')
            await waitFor(() => btnOpacity(container) === '1', 2000)
            open = await openMenu(container)
            expect(await nestedLabels(open)).toEqual(['Nested list to bullets', 'Nested list to dashes', 'Nested list to letters', 'Nested list to tasks'])
            expect(marked()).toEqual(['Numbers'])
            // The kind it already is, chosen: nothing changes.
            await userEvent.click(menuItem('Numbers', submenu()!)!)
            await waitFor(() => !menu(), 2000)
            expect(getMarkdownContent(editor)).toBe('* one\n  1. two\n  2. three\n* four')
            await waitFor(() => btnOpacity(container) === '1', 2000)
            open = await openMenu(container)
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
            // Down to the row that folds the kinds, → into its list, down
            // to the kind, Enter.
            for (let i = 0; i < 30 && focused() !== 'Turn into list'; i++) await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Turn into list')
            // (The fold's first row is the list's own kind, marked: Bullets.)
            await userEvent.keyboard('{ArrowRight}')
            await waitFor(() => focused() === 'Bullets', 2000)
            await userEvent.keyboard('{ArrowDown}{ArrowDown}')
            expect(focused()).toBe('Numbers')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => !menu(), 2000)
            expect(getMarkdownContent(editor)).toBe('* one\n  1. two\n  2. three\n* four')
        })

        it('is in the palette while the selection is in a nested list, and not elsewhere: one command that folds the kinds', async () => {
            const { paletteCommands, NESTED_LIST_COMMAND } = await import('../commands/palette')
            const command = paletteCommands().find((c) => c.title === NESTED_LIST_COMMAND)!
            // No kind is a command of its own any more (mission 11, A4).
            expect(paletteCommands().filter((c) => c.title.startsWith('Nested list to'))).toEqual([])
            const { editor } = await typed('* one{Enter}{Tab}two{Enter}three')
            await userEvent.keyboard('{Shift>}{Home}{/Shift}')
            expect(command.when!(editor as never)).toBe(true)
            expect(command.choices!(editor as never).map((kind) => [kind.title, !!kind.current])).toEqual([['Bullets', true], ['Dashes', false], ['Numbers', false], ['Letters', false], ['Tasks', false]])
            // The caret in the top-level item: not offered (set, not
            // keyed: what is tested is the palette's `when`).
            let one = -1
            editor.state.doc.descendants((node, pos) => {
                if (one < 0 && node.isText && node.text === 'one') one = pos
            })
            editor.commands.setTextSelection(one + 1)
            expect(command.when!(editor as never)).toBe(false)
            let three = -1
            editor.state.doc.descendants((node, pos) => {
                if (three < 0 && node.isText && node.text === 'three') three = pos
            })
            editor.commands.setTextSelection(three + 1)
            command.choices!(editor as never).find((kind) => kind.title === 'Tasks')!.run()
            expect(getMarkdownContent(editor)).toBe('* one\n  * [ ] two\n  * [ ] three')
        })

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
            expect(await nestedLabels(open)).toContain('Nested list to numbers')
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
            expect(topLabels(open)).not.toContain('Turn into list')
            expect(await nestedLabels(open)).toEqual([])
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu(), 2000)
            const plain = await make(PARA)
            await select(plain.editor, plain.container, WORLD.from, WORLD.to)
            open = await openMenu(plain.container)
            expect(topLabels(open)).not.toContain('Turn into list')
            expect(await nestedLabels(open)).toEqual([])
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
        await waitFor(() => editor.isFocused, 2000)
    })

    it('Escape closes the menu and returns the focus to the note with the selection kept', async () => {
        const { editor, container } = await make(PARA)
        await select(editor, container, WORLD.from, WORLD.to)
        await openMenu(container)
        expect(editor.isFocused).toBe(false)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !menu(), 2000)
        await waitFor(() => editor.isFocused, 2000)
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
        await waitFor(() => editor.isFocused, 2000)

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
        await waitFor(() => list.editor.isFocused, 2000)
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

    // Mission 10, item 6b: of mission 9's proposal for this menu, its icons'
    // styling, its shortcuts, and its two folds; not its bar nor its place.
    describe('icons, keys and folds', () => {
        const NESTED = '* one\n  * two\n  * three\n* four'
        const at = (editor: MarkdownEditor, text: string) => {
            let pos = -1
            editor.state.doc.descendants((node, p) => {
                if (pos < 0 && node.isText && node.text === text) pos = p
            })
            return pos
        }
        const shortcut = (row: Element | undefined) => row?.querySelector('.ezco-mde-context-menu-shortcut')?.textContent ?? null
        const box = (el: Element) => el.getBoundingClientRect()
        /** What is wrong with the icons of `rows`: each one SVG in one
         *  16px box, in a column of its own, nothing in it a character. */
        function iconFaults(rows: Element[]): string[] {
            const faults: string[] = []
            const lefts = new Set<number>()
            for (const row of rows) {
                const name = itemLabel(row)
                const column = row.querySelector('.ezco-mde-context-menu-item-icon')
                if (!column) { faults.push(`${name}: no icon`); continue }
                if (column.textContent!.trim()) faults.push(`${name}: text in the icon column ("${column.textContent}")`)
                const svgs = column.querySelectorAll('svg')
                if (svgs.length !== 1) { faults.push(`${name}: ${svgs.length} drawings`); continue }
                const r = box(svgs[0])
                if (r.width !== 16 || r.height !== 16) faults.push(`${name}: ${r.width}×${r.height}`)
                if (svgs[0].querySelector('text')) faults.push(`${name}: a <text> in its drawing`)
                // Centred in its column, and on the row.
                const c = box(column)
                if (Math.abs(r.left + 8 - (c.left + c.width / 2)) > 0.5) faults.push(`${name}: off its column's middle`)
                if (Math.abs(r.top + 8 - (box(row).top + box(row).height / 2)) > 0.75) faults.push(`${name}: off its row's middle`)
                lefts.add(Math.round((r.left - box(row).left) * 2) / 2)
            }
            if (lefts.size > 1) faults.push(`the icons stand at ${[...lefts].join(', ')}px in their rows: not one column`)
            return faults
        }

        it('draws every row’s icon as one SVG in a 16px box, in one column; no letter or glyph in it', async () => {
            // Over a nested list: the marks, the list's rows, the kinds.
            const list = await make(NESTED, { comments: { author: 'theo' } } as never)
            await select(list.editor, list.container, at(list.editor, 'two'), at(list.editor, 'two') + 3)
            let open = await openMenu(list.container)
            expect(topLabels(open)).toEqual(['Bold', 'Italic', 'Strikethrough', 'Inline code', 'Link', 'Clear formatting', 'Outdent', 'Turn into list', 'Footnote', 'Comment'])
            expect(iconFaults([...open.querySelectorAll(':scope > .ezco-mde-context-menu-item')])).toEqual([])
            const kinds = await unfold('Turn into list')
            expect(menuLabels(kinds)).toEqual(['Bullets', 'Dashes', 'Numbers', 'Letters', 'Tasks'])
            expect(iconFaults([...kinds.querySelectorAll('.ezco-mde-context-menu-item')])).toEqual([])
            await userEvent.keyboard('{Escape}{Escape}')
            await waitFor(() => !menu(), 2000)
            // In a paragraph: the block's rows, the levels, a footnote.
            const para = await make(PARA)
            await select(para.editor, para.container, WORLD.from, WORLD.to)
            open = await openMenu(para.container)
            expect(iconFaults([...open.querySelectorAll(':scope > .ezco-mde-context-menu-item')])).toEqual([])
            const levels = await unfold('Turn into heading')
            expect(menuLabels(levels)).toEqual(['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6', 'Text'])
            expect(iconFaults([...levels.querySelectorAll('.ezco-mde-context-menu-item')])).toEqual([])
            // The rows are as tall as they were (the proposal's row height
            // was not asked for): 7px, a 1.3 line of 13px, 7px.
            for (const row of open.querySelectorAll('.ezco-mde-context-menu-item')) expect(box(row).height).toBeCloseTo(30.9, 0)
        })

        it('shows each row’s key at its end, the key in effect; Bold’s follows its setting, and the key shown is the key that acts', async () => {
            const made = await openVault({ 'index.md': `${PARA}\n\n* one\n  * two\n` }, {
                path: 'index.md',
                identity: 'theo',
                comments: { author: 'theo' },
                settings: { instance: 'selection-keys' },
                until: (editor) => editor.getText().includes('Hello'),
            })
            const { editor, container } = made
            const settings = made.settings!
            await settings.ready
            await select(editor, container, WORLD.from, WORLD.to)
            let open = await openMenu(container)
            const keys = () => Object.fromEntries([...menu()!.querySelectorAll<HTMLElement>(':scope > .ezco-mde-context-menu-item')].map((row) => [itemLabel(row), shortcut(row)]))
            expect(keys()).toEqual({
                Bold: keyLabel(keyFor(editor, 'keys.bold')),
                Italic: keyLabel(keyFor(editor, 'keys.italic')),
                Strikethrough: keyLabel(keyFor(editor, 'keys.strike')),
                'Inline code': keyLabel(keyFor(editor, 'keys.code')),
                Link: keyLabel(keyFor(editor, 'keys.link')),
                // No key for these: nothing shown.
                'Clear formatting': null,
                'Turn into heading': null,
                // Tiptap's ⇧⌘B for a quote never acts (below): not shown.
                Quote: null,
                Footnote: null,
                Comment: keyLabel(keyFor(editor, 'keys.comment')),
            })
            // On this machine (no Mac): the words a person reads.
            expect(shortcut(menuItem('Link', open))).toBe('Ctrl+K')
            expect(shortcut(menuItem('Bold', open))).toBe('Ctrl+B')
            expect(shortcut(menuItem('Comment', open))).toBe('Ctrl+Alt+M')
            // At the row's end (its padding in), muted, after the label.
            const bold = menuItem('Bold', open)!
            const key = bold.querySelector('.ezco-mde-context-menu-shortcut')!
            expect(box(bold).right - box(key).right).toBeCloseTo(10, 0)
            const italic = menuItem('Italic', open)!
            expect(getComputedStyle(italic.querySelector('.ezco-mde-context-menu-shortcut')!).color).not.toBe(getComputedStyle(italic).color)
            // The label is still the row's own text, the key apart from it.
            expect(itemLabel(bold)).toBe('Bold')
            const levels = await unfold('Turn into heading')
            expect(menuLabels(levels).map((l) => shortcut(menuItem(l, levels)))).toEqual([1, 2, 3, 4, 5, 6, 0].map((level) => keyLabel(`Mod-Alt-${level}`)))
            await userEvent.keyboard('{Escape}{Escape}')
            await waitFor(() => !menu(), 2000)

            // The key shown acts: ⌘B makes the selection bold.
            await userEvent.keyboard(mod('b'))
            expect(getMarkdownContent(editor)).toContain('Hello **world** paragraph.')
            await userEvent.keyboard(mod('b'))
            expect(getMarkdownContent(editor)).toContain(PARA)
            // And the other marks' keys, each on and off again. (A
            // Shift-held letter arrives as its capital, as a keyboard
            // sends it: sent as `s`, the save key's handler takes it.)
            for (const [keys, marked] of [[mod('i'), 'Hello *world* paragraph.'], [mod('{Shift>}S{/Shift}'), 'Hello ~~world~~ paragraph.'], [mod('e'), 'Hello `world` paragraph.']]) {
                await userEvent.keyboard(keys)
                expect(getMarkdownContent(editor)).toContain(marked)
                await userEvent.keyboard(keys)
                expect(getMarkdownContent(editor)).toContain(PARA)
            }

            // The link's key: the link field opens for the selection, as
            // the row opens it; on a selection that is all link, the link
            // is taken off. With Shift held it is not the key.
            await userEvent.keyboard(mod('{Shift>}K{/Shift}'))
            expect(document.querySelector('.ezco-mde-link-popover-input')).toBeNull()
            await userEvent.keyboard(mod('k'))
            await waitFor(() => document.activeElement?.classList.contains('ezco-mde-link-popover-input') === true, 2000)
            await userEvent.keyboard('https://example.org{Enter}')
            await waitFor(() => getMarkdownContent(editor).includes('Hello [world](https://example.org) paragraph.'), 2000)
            await select(editor, container, WORLD.from, WORLD.to)
            await userEvent.keyboard(mod('k'))
            await waitFor(() => getMarkdownContent(editor).includes(PARA), 2000)

            // A key of the reader's own: shown in the menu, and the one
            // that acts; the old one no longer does.
            await settings.set('keys.bold', 'Mod-Shift-y' as never, 'global')
            try {
                await waitFor(() => keyFor(editor, 'keys.bold') === 'Mod-Shift-y', 2000)
                open = await openMenu(container)
                expect(shortcut(menuItem('Bold', open))).toBe('Ctrl+Shift+Y')
                await userEvent.keyboard('{Escape}')
                await waitFor(() => !menu() && editor.isFocused, 2000)
                await userEvent.keyboard(mod('b'))
                expect(getMarkdownContent(editor)).toContain(PARA)
                await userEvent.keyboard(mod('{Shift>}Y{/Shift}'))
                expect(getMarkdownContent(editor)).toContain('Hello **world** paragraph.')
                // No key at all: nothing shown.
                await settings.set('keys.bold', '' as never, 'global')
                await waitFor(() => keyFor(editor, 'keys.bold') === '', 2000)
                open = await openMenu(container)
                expect(shortcut(menuItem('Bold', open))).toBeNull()
                await userEvent.keyboard('{Escape}')
                await waitFor(() => !menu(), 2000)
            } finally {
                // Unset, not set back (a choice left would reach the next editor).
                await settings.config!.unset('keys.bold', 'global')
            }

            // The list's rows show the lists' own keys.
            await select(editor, container, at(editor, 'two'), at(editor, 'two') + 3)
            open = await openMenu(container)
            expect(shortcut(menuItem('Outdent', open))).toBe(keyLabel('Shift-Tab'))
            expect(shortcut(menuItem('Turn into list', open))).toBeNull()
        })

        it('the fixed keys shown act: a heading, a list item in and out; a quote’s does not, and is not shown', async () => {
            const para = await make(PARA)
            await select(para.editor, para.container, WORLD.from, WORLD.to)
            await userEvent.keyboard(mod('{Alt>}1{/Alt}'))
            expect(getMarkdownContent(para.editor)).toBe(`# ${PARA}`)
            await userEvent.keyboard(mod('{Alt>}2{/Alt}'))
            expect(getMarkdownContent(para.editor)).toBe(`## ${PARA}`)
            // Every level's key (mission 11, A3), and Text's, which turns
            // the heading back.
            for (const level of [3, 4, 5, 6]) {
                await userEvent.keyboard(mod(`{Alt>}${level}{/Alt}`))
                expect(getMarkdownContent(para.editor)).toBe(`${'#'.repeat(level)} ${PARA}`)
            }
            await userEvent.keyboard(mod('{Alt>}0{/Alt}'))
            expect(getMarkdownContent(para.editor)).toBe(PARA)
            // Why Quote shows no key: Tiptap binds ⇧⌘B for a quote, and
            // its bold's `Mod-B` (for Caps Lock) takes the Shift-held B
            // first. The key makes bold, so the menu must not offer it for
            // a quote. (If this starts making a quote, show the key.)
            const quoted = await make(PARA)
            await select(quoted.editor, quoted.container, WORLD.from, WORLD.to)
            await userEvent.keyboard(mod('{Shift>}B{/Shift}'))
            expect(getMarkdownContent(quoted.editor)).toBe('Hello **world** paragraph.')
            const list = await make('* one\n* two')
            await select(list.editor, list.container, at(list.editor, 'two'), at(list.editor, 'two') + 3)
            const open = await openMenu(list.container)
            expect(shortcut(menuItem('Indent', open))).toBe(keyLabel('Tab'))
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu() && list.editor.isFocused, 2000)
            await userEvent.keyboard('{Tab}')
            expect(getMarkdownContent(list.editor)).toBe('* one\n  * two')
            await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
            expect(getMarkdownContent(list.editor)).toBe('* one\n* two')
        })

        it('→ opens a fold with its first row chosen, ← returns to it, Escape steps back and then closes with the selection kept', async () => {
            const { editor, container } = await make(NESTED)
            const from = at(editor, 'two')
            await select(editor, container, from, from + 3)
            const open = await openMenu(container)
            const fold = menuItem('Turn into list', open)!
            expect(fold.getAttribute('aria-haspopup')).toBe('menu')
            expect(fold.getAttribute('aria-expanded')).toBe('false')
            expect(fold.querySelector('.ezco-mde-context-menu-chevron svg')).not.toBeNull()
            expect(submenu()).toBeNull()
            for (let i = 0; i < 30 && focused() !== 'Turn into list'; i++) await userEvent.keyboard('{ArrowDown}')
            await userEvent.keyboard('{ArrowRight}')
            await waitFor(() => focused() === 'Bullets', 2000)
            expect(fold.getAttribute('aria-expanded')).toBe('true')
            // The rows are the kinds alone, no wider than they need be:
            // every kind, the list's own (the first here) marked.
            expect(menuLabels(submenu()!)).toEqual(['Bullets', 'Dashes', 'Numbers', 'Letters', 'Tasks'])
            expect([...submenu()!.querySelectorAll('.ezco-mde-context-menu-item')].map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false'])
            expect(submenu()!.getAttribute('role')).toBe('menu')
            expect(submenu()!.getAttribute('aria-label')).toBe('Turn into list')
            // ↑/↓ stay within it, round its ends.
            await userEvent.keyboard('{ArrowUp}')
            expect(focused()).toBe('Tasks')
            await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Bullets')
            // ← back to the row.
            await userEvent.keyboard('{ArrowLeft}')
            expect(focused()).toBe('Turn into list')
            expect(submenu()).toBeNull()
            expect(fold.getAttribute('aria-expanded')).toBe('false')
            // Enter opens it too; Escape steps back, the menu still open.
            await userEvent.keyboard('{Enter}')
            await waitFor(() => focused() === 'Bullets', 2000)
            await userEvent.keyboard('{Escape}')
            expect(focused()).toBe('Turn into list')
            expect(menu()).not.toBeNull()
            expect(getMarkdownContent(editor)).toBe(NESTED)
            // Escape again closes, the selection as it was.
            await userEvent.keyboard('{Escape}')
            await waitFor(() => !menu(), 2000)
            await waitFor(() => editor.isFocused, 2000)
            expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, from + 3])
            // By the keys alone, a kind chosen: Enter runs it.
            await userEvent.keyboard('{Shift>}{F10}{/Shift}')
            await waitFor(() => !!menu() && focused() !== null, 2000)
            for (let i = 0; i < 30 && focused() !== 'Turn into list'; i++) await userEvent.keyboard('{ArrowDown}')
            await userEvent.keyboard('{Enter}')
            await waitFor(() => focused() === 'Bullets', 2000)
            await userEvent.keyboard('{End}{Enter}')
            await waitFor(() => !menu(), 2000)
            expect(getMarkdownContent(editor)).toBe('* one\n  * [ ] two\n  * [ ] three\n* four')
        })

        it('folds the heading levels the same way: by a press, and by the keys', async () => {
            const { editor, container } = await make(PARA)
            await select(editor, container, WORLD.from, WORLD.to)
            const open = await openMenu(container)
            expect(topLabels(open).filter((l) => l.startsWith('Heading'))).toEqual([])
            // Quote stays a row of its own, after the fold.
            expect(topLabels(open).indexOf('Quote')).toBe(topLabels(open).indexOf('Turn into heading') + 1)
            for (let i = 0; i < 30 && focused() !== 'Turn into heading'; i++) await userEvent.keyboard('{ArrowDown}')
            // (The fold opens on the block's own kind: "Text", marked, in
            // a paragraph. ↓ goes round to the first level.)
            await userEvent.keyboard('{ArrowRight}')
            await waitFor(() => focused() === 'Text', 2000)
            await userEvent.keyboard('{ArrowDown}')
            expect(focused()).toBe('Heading 1')
            await userEvent.keyboard('{ArrowDown}{Enter}')
            await waitFor(() => !menu(), 2000)
            expect(getMarkdownContent(editor)).toBe(`## ${PARA}`)
            await waitFor(() => editor.isFocused, 2000)
        })

        // Mission 11, A3. The maintainer: "With a document with one H1,
        // there only seems to be the option to turn the heading into an
        // H2 in the context menu (why wouldn't other heading levels be
        // applicable)?" The fold listed levels 1 and 2 and left out the
        // one the block already was.
        describe('every heading level (mission 11, A3)', () => {
            const LEVELS = [1, 2, 3, 4, 5, 6].map((level) => `Heading ${level}`)
            /** The fold's rows as [label, whether marked, its key]. */
            const levelRows = (within: HTMLElement) =>
                [...within.querySelectorAll<HTMLElement>('.ezco-mde-context-menu-item')].map((row) => [itemLabel(row), row.getAttribute('aria-checked') === 'true', shortcut(row)])

            it('in a note’s one H1 the fold offers all six levels, Heading 1 marked, and Text', async () => {
                const { editor, container } = await make('# Title\n\nA paragraph of the note.\n\n## Part')
                await select(editor, container, 2, 5)
                await openMenu(container)
                const rows = levelRows(await unfold('Turn into heading'))
                expect(rows).toEqual([...LEVELS.map((label, i) => [label, label === 'Heading 1', keyLabel(`Mod-Alt-${i + 1}`)]), ['Text', false, keyLabel('Mod-Alt-0')]])
                // The mark is the menus' own check, at a row of a set of choices.
                const current = menuItem('Heading 1', submenu()!)!
                expect(current.getAttribute('role')).toBe('menuitemradio')
                expect(getComputedStyle(current.querySelector('.ezco-mde-context-menu-check')!).opacity).toBe('1')
                expect(getComputedStyle(menuItem('Heading 2', submenu()!)!.querySelector('.ezco-mde-context-menu-check')!).opacity).toBe('0')
                // The check before the key, the key at the row's end; and
                // one column for the check down the list (A fix 7: after
                // the label, it stood at a different place in every row).
                const [check, key] = [current.querySelector('.ezco-mde-context-menu-check')!.getBoundingClientRect(), current.querySelector('.ezco-mde-context-menu-shortcut')!.getBoundingClientRect()]
                expect(check.right).toBeLessThan(key.left)
                expect(current.getBoundingClientRect().right - key.right).toBeCloseTo(10, 0)
                const columns = [...submenu()!.querySelectorAll('.ezco-mde-context-menu-check')].map((mark) => Math.round(mark.getBoundingClientRect().left))
                expect(columns.length).toBe(7)
                expect(new Set(columns).size).toBe(1)
                expect(iconFaults([...submenu()!.querySelectorAll('.ezco-mde-context-menu-item')])).toEqual([])
            })

            it('in a paragraph: the six, and Text marked (it is what the block is); in an H2: Heading 2 marked', async () => {
                const para = await make('# Title\n\nA paragraph of the note.\n\n## Part')
                await select(para.editor, para.container, at(para.editor, 'A paragraph of the note.'), at(para.editor, 'A paragraph of the note.') + 4)
                await openMenu(para.container)
                expect(levelRows(await unfold('Turn into heading')).map(([label, marked]) => [label, marked])).toEqual([...LEVELS.map((label) => [label, false]), ['Text', true]])
                await userEvent.keyboard('{Escape}{Escape}')
                await waitFor(() => !menu(), 2000)
                const part = await make('# Title\n\nA paragraph of the note.\n\n## Part')
                await select(part.editor, part.container, at(part.editor, 'Part'), at(part.editor, 'Part') + 4)
                await openMenu(part.container)
                expect(levelRows(await unfold('Turn into heading')).map(([label, marked]) => [label, marked])).toEqual([...LEVELS.map((label) => [label, label === 'Heading 2']), ['Text', false]])
            })

            it('opened by the keys, the fold’s highlight is on the block’s own level: one row says "this one", not two', async () => {
                const { editor, container } = await make('# Title\n\nA paragraph of the note.\n\n### Part')
                await select(editor, container, at(editor, 'Part'), at(editor, 'Part') + 4)
                await openMenu(container)
                for (let i = 0; i < 30 && focused() !== 'Turn into heading'; i++) await userEvent.keyboard('{ArrowDown}')
                await userEvent.keyboard('{ArrowRight}')
                await waitFor(() => focused() === 'Heading 3', 2000)
                expect(document.activeElement!.getAttribute('aria-checked')).toBe('true')
                // ↑ and ↓ from there, as in any list.
                await userEvent.keyboard('{ArrowUp}')
                expect(focused()).toBe('Heading 2')
            })

            it('a level chosen in a heading re-levels it, its own changes nothing, and Text turns it back', async () => {
                for (const [label, expected] of [
                    ['Heading 4', '#### Title'],
                    ['Heading 6', '###### Title'],
                    ['Heading 1', '# Title'],
                    ['Text', 'Title'],
                ] as const) {
                    const { editor, container } = await make('# Title')
                    await select(editor, container, 1, 4)
                    await openMenu(container)
                    await choose(label)
                    expect(getMarkdownContent(editor)).toBe(expected)
                    await waitFor(() => editor.isFocused, 2000)
                }
            })
        })

        it('stands the nested list beside its row, inside a 700px window, flipped to the other side where there is no room', async () => {
            await page.viewport(700, 800)
            try {
                // A paragraph whose first line ends by the note's right
                // edge: the menu opens by the window's edge.
                const { editor, container } = await make('Is it worth grafting a second variety onto the Bramley? Marek thinks so; the research is less sure.')
                container.style.width = '660px'
                await tick(60)
                // The last word of the first line, found by its place.
                const text = container.querySelector('.ezco-mde-body p')!.firstChild as Text
                const range = document.createRange()
                range.setStart(text, 0)
                range.setEnd(text, 1)
                const firstTop = range.getBoundingClientRect().top
                let last = { from: 0, to: 0 }
                for (const m of text.data.matchAll(/[A-Za-z]+/g)) {
                    range.setStart(text, m.index)
                    range.setEnd(text, m.index + m[0].length)
                    if (Math.abs(range.getBoundingClientRect().top - firstTop) < 4) last = { from: m.index + 1, to: m.index + 1 + m[0].length }
                }
                await select(editor, container, last.from, last.to)
                const open = await openMenu(container)
                const fold = menuItem('Turn into heading', open)!
                const sub = await unfold('Turn into heading')
                const [m, row, s] = [box(open), box(fold), box(sub)]
                // No room to the menu's right: on its left, 4px off it.
                expect(m.right + 4 + s.width).toBeGreaterThan(700 - 8)
                expect(sub.dataset.side).toBe('left')
                expect(m.left - s.right).toBeCloseTo(4, 0)
                // Inside the window, 8px in.
                expect(s.left).toBeGreaterThanOrEqual(8)
                expect(s.right).toBeLessThanOrEqual(700 - 8)
                expect(s.top).toBeGreaterThanOrEqual(8)
                expect(s.bottom).toBeLessThanOrEqual(800 - 8)
                // Beside its row, not over it: its first row level with it.
                const overlaps = s.left < row.right && s.right > row.left && s.top < row.bottom && s.bottom > row.top
                expect(overlaps).toBe(false)
                expect(box(sub.querySelector('.ezco-mde-context-menu-item')!).top).toBeCloseTo(row.top, 0)
                await userEvent.keyboard('{Escape}{Escape}')
                await waitFor(() => !menu(), 2000)

                // With room on the right (a selection at the line's start):
                // there, 4px off the menu.
                await select(editor, container, 1, 3)
                const again = await openMenu(container)
                const right = await unfold('Turn into heading')
                expect(right.dataset.side).toBe('right')
                expect(box(right).left - box(again).right).toBeCloseTo(4, 0)
                expect(box(right).right).toBeLessThanOrEqual(700 - 8)
            } finally {
                await page.viewport(1280, 720)
            }
        })

        it('opens where it did: the same offsets from the button, at the selection’s end', async () => {
            // Measured on the base (before the item): the menu to the
            // right of the button, tippy's 10px off it, their tops level.
            const { editor, container } = await make(PARA)
            await select(editor, container, WORLD.from, WORLD.to)
            const end = editor.view.coordsAtPos(WORLD.to, 1)
            const open = await openMenu(container)
            const [m, b] = [box(open), box(button(container))]
            // The button under the selection's end, as before.
            expect(b.left - end.right).toBeCloseTo(BASE.buttonLeft, 0)
            expect(b.top - end.bottom).toBeCloseTo(BASE.buttonTop, 0)
            expect(m.left - b.right).toBeCloseTo(BASE.menuLeft, 0)
            expect(m.top - b.top).toBeCloseTo(BASE.menuTop, 0)
        })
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
