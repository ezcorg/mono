// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryVfs } from '@joinezco/storage'
import { Vault, deviceKey, makeGrant, parseShareLink, type DeviceKey } from '@joinezco/vault'
import { createEditor } from '../index'
import * as A from '@automerge/automerge/slim'
import { frames, getMarkdownContent, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { settingsOf } from '../settings'
import { reservingBrowser } from '../keys'
import { shareOf } from './share'
import { authorOf, hueOf, keyOf, keyOfAddress, liveOf, liveSigner, shortKey } from './live'
import { statusText } from './status'
import { ed25519Signer, initLive } from './sync-plugin'

/**
 * Sharing and live mode through the editor's options, as a person uses
 * them: the share dialog by keyboard, joining from the link, the status
 * line's states, two and three editors live over a memory network (the
 * transport a share replicates on), every character attributed, a
 * commenter's change held until a contributor accepts it, a change without
 * a grant refused and never forwarded, the tint, and the history kept
 * across leaving and coming back.
 */

const { NOTE, person, shared, join, until, quiet, insert, palette, text } = harnessFor()

// A link's peer address names the key a live connection's `remote` is:
// keyed by the address, a link's host was a holder of its own, connected to
// again on every heartbeat (m4-load.md).
describe('A peer address', () => {
    it('names its key, whatever its transport', () => {
        const key = 'uMKQSt2s6o7PtTbF7tiL4-0jHn0R15OIpE4jSPwChbI'
        expect(keyOfAddress(key)).toBe(key)
        expect(keyOfAddress(`ws:${key}`)).toBe(key)
        expect(keyOfAddress(`memory:${key}`)).toBe(key)
        // iroh's address names the endpoint id, the key's bytes in hex.
        const hex = Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
        expect(hex).toHaveLength(64)
        expect(keyOfAddress(`iroh:${hex};relay=https://use1-1.relay.n0.iroh.iroh.link./`)).toBe(key)
    })
})

describe('The share dialog', () => {
    it('is driven by the keyboard: what, who may, Enter for the link; the link opens the note elsewhere', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        // The palette: ⇧⌘P, the command's name, Enter.
        alice.editor.commands.focus()
        await waitFor(() => alice.editor.view.hasFocus(), 2000)
        await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
        await userEvent.keyboard('Share this')
        await waitFor(() => !!document.querySelector('.cm-search-results'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog'), 2000)
        const dialog = document.querySelector('.ezco-mde-share-dialog') as HTMLElement
        // The chrome's surface and face.
        expect(dialog.classList.contains('ezco-mde-context-menu')).toBe(true)
        expect(getComputedStyle(dialog).fontSize).toBe('13px')
        await waitFor(() => dialog.contains(document.activeElement), 1000)
        const checked = (group: number) => dialog.querySelectorAll('[role="radiogroup"]')[group].querySelector('[aria-checked="true"]')?.textContent
        expect(checked(0)).toContain('This note')
        await userEvent.keyboard('{ArrowDown}')
        expect(checked(0)).toContain('With the notes it links to')
        await userEvent.keyboard('{ArrowUp}')
        await userEvent.keyboard('{Tab}')
        expect(dialog.querySelectorAll('[role="radiogroup"]')[1].contains(document.activeElement)).toBe(true)
        // The least a link lets its holder do, by default.
        expect(checked(1)).toContain('Can read')
        await userEvent.keyboard('{ArrowDown}')
        expect(checked(1)).toContain('Can comment')
        await userEvent.keyboard('{ArrowDown}')
        expect(checked(1)).toContain('Can edit')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!dialog.querySelector('.ezco-mde-share-link'), 5000)
        const field = dialog.querySelector('.ezco-mde-share-link') as HTMLInputElement
        expect(document.activeElement).toBe(field)
        expect(field.selectionStart).toBe(0)
        expect(field.selectionEnd).toBe(field.value.length)
        const link = parseShareLink(field.value)!
        expect(link).toMatchObject({ v: 1, rights: 'edit', peers: [`memory:${alice.device.id}`], open: 'notes/plan.md' })
        expect(link.share).toBe(shareOf(alice.editor)!.state!.share.id)
        await userEvent.keyboard('{Escape}')
        expect(document.querySelector('.ezco-mde-share-dialog')).toBeNull()

        // Bob opens it from his palette's "Open share link…".
        const bob = await person('bob')
        bob.editor.commands.focus()
        await waitFor(() => bob.editor.view.hasFocus(), 2000)
        await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
        await userEvent.keyboard('Open share')
        await waitFor(() => !!document.querySelector('.cm-search-results'), 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => document.activeElement?.classList.contains('ezco-mde-share-link') === true, 2000)
        ;(document.activeElement as HTMLInputElement).value = field.value
        await userEvent.keyboard('{Enter}')
        await waitFor(() => text(bob).includes('First paragraph.'), 6000)
        expect(text(bob)).toBe(NOTE)
    })
})

describe('The sync status', () => {
    it('waits for a peer, then says who the note is synced with and when (no hash)', async () => {
        const { alice, link } = await shared()
        const part = () => alice.container.querySelector('.ezco-mde-live-status') as HTMLElement | null
        await waitFor(() => !!part() && !part()!.hidden, 2000)
        expect(statusText(alice.editor)).toBe('waiting for a peer')
        expect(part()!.dataset.state).toBe('waiting')
        expect(part()!.title).toBe('waiting for a peer')
        const bob = await join('bob', link)
        await waitFor(() => /^synced with 1 peer · just now$/.test(statusText(alice.editor) ?? ''), 4000).catch(() => { throw new Error('alice: ' + statusText(alice.editor) + ' bob: ' + statusText(bob.editor)) })
        await waitFor(() => /^synced with 1 peer/.test(statusText(bob.editor) ?? ''), 4000)
        await waitFor(() => part()!.dataset.state === 'synced', 2000)
        // Comments are written as the device key, the host naming nobody.
        expect((alice.editor.extensionManager.extensions.find((e) => e.name === 'comments')?.options as { author?: string }).author).toBe(shortKey(alice.device.id))
        // An editor with nothing shared shows nothing.
        const carol = await person('carol', { 'notes/plan.md': NOTE })
        expect(statusText(carol.editor)).toBeNull()
        expect((carol.container.querySelector('.ezco-mde-live-status') as HTMLElement | null)?.hidden ?? true).toBe(true)
    })
})

describe('Live mode', () => {
    it('two editors converge on concurrent edits, every character attributed', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        insert(alice, ' Alpha.', 'First paragraph.')
        insert(bob, ' Beta.', 'Second paragraph.')
        await until([alice, bob], () => text(alice).includes('Beta.') && text(bob).includes('Alpha.')).catch(() => {
            const a = liveOf(alice.editor)!.session!, b = liveOf(bob.editor)!.session!
            throw new Error(JSON.stringify({ alice: text(alice), bob: text(bob), ap: a.peers().length, bp: b.peers().length, ar: a.rejected, br: b.rejected, ah: a.heads(), bh: b.heads(), as: a.suggestions().length, bs: b.suggestions().length }))
        })
        expect(text(alice)).toBe(text(bob))
        expect(text(alice)).toContain('First paragraph. Alpha.')
        expect(text(alice)).toContain('Second paragraph. Beta.')
        for (const p of [alice, bob]) {
            const session = liveOf(p.editor)!.session!
            expect(session.authorAt(after(p.editor, 'Alpha') - 1)?.author).toBe(authorOf(alice.device.id))
            expect(session.authorAt(after(p.editor, 'Beta') - 1)?.author).toBe(authorOf(bob.device.id))
            expect(session.authorAt(after(p.editor, 'First') - 1)?.author).toBe(authorOf(alice.device.id))
        }
        // In live mode: verified (no hash: there is no history to look it up in).
        await waitFor(() => /live · verified$/.test(statusText(alice.editor) ?? ''), 2000)
        // The file is written by the sharer alone.
        expect(liveOf(alice.editor)!.owner()).toBe(true)
        expect(liveOf(bob.editor)!.owner()).toBe(false)
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('Beta.'), 4000)
        // One writer, so no conflict copy anywhere.
        expect(alice.vault.paths().filter((path) => /conflict/.test(path))).toEqual([])
    })

    it('holds a commenter’s change as a suggestion until a contributor accepts it, still the commenter’s', async () => {
        await initLive()
        const { alice } = await shared('edit')
        const share = shareOf(alice.editor)!.state!.share
        const { shareLink } = await import('@joinezco/vault')
        const commentLink = await shareLink(share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' })
        const editLink = shareOf(alice.editor)!.state!.link!
        const bob = await join('bob', editLink)
        const carol = await join('carol', commentLink)
        for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
        insert(carol, ' Carol suggests.', 'Second paragraph.')
        await until([alice, bob, carol], () => liveOf(alice.editor)!.session!.suggestions().length === 1 && liveOf(bob.editor)!.session!.suggestions().length === 1).catch(() => {
            const s = (p: Person) => liveOf(p.editor)!.session!
            throw new Error(JSON.stringify({ texts: [text(alice), text(bob), text(carol)], sug: [s(alice).suggestions().length, s(bob).suggestions().length], rej: [s(alice).rejected, s(bob).rejected], peers: [s(alice).peers().length, s(bob).peers().length, s(carol).peers().length], heads: [s(alice).heads(), s(carol).heads()] }))
        })
        // Held beside the document: not in Alice's or Bob's.
        expect(text(alice)).not.toContain('Carol suggests.')
        expect(text(bob)).not.toContain('Carol suggests.')
        const [suggestion] = liveOf(alice.editor)!.session!.suggestions()
        expect(keyOf(suggestion.author!)).toBe(carol.device.id)
        // What it would do, read from a fork.
        expect(getMarkdownContent(alice.editor).length).toBeLessThan((alice.editor.storage as any).markdown.serializer.serialize(liveOf(alice.editor)!.session!.suggested(suggestion.hash)!).length)
        // Shown as a workspace: Alice (a contributor) sees the insertion and a
        // bar to accept or reject it; Carol sees her own text pending.
        await waitFor(() => !!alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins'), 2000)
        expect(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins')!.textContent).toBe(' Carol suggests.')
        // Its controls: ✓ and ×, glyphs, titled, beside the insertion's end.
        const aliceBar = alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls') as HTMLElement
        expect([...aliceBar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([`Accept suggestion by ${liveOf(alice.editor)!.nameOf(carol.device.id)}`, 'Reject'])
        expect([...aliceBar.querySelectorAll('button')].every((b) => !!b.querySelector('svg') && b.textContent === '')).toBe(true)
        expect(getComputedStyle(aliceBar).fontSize).toBe('13px')
        // Inside the insertion, after its last word, held to it (one
        // unit: the pill never wraps onto a line of its own).
        const ins = alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins')!
        expect(ins.contains(aliceBar)).toBe(true)
        const tail = aliceBar.parentElement!
        expect(tail.classList.contains('ezco-mde-suggestion-tail')).toBe(true)
        expect(tail.textContent).toBe('suggests.')
        expect(getComputedStyle(tail).whiteSpace).toBe('nowrap')
        const word = document.createRange()
        word.selectNodeContents(tail.firstChild!)
        const wordRect = word.getBoundingClientRect()
        const barRect = aliceBar.getBoundingClientRect()
        expect(barRect.left - wordRect.right).toBeGreaterThanOrEqual(0)
        expect(barRect.left - wordRect.right).toBeLessThan(12)
        expect(Math.abs((barRect.top + barRect.bottom) / 2 - (wordRect.top + wordRect.bottom) / 2)).toBeLessThan(wordRect.height / 2)
        await waitFor(() => !!carol.editor.view.dom.querySelector('.ezco-mde-suggestion-pending'), 2000)
        expect(carol.editor.view.dom.querySelector('.ezco-mde-suggestion-pending')!.textContent).toContain('Carol suggests.')
        // Hers to withdraw (own-suggestions.ts), nothing to accept.
        expect(carol.editor.view.dom.querySelector('.ezco-mde-suggestion-controls button')).toBeNull()
        expect(carol.editor.view.dom.querySelector('.ezco-mde-suggestion-withdraw .is-withdraw')).not.toBeNull()
        // Alice accepts by the keyboard: ↓ from the paragraph's end to the
        // bar, Enter on Accept; in her document, then in Bob's by her change.
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'Second paragraph.'))
        await frames()
        await userEvent.keyboard('{ArrowDown}')
        await waitFor(() => (document.activeElement as HTMLElement | null)?.classList.contains('is-accept') === true, 1000)
        await userEvent.keyboard('{Enter}')
        await until([alice, bob, carol], () => text(alice).includes('Carol suggests.') && text(bob).includes('Carol suggests.'))
        for (const p of [alice, bob]) {
            expect(liveOf(p.editor)!.session!.authorAt(after(p.editor, 'Carol') - 1)?.author).toBe(authorOf(carol.device.id))
            expect(liveOf(p.editor)!.session!.suggestions()).toEqual([])
        }
        // Carol's is no longer pending once a contributor's change took it.
        await until([carol], () => !carol.editor.view.dom.querySelector('.ezco-mde-suggestion-pending'))
        await until([alice], () => !alice.editor.view.dom.querySelector('.ezco-mde-suggestion-ins'))
    })

    it('refuses a change by a key without a grant, and an unsigned one, and never forwards them', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        const carol = await join('carol', link)
        for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
        await until([alice, bob, carol], () => text(alice) === text(bob) && text(bob) === text(carol))
        // Mallory: a key of her own, no grant; her change made on the note's
        // history, signed by her, naming the auth head; and one unsigned.
        const mallory = deviceKey()
        const history = A.applyChanges(A.init<any>(), liveOf(alice.editor)!.session!.save().map((c) => c.bytes))[0]
        const forged = A.change(A.clone(history, { author: authorOf(mallory.id) } as any), { message: `auth:${shareOf(alice.editor)!.state!.share.auth.head()}` }, (d: any) => A.splice(d, ['text'], 8, 0, 'FORGED '))
        const bytes = A.getLastLocalChange(forged)!
        const hash = A.decodeChange(bytes).hash
        const signature = await liveSigner(mallory).sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16))))
        const unsignedDoc = A.change(A.clone(history, { author: authorOf(mallory.id) } as any), (d: any) => A.splice(d, ['text'], 8, 0, 'UNSIGNED '))
        // Into Alice's session over a port of its own (as if a holder relayed it).
        const { port1, port2 } = new MessageChannel()
        liveOf(alice.editor)!.session!.connect(port1)
        port2.postMessage({ v: 1, doc: 'plan-1', t: 'changes', changes: [{ bytes, signature }, { bytes: A.getLastLocalChange(unsignedDoc)!, signature: null }] })
        await waitFor(() => liveOf(alice.editor)!.session!.rejected.length >= 2, 3000)
        // Her status line says so.
        await waitFor(() => statusText(alice.editor)?.includes(`provenance broken: a change by ${shortKey(mallory.id)} without a grant`) === true, 2000)
        // And neither reached Bob or Carol.
        await until([alice, bob, carol], () => true)
        for (const p of [alice, bob, carol]) {
            expect(text(p)).not.toContain('FORGED')
            expect(text(p)).not.toContain('UNSIGNED')
        }
        for (const p of [bob, carol]) expect(liveOf(p.editor)!.session!.save().map((c) => A.decodeChange(c.bytes).hash)).not.toContain(hash)
    })

    it('rejects a suggestion from its bar: dropped here, the note unchanged', async () => {
        await initLive()
        const { alice } = await shared('edit')
        const share = shareOf(alice.editor)!.state!.share
        const { shareLink } = await import('@joinezco/vault')
        const carol = await join('carol', await shareLink(share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' }))
        for (const p of [alice, carol]) await liveOf(p.editor)!.start()
        await waitFor(() => liveOf(carol.editor)!.session!.ready, 6000)
        insert(carol, ' Not this.', 'First paragraph.')
        await until([alice, carol], () => !!alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls'))
        const reject = alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls .is-reject') as HTMLElement
        await userEvent.click(reject)
        await waitFor(() => !alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls'), 2000)
        expect(text(alice)).not.toContain('Not this.')
        expect(liveOf(alice.editor)!.session!.suggestions()[0].dropped).toBe(true)
        // Still dropped after leaving live mode and coming back (the sidecar keeps it).
        await liveOf(alice.editor)!.stop()
        await liveOf(alice.editor)!.start()
        await until([alice, carol], () => liveOf(alice.editor)!.session!.suggestions().length === 1 && liveOf(alice.editor)!.session!.suggestions()[0].dropped)
        expect(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-controls')).toBeNull()
    })

    it('draws each peer’s caret with its name, in its hue, and takes it away when the peer leaves', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        // Bob puts his caret after "First".
        bob.editor.commands.focus()
        const at = after(bob.editor, 'First')
        bob.editor.commands.setTextSelection(at)
        const near = () => {
            const dom = alice.editor.view.dom.querySelector('.ezco-mde-presence') as HTMLElement | null
            return !!dom && Math.abs(dom.getBoundingClientRect().left - alice.editor.view.coordsAtPos(after(alice.editor, 'First')).left) < 4
        }
        await until([alice, bob], near)
        const caret = alice.editor.view.dom.querySelector('.ezco-mde-presence') as HTMLElement
        expect(caret.dataset.author).toBe(bob.device.id)
        expect(caret.dataset.authorHue).toBe(String(hueOf(bob.device.id)))
        expect(caret.querySelector('.ezco-mde-presence-name')!.textContent).toBe(shortKey(bob.device.id))
        // Where Bob's caret is, in Alice's note: after "First".
        const want = alice.editor.view.coordsAtPos(after(alice.editor, 'First'))
        const got = caret.getBoundingClientRect()
        expect(Math.abs(got.left - want.left)).toBeLessThan(4)
        expect(getComputedStyle(caret.querySelector('.ezco-mde-presence-bar')!).borderLeftWidth).toBe('2px')
        expect(liveOf(alice.editor)!.carets().map((c) => c.key)).toEqual([bob.device.id])
        // Bob leaves live mode: his caret goes.
        await liveOf(bob.editor)!.stop()
        await waitFor(() => !alice.editor.view.dom.querySelector('.ezco-mde-presence'), 4000)
    })

    it('tints each writer’s text when asked, and names them on hover', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        insert(bob, ' Bob wrote this.', 'First paragraph.')
        await until([alice, bob], () => text(alice).includes('Bob wrote this.'))
        const tinted = () => [...alice.editor.view.dom.querySelectorAll('.ezco-mde-author')] as HTMLElement[]
        expect(tinted()).toEqual([])
        // "Show who wrote what", from the palette.
        await palette(alice, 'Show who wrote')
        await waitFor(() => tinted().length > 0, 3000).catch(() => {
            throw new Error(JSON.stringify({ setting: settingsOf(alice.editor)!.get('live.showAuthors'), results: [...document.querySelectorAll('.cm-search-results *')].map((e) => e.textContent).slice(0, 5), runs: liveOf(alice.editor)!.session!.authorsBetween(0, alice.editor.state.doc.content.size).length }))
        })
        const bobs = tinted().find((span) => span.textContent?.includes('Bob wrote this.'))!
        expect(bobs.dataset.author).toBe(bob.device.id)
        expect(bobs.dataset.authorHue).toBe(String(hueOf(bob.device.id)))
        expect(getComputedStyle(bobs).backgroundColor).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
        const alices = tinted().find((span) => span.textContent?.includes('First paragraph.'))!
        expect(alices.dataset.author).toBe(alice.device.id)
        // The card, on hover.
        await userEvent.hover(bobs)
        await waitFor(() => !!document.querySelector('.ezco-mde-author-card'), 2000)
        expect(document.querySelector('.ezco-mde-author-card-name')?.textContent).toBe(shortKey(bob.device.id))
        // Off again.
        await settingsOf(alice.editor)!.set('live.showAuthors', false)
        await waitFor(() => tinted().length === 0, 2000)
    })

    it('keeps the history across leaving and coming back (the sidecar)', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        insert(bob, ' Bob was here.', 'Second paragraph.')
        await until([alice, bob], () => text(alice).includes('Bob was here.'))
        const changes = liveOf(alice.editor)!.session!.save().length
        await liveOf(alice.editor)!.stop()
        expect(liveOf(alice.editor)!.live).toBe(false)
        // The sidecar in the share's store: each change and its signature.
        const store = shareOf(alice.editor)!.state!.share.store
        const files = (await store.readDir('.vault/live/plan-1')).map(([name]) => name)
        expect(files.filter((name) => name.endsWith('.change')).length).toBeGreaterThanOrEqual(changes)
        expect(files.filter((name) => name.endsWith('.sig')).length).toBeGreaterThanOrEqual(changes)
        await liveOf(alice.editor)!.start()
        await waitFor(() => liveOf(alice.editor)!.session!.ready, 4000)
        expect(liveOf(alice.editor)!.session!.save().length).toBeGreaterThanOrEqual(changes)
        expect(liveOf(alice.editor)!.session!.authorAt(after(alice.editor, 'Bob was') - 1)?.author).toBe(authorOf(bob.device.id))
    })
})

