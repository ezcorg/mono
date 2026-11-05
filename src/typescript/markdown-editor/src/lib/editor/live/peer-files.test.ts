// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { persistenceOf } from '../extensions/filesystem'
import { liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'

/**
 * A joiner's own files from the title bar (acceptance 2 and 5): its file
 * commands and its search are the share's (its store, through its log),
 * the field never names a file the editor does not show, and a holder
 * that may write nothing is offered no command that names one.
 */

const { NOTE, person, until, quiet, beats, text } = harnessFor()

const field = (p: Person) => p.container.querySelector('.cm-toolbar-input') as HTMLInputElement
const labels = (p: Person) => [...p.container.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim() ?? '')
const caretsIn = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-presence')].map((el) => el.dataset.author)

async function joined(rights: 'comment' | 'edit', extra: Parameters<typeof person>[3] = {}) {
    await initLive()
    const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', extra)
    const link = await shareOf(alice.editor)!.make({ scope: 'note', rights })
    const bob = await person('bob', {}, 'notes/plan.md', extra)
    await shareOf(bob.editor)!.open(link)
    await waitFor(() => text(bob).includes('First paragraph.'), 5000)
    await liveOf(alice.editor)!.start()
    await liveOf(bob.editor)!.start()
    await waitFor(() => !!liveOf(bob.editor)!.session?.ready && liveOf(bob.editor)!.session!.peers().length > 0, 6000)
    return { alice, bob }
}

/** `text` typed into `p`'s title bar field, as a person does. */
async function typeInField(p: Person, query: string) {
    await userEvent.click(field(p))
    await waitFor(() => document.activeElement === field(p), 2000)
    await userEvent.keyboard('{Control>}a{/Control}')
    await userEvent.keyboard(query)
    await frames(3)
}

describe('A joiner’s files from the title bar', () => {
    it('Can edit: "Create new file" makes it in the share’s store and opens it, leaving the shared note', async () => {
        const { alice, bob } = await joined('edit')
        const bobKey = shareOf(bob.editor)!.state!.share.device.id
        await userEvent.click(bob.editor.view.dom.querySelector('p')!)
        await until([alice, bob], () => caretsIn(alice).includes(bobKey))
        await typeInField(bob, 'peer-own.md')
        await waitFor(() => labels(bob).includes('Create new file "peer-own.md"'), 3000)
        const row = [...bob.container.querySelectorAll<HTMLElement>('.cm-search-result-label')].find((el) => el.firstChild?.textContent?.trim() === 'Create new file "peer-own.md"')!
        await userEvent.click(row)
        await waitFor(() => persistenceOf(bob.editor)?.options.filepath === 'peer-own.md', 4000)
        expect(field(bob).value).toBe('peer-own.md')
        expect(liveOf(bob.editor)!.live).toBe(false)
        // Bob types in his new note: none of it reaches Alice, nor his caret.
        await userEvent.click(bob.editor.view.dom)
        await userEvent.keyboard('Bob’s own words.')
        await until([alice], () => !caretsIn(alice).includes(bobKey))
        // (Was a 600 ms sleep: whatever Bob's typing would have sent has
        // arrived.)
        await quiet([alice, bob])
        expect(text(alice)).not.toContain('Bob’s own words')
        expect(await shareOf(bob.editor)!.state!.share.log.head('peer-own.md')).not.toBeNull()
        // Back by name: the shared note is found in the share's files.
        await typeInField(bob, 'plan')
        await waitFor(() => labels(bob).includes('notes/plan.md'), 3000).catch(() => {
            throw new Error(JSON.stringify(labels(bob)))
        })
        const back = [...bob.container.querySelectorAll<HTMLElement>('.cm-search-result-label')].find((el) => el.firstChild?.textContent?.trim() === 'notes/plan.md')!
        await userEvent.click(back)
        await waitFor(() => persistenceOf(bob.editor)?.options.filepath === 'notes/plan.md', 4000)
        await waitFor(() => !!liveOf(bob.editor)!.live, 6000)
    }, 40_000)

    it('Can comment: no command that makes, moves or deletes a file; a refused create leaves the field on the note', async () => {
        const { bob } = await joined('comment')
        await typeInField(bob, 'peer-own.md')
        await frames(5)
        expect(labels(bob).filter((label) => /^(Create new file|Save as|Rename to|Delete)/.test(label))).toEqual([])
        await typeInField(bob, 'notes/plan.md')
        await frames(5)
        expect(labels(bob).filter((label) => /^(Create new file|Save as|Rename to|Delete)/.test(label))).toEqual([])
        // The share's log refuses a commenter's file whatever asks it.
        await expect(shareOf(bob.editor)!.held()!.files.create('peer-own.md', '')).rejects.toThrow(/comment grant may not write/)
        expect(persistenceOf(bob.editor)?.options.filepath).toBe('notes/plan.md')
    }, 40_000)
})

describe('A second joiner', () => {
    it('and the first draw each other’s carets at once (not a heartbeat later)', async () => {
        // The heartbeat as the demo's (10 s), not the harness's quick one.
        await initLive()
        const slow = { live: { pause: 50, heartbeat: 10_000 } }
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', slow)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const bob = await person('bob', {}, 'notes/plan.md', slow)
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready && liveOf(bob.editor)!.session!.peers().length > 0, 6000)
        const carol = await person('carol', {}, 'notes/plan.md', slow)
        await shareOf(carol.editor)!.open(link)
        await waitFor(() => text(carol).includes('First paragraph.'), 5000)
        await liveOf(carol.editor)!.start()
        await waitFor(() => !!liveOf(carol.editor)!.session?.ready, 6000)
        await userEvent.click(bob.editor.view.dom.querySelector('h1')!)
        await userEvent.click(carol.editor.view.dom.querySelector('p')!)
        const bobKey = shareOf(bob.editor)!.state!.share.device.id
        const carolKey = shareOf(carol.editor)!.state!.share.device.id
        const t0 = Date.now()
        await waitFor(() => caretsIn(bob).includes(carolKey) && caretsIn(carol).includes(bobKey), 6000).catch(() => {
            throw new Error(JSON.stringify({ atBob: caretsIn(bob), atCarol: caretsIn(carol), bobPeers: liveOf(bob.editor)!.people().map((p) => p.key.slice(0, 6)), carolPeers: liveOf(carol.editor)!.people().map((p) => p.key.slice(0, 6)), bobKey: bobKey.slice(0, 6), carolKey: carolKey.slice(0, 6) }))
        })
        expect(Date.now() - t0).toBeLessThan(6000)
    }, 40_000)
})


