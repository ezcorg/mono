// SPDX-License-Identifier: AGPL-3.0-only
import { Extension } from '@tiptap/core'
import { Fragment, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import * as A from '@automerge/automerge/slim'
import type { SchemaAdapter } from '@automerge/prosemirror'
import type { Signer } from '@joinezco/storage'
import { fileReadMeta } from '../extensions/filesystem'
import { keptPosition } from '../extensions/doc-diff'
import { AutomergeSchema, UNKNOWN_BLOCK, automergeAdapter } from './automerge-adapter'
import { amIndex, applyPatches, collect, diffOps, fromSpans, patchWindow, pmPosition, toSpans, topLevelRegion, unitSchema, type Op, type UnitSchema } from './index-map'

// ==============================================================================
// A live session: one note, an Automerge document, signed changes, peers
// ==============================================================================
//
// The editor's side of RFC §3.2. A session binds an editor to an Automerge
// rich-text document (the schema through `automerge-adapter.ts`), turns
// what is typed into one Automerge change per editing pause, signs each
// change with the writer's device key (`Signer`, storage's interface),
// keeps the signatures in a table keyed by change hash beside the
// document, exchanges changes and signatures with peers over ports
// (`MessagePort`'s shape), and applies a peer's change only once its
// signature verifies under the author its actor is bound to, forwarding it
// then and only then.
//
// The per-keystroke path never asks Automerge for the whole text (the
// published binding's `spans` per transaction cost 30 to 126 ms on 258 to
// 1005 lines): `index-map.ts` computes Automerge indexes from the
// ProseMirror document and turns the difference between two documents
// into operations, which wait for the pause. The first load reuses the
// binding's own conversion (`pmDocFromSpans`, through `fromSpans`), and so
// does reading a peer's change back, over the few top-level blocks it
// touched.
//
// The host initializes Automerge's wasm before making a session
// (`initializeBase64Wasm` from `@automerge/automerge/slim`, or `initLive`
// here); a session made before that throws saying so.

/** A change as it is stored and sent: Automerge's bytes and the author's
 *  signature over the change's hash (`null` while it is being signed). */
export interface SignedChange {
    bytes: Uint8Array
    signature: Uint8Array | null
}

/** Where a session meets a peer: a `MessagePort`, or anything shaped like
 *  one. Several sessions (one per live note) may share a port: every
 *  message names its note (`LiveSessionOptions.id`). */
export interface LivePort {
    postMessage(message: unknown): void
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
    removeEventListener?(type: 'message', listener: (event: MessageEvent) => void): void
    start?(): void
}

/**
 * Whether `signature` is `author`'s (a hex Ed25519 public key) over
 * `hash`, and what the change may do. The decoded change comes too (its
 * deps, message and time), so a verifier can judge it at its causal
 * position against an auth log (§3.2) as well as check the key:
 *
 * - `true`: applied (a contributor's);
 * - `'suggestion'`: verified, kept beside the document and not in it (a
 *   commenter's): it is in the document once a change applied depends on
 *   it (`acceptSuggestion`, or a contributor's elsewhere);
 * - `'wait'`: not judged yet (the auth record it names has not arrived):
 *   held, and judged again on `retry()`;
 * - `false`: refused, never applied, never forwarded.
 */
export type Verify = (author: string, hash: Uint8Array, signature: Uint8Array, change: A.DecodedChange) => Promise<Verdict>
export type Verdict = boolean | 'suggestion' | 'wait'

/** A commenter's change held beside the document. */
export interface Suggestion {
    hash: string
    author: string | null
    time: number
    change: SignedChange
    /** Whether this replica dropped it (`rejectSuggestion`): kept, not shown. */
    dropped: boolean
    /** The changes it was made on (its Automerge dependencies). */
    deps: string[]
}

export interface LiveSessionOptions {
    /** The writer: its `id` is the author of every change made here (a hex
     *  Ed25519 public key, as Automerge's `author` must be hex). */
    signer: Signer
    /** The note's id, carried by every message so sessions can share a
     *  port (§3's `id:`); `'note'` when not given. */
    id?: string
    /** Start from these (the sidecar a previous session saved); verified
     *  like a peer's. Without them and without `join`, the session makes
     *  the document from the note the editor has open. */
    changes?: SignedChange[]
    /** Start empty and take the document from the first peer (the editor
     *  is read-only until it arrives). */
    join?: boolean
    /** Peers to sync with from the start; more with `connect`. */
    ports?: LivePort[]
    /** The pause after which what was typed becomes a change (ms, 750). A
     *  selection moved without an edit, or the focus leaving, ends a pause
     *  sooner; so do the rules below (see `update`). */
    pause?: number
    /** Typing without a pause becomes a change after this long at most
     *  (ms since the first edit not yet a change; 2000). */
    maxWait?: number
    /** A word or a line ended (a space or a new block typed) makes a change
     *  when the last change is at least this old (ms; 300). */
    boundaryGap?: number
    /** So many edits waiting, or one edit of so many characters (a paste),
     *  make a change at once (64). */
    maxOps?: number
    verify?: Verify
    /** Each change's message: §3.2 puts the auth-log head the author saw here. */
    message?: () => string | undefined
    /** A peer's changes held at most (awaiting their author's first change
     *  or their dependencies); past it the oldest are dropped. */
    maxHeld?: number
    /** The most change bytes in one message; a reply is sent in parts. */
    chunkBytes?: number
    /** Every change this replica holds, as it comes to hold it (made here
     *  and signed, or a peer's applied, or a suggestion kept): for a
     *  sidecar written as it grows. */
    onChange?: (change: SignedChange, kind: 'local' | 'remote' | 'suggestion') => void
    /** The session's state moved (a change applied, a peer, a suggestion,
     *  a refusal): for a status line. */
    onUpdate?: () => void
    /** A peer's ephemeral message on the live channel (presence): `t`
     *  other than the session's own kinds. */
    onEphemeral?: (body: Record<string, unknown>, from: LivePort) => void
    /** The editor shows the document now (made, loaded, or joined). */
    onReady?: () => void
    /** A suggestion dropped here (`rejectSuggestion`): for the sidecar. */
    onDropped?: (hash: string) => void
    /** The editor takes no typing (a reader's): the session still syncs. */
    readOnly?: () => boolean
    /** How often the heads go to every peer again (ms, 10 s): a heartbeat
     *  that also asks again for anything lost. 0 for none. */
    heartbeat?: number
    /** A peer heard from in this long counts as live (ms, 30 s): the
     *  liveness window. */
    liveFor?: number
    /** Changes held from one actor at most (200): a flood from one key
     *  cannot crowd out the others'. */
    maxHeldPerActor?: number
    /**
     * A **bridge** (m5-share-coverage.md): a second session on the same
     * note, for another share the note is in, beside the editor's own
     * (live mode's). Its plugin has a key of its own, so each session takes
     * the other's peers' changes, shown in the editor, for this replica's
     * edits, and re-issues them to its own peers signed by this replica. It
     * never decides whether the editor is editable, and it never reads its
     * document into the editor: started from saved changes, it takes the
     * editor's note as it is (one change of this replica's on them).
     */
    bridge?: PluginKey
}

/** On every transaction that shows a peer's change (any session's). */
export const PEER_CHANGE = 'livePeerChange'

/** Who wrote a character: the change that inserted it, its author, when. */
export interface Authorship {
    hash: string
    author: string | null
    /** Seconds since the epoch, as the change says (advisory). */
    time: number
}

/** A run of characters by one change: `authorsBetween`'s answer, for a tint. */
export interface AuthorRun extends Authorship {
    from: number
    to: number
}

/** A rejected suggestion of this replica's own, taken out of its note:
 *  where it stood, its text, who rejected it (hex), when. */
export interface RejectionNotice {
    /** The changes whose text left the note. */
    hashes: string[]
    from: number
    text: string
    by: string | null
    time: number
}

/** A peer's change refused: never applied, never forwarded. */
export interface Rejection {
    hash: string
    author: string | null
    reason: string
}

type Body =
    | { t: 'heads'; heads: string[] }
    | { t: 'need'; heads: string[]; hashes: string[] }
    | { t: 'changes'; changes: SignedChange[] }
/** Every message: a version, the note it is about, a body. */
type Envelope = { v: 1; doc: string } & Body

const PATH = ['text']

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const unhex = (text: string) => new Uint8Array((text.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
const message = (error: unknown) => String((error as Error)?.message ?? error)

/** Automerge's wasm, from the base64 its package ships (for a host whose
 *  bundler does not load `.wasm`). */
export function initLive(): Promise<void> {
    if (A.isWasmInitialized()) return Promise.resolve()
    // One instantiation for every caller. Two editors of a page starting
    // at once (`?peer=N`'s room) each found the module not initialized and
    // each instantiated it: the second instance replaced the first, whose
    // documents were then read and freed against the second's memory (the
    // finalizer's `automerge_free` trapping "index out of bounds", then
    // "Module terminated" for every live session of the page; seen in
    // Firefox in about one run in three).
    initializing ??= (async () => {
        const { automergeWasmBase64 } = await import('@automerge/automerge/automerge.wasm.base64')
        if (!A.isWasmInitialized()) await A.initializeBase64Wasm(automergeWasmBase64)
    })().catch((error) => {
        initializing = null
        throw error
    })
    return initializing
}

/** The one instantiation under way (`initLive`). */
let initializing: Promise<void> | null = null

// ------------------------------------------------------------------------------
// Keys: Ed25519 through WebCrypto
// ------------------------------------------------------------------------------

/** A fresh device key as a `Signer` (its `id` the raw public key in hex). */
export async function ed25519Signer(): Promise<Signer> {
    const keys = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const id = hex(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)))
    return { id, sign: async (bytes) => new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, bytes as BufferSource)) }
}

const publicKeys = new Map<string, Promise<CryptoKey>>()

