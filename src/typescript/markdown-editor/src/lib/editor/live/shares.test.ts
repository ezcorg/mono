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
})
