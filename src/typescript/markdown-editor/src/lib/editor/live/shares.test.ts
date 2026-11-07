// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { parseShareLink } from '@joinezco/vault'
import type { Connection } from '@joinezco/storage'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { persistenceOf } from '../extensions/filesystem'
import { liveChannel, liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'
import { settingsOf } from '../settings'

/**
 * Several shares open in one editor (m4): a host shares plan.md with Bob
 * and other.md with Carol and goes between the two; a joiner holds two
 * links. Each share keeps its replication and its live connections; what
 * the editor reads as "the" share is the one the note shown is in; nothing
 * of one share's note reaches the other share's peers, on the wire or on
 * the screen.
 */

const { NOTE, person, join, until, quiet, text, insert } = harnessFor()

const OTHER = ['---', 'id: other-1', '---', '', '# Other', '', 'Words of the other note.'].join('\n')

const ids = (p: Person) => shareOf(p.editor)!.shares().map((state) => state.share.id)
const load = (p: Person, path: string) => persistenceOf(p.editor)!.loadFile(path)
const people = (p: Person) => liveOf(p.editor)!.people()

describe('Several shares in one editor', () => {
    it('keeps a share per note: a second share leaves the first open and replicating, the current one is the note shown’s, a note shared again is one share', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE, 'notes/other.md': OTHER })
        const share = shareOf(alice.editor)!
        const linkA = await share.make({ scope: 'note', rights: 'edit' })
        const a = share.state!.share
        // A note no share covers: the share opened last stands (it may not
        // go live there: "not in the share").
        await load(alice, 'notes/other.md')
        expect(share.state!.share.id).toBe(a.id)
        expect(liveOf(alice.editor)!.mayGoLive()).toBe(false)
        const linkB = await share.make({ scope: 'note', rights: 'edit' })
        const b = share.state!.share
        expect(b.id).not.toBe(a.id)
        expect(ids(alice)).toEqual([a.id, b.id])
        expect(liveOf(alice.editor)!.mayGoLive()).toBe(true)
        // The first share still replicates: Bob joins it after the second
        // was made (the second's start once closed the first's sync).
        const bob = await join('bob', linkA)
        expect(text(bob)).toContain('First paragraph.')
        // Back on plan.md, its share is the current one.
        await load(alice, 'notes/plan.md')
        expect(share.state!.share.id).toBe(a.id)
        expect(share.peers()).toBe(1)
        // Shared again with the same scope: a link of the same share.
        expect(share.noteShare('notes/plan.md', 'note')?.share.id).toBe(a.id)
        const again = await share.make({ scope: 'note', rights: 'comment' })
        expect(parseShareLink(again)!.share).toBe(a.id)
        expect(ids(alice)).toEqual([a.id, b.id])
        // A joiner holding both links: the current share is the one whose
        // store its files are.
        const carol = await join('carol', linkA)
        await shareOf(carol.editor)!.open(linkB)
        await waitFor(() => text(carol).includes('Words of the other note.'), 5000)
        expect(ids(carol).sort()).toEqual([a.id, b.id].sort())
        expect(shareOf(carol.editor)!.state!.share.id).toBe(b.id)
        expect(persistenceOf(carol.editor)!.options.fs).toBe(shareOf(carol.editor)!.state!.share.store)
        // Forgetting one share forgets that one only (Leave share).
        const told: [unknown, unknown][] = []
        share.options!.remember = (opened, store) => void told.push([opened, store])
        share.forget(b.id)
        expect(ids(alice)).toEqual([a.id])
        expect(told).toHaveLength(1)
        expect(told[0][0]).toBeNull()
        expect(typeof told[0][1]).toBe('string')
        share.forget()
        expect(ids(alice)).toEqual([])
        expect(told.at(-1)).toEqual([null, undefined])
    }, 30_000)

    it('a joined share holds only its own store: back on its own files after leaving one link, a joiner’s own note of the same path may not go live on the other', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE, 'notes/other.md': OTHER })
        const linkA = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await load(alice, 'notes/other.md')
        const linkB = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        // Bob has a plan.md of his own, private.
        const bob = await person('bob', { 'notes/plan.md': '---\nid: bobs-own\n---\n\n# Bob’s own Plan\n\nPrivate words.\n' })
        await shareOf(bob.editor)!.open(linkA)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await shareOf(bob.editor)!.open(linkB)
        await waitFor(() => text(bob).includes('Words of the other note.'), 5000)
        // Leave the share shown (B): back on his own files, his own plan.md.
        const { leaveShare } = await import('./leave')
        expect(await leaveShare(bob.editor)).toBe(true)
        await waitFor(() => text(bob).includes('Private words.'), 5000).catch(() => { throw new Error(`after leaving: ${text(bob).slice(0, 120)} ${persistenceOf(bob.editor)!.options.filepath}`) })
        expect(ids(bob)).toHaveLength(1)
        expect(shareOf(bob.editor)!.holdsNote()).toBe(false)
        expect(liveOf(bob.editor)!.mayGoLive()).toBe(false)
        await expect(liveOf(bob.editor)!.start()).rejects.toThrow(/not in the share/)
        await frames(3)
        expect(text(alice)).not.toContain('Private words.')
    }, 30_000)

    it('a second share’s live note drops nothing of the first’s: its peer sees the host away, then back; nothing of either note reaches the other share’s peer', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE, 'notes/other.md': OTHER })
        const linkA = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const a = shareOf(alice.editor)!.state!.share
        await liveOf(alice.editor)!.start()
        const bob = await join('bob', linkA)
        await liveOf(bob.editor)!.start()
        const aliceKey = a.device.id
        await until([alice, bob], () => people(bob).some((p) => p.key === aliceKey && !p.away) && people(alice).length === 1)

        // Alice leaves plan.md for other.md and shares it with Carol.
        await load(alice, 'notes/other.md')
        await until([alice, bob], () => people(bob).some((p) => p.key === aliceKey && p.away))
        const linkB = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const b = shareOf(alice.editor)!.state!.share
        await liveOf(alice.editor)!.start()
        expect(liveOf(alice.editor)!.docId).toBe('other-1')
        // Plan.md left live: its connection to Bob kept, in its share's slot.
        expect(liveOf(alice.editor)!.awayFrom()).toEqual([{ share: a.id, docId: 'plan-1', connections: 1 }])
        const carol = await join('carol', linkB, 'Words of the other note.')
        await liveOf(carol.editor)!.start()
        await until([alice, carol], () => people(carol).some((p) => p.key === aliceKey && !p.away) && people(alice).length === 1)
        insert(alice, ' Alice in other.', 'Words of the other note.')
        await until([alice, carol], () => text(carol).includes('Alice in other.'))
        insert(carol, ' Carol too.', 'Alice in other.')
        await until([alice, carol], () => text(alice).includes('Carol too.'))
        // (Quiet by note: `quiet` waits for the live ones to hold as many
        // changes, which two notes' sessions do not.)
        await quiet([alice, carol])
        await quiet([bob])
        // Bob keeps Alice, away (never gone), and heard nothing of other.md.
        expect(people(bob)).toEqual([expect.objectContaining({ key: aliceKey, away: true })])
        expect(text(bob)).not.toContain('Alice in other.')
        expect(liveOf(bob.editor)!.received().every((env) => env.share === a.id && (env.doc === 'plan-1' || env.doc === ''))).toBe(true)
        expect(liveOf(carol.editor)!.received().every((env) => env.share === b.id && env.doc !== 'plan-1')).toBe(true)

        // Back on plan.md: live again on its share, on the kept connection.
        await load(alice, 'notes/plan.md')
        await until([alice, bob], () => liveOf(alice.editor)!.docId === 'plan-1' && people(bob).some((p) => p.key === aliceKey && !p.away))
        expect(shareOf(alice.editor)!.state!.share.id).toBe(a.id)
        expect(liveOf(alice.editor)!.awayFrom()).toEqual([{ share: b.id, docId: 'other-1', connections: 1 }])
        await until([alice, carol], () => people(carol).some((p) => p.key === aliceKey && p.away))
        insert(alice, ' Alice back in plan.', 'Second paragraph.')
        await until([alice, bob], () => text(bob).includes('Alice back in plan.'))
        await quiet([alice, bob])
        await quiet([carol])
        expect(text(carol)).not.toContain('Alice back in plan.')
        expect(text(carol)).not.toContain('First paragraph.')
        expect(liveOf(carol.editor)!.received().every((env) => env.share === b.id && env.doc !== 'plan-1')).toBe(true)
        // The host's own wire: each share's channel carried its own note.
        const hostWire = liveOf(alice.editor)!.received()
        expect(hostWire.filter((env) => env.share === a.id).every((env) => env.doc !== 'other-1')).toBe(true)
        expect(hostWire.filter((env) => env.share === b.id).every((env) => env.doc !== 'plan-1')).toBe(true)
    }, 40_000)

    it('a connection on a share’s channel never reaches another share’s session: kept for its own share’s return, else refused', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE, 'notes/other.md': OTHER })
        const linkA = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const a = shareOf(alice.editor)!.state!.share
        await liveOf(alice.editor)!.start()
        const bob = await join('bob', linkA)
        await liveOf(bob.editor)!.start()
        await until([alice, bob], () => people(alice).length === 1)
        await load(alice, 'notes/other.md')
        await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const session = liveOf(alice.editor)!.session!
        // Bob connects again on plan.md's channel while Alice is live on
        // other.md: plan.md's slot keeps the connection it has, refuses a
        // second, and none reaches other.md's session.
        const again = await bob.transport.connect(a.device.id, liveChannel(a.id))
        const toBob: string[] = []
        again.addEventListener('message', (event: Event) => void toBob.push(String(((event as MessageEvent).data as { t?: string }).t)))
        again.start?.()
        await waitFor(() => toBob.includes('bye'), 3000)
        expect(liveOf(alice.editor)!.awayFrom()[0]?.connections).toBe(1)
        expect(session.peers().every((port) => (port as Connection).remote !== bob.device.id)).toBe(true)
        // A change for plan.md sent on it changes nothing of other.md.
        const before = text(alice)
        again.postMessage({ v: 1, doc: 'other-1', t: 'changes', changes: [] })
        again.postMessage({ v: 1, doc: 'plan-1', t: 'changes', changes: [] })
        await quiet([alice])
        expect(text(alice)).toBe(before)
        // Someone with no grant of plan.md's share, on its channel: refused.
        const carol = await person('carol')
        const stranger = await carol.transport.connect(a.device.id, liveChannel(a.id))
        const said: string[] = []
        stranger.addEventListener('message', (event: Event) => void said.push(String(((event as MessageEvent).data as { t?: string }).t)))
        stranger.start?.()
        await waitFor(() => said.includes('bye'), 3000)
        expect(liveOf(alice.editor)!.awayFrom()[0]?.connections).toBe(1)
        await frames(2)
    }, 30_000)

    it('bridges a note in two shares: the owner carries each share’s typing to the other as its own, and nothing of B’s grants or suggestions reaches A', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const share = shareOf(alice.editor)!
        const linkA = await share.make({ scope: 'note', rights: 'edit' })
        const linkB = await share.make({ scope: 'linked', rights: 'edit' })
        await settingsOf(alice.editor)!.set('live.bridge', true)
        const [a, b] = share.shares().map((state) => state.share)
        await liveOf(alice.editor)!.start()
        const bob = await join('bob', linkA)
        await liveOf(bob.editor)!.start()
        const carol = await join('carol', linkB)
        await liveOf(carol.editor)!.start()
        await until([alice, bob, carol], () => (liveOf(alice.editor)!.bridges?.() ?? []).some((x) => x.peers === 1 && x.ready))
        insert(bob, ' Bob in A.', 'First paragraph.')
        await until([alice, bob, carol], () => text(carol).includes('Bob in A.'))
        insert(carol, ' Carol in B.', 'Second paragraph.')
        await until([alice, bob, carol], () => text(bob).includes('Carol in B.'))
        insert(alice, ' Alice in both.', 'Bob in A.')
        await until([alice, bob, carol], () => text(bob).includes('Alice in both.') && text(carol).includes('Alice in both.'))
        await quiet([alice, bob])
        await quiet([alice, carol])
        expect(text(bob)).toBe(text(alice))
        expect(text(carol)).toBe(text(alice))
        // Bob knows nothing of B: no record of B's tiers or holders, no
        // envelope on B's channel, Carol's words authored by Alice.
        const bobShare = shareOf(bob.editor)!.state!.share
        expect(bobShare.auth.all().some((record) => Object.values(b.metadata.tiers).includes(record.issuer))).toBe(false)
        expect(bobShare.auth.all().some((record) => record.kind === 'grant' && record.subject === carol.device.id)).toBe(false)
        expect(liveOf(bob.editor)!.received().every((env) => env.share === a.id)).toBe(true)
        const at = bob.editor.state.doc.textContent.indexOf('Carol in B.')
        let pos = -1
        bob.editor.state.doc.descendants((node, p) => {
            if (pos < 0 && node.isText && node.text!.includes('Carol in B.')) pos = p + node.text!.indexOf('Carol in B.') + 1
        })
        expect(at).toBeGreaterThan(-1)
        expect(liveOf(bob.editor)!.session!.authorAt(pos)?.author).toBe(liveOf(alice.editor)!.session!.options.signer.id)
        // Leaving the note ends the bridge.
        await liveOf(alice.editor)!.stop()
        expect(liveOf(alice.editor)!.bridges?.() ?? []).toEqual([])
    }, 60_000)

    // The final pass's data loss (m5-share-coverage.md, "Final-pass fix"):
    // with `live.bridge` off, B's holder going live waited for a note the
    // owner (live on A) never gave, and lost what it typed.
    it('bridge off: a holder of the other link is answered not live, and its typing is the note’s, saved through its share', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const share = shareOf(alice.editor)!
        const linkA = await share.make({ scope: 'note', rights: 'edit' })
        const linkB = await share.make({ scope: 'linked', rights: 'edit' })
        expect(settingsOf(alice.editor)!.get('live.bridge')).not.toBe(true)
        // Alice live on the share current (the last made, B): Bob with her
        // on B; Carol, by A, left out.
        const b = share.shares()[1].share
        expect(share.state!.share.id).toBe(b.id)
        await liveOf(alice.editor)!.start()
        const bob = await join('bob', linkB)
        await liveOf(bob.editor)!.start()
        await until([alice, bob], () => people(alice).length === 1 && !!liveOf(bob.editor)!.session?.ready)
        const carol = await join('carol', linkA)
        await liveOf(carol.editor)!.start()
        await waitFor(() => liveOf(carol.editor)!.notLive?.why === 'other-link' && !liveOf(carol.editor)!.live, 5000)
        expect(liveOf(carol.editor)!.notLive?.key).toBe(b.device.id)
        const { syncText } = await import('./status')
        expect(syncText(carol.editor)).toContain('not live: the sharer is live on this note by another link; your edits are saved')
        // Typed as when not live: in the note, and saved to B's store.
        insert(carol, ' Carol not live.', 'Second paragraph.')
        expect(text(carol)).toContain('Second paragraph. Carol not live.')
        await persistenceOf(carol.editor)!.save()
        const store = shareOf(carol.editor)!.state!.share.store
        expect(await store.readFile('notes/plan.md')).toContain('Carol not live.')
        // Alice is still live with Bob on B.
        expect(liveOf(alice.editor)!.live).toBe(true)
        expect(people(alice).map((p) => p.key)).toEqual([bob.device.id])
    }, 30_000)

    it('a joiner whose live start gets no note in the hold’s wait ends not live, its held keys typed into the note', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const carol = await join('carol', link)
        // Nobody to reach on the live channel (the sharer's answer cannot
        // come): every live connection fails.
        carol.transport.connect = async () => { throw new Error('unreachable') }
        const { liveByDefault } = await import('./live')
        const going = liveByDefault(carol.editor)
        await waitFor(() => !!liveOf(carol.editor)!.session, 5000)
        expect(liveOf(carol.editor)!.session!.ready).toBe(false)
        // Keys while held: kept.
        carol.editor.commands.focus('end')
        await frames(2)
        const { userEvent } = await import('vitest/browser')
        await userEvent.keyboard('Held')
        expect(text(carol)).not.toContain('Held')
        await going
        await waitFor(() => liveOf(carol.editor)!.notLive?.why === 'no-answer' && !liveOf(carol.editor)!.live, 10_000)
        await waitFor(() => text(carol).includes('Held'), 3000)
        const { syncText } = await import('./status')
        expect(syncText(carol.editor)).toContain('not live: no answer from the sharer')
    }, 30_000)

    // Open (m5 acceptance #2). Seen: Carol's own word, just typed, gone
    // from her note a frame later (a peer's change took it out). Probable
    // cause: a session's peer change is shown in the
    // editor by \`patchEditor\`, which falls back to replacing the whole
    // top-level block (the list) when concurrent edits meet in it; the
    // other session takes that step for an edit of the owner's and sends a
    // delete and re-insert of the whole list, signed by the owner, against
    // which the other side's concurrent keys land in the wrong item. The
    // fix is to replay the first session's Automerge patches into the
    // other's document (their texts agree once both have flushed), not the
    // editor's step. Kept here as an expected failure until then.
    it.fails('bridges typing at once: each one’s words stay where they were typed, on all three', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const share = shareOf(alice.editor)!
        const linkA = await share.make({ scope: 'note', rights: 'edit' })
        const linkB = await share.make({ scope: 'linked', rights: 'edit' })
        await settingsOf(alice.editor)!.set('live.bridge', true)
        await liveOf(alice.editor)!.start()
        const bob = await join('bob', linkA)
        await liveOf(bob.editor)!.start()
        const carol = await join('carol', linkB)
        await liveOf(carol.editor)!.start()
        await until([alice, bob, carol], () => (liveOf(alice.editor)!.bridges?.() ?? []).some((x) => x.peers === 1 && x.ready))
        // Word by word, interleaved, as three people typing at once.
        const words = { bob: ['B1', 'B2', 'B3', 'B4'], carol: ['C1', 'C2', 'C3', 'C4'], alice: ['A1', 'A2', 'A3', 'A4'] }
        for (let i = 0; i < 4; i++) {
            insert(bob, ` ${words.bob[i]}`, i ? words.bob[i - 1] : 'First paragraph.')
            insert(carol, ` ${words.carol[i]}`, i ? words.carol[i - 1] : 'Second paragraph.')
            insert(alice, ` ${words.alice[i]}`, i ? words.alice[i - 1] : 'Plan')
            await frames()
        }
        await until([alice, bob, carol], () => [alice, bob, carol].every((p) => text(p).includes('B4') && text(p).includes('C4') && text(p).includes('A4')), 20_000)
        await quiet([alice, bob])
        await quiet([alice, carol])
        for (const p of [alice, bob, carol]) {
            expect(text(p)).toContain('First paragraph. B1 B2 B3 B4')
            expect(text(p)).toContain('Second paragraph. C1 C2 C3 C4')
            expect(text(p)).toContain('A1 A2 A3 A4')
        }
    }, 60_000)
})