/** The default `Verify`: WebCrypto's Ed25519; anything malformed is false. */
export const verifyEd25519: Verify = async (author, hash, signature) => {
    try {
        if (!/^[0-9a-f]{64}$/.test(author)) return false
        let key = publicKeys.get(author)
        if (!key) publicKeys.set(author, (key = crypto.subtle.importKey('raw', unhex(author) as BufferSource, { name: 'Ed25519' }, false, ['verify'])))
        return await crypto.subtle.verify('Ed25519', await key, signature as BufferSource, hash as BufferSource)
    } catch {
        return false
    }
}

// ------------------------------------------------------------------------------
// Live mode, as the rest of the editor sees it
// ------------------------------------------------------------------------------

/** What `editor.storage.liveSession` holds. */
export interface LiveModeStorage {
    /** A live session runs: the CRDT is the note's source of truth, so a
     *  fence named by a file neither reads nor writes it (codeblock.ts). */
    live: boolean
    /** Whether the note can be written as Markdown without losing a peer's
     *  content this schema does not know (filesystem.ts refuses a save). */
    canSave: () => boolean
}

/**
 * Live mode without a session: the editor behaves as it does in one (no
 * fence reads or writes its file). For a comparison editor in a test, or
 * a host showing a live note read-only.
 */
export const LiveMode = Extension.create<object, LiveModeStorage>({
    name: 'liveSession',
    addStorage: () => ({ live: true, canSave: () => true }),
})

/** Whether the editor's note has content of a newer schema (unknown
 *  blocks, leaves, marks or attrs), which Markdown would lose. */
export function unknownContent(doc: PMNode): number {
    let count = 0
    doc.descendants((node) => {
        if (node.type.name === UNKNOWN_BLOCK || node.type.name === 'unknownLeaf' || node.attrs.unknownAttrs) count++
        for (const mark of node.marks) if (mark.type.name === 'unknownMark') count++
        return true
    })
    return count
}

// ------------------------------------------------------------------------------
// The session
// ------------------------------------------------------------------------------

export const liveSessionKey = new PluginKey('liveSession')

/**
 * Tiptap's autolink skipped for a peer's change shown here (its meta
 * `preventAutolink`). A link is its author's: their editor marks a URL
 * once the word ends (a space, Enter), and the mark travels as their
 * change. Autolink also links the last word of any change spanning more
 * than one block, ended or not, and a peer's change does (a new paragraph
 * arriving): a URL typed live and made a change in its middle (a pause, or
 * `maxWait` on a long one) was linked here as far as it had come, that
 * mark sent back as this replica's edit, and the rest of the URL typed
 * after it stayed outside the link on both sides (`<https://exa>mple.org/…`:
 * no card, no player). Weighed: merging adjacent link marks on the
 * receiving side (the half-link still had the wrong `href`), or a flush
 * rule holding a URL in progress (a URL waits for no space: `maxWait`
 * still cuts it, and the receiving side would still link a part).
 */
const REMOTE_NO_AUTOLINK = 'preventAutolink'
/** On the transaction that applies a suggestion this replica's person
 *  accepted (✓): a peer's change, but one this person consented to, so
 *  the files it names are theirs to share (`live/coverage.ts`). */
export const ACCEPTED_HERE = 'liveAcceptedHere'
/** On the transaction that imports the note's file into the session: the
 *  file's text, not anything typed here (`live/coverage.ts`). */
export const IMPORTED = 'liveImported'

export class LiveSession {
    /** The Tiptap extension an editor takes (it brings `AutomergeSchema`). */
    readonly extension: Extension
    /** Signatures by change hash: the table §3.2 keeps beside the document. */
    readonly signatures = new Map<string, Uint8Array>()
    /** A peer's changes refused, with why. */
    readonly rejected: Rejection[] = []
    /** Whether the editor shows the document (false while joining). */
    ready = false
    /** Transactions that read a fence's file while live (none should). */
    fileReads = 0
    /** Where a peer's change spends its time (ms, the last one's): for
     *  the bake-off's measurements. */
    readonly timings = { verify: 0, apply: 0, editor: 0, read: 0, dispatch: 0, regionUnits: 0 }

    private doc: A.Doc<any>
    private view: EditorView | null = null
    private schema: Schema | null = null
    private adapter: SchemaAdapter | null = null
    private units: UnitSchema | null = null
    /** The document the Automerge text (with the waiting operations) mirrors. */
    private baseline: PMNode | null = null
    /** The document the Automerge text mirrors as it is, without the waiting
     *  operations: the editor's document at the last change (made here or
     *  applied). A cursor resolves against it, then is carried to the
     *  editor's document now (`positionOf`). */
    private mirror: PMNode | null = null
    /** The editor's edits since `mirror` (the waiting ones), as a mapping
     *  from it to `mapped`, the document after the last of them. */
    private since = new Mapping()
    private mapped: PMNode | null = null
    private ops: Op[] = []
    private timer: ReturnType<typeof setTimeout> | undefined
    private readonly ports = new Map<LivePort, (event: MessageEvent) => void>()
    /** Per Automerge index, the hash of the change that inserted the unit. */
    private who: string[] = []
    /** While a suggestion this person accepted is being applied. */
    private accepting = false
    /** Each applied change's author and time, by hash (`authorAt`'s index). */
    private readonly changesByHash = new Map<string, { author: string | null; time: number }>()
    /** Authors by actor: Automerge writes `author` on an actor's first
     *  change only, and that change binds the actor to it. */
    private readonly actors = new Map<string, string>()
    /** A peer's changes not yet applied: awaiting their author or their
     *  dependencies, oldest first. */
    private readonly inbox = new Map<string, { change: SignedChange; decoded: A.DecodedChange; from: LivePort | null; verified: boolean }>()
    /** Commenters' changes kept beside the document, by hash. */
    private readonly held = new Map<string, Suggestion & { decoded: A.DecodedChange }>()
    /** The ProseMirror plugin (for an editor that has `AutomergeSchema`
     *  already: `editor.registerPlugin(session.plugin)`). */
    readonly plugin: Plugin
    private work: Promise<void> = Promise.resolve()
    /** Work queued and not yet done (`enqueue`): signing, verifying,
     *  applying. */
    private queued = 0
    /** Heartbeats since the session was made (tests wait for one rather
     *  than for its interval). */
    beats = 0
    private readonly id: string
    /** The plugin's key, and the key of the meta on its own transactions. */
    private readonly key: PluginKey
    private readonly verify: Verify
    private readonly pauseMs: number
    private readonly maxWaitMs: number
    private readonly boundaryGapMs: number
    private readonly maxOps: number
    /** When the first edit not yet a change was made, and when the last
     *  change was (ms since the epoch): the flush rule's clocks. */
    private firstPending = 0
    private lastFlush = 0
    private maxTimer: ReturnType<typeof setTimeout> | undefined
    private readonly maxHeld: number
    private readonly chunkBytes: number
    private readonly onBlur = () => void this.flush()

    /** When each peer was last heard from (any message on its port). */
    private readonly heard = new Map<LivePort, number>()
    /** How many connections were made to this session, ever (the test
     *  surface's `live.connects`: one per peer when none is replaced). */
    connects = 0
    /** When each peer was connected. */
    private readonly connected = new Map<LivePort, number>()
    private beat: ReturnType<typeof setInterval> | undefined

    constructor(readonly options: LiveSessionOptions) {
        if (!A.isWasmInitialized()) throw new Error('liveSession: Automerge is not initialized; await initLive() (or initializeBase64Wasm) first')
        this.id = options.id ?? 'note'
        this.key = options.bridge ?? liveSessionKey
        this.verify = options.verify ?? verifyEd25519
        this.pauseMs = options.pause ?? 750
        this.maxWaitMs = options.maxWait ?? 2000
        this.boundaryGapMs = options.boundaryGap ?? 300
        this.maxOps = options.maxOps ?? 64
        this.maxHeld = options.maxHeld ?? 1000
        this.chunkBytes = options.chunkBytes ?? 256 * 1024
        this.doc = A.init({ author: options.signer.id } as any)
        // A change of this replica's own actor is by the signer.
        this.actors.set(A.getActorId(this.doc), options.signer.id)
        if (options.changes?.length) this.receive({ v: 1, doc: this.id, t: 'changes', changes: options.changes }, null)
        for (const port of options.ports ?? []) this.connect(port)

        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const session = this
        this.plugin = new Plugin({
            key: this.key,
            props: options.bridge ? {} : { editable: () => session.ready && !session.options.readOnly?.() },
            // Every edit of the editor's own, mapped, until it is a change.
            state: { init: () => null, apply: (tr) => session.track(tr) },
            filterTransaction: (tr) => {
                // A file read into the note (a fence named by a file, given its
                // text): never while live. A naming that reads nothing is no read.
                if (tr.getMeta(fileReadMeta) && tr.docChanged) session.fileReads++
                return true
            },
            view: (view) => {
                session.attach(view)
                return {
                    update: (updated, previous) => session.update(updated, previous.selection.eq(updated.state.selection)),
                    destroy: () => session.detach(),
                }
            },
        })
        this.extension = LiveMode.extend({
            addStorage: () => ({ live: true, canSave: () => !session.view || unknownContent(session.view.state.doc) === 0 }),
            addExtensions: () => [AutomergeSchema],
            addProseMirrorPlugins: () => [session.plugin],
        })
    }

    /** Moves on whenever the session's state may have (a change made,
     *  applied or held, a suggestion dropped, a peer): what is read from the
     *  session (suggestion groups) is kept per revision. */
    revision = 0

    private changed(): void {
        this.revision++
        try {
            this.options.onUpdate?.()
        } catch (error) {
            console.error('liveSession: onUpdate', error)
        }
    }

    /** Judge held changes again (an auth record they wait for may have come). */
    retry(): Promise<void> {
        return this.enqueue(() => this.integrate())
    }

    /** A small message to every peer on the live channel, beside the
     *  session's own (presence). Its `t` must not be one of the session's. */
    sendEphemeral(body: Record<string, unknown>): void {
        if (['heads', 'need', 'changes'].includes(String(body.t))) throw new Error(`sendEphemeral: '${String(body.t)}' is the session's`)
        for (const port of this.ports.keys()) port.postMessage({ v: 1, doc: this.id, ...body })
    }

