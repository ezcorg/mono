import { describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { frames, pasteIntoField, waitFor } from '../../../test/utils'
import { harnessFor } from '../../../test/live/people'
import { reservingBrowser } from '../keys'
import { liveOf } from './live'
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

const { NOTE, person, text, until, quiet } = harnessFor()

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
})
