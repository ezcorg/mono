import { Extension, type Editor } from '@tiptap/core'
import { decodeChange } from '@automerge/automerge/slim'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Connection, Signer, Transport, VfsInterface } from '@joinezco/storage'
import { covers, decodeKey, ed25519Verifier, encodeKey, parseShareLink, type DeviceKey, type Role, type Share } from '@joinezco/vault'
import { persistenceOf } from '../extensions/filesystem'
import { ensureId } from '../extensions/front-matter'
import { settingsOf } from '../settings'
import { popover, type Popover } from '../ui/popover'
import { initLive, liveSession, liveSessionKey, unknownContent, type LiveSession, type SignedChange, type Verdict, type Verify } from './sync-plugin'
import { shareOf, viewOf } from './share'
import { presence, redrawSuggestions, suggestionsPlugin, type Presence } from './workspace'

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
}

export interface LiveStorage {
    /** A session runs: fences read no file, the file is written by one replica. */
    live: boolean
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
    /** The writer's name: a grant's `name`, else the start of the key. */
    nameOf(author: string): string
    /** The host allows carets (`live.presence` decides beyond it). */
    presenceAllowed(): boolean
    /** The others' carets drawn now (tests, a host's list of who is here). */
    carets(): { key: string; name: string }[]
    /** The live peers connected now, by key, and when each was last heard
     *  from (ms since the epoch; null when not yet). */
    people(): { key: string; seen: number | null }[]
    subscribe(listener: () => void): () => void
}

export function liveOf(editor: Editor): LiveStorage | undefined {
    return (editor.storage as unknown as Record<string, unknown>).liveSession as LiveStorage | undefined
}

/**
 * Live by default (`live.auto`, on): a link made or opened by a person (the
 * share dialogs, a link pasted in the toolbar's field) starts live mode,
 * whatever the grant (a reader's live note is read-only and sees the others'
 * edits). Not `share.make`/`share.open` themselves: those are a host's
 * calls, which say for themselves whether to go live.
 */
