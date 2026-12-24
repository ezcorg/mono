// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { MarkdownEditor } from '../index'
import {
    createTestContainer,
    createTestEditor,
    cleanupEditor,
    waitFor,
} from '../../../test/utils'

/**
 * Inline link popover + follow behaviour (browser provider — needs real
 * layout/rects for Tippy). Covers items: click places the caret (Link's
 * openOnClick is false), the popover shows when the caret is in a link, the
 * inline editor saves/removes, and — importantly — the popover survives a
 * selection change (a regression guard: slash-commands' cleanup used to wipe
 * every `[data-tippy-root]`, which nuked this popover the instant the caret
 * moved).
 */
describe('Inline link popover', () => {
    let container: HTMLElement
    let editor: MarkdownEditor

    const linkPos = (e: MarkdownEditor): number => {
        let pos = -1
        e.state.doc.descendants((node, p) => {
            if (pos < 0 && node.isText && node.marks.some((m) => m.type.name === 'link')) pos = p
        })
        return pos
    }

    const popoverEl = () => document.querySelector('.ezco-mde-link-popover')

    beforeEach(async () => {
        container = createTestContainer()
        editor = await createTestEditor(container, {
            content: 'Visit the [example site](https://example.com/path) now.',
        })
    })

    afterEach(() => {
        cleanupEditor(editor, container)
        document.querySelectorAll('.ezco-mde-link-popover, [data-tippy-root]').forEach((n) => n.remove())
    })

    it('configures the link mark to not navigate on plain click', () => {
        const link = editor.extensionManager.extensions.find((e) => e.name === 'link')
        expect(link?.options.openOnClick).toBe(false)
    })

    it('ends a link where its text ends: what is typed after a pasted URL is text, and the selection menu takes the link off a selection', async () => {
        editor.commands.setContent('- A\n- B\n')
        await new Promise((r) => requestAnimationFrame(r))
        // (The first item's text, "A", is at 3; after it is 4.)
        editor.commands.focus(4)
        await userEvent.keyboard('{Enter}')
        const data = new DataTransfer()
        data.setData('text/plain', 'https://github.com/jsonnext/codemirror-json-schema')
        editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
        await waitFor(() => linkPos(editor) > 0)
        expect(editor.storage.markdown.getMarkdown()).toBe('- A\n- <https://github.com/jsonnext/codemirror-json-schema>\n- B')
        await userEvent.keyboard(' and more')
        expect(editor.storage.markdown.getMarkdown()).toBe('- A\n- <https://github.com/jsonnext/codemirror-json-schema> and more\n- B')
        // The link is not inclusive: typing at its end goes on outside it.
        const link = editor.extensionManager.extensions.find((e) => e.name === 'link')!
        expect(editor.schema.marks.link.spec.inclusive).toBe(false)
        expect(link.options.autolink).toBe(true)
        // Part of the link selected, "Link", checked, in the selection menu takes
        // the link off that part alone.
        const pos = linkPos(editor)
        editor.commands.setTextSelection({ from: pos + 'https://github.com/jsonnext/'.length, to: pos + 'https://github.com/jsonnext/codemirror-json-schema'.length })
        await waitFor(() => (container.querySelector('.ezco-mde-selection-menu-btn') as HTMLElement).style.opacity === '1')
        ;(container.querySelector('.ezco-mde-selection-menu-btn') as HTMLElement).click()
        await waitFor(() => !!document.querySelector('.ezco-mde-selection-menu'))
        // (By its label: the row's whole text ends in its key since m10.)
        const item = [...document.querySelectorAll<HTMLElement>('.ezco-mde-selection-menu .ezco-mde-context-menu-item')].find((i) => [...i.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim() === 'Link')
        expect(item).toBeDefined()
        item!.click()
        await waitFor(() => !document.querySelector('.ezco-mde-selection-menu'))
        expect(editor.storage.markdown.getMarkdown()).toBe('- A\n- [https://github.com/jsonnext/](https://github.com/jsonnext/codemirror-json-schema)codemirror-json-schema and more\n- B')
    })

    const input = () => popoverEl()!.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')!
    const apply = () => popoverEl()!.querySelector<HTMLButtonElement>('.ezco-mde-link-popover-apply')!
    const clear = () => popoverEl()!.querySelector<HTMLButtonElement>('.ezco-mde-link-popover-clear')!
    const shown = () => {
        const el = popoverEl() as HTMLElement | null
        return !!el && el.isConnected && getComputedStyle(el).display !== 'none'
    }
    /** Click into the link's text (a real click), and wait for its popover. */
    const openByClick = async () => {
        await userEvent.click(container.querySelector<HTMLElement>('.ezco-mde-body a')!)
        await waitFor(shown)
    }

    it('shows the URL in an input, a × inside its right end and one muted “Apply” glyph: no words', async () => {
        await openByClick()
        expect(input().value).toBe('https://example.com/path')
        // No "Save", "Remove" or preview rows.
        expect(popoverEl()!.querySelectorAll('.ezco-mde-link-popover-btn').length).toBe(0)
        expect(popoverEl()!.textContent!.trim()).toBe('')
        expect(apply().getAttribute('aria-label')).toBe('Apply')
        expect(apply().type).toBe('submit')
        expect(apply().querySelector('svg')).not.toBeNull()
        // Nothing to apply yet: muted.
        expect(apply().classList.contains('is-muted')).toBe(true)
        expect(apply().getAttribute('aria-disabled')).toBe('true')
        // The × stands inside the input, at its right end.
        const i = input().getBoundingClientRect()
        const x = clear().getBoundingClientRect()
        expect(x.width).toBeGreaterThan(0)
        expect(x.left).toBeGreaterThanOrEqual(i.left + i.width / 2)
        expect(x.right).toBeLessThanOrEqual(i.right + 0.5)
        expect(x.top).toBeGreaterThanOrEqual(i.top - 0.5)
        expect(x.bottom).toBeLessThanOrEqual(i.bottom + 0.5)
        // Apply to the right of the input, within tippy's 350px.
        expect(apply().getBoundingClientRect().left).toBeGreaterThanOrEqual(i.right)
        expect(popoverEl()!.getBoundingClientRect().width).toBeLessThanOrEqual(350)
        // Tab from the input reaches Apply (the × is the pointer's).
        await userEvent.click(input())
        await userEvent.tab()
        expect(document.activeElement).toBe(apply())
    })

    it('survives a selection change (slash-commands no longer wipes foreign tippy roots)', async () => {
        const pos = linkPos(editor)
        editor.commands.setTextSelection(pos + 1)
        await waitFor(() => !!popoverEl())

        // Move the caret within the link, then back — each dispatch runs
        // slash-commands' selectionUpdate → hideSuggestions.
        editor.commands.setTextSelection(pos + 3)
        editor.commands.setTextSelection(pos + 1)
        // Give the update cycle a couple of frames.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))

        expect(popoverEl()).not.toBeNull()
    })

    it('hides the popover when the caret leaves the link', async () => {
        const pos = linkPos(editor)
        editor.commands.setTextSelection(pos + 1)
        await waitFor(() => !!popoverEl())

        editor.commands.setTextSelection(1) // start of the doc, outside the link
        await waitFor(() => {
            const el = popoverEl() as HTMLElement | null
            // hidden = removed from DOM, or display:none via tippy unmount
            return !el || el.offsetParent === null || getComputedStyle(el).display === 'none' || !el.isConnected
        })
        const el = popoverEl() as HTMLElement | null
        expect(!el || !el.isConnected || getComputedStyle(el).display === 'none').toBe(true)
    })

    it('does not show when the caret is right before the link', async () => {
        const pos = linkPos(editor)
        editor.commands.setTextSelection(pos) // left boundary — caret not inside the mark
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
        const el = popoverEl() as HTMLElement | null
        expect(!el || !el.isConnected || getComputedStyle(el).display === 'none').toBe(true)
    })

    it('applies an edited URL with Enter (Apply lit while it differs), and Escape cancels an edit', async () => {
        await openByClick()
        await userEvent.click(input())
        await userEvent.keyboard('{Control>}a{/Control}')
        await userEvent.keyboard('https://changed.example/x')
        expect(apply().classList.contains('is-muted')).toBe(false)
        expect(apply().getAttribute('aria-disabled')).toBe('false')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => editor.getAttributes('link').href === 'https://changed.example/x')
        expect(editor.storage.markdown.getMarkdown()).toBe('Visit the [example site](https://changed.example/x) now.')

        // Escape: nothing changes.
        await openByClick()
        await userEvent.click(input())
        await userEvent.keyboard('{Control>}a{/Control}https://other.example/')
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !shown())
        expect(editor.storage.markdown.getMarkdown()).toBe('Visit the [example site](https://changed.example/x) now.')
    })

    it('Apply pressed with the URL edited commits it', async () => {
        await openByClick()
        await userEvent.click(input())
        await userEvent.keyboard('{End}/more')
        await userEvent.click(apply())
        await waitFor(() => editor.getAttributes('link').href === 'https://example.com/path/more')
    })

    it('the × clears the target, and applying an empty target removes the link, keeping its text', async () => {
        await openByClick()
        await userEvent.click(clear())
        expect(input().value).toBe('')
        expect(document.activeElement).toBe(input())
        // The × goes with the text it cleared; Apply is lit (empty differs).
        expect(clear().hidden).toBe(true)
        expect(apply().classList.contains('is-muted')).toBe(false)
        // Still a link until applied.
        expect(linkPos(editor)).toBeGreaterThan(0)
        await userEvent.click(apply())
        await waitFor(() => linkPos(editor) === -1)
        expect(editor.storage.markdown.getMarkdown()).toBe('Visit the example site now.')
        await waitFor(() => !shown())
    })

    it('Backspace in an already empty target removes the link and closes the popover; the press that empties it only edits', async () => {
        await openByClick()
        await userEvent.click(input())
        await userEvent.keyboard('{Control>}a{/Control}{Backspace}')
        expect(input().value).toBe('')
        expect(shown()).toBe(true)
        expect(linkPos(editor)).toBeGreaterThan(0)
        await userEvent.keyboard('{Backspace}')
        await waitFor(() => linkPos(editor) === -1)
        await waitFor(() => !shown())
        expect(editor.storage.markdown.getMarkdown()).toBe('Visit the example site now.')
        // The caret is back in the note (Tiptap's focus lands a frame later).
        await waitFor(() => editor.view.hasFocus())
    })

    it('a one-character URL takes two Backspaces to remove (and Delete does as Backspace)', async () => {
        editor.commands.setContent('Visit [here](x) now.')
        await new Promise((r) => requestAnimationFrame(r))
        await openByClick()
        expect(input().value).toBe('x')
        await userEvent.click(input())
        await userEvent.keyboard('{End}{Backspace}')
        expect(input().value).toBe('')
        expect(linkPos(editor)).toBeGreaterThan(0)
        expect(shown()).toBe(true)
        await userEvent.keyboard('{Delete}')
        await waitFor(() => linkPos(editor) === -1)
        expect(editor.storage.markdown.getMarkdown()).toBe('Visit here now.')
    })
})
