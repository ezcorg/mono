// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { decodeChange } from '@automerge/automerge/slim'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { persistenceOf } from '../extensions/filesystem'
import { liveOf } from './live'
import { shareOf } from './share'
import { peersOf } from './status'
import { suggestionGroups } from './workspace'
import { initLive, type LivePort } from './sync-plugin'
import { VersionLog } from '@joinezco/storage'
import { ed25519Verifier } from '@joinezco/vault'

/**
 * The grant boundary of a share in live mode (5b): a share grants a note,
 * and its live session, carets and suggestions are that note's. The host
 * leaving the shared note for a file the share does not cover (another
 * note, the settings file, a code file) sends nothing of that file, makes
 * no change of the note, shows no peer's caret there and leaves no caret of
 * its own in the note; back on the note, it is live again by itself, with
 * what the peer suggested meanwhile.
 *
 * Seen from the peer's side through its live ports: every envelope it
 * receives is recorded as it arrives.
 */

const { NOTE, person, until, quiet, text, beats } = harnessFor()

const OTHER = ['---', 'id: other-1', '---', '', '# Other', '', 'Private words of the other note.'].join('\n')
const CONFIG = 'theme: dark\n'
/** What Alice types outside the shared note: none of it may reach Bob. */
const SECRETS = ['LEAKED', 'secretKey', 'Private words', 'theme: dark', 'other-1']

interface Received {
    t: string
    doc: string
    away: boolean
    changes: string[]
}

/** Every envelope `p`'s live session receives from a peer, recorded with
 *  whether `host` was away from the note then and, for changes, what their
 *  operations insert. Ports connected later are hooked as they come. */
function recordPorts(p: Person, host: Person): Received[] {
    const got: Received[] = []
    const hooked = new WeakSet<LivePort>()
    const hook = () => {
        for (const port of liveOf(p.editor)?.session?.peers() ?? []) {
            if (hooked.has(port)) continue
            hooked.add(port)
            port.addEventListener('message', (event: MessageEvent) => {
                const data = event.data as { t?: string; doc?: string; changes?: { bytes: Uint8Array }[] }
                const changes = (data.changes ?? []).map((change) => JSON.stringify(decodeChange(change.bytes).ops))
                got.push({ t: String(data.t), doc: String(data.doc), away: persistenceOf(host.editor)?.options.filepath !== 'notes/plan.md', changes })
            })
        }
    }
    hook()
    const timer = setInterval(hook, 20)
    ;(got as unknown as { stop: () => void }).stop = () => clearInterval(timer)
    return got
}

/** Open `path` from `p`'s toolbar field, as a person does: the field, the
 *  path typed, Enter. */
async function openFromField(p: Person, path: string): Promise<void> {
    const field = p.container.querySelector('.cm-toolbar-input') as HTMLInputElement
    await userEvent.click(field)
    await waitFor(() => document.activeElement === field, 2000)
    await userEvent.keyboard('{Control>}a{/Control}')
    await userEvent.keyboard(path)
    await waitFor(() => [...p.container.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(path)), 3000)
    await userEvent.keyboard('{Enter}')
    await waitFor(() => persistenceOf(p.editor)?.options.filepath === path, 4000)
    await frames(2)
}

/** The carets drawn in `p`'s note. */
const caretsIn = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-presence')].map((el) => el.dataset.author)

/** Alice shares the plan (with another note and a settings-like file of
 *  her own beside it) for `rights`; Bob joins; both live, Bob's caret in
 *  Alice's note and hers in his. */
async function sharedLive(rights: 'comment' | 'edit', extra: Parameters<typeof person>[3] = {}) {
    await initLive()
    const alice = await person('alice', { 'notes/plan.md': NOTE, 'notes/other.md': OTHER, 'notes/config.yaml': CONFIG }, 'notes/plan.md', extra)
    const link = await shareOf(alice.editor)!.make({ scope: 'note', rights })
    const bob = await person('bob', {}, 'notes/plan.md', extra)
    await shareOf(bob.editor)!.open(link)
    await waitFor(() => text(bob).includes('First paragraph.'), 5000)
    await liveOf(alice.editor)!.start()
    await liveOf(bob.editor)!.start()
    await waitFor(() => !!liveOf(bob.editor)!.session?.ready && liveOf(bob.editor)!.session!.peers().length > 0, 6000)
    // Each puts the caret somewhere, by a click as a person does.
    await userEvent.click(bob.editor.view.dom.querySelector('p:last-of-type')!)
    await userEvent.click(alice.editor.view.dom.querySelector('p')!)
    const aliceKey = shareOf(alice.editor)!.state!.share.device.id
    const bobKey = shareOf(bob.editor)!.state!.share.device.id
    await until([alice, bob], () => caretsIn(alice).includes(bobKey) && caretsIn(bob).includes(aliceKey))
    return { alice, bob, aliceKey, bobKey }
}