// ==============================================================================
// From the review: the writer leaving, re-entry, late and expired records,
// readers, the dialog's Escape, live without a share, forwarding
// ==============================================================================

/** A change on the note's history by `signer` (a device key), signed, with `message`. */
async function changeBy(from: Person, device: DeviceKey, words: string, message: string, time?: number) {
    const history = A.applyChanges(A.init<any>(), liveOf(from.editor)!.session!.save().map((c) => c.bytes))[0]
    const doc = A.change(A.clone(history, { author: authorOf(device.id) } as any), { message, ...(time !== undefined ? { time } : {}) }, (d: any) => A.splice(d, ['text'], 8, 0, words))
    const bytes = A.getLastLocalChange(doc)!
    const hash = A.decodeChange(bytes).hash
    const signature = await liveSigner(device).sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16))))
    return { bytes, hash, signature }
}

/** Changes sent straight into `p`'s session over a port of their own. */
function inject(p: Person, changes: { bytes: Uint8Array; signature: Uint8Array | null }[]) {
    const { port1, port2 } = new MessageChannel()
    liveOf(p.editor)!.session!.connect(port1)
    port2.postMessage({ v: 1, doc: 'plan-1', t: 'changes', changes })
}

describe('Live mode, as the review asked', () => {
    it('keeps one writer when the sharer leaves: the others still converge, and exactly one of them writes', async () => {
        await initLive()
        const { alice, link } = await shared('edit')
        const bob = await join('bob', link)
        const carol = await join('carol', link)
        for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
        await until([alice, bob, carol], () => [alice, bob, carol].every((p) => liveOf(p.editor)!.session!.livePeers().length === 2))
        expect([alice, bob, carol].map((p) => liveOf(p.editor)!.owner())).toEqual([true, false, false])
        // Alice leaves.
        await liveOf(alice.editor)!.stop()
        insert(bob, ' Bob after Alice.', 'First paragraph.')
        insert(carol, ' Carol after Alice.', 'Second paragraph.')
        await until([bob, carol], () => text(bob).includes('Carol after Alice.') && text(carol).includes('Bob after Alice.'))
        expect(text(bob)).toBe(text(carol))
        await waitFor(() => liveOf(bob.editor)!.session!.livePeers().length === 1, 3000)
        const owners = [bob, carol].map((p) => liveOf(p.editor)!.owner())
        expect(owners.filter(Boolean)).toHaveLength(1)
        expect(liveOf([bob, carol][owners.indexOf(true)].editor)!.owner()).toBe([bob.device.id, carol.device.id].sort()[0] === [bob, carol][owners.indexOf(true)].device.id)
    })

    it('takes in an edit made to the file while not live, on coming back', async () => {
        await initLive()
        const { alice } = await shared()
        await liveOf(alice.editor)!.start()
        await waitFor(() => liveOf(alice.editor)!.session!.ready, 3000)
        insert(alice, ' Live.', 'First paragraph.')
        await until([alice], () => text(alice).includes('Live.'))
        const store = shareOf(alice.editor)!.state!.share.store
        await liveOf(alice.editor)!.stop()
        // The history, and the file's version when live mode was left.
        const sidecar = (await store.readDir('.vault/live/plan-1')).map(([n]) => n)
        expect(sidecar.filter((n) => n.endsWith('.change')).length).toBe(2)
        expect(JSON.parse(await store.readFile('.vault/live/plan-1/state.json')).version).toMatch(/^[0-9a-f]{64}$/)
        // A plain edit, saved as ever.
        insert(alice, ' Plain.', 'Second paragraph.')
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('Plain.'), 4000)
        await liveOf(alice.editor)!.start()
        await until([alice], () => text(alice).includes('Plain.') && !!liveOf(alice.editor)!.session!.read() && getMarkdownContent(alice.editor) === (alice.editor.storage as any).markdown.serializer.serialize(liveOf(alice.editor)!.session!.read()))
        expect(text(alice)).toContain('First paragraph. Live.')
        expect(text(alice)).toContain('Second paragraph. Plain.')
        // The import is a change of Alice's, its message naming the version it came from.
        const imported = liveOf(alice.editor)!.session!.save().map((c) => A.decodeChange(c.bytes)).find((c) => /import:/.test(c.message ?? ''))
        if (!imported) throw new Error(JSON.stringify(liveOf(alice.editor)!.session!.save().map((c) => A.decodeChange(c.bytes).message)))
        expect(liveOf(alice.editor)!.session!.authorAt(after(alice.editor, 'Plain') - 1)?.hash).toBe(imported!.hash)
        // And the file stays what the note says.
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('Plain.'), 2000)
    })

    it('waits for an auth record that has not arrived, then applies the change', async () => {
        await initLive()
        const { alice } = await shared()
        await liveOf(alice.editor)!.start()
        await waitFor(() => liveOf(alice.editor)!.session!.ready, 3000)
        const share = shareOf(alice.editor)!.state!.share
        const dave = deviceKey()
        const grant = makeGrant(share.secrets.contribute!, { subject: dave.id, role: 'contribute', prev: share.auth.head(), time: Date.now() })
        const change = await changeBy(alice, dave, 'LATE ', `auth:${share.auth.head()} grant:${grant.id}`)
        inject(alice, [change])
        await waitFor(() => /1 change waiting/.test(statusText(alice.editor) ?? ''), 3000)
        expect(text(alice)).not.toContain('LATE')
        // The record arrives (as a sync would bring it).
        await share.auth.add(grant)
        ;(shareOf(alice.editor) as unknown as { notify(): void }).notify()
        await until([alice], () => text(alice).includes('LATE'))
        expect(liveOf(alice.editor)!.session!.rejected).toEqual([])
    })

    it('judges expiry by its own clock: a backdated change under an expired grant is refused', async () => {
        await initLive()
        const { alice } = await shared()
        await liveOf(alice.editor)!.start()
        await waitFor(() => liveOf(alice.editor)!.session!.ready, 3000)
        const share = shareOf(alice.editor)!.state!.share
        const eve = deviceKey()
        const issued = Date.now() - 10 * 60_000
        const grant = makeGrant(share.secrets.contribute!, { subject: eve.id, role: 'contribute', expiry: Date.now() - 60_000, prev: share.auth.head(), time: issued })
        expect(await share.auth.add(grant)).toBeNull()
        // Dated before the expiry by Eve's clock.
        const change = await changeBy(alice, eve, 'BACKDATED ', `auth:${share.auth.head()} grant:${grant.id}`, Math.floor((issued + 60_000) / 1000))
        inject(alice, [change])
        await waitFor(() => liveOf(alice.editor)!.session!.rejected.some((r) => r.hash === change.hash), 3000)
        expect(text(alice)).not.toContain('BACKDATED')
    })

    it('a reader’s live note takes no typing, says so, and the sharer refuses a reader’s change', async () => {
        await initLive()
        const { alice } = await shared()
        const share = shareOf(alice.editor)!.state!.share
        const readLink = await (await import('@joinezco/vault')).shareLink(share, { rights: 'read', peers: [alice.transport.address], open: 'notes/plan.md' })
        const dave = await join('dave', readLink)
        await liveOf(alice.editor)!.start()
        await liveOf(dave.editor)!.start()
        await waitFor(() => liveOf(dave.editor)!.session!.ready, 6000)
        expect(dave.editor.view.editable).toBe(false)
        expect(dave.editor.view.dom.getAttribute('contenteditable')).toBe('false')
        const before = text(dave)
        dave.editor.view.dom.focus()
        await userEvent.keyboard('typed')
        expect(text(dave)).toBe(before)
        await waitFor(() => /read only/.test(statusText(dave.editor) ?? ''), 2000)
        // A change made by Dave's key anyway, signed by it: refused, and said.
        const change = await changeBy(alice, dave.device, 'READER ', `auth:${share.auth.head()}`)
        inject(alice, [change])
        await waitFor(() => statusText(alice.editor)?.includes(`a change by ${shortKey(dave.device.id)} who may not edit was refused`) === true, 3000)
        expect(text(alice)).not.toContain('READER')
    })

    it('closes the share dialog on Escape, the caret back in the note', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await palette(alice, 'Share this')
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog'), 2000)
        await waitFor(() => document.querySelector('.ezco-mde-share-dialog')!.contains(document.activeElement), 1000)
        await userEvent.keyboard('{Escape}')
        expect(document.querySelector('.ezco-mde-share-dialog')).toBeNull()
        await waitFor(() => alice.editor.view.hasFocus(), 1000)
        expect(shareOf(alice.editor)!.state).toBeNull()
    })

    it('runs without a share: one replica, its own signer, the history beside the note', async () => {
        await initLive()
        const signer = await ed25519Signer()
        const container = document.createElement('div')
        document.body.append(container)
        const vault = await Vault.open(memoryVfs({ 'note.md': NOTE }))
        const editor = createEditor({ element: container, fs: { fs: vault.fs, filepath: 'note.md', autoSave: true }, live: { signer, pause: 50 } })
        try {
            await frames(3)
            await waitFor(() => getMarkdownContent(editor).includes('First'), 3000)
            await liveOf(editor)!.start()
            editor.view.dispatch(editor.state.tr.insertText(' Alone.', after(editor, 'First paragraph.')))
            await waitFor(async () => {
                await liveOf(editor)!.session!.flush()
                await liveOf(editor)!.session!.settled()
                return (await vault.fs.readDir('.vault/live/plan-1').catch(() => [])).some(([name]) => name.endsWith('.sig'))
            }, 3000)
            expect(liveOf(editor)!.owner()).toBe(true)
            expect(liveOf(editor)!.session!.authorAt(after(editor, 'Alone') - 1)?.author).toBe(signer.id)
            await waitFor(async () => (await vault.fs.readFile('note.md')).includes('Alone.'), 3000)
            expect(statusText(editor)).toBe('live · verified')
        } finally {
            liveOf(editor)?.session?.destroy()
            editor.destroy()
            container.remove()
            vault.close()
        }
    })

    it('forwards only what it applied: a forged change injected at one peer never reaches the third', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        const carol = await join('carol', link)
        for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
        const mallory = deviceKey()
        const forged = await changeBy(alice, mallory, 'FORGED ', `auth:${shareOf(bob.editor)!.state!.share.auth.head()}`)
        inject(bob, [forged])
        insert(bob, ' Real.', 'First paragraph.')
        await until([alice, bob, carol], () => text(alice).includes('Real.') && text(carol).includes('Real.'))
        await waitFor(() => liveOf(bob.editor)!.session!.rejected.some((r) => r.hash === forged.hash), 2000)
        for (const p of [alice, bob, carol]) expect(text(p)).not.toContain('FORGED')
        for (const p of [alice, carol]) expect(liveOf(p.editor)!.session!.save().map((c) => A.decodeChange(c.bytes).hash)).not.toContain(forged.hash)
    })
})

