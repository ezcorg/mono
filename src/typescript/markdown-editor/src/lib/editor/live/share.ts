// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Editor } from '@tiptap/core'
import type { EditorView } from '@tiptap/pm/view'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { FileVersions } from '@joinezco/codeblock'
import { isHidden, normalizePath, walk, type FileOperations, type FileSearch, type Replication, type Transport, type VfsInterface } from '@joinezco/storage'
import {
    covers,
    createShare,
    followShare,
    joinShare,
    openOwnShare,
    parseShareLink,
    replicateShare,
    shareLink,
    type DeviceKey,
    type KeyStore,
    type Rights,
    Vault,
    covered,
    type CommentIndex,
    type Reactions,
    type Share,
    type GrantRecord,
    type ShareScope,
} from '@joinezco/vault'
import { persistenceOf } from '../extensions/filesystem'
import { emptyUncoveredFences } from '../extensions/codeblock'
import { writablePath, namedOwn } from './share-paths'
import { coveragePlugin } from './coverage'

// ==============================================================================
// Sharing a note (RFC §3.1): a share made from the open note, a link, a peer
// ==============================================================================
//
// The editor's half of the vault's shares (`@joinezco/vault`'s `src/share/`):
// "Share this note…" makes a share of the open note through `createShare`
// (the closure, the signed metadata, the sharer's admin grant, the vault
// following it), shows its link (`shareLink`, this device the peer, `open=`
// the note) and starts `replicateShare` over the host's transport; "Open
// share link…" (or `editor.storage.share.open(link)`) joins through
// `joinShare` into the host's store and opens the entry note there. What is
// shared, who holds it and how it travels are the vault's and storage's; this
// file holds the editor's state of it, which the status line (`status.ts`)
// and live mode (`live.ts`) read.

export interface ShareHostOptions {
    /** The vault the note is in (its log should sign as `device`, so the
     *  vault's own edits reach the share it follows). */
    vault: Vault
    /** Where a share is kept, by its id (a store of its own: §3.1). A share
     *  being made is kept in `store('new-<random>')`, its id unknown until
     *  it is made. */
    store: (id: string) => VfsInterface | Promise<VfsInterface>
    /** This device's key: it signs versions, grants name it, and the
     *  transport's identity must be it. */
    device: DeviceKey
    /** How peers are reached (`messageChannelTransport`, iroh later). Without
     *  one a share is made and its link shown, but nothing replicates. */
    transport?: Transport
    /** Where the admin secret is kept (the vault's `fileKeyStore` by default). */
    keys?: KeyStore
    /** Show the sync status line always, not only while a share is open. */
    status?: boolean
    /** Open a share's note somewhere else than this editor (a new tab). By
     *  default the editor's filesystem becomes the share's store and the
     *  note is loaded there. */
    open?: (share: Share, path: string) => void | Promise<void>
    /** Told of each share opened here (the key it was kept under with
     *  `store`, and its link), so a host can open them again after a
     *  reload: one this editor made by `ShareStorage.reopen`, one it joined
     *  (`joined`) by `open(link)` again. Several may be open at once (a
     *  share per note): an entry is kept per `store`, told again when its
     *  link changes. `null` with a `store` forgets that one (Leave share);
     *  `null` alone forgets them all (Clear vault). */
    remember?: (opened: { store: string; link: string | null; joined?: boolean } | null, store?: string) => void
    /** How long a join waits for the shared note's first version before
     *  opening what has come (ms, 10 s). */
    joinTimeout?: number
}

/** A share open in this editor, and how it is doing. */
export interface ShareState {
    share: Share
    replication: Replication | null
    /** The link made for it here (the sharer's), or the one it was joined by. */
    link: string | null
    /** When the last exchange with a peer ended (ms since the epoch). */
    lastSync: number | null
    /** The last error a replication reported, cleared by the next exchange. */
    error: string | null
}

/** The person's own files, kept while a joined share's are the editor's. */
export interface JoinedFrom {
    fs: VfsInterface | undefined
    versions: FileVersions | undefined
    path: string | undefined
}

