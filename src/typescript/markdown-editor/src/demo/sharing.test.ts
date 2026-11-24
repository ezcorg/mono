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
import { LIVE_ELSEWHERE, demoComments, demoDriver, demoMode, keepLiveChoice, keepShare, keptDevice, keptShare, keptShares, openPeer, rememberShare, sharesInTabs, sharingMode, sharingOptions, storesBy, tabsLink, type KeptShare } from './sharing'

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

// ── The demo's defaults (mission 10, item 5) ───────────────────────────────
//
// The maintainer: "peer support, and tabs and splits should be enabled by
// default. (?peer can still be a place to see multiple editors at once)."
describe('The demo page’s defaults', () => {
    const plain = { peer: false, iroh: false, ws: false, join: false, editors: 1, room: false }

    it('makes the plain URL a workspace that shares, with a switch for each', () => {
        // The plain page: tabs and splits, sharing on the page's own
        // network, no peer pane open, nothing asked for by name.
        expect(demoMode('')).toEqual({ tabs: true, sharing: plain, asked: false })
        // `?tabs` is still accepted and means the default.
        expect(demoMode('?tabs')).toEqual(demoMode(''))
        // The off switches, each alone and both: both is the page as it was.
        expect(demoMode('?notabs')).toEqual({ tabs: false, sharing: plain, asked: false })
        expect(demoMode('?nopeer')).toEqual({ tabs: true, sharing: null, asked: false })
        expect(demoMode('?notabs&nopeer')).toEqual({ tabs: false, sharing: null, asked: false })
        expect(demoMode('?tabs&notabs')).toMatchObject({ tabs: false })
        // A flag the demo does not read changes nothing (the scenarios'
        // `?defaults`, `?timing=fast`).
        expect(demoMode('?defaults&timing=fast')).toEqual(demoMode(''))
    })

    it('keeps `?peer` the page of several single editors, and `?join` the single joining page', () => {
        expect(demoMode('?peer')).toEqual({ tabs: false, sharing: { ...plain, peer: true, editors: 2 }, asked: true })
        expect(demoMode('?peer=3')).toEqual({ tabs: false, sharing: { ...plain, peer: true, editors: 3, room: true }, asked: true })
        // Not a workspace even when one is asked for beside it.
        expect(demoMode('?peer&tabs')).toMatchObject({ tabs: false })
        expect(demoMode('?join&ws')).toEqual({ tabs: false, sharing: { ...plain, ws: true, join: true }, asked: true })
        expect(demoMode('?join')).toMatchObject({ tabs: false, asked: true })
    })

    it('makes `?ws` and `?iroh` the plain page on another transport: a workspace, unless `?notabs`', () => {
        expect(demoMode('?ws')).toEqual({ tabs: true, sharing: { ...plain, ws: true }, asked: true })
        expect(demoMode('?iroh')).toEqual({ tabs: true, sharing: { ...plain, iroh: true }, asked: true })
        // The scenarios' host page, as it always was.
        expect(demoMode('?ws&notabs')).toEqual({ tabs: false, sharing: { ...plain, ws: true }, asked: true })
        // With a peer pane beside it: single editors.
        expect(demoMode('?ws&peer')).toMatchObject({ tabs: false })
        // `?nopeer` wins over a flag that asks for sharing.
        expect(demoMode('?ws&nopeer')).toEqual({ tabs: true, sharing: null, asked: false })
        expect(demoMode('?peer&nopeer')).toEqual({ tabs: true, sharing: null, asked: false })
    })

    it('links the workspace and the single editor to each other, every other flag kept', () => {
        // To the single editor by the off switch; back by `?tabs`, said
        // outright (it names the default, and the address then says which
        // window it is).
        expect(tabsLink('', false)).toBe('?notabs')
        expect(tabsLink('?notabs', true)).toBe('?tabs')
        expect(tabsLink('?tabs', false)).toBe('?notabs')
        expect(tabsLink('?nopeer&storage=opfs', false)).toBe('?nopeer&storage=opfs&notabs')
        expect(tabsLink('?notabs&nopeer', true)).toBe('?nopeer&tabs')
        expect(demoMode(tabsLink('?ws', false))).toMatchObject({ tabs: false, sharing: { ws: true } })
        expect(demoMode(tabsLink('?ws&notabs', true))).toMatchObject({ tabs: true, sharing: { ws: true } })
    })
})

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