    /**
     * A position of the editor's note as an Automerge cursor (stable as the
     * text changes, the same on every replica): the character before it,
     * which the position follows. Null before the document has arrived.
     */
    cursorAt(pos: number): string | null {
        // While typing is waiting for its pause the CRDT is behind the
        // note: no cursor until the pause has written it (a caret is sent
        // again then, on the session's update). Not only when operations
        // wait: a plugin's view (presence's) can ask in the same update as
        // the edit, before this session has taken it, and the note then
        // holds a character the CRDT has not. Its index named the CRDT's
        // next element instead, the next block's marker, and the others
        // drew this caret at the next block's start until the text was a
        // change (6c).
        if (!this.view || !this.doc.text || this.ops.length > 0) return null
        if (this.mirror && this.view.state.doc !== this.mirror) return null
        const index = amIndex(this.view.state.doc, pos)
        if (index === 0) return 'start'
        try {
            return A.getCursor(this.doc, PATH, index - 1)
        } catch {
            return null
        }
    }

    /**
     * A cursor (`cursorAt`'s) as a position of `doc` (the editor's note now,
     * by default; a plugin computing decorations for a state being made
     * passes that state's), or null when this replica lacks the character
     * it names (a peer's presence can arrive before the change it follows).
     *
     * The Automerge index is a position of the document the CRDT mirrors
     * (`mirror`): not the editor's while typing here waits for its pause
     * (the CRDT is behind it), nor the view's while a peer's change is being
     * dispatched (the CRDT is ahead of it). Read against the view's
     * document, a peer's caret was drawn a few characters off in the first
     * case, and at the next block's start in the second (6c). The position
     * is found in the mirror, then carried over what differs between the
     * mirror and `doc` (the edits not yet a change): after them when it is
     * past them, at their start when it is inside them.
     */
    positionOf(cursor: string, doc: PMNode | undefined = this.view?.state.doc): number | null {
        if (!doc || !this.doc.text) return null
        if (cursor === 'start') return 0
        const mirror = this.mirror ?? doc
        let pos: number
        try {
            const index = A.getCursorPosition(this.doc, PATH, cursor)
            pos = Math.min(mirror.content.size, pmPosition(mirror, index) + 1)
        } catch {
            return null
        }
        if (mirror === doc) return pos
        // Over the edits mapped so far (a peer's caret stays before what is
        // typed where it stands: it follows the character before it)...
        let at = pos
        let from = mirror
        if (this.mapped && this.since.maps.length > 0) {
            at = this.since.map(pos, -1)
            from = this.mapped
        }
        if (from === doc) return Math.min(at, doc.content.size)
        // ...and over what differs between the last of them and `doc` (the
        // edit a state being made adds, not tracked yet): one place.
        const start = from.content.findDiffStart(doc.content)
        if (start === null || at <= start) return Math.min(at, doc.content.size)
        const end = from.content.findDiffEnd(doc.content)!
        const endA = Math.max(end.a, start)
        const endB = Math.max(end.b, start)
        return Math.min(doc.content.size, at >= endA ? at + (endB - endA) : start)
    }

    /** Which change inserted the unit at a position (its hash), for a host
     *  marking runs by their change (suggestions pending). */
    hashAt(pos: number): string | null {
        if (!this.view) return null
        return this.who[amIndex(this.view.state.doc, pos)] ?? null
    }

    /** Every change in the document that `hash` builds on (its ancestors). */
    ancestorsOf(hashes: string[]): Set<string> {
        const deps = new Map(A.getAllChanges(this.doc).map((bytes) => {
            const decoded = A.decodeChange(bytes)
            return [decoded.hash, decoded.deps] as const
        }))
        const out = new Set<string>()
        const stack = [...hashes]
        while (stack.length) {
            const next = stack.pop()!
            for (const dep of deps.get(next) ?? []) {
                if (out.has(dep)) continue
                out.add(dep)
                stack.push(dep)
            }
        }
        return out
    }

    /**
     * This replica's own changes no one else's builds on yet: a commenter's
     * suggestions still pending (a contributor's change depending on one
     * is its acceptance).
     */
    pendingOwn(): Set<string> {
        const own: string[] = []
        const others: string[] = []
        for (const [hash, { author }] of this.changesByHash) (author === this.options.signer.id ? own : others).push(hash)
        const accepted = this.ancestorsOf(others)
        return new Set(own.filter((hash) => !accepted.has(hash)))
    }

    /**
     * The peers heard from lately (a heads, a change, a heartbeat within
     * `liveFor`): live, as a peer only connected (its port open, nobody at
     * the other end) is not.
     */
    livePeers(): LivePort[] {
        const cutoff = Date.now() - (this.options.liveFor ?? 30_000)
        return this.peers().filter((port) => (this.heard.get(port) ?? 0) >= cutoff)
    }

    /** When a peer was last heard from (ms since the epoch), or null. */
    heardAt(port: LivePort): number | null {
        return this.heard.get(port) ?? null
    }

    /** When a peer was connected (ms since the epoch), or null. */
    connectedAt(port: LivePort): number | null {
        return this.connected.get(port) ?? null
    }

    /** Whether a peer counts as here: heard from within the liveness
     *  window, or connected within it and not heard from yet. A connection
     *  never heard from expires like any other (a peer whose page hangs,
     *  or a connection its other end dropped unheard). */
    isLive(port: LivePort): boolean {
        const cutoff = Date.now() - (this.options.liveFor ?? 30_000)
        return (this.heard.get(port) ?? this.connected.get(port) ?? 0) >= cutoff
    }

    /** Changes held waiting for their author's grant or dependencies. */
    waiting(): number {
        return this.inbox.size
    }

    /**
     * The note as `doc` says, written as one change of this replica's with
     * `message` (an edit that came through the file: §3.2's import, the
     * importing device its author, the version it came from in the message).
     */
    importDoc(doc: PMNode, message: string): void {
        const view = this.view
        if (!view || !this.ready) return
        if (this.ops.length > 0) this.flush()
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta('addToHistory', false).setMeta(IMPORTED, true)
        view.dispatch(tr)
        void this.flush(message)
    }

    /** The peers connected now. */
    peers(): LivePort[] {
        return [...this.ports.keys()]
    }

    /** Work in order, a failure recorded and the queue carried on. */
    private enqueue(fn: () => void | Promise<void>): Promise<void> {
        this.queued++
        this.work = this.work
            .then(fn)
            .catch((error) => console.error('liveSession:', error))
            .finally(() => this.queued--)
        return this.work
    }

    // What a test waits on (testing.ts): read-only.

    /** Edits typed and not yet a change (the flush pause running). */
    pendingOps(): number {
        return this.ops.length
    }

    /** Whether work is queued: a change being signed, verified or applied. */
    busy(): boolean {
        return this.queued > 0
    }

    /** Changes this replica holds: applied (its own and the peers'), and
     *  kept as suggestions. Two replicas in step hold as many. */
    changeCount(): number {
        return this.changesByHash.size + this.held.size
    }

    /** When the last change was made here (ms since the epoch), or 0. */
    lastFlushAt(): number {
        return this.lastFlush
    }

    // --------------------------------------------------------------------------
    // The editor
    // --------------------------------------------------------------------------

    private attach(view: EditorView): void {
        this.view = view
        // The heartbeat runs while an editor shows the session.
        const every = this.options.heartbeat ?? 10_000
        clearInterval(this.beat)
        if (every > 0)
            this.beat = setInterval(() => {
                this.beats++
                this.resync()
            }, every)
        this.schema = view.state.schema
        this.adapter = automergeAdapter(this.schema)
        this.units = unitSchema(this.schema)
        view.dom.addEventListener('focusout', this.onBlur)
        // After the editor has mounted: a transaction from inside the view's
        // constructor reaches a Tiptap editor that is not there yet.
        setTimeout(() => {
            if (this.view !== view) return
            // Attached again (ProseMirror makes every plugin view anew when a
            // plugin is registered: a bridge's, beside this session): the
            // document is the editor's already.
            if (this.ready) return
            if (this.options.join || this.options.changes?.length) void this.enqueue(() => this.showIfLoaded())
            else this.create()
        })
    }

    private detach(): void {
        clearTimeout(this.timer)
        clearTimeout(this.maxTimer)
        clearInterval(this.beat)
        this.view?.dom.removeEventListener('focusout', this.onBlur)
        this.view = null
    }

    /**
     * The first opener: the document made from the note, as one change.
     * Two first openers make two roots for one key; Automerge keeps one of
     * them on every replica (the put with the greater op id), and the other
     * opener's editor adopts it when the winner's change arrives (a root
     * put re-reads the whole note: `patchEditor`).
     */
    private create(): void {
        const view = this.view!
        const units = this.units!
        const spans = toSpans(collect(view.state.doc, 0, view.state.doc.content.size))
        const config = { defaultExpand: 'after' as const, perMarkExpand: Object.fromEntries(Object.keys(this.schema!.marks).map((name) => [name, units.expand(name)])) }
        this.commit((doc: any) => {
            doc.text = ''
            A.updateSpans(doc, PATH, spans, config)
        })
        this.baseline = view.state.doc
        this.mirrored(this.baseline)
        this.ready = true
        view.dispatch(view.state.tr.setMeta(this.key, 'ready'))
        this.options.onReady?.()
    }

    /** Once the document has arrived (joining, or from saved changes): shown. */
    private showIfLoaded(): void {
        if (this.ready || !this.view || !this.doc.text) return
        if (this.options.bridge) {
            // A bridge takes the editor's note as it stands: what the other
            // share's peers wrote while this one was away is the note's now.
            const view = this.view
            const units = this.units!
            const spans = toSpans(collect(view.state.doc, 0, view.state.doc.content.size))
            const config = { defaultExpand: 'after' as const, perMarkExpand: Object.fromEntries(Object.keys(this.schema!.marks).map((name) => [name, units.expand(name)])) }
            this.commit((doc: any) => A.updateSpans(doc, PATH, spans, config))
            this.baseline = view.state.doc
            this.mirrored(this.baseline)
        } else this.reload()
        this.ready = true
        this.options.onReady?.()
    }