export interface ShareStorage {
    options: ShareHostOptions | null
    /** The current share: the one the note shown is in (its store's, the
     *  live session's, else the one opened last that covers it; with none
     *  covering it, the one opened last), or null with none open. What the
     *  status, the palette, `covers`, `held`, `mayWrite` and `peers` read. */
    readonly state: ShareState | null
    /** Every share open here, in the order they were opened. */
    shares(): ShareState[]
    /** The share open here made of `entry` with `scope` (this editor its
     *  admin), if any: `make` gives a link of it rather than another share. */
    noteShare(entry: string, scope: ShareScope): ShareState | null
    /** Whether the note shown is the current share's: one joined here only
     *  in its own store (the person's own note of the same path is not). */
    holdsNote(): boolean
    /** @internal The share live mode's session is on (null: none), kept as
     *  the current one while it covers the note shown. */
    pin(id: string | null): void
    /** Make a share of the open note, start replicating it, and return its link. */
    make(choice: { scope: ShareScope; rights: Rights }): Promise<string>
    /** Join the share a link names and open its note. */
    open(link: string): Promise<Share>
    /** Open again a share this editor made (kept under `store`, as
     *  `remember` was told), as its admin, the vault following it, and
     *  replicate it as before: a host's reload no longer ends its share. */
    reopen(store: string, link: string | null): Promise<Share>
    /** Stop replicating the share `id`, or every share open here (the
     *  stores stay). */
    close(id?: string): void
    /** Close the share `id` (or every one) and have the host forget it
     *  (`remember(null, store)`, or `remember(null)`): it is not opened
     *  again after a reload (the share left, the vault it was made from
     *  cleared). */
    forget(id?: string): void
    /** Where the editor's files were before a link was joined here (the
     *  person's own vault: its store, version log and the note it had
     *  open), while the editor's files are a joined share's store; null on
     *  the sharer's side or with no share joined. The vault commands act
     *  on this, never on the share's copy; leaving the share goes back to it
     *  (`leaveShare`, live/leave.ts). */
    joinedFrom(): JoinedFrom | null
    /** @internal Forget `joinedFrom` (the editor is back on its own files). */
    leftShare(): void
    /** Whether this editor may write the files it has open: false while
     *  they are a share's (the share open here, or the last one, as an
     *  editor's last save comes after its share has stopped) held under a
     *  grant below `contribute`. Opening reads only then: a fence creates no
     *  missing file, a note is given no id, no stand-in is written. */
    mayWrite(): boolean
    /**
     * Whether a file named in the note shown (a fence's `notes/x.ts`) is
     * the share's to show: true without a share, or while the editor shows
     * a note the share does not hold; else only a path the share takes
     * (`inShare`). A fence naming a file it does not cover keeps the
     * file's text out of the note (5b: the note is the share's, its fence
     * bodies travel with it, live or synced). Under a share, never a
     * hidden path (a `.`-segment: `.settings/…`, `.vault/…`) or one out of
     * the vault (`../escape.md`), whoever named it (`share-paths.ts`): live
     * mode's writer writes only what this says (`fence-files.ts`).
     */
    covers(path: string): boolean
    /**
     * When the editor's files are the open share's store (a joiner's): the
     * share's file operations, through its log (which refuses what the
     * grant does not allow: a commenter's or reader's new file), and a
     * search over the share's files; null otherwise (the host's own
     * `files` and `search` stand). Without it, the toolbar of a joiner made
     * and searched files in the joiner's own vault while the editor showed
     * the share's: "Create new file" named a file it never opened, and the
     * shared note could not be found by name again.
     */
    held(): { files: FileOperations; search: FileSearch } | null
    /**
     * When the editor's files are the open share's store (a joiner's): the
     * comments about its notes, read from the share's files (an index over
     * the store, read again whenever the share's log takes a file, a
     * peer's comment arriving), and reactions kept in the store under
     * `identity`; null otherwise (the host's own index stands: the vault
     * the share follows). Without it a joiner's comments were read from,
     * and written to, the joiner's own vault, which holds none of the
     * share's notes: neither side saw the other's comments.
     */
    heldComments(identity: string | null): { index: CommentIndex; reactions: Reactions } | null
    /** When the editor's files are the open share's store (a joiner's): the
     *  links of the share's files (the same index as `heldComments`), so an
     *  embed resolves to the share's copy, and resolves again when a file
     *  arrives (one the owner covered after sharing); null otherwise (the
     *  host's resolver stands). */
    heldLinks(): { resolve(target: string, from: string | null, syntax?: 'wikilink' | 'markdown'): Promise<{ path: string; exists: boolean } | null> } | null
    /** Whether this replica may write a comment on the note shown: false
     *  only while the editor's files are a share's held under a read grant
     *  (the share's log would refuse the comment's document). */
    mayComment(): boolean
    /** Peers connected now. */
    peers(): number
    subscribe(listener: () => void): () => void
}

