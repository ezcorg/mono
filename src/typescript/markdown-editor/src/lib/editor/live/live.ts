// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Editor } from '@tiptap/core'
import { decodeChange } from '@automerge/automerge/slim'
import { keptPosition } from '../extensions/doc-diff'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Connection, Signer, Transport, VfsInterface } from '@joinezco/storage'
import { covers, decodeKey, ed25519Verifier, encodeKey, parseShareLink, type DeviceKey, type GrantRecord, type Role, type Share } from '@joinezco/vault'
import { persistenceOf } from '../extensions/filesystem'
import { emptyUncoveredFences } from '../extensions/codeblock'
import { ensureId } from '../extensions/front-matter'
import { settingsOf } from '../settings'
import { popover, type Popover } from '../ui/popover'
import { initLive, liveSession, liveSessionKey, unknownContent, type LiveSession, type SignedChange, type Verdict, type Verify } from './sync-plugin'
import { inShare, shareOf, viewOf } from './share'
import { presence, type PresenceTiming, redrawSuggestions, suggestionsPlugin, type Presence } from './workspace'
import { ownStretchesOf, ownSuggestionsPlugin } from './own-suggestions'
import { fenceFilesPlugin } from './fence-files'

// ==============================================================================
// Live mode: the open note as an Automerge document, judged by the share
// ==============================================================================
//
// "Edit live" opens a `liveSession` (sync-plugin.ts) on the open note:
//
// - its document id is the note's front matter `id:` (given one through the
//   host's `assignId` when it has none), the envelope's `doc` on every
//   message, and the sidecar's folder, `.vault/live/<id>/` in the share's
//   store (or the vault's): every change and its signature as files, read
//   back on re-entry so the history (and who wrote what) goes on;
// - its peers are the share's: a connection on the share's live channel
//   (`ezco/live/<share id>`, on the share's transport, beside its sync
//   channel) with every replica that holds a grant, the lower key opening it;
// - every change is judged by the share's auth log at the auth head its
//   author saw, which the change's message carries (`auth:<head>`): a
//   contributor's is applied, a commenter's is held as a suggestion (beside
//   the document, not in it), a change by a key with no grant at that head
//   is refused and never forwarded, and one naming a head this replica has
//   not got waits for the record;
// - the file is written back by one replica only: the sharer when it is
//   live and connected, else the lowest device key among the live peers,
//   through the editor's own persistence (the others' saves are refused by
//   `canSave`, and a file arriving is not taken back in while live).
//
// A session is bound to its note, not to the editor (5b): the editor that
// leaves the note for another file (a load, the settings file, a close)
// ends the session on it first, synchronously, before the other file is put
// in its place (`persistence.leaving`), and starts it again from the sidecar
// when the note is opened again. Nothing of another file is ever taken for
// an edit of the note, no caret is sent or drawn in another file, and live
// mode starts only on a note the share's grant covers.
//
// Authorship is drawn from the session (`authorsBetween`) as a tint per
// writer when `live.showAuthors` is on, with a card on hover naming the
// writer (the grant's name, else the key's start) and the time.

export interface LiveHostOptions {
    /** Who writes: a `Signer` whose `id` is the hex Ed25519 public key
     *  Automerge's `author` must be. By default the share's device key
     *  (`share.device`, written as hex). */
    signer?: Signer
    /** Judges a change (see `Verify`); by default the share's auth log, or
     *  a signature check alone without a share. */
    verify?: Verify
    /** The pause after which typing becomes a change (750 ms). */
    pause?: number
    /** Typing without a pause becomes a change after this long at most
     *  (2000 ms); a word ended does sooner (see `LiveSession`'s `update`). */
    maxWait?: number
    /** So many edits waiting, or a paste of so many characters, make a
     *  change at once (64). */
    maxOps?: number
    /** Peers' carets (`live.presence`, on by default) unless false here. */
    presence?: boolean
    /** How often peers are looked for and told this replica is here (ms, 10 s). */
    heartbeat?: number
    /** A peer heard from within this long counts as here (ms, 30 s): the
     *  liveness window. Keep it a few heartbeats long. */
    liveFor?: number
    /** Presence's windows (`PresenceTiming`): the caret's throttle, how
     *  often it is said again, when an unheard peer's caret goes. */
    presenceTiming?: PresenceTiming
}

/**
 * The timing windows of live mode, as a host may set them: the editor's
 * defaults are the ones a person needs (a change about a word, peers
 * looked for every ten seconds, gone after thirty); a test sets them small
 * so a scenario proves a window's behaviour in a second (the demo's
 * `?timing=fast`, `src/demo/sharing.ts`) instead of waiting it out.
 */
// The flush pause and `maxWait` are not shortened: they are shorter than
// any wait a scenario makes already, and a `maxWait` shorter than typing a
// URL split the URL (SESSION.md, the autolink fixed mid-URL), which a
// person typing at speed never meets.
export const FAST_LIVE_TIMING: Pick<LiveHostOptions, 'heartbeat' | 'liveFor' | 'presenceTiming'> = {
    heartbeat: 500,
    liveFor: 2000,
    presenceTiming: { throttle: 50, heartbeat: 500, forget: 2000, sweep: 250 },
}

export interface LiveStorage {
    /** A session runs: fences read no file, the file is written by one replica. */
    live: boolean
    /** The bridges this replica runs beside its session: a session per
     *  other share of the note it administers (m5-share-coverage.md). */
    bridges?: () => { share: string; peers: number; ready: boolean; changes: number }[]
    /** @internal */
    stopBridges?: () => void
    /** The sharer said, on this session, that it bridges the note to
     *  another share (the status's "sharer away" says so only then). */
    bridgedHeard?: boolean
    /** Whether this replica may write the note's file now. */
    canSave: () => boolean
    /** Why not: `role` (a reader's or a commenter's share), `owner`
     *  (another replica writes it), `schema` (content Markdown would lose). */
    unsavable: () => 'role' | 'owner' | 'schema' | null
    session: LiveSession | null
    /** The note's id in live mode. */
    docId: string | null
    /** A change refused for want of a grant (or of the right to edit):
     *  who wrote it, for the status line. */
    provenance: { author: string; hash: string; why: Refusal } | null
    /** This replica only reads the live note (a read link's holder). */
    readOnly(): boolean
    start(): Promise<void>
    stop(): Promise<void>
    /** Whether this replica writes the file. */
    owner(): boolean
    /** Whether a version of the note's file is a live render (the CRDT's,
     *  written by this replica or a live writer of the note): one a live
     *  save may go on top of. Any other holds words the CRDT has not (an
     *  editor not live, a tool), kept as a copy first (filesystem.ts). */
    isRender(head: { id: string; author?: string | null }): boolean
    /** The writer's name: a grant's `name`, else the start of the key. */
    nameOf(author: string): string
    /** While a joiner's keys are held past live mode's first 6 s for a
     *  document still on its way (`liveByDefault`): whose it is (a key),
     *  said in the live status ("waiting for the note from …"). */
    waitingForNote: string | null
    /** Why the last start of live mode ended not live without the note
     *  having come (a joiner's): `other-link`, the sharer is live on the
     *  note by another of its links and does not bridge them (`live.bridge`
     *  off); `no-answer`, the sharer did not give the note within the
     *  hold's wait. The note is then edited and saved as when not live
     *  (through the share's sync); the status says so. Null otherwise. */
    notLive: { why: 'other-link' | 'no-answer'; key: string | null } | null
    /** @internal Live mode left at once, for `why` (the hold's end, the
     *  sharer's answer): the note editable as when not live. */
    giveUp?: (why: 'other-link' | 'no-answer', key: string | null) => Promise<void>
    /** The host allows carets (`live.presence` decides beyond it). */
    presenceAllowed(): boolean
    /** The others' carets drawn now (tests, a host's list of who is here). */
    carets(): { key: string; name: string; pos: number | null; anchor: number | null }[]
    /** The live peers connected now, by key, when each was last heard from
     *  (ms since the epoch; null when not yet), and whether they said they
     *  left the note for another file (`away`: still in the share, not here). */
    people(): { key: string; seen: number | null; away: boolean }[]
    /** Live on a note this editor has left for another file: live again,
     *  by itself, when the note is opened again. With several shares open,
     *  any of them (one away slot per share: `awayFrom`). */
    suspended(): boolean
    /** The notes left live, one per share (the note's id, its share's id,
     *  the live connections kept for the return): what each share's peers
     *  see as "elsewhere in the share". */
    awayFrom(): { share: string | null; docId: string; connections: number }[]
    /** The live envelopes received here lately (at most the last 2000),
     *  by the share whose live channel brought them: the test surface's
     *  proof that nothing of one share's note reaches another's peers. */
    received(): { share: string; doc: string; t: string }[]
    /** Whether the note shown may go live: always without a share; with
     *  one, only a note its grant covers (its paths), so nothing of a note
     *  outside it travels on the share's live channel. */
    mayGoLive(): boolean
    subscribe(listener: () => void): () => void
}

export { keptPosition } from '../extensions/doc-diff'

export function liveOf(editor: Editor): LiveStorage | undefined {
    return (editor.storage as unknown as Record<string, unknown>).liveSession as LiveStorage | undefined
}

/**
 * Live by default (`live.auto`, on): a link made or opened by a person (the
 * share dialogs, a link pasted in the toolbar's field) starts live mode,
 * whatever the grant (a reader's live note is read-only and sees the others'
 * edits); resolves to why it could not start, or null. Not
 * `share.make`/`share.open` themselves: those are a host's
 * calls, which say for themselves whether to go live.
 */