    /** The whole note read again from the CRDT into the editor. */
    private reload(): void {
        const view = this.view
        if (!view || !this.doc.text) return
        const doc = fromSpans(this.adapter!, A.spans(this.doc, PATH), this.schema!)
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta('addToHistory', false).setMeta(this.key, 'remote').setMeta(PEER_CHANGE, true).setMeta(REMOTE_NO_AUTOLINK, true)
        this.baseline = tr.doc
        this.mirrored(tr.doc)
        view.dispatch(tr)
    }

    /** The CRDT mirrors `doc` now: no edit waits. */
    private mirrored(doc: PMNode): void {
        this.mirror = doc
        this.since = new Mapping()
        this.mapped = doc
    }

    /** An edit of the editor's (not a peer's change being shown): mapped,
     *  so a cursor resolved in the mirror is carried over it. */
    track(tr: Transaction): null {
        if (!tr.docChanged || tr.getMeta(this.key) || !this.mirror) return null
        if (this.mapped !== tr.before) return null
        this.since.appendMapping(tr.mapping)
        this.mapped = tr.doc
        return null
    }

    /**
     * Every state the editor takes: an edit becomes operations, which become
     * one signed change at whichever comes first of
     *
     * - a pause in typing (`pause`, 750 ms), the selection moved without an
     *   edit, or the focus leaving: what was typed is done for now;
     * - a word or a line ended (a space, or a new block, just typed) when the
     *   last change is at least `boundaryGap` (300 ms) old: the others see
     *   whole words, a word or so a change at typing speed (a sentence's
     *   `.`, `!` or `?` is followed by its space, so needs no rule of its own);
     * - `maxWait` (2 s) since the first edit not yet a change: typing without
     *   a pause or a space (a long word, a run of digits) still reaches the
     *   others within two seconds;
     * - `maxOps` (64) edits waiting, or a single edit of that many characters
     *   (a paste): a change at once rather than a large one later.
     *
     * Each change is signed and kept in the sidecar (two small files), so a
     * change per keystroke would cost a signature and two writes a key; the
     * rule makes about one a word while typing (measured: `live.test.ts`,
     * "flushes while typing without a pause").
     */
    private update(view: EditorView, sameSelection: boolean): void {
        if (!this.ready || !this.baseline) return
        const doc = view.state.doc
        if (doc !== this.baseline) {
            const grew = Math.abs(doc.content.size - this.baseline.content.size)
            // What was just typed: a word or a line ended when it ends with
            // a space or a break between blocks (Enter). Read from the edit,
            // not the caret, so an edit made by a command counts the same.
            const from = this.baseline.content.findDiffStart(doc.content)
            const to = from === null ? null : this.baseline.content.findDiffEnd(doc.content)
            const typed = from === null || !to ? '' : doc.textBetween(from, Math.max(from, to.b), '\n', ' ')
            const ended = /\s$/.test(typed)
            this.ops.push(...diffOps(this.baseline, doc, this.units!))
            this.baseline = doc
            const now = Date.now()
            if (this.firstPending === 0) {
                this.firstPending = now
                clearTimeout(this.maxTimer)
                this.maxTimer = setTimeout(() => void this.flush(), this.maxWaitMs)
            }
            if (this.ops.length >= this.maxOps || grew >= this.maxOps || (ended && now - this.lastFlush >= this.boundaryGapMs)) {
                void this.flush()
                return
            }
            clearTimeout(this.timer)
            this.timer = setTimeout(() => void this.flush(), this.pauseMs)
        } else if (!sameSelection && this.ops.length > 0) {
            void this.flush()
        }
    }

    // --------------------------------------------------------------------------
    // Local changes: one per pause, signed, sent
    // --------------------------------------------------------------------------

    /**
     * Ends the pause: what was typed since the last one becomes a change
     * (synchronously), which is then signed and sent. The promise is the
     * signature's.
     */
    flush(message?: string): Promise<void> {
        clearTimeout(this.timer)
        clearTimeout(this.maxTimer)
        this.firstPending = 0
        if (this.ops.length === 0) return this.work
        this.lastFlush = Date.now()
        const ops = this.ops
        this.ops = []
        try {
            this.commit((doc) => {
                for (const op of ops) op(doc)
            }, message)
            this.mirrored(this.baseline!)
        } catch (error) {
            // Operations that no longer fit the text (they never should):
            // the editor is read again from the CRDT rather than left apart.
            console.error('liveSession: an edit could not be written to the CRDT; the note is read again', error)
            this.reload()
        }
        return this.work
    }

    private commit(fn: (doc: any) => void, extra?: string): void {
        const before = this.doc
        const message = [this.options.message?.(), extra].filter(Boolean).join(' ') || undefined
        const after = A.change(before, { message, time: Math.floor(Date.now() / 1000) }, fn)
        const headsBefore = A.getHeads(before)
        const headsAfter = A.getHeads(after)
        if (headsAfter.length === headsBefore.length && headsAfter.every((head) => headsBefore.includes(head))) return
        this.doc = after
        const bytes = A.getLastLocalChange(after)!
        const { hash, time } = A.decodeChange(bytes)
        this.changesByHash.set(hash, { author: this.options.signer.id, time })
        if (this.recreating) this.rebases[this.rebases.length - 1]?.recreated.add(hash)
        this.attribute(A.diff(after, headsBefore, headsAfter), hash)
        void this.enqueue(async () => {
            const signature = await this.options.signer.sign(unhex(hash))
            this.signatures.set(hash, signature)
            this.broadcast({ t: 'changes', changes: [{ bytes, signature }] }, null)
            this.options.onChange?.({ bytes, signature }, 'local')
            this.changed()
        })
    }

    // --------------------------------------------------------------------------
    // Peers: heads, needs, changes in parts
    // --------------------------------------------------------------------------

    /** Sync with a peer: heads exchanged, then each side sends what the other lacks. */
    connect(port: LivePort): void {
        this.connects++
        const listener = (event: MessageEvent) => this.receive(event.data as Envelope, port)
        this.ports.set(port, listener)
        if (!this.connected.has(port)) this.connected.set(port, Date.now())
        port.addEventListener('message', listener)
        port.start?.()
        this.send(port, { t: 'heads', heads: A.getHeads(this.doc) })
        this.changed()
    }

    disconnect(port: LivePort): void {
        const listener = this.ports.get(port)
        if (listener) port.removeEventListener?.('message', listener)
        this.ports.delete(port)
        this.heard.delete(port)
        this.connected.delete(port)
        this.changed()
    }

    /** Heads to every peer again: whatever either side lacks is sent (a
     *  change lost on the way, a peer back from away). */
    resync(): void {
        for (const port of this.ports.keys()) this.send(port, { t: 'heads', heads: A.getHeads(this.doc) })
    }

    private send(port: LivePort, body: Body): void {
        port.postMessage({ v: 1, doc: this.id, ...body } satisfies Envelope)
    }

    private broadcast(body: Body, except: LivePort | null): void {
        for (const port of this.ports.keys()) if (port !== except) this.send(port, body)
    }

    /** Every signed change a peer at `heads` lacks, in messages of at most
     *  `chunkBytes` of changes. */
    private sendSince(port: LivePort, heads: string[]): void {
        const missing = new Set(A.getMissingDeps(this.doc, heads))
        const known = heads.filter((head) => !missing.has(head))
        const changes = (known.length > 0 ? A.getChangesSince(this.doc, known) : A.getAllChanges(this.doc))
            .map((bytes) => ({ bytes, signature: this.signatures.get(A.decodeChange(bytes).hash) ?? null }))
            .filter((change) => change.signature)
        // And the suggestions held here, which are no part of the document
        // but travel to whoever may accept them.
        for (const suggestion of this.held.values()) changes.push(suggestion.change)
        let part: SignedChange[] = []
        let size = 0
        for (const change of changes) {
            if (part.length > 0 && size + change.bytes.byteLength > this.chunkBytes) {
                this.send(port, { t: 'changes', changes: part })
                part = []
                size = 0
            }
            part.push(change)
            size += change.bytes.byteLength
        }
        if (part.length > 0) this.send(port, { t: 'changes', changes: part })
    }

    private receive(envelope: Envelope, from: LivePort | null): void {
        if (envelope?.v !== 1 || envelope.doc !== this.id) return
        if (from) {
            const first = !this.heard.has(from)
            this.heard.set(from, Date.now())
            if (first) this.changed()
        }
        if (envelope.t === 'heads' || envelope.t === 'need') {
            if (!from) return
            // A change being signed is not sent: it goes out with its signature.
            this.sendSince(from, envelope.heads)
            // And what we lack of theirs, asked for (heads answer heads).
            if (envelope.t === 'heads') {
                const lacking = A.getMissingDeps(this.doc, envelope.heads)
                if (lacking.length > 0) this.send(from, { t: 'need', heads: A.getHeads(this.doc), hashes: lacking })
            }
            return
        }
        if (envelope.t !== 'changes') {
            if (from && typeof (envelope as { t?: unknown }).t === 'string') this.options.onEphemeral?.(envelope as unknown as Record<string, unknown>, from as LivePort)
            return
        }
        for (const change of envelope.changes) {
            let decoded: A.DecodedChange
            try {
                decoded = A.decodeChange(change.bytes)
            } catch {
                this.rejected.push({ hash: '?', author: null, reason: 'not a change' })
                continue
            }
            if (this.inbox.has(decoded.hash) || this.held.has(decoded.hash) || this.has(decoded.hash)) continue
            // At most so many from one actor: the oldest of theirs goes.
            const mine = [...this.inbox.values()].filter((entry) => entry.decoded.actor === decoded.actor)
            if (mine.length >= (this.options.maxHeldPerActor ?? 200)) {
                const oldest = mine[0].decoded
                this.inbox.delete(oldest.hash)
                this.rejected.push({ hash: oldest.hash, author: oldest.author ?? null, reason: 'dropped: too many changes held from one writer' })
            }
            if (this.inbox.size >= this.maxHeld) {
                const [oldest, entry] = this.inbox.entries().next().value!
                this.inbox.delete(oldest)
                this.rejected.push({ hash: oldest, author: entry.decoded.author ?? null, reason: `dropped: more than ${this.maxHeld} changes held` })
            }
            this.inbox.set(decoded.hash, { change, decoded, from, verified: false })
        }
        void this.enqueue(() => this.integrate())
    }