export function liveByDefault(editor: Editor): void {
    if (settingsOf(editor)?.get('live.auto') === false) return
    void liveOf(editor)?.start().catch((error) => console.warn('Edit live:', error))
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

/** The live channel of a share: its connections carry the live sessions. */
export const liveChannel = (shareId: string) => `ezco/live/${shareId}`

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
        if (grant && share.auth.all().find((record) => record.id === grant)?.subject !== key) {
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
    const mine = share.auth.all().filter((record) => record.kind === 'grant' && record.subject === share.device.id)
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
}

async function readSidecarState(fs: VfsInterface, docId: string): Promise<SidecarState> {
    const text = await fs.readFile(`${sidecarDir(docId)}/state.json`).catch(() => null)
    try {
        const state = text ? JSON.parse(text) : {}
        return { ...(state.version !== undefined ? { version: state.version } : {}), dropped: Array.isArray(state.dropped) ? state.dropped : [] }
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

/** A key's tint, the same on every replica. */
export function hueOf(key: string): number {
    let h = 0
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
    return h % AUTHOR_HUES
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
            nameOf: (author: string) => shortKey(author),
            presenceAllowed: () => true,
            carets: () => [],
            people: () => [],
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
        const carets = presence(editor, storage, hueOf)
        storage.presence = carets
        storage.carets = () => carets.carets().map(({ key, name }) => ({ key, name }))
        let card: Popover | null = null
        return [
            suggestionsPlugin(editor, storage),
            carets.plugin,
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

        storage.people = () => {
            const session = storage.session
            if (!session) return []
            return connections.map((connection) => ({ key: connection.remote, seen: session.heardAt(connection) }))
        }

        const share = () => shareOf(editor)?.state?.share ?? null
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
            const named = s?.auth.all().find((record) => record.kind === 'grant' && record.subject === key && record.name)
            return named?.name ?? (s?.device.id === key ? 'You' : shortKey(key))
        }

        /**
         * The live connections: every holder this replica knows of (the
         * link's peers, the replicas the share syncs with, every key the auth
         * log grants), the lower key opening it so a pair has one; and those
         * opened to it, taken on the share's live channel by the one reader
         * that channel has (`acceptOn`).
         */
        const take = (connection: Connection) => {
            const current = storage.session
            const s = share()
            // Only a holder of a grant this replica has verified, and only
            // while live; a goodbye first, since a close is not heard.
            if (!current || !s || !covers(s.auth.roleOf(connection.remote), 'read')) {
                connection.postMessage({ v: 1, doc: storage.docId ?? '', t: 'bye' })
                connection.close?.()
                return
            }
            connections.push(connection)
            current.connect(connection)
            connection.addEventListener('close', () => {
                connections = connections.filter((c) => c !== connection)
                current.disconnect(connection)
            })
        }

        const connectPeers = async () => {
            const s = share()
            const t = transport()
            const session = storage.session
            if (!s || !t || !session) return
            const channel = liveChannel(s.id)
            acceptOn(t, channel, take)
            const known = new Set<string>()
            for (const sync of shareOf(editor)?.state?.replication?.sessions ?? []) if (sync.remote) known.add(sync.remote)
            for (const record of s.auth.all()) if (record.kind === 'grant') known.add(record.subject)
            const link = parseShareLink(shareOf(editor)?.state?.link ?? '')
            for (const address of link?.peers ?? []) known.add(address.startsWith('memory:') ? address.slice('memory:'.length) : address)
            known.delete(t.identity)
            for (const remote of known) {
                if (remote <= t.identity) continue
                if (connections.some((c) => c.remote === remote)) continue
                try {
                    const connection = await t.connect(remote, channel)
                    if (storage.session !== session) {
                        connection.close?.()
                        return
                    }
                    if (connections.some((c) => c.remote === remote)) {
                        connection.close?.()
                        continue
                    }
                    connections.push(connection)
                    session.connect(connection)
                } catch {
                    // Not reachable now: the next heartbeat tries again.
                }
            }
        }

        storage.start = async () => {
            if (storage.session) return
            await initLive()
            const s = share()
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
            // The note as the file has it now, and its version: on re-entry,
            // an edit made to the file while not live (or by a tool) comes in
            // as a change of this replica's (§3.2's import).
            const fileDoc = editor.state.doc
            const fileVersion = persistence?.version ?? null
            storage.provenance = null
            const session = liveSession({
                signer,
                id: docId,
                pause: host.pause,
                maxWait: host.maxWait,
                maxOps: host.maxOps,
                heartbeat: host.heartbeat,
                // Started from the sidecar when there is one; joined from a peer
                // when someone else's share has the note live; made from the
                // note by the sharer (or without a share).
                ...(saved.length ? { changes: saved } : s && s.metadata.creator !== s.device.id ? { join: true } : {}),
                verify: host.verify ?? (s ? shareVerify(s, (author, hash, why) => (storage.provenance = { author, hash, why })) : undefined),
                readOnly: () => storage.readOnly(),
                onReady: () => {
                    const current = storage.session
                    if (!current || !saved.length) return
                    const held = current.read()
                    const markdown = (doc: typeof fileDoc) => (editor.storage as any).markdown.serializer.serialize(doc) as string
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
                    // Suggestions dropped here before stay dropped.
                    for (const suggestion of storage.session?.suggestions() ?? []) {
                        if (!suggestion.dropped && sidecar?.dropped.includes(suggestion.hash)) storage.session!.rejectSuggestion(suggestion.hash)
                    }
                    storage.notify()
                    redrawSoon()
                    ;(storage as { presence?: Presence }).presence?.prune()
                    // At once: a change made here is on its way, and the
                    // others' copy of this caret should follow it, not lag
                    // a throttle behind.
                    ;(storage as { presence?: Presence }).presence?.send(true)
                },
                onEphemeral: (body, from) => {
                    ;(storage as { presence?: Presence }).presence?.receive(body, from)
                    if (body.t === 'bye') {
                        storage.session?.disconnect(from)
                        connections = connections.filter((c) => c !== from)
                    }
                },
            })
            storage.session = session
            storage.docId = docId
            storage.live = true
            editor.registerPlugin(session.plugin)
            rebuildFences()
            // Judged again when an auth record arrives (not on every tick of
            // the share's clock); peers looked for on every heartbeat.
            let records = s?.auth.all().length ?? 0
            unsubscribeShare = shareOf(editor)?.subscribe(() => {
                const now = s?.auth.all().length ?? 0
                if (now !== records) {
                    records = now
                    void connectPeers()
                    void session.retry()
                }
            }) ?? null
            // The heartbeat: the share synced (its sync brings the grants of
            // holders this replica has not met), then every holder known looked
            // for on the live channel.
            peerTimer = setInterval(() => {
                void shareOf(editor)?.state?.replication?.syncAll().then(connectPeers, connectPeers)
            }, host.heartbeat ?? 10_000)
            unsubscribeSettings = settingsOf(editor)?.subscribe(redrawSoon) ?? null
            await connectPeers()
            storage.notify()
            redrawSoon()
        }

        storage.stop = async () => {
            const session = storage.session
            if (!session) return
            await session.flush()
            await session.settled()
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
            editor.unregisterPlugin(liveSessionKey)
            storage.session = null
            storage.live = false
            rebuildFences()
            storage.notify()
            redraw()
            // What the session left unsaved is written now, by this replica,
            // and the file's version kept with the history, so re-entry
            // knows whether the file was edited meanwhile.
            const persistence = persistenceOf(editor)
            await persistence?.save()
            const store = s?.store ?? persistence?.options.fs ?? null
            if (store && storage.docId) await writeSidecarState(store, storage.docId, { version: persistence?.version ?? null })
        }
    },

    onDestroy() {
        const storage = this.storage as LiveStorage
        storage.session?.destroy()
    },
})
