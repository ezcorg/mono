import { memoryVfs, type Transport, type VfsInterface } from '@joinezco/storage'
import { Vault, decodeKey, deviceKey, encodeKey, newNoteId, type DeviceKey } from '@joinezco/vault'
import { createEditor, type MarkdownEditor, type MarkdownEditorOptions } from '../lib/editor'
import { shareOf } from '../lib/editor/live/share'
import { FAST_LIVE_TIMING, liveOf } from '../lib/editor/live/live'
import { openShareDialog } from '../lib/editor/live/share-dialog'
import { settingsOf } from '../lib/editor/settings'

// ==============================================================================
// The demo's sharing: two contexts, one note (RFC §3.1)
// ==============================================================================
//
// What the demo page gives the editor's `share` option, so a person can see a
// note shared, joined and edited live without eznote. Nothing here runs unless
// the page's URL asks for it (`?peer`, `?iroh`): the demo's default page is
// the one it always was.
//
// - `?peer`: a second editor, the *peer*, in a pane beside the first, with a
//   vault, a device key and a store of its own; the two are joined by a
//   network in memory (`memoryNetwork`, each connection a `MessageChannel`),
//   so both contexts are on one screen.
// - `?iroh`: the page's editor (and the peer's, with both flags) on iroh
//   through n0's public relays (`@joinezco/iroh-web`), so two windows, or
//   two machines, sync. Loaded only then (`iroh.ts`): its wasm is built by
//   the Rust toolchain, which the default demo should not need.
// - `?ws`: the same through the dev server's relay (`ws.ts`,
//   `ws-relay.ts`), so two browser contexts on one machine sync without the
//   internet; `?ws&peer` gives the peer pane a socket of its own.
// - `?join`: the page's editor on an empty vault in memory (as the peer
//   pane's), to open a share link in. `?join&ws` is the second browser's
//   page: it pays no snapshot restore (Firefox: a minute or two).
//
// The test (`sharing.test.ts`) mounts this wiring with stores in memory.

/** What the page says when `?iroh` finds iroh-web's worker and wasm
 *  missing (its build needs a Rust toolchain). */
export const IROH_NOT_BUILT = 'iroh-web is not built: run `pnpm --dir src/typescript/iroh-web build`'

/** Whether the demo shows the comments work (`enableComments`): on unless
 *  the URL says `?nocomments`. The library's own switch stays off. */
export function demoComments(search: string): boolean {
    return !new URLSearchParams(search).has('nocomments')
}

/** What the URL asks for (`?peer`, `?iroh`, `?ws`, `?join`), or null for
 *  the plain demo. */
export interface SharingMode {
    /** The in-page peer pane. */
    peer: boolean
    /** The page's editors on iroh, through n0's relays. */
    iroh: boolean
    /** The page's editors on the dev server's relay (`ws.ts`); with iroh
     *  asked too, iroh wins. */
    ws: boolean
    /** The page's editor on an empty vault in memory, to open a share link
     *  in, instead of the demo's snapshot vault (no OPFS restore). */
    join: boolean
}

export function sharingMode(search: string): SharingMode | null {
    const params = new URLSearchParams(search)
    const iroh = params.has('iroh')
    const mode = { peer: params.has('peer'), iroh, ws: params.has('ws') && !iroh, join: params.has('join') }
    return mode.peer || mode.iroh || mode.ws || mode.join ? mode : null
}

/**
 * A device key kept in `storage` under `name`: its 32-byte seed, base64url,
 * made on first use. The same seed is the iroh endpoint's secret, so the
 * endpoint id is the device key (in hex).
 */
export function keptDevice(storage: Storage, name: string): DeviceKey {
    const kept = storage.getItem(name)
    if (kept) {
        try {
            const seed = decodeKey(kept)
            if (seed.length === 32) return deviceKey(seed)
        } catch {
            // Not a seed (an older value): a new key replaces it.
        }
    }
    const device = deviceKey()
    storage.setItem(name, encodeKey(device.seed))
    return device
}

/** A store per share, opened once (`open` is `browserVfs` on the page). */
export function storesBy(open: (name: string) => VfsInterface | Promise<VfsInterface>, prefix: string): (id: string) => Promise<VfsInterface> {
    const stores = new Map<string, Promise<VfsInterface>>()
    return (id) => {
        if (!stores.has(id)) stores.set(id, Promise.resolve(open(`${prefix}${id}`)))
        return stores.get(id)!
    }
}

export interface SharingSide {
    vault: Vault
    device: DeviceKey
    transport: Transport | undefined
    store: (id: string) => Promise<VfsInterface>
}

/**
 * The options that make an editor share: its vault's log signing as the
 * device (so the vault's own edits reach the share it follows), the share
 * host, a note id assigned where the note has none (live mode's document is
 * named by it), and live mode with presence and the authors' tint offered.
 */
export function sharingOptions(side: SharingSide & { remember?: (opened: KeptShare | null) => void; timing?: Timing }): Pick<MarkdownEditorOptions, 'versions' | 'share' | 'frontMatter' | 'live'> {
    const fast = side.timing === 'fast'
    return {
        versions: side.vault.versions,
        share: { vault: side.vault, store: side.store, device: side.device, transport: side.transport, ...(side.remember ? { remember: side.remember } : {}), ...(fast ? { joinTimeout: 2000 } : {}) },
        frontMatter: { assignId: () => newNoteId() },
        live: { pause: 400, ...(fast ? FAST_LIVE_TIMING : {}) },
    }
}

/**
 * The timing windows the page's live mode runs with: the editor's own
 * (the default), or `fast` (`?timing=fast`): the
 * heartbeat, the liveness window and presence's windows small
 * (`FAST_LIVE_TIMING`), so a scenario proves what a window does in a
 * second or two instead of waiting it out (operator message m8).
 */