export async function liveByDefault(editor: Editor): Promise<Error | null> {
    if (settingsOf(editor)?.get('live.auto') === false) return null
    // Keys and clicks the instant the note shows (a joiner's: its live
    // document not attached yet, then read in whole): the input is held
    // (`persistence.hold`, the keys kept) until the session is ready and
    // drawn, and typed then where the caret is; the caret a click put down
    // meanwhile is kept across the session's reading-in (`keepCaret`).
    // Typed at once, a key was lost, and the words went to a paragraph
    // after the note's end.
    const persistence = persistenceOf(editor)
    persistence?.hold(true)
    let held = true
    const release = () => {
        if (!held) return
        held = false
        requestAnimationFrame(() => {
            if (persistence && persistence.heldFor === (persistence.options.filepath ?? null)) persistence.heldFor = null
            persistence?.hold(false)
        })
        say(null)
    }
    // The wait past 6 s said in the live status, whose it is: the keys held
    // otherwise sat in silence under "synced … live" for up to 30 s.
    const say = (key: string | null) => {
        const live = liveOf(editor) as (LiveStorage & { notify?: () => void }) | undefined
        if (!live || live.waitingForNote === key) return
        live.waitingForNote = key
        live.notify?.()
    }
    // Another note opened meanwhile (the person moved on): the keys kept for
    // this one are dropped there (`heldFor`, `loadFileNow`), never typed
    // into that one.
    if (persistence) persistence.heldFor = persistence.options.filepath ?? null
    // Let go once the session is ready (its document read in and drawn),
    // whatever else its start still waits for (peers being reached); once
    // the start is over without a session (nothing to go live on); or after
    // 6 s, unless the document is on its way then (below): the hold never
    // outlives a slow start. Not after half a second without a session, as
    // it was: a start slower than that (Automerge loaded, the sidecar read,
    // under load) let the keys go, the session then made the note read-only
    // under them (the focus taken off it, keys lost) and read the joined
    // document in over what had been typed meanwhile, and the caret went to
    // the note's end (acc3-first-keys-*).
    // On its way: a session not ready with a live connection standing (a
    // peer reached, its answer not in). A host answering later than 6 s (a
    // loaded machine) had the keys let go onto a note not editable until
    // the document came, and every one was lost (accept-load-livehost6500-*,
    // m4-load.md). Held then up to 30 s; a session with no connection (no
    // peer live on the note) lets go at 6 s, as before.
    const since = Date.now()
    let started = false
    const watch = setInterval(() => {
        const session = liveOf(editor)?.session
        const elapsed = Date.now() - since
        const coming = !!session && !session.ready && session.peers().length > 0
        if (session?.ready || (started && !session) || elapsed > 30_000 || (elapsed > 6000 && !coming)) {
            clearInterval(watch)
            // The wait over and the note still not come (a joiner's session
            // the sharer never answered, or answered nothing heard): the
            // keys were let go onto a note taking no typing (`editable`
            // false until the document comes), and lost, under "live". Live
            // mode is left first (`giveUp`, said in the status), so the
            // keys held are typed into the note as when not live, and saved
            // through the share's sync (m5-share-coverage.md, the final
            // pass's fix).
            const giveUp = liveOf(editor)?.giveUp
            if (session && !session.ready && giveUp) {
                void giveUp('no-answer', ((session.peers()[0] as { remote?: string } | undefined)?.remote) ?? null).finally(release)
                return
            }
            release()
            return
        }
        if (elapsed > 6000) say(((session!.peers()[0] as { remote?: string }).remote) ?? null)
    }, 30)
    try {
        await liveOf(editor)?.start()
        started = true
        return null
    } catch (error) {
        clearInterval(watch)
        release()
        // Said by the caller where the person is looking (the field after
        // a join): a note opened and silently not live looked live-less
        // with no reason given.
        console.warn('Edit live:', error)
        return error instanceof Error ? error : new Error(String(error))
    }
}

/** The not-editable inline box of the note (a widget) the browser's caret
 *  stands in, or just after (unless `insideOnly`), where Firefox types
 *  nothing; or null. */
function besideWidget(root: HTMLElement, insideOnly = false): Element | null {
    const selection = root.ownerDocument.getSelection()
    const node = selection?.focusNode
    if (!selection || !node || !selection.isCollapsed || !root.contains(node)) return null
    // A widget's box (`ProseMirror-widget`: a suggestion's drawn words, a
    // peer's caret), not an inline node of the note's own drawn not
    // editable (a footnote's mark, a formula, a wikilink), beside which the
    // browser types and the note's input rules read what it typed.
    const widgetOf = (el: Element | null | undefined) => {
        const box = el?.closest('.ProseMirror-widget')
        return box && box !== root && root.contains(box) && box.closest('[contenteditable="false"]') ? box : null
    }
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
    const inside = widgetOf(element)
    if (inside) {
        // The outermost such box inside the note: the widget itself.
        let widget: Element = inside
        for (let up = widgetOf(widget.parentElement); up; up = widgetOf(up.parentElement)) widget = up
        return widget
    }
    if (insideOnly) return null
    const before = node.nodeType === Node.ELEMENT_NODE ? node.childNodes[selection.focusOffset - 1] : selection.focusOffset === 0 ? node.previousSibling : null
    return before?.nodeType === Node.ELEMENT_NODE && (before as Element).matches('.ProseMirror-widget') && (before as Element).closest('[contenteditable="false"]') ? (before as Element) : null
}

