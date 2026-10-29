import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { shareLink } from '@joinezco/vault'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { authorOf, liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'
import { redrawSuggestions, suggestionGroupingRuns } from './workspace'
import { liveState, statusText, syncText } from './status'

/**
 * Suggestions as a commenter makes them: typing, pausing, typing on,
 * taking some of it back. What a contributor sees is one suggestion per
 * stretch of the commenter's work, its text what she left, and Accept
 * brings in that text, still hers.
 */

const { shared, join, until, text } = harnessFor()

/** Alice (edit), Bob (edit) and Carol (comment), all live. */
async function threeLive(): Promise<{ alice: Person; bob: Person; carol: Person }> {
    await initLive()
    const { alice, link } = await shared('edit')
    const commentLink = await shareLink(shareOf(alice.editor)!.state!.share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' })
    const bob = await join('bob', link)
    const carol = await join('carol', commentLink)
    for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
    await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
    return { alice, bob, carol }
}

/** Carol types `keys` at the caret, then pauses (her edit becomes a change). */
async function carolTypes(carol: Person, keys: string): Promise<void> {
    await userEvent.keyboard(keys)
    await frames()
    await liveOf(carol.editor)!.session!.flush()
    await liveOf(carol.editor)!.session!.settled()
}

const bars = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-bar')]
const inserted = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-ins')].map((el) => el.textContent)

describe('A commenter’s successive edits to one place', () => {
    it('are one suggestion, showing what she left, accepted as hers', async () => {
        const { alice, bob, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        // Three edits, each its own change: typed, more typed, some taken back.
        await carolTypes(carol, ' Maybe')
        await carolTypes(carol, ' on Tuesday')
        await carolTypes(carol, '{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}Friday.')
        expect(text(carol)).toContain('Second paragraph. Maybe on Friday.')
        // Three or more changes of hers, held on Alice's side.
        await until([alice, bob, carol], () => liveOf(alice.editor)!.session!.suggestions().length >= 3)
        // One suggestion: one bar, one insertion, the text she left.
        await waitFor(() => bars(alice).length === 1 && inserted(alice).join('') === ' Maybe on Friday.', 3000).catch(() => {
            throw new Error(JSON.stringify({ bars: bars(alice).length, inserted: inserted(alice), held: liveOf(alice.editor)!.session!.suggestions().length }))
        })
        expect(alice.editor.view.dom.querySelectorAll('.ezco-mde-suggestion-del').length).toBe(0)
        // Bob sees the same.
        await waitFor(() => bars(bob).length === 1 && inserted(bob).join('') === ' Maybe on Friday.', 3000)
        // Accept: the final text, Carol's.
        const accept = [...bars(alice)[0].querySelectorAll('button')].find((b) => b.textContent === 'Accept')!
        await userEvent.click(accept)
        await until([alice, bob, carol], () => text(alice).includes('Second paragraph. Maybe on Friday.') && text(bob).includes('Second paragraph. Maybe on Friday.'))
        expect(text(alice)).not.toContain('Tuesday')
        for (const p of [alice, bob]) {
            expect(liveOf(p.editor)!.session!.authorAt(after(p.editor, 'Maybe on Fri'))?.author).toBe(authorOf(carol.device.id))
        }
        await until([alice, bob], () => bars(alice).length === 0 && bars(bob).length === 0).catch(() => {
            throw new Error(JSON.stringify({ alice: bars(alice).map((b) => b.textContent), bob: bars(bob).map((b) => b.textContent), held: liveOf(bob.editor)!.session!.suggestions().map((s) => [s.hash.slice(0, 6), s.dropped]) }))
        })
        await until([carol], () => !carol.editor.view.dom.querySelector('.ezco-mde-suggestion-pending'))
    })

    it('a deletion of her own suggested text takes it out of the suggestion, struck nowhere', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.'))
        await frames()
        await carolTypes(carol, ' Gone soon')
        await carolTypes(carol, '{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}')
        expect(text(carol)).toContain('First paragraph. Gone\n')
        await until([alice, carol], () => liveOf(alice.editor)!.session!.suggestions().length >= 2)
        await waitFor(() => bars(alice).length === 1 && inserted(alice).join('') === ' Gone', 3000).catch(() => {
            throw new Error(JSON.stringify({ bars: bars(alice).length, inserted: inserted(alice), struck: [...alice.editor.view.dom.querySelectorAll('.ezco-mde-suggestion-del')].map((el) => el.textContent) }))
        })
        expect(alice.editor.view.dom.querySelectorAll('.ezco-mde-suggestion-del').length).toBe(0)
        // All of it taken back: no suggestion shown at all.
        await carolTypes(carol, '{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}')
        expect(text(carol)).toContain('First paragraph.\n')
        await until([alice, carol], () => liveOf(alice.editor)!.session!.suggestions().length >= 3)
        await waitFor(() => bars(alice).length === 0 && inserted(alice).length === 0, 3000)
    })

    it('in two places are two suggestions; Accept on the later brings the earlier, which it was made on', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.'))
        await frames()
        await carolTypes(carol, ' One.')
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' Two.')
        await until([alice, carol], () => bars(alice).length === 2)
        expect(inserted(alice)).toEqual([' One.', ' Two.'])
        const [, second] = bars(alice)
        const accept = [...second.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Accept'))!
        expect(accept.textContent).toBe('Accept and 1 more')
        expect(accept.title).toContain('With the suggestion')
        await userEvent.click(accept)
        await until([alice, carol], () => text(alice).includes('First paragraph. One.') && text(alice).includes('Second paragraph. Two.'))
        await until([alice], () => bars(alice).length === 0)
    })
})

describe('Two suggesters over one stretch', () => {
    it('each bar names its text, and pointing at a bar outlines that text alone', async () => {
        const { alice, carol } = await threeLive()
        const dave = await join('dave', await shareLink(shareOf(alice.editor)!.state!.share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' }))
        await liveOf(dave.editor)!.start()
        await waitFor(() => liveOf(dave.editor)!.session!.ready, 6000)
        for (const [p, words] of [[carol, ' From Carol.'], [dave, ' From Dave.']] as const) {
            p.editor.commands.focus()
            p.editor.commands.setTextSelection(after(p.editor, 'Second paragraph.'))
            await frames()
            await carolTypes(p, words)
        }
        const said = () => bars(alice).map((b) => b.textContent ?? '').join('|')
        await until([alice, carol, dave], () => bars(alice).length === 2 && said().includes('From Carol.') && said().includes('From Dave.'))
        const labels = bars(alice).map((b) => b.querySelector('.ezco-mde-suggestion-who')!.textContent)
        expect(labels.some((l) => l!.includes('“From Carol.”')), JSON.stringify({ labels, carol: text(carol).split('\n').pop(), dave: text(dave).split('\n').pop() })).toBe(true)
        expect(labels.some((l) => l!.includes('“From Dave.”')), JSON.stringify({ labels, dave: text(dave).split('\n').pop() })).toBe(true)
        const carols = bars(alice).find((b) => b.textContent!.includes('From Carol.'))!
        await userEvent.hover(carols)
        await waitFor(() => alice.editor.view.dom.querySelectorAll('.is-pointed').length > 0, 2000)
        const pointed = [...alice.editor.view.dom.querySelectorAll('.is-pointed')].map((el) => el.textContent)
        expect(pointed).toEqual([' From Carol.'])
        expect(getComputedStyle(alice.editor.view.dom.querySelector('.is-pointed')!).outlineStyle).toBe('solid')
    })
})

describe('Rejecting a suggestion', () => {
    it('reaches the suggester: her text leaves her note, a notice says who; the others lose the bar', async () => {
        const { alice, bob, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.'))
        await frames()
        await carolTypes(carol, ' Not this.')
        await until([alice, bob, carol], () => bars(alice).length === 1 && bars(bob).length === 1)
        const reject = [...bars(alice)[0].querySelectorAll('button')].find((b) => b.textContent === 'Reject')!
        await userEvent.click(reject)
        // Carol's note loses the text within the sync, and shows the notice.
        await until([alice, bob, carol], () => !text(carol).includes('Not this.'))
        expect(text(carol)).toContain('First paragraph.\n')
        await waitFor(() => !!carol.editor.view.dom.querySelector('.ezco-mde-suggestion-rejected'), 2000)
        const notice = carol.editor.view.dom.querySelector('.ezco-mde-suggestion-rejected') as HTMLElement
        expect(notice.querySelector('.ezco-mde-suggestion-rejected-text')!.textContent).toBe(' Not this.')
        expect(getComputedStyle(notice.querySelector('.ezco-mde-suggestion-rejected-text')!).textDecorationLine).toBe('line-through')
        expect(notice.textContent).toContain(`Rejected by ${liveOf(carol.editor)!.nameOf(alice.device.id)}`)
        // Not pending any more.
        expect(carol.editor.view.dom.querySelector('.ezco-mde-suggestion-pending')).toBeNull()
        // Bob's view loses the bar; the suggestion is dropped there too.
        await until([bob], () => bars(bob).length === 0)
        expect(liveOf(bob.editor)!.session!.suggestions().every((s) => s.dropped)).toBe(true)
        expect(bars(alice)).toEqual([])
        // Her × puts the notice away.
        await userEvent.click(notice.querySelector('button')!)
        await waitFor(() => !carol.editor.view.dom.querySelector('.ezco-mde-suggestion-rejected'), 2000)
        // She goes on suggesting: a new suggestion reaches Alice.
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' But this.')
        await until([alice, carol], () => bars(alice).length === 1 && inserted(alice).join('') === ' But this.')
        expect(text(alice)).not.toContain('Not this.')
    })

    it('survives a reconnection: a replica joining after hears it from the history', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.'))
        await frames()
        await carolTypes(carol, ' Not this.')
        await until([alice, carol], () => bars(alice).length === 1)
        // Alice leaves and comes back (her sidecar): the rejection made
        // before she left is still the rejection.
        const reject = [...bars(alice)[0].querySelectorAll('button')].find((b) => b.textContent === 'Reject')!
        await userEvent.click(reject)
        await until([alice, carol], () => !text(carol).includes('Not this.'))
        await liveOf(alice.editor)!.stop()
        await liveOf(alice.editor)!.start()
        await until([alice, carol], () => liveOf(alice.editor)!.session!.suggestions().length >= 1)
        await frames(3)
        expect(bars(alice)).toEqual([])
        expect(text(alice)).not.toContain('Not this.')
    })
})

describe('A commenter’s “rejection”', () => {
    it('rejects nothing, even once a contributor accepts a later suggestion of hers', async () => {
        const { alice, bob, carol } = await threeLive()
        const dave = await join('dave', await shareLink(shareOf(alice.editor)!.state!.share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' }))
        await liveOf(dave.editor)!.start()
        await waitFor(() => liveOf(dave.editor)!.session!.ready, 6000)
        // Dave suggests.
        dave.editor.commands.focus()
        dave.editor.commands.setTextSelection(after(dave.editor, 'First paragraph.'))
        await frames()
        await carolTypes(dave, ' From Dave.')
        await until([alice, bob, carol, dave], () => bars(alice).some((b) => b.textContent!.includes('Suggested by')) && liveOf(carol.editor)!.session!.suggestions().length > 0)
        // Carol "rejects" Dave's changes: a change of hers naming them (her
        // editor offers no Reject; a client of her own could make one).
        const daves = liveOf(carol.editor)!.session!.suggestions().filter((s) => s.author === authorOf(dave.device.id)).map((s) => s.hash)
        expect(daves.length).toBeGreaterThan(0)
        liveOf(carol.editor)!.session!.rejectSuggestions(daves)
        // Then suggests elsewhere, on top of it; Alice accepts that.
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' From Carol.')
        await until([alice, bob, carol, dave], () => bars(alice).some((b) => b.textContent!.includes('From Carol.') || inserted(alice).includes(' From Carol.')))
        const carols = bars(alice).find((b) => b.dataset.suggestion && liveOf(alice.editor)!.session!.suggestions().find((s) => s.hash === b.dataset.suggestion)?.author === authorOf(carol.device.id))!
        await userEvent.click([...carols.querySelectorAll('button')].find((b) => b.textContent === 'Accept')!)
        await until([alice, bob, carol, dave], () => text(alice).includes('From Carol.') && text(bob).includes('From Carol.'))
        await frames(3)
        // Dave's suggestion stands on Alice and Bob, and in Dave's note.
        for (const p of [alice, bob]) {
            expect(liveOf(p.editor)!.session!.suggestions().filter((s) => daves.includes(s.hash)).every((s) => !s.dropped)).toBe(true)
            expect(inserted(p)).toContain(' From Dave.')
        }
        expect(text(dave)).toContain('First paragraph. From Dave.')
        expect(dave.editor.view.dom.querySelector('.ezco-mde-suggestion-rejected')).toBeNull()
    })
})

describe('Suggestion groups', () => {
    it('are worked out once per draw, however many held changes and readers', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        for (const word of [' one', ' two', ' three', ' four', ' five', ' six']) await carolTypes(carol, word)
        const session = liveOf(alice.editor)!.session!
        await until([alice, carol], () => session.suggestions().length >= 6 && inserted(alice).join('').includes('six'))
        await frames(3)
        // A draw: the status's words and dot, and the decorations.
        session.revision++
        const before = suggestionGroupingRuns(session)
        liveState(alice.editor)
        statusText(alice.editor)
        syncText(alice.editor)
        redrawSuggestions(alice.editor.view)
        expect(suggestionGroupingRuns(session) - before).toBe(1)
        // Nothing moved: no work at all.
        statusText(alice.editor)
        expect(suggestionGroupingRuns(session) - before).toBe(1)
    })
})

describe('A bar whose button takes or drops more than its own text', () => {
    it('says “and N more”, and outlines every stretch affected, for Accept as for Reject', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.'))
        await frames()
        await carolTypes(carol, ' One.')
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' Two.')
        await until([alice, carol], () => bars(alice).length === 2)
        const [first, second] = bars(alice)
        const buttons = (bar: HTMLElement) => [...bar.querySelectorAll<HTMLButtonElement>('button')]
        expect(buttons(first).map((b) => b.textContent)).toEqual(['Accept', 'Reject and 1 more'])
        expect(buttons(second).map((b) => b.textContent)).toEqual(['Accept and 1 more', 'Reject'])
        const pointed = () => [...alice.editor.view.dom.querySelectorAll('.is-pointed')].map((el) => el.textContent)
        // Pointing: the first's Reject drops both; its Accept takes its own.
        await userEvent.hover(buttons(first)[1])
        await waitFor(() => pointed().length === 2, 1000)
        expect(pointed()).toEqual([' One.', ' Two.'])
        await userEvent.hover(buttons(first)[0])
        await waitFor(() => pointed().length === 1, 1000)
        expect(pointed()).toEqual([' One.'])
        // The second's Accept takes both; its Reject its own.
        await userEvent.hover(buttons(second)[0])
        await waitFor(() => pointed().length === 2, 1000)
        await userEvent.hover(buttons(second)[1])
        await waitFor(() => pointed().length === 1, 1000)
        expect(pointed()).toEqual([' Two.'])
        // By the keyboard: ↓ to the first bar's Accept, → to Reject.
        await userEvent.unhover(buttons(second)[1])
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'First paragraph.'))
        await frames()
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => document.activeElement === buttons(first)[0], 1000)
        expect(pointed()).toEqual([' One.'])
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => pointed().length === 2, 1000)
        // Reject drops both.
        await userEvent.keyboard('{Enter}')
        await until([alice, carol], () => bars(alice).length === 0)
        await until([carol], () => !text(carol).includes('One.') && !text(carol).includes('Two.'))
    })
})