export type Timing = 'real' | 'fast'

export function timingOf(search: string): Timing {
    return new URLSearchParams(search).get('timing') === 'fast' ? 'fast' : 'real'
}

/** The share the page made and has open, kept across a reload (the
 *  key its store is kept under, and its link): the page reopens it on load
 *  (`ShareStorage.reopen`), so a host's reload no longer ends its share. */
export interface KeptShare {
    store: string
    link: string | null
    /** A share this tab joined (opened by its link again), not made. */
    joined?: boolean
    /** False once the person stopped editing live on it: the reload opens
     *  it again without going live. */
    live?: boolean
}

const KEPT_SHARE = 'ezco-demo-open-share'

/** The kept share in `storage` (the tab's sessionStorage), or null. */
export function keptShare(storage: Storage): KeptShare | null {
    try {
        const kept = JSON.parse(storage.getItem(KEPT_SHARE) ?? 'null')
        if (!kept || typeof kept.store !== 'string') return null
        const link = typeof kept.link === 'string' ? kept.link : null
        const live = kept.live === false ? { live: false } : {}
        return kept.joined === true ? (link ? { store: kept.store, link, joined: true, ...live } : null) : { store: kept.store, link, ...live }
    } catch {
        return null
    }
}

export function keepShare(storage: Storage, kept: KeptShare | null): void {
    if (kept) storage.setItem(KEPT_SHARE, JSON.stringify(kept))
    else storage.removeItem(KEPT_SHARE)
}

/** `ShareHostOptions.remember` for the page: the share kept in `storage`,
 *  its live choice kept when it is the same share opened again (a reload's
 *  rejoin is no choice); null forgets it. */
export function rememberShare(storage: Storage): (opened: KeptShare | null) => void {
    return (opened) => {
        const before = keptShare(storage)
        const same = opened && before && before.store === opened.store && before.link === opened.link
        keepShare(storage, opened && (same && before.live === false ? { ...opened, live: false } : opened))
    }
}

/**
 * The person's live choice on the kept share, kept with it: "Stop editing
 * live" marks it not live, going live again marks it live, so a reload
 * honours what was chosen (a joiner that stopped came back live and showed
 * itself to the host again: critic-rejoin-after-stop-live). Leaving the
 * note for another file (away) is no choice. Returns an unsubscribe.
 */
export function keepLiveChoice(editor: MarkdownEditor, storage: Storage): () => void {
    const live = liveOf(editor)
    if (!live) return () => {}
    // Read afresh each time: an editor's storage may be a copy of the one
    // the extension writes (its listeners shared).
    const on = () => {
        const current = liveOf(editor)
        return !!current && (current.live || current.suspended())
    }
    let was = on()
    return live.subscribe(() => {
        const now = on()
        if (now === was) return
        was = now
        const kept = keptShare(storage)
        // Only while the kept share is the one open (a share being left or
        // forgotten has its own word).
        if (!kept || !shareOf(editor)?.state) return
        keepShare(storage, { ...kept, live: now })
    })
}

/** The peer: an empty vault in memory (what it holds comes by the link),
 *  its device, its transport, and an editor in `element`. */
export async function openPeer(options: {
    element: HTMLElement
    device: DeviceKey
    transport: Transport | undefined
    store: (id: string) => Promise<VfsInterface>
    toolbarMount?: () => HTMLElement | null
    indicatorsMount?: () => HTMLElement | null
    timing?: Timing
}): Promise<{ editor: MarkdownEditor; vault: Vault }> {
    const vault = await Vault.open(memoryVfs({}), { versions: { signer: options.device.signer } })
    const editor = createEditor({
        element: options.element,
        fs: { fs: vault.fs, autoSave: true },
        links: { resolver: vault.links, index: vault.links },
        files: vault.files,
        toolbar: options.toolbarMount
            ? { mount: options.toolbarMount, autoHide: false, className: 'mac-titlebar-search', ...(options.indicatorsMount ? { indicators: { mount: options.indicatorsMount } } : {}) }
            : undefined,
        ...sharingOptions({ vault, device: options.device, transport: options.transport, store: options.store, timing: options.timing }),
    }) as MarkdownEditor
    return { editor, vault }
}

/** What the page puts on `window.demo`, for a person at the console and for
 *  `shot.mjs --eval`: share the open note, join from a link, go live. With
 *  no peer pane (two windows on `?iroh`) the page's own editor joins. */
export function demoDriver(left: () => MarkdownEditor | null, right: () => MarkdownEditor | null) {
    const page = () => {
        const editor = left()
        if (!editor) throw new Error('No editor yet')
        return editor
    }
    const joiner = () => right() ?? page()
    const editors = () => [left(), right()].filter((editor): editor is MarkdownEditor => !!editor)
    const share = (rights: 'read' | 'comment' | 'edit' = 'edit') => shareOf(page())!.make({ scope: 'note', rights })
    const join = (link: string) => shareOf(joiner())!.open(link)
    const live = async () => {
        for (const editor of editors()) await liveOf(editor)!.start()
    }
    return {
        /** Share the page's note; the link. */
        share,
        /** Open `link` in the peer (or, without one, in the page's editor). */
        join,
        /** Every editor on the page live. */
        live,
        /** The page's "Share this note…" dialog, as the palette opens it. */
        dialog: () => openShareDialog(page()),
        /** "Show who wrote what" on (or off) in every editor. */
        tint: async (on = true) => {
            for (const editor of editors()) await settingsOf(editor)?.set('live.showAuthors', on)
        },
        /** Share, open the link in the peer, go live: the flow in one call. */
        all: async () => {
            const link = await share()
            await join(link)
            await live()
            return link
        },
    }
}