describe('A host away from the note', () => {
    it('stays away on the peer’s side for as long as it is away, heartbeats and syncs flowing', async () => {
        // The liveness window a knob (500 ms, a heartbeat every 100 ms):
        // the test outlasts it by counting heartbeats, not 32 s of clock.
        const LIVE_FOR = 500
        const HEARTBEAT = 100
        const { alice, bob } = await joined('edit', { live: { pause: 50, heartbeat: HEARTBEAT, liveFor: LIVE_FOR } })
        const aliceKey = shareOf(alice.editor)!.state!.share.device.id
        await persistenceOf(alice.editor)!.loadFile('notes/plan.md') // (on it)
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await until([alice, bob], () => caretsIn(bob).includes(aliceKey))
        // Alice opens another note of hers (outside the share).
        await alice.vault.fs.writeFile('notes/other.md', '# Other\n\nHers alone.\n')
        await persistenceOf(alice.editor)!.loadFile('notes/other.md')
        const awayNow = () => liveOf(bob.editor)!.people().find((p) => p.key === aliceKey)?.away === true && !caretsIn(bob).includes(aliceKey)
        await waitFor(awayNow, 3000)
        // Twice the liveness window, sampled at every heartbeat of Bob's
        // (the heartbeats and the share's syncs go on meanwhile). It was
        // 32 s of the 30 s window, sampled every 2 s.
        const samples: boolean[] = []
        for (let i = 0; i < (2 * LIVE_FOR) / HEARTBEAT + 2; i++) {
            await beats(bob, 1)
            samples.push(awayNow())
        }
        expect(samples.every(Boolean), JSON.stringify(samples)).toBe(true)
        // Back: here at once.
        await persistenceOf(alice.editor)!.loadFile('notes/plan.md')
        await waitFor(() => liveOf(bob.editor)!.people().find((p) => p.key === aliceKey)?.away === false, 6000)
    }, 30_000)
})

describe('A fence’s field, for a joiner', () => {
    const FENCED = ['---', 'id: plan-1', '---', '', '# Plan', '', 'First paragraph.', '', '```ts', 'const a = 1', '```', '', 'Second paragraph.'].join('\n')

    async function fenced(rights: 'comment' | 'edit') {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': FENCED })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights })
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready, 6000)
        return { alice, bob }
    }

    /** `query` typed into the fence's own field. */
    async function inFenceField(p: Person, query: string) {
        const input = p.container.querySelector('.ezco-mde-body .cm-editor .cm-toolbar-input') as HTMLInputElement
        await userEvent.click(input)
        await waitFor(() => document.activeElement === input, 2000)
        await userEvent.keyboard('{Control>}a{/Control}')
        await userEvent.keyboard(query)
        await frames(3)
        return () => [...input.closest('.cm-editor')!.querySelectorAll('.cm-search-result-label')].map((row) => row.firstChild?.textContent?.trim() ?? '')
    }

    // Reconciled with the live-components stream (its item 5a, decision
    // (i)): live, a fence is detached (its name only; nothing is read or
    // written), so a commenter naming one makes a suggestion, a proposed
    // file the sharer accepts or not. The field offers the name; nothing
    // reaches any store.
    it('Can comment, live: a name given in the field names the fence only (a suggestion), no file written', async () => {
        const { alice, bob } = await fenced('comment')
        const rows = await inFenceField(bob, 'proposed.ts')
        await waitFor(() => rows().some((r) => /^Create new file/.test(r)), 3000).catch(() => {
            throw new Error(JSON.stringify(rows()))
        })
        await userEvent.keyboard('{Enter}')
        await waitFor(() => /```proposed\.ts/.test(text(bob)), 4000)
        // (Was an 800 ms sleep: any write the naming made has landed.)
        await quiet([alice, bob])
        const store = [...bob.stores.values()][0]
        expect(await store.exists('proposed.ts').catch(() => false)).toBe(false)
        expect(await bob.vault.fs.exists('proposed.ts').catch(() => false)).toBe(false)
        expect(await alice.vault.fs.exists('proposed.ts').catch(() => false)).toBe(false)
    }, 30_000)

    it('Can edit: the naming commands are offered as ever', async () => {
        const { bob } = await fenced('edit')
        const rows = await inFenceField(bob, 'other.ts')
        await waitFor(() => rows().some((r) => /^(Create new file|Save as)/.test(r)), 3000).catch(() => {
            throw new Error(JSON.stringify(rows()))
        })
        expect(rows().some((r) => r.startsWith('No file can be named here'))).toBe(false)
    }, 30_000)
})