describe('The grant boundary of a live share', () => {
    for (const rights of ['comment', 'edit'] as const) {
        it(`sends nothing of a file outside the share while the host is in it, and resumes on the note (${rights})`, async () => {
            const { alice, bob, aliceKey, bobKey } = await sharedLive(rights)
            const received = recordPorts(bob, alice)

            // Bob suggests (or, with edit rights, writes) at the end of the
            // second paragraph, with real keys.
            bob.editor.commands.setTextSelection(after(bob.editor, 'Second paragraph.'))
            bob.editor.commands.focus()
            await frames()
            await userEvent.keyboard(' Maybe on Friday.')
            if (rights === 'comment') await until([alice, bob], () => (liveOf(alice.editor)!.session?.suggestions().length ?? 0) > 0)
            else await until([alice, bob], () => text(alice).includes('Maybe on Friday.'))
            const bobsNote = text(bob)

            // Alice opens a code file of her vault (as the settings file
            // opens) and types in it.
            await openFromField(alice, 'notes/config.yaml')
            await waitFor(() => !!persistenceOf(alice.editor)?.codeView, 3000)
            expect(liveOf(alice.editor)!.live).toBe(false)
            expect(liveOf(alice.editor)!.suspended()).toBe(true)
            await userEvent.click(alice.container.querySelector('.ezco-mde-code-host .cm-content')!)
            await userEvent.keyboard('{Control>}{End}{/Control}\nsecretKey: 1\n')
            await frames(5)

            // Then another note of hers, outside the share, and types there.
            await openFromField(alice, 'notes/other.md')
            await waitFor(() => text(alice).includes('Private words'), 3000)
            await userEvent.click(alice.editor.view.dom.querySelector('p:last-of-type')!)
            await userEvent.keyboard('{End} LEAKED text, typed in another note.')
            await persistenceOf(alice.editor)!.save()
            // (Was a 600 ms sleep: whatever Alice's typing elsewhere would
            // have sent has been sent and taken in.)
            await quiet([alice, bob])

            // Alice, in the other note: no caret of Bob's drawn, nobody in
            // this note, Bob elsewhere in the share.
            expect(caretsIn(alice)).toEqual([])
            expect(peersOf(alice.editor).filter((peer) => peer.here)).toEqual([])
            expect(peersOf(alice.editor).find((peer) => peer.key === bobKey)?.here).toBe(false)
            // "Edit live" is not offered here, and live mode refuses the note.
            expect(liveOf(alice.editor)!.mayGoLive()).toBe(false)
            await expect(liveOf(alice.editor)!.start()).rejects.toThrow(/not in the share/)

            // Bob, meanwhile: his note as it was, no caret of Alice's, Alice
            // elsewhere in the share.
            await until([bob], () => !caretsIn(bob).includes(aliceKey))
            expect(text(bob)).toBe(bobsNote)
            expect(liveOf(bob.editor)!.carets().map((c) => c.key)).not.toContain(aliceKey)
            expect(peersOf(bob.editor).find((peer) => peer.key === aliceKey)?.here).toBe(false)

            // Bob suggests (writes) more while Alice is away.
            bob.editor.commands.setTextSelection(after(bob.editor, 'First paragraph.'))
            bob.editor.commands.focus()
            await frames()
            await userEvent.keyboard(' While away.')
            await until([bob], () => text(bob).includes('While away.'))

            // What reached Bob: only the shared note's envelopes; while
            // Alice was away no change at all, nothing of the other files in
            // any; and nothing of them in his note or his sidecar.
            expect(received.length).toBeGreaterThan(0)
            expect(received.filter((r) => r.doc !== 'plan-1')).toEqual([])
            expect(received.filter((r) => r.away && r.t === 'changes')).toEqual([])
            expect(received.filter((r) => r.away && r.t === 'presence')).toEqual([])
            const everything = JSON.stringify(received) + text(bob)
            for (const secret of SECRETS) expect(everything).not.toContain(secret)
            const store = [...bob.stores.values()][0]
            const sidecar = await store.readDir('.vault/live/plan-1').catch(() => [])
            expect(sidecar.length).toBeGreaterThan(0)
            for (const [name] of sidecar) {
                if (!name.endsWith('.change')) continue
                const hex = (await store.readFile(`.vault/live/plan-1/${name}`)).trim()
                const bytes = new Uint8Array((hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
                const ops = JSON.stringify(decodeChange(bytes).ops)
                for (const secret of SECRETS) expect(ops).not.toContain(secret)
            }
            // The share's sync took none of Alice's other files either.
            for (const path of ['notes/other.md', 'notes/config.yaml']) {
                expect(await store.exists(path)).toBe(false)
                expect(await shareOf(bob.editor)!.state!.share.log.head(path)).toBeNull()
            }

            // Alice comes back to the note: live again by itself, Bob's
            // suggestion (or edit) of before and of while away there, his
            // caret drawn again and hers at his.
            await openFromField(alice, 'notes/plan.md')
            await waitFor(() => !!liveOf(alice.editor)!.live, 4000)
            expect(liveOf(alice.editor)!.suspended()).toBe(false)
            if (rights === 'comment') {
                await until([alice, bob], () => (liveOf(alice.editor)!.session?.suggestions().filter((s) => !s.dropped).length ?? 0) >= 2, 8000)
                expect(text(alice)).not.toContain('Maybe on Friday.')
            } else {
                await until([alice, bob], () => text(alice).includes('Maybe on Friday.') && text(alice).includes('While away.'), 8000)
            }
            expect(text(alice)).not.toContain('LEAKED')
            // (With comment rights Bob's caret stands in his own pending
            // suggestion, which Alice holds beside the note: drawn where
            // the suggestion stands.)
            await until([alice, bob], () => caretsIn(alice).includes(bobKey) && caretsIn(bob).includes(aliceKey), 8000).catch(() => {
                throw new Error(JSON.stringify({ atAlice: caretsIn(alice), atBob: caretsIn(bob), aliceHas: liveOf(alice.editor)!.carets(), bobHas: liveOf(bob.editor)!.carets() }))
            })
            if (rights === 'comment') {
                // Bob's caret where his latest suggestion stands, at its end.
                const ends = suggestionGroups(liveOf(alice.editor)!.session!, alice.editor.state.doc).map((group) => group.to)
                const caret = alice.editor.view.dom.querySelector<HTMLElement>(`.ezco-mde-presence[data-author="${bobKey}"]`)!
                expect(ends).toContain(alice.editor.view.posAtDOM(caret, 0))
            }
            expect(peersOf(bob.editor).find((peer) => peer.key === aliceKey)?.here).toBe(true)
            expect(text(bob)).not.toContain('LEAKED')
            ;(received as unknown as { stop: () => void }).stop()
        }, 40_000)
    }

    it('keeps what an editing peer types while the host is away past the liveness window, and the host back gets it (acc2-a-5b-edit)', async () => {
        // A liveness window of a few heartbeats, so the host's absence is
        // waited out by counting them: Bob becomes the note's one writer.
        const { alice, bob, aliceKey, bobKey } = await sharedLive('edit', { live: { pause: 50, heartbeat: 100, liveFor: 400 } })
        // Bob writes, Alice (the writer while she is here) saves the CRDT's
        // render: a version of the file Bob's editor has not loaded (it
        // arrives by the share's sync and is not taken in while live).
        bob.editor.commands.setTextSelection(after(bob.editor, 'Second paragraph.'))
        bob.editor.commands.focus()
        await frames()
        await userEvent.keyboard(' Maybe on Friday.')
        await until([alice, bob], () => text(alice).includes('Maybe on Friday.'))
        await persistenceOf(alice.editor)!.save()
        const store = [...bob.stores.values()][0]
        const log = shareOf(bob.editor)!.state!.share.log
        await waitFor(async () => (await log.head('notes/plan.md'))?.author === aliceKey && (await store.readFile('notes/plan.md')).includes('Maybe on Friday.'), 6000)

        // Alice leaves for another note; past the liveness window Bob
        // writes the file.
        await openFromField(alice, 'notes/other.md')
        await waitFor(() => liveOf(bob.editor)!.owner(), 6000)

        // Bob types, with real keys, and his save goes on top of Alice's
        // last version: the note keeps his words (once the file, as Alice
        // had last written it, was taken back in and the session sent that
        // as an edit: his words gone on every side).
        await userEvent.click(bob.editor.view.dom.querySelector('p:last-of-type')!)
        await userEvent.keyboard('{End} Typed while she was away.')
        await quiet([bob])
        await persistenceOf(bob.editor)!.save()
        await quiet([bob])
        expect(text(bob)).toContain('Typed while she was away.')
        expect(text(bob)).toContain('Maybe on Friday.')
        await waitFor(async () => (await log.head('notes/plan.md'))?.author === bobKey, 6000)
        expect(await store.readFile('notes/plan.md')).toContain('Typed while she was away.')
        // No conflict copy beside it (`plan (…).md`): his save was no conflict.
        expect((await store.readDir('notes')).map(([name]) => name)).toEqual(['plan.md'])

        // Alice back: the words, and Bob's caret after them.
        await openFromField(alice, 'notes/plan.md')
        await waitFor(() => !!liveOf(alice.editor)!.live, 4000)
        await until([alice, bob], () => text(alice).includes('Typed while she was away.') && caretsIn(alice).includes(bobKey), 8000)
        expect(text(alice)).toContain('Maybe on Friday.')
        // Alice back, the writer again, saves on Bob's render (his, a live
        // writer's): no copy, no notice.
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Alice back.')
        await until([alice, bob], () => text(bob).includes('Alice back.'))
        await persistenceOf(alice.editor)!.save()
        await quiet([alice, bob])
        expect(await besidePlan(alice)).toEqual(['config.yaml', 'other.md', 'plan.md'])
        expect(notice(alice)).toBeNull()
    }, 40_000)

    // ------------------------------------------------------------------
    // A live save never loses a version written outside live mode (the
    // vault's "nothing lost" rule): only a live render is written over.
    // ------------------------------------------------------------------

    /** Every path beside `path` in `p`'s note's store (its folder's names). */
    const besidePlan = async (p: Person) => (await persistenceOf(p.editor)!.options.fs!.readDir('notes')).map(([name]) => name).sort()
    const notice = (p: Person) => p.container.querySelector('.ezco-mde-conflict:not([hidden]) .ezco-mde-conflict-message')?.textContent ?? null

    it('keeps a contributor’s save made outside live mode as a copy before the live writer’s render goes on it', async () => {
        await initLive()
        const timing = { live: { pause: 50, heartbeat: 100 } }
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', timing)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const bob = await person('bob', {}, 'notes/plan.md', timing)
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready, 6000)
        // Carol may edit and has the note open, but is not live.
        const carol = await person('carol', {}, 'notes/plan.md', timing)
        await shareOf(carol.editor)!.open(link)
        await waitFor(() => text(carol).includes('First paragraph.'), 5000)
        expect(liveOf(carol.editor)!.live).toBe(false)
        const carolKey = shareOf(carol.editor)!.state!.share.device.id
        await userEvent.click(carol.editor.view.dom.querySelector('p:last-of-type')!)
        await userEvent.keyboard('{End} Carol, not live.')
        await persistenceOf(carol.editor)!.save()
        // Her version reaches the live writer's (Alice's) file, not read in.
        const log = () => persistenceOf(alice.editor)!.options.versions!
        await waitFor(async () => (await log().head('notes/plan.md'))?.author === carolKey, 6000)
        // Bob types live; Alice, the writer, saves the render.
        await userEvent.click(bob.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Bob, live.')
        await until([alice, bob], () => text(alice).includes('Bob, live.'))
        await persistenceOf(alice.editor)!.save()
        // The render on the file; Carol's words kept beside it, and said.
        const store = persistenceOf(alice.editor)!.options.fs!
        await waitFor(async () => (await store.readFile('notes/plan.md')).includes('Bob, live.'), 4000)
        const copies = (await besidePlan(alice)).filter((name) => /^plan \(/.test(name))
        expect(copies, JSON.stringify(copies)).toHaveLength(1)
        expect(await store.readFile(`notes/${copies[0]}`)).toContain('Carol, not live.')
        expect(notice(alice)).toMatch(/written outside live mode.*kept as/)
    }, 40_000)

    it('keeps a tool’s write of the file while live as a copy before the next render goes on it', async () => {
        const { alice } = await sharedLive('edit')
        await persistenceOf(alice.editor)!.save()
        // A tool writes the note's file on the live writer's own replica.
        const fs = persistenceOf(alice.editor)!.options.fs!
        const tooled = (await fs.readFile('notes/plan.md')) + '\n\nWritten by a tool.\n'
        await fs.writeFile('notes/plan.md', tooled)
        // Alice types on, live, and saves.
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Alice types on.')
        await persistenceOf(alice.editor)!.save()
        await waitFor(async () => (await fs.readFile('notes/plan.md')).includes('Alice types on.'), 4000)
        const copies = (await besidePlan(alice)).filter((name) => /^plan \(/.test(name))
        expect(copies, JSON.stringify(copies)).toHaveLength(1)
        expect(await fs.readFile(`notes/${copies[0]}`)).toContain('Written by a tool.')
        expect(notice(alice)).toMatch(/written outside live mode.*kept as/)
    }, 40_000)

    // A writer heard live, then out of live mode (its `bye` heard, or not:
    // a page gone, a `bye` lost), saving outside it: its version is no
    // render once it is out of the liveness window, and is kept.
    async function carolLiveThen(leave: 'bye' | 'no-bye') {
        await initLive()
        const timing = { live: { pause: 50, heartbeat: 100, liveFor: 400 } }
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', timing)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const carol = await person('carol', {}, 'notes/plan.md', timing)
        await shareOf(carol.editor)!.open(link)
        await waitFor(() => text(carol).includes('First paragraph.'), 5000)
        await liveOf(carol.editor)!.start()
        await waitFor(() => !!liveOf(carol.editor)!.session?.ready, 6000)
        const carolKey = shareOf(carol.editor)!.state!.share.device.id
        // Carol is heard live (she types).
        await userEvent.click(carol.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Carol live.')
        await until([alice, carol], () => text(alice).includes('Carol live.'))
        await persistenceOf(alice.editor)!.save()
        // Out of live mode: with its bye, or as a page gone without one.
        if (leave === 'no-bye') (liveOf(carol.editor)!.session as unknown as { sendEphemeral: () => void }).sendEphemeral = () => {}
        await liveOf(carol.editor)!.stop()
        expect(liveOf(carol.editor)!.live).toBe(false)
        await frames(5)
        await userEvent.click(carol.editor.view.dom.querySelector('p:last-of-type')!)
        await userEvent.keyboard('{End} Carol after live.')
        await persistenceOf(carol.editor)!.save()
        const log = () => persistenceOf(alice.editor)!.options.versions!
        await waitFor(async () => (await log().head('notes/plan.md'))?.author === carolKey, 6000)
        // Past the liveness window, counted in Alice's heartbeats.
        await beats(alice, 7)
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Alice on.')
        await persistenceOf(alice.editor)!.save()
        const store = persistenceOf(alice.editor)!.options.fs!
        await waitFor(async () => (await store.readFile('notes/plan.md')).includes('Alice on.'), 4000)
        const copies = (await besidePlan(alice)).filter((name) => /^plan \(/.test(name))
        return { alice, carol, copies, store }
    }

    it('keeps the save of a writer heard live who then left live mode with a bye', async () => {
        const { copies, store, alice } = await carolLiveThen('bye')
        expect(copies).toHaveLength(1)
        expect(await store.readFile(`notes/${copies[0]}`)).toContain('Carol after live.')
        expect(notice(alice)).toMatch(/written outside live mode/)
    }, 40_000)

    it('keeps the save of a writer heard live who then left live mode without its bye heard', async () => {
        const { copies, store, alice } = await carolLiveThen('no-bye')
        expect(copies).toHaveLength(1)
        expect(await store.readFile(`notes/${copies[0]}`)).toContain('Carol after live.')
        expect(notice(alice)).toMatch(/written outside live mode/)
    }, 40_000)

    it('two writers keep the same copy of a version written outside live mode', async () => {
        await initLive()
        const timing = { live: { pause: 50, heartbeat: 100 } }
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', timing)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        const bob = await person('bob', {}, 'notes/plan.md', timing)
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready, 6000)
        const carol = await person('carol', {}, 'notes/plan.md', timing)
        await shareOf(carol.editor)!.open(link)
        await waitFor(() => text(carol).includes('First paragraph.'), 5000)
        const carolKey = shareOf(carol.editor)!.state!.share.device.id
        await userEvent.click(carol.editor.view.dom.querySelector('p:last-of-type')!)
        await userEvent.keyboard('{End} Carol, not live.')
        await persistenceOf(carol.editor)!.save()
        await waitFor(async () => (await persistenceOf(alice.editor)!.options.versions!.head('notes/plan.md'))?.author === carolKey, 6000)
        await waitFor(async () => (await persistenceOf(bob.editor)!.options.versions!.head('notes/plan.md'))?.author === carolKey, 6000)
        // Both write for a moment (a handover), each on Carol's version.
        await userEvent.click(bob.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Bob, live.')
        await until([alice, bob], () => text(alice).includes('Bob, live.'))
        ;(liveOf(bob.editor) as unknown as { canSave: () => boolean }).canSave = () => true
        await Promise.all([persistenceOf(alice.editor)!.save(), persistenceOf(bob.editor)!.save()])
        await quiet([alice, bob])
        const a = (await besidePlan(alice)).filter((name) => /^plan \(/.test(name))
        const b = (await besidePlan(bob)).filter((name) => /^plan \(/.test(name))
        expect(a).toHaveLength(1)
        expect(b).toEqual(a)
    }, 40_000)

    it('a comment grant still may not put a version, on the head or as a copy', async () => {
        const { bob } = await sharedLive('comment')
        const log = shareOf(bob.editor)!.state!.share.log
        const head = await log.head('notes/plan.md')
        await expect(log.put('notes/plan.md', head!.id, NOTE + '\n\nCommenter wrote.')).rejects.toThrow(/comment grant may not write/)
        await expect(log.put('notes/plan (conflict abc).md', null, 'x')).rejects.toThrow(/comment grant may not write/)
        expect(liveOf(bob.editor)!.unsavable()).toBe('role')
    }, 40_000)

    it('makes no conflict copy when another live writer’s render lands between reading the head and writing', async () => {
        const { alice, bob } = await sharedLive('edit')
        // Bob writes; Alice's render (a live writer's) reaches his store just
        // after his save has read the head: the head moved under it.
        const share = shareOf(bob.editor)!.state!.share
        const asAlice = new VersionLog(share.store, { signer: alice.device.signer, verifier: ed25519Verifier })
        const versions = persistenceOf(bob.editor)!.options.versions!
        const head = versions.head.bind(versions)
        let moved = false
        versions.head = async (path: string) => {
            const before = await head(path)
            if (!moved && path === 'notes/plan.md' && before) {
                moved = true
                const render = await asAlice.put(path, before.id, new TextDecoder().decode(await versions.read(before)) + '\n\nAlice’s render.\n')
                expect(render.ok).toBe(true)
            }
            return before
        }
        await userEvent.click(bob.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Bob writes.')
        await until([alice, bob], () => text(alice).includes('Bob writes.'))
        // Bob saves as the writer would (Alice is the writer while live; the
        // handover is what puts Bob here), on whichever render is the head.
        ;(liveOf(bob.editor) as unknown as { canSave: () => boolean }).canSave = () => true
        await persistenceOf(bob.editor)!.save()
        expect(moved).toBe(true)
        expect(await besidePlan(bob)).toEqual(['plan.md'])
        expect(await share.store.readFile('notes/plan.md')).toContain('Bob writes.')
    }, 40_000)

    it('leaves the live note when another share is opened over it (its slot kept: the peer sees the host away), sending neither note to the other share', async () => {
        const { alice, bob, aliceKey } = await sharedLive('edit')
        const carolNote = ['---', 'id: carols-1', '---', '', '# Carol’s Plan', '', 'Carol’s own words.'].join('\n')
        const carol = await person('carol', { 'notes/carol.md': carolNote }, 'notes/carol.md')
        const carolLink = await shareOf(carol.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(carol.editor)!.start()
        const atBob = recordPorts(bob, alice)
        const before = text(bob)
        // Alice types in the plan, then opens Carol's link in the same editor.
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Last words here.')
        await until([alice, bob], () => text(bob).includes('Last words here.'))
        await shareOf(alice.editor)!.open(carolLink)
        await waitFor(() => text(alice).includes('Carol’s own words.'), 5000)
        expect(liveOf(alice.editor)!.live).toBe(false)
        // A share per note (m4): the plan's share stays open, its note left
        // live (an away slot), not ended.
        expect(liveOf(alice.editor)!.suspended()).toBe(true)
        expect(shareOf(alice.editor)!.shares()).toHaveLength(2)
        // Alice live on Carol's note now (as a person's join would make her).
        await liveOf(alice.editor)!.start()
        await waitFor(() => !!liveOf(alice.editor)!.session?.ready, 6000)
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} Alice in Carol’s note.')
        await until([alice, carol], () => text(carol).includes('Alice in Carol’s note.'))
        // (Was a 500 ms sleep: anything of Carol's note on its way to Bob
        // has arrived.)
        await quiet([alice, bob, carol])
        // Bob: his note as it was, with Alice's last words, nothing of
        // Carol's; no envelope but the plan's; Alice's caret gone.
        expect(text(bob)).toBe(before.replace('First paragraph.', 'First paragraph. Last words here.'))
        expect(atBob.filter((r) => r.doc !== 'plan-1')).toEqual([])
        // Away, not gone: Bob keeps Alice, elsewhere in the share.
        expect(atBob.some((r) => r.t === 'away')).toBe(true)
        expect(atBob.some((r) => r.t === 'bye')).toBe(false)
        expect(liveOf(bob.editor)!.people()).toEqual([expect.objectContaining({ key: aliceKey, away: true })])
        expect(JSON.stringify(atBob)).not.toContain('Carol')
        await until([bob], () => !caretsIn(bob).includes(aliceKey))
        // Carol: nothing of the plan.
        expect(text(carol)).not.toContain('First paragraph')
        ;(atBob as unknown as { stop: () => void }).stop()
    }, 40_000)

    it('ends the session at once when the share is closed or replaced under it, before the note is left', async () => {
        // The window `share.open` leaves (the new share started, its note
        // not yet arrived) is too short to hit in memory; closing the share
        // is the same change of the share under a running session.
        const { alice, bob, aliceKey } = await sharedLive('edit')
        shareOf(alice.editor)!.close()
        expect(liveOf(alice.editor)!.live).toBe(false)
        expect(liveOf(alice.editor)!.suspended()).toBe(false)
        await until([bob], () => !caretsIn(bob).includes(aliceKey) && !liveOf(bob.editor)!.people().some((p) => p.key === aliceKey))
    }, 30_000)

    it('leaves the note on a close too, and live mode does not start on a note the share does not cover', async () => {
        const { alice, bob, aliceKey } = await sharedLive('edit')
        const before = text(bob)
        await persistenceOf(alice.editor)!.close()
        expect(liveOf(alice.editor)!.live).toBe(false)
        await until([bob], () => !caretsIn(bob).includes(aliceKey))
        expect(text(bob)).toBe(before)
        // Another note opened: not live, not offered, refused.
        await persistenceOf(alice.editor)!.loadFile('notes/other.md')
        await frames(3)
        expect(liveOf(alice.editor)!.live).toBe(false)
        expect(liveOf(alice.editor)!.mayGoLive()).toBe(false)
        await expect(liveOf(alice.editor)!.start()).rejects.toThrow(/not in the share/)
        expect(text(bob)).toBe(before)
        // A person who stops live mode while away is not brought back.
        await liveOf(alice.editor)!.stop()
        expect(liveOf(alice.editor)!.suspended()).toBe(false)
        await persistenceOf(alice.editor)!.loadFile('notes/plan.md')
        await frames(5)
        expect(liveOf(alice.editor)!.live).toBe(false)
    }, 30_000)
})
