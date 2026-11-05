// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { frames, getMarkdownContent, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'

/**
 * The others' carets, as a person meets them: clicked through (their name
 * tag is no part of the note) and drawn where the writer's text ends while
 * they type.
 */

const { NOTE, person, until, quiet, text } = harnessFor()

/** Alice and Bob, both live on the shared plan (the harness' pause, 50 ms,
 *  unless `pause` says otherwise). */
async function twoLive(pause = 50, note = NOTE): Promise<{ alice: Person; bob: Person }> {
    await initLive()
    // Presence's throttle a knob (20 ms, not 100): a test that needs it run
    // out waits for the editors to be quiet, which takes longer, rather
    // than sleeping out 100 ms.
    const options = { live: { pause, heartbeat: 400, presenceTiming: { throttle: 20 } } }
    const alice = await person('alice', { 'notes/plan.md': note }, 'notes/plan.md', options)
    const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
    const bob = await person('bob', {}, 'notes/plan.md', options)
    await shareOf(bob.editor)!.open(link)
    await waitFor(() => text(bob).includes('First paragraph.'), 5000)
    await liveOf(alice.editor)!.start()
    await liveOf(bob.editor)!.start()
    await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
    return { alice, bob }
}


/** Bob's caret as Alice's note draws it. */
const caretIn = (p: Person) => p.editor.view.dom.querySelector('.ezco-mde-presence') as HTMLElement | null

/** Whether a DOM node is inside a drawn caret (its bar or its tag). */
const inCaret = (node: Node | null) => !!(node?.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element | null))?.closest?.('.ezco-mde-presence')

/** A real click at a point of the page, through `p`'s container (whose
 *  locator, its id, holds as the note's text changes). */
async function clickAt(p: Person, x: number, y: number): Promise<void> {
    const box = p.container.getBoundingClientRect()
    await userEvent.click(p.container, { position: { x: x - box.left, y: y - box.top } })
}

describe('A peer’s caret', () => {
    it('lets a click on its name tag through to the note: the caret in the text, typing in the note', async () => {
        const { alice, bob } = await twoLive()
        // Bob's caret in the middle of the second paragraph.
        bob.editor.commands.focus()
        bob.editor.commands.setTextSelection(after(bob.editor, 'Second par'))
        await until([alice, bob], () => !!caretIn(alice) && alice.editor.view.posAtDOM(caretIn(alice)!, 0) === after(alice.editor, 'Second par'))
        await frames(2)
        const tag = caretIn(alice)!.querySelector('.ezco-mde-presence-name') as HTMLElement
        const name = tag.textContent!
        // The tag and its bar are chrome: not editable, not selectable, not
        // a target for the pointer.
        expect(caretIn(alice)!.contentEditable).toBe('false')
        expect(getComputedStyle(tag).userSelect).toBe('none')
        expect(getComputedStyle(tag).pointerEvents).toBe('none')

        // A real click on the middle of the tag.
        const rect = tag.getBoundingClientRect()
        await clickAt(alice, rect.left + rect.width / 2, rect.top + rect.height / 2)
        await frames(2)
        const selection = document.getSelection()!
        expect(inCaret(selection.anchorNode)).toBe(false)
        expect(inCaret(selection.focusNode)).toBe(false)
        expect(document.activeElement).toBe(alice.editor.view.dom)
        const { $from, empty } = alice.editor.state.selection
        expect(empty).toBe(true)
        expect($from.parent.isTextblock).toBe(true)
        // Typing lands in the note, and the tag still says Bob's name.
        const before = text(alice)
        await userEvent.keyboard('XY')
        await waitFor(() => text(alice).includes('XY'), 2000)
        expect(text(alice).length).toBe(before.length + 2)
        await until([alice, bob], () => text(bob).includes('XY'))
        expect(caretIn(alice)?.querySelector('.ezco-mde-presence-name')?.textContent).toBe(name)

        // A click on the bar itself places Alice's caret where Bob's stands.
        const bar = caretIn(alice)!.querySelector('.ezco-mde-presence-bar')!.getBoundingClientRect()
        await clickAt(alice, bar.left + 1, bar.top + bar.height / 2)
        await frames(2)
        expect(inCaret(document.getSelection()!.anchorNode)).toBe(false)
        expect(alice.editor.state.selection.empty).toBe(true)
        expect(alice.editor.state.selection.$from.parent.textContent).toContain('Second par')

        // Selecting the paragraph across the caret copies none of the tag.
        const para = [...alice.editor.view.dom.querySelectorAll('p')].find((p) => p.textContent?.startsWith('XYSecond par'))
        if (!para) throw new Error(alice.editor.view.dom.innerHTML)
        const range = document.createRange()
        range.selectNodeContents(para)
        selection.removeAllRanges()
        selection.addRange(range)
        expect(selection.toString()).not.toContain(name)
    })

    it('lets a click past a line’s end, where the caret stands at the end, land in the text', async () => {
        const { alice, bob } = await twoLive()
        bob.editor.commands.focus()
        bob.editor.commands.setTextSelection(after(bob.editor, 'First paragraph.'))
        await until([alice, bob], () => !!caretIn(alice) && alice.editor.view.posAtDOM(caretIn(alice)!, 0) === after(alice.editor, 'First paragraph.'))
        await frames(2)
        const para = caretIn(alice)!.closest('p')!
        const line = para.getBoundingClientRect()
        const bar = caretIn(alice)!.querySelector('.ezco-mde-presence-bar')!.getBoundingClientRect()
        // Right of the line's end, then on the bar, then just past it.
        for (const x of [line.right - 4, bar.left + 1, bar.right + 3]) {
            await clickAt(alice, x, bar.top + bar.height / 2)
            await frames(2)
            const sel = document.getSelection()!
            expect({ x, anchor: inCaret(sel.anchorNode), node: sel.anchorNode?.nodeName, at: alice.editor.state.selection.from }).toEqual({ x, anchor: false, node: '#text', at: after(alice.editor, 'First paragraph.') })
        }
        await userEvent.keyboard('!')
        await waitFor(() => text(alice).includes('First paragraph.!'), 2000)
    })
})

