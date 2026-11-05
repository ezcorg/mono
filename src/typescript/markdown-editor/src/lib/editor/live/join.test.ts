// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { frames, pasteIntoField, waitFor } from '../../../test/utils'
import { harnessFor } from '../../../test/live/people'
import { reservingBrowser } from '../keys'
import { keptPosition, liveOf } from './live'
import { mapHeldPress, type HeldPress } from '../extensions/filesystem'
import { shareOf } from './share'
import { initLive } from './sync-plugin'
import { settingsOf } from '../settings'

/**
 * Joining a share as the maintainer did (item 1): the sharer makes the link
 * through the dialog with the keys, the joiner pastes it into the toolbar's
 * field and presses Enter, and nobody does anything else. The join settles
 * where it was asked (the field names the note, no "Joining…" left), both
 * are live without "Edit live", the joiner can type at once, and each
 * one's caret is drawn in the other's note at once, though neither has
 * clicked since.
 */

const { NOTE, person, shared, join, text, until, quiet } = harnessFor()

const field = (container: HTMLElement) => container.querySelector('.cm-toolbar-input') as HTMLInputElement
const caretsIn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.ezco-mde-presence')].map((el) => el.dataset.author)

describe('Joining a share from the toolbar field', () => {
    it('settles, is live on both sides, and draws both carets at once', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const bob = await person('bob')

        // Alice: the commands (⇧⌘P, ⌥⌘P where the browser keeps ⇧⌘P),
        // "Share this note…", Tab to "Who may", ↓↓ to "Can edit", Enter.
        alice.editor.commands.focus()
        await frames()
        await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
        await waitFor(() => document.activeElement === field(alice.container), 2000)
        await userEvent.keyboard('Share this')
        await waitFor(() => [...alice.container.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes('Share this note')), 2000)
        await userEvent.keyboard('{Enter}')
        // The keys go once the dialog holds the focus (in Firefox they once
        // went before, and the link was made for reading).
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog')?.contains(document.activeElement), 2000)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement?.closest('[role=radiogroup]')?.getAttribute('aria-label') === 'Who may', 2000)
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        await waitFor(() => document.activeElement?.getAttribute('data-value') === 'edit', 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!document.querySelector<HTMLInputElement>('.ezco-mde-share-dialog input.ezco-mde-share-link')?.value, 4000)
        const link = document.querySelector<HTMLInputElement>('.ezco-mde-share-dialog input.ezco-mde-share-link')!.value
        expect(link).toContain('w=')
        // The sharer is live once the link is made (`live.auto`).
        await waitFor(() => liveOf(alice.editor)!.live, 3000)
        await userEvent.keyboard('{Escape}')

        // Bob pastes it into his field and presses Enter; nothing else.
        await pasteIntoField(field(bob.container), link)
        const labels = () => [...bob.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Open share link', 3000).catch(() => {
            throw new Error(JSON.stringify({ labels: labels(), field: field(bob.container).value.slice(0, 30) }))
        })
        const t0 = performance.now()
        await userEvent.keyboard('{Enter}')
        await waitFor(() => text(bob).includes('First paragraph.'), 6000)

        // Settled: the field names the note, nothing says "Joining…".
        await waitFor(() => field(bob.container).value === 'notes/plan.md', 3000)
        expect(bob.container.querySelector('.cm-search-status')).toBeNull()
        expect([...bob.container.querySelectorAll('.cm-search-results li')].filter((li) => li.getClientRects().length > 0).map((li) => li.textContent)).not.toContain('Joining…')

        // Live on both sides without "Edit live", the joiner's note editable
        // and focused: his typing lands in the note.
        await waitFor(() => !!liveOf(bob.editor)!.live && !!liveOf(bob.editor)!.session?.ready, 4000)
        expect(liveOf(alice.editor)!.live).toBe(true)
        await waitFor(() => bob.editor.view.editable && bob.editor.view.hasFocus(), 2000)

        // Both carets drawn at once, neither having clicked since.
        const aliceKey = shareOf(alice.editor)!.state!.share.device.id
        const bobKey = shareOf(bob.editor)!.state!.share.device.id
        await waitFor(() => caretsIn(alice.container).includes(bobKey) && caretsIn(bob.container).includes(aliceKey), 3000).catch(() => {
            throw new Error(JSON.stringify({ atAlice: caretsIn(alice.container), atBob: caretsIn(bob.container) }))
        })
        // Well under the presence's 10 s heartbeat: said at the join.
        expect(performance.now() - t0).toBeLessThan(5000)
        // Each caret drawn where a person sees it: inside the note's body
        // (not in the hidden front matter), with a box.
        for (const container of [alice.container, bob.container]) {
            const bar = container.querySelector('.ezco-mde-presence .ezco-mde-presence-bar') as HTMLElement
            const rect = bar.getBoundingClientRect()
            expect(rect.height).toBeGreaterThan(4)
            expect(bar.closest('[data-type="frontMatter"], .ezco-mde-front-matter')).toBeNull()
        }

        // Bob types at once; Alice has it.
        await userEvent.keyboard('Hello ')
        await waitFor(() => text(alice).includes('Hello '), 4000)
    }, 30_000)

    it('settles with `live.auto` off too: "Joining…" goes when the note is open, and nothing goes live', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const bob = await person('bob')
        await settingsOf(bob.editor)!.ready
        await settingsOf(bob.editor)!.set('live.auto', false)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await pasteIntoField(field(bob.container), link)
        const labels = () => [...bob.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!bob.container.querySelector('.cm-search-status'), 2000)
        await waitFor(() => text(bob).includes('First paragraph.'), 6000)
        await waitFor(() => field(bob.container).value === 'notes/plan.md', 3000)
        await waitFor(() => !bob.container.querySelector('.cm-search-status'), 2000)
        // (Was a 300 ms sleep: had the join gone live by itself, it would
        // have by the time both are quiet.)
        await quiet([alice, bob])
        expect(liveOf(bob.editor)!.live).toBe(false)
    }, 30_000)

    it('says in the field why the opened note is not live when live mode cannot start', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const bob = await person('bob')
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        // Live mode failing to start (as it might for want of Automerge's
        // wasm, a signer, or a grant), stood in for here.
        liveOf(bob.editor)!.start = async () => {
            throw new Error('Automerge did not load')
        }
        await pasteIntoField(field(bob.container), link)
        const labels = () => [...bob.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => text(bob).includes('First paragraph.'), 6000)
        await waitFor(() => bob.container.querySelector('.cm-search-status')?.textContent === 'Opened, not live: Automerge did not load', 3000)
        expect(liveOf(bob.editor)!.live).toBe(false)
    }, 30_000)
})