// ── Sharing across a workspace's tabs (mission 10, item 5) ─────────────────
//
// The plain page is a workspace now, and every tab's editor is made with
// the same `sharingOptions`: one device, one transport. `sharesInTabs` is
// what the page adds so that holds: a share is one tab's and follows its
// note; a note is live in one tab at a time. Mounted here as `App.tsx`
// mounts it, with stores in memory: tabs are editors on one vault, a
// "reload" is the tabs made again over the same kept shares.
describe('Sharing across a workspace’s tabs', () => {
    /** A test's deadline: each makes several editors, a share and live
     *  sessions, and runs beside other suites on a loaded machine. */
    const TABS_TEST_MS = 60_000

    /** What a tab's sessionStorage keeps, for one test. */
    function storage(): Storage {
        const items = new Map<string, string>()
        return {
            getItem: (key) => items.get(key) ?? null,
            setItem: (key, value) => void items.set(key, String(value)),
            removeItem: (key) => void items.delete(key),
            clear: () => items.clear(),
            key: (index) => [...items.keys()][index] ?? null,
            get length() {
                return items.size
            },
        }
    }

    /** The page: a vault, a device and a transport, and tabs made on them
     *  as a workspace makes them (one editor per tab, the same options);
     *  and the peer beside it. `reload()` ends every tab and wires the
     *  page again over what was kept. */
    async function tabsPage() {
        const network = memoryNetwork()
        currentNetwork = network
        const device = keptDevice(localStorage, 'test-demo-device')
        const transport = network.transport(device.id)
        const vault = await Vault.open(memoryVfs({ 'sharing.md': sharingNote, 'other.md': '# Another note\n\nNot shared.\n' }), { versions: { signer: device.signer } })
        // One map of stores for the page: every tab opens a share's store
        // through it, so never twice.
        const stores = storesBy(() => memoryVfs(), 'share-')
        const kept = storage()
        let tabs: MarkdownEditor[] = []
        const opened: (string | null)[] = []
        const wire = () =>
            sharesInTabs({
                storage: kept,
                editors: () => tabs,
                openTab: (path) => {
                    opened.push(path)
                    return tab(path)
                },
            })
        let sharing = wire()
        const tab = (path: string | null) => {
            const container = createTestContainer(`demo-tab-${made.length}`)
            const editor = createEditor({
                element: container,
                fs: { fs: vault.fs, filepath: path ?? undefined, autoSave: true },
                links: { resolver: vault.links, index: vault.links },
                // The live windows small (`?timing=fast`, the scenarios'):
                // a tab that takes a share over is found again by the peer
                // at a heartbeat, which is 10 s with the real windows.
                ...sharingOptions({ vault, device, transport, store: stores, remember: rememberShare(kept), timing: 'fast' }),
            }) as MarkdownEditor
            tabs.push(editor)
            made.push({ editor, container, close: () => {} })
            sharing.adopt(editor)
            return editor
        }
        /** A tab closed, as the workspace closes it: its editor destroyed. */
        const close = (editor: MarkdownEditor) => {
            tabs = tabs.filter((each) => each !== editor)
            editor.destroy()
        }
        const reload = () => {
            for (const editor of [...tabs]) close(editor)
            opened.length = 0
            sharing = wire()
            return sharing
        }
        made.push({ editor: createEditor({ element: createTestContainer('demo-closer') }) as MarkdownEditor, container: document.createElement('div'), close: () => (transport.close(), vault.close()) })

        const peerDevice = keptDevice(localStorage, 'test-demo-peer-device')
        const peerTransport = network.transport(peerDevice.id)
        const peerContainer = createTestContainer('demo-right')
        const { editor: peer, vault: peerVault } = await openPeer({ element: peerContainer, device: peerDevice, transport: peerTransport, store: storesBy(() => memoryVfs(), 'share-peer-'), timing: 'fast' })
        made.push({ editor: peer, container: peerContainer, close: () => (peerTransport.close(), peerVault.close()) })
        return { tab, close, reload, kept, opened, peer, containerOf: (editor: MarkdownEditor) => made.find((each) => each.editor === editor)!.container }
    }
    const shown = (editor: MarkdownEditor, words: string) => waitFor(() => getMarkdownContent(editor).includes(words), 20_000)
    const holds = (editor: MarkdownEditor) => shareOf(editor)!.shares().length

    it('keeps a note live in one tab: another tab showing it is read-only and says so, until the first stops', async () => {
        await initLive()
        const page = await tabsPage()
        const first = page.tab('sharing.md')
        await shown(first, 'Sharing a note')
        const link = await shareOf(first)!.make({ scope: 'note', rights: 'edit' })
        await shareOf(page.peer)!.open(link)
        await shown(page.peer, 'Sharing a note')
        // Not live yet: a second tab on the note is a tab like any other.
        // It holds nothing of the share, and what is written in it still
        // reaches the share's holder: by the vault's log, which the share
        // follows.
        const second = page.tab('sharing.md')
        await shown(second, 'Sharing a note')
        await frames(3)
        expect(second.isEditable).toBe(true)
        expect(holds(second)).toBe(0)
        second.view.dispatch(second.state.tr.insertText(' From the second tab.', after(second, 'copy it.')))
        await waitFor(() => getMarkdownContent(page.peer).includes('From the second tab.'), 15_000)
        await waitFor(() => getMarkdownContent(first).includes('From the second tab.'), 15_000)
        // Live in the first: the second is read-only and says why. A tab
        // on another note is not touched.
        const other = page.tab('other.md')
        await shown(other, 'Not shared.')
        await liveOf(first)!.start()
        await waitFor(() => !!liveOf(first)!.live && !second.isEditable, 15_000)
        await waitFor(() => !!page.containerOf(second).textContent?.includes(LIVE_ELSEWHERE), 2000)
        // (The live tab takes typing once its session has read the note in.)
        await waitFor(() => !!liveOf(first)!.session?.ready && first.isEditable, 20_000)
        expect(other.isEditable).toBe(true)
        // Typed there, nothing is written.
        const before = getMarkdownContent(second)
        second.view.dom.focus()
        await userEvent.keyboard('lost?')
        await frames(3)
        expect(getMarkdownContent(second)).toBe(before)
        // What the live tab writes still shows there, by the file.
        first.view.dispatch(first.state.tr.insertText(' From the live tab.', after(first, 'copy it.')))
        await settled([first], () => getMarkdownContent(second).includes('From the live tab.'), 30_000)
        // The first stops: the second is a tab like any other again.
        await liveOf(first)!.stop()
        await waitFor(() => second.isEditable, 15_000)
        expect(page.containerOf(second).textContent).not.toContain(LIVE_ELSEWHERE)
    }, TABS_TEST_MS)

    it('has a share follow its note: the tab that held it closed, a tab showing the note holds it, live again with the peer', async () => {
        await initLive()
        const page = await tabsPage()
        const first = page.tab('sharing.md')
        await shown(first, 'Sharing a note')
        const link = await shareOf(first)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(first)!.start()
        await shareOf(page.peer)!.open(link)
        await shown(page.peer, 'Sharing a note')
        await liveOf(page.peer)!.start()
        await waitFor(() => !!liveOf(first)?.session?.ready && !!liveOf(page.peer)?.session?.ready, 20_000)
        expect(keptShares(page.kept).map((entry) => entry.link)).toEqual([link])
        // A tab on another note holds nothing of it.
        const other = page.tab('other.md')
        await shown(other, 'Not shared.')
        await frames(3)
        expect(holds(other)).toBe(0)
        // A second tab on the live note: read-only, holding nothing.
        const beside = page.tab('sharing.md')
        await shown(beside, 'Sharing a note')
        await waitFor(() => !beside.isEditable, 15_000)
        expect(holds(beside)).toBe(0)
        // The live note's tab closed: its session ends with its editor,
        // and the tab that shows the note takes the share: it holds it
        // now, is live again on the same document, and takes typing.
        page.close(first)
        expect(keptShares(page.kept).length).toBe(1)
        await waitFor(() => holds(beside) === 1, 20_000)
        await waitFor(() => !!liveOf(beside)!.live && !!liveOf(beside)!.session?.ready && beside.isEditable, 30_000)
        expect(liveOf(beside)!.docId).toBe(liveOf(page.peer)!.docId)
        expect(holds(other)).toBe(0)
        // (That the peer and the tab that took over write to each other
        // again is `defaults-share-in-tabs`'s to show, on the page, typed
        // on both sides: it does, in both engines, within seconds. Here,
        // with the tab closed by a bare `destroy` and the next session
        // started in the same turn, the two took from under a second to
        // over half a minute to find each other when the peer's key was
        // the lower; why is not known: SESSION.md, mission 10, item 5.)
        // Closed too, with no tab on the note: the next tab to open the
        // note holds the share, and only that one, however many show it.
        page.close(beside)
        const again = page.tab('sharing.md')
        await waitFor(() => holds(again) === 1 && !!liveOf(again)!.live, 30_000)
        const third = page.tab('sharing.md')
        await shown(third, 'Sharing a note')
        await waitFor(() => !third.isEditable, 15_000)
        expect(holds(third)).toBe(0)
    }, TABS_TEST_MS)

    it('brings a kept share back after a reload: into the tab that shows its note, else a tab opened on it', async () => {
        await initLive()
        const page = await tabsPage()
        const first = page.tab('sharing.md')
        await shown(first, 'Sharing a note')
        await shareOf(first)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(first)!.start()
        await waitFor(() => !!liveOf(first)!.live, 15_000)
        // A reload onto the note's own tab: the share is that tab's, and it
        // is live again (the person had not stopped).
        let sharing = page.reload()
        const same = page.tab('sharing.md')
        await sharing.restore()
        await waitFor(() => holds(same) === 1 && !!liveOf(same)!.live, 30_000)
        expect(page.opened).toEqual([])
        // Stopped by the person, then a reload onto another note: a tab is
        // opened on the share's note and holds it, not live.
        await liveOf(same)!.stop()
        await waitFor(() => keptShares(page.kept)[0]?.live === false, 3000)
        sharing = page.reload()
        const elsewhere = page.tab('other.md')
        await shown(elsewhere, 'Not shared.')
        await sharing.restore()
        expect(page.opened).toEqual(['sharing.md'])
        const tab = made.at(-1)!.editor
        await waitFor(() => holds(tab) === 1, 20_000)
        await frames(5)
        expect(holds(elsewhere)).toBe(0)
        expect(!!liveOf(tab)!.live).toBe(false)
    }, TABS_TEST_MS)
})