    private has(hash: string): boolean {
        return A.getMissingDeps(this.doc, [hash]).length === 0
    }

    private refuse(hash: string, author: string | null, reason: string): void {
        this.inbox.delete(hash)
        this.rejected.push({ hash, author, reason })
    }

    /**
     * The inbox worked through until nothing moves. A change's author is
     * its actor's: the actor's first change binds it (seq 1, `author` on
     * it), and a later change of a bound actor names that author or none.
     * A change is verified once its author is known, applied once its
     * dependencies are in the document, then forwarded. A change whose
     * signature fails, whose author contradicts its actor's, or that does
     * not apply is refused; one depending on it waits (held, never applied,
     * never forwarded), as §3.2 has it. What is still missing is asked for.
     */
    private async integrate(): Promise<void> {
        for (let moved = true; moved; ) {
            moved = false
            for (const [hash, entry] of [...this.inbox]) {
                if (entry.verified) continue
                const { decoded } = entry
                const bound = this.actors.get(decoded.actor)
                let author: string
                if (bound) {
                    if (decoded.author && decoded.author !== bound) {
                        this.refuse(hash, decoded.author, 'its author is not the one its actor is bound to')
                        continue
                    }
                    author = bound
                } else if (decoded.seq === 1) {
                    if (!decoded.author) {
                        this.refuse(hash, null, 'an actor\'s first change names no author')
                        continue
                    }
                    author = decoded.author
                } else {
                    continue // the actor's first change has not come yet
                }
                const signature = entry.change.signature
                const started = performance.now()
                let verdict: Verdict = false
                try {
                    verdict = signature ? await this.verify(author, unhex(hash), signature, decoded) : false
                } catch (error) {
                    console.error('liveSession: verify', error)
                }
                this.timings.verify = performance.now() - started
                if (verdict === 'wait') continue
                if (!verdict) {
                    this.refuse(hash, author, signature ? 'not verified: its signature, or its author\'s rights' : 'unsigned')
                    continue
                }
                if (!this.actors.has(decoded.actor)) this.actors.set(decoded.actor, author)
                // A suggester's own changes are in her own document, always:
                // made here they went in as she typed, and read back from her
                // sidecar (a return to the note, a reload) they go in again.
                // Held instead, they came back as a suggestion drawn beside
                // the note (words she could no longer edit or delete: Backspace
                // took the note's own text), and her next words were made on
                // a document without them, a second suggestion of the same
                // stretch (m5 suggest item 1). Her pending ones are marked as
                // such where she sees them (workspace.ts, `pendingOwn`).
                // Not one she withdrew or someone rejected: those left her
                // document, and the others, who still hold them (dropped),
                // send them back with every heads exchange. Kept beside it,
                // dropped, as before.
                const gone = this.withdrawn(hash, this.options.signer.id) || this.rejectedBy.has(hash)
                if (verdict === 'suggestion' && author === this.options.signer.id && !gone) verdict = true
                if (verdict === 'suggestion') {
                    // A withdrawal naming a change someone else wrote: forged
                    // (a commenter withdraws no one else's), refused, never
                    // forwarded.
                    if (this.forgedWithdrawal(decoded, author)) {
                        this.refuse(hash, author, 'a withdrawal of changes its author did not write')
                        continue
                    }
                    // A suggester taking back her own: her earlier changes
                    // named, dropped here as a rejection drops them.
                    this.heardWithdrawal(decoded, author)
                    // Beside the document, not in it; forwarded, so whoever
                    // may accept it sees it.
                    this.inbox.delete(hash)
                    // Made on a suggestion dropped here (rejected, the
                    // suggester's later words still on their way when the
                    // rejection was made): it cannot be taken without it, so
                    // it is dropped too, or it would stand alone as a new
                    // suggestion showing the rejected text with it.
                    const onDropped = decoded.deps.some((dep) => this.held.get(dep)?.dropped && !this.withdrawn(dep, this.held.get(dep)!.author))
                    const withdrawn = this.withdrawn(hash, author)
                    this.held.set(hash, { hash, author, time: decoded.time, change: entry.change, dropped: this.rejectedBy.has(hash) || onDropped || withdrawn, deps: decoded.deps, decoded })
                    this.broadcast({ t: 'changes', changes: [entry.change] }, entry.from)
                    this.options.onChange?.(entry.change, 'suggestion')
                    this.changed()
                    moved = true
                    continue
                }
                entry.verified = true
                moved = true
            }
            for (const [hash, entry] of [...this.inbox]) {
                if (!entry.verified) continue
                // A change applied that depends on a held suggestion accepts
                // it: the suggestion (and what it builds on) goes in first.
                const missing = A.getMissingDeps(this.doc, entry.decoded.deps)
                // One's own, judged before its withdrawal (or rejection) was
                // heard, or made on one that was: kept beside the document,
                // dropped, as if it had come after (a fresh replica takes
                // a suggester's history from the others in any order; it
                // stood waiting for a withdrawn change, which `applyHeld`
                // below would have brought back).
                const me = this.options.signer.id
                if (this.actors.get(entry.decoded.actor) === me) {
                    const madeOnGone = missing.some((dep) => this.withdrawn(dep, me) || this.rejectedBy.has(dep))
                    if (madeOnGone || this.withdrawn(hash, me) || this.rejectedBy.has(hash)) {
                        if (madeOnGone && !this.rejectedBy.has(hash)) this.claimWithdrawn(hash, me)
                        this.inbox.delete(hash)
                        this.held.set(hash, { hash, author: me, time: entry.decoded.time, change: entry.change, dropped: true, deps: entry.decoded.deps, decoded: entry.decoded })
                        moved = true
                        continue
                    }
                }
                if (missing.length > 0 && missing.every((dep) => this.held.has(dep))) for (const dep of missing) this.applyHeld(dep)
                if (A.getMissingDeps(this.doc, entry.decoded.deps).length > 0) continue
                this.inbox.delete(hash)
                if (this.apply(entry.change, entry.decoded, true)) this.broadcast({ t: 'changes', changes: [entry.change] }, entry.from)
                moved = true
            }
        }
        this.showIfLoaded()
        this.undoVoidedRebases()
        if (this.rejectionDue) this.dropRejected()
        // An acceptance that won the race with a rejection brings the text
        // back (a contributor's change depends on it): no notice says it was
        // rejected while it stands in the note.
        for (let i = this.notices.length - 1; i >= 0; i--) if (this.notices[i].hashes.some((hash) => this.has(hash))) this.notices.splice(i, 1)
        this.askForMissing()
        this.changed()
    }

    /** A held suggestion into the document, its own held dependencies first. */
    private applyHeld(hash: string): void {
        const suggestion = this.held.get(hash)
        if (!suggestion) return
        if (suggestion.author === this.options.signer.id && this.withdrawn(hash, suggestion.author)) {
            for (const rebase of this.rebases) if (rebase.withdrawn.has(hash)) this.voided.add(rebase)
        }
        for (const dep of A.getMissingDeps(this.doc, suggestion.decoded.deps)) if (this.held.has(dep)) this.applyHeld(dep)
        this.held.delete(hash)
        this.apply(suggestion.change, suggestion.decoded)
    }

    // --------------------------------------------------------------------------
    // Suggestions
    // --------------------------------------------------------------------------

    /** The commenters' changes held beside the document, oldest first. */
    suggestions(): Suggestion[] {
        return [...this.held.values()].map(({ decoded, ...rest }) => ({ ...rest, deps: decoded.deps }))
    }

    /**
     * What a suggestion would do to the note: the note's text as it would
     * be, read from a fork of the document with the suggestion applied
     * (and what it builds on), for showing it as a workspace.
     */
    suggested(hash: string): PMNode | null {
        const suggestion = this.held.get(hash)
        if (!suggestion || !this.adapter || !this.schema) return null
        const chain: Uint8Array[] = []
        const take = (h: string) => {
            const held = this.held.get(h)
            if (!held) return
            for (const dep of held.decoded.deps) take(dep)
            if (!chain.includes(held.change.bytes)) chain.push(held.change.bytes)
        }
        take(hash)
        try {
            const [fork] = A.applyChanges(A.clone(this.doc), chain)
            return fork.text ? fromSpans(this.adapter, A.spans(fork, PATH), this.schema) : null
        } catch {
            return null
        }
    }

    /**
     * Where `cursor` (a character a held suggestion inserted) stands in the
     * note as that suggestion would make it (`suggested(hash)`): a position
     * of that fork, or null. A caret in pending code is drawn by it.
     */
    suggestedPosition(hash: string, cursor: string): number | null {
        const suggestion = this.held.get(hash)
        if (!suggestion || !this.adapter || !this.schema) return null
        const chain: Uint8Array[] = []
        const take = (h: string) => {
            const held = this.held.get(h)
            if (!held) return
            for (const dep of held.decoded.deps) take(dep)
            if (!chain.includes(held.change.bytes)) chain.push(held.change.bytes)
        }
        take(hash)
        try {
            const [fork] = A.applyChanges(A.clone(this.doc), chain)
            if (!fork.text) return null
            const doc = fromSpans(this.adapter, A.spans(fork, PATH), this.schema)
            return Math.min(doc.content.size, pmPosition(doc, A.getCursorPosition(fork, PATH, cursor)) + 1)
        } catch {
            return null
        }
    }

