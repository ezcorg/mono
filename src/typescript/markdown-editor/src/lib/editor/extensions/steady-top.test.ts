// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { createTestContainer, createTestEditor, frames, trackEditors, waitFor } from '../../../test/utils'
import type { MarkdownEditor } from '../index'

/**
 * Mission 11, A fix 12: eznote's real window opened every note longer
 * than the window with its first heading half under the title row.
 *
 * The cause is in WebKit alone (steady-top.ts): ProseMirror's stand-in
 * for scroll anchoring, which it uses where `overflow-anchor` does not
 * exist. Chromium has the property, so the stand-in is switched on here
 * by hiding it from the view (`style.overflowAnchor` reads as undefined,
 * as it does in WebKit) and the engine's own anchoring switched off on the
 * scroller: the view then does in this suite what it does in the app.
 */

const LONG = `# Orchard plan\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a note that is taller than its window.`).join('\n\n')}\n`

describe('A note at its top stays at its top (mission 11, A fix 12)', () => {
    const { created } = trackEditors()
    afterEach(() => undefined)

    /** An editor in a 300px scroller, the view anchoring by itself as it does in WebKit. */
    async function make(content: string): Promise<{ editor: MarkdownEditor; scroller: HTMLElement }> {
        const container = createTestContainer(`steady-${created.length}`)
        Object.assign(container.style, { height: '300px', overflowY: 'auto', overflowAnchor: 'none' })
        const editor = await createTestEditor(container, { content })
        created.push({ editor, container })
        await frames(2)
        Object.defineProperty((editor.view.dom as HTMLElement).style, 'overflowAnchor', { get: () => undefined, configurable: true })
        expect((editor.view.dom as HTMLElement).style.overflowAnchor == null).toBe(true)
        return { editor, scroller: container }
    }
    /** A line of front matter put above everything, as a note's `id:` is: no scroll asked for. */
    const lineAbove = (editor: MarkdownEditor) => {
        const paragraph = editor.schema.nodes.paragraph.create(null, editor.schema.text('a line that comes in above everything'))
        editor.view.dispatch(editor.state.tr.insert(0, paragraph).setMeta('addToHistory', false))
    }

    it('a file’s text loaded into the empty note, then a line put above it: the note is at its top', async () => {
        const { editor, scroller } = await make('')
        expect(scroller.scrollTop).toBe(0)
        // The load: the document replaced (filesystem.ts, `setDocument`).
        editor.chain().command(({ tr }) => (tr.setMeta('addToHistory', false), true)).setContent(LONG).run()
        await frames(2)
        expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight + 200)
        expect(scroller.scrollTop).toBe(0)
        // The id's line.
        lineAbove(editor)
        await frames(2)
        expect(scroller.scrollTop).toBe(0)
        expect(editor.view.dom.firstElementChild!.getBoundingClientRect().top).toBeGreaterThanOrEqual(scroller.getBoundingClientRect().top)
    })

    it('a reader who has scrolled keeps their place under a change above it (the view’s anchoring, as it was)', async () => {
        const { editor, scroller } = await make(LONG)
        scroller.scrollTop = 400
        await frames(2)
        const read = [...editor.view.dom.children].find((el) => el.getBoundingClientRect().top >= scroller.getBoundingClientRect().top)!
        const stood = read.getBoundingClientRect().top
        lineAbove(editor)
        await waitFor(() => scroller.scrollTop > 400, 2000)
        expect(Math.abs(read.getBoundingClientRect().top - stood)).toBeLessThanOrEqual(1)
    })

    it('typing at the caret still scrolls to it from the top', async () => {
        const { editor, scroller } = await make(LONG)
        editor.chain().focus('end').insertContent(' and more').run()
        await waitFor(() => scroller.scrollTop > 0, 2000)
    })
})
