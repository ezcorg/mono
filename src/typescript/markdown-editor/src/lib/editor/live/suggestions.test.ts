// SPDX-License-Identifier: AGPL-3.0-only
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

/** A suggestion's controls (✓ and ×), and the two buttons in them. */
const bars = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-controls')]
const acceptOf = (bar: HTMLElement) => bar.querySelector<HTMLButtonElement>('.is-accept')!
const rejectOf = (bar: HTMLElement) => bar.querySelector<HTMLButtonElement>('.is-reject')!
/** The suggestion pieces drawn outlined now (pointed at): by their
 *  computed style, as the outline comes from a sheet. */
const outlined = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-ins, .ezco-mde-suggestion-del')].filter((el) => getComputedStyle(el).outlineStyle === 'solid')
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
        const accept = acceptOf(bars(alice)[0])
        expect(accept.title).toBe(`Accept suggestion by ${liveOf(alice.editor)!.nameOf(carol.device.id)}`)
        expect(rejectOf(bars(alice)[0]).title).toBe('Reject')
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
        const accept = acceptOf(second)
        // The other stretch it takes, quoted.
        expect(accept.title).toContain('’s “One.” it was made on')
        await userEvent.click(accept)
        await until([alice, carol], () => text(alice).includes('First paragraph. One.') && text(alice).includes('Second paragraph. Two.'))
        await until([alice], () => bars(alice).length === 0)
    })
})