describe('The palette’s live commands', () => {
    /** The palette's rows for `query`, opened by ⇧⌘P in `p`'s editor and typed. */
    async function rows(p: Person, query: string): Promise<string[]> {
        p.editor.commands.focus()
        await frames()
        await userEvent.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
        const input = p.container.querySelector('.cm-toolbar-input') as HTMLInputElement
        await waitFor(() => document.activeElement === input, 2000)
        await userEvent.keyboard(query)
        await waitFor(() => p.container.querySelectorAll('.cm-search-results .cm-search-result').length > 0, 2000)
        return [...p.container.querySelectorAll('.cm-search-results .cm-search-result')].map((row) => row.textContent ?? '')
    }

    it('offers one of “Edit live” and “Stop editing live”, by state, each time it opens', async () => {
        await initLive()
        const { alice } = await shared()
        const live = (list: string[]) => list.filter((row) => /Edit live|Stop editing live/.test(row)).map((row) => (/Stop editing live/.test(row) ? 'Stop editing live' : 'Edit live'))
        expect(live(await rows(alice, 'live'))).toEqual(['Edit live'])
        // Enter on it: live.
        await userEvent.keyboard('{Escape}')
        await palette(alice, 'Edit live')
        await waitFor(() => liveOf(alice.editor)!.live, 3000)
        expect(live(await rows(alice, 'live'))).toEqual(['Stop editing live'])
        await userEvent.keyboard('{Escape}')
        await palette(alice, 'Stop editing')
        await waitFor(() => !liveOf(alice.editor)!.live, 3000)
        expect(live(await rows(alice, 'live'))).toEqual(['Edit live'])
        await userEvent.keyboard('{Escape}')
    })
})