/** Whether `path` is one of the share's: the vault's `covered`, what the
 *  share took and what its owner has covered since (records that arrive
 *  with the share's sync), never a hidden path or a sub-folder of a folder
 *  it takes (m5-share-coverage.md). */
export function inShare(share: Share, path: string): boolean {
    return covered(share, path)
}

/** The editor's view, or null while it is not mounted (Tiptap throws on
 *  `editor.view` before its mount and after its destruction). */
export function viewOf(editor: Editor): EditorView | null {
    if (editor.isDestroyed) return null
    try {
        return editor.view
    } catch {
        return null
    }
}

export function shareOf(editor: Editor): ShareStorage | undefined {
    return (editor.storage as unknown as Record<string, unknown>).share as ShareStorage | undefined
}

const random = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')

export const ShareFeature = Extension.create<{ host: ShareHostOptions | null }, ShareStorage>({
    name: 'share',

    addOptions() {
        return { host: null }
    },

    addStorage() {
        const listeners = new Set<() => void>()
        return {
            options: null,
            state: null,
            shares: () => [],
            noteShare: () => null,
            holdsNote: () => false,
            pin: () => {},
            make: async () => {
                throw new Error('share: not ready')
            },
            open: async () => {
                throw new Error('share: not ready')
            },
            reopen: async () => {
                throw new Error('share: not ready')
            },
            close: () => {},
            forget: () => {},
            joinedFrom: () => null,
            leftShare: () => {},
            mayWrite: () => true,
            covers: () => true,
            held: () => null,
            heldComments: () => null,
            heldLinks: () => null,
            mayComment: () => true,
            peers: () => 0,
            subscribe: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
            notify: () => {
                for (const listener of listeners) listener()
            },
        } as ShareStorage & { notify: () => void }
    },

    addProseMirrorPlugins() {
        // A share's reader or commenter, not live, may write none of the
        // note: it takes no typing (the fences already take none), as
        // nothing typed could be saved. Live, a commenter's typing is a
        // suggestion and a reader's live note is read-only by the session.
        const storage = this.storage
        const editor = this.editor
        return [
            coveragePlugin(editor, storage),
            new Plugin({
                key: new PluginKey('shareReadOnly'),
                props: {
                    editable: () => storage.mayWrite() !== false || !!(editor.storage as unknown as { liveSession?: { live?: boolean } }).liveSession?.live,
                },
            }),
        ]
    },

    onCreate() {
        const editor = this.editor
        const host = this.options.host
        const storage = this.storage as ShareStorage & { notify: () => void }
        storage.options = host
        if (!host) return
        // ----------------------------------------------------------------------
        // Several shares open at once: one per note shared (m4)
        // ----------------------------------------------------------------------
        //
        // A host shares sharing.md with one person and test.md with another;
        // a joiner holds two links. Each share open here keeps its own state
        // and replication (`open`, by share id): opening a second never ends
        // the first (it did: `start` closed the open share first, and the
        // first share's peer lost the host; final-two-shares-*).
        //
        // What the editor reads as "the" share (`state`: the status, the
        // palette's Edit live, `covers`, `held`, `mayWrite`, `peers`) is the
        // *current* one, chosen by the note shown:
        //
        // 1. the share whose store the editor's files are (a joiner's note
        //    is in its share's own store: that share, whatever the path);
        // 2. else the share live mode's session is on (`pin`), while it
        //    covers the note: a session keeps its share;
        // 3. else, among the shares covering the note, the one opened last
        //    (made, joined or reopened most recently): the newest link is
        //    the one the person just handed out;
        // 4. else (a note no share covers) the one opened last, as with a
        //    single share before: the note is "not in the share", so it may
        //    not go live (its words would go to that share's holders).
        //
        // Weighed for 3: the widest grant. A host holds every share it made
        // as admin, so "widest" would mean the widest scope (the whole vault
        // over one note), which is not the share the person is thinking of
        // when they have just made a link for this note.
        type Open = { state: ShareState; key: string | null; order: number; off: () => void; ticker: ReturnType<typeof setInterval> }
        const open = new Map<string, Open>()
        let order = 0
        let pinned: string | null = null
        /** Every share opened here, closed or not: an editor's last save
         *  comes after its share has stopped (`mayWrite`). */
        const known = new Map<string, Share>()

        /**
         * Whether the note shown is `share`'s. A share joined here (another's)
         * holds only the files of its own store: the person's own note of the
         * same path is not its (critique m4: a joiner back on its own files,
         * a link still open, went live on its own sharing.md and its words
         * reached the host). One made here holds the vault's notes it took.
         */
        const holds = (share: Share) => {
            const persistence = persistenceOf(editor)
            if (share.metadata.creator !== share.device.id) return persistence?.options.fs === share.store
            const note = persistence?.options.filepath
            return !!note && inShare(share, note)
        }
        storage.holdsNote = () => {
            const share = storage.state?.share
            return !!share && holds(share)
        }
        const current = (): ShareState | null => {
            if (!open.size) return null
            const persistence = persistenceOf(editor)
            const all = [...open.values()]
            const held = all.find((entry) => entry.state.share.store === persistence?.options.fs)
            if (held) return held.state
            const note = persistence?.options.filepath
            const pin = pinned ? open.get(pinned) : undefined
            if (pin && (!note || holds(pin.state.share))) return pin.state
            const covering = note ? all.filter((entry) => holds(entry.state.share)) : []
            const pool = covering.length ? covering : all
            return pool.reduce((a, b) => (b.order > a.order ? b : a)).state
        }
        // A getter on the storage object Tiptap hands every reader (its
        // `addStorage` copy is spread once, so the getter is defined here).
        Object.defineProperty(storage, 'state', { get: current, configurable: true, enumerable: true })
        storage.shares = () => [...open.values()].sort((a, b) => a.order - b.order).map((entry) => entry.state)
        storage.pin = (id) => {
            pinned = id
        }

        /** Peers by identity on one share's replication: a connection a
         *  joiner opened only to ask for the metadata stays among the
         *  sessions where the platform sends no `close` for a `MessagePort`
         *  (Chromium), so sessions overcount. */
        const peersOn = (state: ShareState | null | undefined) => new Set([...(state?.replication?.sessions ?? [])].map((session) => session.remote).filter(Boolean)).size

        /** One share's replication and listeners ended (its store stays). */
        const closeOne = (id: string) => {
            const entry = open.get(id)
            if (!entry) return
            open.delete(id)
            entry.off()
            clearInterval(entry.ticker)
            entry.state.replication?.close()
            if (pinned === id) pinned = null
        }

        /** A share open here, beside the others; the same share opened
         *  again (a link pasted twice, a reopen) replaces its own entry. */
        const start = (share: Share, link: string | null, peers: string[] = [], key: string | null = null) => {
            closeOne(share.id)
            const state: ShareState = { share, replication: null, link, lastSync: null, error: null }
            if (host.transport) {
                state.replication = replicateShare(share, host.transport, {
                    peers,
                    onSync: () => {
                        state.lastSync = Date.now()
                        state.error = null
                        storage.notify()
                    },
                    onError: (error) => {
                        state.error = String((error as Error)?.message ?? error)
                        storage.notify()
                    },
                })
            }
            // A file the share's log takes (a peer's edit) reaches the open
            // note as the vault's follow does: the editor reads it again,
            // unless the note is live (the CRDT carries it then).
            const off = share.log.subscribe((path) => {
                const persistence = persistenceOf(editor)
                if (persistence?.options.fs === share.store && persistence.options.filepath === path) void persistence.refresh()
                storage.notify()
            })
            // "a minute ago" moves on (quietly: every 15 s); a peer newly
            // connected is synced with (an exchange this side starts, so it
            // is heard here).
            let peersKnown = 0
            let ticks = 0
            const ticker = setInterval(() => {
                const peers = peersOn(state)
                const moved = peers !== peersKnown
                if (peers > peersKnown) void state.replication?.syncAll()
                peersKnown = peers
                if (moved || ++ticks % 15 === 0) storage.notify()
            }, 1000)
            open.set(share.id, { state, key, order: ++order, off, ticker })
            known.set(share.id, share)
            // What fences naming files outside the share read into the note
            // before it was shared leaves the note now (5b).
            emptyUncoveredFences(editor)
            storage.notify()
            return state
        }

        storage.close = (id) => {
            // A joiner's comment index belongs to the share whose store the
            // editor's files are: it goes when every share goes.
            if (id) {
                closeOne(id)
                if (!open.size) closeJoinedComments()
            } else {
                closeJoinedComments()
                for (const each of [...open.keys()]) closeOne(each)
            }
            storage.notify()
        }

        let joined: JoinedFrom | null = null
        storage.joinedFrom = () => joined
        storage.leftShare = () => {
            joined = null
        }

        storage.forget = (id) => {
            if (id) {
                const key = open.get(id)?.key ?? id
                storage.close(id)
                host.remember?.(null, key)
                return
            }
            storage.close()
            host.remember?.(null)
        }

        storage.mayWrite = () => {
            // The share whose store the editor's files are (open or closed
            // since: the last save of its note comes after).
            const fs = persistenceOf(editor)?.options.fs
            const share = [...known.values()].reverse().find((each) => each.store === fs)
            return !share || covers(share.role, 'contribute')
        }

        storage.covers = (path) => {
            const share = storage.state?.share
            if (!share) return true
            // Never a path out of the vault or a hidden one, whatever the
            // share's paths say (a peer's fence names any path it likes).
            if (!writablePath(path)) return false
            const persistence = persistenceOf(editor)
            const note = persistence?.options.filepath
            // The editor on a note of the share (the sharer's vault or the
            // share's own store): its fences must name the share's files.
            if (!note || !holds(share)) return true
            // The person's own new file, named in a fence's field here.
            return inShare(share, path) || namedOwn(editor, path)
        }

        storage.held = () => {
            const state = storage.state
            const persistence = persistenceOf(editor)
            if (!state || !persistence || persistence.options.fs !== state.share.store) return null
            const { log, store } = state.share
            const files: FileOperations = {
                async create(path, content = '', options = {}) {
                    const clean = normalizePath(path)
                    const head = await log.head(clean)
                    if (head && !head.deleted && !options.overwrite) throw new Error(`${clean} already exists`)
                    const result = await log.put(clean, head && !head.deleted ? head.id : null, content)
                    if (result.ok === false) throw new Error(`${clean} changed meanwhile`)
                },
                async mkdir(path) {
                    await store.mkdir(normalizePath(path), { recursive: true })
                },
                async rename(from, to) {
                    await log.move(normalizePath(from), normalizePath(to))
                    return 0
                },
                async remove(path) {
                    await log.remove(normalizePath(path))
                },
            }
            const search: FileSearch = {
                async search(query, options = {}) {
                    const q = query.trim().toLowerCase()
                    const hits = []
                    for await (const rooted of walk(store, '/')) {
                        const path = normalizePath(rooted)
                        // The share's own records (`.vault/`) and hidden files are no one's notes.
                        if (isHidden(path)) continue
                        const at = path.toLowerCase().indexOf(q)
                        if (q && at < 0) continue
                        hits.push({ path, score: q ? 1 / (1 + at) + (path.toLowerCase().endsWith(q) ? 1 : 0) : 0, match: 'path' as const })
                    }
                    return hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, options.limit ?? 50)
                },
            }
            return { files, search }
        }

        // ── A joiner's comments: an index over the share's store ──────────
        // The vault's own index is what reads comments, so a share's store
        // gets one of its own (`watch: false`: it is read again when the
        // share's log takes a file, which is how anything lands there). Its
        // state directory is apart from the share's own `.vault/` records
        // (it keeps the joiner's reactions, which no share replicates: a
        // hidden path).
        let joinedComments: { share: Share; identity: string | null; vault: Vault; index: CommentIndex; off: () => void; settled: () => Promise<void> } | null = null
        let lastIdentity: string | null = null
        const closeJoinedComments = () => {
            joinedComments?.off()
            joinedComments?.vault.close()
            joinedComments = null
        }
        storage.heldComments = (identity) => {
            lastIdentity = identity
            const state = storage.state
            const persistence = persistenceOf(editor)
            if (!state || !persistence || persistence.options.fs !== state.share.store) return null
            if (joinedComments && (joinedComments.share !== state.share || joinedComments.identity !== identity)) closeJoinedComments()
            if (!joinedComments) {
                const share = state.share
                // A comment's reactions (a ✅ included) are a file in its
                // folder, written through the share's log (which admits it
                // as a comment file, and refuses a reader's), so they cross
                // the share as comments do (m5-share-coverage.md).
                const vault = new Vault(share.store, {
                    watch: false,
                    dir: '.vault/joined',
                    // (An author named otherwise than a reactions identity, `[A-Za-z0-9_.-]+`, reacts read-only.)
                    identity: identity && /^[A-Za-z0-9_.-]+$/.test(identity) && covers(share.role, 'comment') ? identity : null,
                    // Named by this device's key: the share admits a reactions
                    // file only from the key in its name.
                    reactionKey: share.device.id,
                    reactionWriter: async (path, text) => {
                        const result = await share.log.put(path, (await share.log.head(path))?.id ?? null, text)
                        if (result.ok === false) throw new Error(`${path} changed meanwhile`)
                    },
                })
                // A burst of versions (a sync's exchange) is one read, and
                // the index is asked only between rebuilds: a rebuild clears
                // it first, and a reading in between found no comments, so
                // the thread open (a reply just posted on the joiner's side)
                // was closed for want of its comment.
                let queued = false
                let rebuilt: Promise<void> = vault.ready
                const off = share.log.subscribe((path) => {
                    if (isHidden(normalizePath(path)) || queued) return
                    queued = true
                    rebuilt = rebuilt.then(async () => {
                        queued = false
                        await vault.rebuild()
                        // What links resolve to may have changed (a file the
                        // owner covered arriving): embeds read again.
                        ;(editor.storage as unknown as { wikilink?: { refreshResolutions?: () => void } }).wikilink?.refreshResolutions?.()
                    })
                })
                const settled = async () => {
                    for (let seen: Promise<void> | null = null; seen !== rebuilt; ) {
                        seen = rebuilt
                        await seen.catch(() => {})
                    }
                }
                const index: CommentIndex = {
                    about: async (note) => (await settled(), vault.comments.about(note)),
                    in: async (doc) => (await settled(), vault.comments.in(doc)),
                    update: (ref, next) => vault.comments.update(ref, next),
                    subscribe: (listener) => vault.subscribe(listener),
                }
                joinedComments = { share, identity, vault, index, off, settled }
            }
            return { index: joinedComments.index, reactions: joinedComments.vault.reactions }
        }
        storage.heldLinks = () => {
            if (!storage.heldComments(lastIdentity) || !joinedComments) return null
            const joined = joinedComments
            return {
                resolve: async (target, from, syntax) => {
                    await joined.settled()
                    return joined.vault.links.resolve(target, from, syntax)
                },
            }
        }
        storage.mayComment = () => {
            const share = storage.state?.share
            if (!share || persistenceOf(editor)?.options.fs !== share.store) return true
            return covers(share.role, 'comment')
        }

        // Peers by identity: a connection a joiner opened only to ask for the
        // metadata stays among the sessions where the platform sends no
        // `close` for a `MessagePort` (Chromium), so sessions overcount.
        storage.peers = () => peersOn(storage.state)

        storage.noteShare = (entry, scope) => {
            const mine = [...open.values()].filter((each) => each.state.share.metadata.entry === entry && each.state.share.metadata.scope === scope && !!each.state.share.secretFor('admin'))
            return mine.length ? mine.reduce((a, b) => (b.order > a.order ? b : a)).state : null
        }

        storage.make = async ({ scope, rights }) => {
            const persistence = persistenceOf(editor)
            const entry = persistence?.options.filepath
            if (!entry) throw new Error('No note is open to share')
            // The note's share, open here, of this scope, makes the link: a
            // note shared twice is one share (another share each time would
            // split the note's holders, and its live session could be on
            // one of them only). A link of other rights is a link of it.
            const reused = storage.noteShare(entry, scope)
            if (reused) {
                const link = await shareLink(reused.share, { rights, peers: host.transport ? [host.transport.address] : [], open: entry })
                reused.link = link
                const key = open.get(reused.share.id)?.key
                if (key) host.remember?.({ store: key, link })
                storage.notify()
                return link
            }
            // What was typed reaches the vault (and so the share) first.
            await persistence?.save()
            const key = `new-${random()}`
            const store = await host.store(key)
            const share = await createShare(host.vault, { entry, scope, store, device: host.device, ...(host.keys ? { keys: host.keys } : {}) })
            const link = await shareLink(share, { rights, peers: host.transport ? [host.transport.address] : [], open: entry })
            start(share, link, [], key)
            host.remember?.({ store: key, link })
            return link
        }

        storage.reopen = async (key, link) => {
            const store = await host.store(key)
            const share = await openOwnShare(host.vault, store, host.device, host.keys ? { keys: host.keys } : {})
            share.following = followShare(host.vault, share)
            // The holders it had: synced with again at once (they reach this
            // replica by its key; it no longer knows their addresses).
            const holders = [...new Set(share.auth.all().filter((record): record is GrantRecord => record.kind === 'grant' && record.subject !== host.device.id).map((record) => record.subject))]
            start(share, link, holders, key)
            return share
        }

        storage.open = async (link) => {
            ;(storage as { opening?: number }).opening = ((storage as { opening?: number }).opening ?? 0) + 1
            try {
                return await openLink(link)
            } finally {
                ;(storage as { opening?: number }).opening! -= 1
            }
        }
        const openLink = async (link: string) => {
            const parsed = parseShareLink(link)
            if (!parsed) throw new Error('Not a share link')
            if (!host.transport) throw new Error('No transport to reach the share’s peers')
            const store = await host.store(parsed.share)
            const share = await joinShare(parsed, { store, device: host.device, transport: host.transport })
            const state = start(share, link, parsed.peers, parsed.share)
            // Kept by the host as the sharer's is, so a reload joins again
            // (its store kept the share's files; the link holds the grant).
            host.remember?.({ store: parsed.share, link, joined: true })
            const path = (parsed.open ?? share.metadata.entry).split('#')[0]
            // The note arrives with the first exchange.
            const deadline = Date.now() + (host.joinTimeout ?? 10_000)
            while (!(await share.log.head(path)) && Date.now() < deadline) {
                await state.replication?.idle()
                await new Promise((resolve) => setTimeout(resolve, 50))
            }
            if (host.open) {
                await host.open(share, path)
            } else {
                const persistence = persistenceOf(editor)
                if (persistence) {
                    await persistence.flushPendingSave()
                    // The person's own files, kept for the vault commands and
                    // for leaving (a second join keeps the first's: the vault
                    // is still the one before any share).
                    joined ??= { fs: persistence.options.fs, versions: persistence.options.versions, path: persistence.options.filepath }
                    // A note the share does not hold is not opened from its
                    // store (a wikilink, the title bar's search, a link):
                    // opened, it was an empty, editable note of that name,
                    // with nothing saying it is not shared
                    // (final2-first-click-wikilink-ungranted). Only the
                    // editor's own settings files are exempt: every other
                    // hidden path (`.hidden/plan`, `.settings/evil`) is a note
                    // like any other, and letting `isHidden` or the whole
                    // settings folder through opened an empty one (the round-3
                    // critique, critic3-joiner-wikilink-spellings).
                    // "Own" means the files the scopes name (and the schema
                    // beside them), not the whole settings folder: a made-up
                    // name under `.settings/` is a note like any other
                    // (the critic's `[[.settings/evil]]`).
                    const ownSettingsFile = (clean: string) => {
                        const st = (editor.storage as unknown as { settings?: { file?: (scope: string) => string | null; scopes?: () => string[]; config?: { root?: string } | null } }).settings
                        if (!st?.file || !st.scopes) return false
                        const root = (st.config?.root ?? '.settings').replace(/^\/+/, '')
                        if (clean === `${root}/schema.json`) return true
                        return st.scopes().some((scope) => {
                            const file = st.file!(scope)
                            return !!file && normalizePath(file) === clean
                        })
                    }
                    persistence.refuseOpen = async (target) => {
                        const state = storage.state
                        if (!state || persistenceOf(editor)?.options.fs !== state.share.store) return null
                        const clean = normalizePath(target)
                        // What the share took, or a note made in it ("Create
                        // new file" on a contributor's share, through its log).
                        if (inShare(state.share, clean) || ownSettingsFile(clean)) return null
                        const head = await state.share.log.head(clean).catch(() => null)
                        return head && !head.deleted ? null : `${clean} is not shared with you`
                    }
                    persistence.options.fs = share.store
                    persistence.options.versions = share.log
                    await persistence.loadFile(path)
                }
            }
            storage.notify()
            return share
        }
    },

    onDestroy() {
        ;(this.storage as ShareStorage).close()
    },
})