const hexOf = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const bytesOf = (hex: string) => new Uint8Array((hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
/** A device key (base64url) as Automerge's hex author, and back. */
export const authorOf = (id: string) => hexOf(decodeKey(id))
export const keyOf = (author: string) => encodeKey(bytesOf(author))
/** The start of a key, as a writer with no name is shown. */
export const shortKey = (id: string) => id.slice(0, 8)

/** A device key as the session's signer (its id written as hex). */
export function liveSigner(device: DeviceKey): Signer {
    return { id: authorOf(device.id), sign: (bytes) => device.signer.sign(bytes) }
}

export { inShare } from './share'

/** The live channel of a share: its connections carry the live sessions. */
export const liveChannel = (shareId: string) => `ezco/live/${shareId}`

/** The device key an address names, as a connection's `remote` names it
 *  (unpadded base64url): `memory:<key>`, `ws:<key>`, the bare key, or
 *  `iroh:<endpoint id>;relay=…`, whose id is the key's 32 bytes in hex
 *  (iroh-web's `keyOfEndpoint`, which names its connections' remotes; not
 *  imported: the editor knows no transport). A key has no `:` or `;`. */
export function keyOfAddress(address: string): string {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(address)?.[1]?.toLowerCase()
    const id = (scheme ? address.slice(scheme.length + 1) : address).split(';')[0]
    if (scheme !== 'iroh' || !/^(?:[0-9a-f]{2})+$/i.test(id)) return id
    let binary = ''
    for (let i = 0; i < id.length; i += 2) binary += String.fromCharCode(parseInt(id.slice(i, i + 2), 16))
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * One reader per transport and channel (storage's contract): the loop that
 * accepts a share's live connections is started once and lives as long as
 * the transport, handing each connection to whoever takes them now (the
 * live note of that share in this page), or, with nobody, saying goodbye.
 */
const acceptors = new WeakMap<Transport, Map<string, { take: ((connection: Connection) => void) | null }>>()

function acceptOn(transport: Transport, channel: string, take: ((connection: Connection) => void) | null): void {
    let channels = acceptors.get(transport)
    if (!channels) acceptors.set(transport, (channels = new Map()))
    const known = channels.get(channel)
    if (known) {
        known.take = take
        return
    }
    const entry = { take }
    channels.set(channel, entry)
    void (async () => {
        for await (const connection of transport.accept(channel)) {
            if (entry.take) entry.take(connection)
            else {
                connection.postMessage({ v: 1, doc: '', t: 'bye' })
                connection.close?.()
            }
        }
    })()
}

/** How far apart two devices' clocks may be when a grant and a change
 *  made just after it are compared. */
const CLOCK_SKEW = 60_000

/**
 * The share's judgement of a change: the auth head the change names
 * (`auth:<id>` in its message) and the grant it names (`grant:<id>`, which
 * must be the author's) must be in this replica's log (else the change
 * waits for them); then the author's role is the best this replica has seen
 * granted them (grants issued by the change's time, give or take a minute
 * of clocks, and unexpired by this replica's clock now). Not yet the causal
 * position §3.2 asks for: see below.
 *
 * Not the chain up to the head alone: the vault's auth log has a root per
 * holder (a joiner's self-issued grant names no `prev`, as it is made
 * before the joiner has the log), so the head an author names need not lie
 * on their own grant's chain. Until the log is one chain (a joiner's grant
 * naming the head it was let in at), the head is the "has the verifier
 * seen what the author saw" test, and time orders the grants.
 */
export type Refusal = 'no-grant' | 'read' | 'grant'

export function shareVerify(share: Share, refused: (author: string, hash: string, why: Refusal) => void): Verify {
    return async (author, hash, signature, change) => {
        const key = keyOf(author)
        if (!(await ed25519Verifier.verify(key, hash, signature))) return false
        const head = /^auth:(\S+)/.exec(change.message ?? '')?.[1]
        if (!head) {
            refused(key, hexOf(hash), 'no-grant')
            return false
        }
        // The head the author saw, and the grant they wrote under: both must
        // be here before the change is judged (they travel with the share's
        // sync, which may lag the live channel).
        const grant = /\bgrant:(\S+)/.exec(change.message ?? '')?.[1]
        if (!share.auth.has(head) || (grant && !share.auth.has(grant))) return 'wait'
        // The grant named must be the author's own.
        if (grant && (share.auth.all().find((record) => record.id === grant) as { subject?: string } | undefined)?.subject !== key) {
            refused(key, hexOf(hash), 'grant')
            return false
        }
        const at = change.time * 1000
        // Expiry by this replica's clock: a grant expired now writes nothing
        // new, whatever time the change claims (an author's clock is theirs).
        const now = Date.now()
        let role: Role | null = null
        for (const record of share.auth.all()) {
            if (record.kind !== 'grant' || record.subject !== key) continue
            if (record.time > at + CLOCK_SKEW) continue
            if (record.expiry !== undefined && now > record.expiry) continue
            if (!role || covers(record.role, role)) role = record.role
        }
        const verdict: Verdict = covers(role, 'contribute') ? true : covers(role, 'comment') ? 'suggestion' : false
        if (verdict === false) refused(key, hexOf(hash), role ? 'read' : 'no-grant')
        return verdict
    }
}

/**
 * A change's message: `auth:<head>` (the auth head its author saw, §3.2)
 * and `grant:<id>` (the grant the author writes under), so a verifier
 * judges it only once it has both.
 */
export function authMessage(share: Share): string {
    const mine = share.auth.all().filter((record): record is GrantRecord => record.kind === 'grant' && record.subject === share.device.id)
    const best = mine.reduce<(typeof mine)[number] | null>((top, record) => (!top || covers(record.role, top.role) ? record : top), null)
    return `auth:${share.auth.head()}${best ? ` grant:${best.id}` : ''}`
}

// ------------------------------------------------------------------------------
// The sidecar: `.vault/live/<id>/`, a change and its signature per file
// ------------------------------------------------------------------------------

const sidecarDir = (docId: string) => `.vault/live/${docId.replace(/[^A-Za-z0-9_.-]/g, '_')}`

async function readSidecar(fs: VfsInterface, docId: string): Promise<SignedChange[]> {
    const dir = sidecarDir(docId)
    const names = await fs.readDir(dir).catch(() => [])
    const out: SignedChange[] = []
    for (const [name] of names) {
        if (!name.endsWith('.change')) continue
        const hash = name.slice(0, -'.change'.length)
        const bytes = await fs.readFile(`${dir}/${name}`).catch(() => null)
        const signature = await fs.readFile(`${dir}/${hash}.sig`).catch(() => null)
        if (!bytes || !signature) continue
        out.push({ bytes: bytesOf(bytes.trim()), signature: bytesOf(signature.trim()) })
    }
    return out
}

/** Sidecar writes one after another: two at once both saw no folder and
 *  both made it, the second over the first's files. */
let sidecarWrites: Promise<unknown> = Promise.resolve()
const queued = <T>(write: () => Promise<T>): Promise<T> => {
    const next = sidecarWrites.then(write, write)
    sidecarWrites = next.catch(() => {})
    return next
}

function writeSidecar(fs: VfsInterface, docId: string, change: SignedChange, hash: string): Promise<void> {
    return queued(() => writeSidecarNow(fs, docId, change, hash))
}

async function writeSidecarNow(fs: VfsInterface, docId: string, change: SignedChange, hash: string): Promise<void> {
    if (!change.signature) return
    const dir = sidecarDir(docId)
    if (!(await fs.exists(dir))) await fs.mkdir(dir, { recursive: true })
    // Hex text: every filesystem here takes text; a change is small.
    await fs.writeFile(`${dir}/${hash}.change`, hexOf(change.bytes))
    await fs.writeFile(`${dir}/${hash}.sig`, hexOf(change.signature))
}

/** What the sidecar keeps beside the changes: the file's version when live
 *  mode was left, and the suggestions dropped here. */
interface SidecarState {
    version?: string | null
    dropped: string[]
    /** A session was running when this was last written: the page went
     *  away while live (a reload, a crash), not by "Stop editing live". */
    open?: boolean
}

async function readSidecarState(fs: VfsInterface, docId: string): Promise<SidecarState> {
    const text = await fs.readFile(`${sidecarDir(docId)}/state.json`).catch(() => null)
    try {
        const state = text ? JSON.parse(text) : {}
        return { ...(state.version !== undefined ? { version: state.version } : {}), dropped: Array.isArray(state.dropped) ? state.dropped : [], ...(state.open ? { open: true } : {}) }
    } catch {
        return { dropped: [] }
    }
}

function writeSidecarState(fs: VfsInterface, docId: string, update: Partial<SidecarState>): Promise<void> {
    return queued(() => writeSidecarStateNow(fs, docId, update))
}

async function writeSidecarStateNow(fs: VfsInterface, docId: string, update: Partial<SidecarState>): Promise<void> {
    const dir = sidecarDir(docId)
    const before = await readSidecarState(fs, docId)
    const state = { ...before, ...update }
    if (update.dropped) state.dropped = [...new Set([...before.dropped, ...update.dropped])]
    if (!(await fs.exists(dir))) await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(`${dir}/state.json`, JSON.stringify(state))
}

// ------------------------------------------------------------------------------
// Who wrote what, drawn
// ------------------------------------------------------------------------------

const authorsKey = new PluginKey<DecorationSet>('liveAuthors')
/** How many tints there are (`--ezco-mde-author-0` … in styles.ts). */
export const AUTHOR_HUES = 6

/** A key's own tint, from the key alone. */
function baseHue(key: string): number {
    let h = 0
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
    return h % AUTHOR_HUES
}

// Six tints out of two colours (the accent and the warning, styles.ts) read
// as three pairs: a colour and its ink-darkened kin (0 and 3, 1 and 4, 2 and
// 5). From the key alone, two people of three met in one tint or one pair
// about a third of the time, and a third person could not tell them apart
// (accept-ps-1n-three-people). So among the people present the tints are
// spread: in key order, each keeps its own tint unless an earlier one's is
// in the same pair, then takes the first tint of a pair no one has
// (`SPREAD`), then any tint no one has. Deterministic: every replica that
// sees the same people (itself among them) gives each the same tint.
const pairOf = (hue: number) => hue % 3
const SPREAD = [0, 1, 2, 3, 4, 5]
const presentBy = new Map<object, Set<string>>()
let spread = new Map<string, number>()

/** The keys `owner` (a live session's storage) counts present: itself and
 *  the peers it draws. The tints are spread over every owner's in this page. */
export function setPresent(owner: object, keys: Iterable<string> | null): boolean {
    if (keys) presentBy.set(owner, new Set(keys))
    else presentBy.delete(owner)
    const all = [...new Set([...presentBy.values()].flatMap((set) => [...set]))].sort()
    const next = new Map<string, number>()
    const pairs = new Set<number>()
    const hues = new Set<number>()
    for (const key of all) {
        let hue = baseHue(key)
        if (pairs.has(pairOf(hue))) hue = SPREAD.find((h) => !pairs.has(pairOf(h))) ?? SPREAD.find((h) => !hues.has(h)) ?? hue
        pairs.add(pairOf(hue))
        hues.add(hue)
        next.set(key, hue)
    }
    const changed = next.size !== spread.size || [...next].some(([key, hue]) => spread.get(key) !== hue)
    spread = next
    return changed
}

/** A key's tint: its own, spread from the others present (`setPresent`). */
export function hueOf(key: string): number {
    return spread.get(key) ?? baseHue(key)
}

function authorDecorations(editor: Editor, storage: LiveStorage): DecorationSet {
    const session = storage.session
    const doc = editor.state.doc
    if (!session || !settingsOf(editor)?.get('live.showAuthors')) return DecorationSet.empty
    const decorations = session.authorsBetween(0, doc.content.size).map((run) => {
        const key = run.author ? keyOf(run.author) : ''
        return Decoration.inline(run.from, run.to, {
            class: 'ezco-mde-author',
            'data-author-hue': String(hueOf(key)),
            'data-author': key,
            'data-time': String(run.time),
        })
    })
    return DecorationSet.create(doc, decorations)
}

// ------------------------------------------------------------------------------
// The extension
// ------------------------------------------------------------------------------

export const Live = Extension.create<{ host: LiveHostOptions | null }, LiveStorage>({
    name: 'liveSession',

    addOptions() {
        return { host: null }
    },

    addStorage() {
        const listeners = new Set<() => void>()
        return {
            live: false,
            canSave: () => true,
            unsavable: () => null,
            session: null,
            docId: null,
            provenance: null,
            readOnly: () => false,
            start: async () => {},
            stop: async () => {},
            owner: () => true,
            isRender: () => false,
            nameOf: (author: string) => shortKey(author),
            waitingForNote: null,
            notLive: null,
            presenceAllowed: () => true,
            carets: () => [],
            people: () => [],
            suspended: () => false,
            awayFrom: () => [],
            received: () => [],
            mayGoLive: () => true,
            subscribe: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
            notify: () => {
                for (const listener of listeners) listener()
            },
        } as LiveStorage & { notify: () => void }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const storage = this.storage as LiveStorage & { presence?: Presence }
        const host = this.options.host ?? {}
        storage.presenceAllowed = () => host.presence !== false
        const carets = presence(editor, storage, hueOf, host.presenceTiming)
        storage.presence = carets
        // Where each is placed in this note (as last drawn), and the other
        // end of their selection (testing.ts reads the fence, line, column).
        storage.carets = () => carets.carets().map(({ key, name, at, anchorAt }) => ({ key, name, pos: at, anchor: anchorAt }))
        let card: Popover | null = null
        return [
            suggestionsPlugin(editor, storage),
            ownSuggestionsPlugin(editor, storage),
            fenceFilesPlugin(editor, storage),
            carets.plugin,
            // A key typed with the browser's caret beside one of live mode's
            // widgets (a suggestion's words, a peer's caret: not-editable
            // inline boxes) at a line's end, as a click there and End leave
            // it: Firefox inserts nothing there, and the keys went nowhere
            // (the host typing at the end of an item holding a commenter's
            // suggestion, acc3-reload-through-comment). Typed at the
            // editor's caret instead; elsewhere the browser types as ever.
            new Plugin({
                key: new PluginKey('typeBesideWidget'),
                // The browser's caret put inside such a box (Firefox's End;
                // a script): both carets taken to where the box stands, as a
                // press on it does (`caretOnPress`). The editor ignores the
                // selection inside its widgets, so it kept its caret where
                // it was (the line's start), and in Chromium put the
                // browser's back there before the next key.
                view: (view) => {
                    const onSelection = () => {
                        if (!view.hasFocus()) return
                        const widget = besideWidget(view.dom, true)
                        if (!widget) return
                        let pos: number
                        try {
                            pos = view.posAtDOM(widget, 0)
                        } catch {
                            return
                        }
                        // The marks chosen for the next key (Ctrl+B) kept:
                        // a caret moved by the editor drops them.
                        if (!view.state.selection.empty || view.state.selection.head !== pos) {
                            // ProseMirror puts the browser's caret there (with
                            // its cursor wrapper when marks are stored).
                            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)).setStoredMarks(view.state.storedMarks))
                            return
                        }
                        // The editor's caret there already: it writes no
                        // selection, so the browser's is put there by hand.
                        const at = view.domAtPos(pos, -1)
                        view.dom.ownerDocument.getSelection()?.collapse(at.node, at.offset)
                    }
                    view.dom.ownerDocument.addEventListener('selectionchange', onSelection)
                    return { destroy: () => view.dom.ownerDocument.removeEventListener('selectionchange', onSelection) }
                },
                props: {
                    handleKeyDown: (view, event) => {
                        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || !view.editable) return false
                        const widget = besideWidget(view.dom)
                        if (!widget) return false
                        // Where the widget stands, not the editor's selection:
                        // the suggestion's and caret's widgets ignore the
                        // selection (`ignoreSelection`), so a caret moved
                        // into one may have left the editor's behind. (The
                        // stored marks, Ctrl+B before the key, still apply:
                        // `insertText` takes them at an explicit range too.)
                        let { from, to } = view.state.selection
                        if (from === to) {
                            try {
                                from = to = view.posAtDOM(widget, 0)
                            } catch {
                                // (a widget no longer drawn: the selection stands)
                            }
                        }
                        // As ProseMirror types a key: the input rules first.
                        // The editor's caret moved after the key: left where
                        // it was (the widget ignores the selection, so it may
                        // be elsewhere on the line), ProseMirror put the
                        // browser's caret back there and the rest of the word
                        // was typed in another place (`ineSecond paragraph.M`).
                        const typed = () => {
                            const tr = view.state.tr.insertText(event.key, from, to)
                            return tr.setSelection(TextSelection.create(tr.doc, from + event.key.length))
                        }
                        if (!view.someProp('handleTextInput', (f) => f(view, from, to, event.key, typed))) view.dispatch(typed().scrollIntoView())
                        return true
                    },
                },
            }),
            // The caret kept across a session's reading-in of the whole note
            // (a joiner's first sight of the live document): a click made
            // just before stays where it was, not at the end. Kept where the
            // two documents agree: before their first difference, or after
            // their last (moved by what differs). They often differ a little
            // (the live document ends with the empty paragraph a note is
            // given on its first edit; a list's spacing read from the file),
            // and asking for the same size lost every such click: the
            // peer's first click on a link opened nothing
            // (final-first-click-link).
            new Plugin({
                key: new PluginKey('keepCaret'),
                appendTransaction: (transactions, before, after) => {
                    const whole = transactions.find((tr) => tr.getMeta(liveSessionKey) === 'remote' && tr.steps.length === 1 && (tr.steps[0] as unknown as { from?: number }).from === 0 && (tr.steps[0] as unknown as { to?: number }).to === tr.before.content.size)
                    if (!whole) return null
                    const kept = keptPosition(before.doc, after.doc)
                    const anchor = kept(before.selection.anchor)
                    const head = kept(before.selection.head)
                    if (anchor === null || head === null) return null
                    if (after.selection.anchor === anchor && after.selection.head === head) return null
                    try {
                        return after.tr.setSelection(TextSelection.create(after.doc, anchor, head)).setMeta('addToHistory', false)
                    } catch {
                        return null
                    }
                },
            }),
            new Plugin<DecorationSet>({
                key: authorsKey,
                state: {
                    init: () => DecorationSet.empty,
                    apply: (tr, set) => (tr.getMeta(authorsKey) ? authorDecorations(editor, storage) : tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
                },
                props: {
                    decorations: (state) => authorsKey.getState(state),
                    handleDOMEvents: {
                        // The card naming the writer, over their text.
                        mouseover: (_view, event) => {
                            const target = (event.target as HTMLElement | null)?.closest?.('.ezco-mde-author') as HTMLElement | null
                            if (!target) {
                                card?.destroy()
                                card = null
                                return false
                            }
                            if (card && (card.instance.reference as Element) === target) return false
                            card?.destroy()
                            const key = target.dataset.author ?? ''
                            const time = Number(target.dataset.time ?? 0)
                            const content = document.createElement('div')
                            content.className = 'ezco-mde-context-menu ezco-mde-author-card'
                            const name = document.createElement('div')
                            name.className = 'ezco-mde-author-card-name'
                            name.dataset.authorHue = target.dataset.authorHue
                            name.textContent = storage.nameOf(key)
                            const when = document.createElement('div')
                            when.className = 'ezco-mde-author-card-time'
                            when.textContent = time ? new Date(time * 1000).toLocaleString() : ''
                            content.append(name, when)
                            card = popover(target, content, { placement: 'top-start', offset: [0, 6] })
                            card.show()
                            return false
                        },
                        mouseleave: () => {
                            card?.destroy()
                            card = null
                            return false
                        },
                    },
                },
                view: () => ({ destroy: () => card?.destroy() }),
            }),
        ]
    },

    onCreate() {
        const editor = this.editor
        const host = this.options.host ?? {}
        const storage = this.storage as LiveStorage & { notify: () => void }
        /** The running session's live connections (none while not live:
         *  a note left keeps its own in its away slot, below). */
        let connections: Connection[] = []
        let peerTimer: ReturnType<typeof setInterval> | undefined
        let unsubscribeShare: (() => void) | null = null
        let unsubscribeSettings: (() => void) | null = null

        const redraw = () => {
            const view = viewOf(editor)
            if (!view) return
            view.dispatch(editor.state.tr.setMeta(authorsKey, true))
            redrawSuggestions(view)
        }
        let redrawing = 0
        const redrawSoon = () => {
            if (redrawing) return
            redrawing = requestAnimationFrame(() => {
                redrawing = 0
                redraw()
            })
        }

        /** Code blocks drawn again, so a fence reads (or stops reading) its file. */
        const rebuildFences = () => {
            const view = viewOf(editor)
            if (!view) return
            const nodeViews = { ...(view.props.nodeViews ?? {}) }
            for (const name of Object.keys(nodeViews)) {
                const make = nodeViews[name]
                nodeViews[name] = (...args: Parameters<typeof make>) => make(...args)
            }
            view.setProps({ nodeViews })
        }

        /** The renders of the note this replica wrote (or found as its
         *  last on starting: the sidecar's, the file it went live on). With
         *  them, a version by a live writer of the note is a render: a key
         *  heard on a live connection that still counts (within the liveness
         *  window, as `people()` counts it, or away on another file, still
         *  live). A writer out of live mode, its `bye` heard or not (a page
         *  gone, a `bye` lost), drops out with the window, and what it
         *  writes after is no render. */
        const renders = new Set<string>()
        storage.isRender = (head) => {
            if (renders.has(head.id)) return true
            const s = share()
            const session = storage.session
            if (!head.author || !s || !session || !covers(s.auth.roleOf(head.author), 'contribute')) return false
            return connections.some((c) => c.remote === head.author && session.heardAt(c) !== null && (session.isLive(c) || awayKeys.has(c.remote)))
        }

        /** The keys of peers that said they left the note for another file
         *  (`away`), until they say they are back (`here`, or a caret). */
        let awayKeys = new Set<string>()
        storage.people = () => {
            const session = storage.session
            if (!session) return []
            // Only those heard from within the liveness window, or
            // connected within it and not heard yet: a port whose other
            // end left without a close (Chromium's `MessagePort`), or that
            // was never heard from at all (a connection its other end
            // dropped, a page hung), stops counting. A connection with no
            // word from it once counted for ever.
            // One entry per person: a peer can hold two connections a
            // while (both sides opened one; one is kept), and was counted
            // twice ("2 peers", fast-suite's timing scenario).
            const byKey = new Map<string, { key: string; seen: number | null; away: boolean }>()
            for (const connection of connections) {
                if (!(session.isLive(connection) || awayKeys.has(connection.remote))) continue
                const seen = session.heardAt(connection)
                const known = byKey.get(connection.remote)
                if (!known || (seen ?? 0) > (known.seen ?? 0)) byKey.set(connection.remote, { key: connection.remote, seen, away: awayKeys.has(connection.remote) })
            }
            return [...byKey.values()]
        }

        /** The share the running session is on, for the session's life.
         *  Not the editor's current share: a joiner's files are switched to
         *  another share's store before the load that suspends the session,
         *  and read from the current share then, the session's heartbeat
         *  would reach the other share's holders. */
        let sessionShare: Share | null = null
        const share = () => (storage.session ? sessionShare : (shareOf(editor)?.state?.share ?? null))
        /** That share's state (its replication, its link): the session's
         *  own, not the current share's (a joiner's heartbeat once synced and
         *  dialled the other link's holders on this channel). */
        const shareState = () => {
            const s = share()
            return s ? (shareOf(editor)?.shares?.().find((state) => state.share.id === s.id) ?? null) : null
        }
        const transport = () => shareOf(editor)?.options?.transport ?? null

        /**
         * Who writes the file: among this replica and the peers heard from
         * lately (`livePeers`: a peer that left, or whose port is open with
         * nobody behind it, is not one), those who may edit; the sharer if
         * it is one of them, else the lowest key. Exactly one, wherever the
         * sharer has gone.
         */
        storage.owner = () => {
            const s = share()
            const session = storage.session
            if (!s || !session) return true
            const me = s.device.id
            const contributes = (key: string) => covers(s.auth.roleOf(key), 'contribute')
            if (!contributes(me)) return false
            const live = new Set(session.livePeers())
            const writers = new Set<string>([me, ...connections.filter((c) => live.has(c)).map((c) => c.remote).filter(contributes)])
            if (writers.has(s.metadata.creator)) return s.metadata.creator === me
            return [...writers].sort()[0] === me
        }

        storage.readOnly = () => {
            const s = share()
            return !!s && !covers(s.role, 'comment')
        }

        storage.mayGoLive = () => {
            const s = share()
            if (!s) return true
            const persistence = persistenceOf(editor)
            const path = persistence?.options.filepath
            // Not live: the current share must hold the note shown (a joined
            // share only in its own store, never the person's own note of
            // the same path: `holdsNote`).
            if (!storage.session) return shareOf(editor)?.holdsNote?.() ?? (!!path && inShare(s, path))
            return !!path && inShare(s, path)
        }

        let lastShare: Share | null = null
        // Taken now: an editor's last save comes as it is destroyed, when its
        // storage is gone.
        const persistenceRef = persistenceOf(editor)
        shareOf(editor)?.subscribe(() => {
            lastShare = share() ?? lastShare
        })
        /** Why this replica may not write the note's file now, or null. */
        storage.unsavable = () => {
            // A share's note is written by its contributors only (the share's
            // log would refuse anyone else's version anyway); the share the
            // note was opened from counts even once it is closed (an editor's
            // last save comes after its share has stopped).
            const s = (lastShare = share() ?? lastShare)
            if (s && persistenceRef?.options.fs === s.store && !covers(s.role, 'contribute')) return 'role'
            if (!storage.live) return null
            if (!storage.owner()) return 'owner'
            if (!editor.isDestroyed && unknownContent(editor.state.doc) > 0) return 'schema'
            return null
        }
        storage.canSave = () => storage.unsavable() === null

        storage.nameOf = (key: string) => {
            const s = share()
            const named = s?.auth.all().find((record): record is GrantRecord => record.kind === 'grant' && record.subject === key && !!record.name)
            return named?.name ?? (s?.device.id === key ? 'You' : shortKey(key))
        }

        /**
         * The live connections: every holder this replica knows of (the
         * link's peers, the replicas the share syncs with, every key the auth
         * log grants), the lower key opening it so a pair has one; and those
         * opened to it, taken on the share's live channel by the one reader
         * that channel has (`acceptOn`).
         */
        /** A connection closed: out of the list and the session; its
         *  caret goes (`prune`, on the session's update). */
        const dropConnection = (connection: Connection) => {
            connections = connections.filter((c) => c !== connection)
            // Or one kept while away from its note (its peer went).
            for (const slot of awaySlots.values()) {
                if (!slot.connections.includes(connection)) continue
                slot.connections = slot.connections.filter((c) => c !== connection)
                if (connection.remote && !slot.connections.some((c) => c.remote === connection.remote)) slot.awayKeys.delete(connection.remote)
            }
            // Away stays away while another connection to it stands (a
            // second one refused or replaced is no sign it came back).
            if (connection.remote && !connections.some((c) => c.remote === connection.remote)) awayKeys.delete(connection.remote)
            storage.session?.disconnect(connection)
            ;(storage as { presence?: Presence }).presence?.prune()
            storage.notify()
        }

        /** What takes the connections opened to this replica on one
         *  share's live channel: the session, when it is on that share; the
         *  share's away slot, kept for the return, while its note is left
         *  (the peer sees this replica elsewhere in the share, not gone);
         *  else nobody (a goodbye). Never the session of another share. */
        const takeFor = (shareId: string) => (connection: Connection) => {
            const current = storage.session
            const s = share()
            if (current && s && s.id === shareId) return take(connection)
            const bridge = bridges.get(shareId)
            if (current && bridge) return bridge.take(connection)
            const slot = awaySlots.get(shareId)
            // A holder of another share of this note, which this replica
            // administers and does not bridge (`live.bridge` off): told why,
            // on the note's own id (which its session takes: a goodbye on
            // another id is dropped unheard, and a slot kept for this same
            // note seemed "elsewhere in the share", so the joiner held its
            // keys for a note that never came, under "live", and lost them).
            // It leaves live mode and edits the note as when the sharer is
            // away: saved, through its share's sync. A slot left on another
            // note of that share keeps its holders as before.
            const path = persistenceOf(editor)?.options.filepath
            const other = shareOf(editor)?.shares?.().find((state) => state.share.id === shareId)?.share
            const sameNote = !slot || slot.bound.docId === storage.docId
            if (current && s && sameNote && other && path && settingsOf(editor)?.get('live.bridge') !== true && other.secretFor('admin') && inShare(other, path)) {
                connection.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye', why: 'other-link' })
                connection.close?.()
                return
            }
            const kept = slot?.bound.share
            // Kept only from a holder this slot has no connection to (one
            // that joined, or came back, while the note was left): a second
            // one is refused, as it was while away with a single share.
            // Replacing the kept one raced the holder's own choice between
            // the two (it keeps the one the lower key opened) and both
            // closed: the host was gone, not away (acc3-away30).
            if (slot && kept && covers(kept.auth.roleOf(connection.remote), 'read') && !slot.connections.some((c) => c.remote === connection.remote)) {
                taken.add(connection)
                watch(connection, shareId)
                slot.connections.push(connection)
                connection.addEventListener('close', () => dropConnection(connection))
                return
            }
            connection.postMessage({ v: 1, doc: slot?.bound.docId ?? '', t: 'bye' })
            connection.close?.()
        }
        const take = (connection: Connection) => {
            const current = storage.session
            const s = share()
            // Only a holder of a grant this replica has verified, and only
            // while live; a goodbye first, since a close is not heard.
            if (!current || !s || !covers(s.auth.roleOf(connection.remote), 'read')) {
                connection.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye' })
                connection.close?.()
                // A holder this replica has no grant of yet (one who just
                // joined: its grant travels by the share's sync): the share
                // synced now, and every holder then known connected to, not
                // a heartbeat or two later (two peers drew no caret of each
                // other for seconds).
                if (current && s) void shareState()?.replication?.syncAll().then(() => connectPeers(true), () => {})
                return
            }
            // A second connection from a holder already connected: when the
            // first was taken from it too, it came back (its page reloaded,
            // the old one not yet closed): the new one stands. When this
            // replica opened the first, the two connected both ways at once
            // (`eager`, below): the one the lower key opened stands.
            const t = transport()
            const twin = connections.find((c) => c.remote === connection.remote)
            if (twin && t) {
                const keepNew = taken.has(twin) || connection.remote < t.identity
                const loser = keepNew ? twin : connection
                loser.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye' })
                loser.close?.()
                if (!keepNew) return
            }
            taken.add(connection)
            watch(connection, s.id)
            connections.push(connection)
            current.connect(connection)
            connection.addEventListener('close', () => dropConnection(connection))
            // The replaced one dropped once its successor stands: presence
            // moves the person's caret to the new port (`prune`) rather
            // than dropping it until their next message (the caret and its
            // selection vanished for frames: ps-critic-tint-steady).
            // As when it was dropped first: a replaced connection's person
            // is not away on its account.
            if (twin && t) {
                awayKeys.delete(connection.remote)
                dropConnection(twin)
            }
            // The others told of the newcomer at once (`holder`): one whose
            // share has not synced its grant yet syncs and connects to it now,
            // not on its next heartbeat (the first peer saw a second peer's
            // caret only after 8–10 s).
            current.sendEphemeral({ t: 'holder', key: connection.remote })
            if (bridges.size) current.sendEphemeral({ t: 'bridged' })
        }
        /** The connections taken (the other side opened them). */
        const taken = new WeakSet<Connection>()

        /** The live envelopes received, by share (`received`). */
        const wire: { share: string; doc: string; t: string }[] = []
        const watched = new WeakSet<Connection>()
        const watch = (connection: Connection, shareId: string) => {
            if (watched.has(connection)) return
            watched.add(connection)
            connection.addEventListener('message', (event: Event) => {
                const data = ((event as MessageEvent).data ?? {}) as { doc?: unknown; t?: unknown }
                wire.push({ share: shareId, doc: String(data.doc ?? ''), t: String(data.t ?? '') })
                if (wire.length > 2000) wire.splice(0, wire.length - 2000)
            })
        }
        storage.received = () => [...wire]

        /** `eager` (a session starting): every holder known is connected to,
         *  whichever key is lower. A joiner knows the others' grants at once,
         *  but a holder of a lower key learned the joiner's only with its
         *  next sync, up to a heartbeat later (two peers drew no caret of
         *  each other for seconds in Firefox). A pair connecting both ways at
         *  once keeps both connections; the heartbeat opens none (below). */
        const connectPeers = async (eager = false) => {
            const s = share()
            const t = transport()
            const session = storage.session
            if (!s || !t || !session) return
            const channel = liveChannel(s.id)
            acceptOn(t, channel, takeFor(s.id))
            // Every holder known, by key (a connection's `remote`), with the
            // address to reach it at: its key, or the link's address for it
            // (`ws:<key>`, `iroh:<key>;relay=…`) when only the link names it.
            // Keyed by the address, as it was, the link's host was a holder
            // no connection was ever to (no `remote` is `ws:<key>`): every
            // heartbeat opened another connection to it, which replaced the
            // one standing (every 0.5 s under the fast timing, SESSION.md),
            // and what was on its way on the old one was dropped; a host
            // answering slower than a heartbeat (a loaded machine) never got
            // a joiner's session its document (accept-load-livehost6500-*).
            const known = new Map<string, string>()
            for (const sync of shareState()?.replication?.sessions ?? []) if (sync.remote) known.set(sync.remote, sync.remote)
            for (const record of s.auth.all()) if (record.kind === 'grant') known.set(record.subject, record.subject)
            const link = parseShareLink(shareState()?.link ?? '')
            for (const address of link?.peers ?? []) {
                const key = keyOfAddress(address)
                if (!known.has(key)) known.set(key, address)
            }
            known.delete(t.identity)
            // Every holder at once, none waiting on another: a holder that
            // does not answer (gone, or a key the relay has not seen) held
            // up those after it.
            await Promise.all([...known].map(async ([remote, address]) => {
                if (!eager && remote <= t.identity) return
                if (connections.some((c) => c.remote === remote)) return
                try {
                    const connection = await t.connect(address, channel)
                    if (storage.session !== session) {
                        connection.close?.()
                        return
                    }
                    // The other side's connection taken meanwhile (both
                    // opened one at once): the one the lower key opened
                    // stands, on both sides, as in `take`. Closing this
                    // one whatever its key left each side holding the
                    // connection the other had closed: a port that heard
                    // nothing (the relay does not always say a close), no
                    // `away` received, the host counted for ever
                    // (timing-fast-away-stays-counted).
                    const twin = connections.find((c) => c.remote === remote)
                    if (twin) {
                        if (!taken.has(twin) || t.identity > remote) {
                            connection.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye' })
                            connection.close?.()
                            return
                        }
                        twin.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye' })
                        twin.close?.()
                    }
                    watch(connection, s.id)
                    connections.push(connection)
                    session.connect(connection)
                    // A peer gone (its page reloaded or closed: the relay and
                    // iroh say so) is dropped at once, its caret and circle
                    // with it, as for a connection taken (`take`).
                    connection.addEventListener('close', () => dropConnection(connection))
                    // The replaced one dropped after its successor stands
                    // (as in `take`): the caret moves, not vanishes.
                    if (twin) {
                        awayKeys.delete(remote)
                        dropConnection(twin)
                    }
                } catch {
                    // Not reachable now: the next heartbeat tries again.
                }
            }))
        }

        // ----------------------------------------------------------------------
        // A note in two shares: the owner's replica bridges them (m5)
        // ----------------------------------------------------------------------
        //
        // A live change is judged against the session's share (the author's
        // grant in its auth log), so share A's holders cannot take a change
        // by share B's holder, and must not be given B's records (or a grant
        // in A, which would give them A's whole scope). The owner's replica
        // is in both: beside its session on A (the editor's), a **bridge**
        // session on every other share it administers that covers the note,
        // on that share's live channel, verified and signed under that share.
        // Each session's plugin has its own key: a change one session shows
        // in the editor is, to the other, an edit of this replica's, which it
        // makes into a change of its own, signed by this device, for its own
        // peers. So A's holders see B's holders' words as the owner's (the
        // owner's tint; no claim about who typed them crosses), and learn
        // nothing of B. A commenter's suggestion on B is held by the bridge,
        // as any suggestion is, and never shown in the editor: nothing of it
        // reaches A. While the owner is not on the note, the two do not meet
        // (each share's holders say so: the sharer away).
        //
        // TODO: a B commenter's suggestions are held on the owner's replica
        // but not drawn there (the workspace reads the editor's session):
        // the owner cannot accept them; B's contributors can.
        // TODO: carets do not cross shares (a caret is a cursor into one
        // session's document).
        type Bridge = { share: Share; session: LiveSession; key: PluginKey; connections: Connection[]; timer: ReturnType<typeof setInterval>; take: (connection: Connection) => void }
        const bridges = new Map<string, Bridge>()
        ;(storage as { stopBridges?: () => void }).stopBridges = () => stopBridges('bye')
        storage.bridges = () => [...bridges.values()].map((bridge) => ({ share: bridge.share.id, peers: new Set(bridge.connections.map((c) => c.remote)).size, ready: bridge.session.ready, changes: bridge.session.changeCount() }))
        let bridging: Promise<void> = Promise.resolve()

        /** A bridge for every other share this replica administers that
         *  covers the note the session is on (none for a joiner). */
        const startBridges = () =>
            (bridging = bridging.then(async () => {
                const main = storage.session
                const s = share()
                const t = transport()
                const device = shareOf(editor)?.options?.device
                const path = persistenceOf(editor)?.options.filepath
                const docId = storage.docId
                if (!main || !s || !t || !device || !path || !docId) return
                // Behind the reader's setting (off by default). Off, the
                // other shares' live channels are still listened on, so their
                // holders on this note are answered (`takeFor`: not live here,
                // and why). Unheard, a joiner's connection stood with nobody
                // behind it, and it held its keys for a note never coming.
                if (settingsOf(editor)?.get('live.bridge') !== true) {
                    for (const state of shareOf(editor)?.shares?.() ?? []) {
                        const other = state.share
                        if (other.id !== s.id && other.secretFor('admin') && inShare(other, path)) acceptOn(t, liveChannel(other.id), takeFor(other.id))
                    }
                    return
                }
                for (const state of shareOf(editor)?.shares?.() ?? []) {
                    const other = state.share
                    if (other.id === s.id || bridges.has(other.id) || !other.secretFor('admin') || !inShare(other, path)) continue
                    const saved = await readSidecar(other.store, docId)
                    if (storage.session !== main || storage.docId !== docId) return
                    const key = new PluginKey(`liveBridge:${other.id}`)
                    const session = liveSession({
                        signer: host.signer ?? liveSigner(device),
                        id: docId,
                        pause: host.pause,
                        maxWait: host.maxWait,
                        maxOps: host.maxOps,
                        heartbeat: host.heartbeat,
                        liveFor: host.liveFor,
                        bridge: key,
                        ...(saved.length ? { changes: saved } : {}),
                        verify: shareVerify(other, () => {}),
                        message: () => authMessage(other),
                        onChange: (change) => void writeSidecar(other.store, docId, change, decodeChange(change.bytes).hash).catch(() => {}),
                        onUpdate: () => storage.notify(),
                        onEphemeral: (body, from) => {
                            if (body.t !== 'bye') return
                            session.disconnect(from)
                            const bridge = bridges.get(other.id)
                            if (bridge) bridge.connections = bridge.connections.filter((c) => c !== from)
                        },
                    })
                    const bridge: Bridge = {
                        share: other,
                        session,
                        key,
                        connections: [],
                        timer: setInterval(() => void dial(bridge), host.heartbeat ?? 10_000),
                        take: (connection) => {
                            // A holder of this share, verified here; a second
                            // connection from one already connected: the one
                            // the lower key opened stands, as in `take`.
                            if (!covers(other.auth.roleOf(connection.remote), 'read')) {
                                connection.postMessage({ v: 1, doc: docId, t: 'bye' })
                                connection.close?.()
                                void shareOf(editor)?.shares?.().find((x) => x.share.id === other.id)?.replication?.syncAll()
                                return
                            }
                            const twin = bridge.connections.find((c) => c.remote === connection.remote)
                            if (twin) {
                                twin.close?.()
                                session.disconnect(twin)
                                bridge.connections = bridge.connections.filter((c) => c !== twin)
                            }
                            adopt(bridge, connection)
                        },
                    }
                    bridges.set(other.id, bridge)
                    editor.registerPlugin(session.plugin)
                    acceptOn(t, liveChannel(other.id), takeFor(other.id))
                    void dial(bridge)
                }
                storage.notify()
            }).catch((error) => console.warn('live: a bridge could not start', error)))

        const adopt = (bridge: Bridge, connection: Connection) => {
            watch(connection, bridge.share.id)
            bridge.connections.push(connection)
            bridge.session.connect(connection)
            // Told at once that the note is bridged (and the editor's own
            // session's holders too), not a heartbeat later.
            bridge.session.sendEphemeral({ t: 'bridged' })
            storage.session?.sendEphemeral({ t: 'bridged' })
            connection.addEventListener('close', () => {
                bridge.connections = bridge.connections.filter((c) => c !== connection)
                bridge.session.disconnect(connection)
                storage.notify()
            })
            storage.notify()
        }

        /** Every holder of the bridged share not connected yet. */
        const dial = async (bridge: Bridge) => {
            const t = transport()
            if (!t || bridges.get(bridge.share.id) !== bridge) return
            const holders = new Set<string>()
            for (const record of bridge.share.auth.all()) if (record.kind === 'grant' && record.subject !== t.identity) holders.add(record.subject)
            await Promise.all([...holders].map(async (remote) => {
                if (bridge.connections.some((c) => c.remote === remote)) return
                try {
                    const connection = await t.connect(remote, liveChannel(bridge.share.id))
                    if (bridges.get(bridge.share.id) !== bridge || bridge.connections.some((c) => c.remote === remote)) {
                        connection.close?.()
                        return
                    }
                    adopt(bridge, connection)
                } catch {
                    // Not reachable now: the next beat tries again.
                }
            }))
        }

        /** End every bridge: the owner leaves the note (`away`) or live mode. */
        const stopBridges = (said: 'away' | 'bye') => {
            bridging = bridging.then(() => {})
            for (const [id, bridge] of [...bridges]) {
                bridges.delete(id)
                clearInterval(bridge.timer)
                const session = bridge.session
                void session.flush()
                editor.unregisterPlugin(bridge.key)
                void session.settled().then(() => {
                    session.sendEphemeral({ t: said })
                    session.destroy()
                    for (const connection of bridge.connections) connection.close?.()
                })
                const t = transport()
                if (t) acceptOn(t, liveChannel(id), takeFor(id))
            }
            storage.notify()
        }

        // ----------------------------------------------------------------------
        // The note a session is on, and leaving it (5b)
        // ----------------------------------------------------------------------
        //
        // A session is the note's, not the editor's: its id is the note's,
        // its peers are the share's holders of that note. The editor's
        // document is replaced whenever another file is opened (a note, the
        // settings file, a code file) or the note is closed, and a session
        // still attached then took the other file for an edit of the note:
        // it made a signed change deleting the note (and inserting the other
        // file's text), which every peer applied, and went on sending the
        // host's caret and drawing the peers' in the other file. So:
        //
        // - the filesystem tells this extension, synchronously, just before
        //   it replaces the document (`persistence.leaving`); the session
        //   writes what was typed into the note as its last change, leaves
        //   the editor (its plugin unregistered, so it sees no later state),
        //   tells the peers it is away, and ends;
        // - its live connections are kept open (and its peers told `away`,
        //   not `bye`), so when the note is opened again (`load` of the same
        //   note in the same store and share) the session starts again from
        //   the sidecar on the same connections at once, without waiting
        //   for the lower key's next heartbeat to reconnect; what the peers
        //   did meanwhile arrives by the heads exchanged then (as on any
        //   re-entry), suggestions included;
        // - while away nothing is live here: no session, no caret sent or
        //   drawn, the fences read their files, and this replica writes no
        //   copy of the note (the peers stop counting it among the writers
        //   once it has been silent for the liveness window).
        //
        // Weighed: keeping the session running unattached (its CRDT still
        // taking the peers' changes, re-attached on return). It needs the
        // session to re-attach to a view it was made for (sync-plugin.ts,
        // where another stream works now), and the gain is only that the
        // changes are already here on return; the heads exchange brings
        // them within a round trip anyway.

        /** The note the session is on: its store, its path, its id and
         *  share, so the note opened again is recognised (by id, so a rename
         *  meanwhile does not lose it). */
        type Bound = { fs: VfsInterface | undefined; path: string | undefined; docId: string; share: Share | null; transport: Transport | null }
        let bound: Bound | null = null
        /**
         * Live on a note left for another file: what to resume, one slot per
         * share (m4: a host with sharing.md shared to one person and test.md
         * to another goes between the two; each share's peers keep their
         * connection and see the host away, never gone). A slot holds the
         * note left and its live connections, kept open while away; going
         * live on any note of that share takes them back (`begin`). Keyed
         * by the share's id ('' for live mode without a share).
         */
        type Slot = { bound: Bound; connections: Connection[]; awayKeys: Set<string> }
        const awaySlots = new Map<string, Slot>()
        const slotKey = (s: Share | null | undefined) => s?.id ?? ''
        storage.suspended = () => awaySlots.size > 0
        storage.awayFrom = () => [...awaySlots.values()].map((slot) => ({ share: slot.bound.share?.id ?? null, docId: slot.bound.docId, connections: slot.connections.length }))

        const noteIdOf = () => {
            const persistence = persistenceOf(editor)
            const id = /^id[ \t]*:[ \t]*['"]?([^'"\s]+)/m.exec(editor.state.doc.firstChild?.type.name === 'frontMatter' ? editor.state.doc.firstChild.textContent : '')?.[1]
            return id ?? `path:${persistence?.options.filepath ?? 'note'}`
        }

        /** A share's kept connections closed, with a goodbye (its share
         *  closed, live mode stopped while away, the editor gone); every
         *  share's with no `key`. */
        const dropAway = (key?: string) => {
            const keys = key === undefined ? [...awaySlots.keys()] : [key]
            for (const each of keys) {
                const slot = awaySlots.get(each)
                if (!slot) continue
                awaySlots.delete(each)
                // Said on the note's id, which the peers' sessions take (one
                // with another id is dropped before it is heard).
                const doc = slot.bound.docId
                // After the last change of the note has gone out on them (it
                // is signed after `suspend` made it): closed at once, the
                // words typed just before the share was closed never left.
                void leaving.then(() => {
                    for (const connection of slot.connections) {
                        connection.postMessage({ v: 1, doc, t: 'bye' })
                        connection.close?.()
                    }
                })
            }
            storage.notify()
        }
        // A share closed while its note is left: its slot goes with it.
        shareOf(editor)?.subscribe(() => {
            const open = new Set(shareOf(editor)?.shares?.().map((state) => state.share.id) ?? [])
            for (const key of [...awaySlots.keys()]) if (key && !open.has(key)) dropAway(key)
        })
        /** The leaving session's last change sent (`suspend`). */
        let leaving: Promise<unknown> = Promise.resolve()

        /** The session ended because the editor leaves its note (above). */
        const suspend = () => {
            const session = storage.session
            if (!session || !bound) return
            // The note's connections kept in its share's slot, for the return.
            const key = slotKey(bound.share)
            const prior = awaySlots.get(key)
            if (prior) for (const connection of prior.connections) if (!connections.includes(connection)) connection.close?.()
            awaySlots.set(key, { bound, connections, awayKeys })
            connections = []
            awayKeys = new Set()
            const store = bound.share?.store ?? bound.fs ?? null
            const docId = bound.docId
            // The note's version as it is now: the load about to replace it
            // has read the next file but not yet taken its version.
            const version = persistenceOf(editor)?.version ?? null
            // What was typed becomes the last change (made now; signed and
            // sent after), then the session sees no later state.
            stopBridges('away')
            const sent = session.flush()
            unsubscribeShare?.()
            unsubscribeSettings?.()
            clearInterval(peerTimer)
            storage.session = null
            sessionShare = null
            storage.live = false
            storage.docId = null
            editor.unregisterPlugin(liveSessionKey)
            // The peers' carets go with it (none is in the next file).
            ;(storage as { presence?: Presence }).presence?.prune()
            storage.notify()
            redraw()
            leaving = sent.then(() => session.settled()).catch(() => {})
            void sent
                .then(() => session.settled())
                .then(() => {
                    // Said on the note's own id: the peers' sessions take it.
                    session.sendEphemeral({ t: 'away' })
                    session.destroy()
                    if (store) return writeSidecarState(store, docId, { version, open: false })
                })
                .catch((error) => console.warn('live: leaving the note', error))
        }

        persistenceOf(editor)?.leaving.add(() => {
            if (storage.session) suspend()
        })
        persistenceOf(editor)?.subscribe((event) => {
            if (event.type !== 'load' || storage.session || !awaySlots.size) return
            const persistence = persistenceOf(editor)
            // Back on a note left live (its store, its id): live again, on
            // its share (the current one: the note is in it), on the
            // connections its slot kept.
            const id = noteIdOf()
            for (const slot of awaySlots.values()) {
                if (persistence?.options.fs !== slot.bound.fs || id !== slot.bound.docId) continue
                if (slotKey(share()) !== slotKey(slot.bound.share)) continue
                void storage.start().catch((error) => console.warn('live: back to the note', error))
                return
            }
        })
        ;(storage as { teardown?: () => void }).teardown = () => {
            dropAway()
            for (const connection of connections) {
                connection.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye' })
                connection.close?.()
            }
            connections = []
        }

        let starting: Promise<void> | null = null
        /** The note a start under way is for (its store and path). */
        let startingFor: { fs: unknown; path: string | undefined } | null = null
        storage.start = () => {
            // One at a time: a resume on load and the join's `live.auto` can
            // ask together. A start under way for another note (a joiner's
            // first link, its start still connecting to holders, when the
            // second link's note is shown) does not stand for this note's:
            // given the other's promise, the second note never went live (accept-fn-two-shares-joiner-two-links).
            const persistence = persistenceOf(editor)
            const note = { fs: persistence?.options.fs, path: persistence?.options.filepath }
            if (starting && startingFor && startingFor.fs === note.fs && startingFor.path === note.path) return starting
            // Not waited for: the other note's start, past making its
            // session, only connects (on that session, which checks it is
            // still the one), and before it, gives up when the note shown
            // is not its own (`begin`'s note check).
            const mine: Promise<void> = begin().finally(() => {
                if (starting === mine) {
                    starting = null
                    startingFor = null
                }
            })
            starting = mine
            startingFor = note
            return mine
        }

        const begin = async () => {
            if (storage.session) return
            storage.notLive = null
            // Only a note the share covers: its text would travel on the
            // share's live channel to every holder.
            if (!storage.mayGoLive()) throw new Error('This note is not in the share')
            await initLive()
            const s = share()
            const t = transport()
            const device = shareOf(editor)?.options?.device
            const signer = host.signer ?? (device ? liveSigner(device) : null)
            if (!signer) throw new Error('Live mode needs a signer (live.signer, or share.device)')
            // The note's id: its front matter's, given one if it has none.
            const persistence = persistenceOf(editor)
            const frontMatterId = () => /^id[ \t]*:[ \t]*['"]?([^'"\s]+)/m.exec(editor.state.doc.firstChild?.type.name === 'frontMatter' ? editor.state.doc.firstChild.textContent : '')?.[1]
            let docId = frontMatterId()
            const assignId = (editor.extensionManager.extensions.find((e) => e.name === 'frontMatter')?.options as { assignId?: () => string } | undefined)?.assignId
            // Not where this replica may not write the note (a reader's, a
            // commenter's): the note is taken as it came.
            if (!docId && assignId && editor.schema.nodes.frontMatter && shareOf(editor)?.mayWrite() !== false) {
                ensureId(editor, editor.schema.nodes.frontMatter, assignId)
                await persistence?.save()
                docId = frontMatterId()
            }
            docId ??= `path:${persistence?.options.filepath ?? 'note'}`
            const store = s?.store ?? persistence?.options.fs ?? null
            const saved = store ? await readSidecar(store, docId) : []
            const sidecar = store ? await readSidecarState(store, docId) : null
            if (sidecar?.version) renders.add(sidecar.version)
            // Started meanwhile (the reads above wait), or the editor moved
            // on to another file: not on this one.
            if (storage.session || noteIdOf() !== docId) return
            // No fence body read from a file outside the share goes into
            // the CRDT (5b; the share's start did the same).
            emptyUncoveredFences(editor)
            // The note as the file has it now, and its version: on re-entry,
            // an edit made to the file while not live (or by a tool) comes in
            // as a change of this replica's (§3.2's import).
            const fileDoc = editor.state.doc
            const fileVersion = persistence?.version ?? null
            // The file as it went live, and this replica's last render
            // before (a reload): the CRDT holds both.
            if (fileVersion) renders.add(fileVersion)
            const path = persistence?.options.filepath
            // Who wrote the file's version: a peer's save of the live note
            // (replicated by the share's sync) is already in the CRDT, or on
            // its way by the live channel; taken in again as this replica's
            // edit it would be doubled. Only this replica's own plain edits
            // (or a version with no signer) are imported, and only by one
            // who may edit (a reader's or commenter's note takes no typing
            // when not live).
            const head = path && persistence?.options.versions?.keeps(path) ? await persistence.options.versions.head(path).catch(() => null) : null
            const ownVersion = !head?.author || head.author === (s?.device.id ?? device?.id)
            const mayImport = ownVersion && (!s || covers(s.role, 'contribute'))
            storage.provenance = null
            let connectedPeers = 0
            const hadFocus = !!viewOf(editor)?.hasFocus()
            // This share's slot, kept while away from its note (this one or
            // another of the share's): its connections carry the session.
            // Nothing of another share's slot is touched: their peers keep
            // the connection and see this replica elsewhere in the share.
            const slot = awaySlots.get(slotKey(s))
            if (slot) {
                awaySlots.delete(slotKey(s))
                connections = [...connections, ...slot.connections]
                awayKeys = slot.awayKeys
            }
            const session = liveSession({
                signer,
                id: docId,
                pause: host.pause,
                maxWait: host.maxWait,
                maxOps: host.maxOps,
                heartbeat: host.heartbeat,
                liveFor: host.liveFor,
                // Started from the sidecar when there is one; joined from a peer
                // when someone else's share has the note live; made from the
                // note by the sharer (or without a share).
                ...(saved.length ? { changes: saved } : s && s.metadata.creator !== s.device.id ? { join: true } : {}),
                verify: host.verify ?? (s ? shareVerify(s, (author, hash, why) => (storage.provenance = { author, hash, why })) : undefined),
                readOnly: () => storage.readOnly(),
                onReady: () => {
                    // A joiner's note takes no typing until the document has
                    // come (`editable` false), and the browser takes the focus
                    // off an element that stops being editable: given back,
                    // so the person who pressed Enter on a link types on.
                    // (A transaction first: `editable` is read on a state
                    // update, and the session became ready after its last.)
                    const view = viewOf(editor)
                    if (view && !view.editable) view.dispatch(view.state.tr.setMeta('addToHistory', false))
                    if (hadFocus && view && !view.hasFocus() && (!document.activeElement || document.activeElement === document.body)) view.focus()
                    const current = storage.session
                    if (!current || !saved.length || !mayImport) return
                    const held = current.read()
                    const markdown = (doc: typeof fileDoc) => (editor.storage as any).markdown.serializer.serialize(doc) as string
                    // The page went away while live (a reload): every write of
                    // the file since was this replica's render of the CRDT (a
                    // last save as the page went may even be one the sidecar
                    // could not record), never a plain edit: nothing to take
                    // in, and taking it in reverted the peers' last words.
                    if (sidecar?.open) return
                    const changed = sidecar?.version !== undefined ? sidecar.version !== fileVersion : true
                    if (changed && held && markdown(held) !== markdown(fileDoc)) current.importDoc(fileDoc, `import:${fileVersion ?? 'file'}`)
                },
                onDropped: (hash) => {
                    if (store) void writeSidecarState(store, docId!, { dropped: [...(sidecar?.dropped ?? []), hash] })
                },
                message: s ? () => authMessage(s) : undefined,
                onChange: (change) => {
                    if (!store) return
                    void writeSidecar(store, docId!, change, decodeChange(change.bytes).hash).catch((error) => console.warn('live: the sidecar could not be written', error))
                },
                onUpdate: () => {
                    // A peer newly connected has no caret of this replica's:
                    // said again (presence says a caret once, to whoever is
                    // connected then, and not again until it moves).
                    const peers = storage.session?.peers().length ?? 0
                    const arrived = peers > connectedPeers
                    connectedPeers = peers
                    // Suggestions dropped here before stay dropped.
                    for (const suggestion of storage.session?.suggestions() ?? []) {
                        if (!suggestion.dropped && sidecar?.dropped.includes(suggestion.hash)) storage.session!.rejectSuggestion(suggestion.hash)
                    }
                    storage.notify()
                    redrawSoon()
                    ;(storage as { presence?: Presence }).presence?.prune()
                    // A held change may be the one a peer's caret names
                    // (a commenter's): drawn again, now placeable.
                    ;(storage as { presence?: Presence }).presence?.redraw()
                    // At once: a change made here is on its way, and the
                    // others' copy of this caret should follow it, not lag
                    // a throttle behind.
                    ;(storage as { presence?: Presence }).presence?.send(true, arrived)
                },
                onEphemeral: (body, from) => {
                    const remote = (from as { remote?: string }).remote
                    // A peer that left the note for another file (`away`) is
                    // still connected and in the share, not here; back, it
                    // says so (`here`) or sends its caret.
                    if (remote && body.t === 'away') awayKeys.add(remote)
                    if (remote && (body.t === 'here' || body.t === 'presence') && awayKeys.delete(remote)) storage.notify()
                    // Back: it has no caret of this replica's (it dropped
                    // them when it left, or never had one).
                    if (body.t === 'here') (storage as { presence?: Presence }).presence?.send(true, true)
                    ;(storage as { presence?: Presence }).presence?.receive(body, from)
                    if (body.t === 'away') storage.notify()
                    if (body.t === 'holder' && typeof body.key === 'string' && body.key !== shareOf(editor)?.options?.device.id && !connections.some((c) => c.remote === body.key)) {
                        void shareState()?.replication?.syncAll().then(() => connectPeers(true), () => connectPeers(true))
                    }
                    // The sharer bridges this note to another share of it
                    // (m5): only then does its absence keep anyone apart.
                    if (body.t === 'bridged') storage.bridgedHeard = true
                    // The sharer live on this note by another link, not
                    // bridging it (above, `takeFor`): not live here, said so.
                    // Only from an admin of the share: anyone else's word
                    // would let a holder put the others off live mode.
                    if (body.t === 'bye' && body.why === 'other-link' && remote && s && storage.session === session && covers(s.auth.roleOf(remote), 'admin')) {
                        void storage.giveUp?.('other-link', remote)
                        return
                    }
                    if (body.t === 'bye') {
                        storage.session?.disconnect(from)
                        connections = connections.filter((c) => c !== from)
                        if (remote && !connections.some((c) => c.remote === remote)) awayKeys.delete(remote)
                    }
                },
            })
            sessionShare = s
            storage.bridgedHeard = false
            storage.session = session
            storage.docId = docId
            storage.live = true
            shareOf(editor)?.pin?.(s?.id ?? null)
            bound = { fs: persistence?.options.fs, path, docId, share: s, transport: t }
            // Open, as the sidecar says until the session ends by leaving the
            // note or "Stop editing live" (read on the next start).
            if (store) void writeSidecarState(store, docId, { open: true })
            editor.registerPlugin(session.plugin)
            rebuildFences()
            // Back on the note: the connections kept while away carry the
            // session again at once, and the peers hear this replica is here.
            for (const connection of connections) session.connect(connection)
            if (connections.length) session.sendEphemeral({ t: 'here' })
            // This replica's caret said again once there is one to say
            // (the session's first update sends it), even where it was.
            ;(storage as { presence?: Presence }).presence?.send(true, true)
            // Judged again when an auth record arrives (not on every tick of
            // the share's clock); peers looked for on every heartbeat.
            let records = s?.auth.all().length ?? 0
            unsubscribeShare = shareOf(editor)?.subscribe(() => {
                // The share open here changed under the session (another
                // link opened, the share closed): the session is the old
                // share's note, whose holders alone may hear it. It ends
                // now, before anything reaches the new share's peers, and
                // does not come back by itself.
                const open = shareOf(editor)?.shares?.() ?? []
                const gone = s ? !open.some((state) => state.share.id === s.id) : open.length > 0
                if (storage.session === session && gone) {
                    suspend()
                    dropAway(slotKey(s))
                    return
                }
                const now = s?.auth.all().length ?? 0
                if (now !== records) {
                    records = now
                    void connectPeers(true)
                    void session.retry()
                }
            }) ?? null
            // The heartbeat: the share synced (its sync brings the grants of
            // holders this replica has not met), then every holder known looked
            // for on the live channel.
            peerTimer = setInterval(() => {
                void shareState()?.replication?.syncAll().then(() => connectPeers(), () => connectPeers())
                // A share made of the note meanwhile is bridged too; the
                // holders on each side told that it is bridged.
                void startBridges()
                if (bridges.size) {
                    storage.session?.sendEphemeral({ t: 'bridged' })
                    for (const bridge of bridges.values()) bridge.session.sendEphemeral({ t: 'bridged' })
                }
            }, host.heartbeat ?? 10_000)
            unsubscribeSettings = settingsOf(editor)?.subscribe(redrawSoon) ?? null
            // Each write of the note made while live is the CRDT's render:
            // its version kept in the sidecar's state, so a session started
            // again (a reload) imports the file only when something else
            // wrote it since. Without it a host's reload took its own last
            // write for a plain edit and imported it over the peers' newer
            // words.
            const offSaves = persistence?.subscribe((event) => {
                if (event.type !== 'save' || storage.session !== session || event.path !== path) return
                if (persistence.version) renders.add(persistence.version)
                if (!store) return
                void writeSidecarState(store, docId!, { version: persistence.version ?? null })
            })
            const offSettings = unsubscribeSettings
            unsubscribeSettings = () => {
                offSettings?.()
                offSaves?.()
            }
            await connectPeers(true)
            void startBridges()
            storage.notify()
            redrawSoon()
        }

        /** Live mode left at once, the note not come (`notLive`). Not
         *  after the start under way: its connecting may never end (a
         *  sharer that does not answer); it checks the session is still
         *  its own. */
        storage.giveUp = async (why, key) => {
            if (!storage.session) return
            storage.notLive = { why, key }
            notLivePath = persistenceOf(editor)?.options.filepath ?? null
            await storage.stop()
            storage.notify()
        }
        // Said for the note it was about only.
        let notLivePath: string | null = null
        persistenceOf(editor)?.subscribe((event) => {
            if (event.type !== 'load' || !storage.notLive || persistenceOf(editor)?.options.filepath === notLivePath) return
            storage.notLive = null
            storage.notify()
        })

        storage.stop = async () => {
            const session = storage.session
            // Stopped while away from the notes: none comes back.
            if (!session) {
                dropAway()
                return
            }
            stopBridges('bye')
            await session.flush()
            await session.settled()
            // A suggester's pending suggestions are the live history's, not
            // her note's (she may not write it): off live they stood in her
            // note as plain, unmarked, unsaved text. Her note goes back to
            // the others' (the history keeps them; Edit live shows them
            // again, marked), and a line says so.
            const pendingStretches = ownStretchesOf(editor).length
            const othersNote = pendingStretches > 0 ? session.pendingBase() : null
            unsubscribeShare?.()
            unsubscribeSettings?.()
            clearInterval(peerTimer)
            const s = share()
            const t = transport()
            if (s && t) acceptOn(t, liveChannel(s.id), null)
            // Said, since a closed port is not heard everywhere.
            session.sendEphemeral({ t: 'bye' })
            session.destroy()
            for (const connection of connections) connection.close?.()
            connections = []
            awayKeys = new Set()
            editor.unregisterPlugin(liveSessionKey)
            storage.session = null
            sessionShare = null
            storage.live = false
            bound = null
            shareOf(editor)?.pin?.(null)
            rebuildFences()
            storage.notify()
            redraw()
            const view = viewOf(editor)
            if (othersNote && view) {
                view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, othersNote.content).setMeta('addToHistory', false))
                const said = `${pendingStretches === 1 ? 'Your pending suggestion is' : `Your ${pendingStretches} pending suggestions are`} kept with the live history: Edit live shows ${pendingStretches === 1 ? 'it' : 'them'} again`
                void import('../extensions/toolbar').then((toolbar) => toolbar.showToolbarStatus(editor, said)).catch(() => {})
            }
            // What the session left unsaved is written now, by this replica,
            // and the file's version kept with the history, so re-entry
            // knows whether the file was edited meanwhile.
            const persistence = persistenceOf(editor)
            await persistence?.save()
            const store = s?.store ?? persistence?.options.fs ?? null
            if (store && storage.docId) await writeSidecarState(store, storage.docId, { version: persistence?.version ?? null, open: false })
        }
    },

    onDestroy() {
        const storage = this.storage as LiveStorage & { teardown?: () => void }
        storage.stopBridges?.()
        // As an ordinary leave: nobody finds a session that is going, the
        // peers are told, then it ends.
        const session = storage.session
        storage.session = null
        storage.teardown?.()
        session?.destroy()
    },
})
