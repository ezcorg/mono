// SPDX-License-Identifier: AGPL-3.0-only
import { memoryVfs, type Transport, type VfsInterface } from '@joinezco/storage'
import { Vault, decodeKey, deviceKey, encodeKey, newNoteId, parseShareLink, type DeviceKey } from '@joinezco/vault'
import { createEditor, type MarkdownEditor, type MarkdownEditorOptions } from '../lib/editor'
import { shareOf } from '../lib/editor/live/share'
import { FAST_LIVE_TIMING, liveByDefault, liveOf } from '../lib/editor/live/live'
import { persistenceOf } from '../lib/editor/extensions/filesystem'
import { clearToolbarStatus, showToolbarStatus } from '../lib/editor/extensions/toolbar'
import { openShareDialog } from '../lib/editor/live/share-dialog'
import { settingsOf } from '../lib/editor/settings'

// ==============================================================================
// The demo's sharing: two contexts, one note (RFC §3.1)
// ==============================================================================
//
// What the demo page gives the editor's `share` option, so a person can see a
// note shared, joined and edited live without eznote. The plain page shares
// too (mission 10, item 5: "peer support, and tabs and splits should be
// enabled by default"): its editors are on the page's network in memory,
// the palette has the sharing commands and "Open a peer pane", and no peer
// pane is open until asked for. `?nopeer` is the page without any of it
// (`demoMode`). The URL's flags choose who is on the page and how they are
// reached:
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
    /** With `peer`: how many editors the page holds, the page's own
     *  included (`?peer=3`: it and two peers); 2 for a bare `?peer`. */
    editors: number
    /** The room made for the person (`?peer=N`): the page's editor shares
     *  its note, every peer joins it, and all go live. A bare `?peer` is
     *  the walkthrough of the sharing note, done by hand. */
    room: boolean
}

/** The most editors `?peer=N` makes in one page (each is a device with
 *  its vault, store and live session). */
export const MOST_EDITORS = 6

/** The sharing the URL asks for by name (`?peer`, `?iroh`, `?ws`,
 *  `?join`), or null: the plain page, which shares all the same unless it
 *  says `?nopeer` (`demoMode`). */
export function sharingMode(search: string): SharingMode | null {
    const params = new URLSearchParams(search)
    const iroh = params.has('iroh')
    const peer = params.has('peer')
    // `?peer=3`: a count; anything else (bare, `?peer=yes`) keeps the two.
    const asked = Number.parseInt(params.get('peer') ?? '', 10)
    const counted = peer && Number.isFinite(asked) && asked >= 2
    const editors = peer ? (counted ? Math.min(asked, MOST_EDITORS) : 2) : 1
    const mode = { peer, iroh, ws: params.has('ws') && !iroh, join: params.has('join'), editors, room: counted }
    return mode.peer || mode.iroh || mode.ws || mode.join ? mode : null
}

// ==============================================================================
// The demo's defaults (mission 10, item 5)
// ==============================================================================
//
// The maintainer: "`markdown-editor` demo: peer support, and tabs and splits
// should be enabled by default. (?peer can still be a place to see multiple
// editors at once)." So:
//
// | URL                | the window          | sharing                          | first note |
// |--------------------|---------------------|----------------------------------|------------|
// | `/` (and `?tabs`)  | a workspace         | on, in memory; no peer pane yet  | test.md    |
// | `?notabs`          | the single editor   | on, in memory                    | test.md    |
// | `?nopeer`          | a workspace         | none (no option, no device key)  | test.md    |
// | `?notabs&nopeer`   | the single editor   | none: the page before mission 10 | test.md    |
// | `?peer`, `?peer=N` | single editors      | on; the peers beside the page's  | sharing.md |
// | `?iroh`, `?ws`     | a workspace         | on, on that transport            | sharing.md |
// | `?join`            | the single editor   | on; an empty vault in memory     | none       |
//
// `?peer` and `?join` keep the single editor whatever else is said: `?peer`
// is the place to see several editors side by side, each alike, and `?join`
// is the scenarios' joining page. `?iroh` and `?ws` are the plain page on
// another transport, so they take the workspace (`?ws&notabs` is the page
// the scenarios' host has always been); they still open on the sharing
// note, as every page that asks for sharing by name does. `?nopeer` wins
// over a flag that asks for sharing.

