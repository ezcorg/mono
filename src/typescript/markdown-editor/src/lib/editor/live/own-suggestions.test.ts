// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { shareLink } from '@joinezco/vault'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'
import { ownRuns, withdrawAll, withdrawSuggestions } from './own-suggestions'

/**
 * A suggester's own pending changes (m5 suggest, item 1): in her note,
 * marked from the first key, the same after a restart of the session (a
 * file switch, a reload), and withdrawn by her: one stretch, several, all.
 */

const { shared, join, until, text } = harnessFor()

/** Alice (edit) and Carol (comment), both live. */
async function twoLive(): Promise<{ alice: Person; carol: Person }> {
    await initLive()
    const { alice } = await shared('edit')
    const commentLink = await shareLink(shareOf(alice.editor)!.state!.share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' })
    const carol = await join('carol', commentLink)
    for (const p of [alice, carol]) await liveOf(p.editor)!.start()
    await waitFor(() => liveOf(carol.editor)!.session!.ready, 6000)
    return { alice, carol }
}

const pendingOf = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-pending')].map((el) => el.textContent).join('|')
const inserted = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-ins')].map((el) => el.textContent?.replace(/\s+$/, '') ?? '')

async function carolTypesAfter(carol: Person, anchor: string, keys: string): Promise<void> {
    carol.editor.commands.focus()
    carol.editor.commands.setTextSelection(after(carol.editor, anchor))
    await frames()
    await userEvent.keyboard(keys)
    await frames()
}

const settle = async (carol: Person) => {
    await liveOf(carol.editor)!.session!.flush()
    await liveOf(carol.editor)!.session!.settled()
}

describe('ownRuns', () => {
    it('finds each stretch of a textblock and blocks added', async () => {
        const { carol } = await twoLive()
        const base = carol.editor.state.doc
        const tr = carol.editor.state.tr.insertText(' X', after(carol.editor, 'First paragraph.'))
        tr.insertText(' Y', tr.mapping.map(after(carol.editor, 'Second paragraph.')))
        const runs = ownRuns(base, tr.doc)
        expect(runs.map((run) => [tr.doc.textBetween(run.from, run.to), run.block])).toEqual([[' X', false], [' Y', false]])
    })
})

describe('A suggester’s own pending changes', () => {
    it('are marked from the first key, and still after the session starts again', async () => {
        const { alice, carol } = await twoLive()
        await carolTypesAfter(carol, 'Second paragraph.', ' M')
        // Before any pause: marked already.
        expect(pendingOf(carol)).toBe(' M')
        await userEvent.keyboard('aybe')
        await settle(carol)
        expect(pendingOf(carol)).toBe(' Maybe')
        await until([alice, carol], () => inserted(alice).join('') === ' Maybe')
        // The session ends and starts again from the sidecar (a file switch).
        await liveOf(carol.editor)!.stop()
        await liveOf(carol.editor)!.start()
        await waitFor(() => liveOf(carol.editor)!.session?.ready === true, 6000)
        await until([alice, carol], () => pendingOf(carol) === ' Maybe').catch(() => {
            throw new Error(JSON.stringify({ text: text(carol), pending: pendingOf(carol), ins: inserted(carol) }))
        })
        expect(text(carol).split('Maybe').length - 1).toBe(1)
        expect(inserted(carol)).toEqual([])
    })

    it('are withdrawn one stretch at a time, or all', async () => {
        const { alice, carol } = await twoLive()
        await carolTypesAfter(carol, 'First paragraph.', ' One')
        await settle(carol)
        await carolTypesAfter(carol, 'Second paragraph.', ' Two')
        await settle(carol)
        await until([alice, carol], () => inserted(alice).join('|') === ' One| Two')
        expect(pendingOf(carol)).toBe(' One| Two')
        // The first.
        expect(withdrawSuggestions(carol.editor, liveOf(carol.editor)!, (_, i) => i === 0)).toBe(true)
        await settle(carol)
        expect(text(carol)).not.toContain('One')
        expect(pendingOf(carol)).toBe(' Two')
        await until([alice, carol], () => inserted(alice).join('|') === ' Two').catch(() => {
            throw new Error(JSON.stringify({ alice: inserted(alice), carol: text(carol) }))
        })
        // All.
        expect(withdrawAll(carol.editor, liveOf(carol.editor)!)).toBe(true)
        await settle(carol)
        expect(pendingOf(carol)).toBe('')
        await until([alice, carol], () => inserted(alice).length === 0)
        expect(text(carol)).toContain('Second paragraph.')
        expect(text(carol)).not.toContain('Two')
    })
})

describe('A forged withdrawal', () => {
    /** Carol's session made to withdraw changes she did not write: its
     *  `pendingOwn` pointed at them (the forge a hostile client could send). */
    const forge = (carol: Person, hashes: string[]) => {
        const session = liveOf(carol.editor)!.session! as unknown as { pendingOwn: () => Set<string>; withdrawOwn: () => boolean }
        session.pendingOwn = () => new Set(hashes)
        return session.withdrawOwn()
    }
    const changesOf = (p: Person) => [...((liveOf(p.editor)!.session! as unknown as { changesByHash: Map<string, { author: string | null }> }).changesByHash)]

    it('naming the owner’s changes is refused: the owner’s words stay, through a restart', async () => {
        const { alice, carol } = await twoLive()
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'First paragraph.'))
        await frames()
        await userEvent.keyboard(' Owned words.')
        await settle(alice)
        await until([alice, carol], () => text(carol).includes('Owned words.'))
        const owners = changesOf(carol).filter(([, v]) => v.author !== carol.device.id && v.author !== null).map(([h]) => h)
        expect(forge(carol, owners)).toBe(true)
        await settle(carol)
        await until([alice, carol], () => liveOf(alice.editor)!.session!.rejected.some((r) => /withdrawal/.test(r.reason)))
        expect(text(alice)).toContain('Owned words.')
        await liveOf(alice.editor)!.stop()
        await liveOf(alice.editor)!.start()
        await waitFor(() => liveOf(alice.editor)!.session?.ready === true, 6000)
        expect(text(alice)).toContain('Owned words.')
    })

    it('naming another suggester’s change leaves that suggestion standing', async () => {
        await initLive()
        const { alice } = await shared('edit')
        const commentLink = await shareLink(shareOf(alice.editor)!.state!.share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' })
        const bob = await join('bob', commentLink)
        const carol = await join('carol', commentLink)
        for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
        await carolTypesAfter(bob, 'Second paragraph.', ' Bob says.')
        await settle(bob)
        await until([alice, bob, carol], () => inserted(alice).join('') === ' Bob says.')
        const bobsOn = () => liveOf(carol.editor)!.session!.suggestions().filter((s) => s.author === liveOf(bob.editor)!.session!.options.signer.id).map((s) => s.hash)
        await until([alice, bob, carol], () => bobsOn().length > 0)
        const bobs = bobsOn()
        expect(bobs.length).toBeGreaterThan(0)
        forge(carol, bobs)
        await settle(carol)
        await until([alice, bob, carol], () => liveOf(alice.editor)!.session!.rejected.some((r) => /withdrawal/.test(r.reason)))
        expect(inserted(alice).join('')).toBe(' Bob says.')
    })
})

describe('Stop editing live with suggestions pending', () => {
    it('takes them out of her note (the history keeps them) and Edit live shows them again', async () => {
        const { alice, carol } = await twoLive()
        await carolTypesAfter(carol, 'Second paragraph.', ' Kept for later')
        await settle(carol)
        await until([alice, carol], () => inserted(alice).join('') === ' Kept for later')
        await liveOf(carol.editor)!.stop()
        await waitFor(() => !text(carol).includes('Kept for later'), 3000)
        await liveOf(carol.editor)!.start()
        await waitFor(() => liveOf(carol.editor)!.session?.ready === true, 6000)
        await until([alice, carol], () => pendingOf(carol) === ' Kept for later')
        expect(text(carol).split('Kept for later').length - 1).toBe(1)
    })
})