describe('A peer’s caret while they type', () => {
    // The harness' pause (a change a key at this pace) and the default one
    // (changes at the flush rule's boundaries and every two seconds).
    // A paragraph, and a list item's (where the report came from: the
    // `?peer` demo's `sharing.md`), each with a block after it.
    const LISTED = NOTE.replace('First paragraph.', '1. First paragraph.\n2. Next item.')
    it.each([
        [50, 'a paragraph', NOTE],
        [750, 'a paragraph', NOTE],
        [750, 'a list item', LISTED],
    ])('stands at the end of their text as it arrives, on its line, never at the next block (pause %i ms, %s)', async (pause, _where, note) => {
        const { alice, bob } = await twoLive(pause, note)
        // Alice at the end of the first paragraph, typing without a pause.
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'First paragraph.'))
        await until([alice, bob], () => !!caretIn(bob) && bob.editor.view.posAtDOM(caretIn(bob)!, 0) === after(bob.editor, 'First paragraph.'))
        const samples: { at: number; dx: number; dy: number; pos: number; end: number }[] = []
        const sample = (at: number) => {
            const caret = caretIn(bob)
            if (!caret) return
            // The end of the first paragraph in Bob's note, as it is now.
            let end = 0
            bob.editor.state.doc.descendants((node, offset) => {
                if (!end && node.isTextblock && node.textContent.startsWith('First paragraph.')) end = offset + node.nodeSize - 1
                return !end
            })
            const want = bob.editor.view.coordsAtPos(end)
            const got = (caret.querySelector('.ezco-mde-presence-bar') ?? caret).getBoundingClientRect()
            samples.push({ at, dx: Math.round(got.left - want.left), dy: Math.round(got.top - want.top), pos: bob.editor.view.posAtDOM(caret, 0), end })
        }
        // A moment, as a person takes before typing: the first key's caret
        // goes out at once then (not behind the presence's throttle, when
        // the session has its edit already). Was a 300 ms sleep: both quiet
        // (no caret waiting to be sent), which outlasts the 20 ms throttle.
        await quiet([alice, bob])
        const started = Date.now()
        // The caret sampled on every frame while the keys go in one after
        // another (it used to be sampled after each key, with an 80 ms gap
        // slept between keys for a person's cadence): every state the
        // drawing passes through is looked at, and nothing waits on a clock.
        let sampling = true
        const everyFrame = () => {
            if (!sampling) return
            sample(Date.now() - started)
            requestAnimationFrame(everyFrame)
        }
        requestAnimationFrame(everyFrame)
        for (const ch of 'abcdefghijklmnopqrstuvwxyz') {
            await userEvent.keyboard(ch)
            sample(Date.now() - started)
        }
        sampling = false
        await until([alice, bob], () => text(bob).includes('First paragraph.abcdefghijklmnopqrstuvwxyz'), 8000)
        await frames(3)
        sample(Date.now() - started)
        // Never on another line than the paragraph's last, never past its end.
        const off = samples.filter((s) => Math.abs(s.dy) > 2 || s.pos > s.end || Math.abs(s.dx) > 3)
        expect(off, JSON.stringify(samples)).toEqual([])
    })
})