describe('Live by default (`live.auto`)', () => {
    /** Alice makes an edit link from her dialog, Bob opens it from his: by keys. */
    async function shareByDialogs(auto = true): Promise<{ alice: Person; bob: Person }> {
        // Each person's settings are in their own vault: chosen in each.
        const choose = async (p: Person) => {
            if (auto) return
            await settingsOf(p.editor)!.ready
            await settingsOf(p.editor)!.set('live.auto', false)
        }
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await choose(alice)
        await palette(alice, 'Share this')
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog'), 2000)
        await waitFor(() => document.querySelector('.ezco-mde-share-dialog')!.contains(document.activeElement), 1000)
        await userEvent.keyboard('{Tab}{ArrowDown}{ArrowDown}{Enter}')
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog .ezco-mde-share-link'), 5000)
        const link = (document.querySelector('.ezco-mde-share-dialog .ezco-mde-share-link') as HTMLInputElement).value
        await userEvent.keyboard('{Escape}')
        const bob = await person('bob')
        await choose(bob)
        await palette(bob, 'Open share')
        await waitFor(() => document.activeElement?.classList.contains('ezco-mde-share-link') === true, 2000)
        ;(document.activeElement as HTMLInputElement).value = link
        await userEvent.keyboard('{Enter}')
        await waitFor(() => text(bob).includes('First paragraph.'), 6000)
        return { alice, bob }
    }

    it('starts live mode when a link is made and when one is opened', async () => {
        await initLive()
        const { alice, bob } = await shareByDialogs()
        await waitFor(() => liveOf(alice.editor)!.live && liveOf(bob.editor)!.live, 4000)
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        // And they edit together.
        insert(bob, ' Live at once.', 'First paragraph.')
        await until([alice, bob], () => text(alice).includes('Live at once.'))
    })

    it('leaves it to “Edit live” when off', async () => {
        await initLive()
        const { alice, bob } = await shareByDialogs(false)
        // (Was a 300 ms sleep: had either gone live by itself, it would have
        // by the time both are quiet.)
        await quiet([alice, bob])
        expect(liveOf(alice.editor)!.live).toBe(false)
        expect(liveOf(bob.editor)!.live).toBe(false)
    })
})