/** What the page is, from its URL. */
export interface DemoMode {
    /** The window holds a workspace (tabs and splits), not one editor. */
    tabs: boolean
    /** How the page shares, or null with `?nopeer`. */
    sharing: SharingMode | null
    /** Sharing was asked for by name (`?peer`, `?iroh`, `?ws`, `?join`):
     *  the page opens on the note that says how to try it, as it did
     *  before sharing was the default. */
    asked: boolean
}

/** Sharing as the plain page has it: the page's editors on the network in
 *  memory, no peer pane open, nothing made for the person. */
const PLAIN_SHARING: SharingMode = { peer: false, iroh: false, ws: false, join: false, editors: 1, room: false }

export function demoMode(search: string): DemoMode {
    const params = new URLSearchParams(search)
    const asked = sharingMode(search)
    const sharing = params.has('nopeer') ? null : (asked ?? PLAIN_SHARING)
    // (`?tabs` is still read by nobody: it names the default.)
    const tabs = !params.has('notabs') && !sharing?.peer && !sharing?.join
    return { tabs, sharing, asked: !!asked && !!sharing }
}

/** The page's own address with the workspace switched off (`?notabs`)
 *  or on (`?tabs`, said outright though it names the default: the address
 *  then says which window it is), every other flag kept: the header's
 *  link. */