describe('Two suggesters over one stretch', () => {
    it('each one’s controls name its text, and pointing at them outlines that text alone', async () => {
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
        const said = () => bars(alice).map((b) => acceptOf(b).title).join('|')
        await until([alice, carol, dave], () => bars(alice).length === 2 && said().includes('From Carol.') && said().includes('From Dave.'))
        const labels = bars(alice).map((b) => acceptOf(b).title)
        expect(labels.some((l) => l!.includes('“From Carol.”')), JSON.stringify({ labels, carol: text(carol).split('\n').pop(), dave: text(dave).split('\n').pop() })).toBe(true)
        expect(labels.some((l) => l!.includes('“From Dave.”')), JSON.stringify({ labels, dave: text(dave).split('\n').pop() })).toBe(true)
        const carols = bars(alice).find((b) => acceptOf(b).title.includes('From Carol.'))!
        await userEvent.hover(carols)
        await waitFor(() => outlined(alice).length > 0, 2000)
        const pointed = outlined(alice).map((el) => el.textContent)
        expect(pointed).toEqual([' From Carol.'])
        expect(getComputedStyle(outlined(alice)[0]).outlineStyle).toBe('solid')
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
        const reject = rejectOf(bars(alice)[0])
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
        // A press on her struck words puts her caret where they stood (the
        // second acceptance pass: in Firefox her next keys went nowhere).
        carol.editor.commands.setTextSelection(1)
        const struck = notice.querySelector('.ezco-mde-suggestion-rejected-text')!.getBoundingClientRect()
        const box = carol.container.getBoundingClientRect()
        await userEvent.click(carol.container, { position: { x: struck.left - box.left + 4, y: struck.top - box.top + struck.height / 2 } })
        await frames(2)
        expect(carol.editor.state.selection.head).toBe(after(carol.editor, 'First paragraph.'))
        // End from the line's start does too (Firefox's stopped short of the
        // struck words and did not move).
        carol.editor.commands.setTextSelection(after(carol.editor, 'First paragraph.') - 'First paragraph.'.length)
        await frames()
        await userEvent.keyboard('{End}')
        await frames(2)
        expect(carol.editor.state.selection.head).toBe(after(carol.editor, 'First paragraph.'))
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
        const reject = rejectOf(bars(alice)[0])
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
        await until([alice, bob, carol, dave], () => bars(alice).some((b) => acceptOf(b).title.includes('Accept suggestion by')) && liveOf(carol.editor)!.session!.suggestions().length > 0)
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
        await until([alice, bob, carol, dave], () => inserted(alice).includes(' From Carol.'))
        const carols = bars(alice).find((b) => b.dataset.suggestion && liveOf(alice.editor)!.session!.suggestions().find((s) => s.hash === b.dataset.suggestion)?.author === authorOf(carol.device.id))!
        await userEvent.click(acceptOf(carols))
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

describe('Controls whose button takes or drops more than its own text', () => {
    it('quote the other stretch in the title, and outlines every stretch affected, for Accept as for Reject', async () => {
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
        const buttons = (bar: HTMLElement) => [acceptOf(bar), rejectOf(bar)]
        const name = liveOf(alice.editor)!.nameOf(carol.device.id)
        // “and 1 more” is in the titles now: the buttons are glyphs.
        expect(buttons(first).map((b) => b.title)).toEqual([`Accept suggestion by ${name}`, `Reject, with ${name}’s “Two.” made on it`])
        expect(buttons(second).map((b) => b.title)).toEqual([`Accept suggestion by ${name}, with ${name}’s “One.” it was made on`, 'Reject'])
        const pointed = () => outlined(alice).map((el) => el.textContent)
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
        const button = (p: Person, label: 'Accept' | 'Reject') => (label === 'Accept' ? acceptOf : rejectOf)(bars(p)[0])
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

describe('A press on controls drawn before the suggester’s last words arrived', () => {
    it('accepts the suggestion as it is at the press, all of it', async () => {
        const { alice, bob, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' First words')
        await until([alice, carol], () => bars(alice).length === 1 && inserted(alice).join('') === ' First words')
        // The controls the host sees now; then the rest of her sentence lands.
        const drawn = acceptOf(bars(alice)[0])
        await carolTypes(carol, ' and the rest.')
        await until([alice, carol], () => inserted(alice).join('') === ' First words and the rest.')
        // The press reaches the controls drawn first (a click delivered to
        // them just as the note was drawn again): the whole sentence goes in.
        drawn.click()
        await until([alice, bob, carol], () => text(alice).includes('Second paragraph. First words and the rest.') && bars(alice).length === 0)
        expect(liveOf(alice.editor)!.session!.suggestions().filter((s) => !s.dropped)).toEqual([])
    })
})

describe('A suggester’s words arriving after the rejection', () => {
    it('are dropped with it, not shown as a new suggestion holding the rejected text', async () => {
        const { alice, bob, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' Not this')
        await until([alice, carol], () => bars(alice).length === 1 && inserted(alice).join('') === ' Not this')
        // Alice rejects; in the same moment Carol types on (she has not
        // heard of the rejection yet: it is on its way).
        rejectOf(bars(alice)[0]).click()
        carol.editor.view.dispatch(carol.editor.state.tr.insertText(' either.', after(carol.editor, 'Not this')))
        await liveOf(carol.editor)!.session!.flush()
        await until([alice, bob, carol], () => !text(carol).includes('Not this') && liveOf(alice.editor)!.session!.suggestions().length >= 2)
        await frames(3)
        expect(bars(alice)).toEqual([])
        expect(inserted(alice)).toEqual([])
        expect(text(alice)).not.toContain('Not this')
    })
})

describe('End, then ↓, with a suggestion at the paragraph’s end', () => {
    // The second acceptance pass: in Firefox, End from the paragraph's own
    // last words stopped short of the suggestion drawn at its end, and ↓
    // went on to the next paragraph: ✓ was never reached.
    it('End reaches the paragraph’s end past the suggestion; ↓ reaches ✓', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' plus a suggested tail long enough to wrap onto a line of its own in this note’s column, and then some more words')
        await until([alice, carol], () => bars(alice).length === 1)
        // Into the paragraph's own last word, by a click.
        const p = [...alice.editor.view.dom.querySelectorAll('p')].find((el) => el.textContent!.startsWith('Second paragraph.'))!
        const text = p.firstChild as Text
        const range = document.createRange()
        range.setStart(text, 'Second para'.length)
        range.setEnd(text, 'Second para'.length + 1)
        const r = range.getBoundingClientRect()
        const box = alice.container.getBoundingClientRect()
        await userEvent.click(alice.container, { position: { x: r.left - box.left + 1, y: r.top - box.top + r.height / 2 } })
        await frames(2)
        await userEvent.keyboard('{End}')
        await frames(2)
        expect(alice.editor.state.selection.head).toBe(after(alice.editor, 'Second paragraph.'))
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => (document.activeElement as HTMLElement | null)?.classList.contains('is-accept') === true, 2000)
    })

    // The fast suite (acc3-reload-through-comment, Firefox, 1 run in 2): a
    // click on the suggestion's words at an item's end, End, and the keys
    // went nowhere: End had put the browser's caret inside the drawn words
    // (not editable), where Firefox types nothing. Here End stops short of
    // them and the case passes with or without the fix (`typeBesideWidget`,
    // live.ts); the scenario is the evidence. Kept as the person's path.
    it('keys typed after End there go into the note', async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' Maybe.')
        await until([alice, carol], () => bars(alice).length === 1)
        // A click on the line's end: on the suggestion's drawn words.
        const ins = alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins')!
        const range = document.createRange()
        range.selectNodeContents(ins)
        const r = [...range.getClientRects()].filter((rect) => rect.width > 4).at(-1)!
        const box = alice.container.getBoundingClientRect()
        await userEvent.click(alice.container, { position: { x: r.right - box.left - 2, y: r.top - box.top + r.height / 2 } })
        await frames(2)
        await userEvent.keyboard('{End}')
        await frames(2)
        await userEvent.keyboard(' Mine.')
        await until([alice, carol], () => text(carol).includes('Mine.'))
        expect(text(alice)).toMatch(/Second paragraph\. Mine\./)
    })

    // The critique: the browser's caret inside the drawn words (where Firefox's
    // End can leave it) while the editor's caret is elsewhere on the line
    // (the widget ignores the selection, so the editor never reads it):
    // a word typed there lands whole at the line's end, bold when Ctrl+B
    // came first.
    for (const bold of [false, true]) it(`a word typed with the browser's caret in the drawn words lands whole there${bold ? ', bold after Ctrl+B' : ''}`, async () => {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' Maybe.')
        await until([alice, carol], () => bars(alice).length === 1)
        // Alice's caret at the line's start, read by the editor.
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'Second paragraph.') - 'Second paragraph.'.length)
        await frames(2)
        if (bold) await userEvent.keyboard('{Control>}b{/Control}')
        // ProseMirror takes no selection change for a moment after marks
        // are stored (its cursor wrapper, Chromium): a person's next move
        // comes after it; waited for on the view's own state.
        await waitFor(() => !(alice.editor.view as unknown as { domObserver: { suppressingSelectionUpdates: boolean } }).domObserver.suppressingSelectionUpdates, 2000)
        // The browser's caret put inside the drawn words, as End leaves it.
        const ins = alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins')!
        const walker = document.createTreeWalker(ins, NodeFilter.SHOW_TEXT)
        let node: Node | null = null
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? '').length >= 3) node = n
        document.getSelection()!.collapse(node!, 2)
        await frames(2)
        await userEvent.keyboard('Mine')
        await until([alice, carol], () => text(carol).includes('M'))
        const md = text(alice)
        // Whole, in one place (it once came out `ineSecond paragraph.M`):
        // at the drawn words. With marks stored, Chromium never lets the
        // browser's caret into them: ProseMirror's cursor wrapper puts it
        // back at the editor's caret at once (seen: the selection change
        // reaches the page with the caret already there), so the word lands
        // whole there, bold. Firefox keeps it in the drawn words.
        const atWords = bold ? /Second paragraph\.\*\*Mine\*\*/ : /Second paragraph\.Mine/
        const atCaret = /\*\*Mine\*\*Second paragraph\./
        if (!(atWords.test(md) || (bold && !navigator.userAgent.includes('Firefox') && atCaret.test(md)))) expect({ md: md.slice(-120), stateHead: alice.editor.state.selection.head }).toEqual({})
        expect(md.match(/Mine/g)).toHaveLength(1)
    })

    // The same pass, in Chromium: ↓ straight from the own last words (the
    // suggestion wrapping below them) stopped at the paragraph's end; and
    // a press on the drawn words put the caret into the next paragraph.
    async function wrapped() {
        const { alice, carol } = await threeLive()
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Second paragraph.'))
        await frames()
        await carolTypes(carol, ' plus a suggested tail long enough to wrap onto a line of its own in this note’s column, and then some more words')
        await until([alice, carol], () => bars(alice).length === 1)
        return alice
    }
    const clickAt = async (alice: Awaited<ReturnType<typeof wrapped>>, r: DOMRect) => {
        const box = alice.container.getBoundingClientRect()
        await userEvent.click(alice.container, { position: { x: r.left - box.left + 1, y: r.top - box.top + r.height / 2 } })
        await frames(2)
    }

    it('↓ from the paragraph’s own last words reaches ✓', async () => {
        const alice = await wrapped()
        const p = [...alice.editor.view.dom.querySelectorAll('p')].find((el) => el.textContent!.startsWith('Second paragraph.'))!
        const range = document.createRange()
        range.setStart(p.firstChild as Text, 'Second para'.length)
        range.setEnd(p.firstChild as Text, 'Second para'.length + 1)
        await clickAt(alice, range.getBoundingClientRect())
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => (document.activeElement as HTMLElement | null)?.classList.contains('is-accept') === true, 2000)
    })

    it('a press on the drawn words puts the caret where they would go', async () => {
        const alice = await wrapped()
        const ins = alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins')!
        const range = document.createRange()
        range.selectNodeContents(ins)
        const rects = [...range.getClientRects()].filter((r) => r.width > 20)
        await clickAt(alice, rects[rects.length - 1])
        expect(alice.editor.state.selection.head).toBe(after(alice.editor, 'Second paragraph.'))
    })
})