    /**
     * Accept a suggestion: it goes into the document, then a change of this
     * replica's depending on it (its heads) says so, so every replica that
     * takes the acceptance takes the suggestion with it, and the suggester's
     * characters stay the suggester's. Only a contributor's acceptance is
     * taken by others (their `verify` judges it).
     */
    acceptSuggestion(hash: string): boolean {
        if (!this.held.has(hash)) return false
        if (this.ops.length > 0) this.flush()
        this.accepting = true
        try {
            this.applyHeld(hash)
        } finally {
            this.accepting = false
        }
        const before = this.doc
        const after = A.emptyChange(before, { message: this.options.message?.() ?? `accept:${hash}`, time: Math.floor(Date.now() / 1000) })
        this.doc = after
        const bytes = A.getLastLocalChange(after)!
        const decoded = A.decodeChange(bytes)
        this.changesByHash.set(decoded.hash, { author: this.options.signer.id, time: decoded.time })
        void this.enqueue(async () => {
            const signature = await this.options.signer.sign(unhex(decoded.hash))
            this.signatures.set(decoded.hash, signature)
            this.broadcast({ t: 'changes', changes: [{ bytes, signature }] }, null)
            this.options.onChange?.({ bytes, signature }, 'local')
        })
        this.changed()
        return true
    }

    // --------------------------------------------------------------------------
    // Rejection, told to everyone
    // --------------------------------------------------------------------------
    //
    // A rejection is a change of the rejecting contributor's: empty, made on
    // the document's heads (not on the suggestion: a contributor's change
    // depending on a suggestion is its acceptance), its message naming the
    // suggestion's changes, `reject:<hash>,<hash>`. So it is signed, judged
    // and forwarded like any change, kept in every sidecar, and causal: a
    // replica that hears it (now, after a reconnection, or from its sidecar
    // on re-entry) drops those suggestions; a commenter's change carrying the
    // same words is held as a suggestion and does nothing. On the suggester's
    // own replica her rejected changes are in her document (she typed them):
    // it is made again without them (and without her changes built on them),
    // her text leaves her note, and a notice says who rejected it. A
    // suggestion a contributor's change already depends on (accepted) is in
    // the document for good: rejecting it then does nothing.

    /** Who rejected a suggestion's change (its author, hex), by hash. */
    private readonly rejectedBy = new Map<string, string | null>()
    /** What left this replica's note because it was rejected: shown to the
     *  suggester until dismissed. */
    private readonly notices: RejectionNotice[] = []

    /**
     * Reject suggestions: dropped here, and a change of this replica's says
     * so to every other (above). For a contributor; a commenter's rejection
     * is only a suggestion of its own.
     */
    rejectSuggestions(hashes: string[]): boolean {
        const known = hashes.filter((hash) => this.held.has(hash))
        if (known.length === 0) return false
        for (const hash of known) this.rejectSuggestion(hash)
        if (this.ops.length > 0) this.flush()
        const before = this.doc
        const message = [this.options.message?.(), `reject:${known.join(',')}`].filter(Boolean).join(' ')
        const after = A.emptyChange(before, { message, time: Math.floor(Date.now() / 1000) })
        this.doc = after
        const bytes = A.getLastLocalChange(after)!
        const decoded = A.decodeChange(bytes)
        this.changesByHash.set(decoded.hash, { author: this.options.signer.id, time: decoded.time })
        for (const hash of known) this.rejectedBy.set(hash, this.options.signer.id)
        void this.enqueue(async () => {
            const signature = await this.options.signer.sign(unhex(decoded.hash))
            this.signatures.set(decoded.hash, signature)
            this.broadcast({ t: 'changes', changes: [{ bytes, signature }] }, null)
            this.options.onChange?.({ bytes, signature }, 'local')
        })
        this.changed()
        return true
    }

    /** A change applied here names rejected suggestions: they are dropped,
     *  and the suggester's own, if they are hers, leave her note. */
    private heardRejection(decoded: A.DecodedChange, author: string | null): void {
        const named = /\breject:(\S+)/.exec(decoded.message ?? '')?.[1]
        if (!named) return
        for (const hash of named.split(',')) {
            if (!/^[0-9a-f]{64}$/.test(hash)) continue
            this.rejectedBy.set(hash, author)
            const held = this.held.get(hash)
            if (held && !held.dropped) {
                held.dropped = true
                this.options.onDropped?.(hash)
            }
        }
        this.rejectionDue = true
        // Heard now, not read back from the sidecar on re-entry: worth a notice.
        this.rejectionNoticed ||= this.ready
    }
    private rejectionDue = false
    private rejectionNoticed = false

    /** Whether a change was rejected (and by whom), for a host. */
    rejectedFor(hash: string): string | null | undefined {
        return this.rejectedBy.get(hash)
    }

    /** What left this note because it was rejected, newest last. */
    rejections(): RejectionNotice[] {
        return [...this.notices]
    }

    /** A notice put away (its ×, or its time up). */
    dismissRejection(notice: RejectionNotice): void {
        const at = this.notices.indexOf(notice)
        if (at >= 0) this.notices.splice(at, 1)
        this.changed()
    }

    /**
     * The suggester's side: her changes that were rejected (and hers built
     * on them) out of her document. Not one a change by someone else
     * depends on (accepted: in the document for good). The document is made
     * again from the rest, with a new actor (Automerge numbers an actor's
     * changes without gaps), and the note read again from it.
     */
    private dropRejected(): void {
        this.rejectionDue = false
        const noticed = this.rejectionNoticed
        this.rejectionNoticed = false
        const me = this.options.signer.id
        const all = A.getAllChanges(this.doc).map((bytes) => ({ bytes, decoded: A.decodeChange(bytes) }))
        const others = all.filter(({ decoded }) => this.changesByHash.get(decoded.hash)?.author !== me).map(({ decoded }) => decoded.hash)
        const accepted = this.ancestorsOf(others)
        const out = new Set(all.filter(({ decoded }) => (this.rejectedBy.has(decoded.hash) || this.withdrawn(decoded.hash, me)) && this.changesByHash.get(decoded.hash)?.author === me && !accepted.has(decoded.hash)).map(({ decoded }) => decoded.hash))
        if (out.size === 0) return
        // A notice only for what someone else rejected: what she withdrew
        // herself leaves without one.
        const rejectedOut = [...out].some((hash) => this.rejectedBy.has(hash))
        // And hers made on them.
        for (let grew = true; grew; ) {
            grew = false
            for (const { decoded } of all) {
                if (out.has(decoded.hash) || this.changesByHash.get(decoded.hash)?.author !== me) continue
                if (decoded.deps.some((dep) => out.has(dep))) {
                    out.add(decoded.hash)
                    grew = true
                }
            }
        }
        if (this.ops.length > 0) this.flush()
        // Hers made on them leave with them, for good: one resent by the
        // others is kept out as they are (`integrate`).
        for (const hash of out) if (!this.rejectedBy.has(hash)) this.claimWithdrawn(hash, me)
        // What leaves the note, for the notice: her runs of those changes.
        const removed = this.view && this.ready ? this.authorsBetween(0, this.view.state.doc.content.size).filter((run) => out.has(run.hash)) : []
        const by = [...out].map((hash) => this.rejectedBy.get(hash)).find((who) => who !== undefined) ?? null
        let doc = A.init<any>({ author: me } as any)
        ;[doc] = A.applyChanges(doc, all.filter(({ decoded }) => !out.has(decoded.hash)).map(({ bytes }) => bytes))
        this.doc = doc
        this.actors.set(A.getActorId(doc), me)
        for (const hash of out) this.changesByHash.delete(hash)
        this.replayAuthorship()
        if (this.view && this.ready) {
            const text = removed.map((run) => this.view!.state.doc.textBetween(run.from, run.to, '\n')).join('')
            const from = removed.length ? removed[0].from : 0
            this.reload()
            if (text && noticed && rejectedOut) {
                this.notices.push({ hashes: [...out], from: Math.min(from, this.view.state.doc.content.size), text, by, time: Date.now() })
            }
        }
        this.changed()
    }

    /** Drop a suggestion here: kept (a later acceptance elsewhere still
     *  brings it in), no longer offered as pending. `rejectSuggestions`
     *  tells the others too. */
    rejectSuggestion(hash: string): boolean {
        const suggestion = this.held.get(hash)
        if (!suggestion) return false
        suggestion.dropped = true
        this.options.onDropped?.(hash)
        this.changed()
        return true
    }

    // --------------------------------------------------------------------------
    // Withdrawal: a suggester takes back her own
    // --------------------------------------------------------------------------
    //
    // A suggester's pending changes are hers to take back. They form one
    // chain in the Automerge graph (each made on her previous), so one of
    // them cannot leave alone: her later ones are built on it. Withdrawing
    // is therefore made of two steps: every pending change of hers leaves
    // her document (made again from the rest, as `dropRejected` does), an
    // empty change of hers names them (`withdraw:<hash>,…`), and whatever
    // she keeps of them is written again on top, as fresh changes, one per
    // stretch (the host's grouping draws each as one suggestion). Every
    // other replica drops the named ones (they are the author's own: a
    // commenter withdraws no one else's), the fresh ones arrive as new
    // suggestions. Weighed: an edit putting the old text back (a revert),
    // which needs no protocol, but the host's grouping (each change must
    // touch the stretch of the one before) split such a revert of an
    // earlier stretch into a suggestion of its own, drawn as a deletion of
    // words the note does not have.

    /**
     * Withdrawals heard, by the hash they name: who withdrew it (hex). A
     * withdrawal counts only for a change its withdrawer wrote: checked
     * when it is heard for a change known here (`forgedWithdrawal`), and,
     * for one not here yet, when that change comes (`withdrawn(hash,
     * itsAuthor)`). Until m5's fix round any hash went in under its sender,
     * and a commenter's forged `withdraw:` naming the owner's changes took
     * them out of the owner's note on a reload.
     */
    private readonly withdrawnBy = new Map<string, Set<string>>()

    private claimWithdrawn(hash: string, author: string): void {
        const set = this.withdrawnBy.get(hash) ?? new Set<string>()
        set.add(author)
        this.withdrawnBy.set(hash, set)
    }