describe('Typing the instant a joined note shows', () => {
    it('lands every key where the click put the caret, on every side', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const bob = await person('bob')
        await pasteIntoField(field(bob.container), link)
        const labels = () => [...bob.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        // As soon as the text appears: a click at the end of the second
        // paragraph, and typing at once.
        await waitFor(() => !![...bob.editor.view.dom.querySelectorAll('p')].find((p) => p.textContent?.includes('Second paragraph.')), 8000, 5)
        const para = [...bob.editor.view.dom.querySelectorAll('p')].find((p) => p.textContent?.includes('Second paragraph.'))!
        const box = para.getBoundingClientRect()
        const host = bob.container.getBoundingClientRect()
        await userEvent.click(bob.container, { position: { x: box.right - host.left - 2, y: box.top - host.top + box.height / 2 } })
        await userEvent.keyboard('Quick words')
        await until([alice, bob], () => text(alice).includes('Quick words') && text(bob).includes('Quick words'), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: text(alice).slice(-60), bob: text(bob).slice(-60), held: (bob.editor.storage as any).persistence.switching, live: liveOf(bob.editor)!.live, ready: liveOf(bob.editor)!.session?.ready }))
        })
        for (const p of [alice, bob]) expect(text(p)).toMatch(/Second paragraph\.\s?Quick words/)
    }, 30_000)

    it('holds the keys until a slow start is over, then lands them where the click put the caret', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const bob = await person('bob')
        // Live mode's start held back (as Automerge's wasm loading, the
        // sidecar read, a page under load hold it) until the test lets it go.
        let go!: () => void
        const gate = new Promise<void>((resolve) => (go = resolve))
        const live = liveOf(bob.editor)!
        const start = live.start
        live.start = () => gate.then(() => start())
        await pasteIntoField(field(bob.container), link)
        const labels = () => [...bob.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !![...bob.editor.view.dom.querySelectorAll('p')].find((p) => p.textContent?.includes('Second paragraph.')), 8000, 5)
        const para = [...bob.editor.view.dom.querySelectorAll('p')].find((p) => p.textContent?.includes('Second paragraph.'))!
        const box = para.getBoundingClientRect()
        const host = bob.container.getBoundingClientRect()
        await userEvent.click(bob.container, { position: { x: box.right - host.left - 2, y: box.top - host.top + box.height / 2 } })
        await userEvent.keyboard('Slow')
        // The start still not over a second later (the clock moved on, not
        // waited out): the hold once let go after half a second without a
        // session, the keys after it went into the note, and the joined
        // document read in later took them away and put the caret at the end.
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            vi.setSystemTime(Date.now() + 1000)
            await frames(4)
            await userEvent.keyboard(' start')
        } finally {
            vi.useRealTimers()
        }
        go()
        await until([alice, bob], () => text(alice).includes('Slow start') && text(bob).includes('Slow start'), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: text(alice).slice(-60), bob: text(bob).slice(-60), held: (bob.editor.storage as any).persistence.switching, live: liveOf(bob.editor)!.live }))
        })
        for (const p of [alice, bob]) expect(text(p)).toMatch(/Second paragraph\.\s?Slow start/)
    }, 30_000)

    /** Bob joins Alice's `note` with his live start held back by a gate
     *  until `go()`: the window in which a joiner's first click used to be
     *  undone by the session reading the note in. */
    async function heldJoin(note: string, extra: Parameters<typeof person>[3] = {}) {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': note }, 'notes/plan.md', extra)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const bob = await person('bob', {}, 'notes/plan.md', extra)
        let go!: () => void
        const gate = new Promise<void>((resolve) => (go = resolve))
        const live = liveOf(bob.editor)!
        const start = live.start
        live.start = () => gate.then(() => start())
        await pasteIntoField(field(bob.container), link)
        const labels = () => [...bob.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Open share link', 3000)
        await userEvent.keyboard('{Enter}')
        return { alice, bob, go }
    }
    const markdown = (p: { editor: { storage: unknown } }) => (p.editor.storage as { markdown: { getMarkdown(): string } }).markdown.getMarkdown()

    it('ticks a task box clicked while the start is held, once it is over, on both sides', async () => {
        const { alice, bob, go } = await heldJoin(`${NOTE}\n\n- [ ] Ship it\n`)
        await waitFor(() => !!bob.editor.view.dom.querySelector('li[data-type="taskItem"] input[type=checkbox]'), 8000, 5)
        const box = bob.editor.view.dom.querySelector('li[data-type="taskItem"] input[type=checkbox]') as HTMLInputElement
        await userEvent.click(box)
        // Kept while held: nothing ticked yet, on either side.
        expect((bob.editor.storage as any).persistence.switching).toBeGreaterThan(0)
        expect(markdown(bob)).toMatch(/\[ \] Ship it/)
        go()
        // Let through, the click ticked the box and the joined document read
        // in after it unticked it (final-task-ticked-edit).
        await until([alice, bob], () => /\[x\] Ship it/.test(markdown(alice)) && /\[x\] Ship it/.test(markdown(bob)), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: markdown(alice).slice(-40), bob: markdown(bob).slice(-40), live: liveOf(bob.editor)!.live }))
        })
        expect((bob.editor.view.dom.querySelector('li[data-type="taskItem"] input[type=checkbox]') as HTMLInputElement).checked).toBe(true)
    }, 30_000)

    it('after Enter on a pasted link: an editor’s keys in the field are kept and typed once in a paragraph of their own, keys once the focus is in the note go in once', async () => {
        const { alice, bob, go } = await heldJoin(NOTE)
        // No click, the field still focused: kept for the note (m4 finish:
        // they were dropped and the acceptance pass found them lost).
        expect(document.activeElement).toBe(field(bob.container))
        await userEvent.keyboard('zqx')
        await waitFor(() => text(bob).includes('First paragraph.'), 8000, 5)
        // The join put the focus in the note: the note's, at the caret.
        await waitFor(() => bob.editor.view.hasFocus(), 3000)
        await userEvent.keyboard('wvk')
        go()
        await until([alice, bob], () => !!liveOf(bob.editor)!.session?.ready && markdown(alice).includes('wvk'), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: markdown(alice).slice(0, 60), bob: markdown(bob).slice(0, 60) }))
        })
        await until([alice, bob], () => markdown(alice).includes('zqx'), 8000)
        for (const p of [alice, bob]) {
            expect(markdown(p).split('zqx').length - 1).toBe(1)
            expect(markdown(p).split('wvk').length - 1).toBe(1)
            expect(markdown(p)).toMatch(/^# Plan/m)
        }
    }, 30_000)

    it('types the keys held over a word selected while the start is held, once, on both sides', async () => {
        const { alice, bob, go } = await heldJoin(NOTE)
        await waitFor(() => text(bob).includes('First paragraph.'), 8000, 5)
        // A double-click on "Plan" in the heading, then keys, while held.
        const h1 = bob.editor.view.dom.querySelector('h1') as HTMLElement
        await userEvent.dblClick(h1, { position: { x: 8, y: h1.getBoundingClientRect().height / 2 } })
        await waitFor(() => !bob.editor.state.selection.empty, 3000)
        expect((bob.editor.storage as any).persistence.switching).toBeGreaterThan(0)
        await userEvent.keyboard('Draft')
        go()
        await until([alice, bob], () => /^# Draft$/m.test(markdown(alice)) && /^# Draft$/m.test(markdown(bob)), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: markdown(alice).slice(0, 60), bob: markdown(bob).slice(0, 60) }))
        })
    }, 30_000)

    it('ticks a task box clicked while the start is held though the host typed meanwhile', async () => {
        const { alice, bob, go } = await heldJoin(`${NOTE}\n\n- [ ] Ship it\n`)
        await waitFor(() => !!bob.editor.view.dom.querySelector('li[data-type="taskItem"] input[type=checkbox]'), 8000, 5)
        await userEvent.click(bob.editor.view.dom.querySelector('li[data-type="taskItem"] input[type=checkbox]') as HTMLElement)
        // The host's words, in the heading, before the joiner's session
        // reads the note in: the note it sees then is not the one clicked.
        alice.editor.commands.insertContentAt(3, 'Typed ')
        await until([alice], () => markdown(alice).includes('Typed '), 3000)
        go()
        await until([alice, bob], () => /\[x\] Ship it/.test(markdown(alice)) && /\[x\] Ship it/.test(markdown(bob)) && markdown(bob).includes('Typed '), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: markdown(alice).slice(-40), bob: markdown(bob).slice(-40) }))
        })
    }, 30_000)

    it('presses a card’s icon button (the player’s ×) clicked while the start is held, once it is over', async () => {
        // A press on the × lands on its SVG icon: kept, it must be pressed
        // again on the button (final2-first-click-player-remove).
        const embeds = { providers: [{ name: 'Local', match: (url: URL) => (url.hostname === 'player.test' ? { id: 'abc' } : null), src: () => '/src/test/fixtures/media/player.html', aspect: 16 / 9 }] }
        const { alice, bob, go } = await heldJoin(`${NOTE}\n\nhttps://player.test/watch/abc\n`, { embeds } as never)
        await waitFor(() => !!bob.editor.view.dom.querySelector('.ezco-mde-player-remove svg'), 8000, 5)
        expect((bob.editor.storage as any).persistence.switching).toBeGreaterThan(0)
        const icon = bob.editor.view.dom.querySelector('.ezco-mde-player-remove svg') as Element
        await userEvent.hover(bob.editor.view.dom.querySelector('.ezco-mde-player') as HTMLElement)
        await userEvent.click(icon as HTMLElement, { force: true })
        go()
        await until([alice, bob], () => markdown(alice).includes('[https://player.test/watch/abc]{.nopreview}') && markdown(bob).includes('[https://player.test/watch/abc]{.nopreview}'), 8000).catch(() => {
            throw new Error(JSON.stringify({ alice: markdown(alice).slice(-60), bob: markdown(bob).slice(-60) }))
        })
    }, 30_000)

    it('keeps a click in a link made while the start is held, though the live document differs from the file', async () => {
        const { alice, bob, go } = await heldJoin(`${NOTE}\n\nSee [the site](https://example.com/site) here.\n`)
        await waitFor(() => !!bob.editor.view.dom.querySelector('a[href="https://example.com/site"]'), 8000, 5)
        const link = bob.editor.view.dom.querySelector('a[href="https://example.com/site"]') as HTMLElement
        const box = link.getBoundingClientRect()
        const host = bob.container.getBoundingClientRect()
        await userEvent.click(bob.container, { position: { x: box.left - host.left + box.width / 2, y: box.top - host.top + box.height / 2 } })
        go()
        await until([alice, bob], () => !!liveOf(bob.editor)!.session?.ready, 8000)
        await frames(4)
        const { from } = bob.editor.state.selection
        expect(bob.editor.state.doc.resolve(from).marks().some((mark) => mark.type.name === 'link')).toBe(true)
    }, 30_000)

    it('maps a caret over a reading-in that differs only in attributes and a trailing paragraph', async () => {
        const alice = await person('alice', { 'notes/plan.md': `${NOTE}\n\nSee [the site](https://example.com/site) here.\n` })
        const before = alice.editor.state.doc
        let inLink = -1
        before.descendants((node, pos) => {
            if (inLink < 0 && node.marks.some((mark) => mark.type.name === 'link')) inLink = pos + 2
        })
        // The live document as a joiner's first sight of it may be: the
        // link's `form` not the file's, an empty paragraph at the end.
        const { schema } = alice.editor
        const tr = alice.editor.state.tr
        const link = before.resolve(inLink).marks().find((mark) => mark.type.name === 'link')!
        const $at = before.resolve(inLink)
        const textStart = $at.pos - $at.textOffset
        tr.removeMark(textStart, textStart + $at.parent.child($at.index()).nodeSize, schema.marks.link)
        tr.addMark(textStart, textStart + $at.parent.child($at.index()).nodeSize, schema.marks.link.create({ ...link.attrs, form: null }))
        tr.insert(tr.doc.content.size, schema.nodes.paragraph.create())
        const kept = keptPosition(before, tr.doc)
        expect(kept(inLink)).toBe(inLink)
        expect(kept(1)).toBe(1)
        // Inside text that differs: not kept; after it, moved by it.
        const changed = alice.editor.state.tr.insertText('ZZZ', inLink, inLink + 2).doc
        expect(keptPosition(before, changed)(inLink + 1)).toBe(null)
        expect(keptPosition(before, changed)(before.content.size)).toBe(before.content.size + 1)
    })

    it('Clear vault with a share open ends the share: live stopped, the share forgotten, the field empty, and it says so', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', { toolbar: { vault: {} } })
        const forgotten: unknown[] = []
        const share = shareOf(alice.editor)!
        // The host's options object itself (the share reads it as made).
        share.options!.remember = (opened) => void forgotten.push(opened)
        const link = await share.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await liveOf(bob.editor)!.start()
        await until([alice, bob], () => !!liveOf(bob.editor)!.session?.ready && (liveOf(alice.editor)!.session?.livePeers().length ?? 0) > 0, 8000).catch(() => {
            throw new Error('not live on both sides')
        })
        // The commands key (⌥⌘P where the browser keeps ⇧⌘P), Clear vault,
        // Enter, Enter.
        await userEvent.click(alice.container.querySelector('.ezco-mde-body h1') as HTMLElement)
        await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
        await waitFor(() => document.activeElement === field(alice.container), 2000)
        await userEvent.keyboard('Clear vault')
        const labels = () => [...alice.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === 'Clear vault', 3000).catch(() => {
            throw new Error(`rows: ${JSON.stringify(labels())}`)
        })
        await userEvent.keyboard('{Enter}')
        await waitFor(() => field(alice.container).placeholder.startsWith('Clear vault?'), 3000)
        await userEvent.keyboard('{Enter}')
        const status = () => alice.container.querySelector('.cm-search-status')?.textContent ?? ''
        // Said by the toolbar shown now: live mode's end drew it again, and
        // the line once went to the one taken down.
        await waitFor(() => status().startsWith('Cleared the vault:'), 8000).catch(() => {
            throw new Error(JSON.stringify({ status: status(), field: field(alice.container).value, live: liveOf(alice.editor)!.live, share: !!shareOf(alice.editor)!.state }))
        })
        expect(liveOf(alice.editor)!.session).toBeNull()
        expect(shareOf(alice.editor)!.state).toBeNull()
        expect(forgotten.at(-1)).toBeNull()
        expect(field(alice.container).value).toBe('')
        expect(text(alice).trim()).toBe('')
    }, 30_000)

    /** The commands key, `name`, Enter (Enter again when it asks first). */
    async function commandIn(p: { container: HTMLElement }, name: string, confirm = false) {
        await userEvent.click((p.container.querySelector('.ezco-mde-body h1, .ezco-mde-body p') ?? p.container.querySelector('.ProseMirror')) as HTMLElement)
        await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
        await waitFor(() => document.activeElement === field(p.container), 2000)
        await userEvent.keyboard(name)
        const labels = () => [...p.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim())
        await waitFor(() => labels()[0] === name, 3000).catch(() => {
            throw new Error(`rows: ${JSON.stringify(labels())}`)
        })
        await userEvent.keyboard('{Enter}')
        if (confirm) {
            await waitFor(() => field(p.container).placeholder.startsWith(`${name}?`), 3000)
            await userEvent.keyboard('{Enter}')
        }
    }

    it('"Leave share" takes a joiner back to its own note, the share closed and forgotten', async () => {
        await initLive()
        const { alice, link } = await shared('edit')
        await liveOf(alice.editor)!.start()
        const bob = await person('bob', { 'notes/plan.md': '# Plan of my own\n\nMine.\n' })
        const kept: unknown[] = []
        shareOf(bob.editor)!.options!.remember = (opened) => void kept.push(opened)
        const own = (bob.editor.storage as any).persistence.options.fs
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(bob.editor)!.start()
        expect(shareOf(bob.editor)!.joinedFrom()?.fs).toBe(own)
        await commandIn(bob, 'Leave share')
        await waitFor(() => !shareOf(bob.editor)!.state && text(bob).includes('Mine.'), 5000)
        expect(liveOf(bob.editor)!.session).toBeNull()
        expect(kept.at(-1)).toBeNull()
        expect((bob.editor.storage as any).persistence.options.fs).toBe(own)
        expect(shareOf(bob.editor)!.joinedFrom()).toBeNull()
        // Not offered on the sharer's side, nor once left.
        expect(shareOf(alice.editor)!.joinedFrom()).toBeNull()
    }, 30_000)

    it('Clear vault on a joiner leaves the share and clears its own vault, never the share’s copy', async () => {
        await initLive()
        const { alice, link } = await shared('edit')
        const bob = await person('bob', { 'notes/plan.md': '# Plan of my own\n\nMine.\n' }, 'notes/plan.md', { toolbar: { vault: {} } })
        const own = (bob.editor.storage as any).persistence.options.fs
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        const shareStore = shareOf(bob.editor)!.state!.share.store
        await commandIn(bob, 'Clear vault', true)
        const status = () => bob.container.querySelector('.cm-search-status')?.textContent ?? ''
        await waitFor(() => status().startsWith('Cleared the vault:'), 8000).catch(() => {
            throw new Error(JSON.stringify({ status: status() }))
        })
        expect(await bob.vault.fs.exists('notes/plan.md')).toBe(false)
        expect(await shareStore.exists('notes/plan.md')).toBe(true)
        expect(shareOf(bob.editor)!.state).toBeNull()
        expect((bob.editor.storage as any).persistence.options.fs).toBe(own)
        expect(await alice.vault.fs.exists('notes/plan.md')).toBe(true)
    }, 30_000)

    it('opens no note the joined share does not hold, by a link or by name; says why', async () => {
        await initLive()
        const { link } = await shared('edit', NOTE, { 'README.md': '# Readme\n\nNot shared.\n' })
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        const persistence = (bob.editor.storage as any).persistence
        await expect(persistence.loadFile('README.md', { create: true })).rejects.toThrow('README.md is not shared with you')
        expect(persistence.options.filepath).toBe('notes/plan.md')
        expect(await shareOf(bob.editor)!.state!.share.store.exists('README.md')).toBe(false)
        // A wikilink typed and followed: said in the field, the note stays.
        await (bob.editor.storage as any).wikilink.follow('README', null)
        await waitFor(() => (bob.container.querySelector('.cm-search-status')?.textContent ?? '').includes('README.md is not shared with you'), 3000)
        expect(persistence.options.filepath).toBe('notes/plan.md')
    }, 30_000)

    it('carries a kept press to the task pressed through the changes that arrive, and drops it when twins make it unknowable', async () => {
        const alice = await person('alice', { 'notes/plan.md': `${NOTE}\n\n- [ ] Twin\n- [ ] Twin\n` })
        const { state } = alice.editor
        const items: number[] = []
        state.doc.descendants((node, pos) => {
            if (node.type.name === 'taskItem' && node.textContent === 'Twin') items.push(pos)
            return true
        })
        expect(items).toHaveLength(2)
        const press = (): HeldPress => ({ target: document.body, selector: 'input', inBlock: 0, dx: 0, dy: 0, pos: items[1], type: 'taskItem', text: 'Twin' })
        const twinNode = state.doc.nodeAt(items[0])!
        // A twin inserted above (a change with a mapping): carried to the
        // task pressed, now the third.
        const inserted = state.tr.insert(items[0], twinNode)
        const carried = press()
        mapHeldPress(carried, inserted)
        expect(carried.pos).toBe(items[1] + twinNode.nodeSize)
        expect(inserted.doc.nodeAt(carried.pos!)?.textContent).toBe('Twin')
        // The pressed task itself deleted: dropped.
        const deleted = state.tr.delete(items[1], items[1] + twinNode.nodeSize)
        const gone = press()
        mapHeldPress(gone, deleted)
        expect(gone.pos).toBeNull()
        // The whole note read in with a twin more: which one was pressed
        // cannot be told; dropped rather than guessed.
        const readIn = state.tr.replaceWith(0, state.doc.content.size, inserted.doc.content)
        const unknowable = press()
        mapHeldPress(unknowable, readIn)
        expect(unknowable.pos).toBeNull()
        // Read in the same (no twin more): carried.
        const same = state.tr.replaceWith(0, state.doc.content.size, state.doc.content)
        const kept = press()
        mapHeldPress(kept, same)
        expect(kept.pos).toBe(items[1])
        // Its own text typed in (a change, then a note read in with it):
        // still the task pressed.
        const typedEnd = items[1] + twinNode.nodeSize - 2
        const typed = state.tr.insertText(' and more', typedEnd)
        const edited = press()
        mapHeldPress(edited, typed)
        expect(edited.pos).toBe(items[1])
        const readTyped = state.tr.replaceWith(0, state.doc.content.size, typed.doc.content)
        const editedReadIn = press()
        mapHeldPress(editedReadIn, readTyped)
        expect(editedReadIn.pos).toBe(items[1])
        // Deleted, in a note read in whole: not the next block in its place.
        const readDeleted = state.tr.replaceWith(0, state.doc.content.size, deleted.doc.content)
        const goneReadIn = press()
        mapHeldPress(goneReadIn, readDeleted)
        expect(goneReadIn.pos).toBeNull()
    })

    it('keeps the caret in a task the other side ticks', async () => {
        await initLive()
        const { alice, link } = await shared('edit', `${NOTE}\n\n- [ ] Ship it\n`)
        await liveOf(alice.editor)!.start()
        const bob = await join('bob', link)
        await liveOf(bob.editor)!.start()
        await until([alice, bob], () => !!liveOf(bob.editor)!.session?.ready, 8000)
        const taskAt = (p: typeof alice) => {
            let at = -1
            p.editor.state.doc.descendants((node, pos) => {
                if (node.type.name === 'taskItem' && node.textContent === 'Ship it') at = pos
                return true
            })
            return at
        }
        // Alice's caret at the end of the task's text.
        const end = taskAt(alice) + alice.editor.state.doc.nodeAt(taskAt(alice))!.nodeSize - 2
        alice.editor.commands.setTextSelection(end)
        // Bob ticks it.
        const pos = taskAt(bob)
        bob.editor.view.dispatch(bob.editor.state.tr.setNodeMarkup(pos, undefined, { ...bob.editor.state.doc.nodeAt(pos)!.attrs, checked: true }))
        await until([alice, bob], () => /\[x\] Ship it/.test(markdown(alice)), 8000)
        const { $head } = alice.editor.state.selection
        expect($head.parent.textContent).toBe('Ship it')
        expect($head.parentOffset).toBe('Ship it'.length)
    }, 30_000)
})