/** A frame, for polling while the clock is mocked (`waitFor` sleeps on
 *  `setTimeout`, which the mocked clock holds). */
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** Until `cond`, asked once a frame (at most `frames` of them). */
async function untilFrames(cond: () => boolean, most = 600): Promise<void> {
    for (let i = 0; i < most; i++) {
        if (cond()) return
        await frame()
    }
    throw new Error('Condition not met within the frames allowed')
}

describe('Live mode’s flush rule', () => {
    /**
     * Alice types `words` at `msPerKey` a key with real keys and never pauses,
     * at the end of the first paragraph; Bob watches. What it cost (Alice's
     * changes, per minute of typing) and how far behind Bob was at worst.
     *
     * The typist's pace is the mocked clock's (operator message m12: no
     * wait is a person's pace): the session's timers and `Date` are
     * vitest's fake ones while Alice types, the clock moved on `msPerKey`
     * between two keys, and after each move whatever it set off (a flush,
     * its signature, the change reaching Bob) waited for on the sessions'
     * state. Bob's lag is measured in that clock.
     */
    async function typeWithoutPause(words: string, msPerKey: number, live: Record<string, number> = {}) {
        await initLive()
        const options = { live: { pause: 750, heartbeat: 400, ...live } }
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', options)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const bob = await person('bob', {}, 'notes/plan.md', options)
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        // Alice's changes (Bob makes none; Automerge names the author on an
        // actor's first change only, so they are counted, not filtered).
        const mine = () => liveOf(alice.editor)!.session!.save().length
        const before = mine()
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'First paragraph.'))
        await frames()
        // Bob's view of what Alice has typed so far: how many of its characters.
        const seen = () => {
            const line = text(bob).split('\n').find((l) => l.startsWith('First paragraph.')) ?? ''
            const got = line.slice('First paragraph.'.length)
            let n = 0
            while (n < got.length && got[n] === words[n]) n++
            return n
        }
        const typedAt: number[] = []
        let worst = 0
        const aliceSession = () => liveOf(alice.editor)!.session!
        const bobSession = () => liveOf(bob.editor)!.session!
        // Delivered: nothing being signed or applied on either side, and Bob
        // holding every change Alice has made.
        const delivered = () => !aliceSession().busy() && !bobSession().busy() && bobSession().changeCount() === aliceSession().changeCount()
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
        let typing = 0
        try {
            const started = Date.now()
            for (const ch of words) {
                await userEvent.keyboard(ch === ' ' ? ' ' : ch)
                typedAt.push(Date.now())
                // What the key set off at once (a word's end makes a change).
                await untilFrames(delivered)
                // How long the oldest character Bob has not got has waited.
                const n = seen()
                if (n < typedAt.length) worst = Math.max(worst, Date.now() - typedAt[n])
                // The typist's next key comes `msPerKey` later on the mocked
                // clock; what that time sets off (the pause, maxWait) is let
                // run and delivered before it.
                vi.advanceTimersByTime(msPerKey)
                await untilFrames(delivered)
                const m = seen()
                if (m < typedAt.length) worst = Math.max(worst, Date.now() - typedAt[m])
            }
            typing = Date.now() - started
        } finally {
            vi.useRealTimers()
        }
        const changes = mine() - before
        await until([alice, bob], () => seen() === words.length)
        // Converged, every character Alice's.
        expect(text(alice)).toBe(text(bob))
        for (const p of [alice, bob]) expect(liveOf(p.editor)!.session!.authorAt(after(p.editor, 'First paragraph.') + 2)?.author).toBe(authorOf(alice.device.id))
        // What a change weighs: Automerge's bytes (and a 64-byte signature).
        const made = liveOf(alice.editor)!.session!.save().slice(before)
        const bytes = Math.round(made.reduce((sum, c) => sum + c.bytes.byteLength, 0) / Math.max(1, made.length))
        return { changes, perMinute: Math.round((changes / typing) * 60_000), worstLagMs: worst, typingMs: typing, bytesPerChange: bytes }
    }

    const PROSE = 'We ship the plan on Monday. Then we write down what went well and what did not, and pick the next thing.'

    // The windows and the typist four times faster than a person (operator
    // message m8: timing windows are knobs): 25 ms a key instead of 100,
    // the pause 188 ms instead of 750, maxWait 500 ms instead of 2 s. The
    // bounds scale with them. (The word-boundary gap, 300 ms, is the
    // session's own and not a host option: at this speed a change comes
    // about every second word rather than every word, still within them.)
    const FAST = { pause: 188, maxWait: 500 }

    it('flushes while typing without a pause: about a change a word, the peer at most ~maxWait behind', async () => {
        const result = await typeWithoutPause(PROSE, 25, FAST)
        console.log('flush rule, prose at 25 ms a key:', JSON.stringify(result))
        expect(result.typingMs).toBeGreaterThan(9000 / 4)
        // Several changes, not one (the old rule made one, after the pause).
        expect(result.changes).toBeGreaterThan(5)
        // About a change a word (21 words), not one a key (105 keys).
        expect(result.changes).toBeLessThanOrEqual(30)
        expect(result.worstLagMs).toBeLessThan(2600 / 4)
    }, 40_000)

    it('keeps a URL one link when a change is made in its middle (a pause there), on both sides', async () => {
        await initLive()
        const note = ['---', 'id: plan-1', '---', '', '# Plan', '', 'First paragraph.', '', '- An item.', '', 'Second paragraph.'].join('\n')
        const { alice, link } = await shared('edit', note)
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        // Bob leaves the list for a line of his own (Enter twice, as a person
        // does) and types a URL there with real keys, pausing in its middle:
        // the part typed so far is a change, the paragraph made from the
        // item with its text, which reaches Alice as a change over more than
        // one block (Tiptap's autolink links the last word of such a change,
        // whether it ended or not).
        bob.editor.commands.setTextSelection(after(bob.editor, 'An item.'))
        bob.editor.commands.focus()
        await frames()
        await userEvent.keyboard('{Enter}{Enter}https://exa')
        await until([alice, bob], () => text(alice).includes('https://exa'))
        expect(liveOf(bob.editor)!.session!.pendingOps()).toBe(0)
        await userEvent.keyboard('mple.org/plan{Enter}')
        await until([alice, bob], () => text(alice).includes('https://example.org/plan'))
        await quiet([alice, bob])
        for (const p of [alice, bob]) {
            // One link, the whole URL its text and its target.
            const links: { text: string; href: string }[] = []
            p.editor.state.doc.descendants((node) => {
                const mark = node.marks.find((m) => m.type.name === 'link')
                if (node.isText && mark) {
                    const last = links[links.length - 1]
                    if (last && last.href === mark.attrs.href) last.text += node.text
                    else links.push({ text: node.text!, href: mark.attrs.href })
                }
            })
            expect(links, p.name).toEqual([{ text: 'https://example.org/plan', href: 'https://example.org/plan' }])
            expect(getMarkdownContent(p.editor), p.name).toMatch(/^<?https:\/\/example\.org\/plan>?$/m)
        }
    })

    it('flushes a run with no word boundary within maxWait', async () => {
        const result = await typeWithoutPause('x'.repeat(60), 25, FAST)
        console.log('flush rule, no spaces at 25 ms a key:', JSON.stringify(result))
        // A second and a half of one long "word": a change every maxWait.
        expect(result.changes).toBeGreaterThanOrEqual(2)
        expect(result.changes).toBeLessThanOrEqual(5)
        expect(result.worstLagMs).toBeLessThan(2600 / 4)
    }, 40_000)
})