    /** Whether `hash`, written by `author`, was withdrawn by `author`. */
    private withdrawn(hash: string, author: string | null): boolean {
        return !!author && !!this.withdrawnBy.get(hash)?.has(author)
    }

    /** The author of a change known here (applied, held or waiting), or
     *  undefined. */
    private authorOfKnown(hash: string): string | null | undefined {
        const held = this.held.get(hash)
        if (held) return held.author
        const applied = this.changesByHash.get(hash)
        if (applied) return applied.author
        const waiting = this.inbox.get(hash)
        if (waiting) return this.actors.get(waiting.decoded.actor) ?? waiting.decoded.author ?? undefined
        return undefined
    }

    /** A withdrawal naming a change known here that someone else wrote. */
    private forgedWithdrawal(decoded: A.DecodedChange, author: string): boolean {
        const named = /\bwithdraw:(\S+)/.exec(decoded.message ?? '')?.[1]
        if (!named) return false
        return named.split(',').some((hash) => {
            const known = this.authorOfKnown(hash)
            return known !== undefined && known !== author
        })
    }

    private heardWithdrawal(decoded: A.DecodedChange, author: string): void {
        const named = /\bwithdraw:(\S+)/.exec(decoded.message ?? '')?.[1]
        if (!named) return
        for (const hash of named.split(',')) {
            if (!/^[0-9a-f]{64}$/.test(hash)) continue
            // Only the author's own: a known change of someone else's is
            // never taken back; one not here yet counts only if it turns out
            // to be the withdrawer's (`withdrawn` on its arrival).
            const known = this.authorOfKnown(hash)
            if (known !== undefined && known !== author) continue
            this.claimWithdrawn(hash, author)
            const held = this.held.get(hash)
            if (held && !held.dropped) {
                held.dropped = true
                this.options.onDropped?.(hash)
            }
        }
        if (author === this.options.signer.id) this.rejectionDue = true
    }

    /**
     * The document without this replica's pending changes (`pendingOwn`):
     * the note as the others have it, what her suggestions are drawn
     * against. Kept per heads. Null before the document is in.
     */
    pendingBase(): PMNode | null {
        if (!this.adapter || !this.schema || !this.doc.text) return null
        const heads = A.getHeads(this.doc).join(',')
        if (this.baseKept?.heads === heads) return this.baseKept.doc
        const pending = this.pendingOwn()
        let doc: PMNode | null
        if (pending.size === 0) doc = this.read()
        else {
            const rest = A.getAllChanges(this.doc).filter((bytes) => !pending.has(A.decodeChange(bytes).hash))
            try {
                const [fork] = A.applyChanges(A.init<any>(), rest)
                doc = fork.text ? fromSpans(this.adapter, A.spans(fork, PATH), this.schema) : null
            } catch {
                doc = null
            }
        }
        this.baseKept = { heads, doc, pending: pending.size }
        return doc
    }
    private baseKept: { heads: string; doc: PMNode | null; pending: number } | null = null

    /** Whether this replica has changes pending (`pendingOwn`, kept per
     *  heads with `pendingBase`) or edits not yet a change. */
    hasPendingOwn(): boolean {
        if (this.ops.length > 0) return true
        this.pendingBase()
        return (this.baseKept?.pending ?? 0) > 0
    }

    /**
     * Take back every pending change of this replica's (above): out of the
     * document, an empty change naming them sent to everyone, the note read
     * again without them. What is kept is the caller's to type again (an
     * edit of the note, made into changes as any is). False when there is
     * nothing pending.
     */
    withdrawOwn(only?: Set<string>): boolean {
        if (this.ops.length > 0) this.flush()
        // Her earlier withdrawals stay: empty, and the record of what they
        // took back. Named again they were themselves dropped on a replica
        // that heard the later one first (a reload), and what they had
        // taken back came back with them.
        const all = A.getAllChanges(this.doc).map((bytes) => ({ bytes, decoded: A.decodeChange(bytes) }))
        const withdrawals = new Set(all.filter(({ decoded }) => /\bwithdraw:/.test(decoded.message ?? '')).map(({ decoded }) => decoded.hash))
        let pending = new Set([...this.pendingOwn()].filter((hash) => !withdrawals.has(hash)))
        // Only some (a voided rebase's, below): those and hers made on them.
        if (only) {
            const out = new Set([...only].filter((hash) => pending.has(hash)))
            for (let grew = true; grew; ) {
                grew = false
                for (const { decoded } of all) {
                    if (out.has(decoded.hash) || !pending.has(decoded.hash)) continue
                    if (decoded.deps.some((dep) => out.has(dep))) {
                        out.add(decoded.hash)
                        grew = true
                    }
                }
            }
            pending = out
        }
        if (pending.size === 0 || !this.view) return false
        const me = this.options.signer.id
        const rest = all.filter(({ decoded }) => !pending.has(decoded.hash)).map(({ bytes }) => bytes)
        let doc = A.init<any>({ author: me } as any)
        ;[doc] = A.applyChanges(doc, rest)
        this.actors.set(A.getActorId(doc), me)
        for (const hash of pending) {
            this.changesByHash.delete(hash)
            this.claimWithdrawn(hash, me)
        }
        const message = [this.options.message?.(), `withdraw:${[...pending].join(',')}`].filter(Boolean).join(' ')
        doc = A.emptyChange(doc, { message, time: Math.floor(Date.now() / 1000) })
        this.doc = doc
        const bytes = A.getLastLocalChange(doc)!
        const decoded = A.decodeChange(bytes)
        this.changesByHash.set(decoded.hash, { author: me, time: decoded.time })
        this.replayAuthorship()
        void this.enqueue(async () => {
            const signature = await this.options.signer.sign(unhex(decoded.hash))
            this.signatures.set(decoded.hash, signature)
            this.broadcast({ t: 'changes', changes: [{ bytes, signature }] }, null)
            this.options.onChange?.({ bytes, signature }, 'local')
        })
        this.reload()
        // What the caller types again on top is this withdrawal's: made
        // again, to be taken out if what it withdrew comes back accepted.
        if (!only) this.rebases.push({ withdrawn: pending, recreated: new Set() })
        this.changed()
        return true
    }

    // A withdrawal and its stretches made again ("rebase") race an
    // acceptance on its way: a contributor accepted a stretch of hers whose
    // changes this replica has just taken out and typed again as new ones.
    // The acceptance brings the old ones back (`applyHeld`: a change that
    // depends on them), and her words stood twice, proposed again on the
    // host (suggest-critic-withdraw-while-accepted). The acceptance wins:
    // what was made again in that rebase is withdrawn in turn.

    /** Each withdrawal of hers this session: what it took out, and the
     *  changes typed again after it (`recreating`). */
    private readonly rebases: { withdrawn: Set<string>; recreated: Set<string> }[] = []
    /** Committing the stretches a withdrawal keeps (own-suggestions.ts). */
    recreating = false
    private voided = new Set<{ withdrawn: Set<string>; recreated: Set<string> }>()

    /** Her rebases undone by an acceptance that came back: their own
     *  stretches made again taken out. */
    private undoVoidedRebases(): void {
        if (this.voided.size === 0) return
        const out = new Set<string>()
        for (const rebase of this.voided) for (const hash of rebase.recreated) out.add(hash)
        this.voided.clear()
        if (out.size > 0) this.withdrawOwn(out)
    }

    /** The dependencies held changes wait for, asked of whoever sent them. */
    private askForMissing(): void {
        const wanted = new Map<LivePort, Set<string>>()
        for (const entry of this.inbox.values()) {
            if (!entry.from) continue
            const missing = A.getMissingDeps(this.doc, entry.decoded.deps).filter((hash) => !this.inbox.has(hash))
            if (missing.length === 0) continue
            const set = wanted.get(entry.from) ?? new Set<string>()
            for (const hash of missing) set.add(hash)
            wanted.set(entry.from, set)
        }
        for (const [port, hashes] of wanted) this.send(port, { t: 'need', heads: A.getHeads(this.doc), hashes: [...hashes] })
    }

    /** A verified change into the document, and into the editor. False
     *  (and refused) when Automerge will not take it. */
    /**
     * `admitted`: the verifier judged the change a contributor's (applied on
     * its own merit). Only such a change's `reject:` is honoured: a held
     * suggestion brought in by an acceptance (`applyHeld`) is a commenter's,
     * and its words reject nothing, though a contributor accepted what it
     * carries (a commenter could otherwise reject another's suggestion by
     * having one of her own accepted).
     */
    private apply(change: SignedChange, decoded: A.DecodedChange, admitted = false): boolean {
        const hash = decoded.hash
        // What was typed meanwhile becomes a change first: the patches below
        // are relative to a text that holds it.
        if (this.ops.length > 0) this.flush()
        const started = performance.now()
        const before = this.doc
        let after: A.Doc<any>
        try {
            ;[after] = A.applyChanges(before, [change.bytes])
        } catch (error) {
            this.rejected.push({ hash, author: this.actors.get(decoded.actor) ?? decoded.author ?? null, reason: `does not apply: ${message(error)}` })
            return false
        }
        this.doc = after
        this.signatures.set(hash, change.signature!)
        this.options.onChange?.(change, 'remote')
        this.changesByHash.set(hash, { author: this.actors.get(decoded.actor) ?? decoded.author ?? null, time: decoded.time })
        if (admitted) this.heardRejection(decoded, this.changesByHash.get(hash)!.author)
        // One's own withdrawal read back (the sidecar, on a return): what it
        // took back leaves the document again (`dropRejected`).
        if (this.changesByHash.get(hash)!.author === this.options.signer.id) this.heardWithdrawal(decoded, this.options.signer.id)
        const patches = A.diff(after, A.getHeads(before), A.getHeads(after))
        this.attribute(patches, hash)
        const applied = performance.now()
        this.timings.apply = applied - started
        if (this.ready) {
            try {
                this.patchEditor(patches)
            } catch (error) {
                console.warn('liveSession: a change could not be shown in place; the note is read again', error)
                this.reload()
            }
        }
        this.timings.editor = performance.now() - applied
        return true
    }

