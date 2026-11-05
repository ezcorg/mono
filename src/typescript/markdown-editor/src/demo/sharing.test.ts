// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryNetwork, memoryVfs } from '@joinezco/storage'
import { Vault, parseShareLink } from '@joinezco/vault'
import { createEditor, type MarkdownEditor } from '../lib/editor'
import { liveOf } from '../lib/editor/live/live'
import { shareOf } from '../lib/editor/live/share'
import { statusText } from '../lib/editor/live/status'
import { initLive } from '../lib/editor/live/sync-plugin'
import { reservingBrowser } from '../lib/editor/keys'
import { createTestContainer, frames, getMarkdownContent, waitFor } from '../test/utils'
import { after } from '../test/fixtures/live-edits'
import { sharingNote } from '../example'
import { demoComments, demoDriver, keepLiveChoice, keepShare, keptDevice, keptShare, openPeer, rememberShare, sharingMode, sharingOptions, storesBy, type KeptShare } from './sharing'

/**
 * The demo page's sharing (`App.tsx` with `?peer`), its wiring mounted as
 * the page mounts it but with stores in memory: the page's editor on the
 * demo's sharing note, the peer beside it, both on one memory network. A
 * person shares from the left, opens the link in the peer, and both edit
 * live.
 */

const made: { editor: MarkdownEditor; container: HTMLElement; close: () => void }[] = []
afterEach(() => {
    for (const { editor, container, close } of made.splice(0)) {
        liveOf(editor)?.session?.destroy()
        shareOf(editor)?.close()
        editor.destroy()
        container.remove()
        close()
    }
    for (const key of ['test-demo-device', 'test-demo-peer-device', 'test-demo-joiner-device']) localStorage.removeItem(key)
})

/** The page's two sides, wired as `App.tsx` wires them. */
let currentNetwork: ReturnType<typeof memoryNetwork> | null = null
/** A transport on the last `demoPage`'s network, for a third side. */
const joinTransport = (id: string) => currentNetwork!.transport(id)

async function demoPage() {
    const network = memoryNetwork()
    currentNetwork = network
    const memoryStore = () => memoryVfs()

    const device = keptDevice(localStorage, 'test-demo-device')
    const transport = network.transport(device.id)
    const vault = await Vault.open(memoryVfs({ 'sharing.md': sharingNote }), { versions: { signer: device.signer } })
    const leftContainer = createTestContainer('demo-left')
    const left = createEditor({
        element: leftContainer,
        fs: { fs: vault.fs, filepath: 'sharing.md', autoSave: true },
        links: { resolver: vault.links, index: vault.links },
        ...sharingOptions({ vault, device, transport, store: storesBy(memoryStore, 'share-') }),
    }) as MarkdownEditor
    made.push({ editor: left, container: leftContainer, close: () => (transport.close(), vault.close()) })

    const peerDevice = keptDevice(localStorage, 'test-demo-peer-device')
    const peerTransport = network.transport(peerDevice.id)
    const rightContainer = createTestContainer('demo-right')
    const { editor: right, vault: peerVault } = await openPeer({ element: rightContainer, device: peerDevice, transport: peerTransport, store: storesBy(memoryStore, 'share-peer-') })
    made.push({ editor: right, container: rightContainer, close: () => (peerTransport.close(), peerVault.close()) })

    await frames(3)
    await waitFor(() => getMarkdownContent(left).includes('Sharing a note'), 3000)
    return { left, right, leftContainer, rightContainer, device, peerDevice }
}

/** ⇧⌘P in `container`'s editor, `name`, Enter. */
async function palette(editor: MarkdownEditor, container: HTMLElement, name: string) {
    // Into the note by a click, as a person does (in Firefox the other
    // pane's editor took the focus back from a programmatic focus).
    if (!editor.view.hasFocus()) await userEvent.click(editor.view.dom.querySelector('p, h1') ?? editor.view.dom)
    await waitFor(() => editor.view.hasFocus(), 2000).catch(() => {
        throw new Error(`no focus for ${name}: active ${document.activeElement?.className}`)
    })
    await frames()
    // The commands key per engine (⌥⌘P where the browser keeps ⇧⌘P).
    await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
    const input = container.querySelector('.cm-toolbar-input') as HTMLInputElement
    await waitFor(() => document.activeElement === input, 2000)
    await userEvent.keyboard(name)
    await waitFor(() => [...container.querySelectorAll('.cm-search-results *')].some((row) => row.textContent?.includes(name)), 2000)
    await userEvent.keyboard('{Enter}')
}

/** Both live sessions flushed and settled, until `condition`. */
async function settled(editors: MarkdownEditor[], condition: () => boolean, timeout = 6000) {
    await waitFor(async () => {
        for (const editor of editors) {
            const session = liveOf(editor)?.session
            if (session) {
                await session.flush()
                await session.settled()
            }
        }
        return condition()
    }, timeout, 20)
}