export function tabsLink(search: string, tabs: boolean): string {
    const params = new URLSearchParams(search)
    params.delete('tabs')
    params.delete('notabs')
    params.set(tabs ? 'tabs' : 'notabs', '')
    const query = [...params].map(([key, value]) => (value ? `${key}=${encodeURIComponent(value)}` : key)).join('&')
    return `?${query}`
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

/** A share the page made or joined and has open, kept across a reload
 *  (the key its store is kept under, and its link): the page reopens each
 *  on load (`ShareStorage.reopen`, or `open(link)` for a joined one), so a
 *  host's reload no longer ends its shares. Several at once: a share per
 *  note (`keptShares`). */
export interface KeptShare {
    store: string
    link: string | null
    /** A share this tab joined (opened by its link again), not made. */
    joined?: boolean
    /** False once the person stopped editing live on it: the reload opens
     *  it again without going live. */
    live?: boolean
}

/** The kept shares, a list (m4); `KEPT_SHARE`, one entry, was the key
 *  before and is read once as a list of one. */
const KEPT_SHARES = 'ezco-demo-open-shares'
const KEPT_SHARE = 'ezco-demo-open-share'

/** One kept entry as read back, or null when it is not one. */
function readKept(kept: unknown): KeptShare | null {
    if (!kept || typeof (kept as KeptShare).store !== 'string') return null
    const entry = kept as KeptShare
    const link = typeof entry.link === 'string' ? entry.link : null
    const live = entry.live === false ? { live: false } : {}
    return entry.joined === true ? (link ? { store: entry.store, link, joined: true, ...live } : null) : { store: entry.store, link, ...live }
}

/** The kept shares in `storage` (the tab's sessionStorage), in the order
 *  they were opened: the last is the one shown after a reload. */
export function keptShares(storage: Storage): KeptShare[] {
    try {
        const list = JSON.parse(storage.getItem(KEPT_SHARES) ?? 'null')
        if (Array.isArray(list)) return list.map(readKept).filter((entry): entry is KeptShare => !!entry)
        const one = readKept(JSON.parse(storage.getItem(KEPT_SHARE) ?? 'null'))
        return one ? [one] : []
    } catch {
        return []
    }
}

export function keepShares(storage: Storage, list: KeptShare[]): void {
    storage.removeItem(KEPT_SHARE)
    if (list.length) storage.setItem(KEPT_SHARES, JSON.stringify(list))
    else storage.removeItem(KEPT_SHARES)
}

/** The kept share opened last, or null. */
export function keptShare(storage: Storage): KeptShare | null {
    return keptShares(storage).at(-1) ?? null
}

/** One share kept (put last; an entry of the same store replaced), or,
 *  with null, every kept share forgotten. */
export function keepShare(storage: Storage, kept: KeptShare | null): void {
    if (!kept) return keepShares(storage, [])
    keepShares(storage, [...keptShares(storage).filter((entry) => entry.store !== kept.store), kept])
}

/** One kept share forgotten, by its store. */
export function forgetShare(storage: Storage, store: string): void {
    keepShares(storage, keptShares(storage).filter((entry) => entry.store !== store))
}

/** `ShareHostOptions.remember` for the page: each share kept in `storage`,
 *  its live choice kept when it is the same share opened again (a reload's
 *  rejoin is no choice); null with a store forgets that one, null alone
 *  all of them. */
export function rememberShare(storage: Storage): (opened: KeptShare | null, store?: string) => void {
    return (opened, store) => {
        if (!opened) return store ? forgetShare(storage, store) : keepShares(storage, [])
        const before = keptShares(storage).find((entry) => entry.store === opened.store)
        const same = before && before.link === opened.link
        keepShare(storage, same && before.live === false ? { ...opened, live: false } : opened)
    }
}

/** A kept entry changed in place (its order kept). */
function updateKept(storage: Storage, store: string, patch: Partial<KeptShare>): void {
    keepShares(storage, keptShares(storage).map((entry) => (entry.store === store ? { ...entry, ...patch } : entry)))
}

/** The share id a kept entry names: a joined one is kept under it; one
 *  made here names it in its link. */
function shareIdOf(entry: KeptShare): string | null {
    return entry.joined ? entry.store : entry.link ? (parseShareLink(entry.link)?.share ?? null) : null
}

/**
 * The person's live choice on each kept share, kept with it: "Stop editing
 * live" marks the share it was on not live, going live again marks it
 * live, so a reload honours what was chosen (a joiner that stopped came
 * back live and showed itself to the host again:
 * critic-rejoin-after-stop-live). Leaving the note for another file (away,
 * its share's slot kept) is no choice. Returns an unsubscribe.
 */
export function keepLiveChoice(editor: MarkdownEditor, storage: Storage): () => void {
    const live = liveOf(editor)
    if (!live) return () => {}
    const entryOf = (shareId: string | null) => (shareId ? (keptShares(storage).find((entry) => shareIdOf(entry) === shareId) ?? null) : null)
    // Read afresh each time: an editor's storage may be a copy of the one
    // the extension writes (its listeners shared).
    let was = !!live.live
    let onShare: string | null = was ? (shareOf(editor)?.state?.share.id ?? null) : null
    return live.subscribe(() => {
        const current = liveOf(editor)
        const now = !!current?.live
        if (now === was) return
        was = now
        if (now) {
            onShare = shareOf(editor)?.state?.share.id ?? null
            const entry = entryOf(onShare)
            if (entry) updateKept(storage, entry.store, { live: true })
            return
        }
        const left = onShare
        onShare = null
        // Away: its note left for another file, live again on the return.
        if (left && current?.awayFrom?.().some((slot) => slot.share === left)) return
        // Only while the share is open (a share being left or forgotten has
        // its own word).
        const entry = entryOf(left)
        if (entry && shareOf(editor)?.shares?.().some((state) => state.share.id === left)) updateKept(storage, entry.store, { live: false })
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
export function demoDriver(left: () => MarkdownEditor | null, right: () => MarkdownEditor | null, more: () => MarkdownEditor[] = () => []) {
    const page = () => {
        const editor = left()
        if (!editor) throw new Error('No editor yet')
        return editor
    }
    const joiner = () => right() ?? page()
    // The page's, the first peer's, and any more peers' (`?peer=N`).
    const editors = () => [left(), right(), ...more()].filter((editor, i, all): editor is MarkdownEditor => !!editor && all.indexOf(editor) === i)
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
        /** Share, open the link in every peer, go live: the flow in one call. */
        all: async () => {
            const link = await share()
            const peers = editors().filter((editor) => editor !== left())
            if (peers.length) for (const peer of peers) await shareOf(peer)!.open(link)
            else await join(link)
            await live()
            return link
        },
    }
}

// ==============================================================================
// Sharing in a workspace: a share is one tab's, and follows its note
// ==============================================================================
//
// A workspace keeps an editor per tab, and every one is made with the same
// `sharingOptions`: the same device, the same transport. The editor's share
// state is its own, though (`ShareStorage`: the shares it made or joined,
// their replication, the live session), and two things hold only once per
// device and share: a share's replication and its live channel have one
// reader per transport (storage's contract), and a device is one replica of
// a live note. So in a workspace:
//
// - **A share is held by one tab.** The tab that made or joined it holds
//   it: its indicator, its "Edit live", its session. Another tab showing
//   the same note knows nothing of the share; what it writes still reaches
//   the share's holders while nobody here is live, through the vault's log,
//   which the share follows.
// - **A share made here follows its note** (`claim`). When a tab loads a
//   note whose kept share no tab holds (after a reload, or after the tab
//   that held it was closed), that tab opens the share again, and goes
//   live again if the person had not stopped. So a reload brings each
//   share back into the tab that shows its note (`restore` opens one for
//   a note no tab shows), and closing the tab of a live note ends the
//   session cleanly (the editor's own `destroy`) without losing the share.
// - **One live editor per note** (`guard`). While a note is live in one
//   tab, any other tab showing it is read-only and says why: typed there,
//   the words would be written to the file behind the live session's back
//   and overwritten by its next save.
//
// What this does not make right (said in the README too): a share joined
// in a tab is that tab's alone (its files are the share's store, not the
// vault), so closing the tab leaves the share until its link is opened
// again or the page reloaded; and "Share this note…" in a second tab on a
// note another tab already shares makes a second share of it, since that
// tab cannot see the first.

/** What a tab says while its note is live in another one. */
export const LIVE_ELSEWHERE = 'This note is being edited live in another tab: it is read-only here.'

export interface TabsSharing {
    /** A tab's editor, as it is made. */
    adopt(editor: MarkdownEditor): void
    /** The shares kept before a reload, each back in a tab. */
    restore(): Promise<void>
}

/** After Tiptap's `create`, when the share's methods are installed. */
const created = (editor: MarkdownEditor) =>
    new Promise<void>((resolve) => ((editor as unknown as { isInitialized?: boolean }).isInitialized ? resolve() : editor.on('create', () => resolve())))

export function sharesInTabs(options: {
    /** Where the shares are kept across a reload (the tab's sessionStorage). */
    storage: Storage
    /** Every tab's editor made so far. */
    editors: () => readonly MarkdownEditor[]
    /** A new tab on `path` (null: an empty one), shown; its editor. */
    openTab: (path: string | null) => MarkdownEditor
}): TabsSharing {
    const { storage } = options
    const alive = () => options.editors().filter((editor) => !editor.isDestroyed)
    /** The note a kept share was made of, as its link names it. */
    const noteOf = (entry: KeptShare) => (entry.link ? (parseShareLink(entry.link)?.open?.split('#')[0] ?? null) : null)
    /** Whether `editor` is on the vault's own files (not a joined share's). */
    const onOwnFiles = (editor: MarkdownEditor) => !shareOf(editor)?.joinedFrom()

    // ── A share made here follows its note ──
    /** The kept shares a tab holds or is opening, by their store. */
    const held = new Map<string, MarkdownEditor>()
    async function claim(editor: MarkdownEditor) {
        const path = persistenceOf(editor)?.options.filepath
        if (!path || !onOwnFiles(editor)) return
        for (const entry of keptShares(storage)) {
            if (entry.joined || noteOf(entry) !== path) continue
            const id = shareIdOf(entry)
            const holder = held.get(entry.store)
            if ((holder && !holder.isDestroyed) || (id && alive().some((each) => shareOf(each)?.shares().some((state) => state.share.id === id)))) continue
            held.set(entry.store, editor)
            try {
                await created(editor)
                await shareOf(editor)!.reopen(entry.store, entry.link)
            } catch (error) {
                console.warn('A kept share could not be opened again:', error)
                held.delete(entry.store)
                forgetShare(storage, entry.store)
                continue
            }
            // Live again where the person had not stopped, if the note is
            // still the one shown.
            const live = liveOf(editor)
            if (entry.live !== false && !editor.isDestroyed && persistenceOf(editor)?.options.filepath === path && live && !live.live && live.mayGoLive()) void liveByDefault(editor)
        }
    }

    // ── One live editor per note ──
    /** The tabs made read-only here (never one the editor made so itself). */
    const guarded = new Set<MarkdownEditor>()
    /** The file a tab shows, as one name across tabs: its path in the
     *  vault, or in the share whose store its files are. (Not the
     *  filesystem object: each editor wraps the vault's in its own.) */
    const fileOf = (editor: MarkdownEditor) => {
        const path = persistenceOf(editor)?.options.filepath
        if (!path) return null
        return `${onOwnFiles(editor) ? 'vault' : `share ${shareOf(editor)?.state?.share.id ?? ''}`}:${path}`
    }
    function guard() {
        const editors = alive()
        for (const editor of editors) {
            const file = fileOf(editor)
            const liveElsewhere = !!file && editors.some((other) => other !== editor && !!liveOf(other)?.live && fileOf(other) === file)
            if (liveElsewhere && !guarded.has(editor)) {
                guarded.add(editor)
                editor.setEditable(false)
                showToolbarStatus(editor, LIVE_ELSEWHERE)
            } else if (!liveElsewhere && guarded.has(editor)) {
                guarded.delete(editor)
                editor.setEditable(true)
                clearToolbarStatus(editor)
            }
        }
        for (const editor of guarded) if (editor.isDestroyed) guarded.delete(editor)
    }

    return {
        adopt(editor) {
            keepLiveChoice(editor, storage)
            persistenceOf(editor)?.subscribe((event) => {
                if (event.type === 'load') void claim(editor)
                if (event.type === 'load' || event.type === 'close') guard()
            })
            // (Live mode's storage is there once the editor is created.)
            void created(editor).then(() => {
                if (editor.isDestroyed) return
                liveOf(editor)?.subscribe(guard)
                guard()
            })
            // A tab closed: the tabs it kept read-only are free, and what
            // it held goes to a tab that shows its note already (else to
            // the next one to load it). After the editor is gone: its own
            // `destroy` ends its session and closes its shares first.
            editor.on('destroy', () => {
                for (const [store, holder] of held) if (holder === editor) held.delete(store)
                queueMicrotask(() => {
                    guard()
                    for (const each of alive()) void claim(each)
                })
            })
        },
        async restore() {
            for (const entry of keptShares(storage)) {
                if (entry.joined && entry.link) {
                    // A joined share's files are its own store's: a tab of
                    // its own, as it had (the link opens its note there).
                    const editor = options.openTab(null)
                    try {
                        await created(editor)
                        showToolbarStatus(editor, 'Joining the share open before the reload…')
                        await shareOf(editor)!.open(entry.link)
                        clearToolbarStatus(editor)
                        if (entry.live === false) continue
                        const error = await liveByDefault(editor)
                        if (error) showToolbarStatus(editor, `Opened again, not live: ${error.message}`)
                    } catch (error) {
                        console.warn('A share open before the reload could not be opened again:', error)
                        forgetShare(storage, entry.store)
                        showToolbarStatus(editor, `The share open before the reload was not opened again: ${String((error as Error)?.message ?? error)}`)
                    }
                    continue
                }
                const note = noteOf(entry)
                const showing = alive().find((editor) => onOwnFiles(editor) && persistenceOf(editor)?.options.filepath === note)
                // In the tab that shows its note; else a tab is opened on
                // the note (its load claims the share); a share whose note
                // is not known (an older kept entry) in the first tab, as
                // the single editor reopens it.
                if (note && showing) await claim(showing)
                else if (note) options.openTab(note)
                else {
                    const first = alive()[0]
                    if (!first) continue
                    held.set(entry.store, first)
                    await created(first)
                    await shareOf(first)!.reopen(entry.store, entry.link).catch(() => forgetShare(storage, entry.store))
                }
            }
        },
    }
}