describe('An acceptance racing a rejection', () => {
    it('wins, and the suggester sees her text standing, no “Rejected by” notice', async () => {
        const { alice, bob, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.'))
        await frames()
        await carolTypes(carol, ' Contested.')
        // Every change of hers held on both (the whole text in each bar).
        await until([alice, bob, carol], () => [alice, bob].every((p) => bars(p).length === 1 && inserted(p).join('') === ' Contested.'))
        const button = (p: Person, label: string) => [...bars(p)[0].querySelectorAll('button')].find((b) => b.textContent === label)!
        const hashes = liveOf(bob.editor)!.session!.suggestions().map((s) => s.hash)
        // Alice rejects: Carol hears it, her text leaves, the notice shows.
        await userEvent.click(button(alice, 'Reject'))
        await until([alice, bob, carol], () => !!carol.editor.view.dom.querySelector('.ezco-mde-suggestion-rejected') && !text(carol).includes('Contested.'))
        // Bob's acceptance, made before he heard of the rejection (the
        // race), reaches everyone after it: it wins.
        for (const hash of hashes) liveOf(bob.editor)!.session!.acceptSuggestion(hash)
        await until([alice, bob, carol], () => [alice, bob, carol].every((p) => text(p).includes('First paragraph. Contested.')), 8000).catch(() => {
            throw new Error(JSON.stringify([alice, bob, carol].map((p) => text(p).split('\n').find((l) => l.startsWith('First')))))
        })
        await frames(3)
        expect(carol.editor.view.dom.querySelector('.ezco-mde-suggestion-rejected')).toBeNull()
        expect(liveOf(carol.editor)!.session!.rejections()).toEqual([])
        for (const p of [alice, bob]) expect(bars(p)).toEqual([])
    })
})