describe('The demo page’s sharing', () => {
    it('is asked for by the URL, and keeps each side’s device across reloads', () => {
        expect(sharingMode('')).toBeNull()
        expect(sharingMode('?comments')).toBeNull()
        // The comments work: on in the demo, off by `?nocomments`.
        expect(demoComments('')).toBe(true)
        expect(demoComments('?peer')).toBe(true)
        expect(demoComments('?nocomments')).toBe(false)
        expect(demoComments('?peer&nocomments')).toBe(false)
        expect(sharingMode('?peer')).toEqual({ peer: true, iroh: false, ws: false, join: false, editors: 2, room: false })
        // A count: that many editors, the page's included, joined for the
        // person (a room); capped; anything not a count keeps the two.
        expect(sharingMode('?peer=3')).toEqual({ peer: true, iroh: false, ws: false, join: false, editors: 3, room: true })
        expect(sharingMode('?peer=2')).toMatchObject({ editors: 2, room: true })
        expect(sharingMode('?peer=40')).toMatchObject({ editors: 6, room: true })
        expect(sharingMode('?peer=1')).toMatchObject({ editors: 2, room: false })
        expect(sharingMode('?peer=yes')).toMatchObject({ editors: 2, room: false })
        expect(sharingMode('?iroh&peer')).toEqual({ peer: true, iroh: true, ws: false, join: false, editors: 2, room: false })
        expect(sharingMode('?ws')).toEqual({ peer: false, iroh: false, ws: true, join: false, editors: 1, room: false })
        expect(sharingMode('?ws&peer')).toEqual({ peer: true, iroh: false, ws: true, join: false, editors: 2, room: false })
        expect(sharingMode('?join&ws')).toEqual({ peer: false, iroh: false, ws: true, join: true, editors: 1, room: false })
        // `?join` alone is still a sharing page (the in-page network), and
        // iroh wins over ws when both are asked.
        expect(sharingMode('?join')).toEqual({ peer: false, iroh: false, ws: false, join: true, editors: 1, room: false })
        expect(sharingMode('?ws&iroh')).toEqual({ peer: false, iroh: true, ws: false, join: false, editors: 1, room: false })
        const first = keptDevice(localStorage, 'test-demo-device')
        expect(keptDevice(localStorage, 'test-demo-device').id).toBe(first.id)
        expect(keptDevice(localStorage, 'test-demo-peer-device').id).not.toBe(first.id)
    })

    it('keeps a joined share across a reload: remembered as joined, joined again by its link', async () => {
        await initLive()
        const { left } = await demoPage()
        const link = await shareOf(left)!.make({ scope: 'note', rights: 'edit' })
        // A joiner with a vault of its own (`?ws`), its stores and device
        // kept across the "reload" (the page's browser stores, sessionStorage).
        const device = keptDevice(localStorage, 'test-demo-joiner-device')
        const stores = storesBy(() => memoryVfs(), 'share-joiner-')
        const kept: KeptShare[] = []
        const joiner = async () => {
            const vault = await Vault.open(memoryVfs({ 'sharing.md': '# My own sharing note\n\nMine.\n' }), { versions: { signer: device.signer } })
            const container = createTestContainer('demo-joiner')
            const transport = joinTransport(device.id)
            const editor = createEditor({
                element: container,
                fs: { fs: vault.fs, filepath: 'sharing.md', autoSave: true },
                ...sharingOptions({ vault, device, transport, store: stores, remember: (opened) => void (opened && kept.push(opened)) }),
            }) as MarkdownEditor
            made.push({ editor, container, close: () => (transport.close(), vault.close()) })
            await frames(3)
            return { editor, vault, transport }
        }
        const first = await joiner()
        await shareOf(first.editor)!.open(link)
        await waitFor(() => getMarkdownContent(first.editor).includes('Sharing a note'), 6000)
        expect(kept.at(-1)).toEqual({ store: parseShareLink(link)!.share, link, joined: true })
        // Its own file is not the share's: the joined note is in the share's store.
        expect(String(await first.vault.fs.readFile('sharing.md'))).toContain('Mine.')
        // Kept in the tab as the page keeps it, and read back as joined.
        keepShare(sessionStorage, kept.at(-1)!)
        expect(keptShare(sessionStorage)).toEqual({ store: parseShareLink(link)!.share, link, joined: true })
        keepShare(sessionStorage, null)
        // The page again: the kept link joined again, the note back.
        liveOf(first.editor)?.session?.destroy()
        shareOf(first.editor)!.close()
        first.transport.close()
        const second = await joiner()
        await shareOf(second.editor)!.open(kept.at(-1)!.link!)
        await waitFor(() => getMarkdownContent(second.editor).includes('Sharing a note'), 6000)
        expect(shareOf(second.editor)!.state?.share.id).toBe(parseShareLink(link)!.share)
    })

    it('keeps the joiner’s live choice with the kept share: stopped live stays stopped across a rejoin', async () => {
        await initLive()
        const { left, right } = await demoPage()
        const link = await shareOf(left)!.make({ scope: 'note', rights: 'edit' })
        const remember = rememberShare(sessionStorage)
        shareOf(right)!.options!.remember = remember
        const off = keepLiveChoice(right, sessionStorage)
        try {
            await shareOf(right)!.open(link)
            await liveOf(right)!.start()
            // (Kept as live: `live` absent, read as not false.)
            await waitFor(() => !!keptShare(sessionStorage) && keptShare(sessionStorage)?.live !== false, 3000).catch(() => {
                throw new Error(`after start: ${JSON.stringify({ kept: keptShare(sessionStorage), live: liveOf(right)!.live })}`)
            })
            await liveOf(right)!.stop()
            await waitFor(() => keptShare(sessionStorage)?.live === false, 3000)
            // The reload's rejoin remembers the same share: the choice stays.
            remember({ store: parseShareLink(link)!.share, link, joined: true })
            expect(keptShare(sessionStorage)).toEqual({ store: parseShareLink(link)!.share, link, joined: true, live: false })
            // Going live again is a choice too.
            await liveOf(right)!.start()
            await waitFor(() => keptShare(sessionStorage)?.live !== false, 3000)
        } finally {
            off()
            keepShare(sessionStorage, null)
        }
    })

    it('shares from the left, opens the link in the peer, and both edit live', async () => {
        await initLive()
        const { left, right, leftContainer, rightContainer, device, peerDevice } = await demoPage()

        // Left: "Share this note…", Can edit, Enter; the link is selected.
        await palette(left, leftContainer, 'Share this')
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog')?.contains(document.activeElement), 2000)
        await userEvent.keyboard('{Tab}')
        await waitFor(() => document.activeElement?.closest('[role=radiogroup]')?.getAttribute('aria-label') === 'Who may', 2000)
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        await waitFor(() => document.activeElement?.getAttribute('data-value') === 'edit', 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!document.querySelector('.ezco-mde-share-link'), 5000)
        const link = (document.querySelector('.ezco-mde-share-link') as HTMLInputElement).value
        expect(parseShareLink(link)).toMatchObject({ rights: 'edit', peers: [`memory:${device.id}`], open: 'sharing.md' })
        await userEvent.keyboard('{Escape}')
        // Live at once (`live.auto`, on by default).
        await waitFor(() => /^waiting for a peer · live/.test(statusText(left) ?? ''), 2000)

        // Right: "Open share link…", the link, Enter: the note arrives.
        await palette(right, rightContainer, 'Open share')
        await waitFor(() => document.activeElement?.classList.contains('ezco-mde-share-link') === true, 2000)
        ;(document.activeElement as HTMLInputElement).value = link
        await userEvent.keyboard('{Enter}')
        await waitFor(() => getMarkdownContent(right).includes('Sharing a note, live'), 6000)
        expect(getMarkdownContent(right)).toBe(getMarkdownContent(left))
        await waitFor(() => /^synced with 1 peer/.test(statusText(left) ?? ''), 4000)
        await waitFor(() => /^synced with 1 peer/.test(statusText(right) ?? ''), 4000)

        // Both live already, the link made and opened; each writes in the
        // other's sight.
        await waitFor(() => !!liveOf(left)?.session?.ready && !!liveOf(right)?.session?.ready, 6000)
        left.view.dispatch(left.state.tr.insertText(' From the left.', after(left, 'copy it.')))
        right.view.dispatch(right.state.tr.insertText(' From the peer.', after(right, 'paste, Enter.')))
        await settled([left, right], () => getMarkdownContent(left).includes('From the peer.') && getMarkdownContent(right).includes('From the left.'))
        expect(getMarkdownContent(left)).toBe(getMarkdownContent(right))
        // Verified to the same heads (two, after concurrent edits).
        const verified = /^synced with 1 peer · .* · live · verified$/
        await waitFor(() => verified.test(statusText(left) ?? '') && statusText(left) === statusText(right), 4000).catch(() => {
            throw new Error(`status: ${statusText(left)} | ${statusText(right)}`)
        })

        // The peer's caret in the left, in the peer's hue.
        right.commands.focus()
        right.commands.setTextSelection(after(right, 'From the peer.'))
        await settled([left, right], () => !!left.view.dom.querySelector(`.ezco-mde-presence[data-author="${peerDevice.id}"]`))
    })

    it('runs the whole flow from the page’s driver (`window.demo`, what `shot.mjs --eval` calls)', async () => {
        await initLive()
        const { left, right } = await demoPage()
        // The editors' extensions made (Tiptap's `create`, a tick after
        // construction): the share's methods are installed then.
        await waitFor(() => !!shareOf(left)?.options && !!shareOf(right)?.options, 3000)
        const demo = demoDriver(() => left, () => right)
        const link = await demo.all()
        expect(parseShareLink(link)?.rights).toBe('edit')
        await waitFor(() => !!liveOf(right)?.session?.ready, 6000)
        right.view.dispatch(right.state.tr.insertText(' Driven.', after(right, 'copy it.')))
        await settled([left, right], () => getMarkdownContent(left).includes('copy it. Driven.'))
    })
})