    /**
     * A peer's patches as a transaction: the top-level blocks they touch
     * (`topLevelRegion`), their units with the patches applied, read back
     * with the binding's `pmDocFromSpans`, and only what differs replaced,
     * so the blocks around the edit (and their node views) stay as they are.
     * A change of the root (another opener's document winning) re-reads
     * the whole note.
     */
    private patchEditor(patches: A.Patch[]): void {
        const view = this.view
        if (!view) return
        if (patches.some((patch) => patch.path.length === 1 && patch.path[0] === PATH[0] && patch.action === 'put')) return this.reload()
        const doc = view.state.doc
        const window = patchWindow(patches)
        if (!window) return
        const t0 = performance.now()
        const region = topLevelRegion(doc, window)
        const units = applyPatches(collect(doc, region.from, region.to), patches, region.amFrom)
        const next = units.length > 0 ? fromSpans(this.adapter!, toSpans(units), this.schema!) : null
        const old = doc.slice(region.from, region.to).content
        const fresh = next ? next.content : Fragment.empty
        const start = old.findDiffStart(fresh)
        if (start == null) {
            // Nothing to show (the change's text was already the note's).
            this.mirrored(this.baseline!)
            return
        }
        let { a: endA, b: endB } = old.findDiffEnd(fresh)!
        const overlap = start - Math.min(endA, endB)
        if (overlap > 0) {
            endA += overlap
            endB += overlap
        }
        this.timings.read = performance.now() - t0
        this.timings.regionUnits = units.length
        let tr = view.state.tr.replace(region.from + start, region.from + endA, next ? next.slice(start, endB) : Slice.empty)
        // The diff's ends are found from either side independently: with a
        // block inserted just before one of its kind (a fence pasted before a
        // fence), the start falls inside the old block at the two texts'
        // common prefix ("const from|Peer", "const from|Host") and the open
        // slice put there split it: three fences where the note had two, and
        // the replicas never converged (the CRDT was right; the view was
        // not). The result is checked against the region read back; when it
        // differs, the differing top-level blocks are replaced whole.
        const expected = fresh.size > 0 || old.size > 0 ? doc.replace(region.from, region.to, new Slice(fresh, 0, 0)) : doc
        if (!tr.doc.eq(expected)) {
            let first = 0
            while (first < old.childCount && first < fresh.childCount && old.child(first).eq(fresh.child(first))) first++
            let lastOld = old.childCount
            let lastNew = fresh.childCount
            while (lastOld > first && lastNew > first && old.child(lastOld - 1).eq(fresh.child(lastNew - 1))) {
                lastOld--
                lastNew--
            }
            let from = region.from
            for (let i = 0; i < first; i++) from += old.child(i).nodeSize
            let to = from
            for (let i = first; i < lastOld; i++) to += old.child(i).nodeSize
            const blocks: PMNode[] = []
            for (let i = first; i < lastNew; i++) blocks.push(fresh.child(i))
            tr = view.state.tr.replaceWith(from, to, blocks)
        }
        tr.setMeta('addToHistory', false).setMeta(this.key, 'remote').setMeta(PEER_CHANGE, true).setMeta(REMOTE_NO_AUTOLINK, true)
        if (this.accepting) tr.setMeta(ACCEPTED_HERE, true)
        // This replica's caret kept where it was when the block it stands in
        // was replaced only for an attribute (a peer ticking the task the host
        // types in): mapped through the replacement it fell out of the block,
        // and the host's next keys went into the paragraph after
        // (final5-tick-while-host-types-in-line). Carried by where the two
        // documents agree, attributes aside, as a whole note read in is.
        const selection = view.state.selection
        if (selection instanceof TextSelection && (tr.mapping.mapResult(selection.anchor).deleted || tr.mapping.mapResult(selection.head).deleted)) {
            const kept = keptPosition(view.state.doc, tr.doc)
            const anchor = kept(selection.anchor)
            const head = kept(selection.head)
            if (anchor !== null && head !== null) {
                try {
                    tr.setSelection(TextSelection.create(tr.doc, anchor, head))
                } catch {
                    // (a position no longer in text: the mapped one stands)
                }
            }
        }
        this.baseline = tr.doc
        this.mirrored(tr.doc)
        const t1 = performance.now()
        view.dispatch(tr)
        this.timings.dispatch = performance.now() - t1
    }

    // --------------------------------------------------------------------------
    // Authorship
    // --------------------------------------------------------------------------

    /**
     * The units a change inserted, attributed to it. A root put (another
     * opener's document winning, or losing) makes the index replay the
     * history: the patches alone do not say which root is shown.
     */
    private attribute(patches: A.Patch[], hash: string): void {
        if (patches.some((patch) => patch.path.length === 1 && patch.path[0] === PATH[0] && patch.action === 'put')) return this.replayAuthorship()
        this.attributeTo(this.who, patches, hash)
    }

    private attributeTo(who: string[], patches: A.Patch[], hash: string): void {
        for (const patch of patches) {
            if (patch.path[0] !== PATH[0]) continue
            if (patch.path.length === 1 && patch.action === 'put') who.length = 0
            if (patch.path.length !== 2) continue
            const index = patch.path[1] as number
            if (patch.action === 'splice') who.splice(index, 0, ...new Array<string>((patch as any).value.length).fill(hash))
            else if (patch.action === 'insert') who.splice(index, 0, ...new Array<string>((patch as any).values.length).fill(hash))
            else if (patch.action === 'del') who.splice(index, (patch as any).length ?? 1)
        }
    }

    private replayAuthorship(): void {
        let doc = A.init<any>()
        const who: string[] = []
        for (const bytes of A.getAllChanges(this.doc)) {
            const before = doc
            ;[doc] = A.applyChanges(doc, [bytes])
            this.attributeTo(who, A.diff(doc, A.getHeads(before), A.getHeads(doc)), A.decodeChange(bytes).hash)
        }
        this.who = who
    }

    private authorship(hash: string | undefined): Authorship | null {
        if (!hash) return null
        const known = this.changesByHash.get(hash)
        return { hash, author: known?.author ?? null, time: known?.time ?? 0 }
    }

    /** Who wrote the character at `pos` (a position before it) of the editor's note. */
    authorAt(pos: number): Authorship | null {
        if (!this.view) return null
        if (this.ops.length > 0) this.flush()
        return this.authorship(this.who[amIndex(this.view.state.doc, pos)])
    }

    /** Who wrote `[from, to)` of the editor's note: runs of characters by
     *  one change (the authorship tint's input). */
    authorsBetween(from: number, to: number): AuthorRun[] {
        if (!this.view) return []
        if (this.ops.length > 0) this.flush()
        const doc = this.view.state.doc
        const runs: AuthorRun[] = []
        doc.nodesBetween(from, to, (node, pos) => {
            if (!node.isText) return true
            const start = Math.max(from, pos)
            const end = Math.min(to, pos + node.nodeSize)
            const base = amIndex(doc, start)
            for (let p = start; p < end; p++) {
                const hash = this.who[base + (p - start)]
                const last = runs[runs.length - 1]
                if (last && last.hash === hash && last.to === p) last.to = p + 1
                else if (hash) runs.push({ from: p, to: p + 1, ...this.authorship(hash)! })
            }
            return false
        })
        return runs
    }

    // --------------------------------------------------------------------------
    // What a host and a test read
    // --------------------------------------------------------------------------

    /** The changes with their signatures: what a sidecar keeps. */
    save(): SignedChange[] {
        return [
            ...A.getAllChanges(this.doc).map((bytes) => ({ bytes, signature: this.signatures.get(A.decodeChange(bytes).hash) ?? null })),
            // The suggestions held beside it: kept with the sidecar too.
            ...[...this.held.values()].map((suggestion) => suggestion.change),
        ]
    }

    // --------------------------------------------------------------------------
    // The change graph, as the history panel reads it (extensions/history.ts)
    // --------------------------------------------------------------------------

    /**
     * Every change in the document, in the order Automerge holds them (each
     * after the changes it depends on): its hash, author (hex, from the
     * actor's first change), time (seconds, as the change says) and deps.
     * Held suggestions are not in it: they are not the document's.
     */
    changeLog(): { hash: string; author: string | null; time: number; deps: string[]; message: string | null }[] {
        return A.getAllChanges(this.doc).map((bytes) => {
            const decoded = A.decodeChange(bytes)
            const known = this.changesByHash.get(decoded.hash)
            return { hash: decoded.hash, author: known?.author ?? this.actors.get(decoded.actor) ?? null, time: decoded.time, deps: decoded.deps, message: decoded.message ?? null }
        })
    }

    /**
     * The note as it stood at `heads` (the heads of a set of changes closed
     * under deps: a prefix of `changeLog()`), read from a view of the
     * document there. Null when it held no text yet. The caller works the
     * heads out from the log it read once (history.ts walks the prefixes in
     * order): decoding the whole log per prefix took seconds.
     */
    docAt(heads: string[]): PMNode | null {
        if (!this.adapter || !this.schema || heads.length === 0) return null
        try {
            const view = A.view(this.doc, heads)
            return view.text ? fromSpans(this.adapter, A.spans(view, PATH), this.schema) : null
        } catch {
            return null
        }
    }

    /** The document as Automerge holds it, read afresh (the whole text: not for every keystroke). */
    read(): PMNode | null {
        if (!this.doc.text || !this.adapter) return null
        return fromSpans(this.adapter, A.spans(this.doc, PATH), this.schema!)
    }

    heads(): string[] {
        return A.getHeads(this.doc)
    }

    /** Whatever is being signed, verified or applied, done. */
    settled(): Promise<void> {
        return this.work
    }

    destroy(): void {
        clearInterval(this.beat)
        this.detach()
        for (const port of [...this.ports.keys()]) this.disconnect(port)
    }
}

/**
 * A live session for an editor: `extensions: [session.extension]`. The
 * host initializes Automerge's wasm first (`await initLive()`).
 */
export function liveSession(options: LiveSessionOptions): LiveSession {
    return new LiveSession(options)
}