describe('A peer’s caret in the front matter', () => {
    /** `p` adds a YAML line as a person does: from the heading ↑ into the
     *  properties (they open for editing), End, Enter, the line. */
    async function yamlLine(p: Person, line: string) {
        await userEvent.click(p.editor.view.dom.querySelector('h1')!)
        await userEvent.keyboard('{Home}{ArrowUp}')
        await frames(3)
        await userEvent.keyboard('{End}')
        await frames(1)
        await userEvent.keyboard(`{Enter}${line}`)
    }

    it('is drawn where the note’s text begins, and a YAML line typed where it stands keeps its newline', async () => {
        const { alice, bob } = await twoLive()
        const bobKey = shareOf(bob.editor)!.state!.share.device.id
        // Bob adds a line: his caret stands at the YAML's end.
        await yamlLine(bob, 'k1: v1')
        await until([alice, bob], () => /id: plan-1\nk1: v1\n/.test(getMarkdownContent(alice.editor)) && !!alice.editor.view.dom.querySelector(`.ezco-mde-presence[data-author="${bobKey}"]`))
        // Drawn outside the front matter (hidden at rest), at the text's start.
        const caret = alice.editor.view.dom.querySelector(`.ezco-mde-presence[data-author="${bobKey}"]`) as HTMLElement
        expect(alice.editor.view.posAtDOM(caret, 0)).toBeGreaterThan(alice.editor.state.doc.firstChild!.nodeSize)
        // Alice adds one where his caret stands. (In Firefox, with his
        // caret drawn at the YAML's line end, the newline went after the
        // keys typed next: `k1: v1k2: v2`.)
        await yamlLine(alice, 'k2: v2')
        await waitFor(() => /---\nid: plan-1\nk1: v1\nk2: v2\n/.test(getMarkdownContent(alice.editor)), 3000).catch(() => {
            throw new Error(getMarkdownContent(alice.editor).slice(0, 80))
        })
        await until([alice, bob], () => /id: plan-1\nk1: v1\nk2: v2\n/.test(getMarkdownContent(bob.editor)))
    })
})

describe('A commenter’s caret while suggesting', () => {
    it('follows the suggestion as it is typed, wherever the caret was before', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'comment' })
        const carol = await person('carol')
        await shareOf(carol.editor)!.open(link)
        await waitFor(() => text(carol).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(carol.editor)!.start()
        await waitFor(() => !!liveOf(carol.editor)!.session?.ready && liveOf(carol.editor)!.session!.peers().length > 0, 6000)
        const carolKey = shareOf(carol.editor)!.state!.share.device.id
        const caretAt = () => {
            const el = alice.editor.view.dom.querySelector(`.ezco-mde-presence[data-author="${carolKey}"]`)
            return el ? alice.editor.view.posAtDOM(el, 0) : null
        }
        // Carol at the end of the second paragraph, by a click.
        const paragraphs = () => [...carol.editor.view.dom.querySelectorAll('p')]
        await userEvent.click(paragraphs().find((p) => p.textContent?.includes('Second paragraph.'))!)
        await userEvent.keyboard('{End}')
        await until([alice, carol], () => caretAt() === after(alice.editor, 'Second paragraph.'))
        // Then at the end of the first, typing: a suggestion.
        await userEvent.click(paragraphs().find((p) => p.textContent?.includes('First paragraph.'))!)
        await userEvent.keyboard('{End} Maybe so.')
        const firstEnd = () => after(alice.editor, 'First paragraph.')
        await until([alice, carol], () => (liveOf(alice.editor)!.session?.suggestions().length ?? 0) > 0 && caretAt() === firstEnd(), 6000).catch(() => {
            throw new Error(`caret at ${caretAt()}, first paragraph ends at ${firstEnd()}, second at ${after(alice.editor, 'Second paragraph.')}`)
        })
    })
})

describe('A peer’s selection', () => {
    /** Bob's selection as Alice's note draws it: the marks' text, joined. */
    const drawnIn = (p: Person) => [...p.editor.view.dom.querySelectorAll('.ezco-mde-presence-selection')].map((el) => el.textContent).join('|')

    it('is drawn over their range in their hue, the caret at its head, across blocks, and goes when it collapses', async () => {
        const { alice, bob } = await twoLive()
        // Bob's caret after "First" (a place to start from), then real keys.
        bob.editor.commands.focus()
        bob.editor.commands.setTextSelection(after(bob.editor, 'First'))
        await frames(2)
        for (let i = 0; i < ' paragraph'.length; i++) await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}')
        await until([alice, bob], () => drawnIn(alice) === ' paragraph')
        const mark = alice.editor.view.dom.querySelector('.ezco-mde-presence-selection') as HTMLElement
        // In Bob's hue (the caret's), translucent: a background, never the text's colour.
        expect(mark.dataset.authorHue).toBe(caretIn(alice)!.dataset.authorHue)
        expect(getComputedStyle(mark).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        expect(getComputedStyle(mark).color).toBe(getComputedStyle(mark.closest('p')!).color)
        // The caret stands at the head: after "paragraph".
        expect(alice.editor.view.posAtDOM(caretIn(alice)!, 0)).toBe(after(alice.editor, 'First paragraph'))
        // Nothing of it is the note's: the Markdown is unchanged.
        expect(getMarkdownContent(alice.editor)).not.toContain('presence')

        // On into the next paragraph (Shift+Down): both blocks' parts drawn.
        await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}')
        await until([alice, bob], () => drawnIn(alice).startsWith(' paragraph.|'))
        expect(alice.editor.view.dom.querySelectorAll('p .ezco-mde-presence-selection').length).toBeGreaterThanOrEqual(2)

        // Collapsed: no selection drawn, the caret still there.
        await userEvent.keyboard('{ArrowRight}')
        await until([alice, bob], () => drawnIn(alice) === '')
        expect(caretIn(alice)).not.toBeNull()
    })
})
