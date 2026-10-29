import { Extension, type Editor } from '@tiptap/core'
import type { EditorView } from '@tiptap/pm/view'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Replication, Transport, VfsInterface } from '@joinezco/storage'
import {
    covers,
    createShare,
    joinShare,
    parseShareLink,
    replicateShare,
    shareLink,
    type DeviceKey,
    type KeyStore,
    type Rights,
    type Share,
    type ShareScope,
    type Vault,
} from '@joinezco/vault'
import { persistenceOf } from '../extensions/filesystem'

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
}

/** The share open in this editor, and how it is doing. */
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

export interface ShareStorage {
    options: ShareHostOptions | null
    state: ShareState | null
    /** Make a share of the open note, start replicating it, and return its link. */
    make(choice: { scope: ShareScope; rights: Rights }): Promise<string>
    /** Join the share a link names and open its note. */
    open(link: string): Promise<Share>
    /** Stop replicating (the share's store stays). */
    close(): void
    /** Whether this editor may write the files it has open: false while
     *  they are a share's (the share open here, or the last one, as an
     *  editor's last save comes after its share has stopped) held under a
     *  grant below `contribute`. Opening reads only then: a fence creates no
     *  missing file, a note is given no id, no stand-in is written. */
    mayWrite(): boolean
    /** Peers connected now. */
    peers(): number
    subscribe(listener: () => void): () => void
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
            make: async () => {
                throw new Error('share: not ready')
            },
            open: async () => {
                throw new Error('share: not ready')
            },
            close: () => {},
            mayWrite: () => true,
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
        let unsubscribe: (() => void) | null = null
        let ticker: ReturnType<typeof setInterval> | null = null

        const start = (share: Share, link: string | null, peers: string[] = []) => {
            storage.close()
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
            storage.state = state
            // A file the share's log takes (a peer's edit) reaches the open
            // note as the vault's follow does: the editor reads it again,
            // unless the note is live (the CRDT carries it then).
            unsubscribe = share.log.subscribe((path) => {
                const persistence = persistenceOf(editor)
                if (persistence?.options.fs === share.store && persistence.options.filepath === path) void persistence.refresh()
                storage.notify()
            })
            // "a minute ago" moves on (quietly: every 15 s); a peer newly
            // connected is synced with (an exchange this side starts, so it
            // is heard here).
            let known = 0
            let ticks = 0
            ticker = setInterval(() => {
                const peers = storage.peers()
                const moved = peers !== known
                if (peers > known) void state.replication?.syncAll()
                known = peers
                if (moved || ++ticks % 15 === 0) storage.notify()
            }, 1000)
            storage.notify()
        }

        storage.close = () => {
            unsubscribe?.()
            unsubscribe = null
            if (ticker) clearInterval(ticker)
            ticker = null
            storage.state?.replication?.close()
            storage.state = null
            storage.notify()
        }

        let lastShare: Share | null = null
        storage.mayWrite = () => {
            const share = (lastShare = storage.state?.share ?? lastShare)
            if (!share || covers(share.role, 'contribute')) return true
            return persistenceOf(editor)?.options.fs !== share.store
        }

        // Peers by identity: a connection a joiner opened only to ask for the
        // metadata stays among the sessions where the platform sends no
        // `close` for a `MessagePort` (Chromium), so sessions overcount.
        storage.peers = () => new Set([...(storage.state?.replication?.sessions ?? [])].map((session) => session.remote).filter(Boolean)).size

        storage.make = async ({ scope, rights }) => {
            const persistence = persistenceOf(editor)
            const entry = persistence?.options.filepath
            if (!entry) throw new Error('No note is open to share')
            // The share open here, of this note and scope, makes the link:
            // another share each time would split the note's holders.
            const open = storage.state?.share
            if (open && open.metadata.entry === entry && open.metadata.scope === scope && open.secretFor('admin')) {
                const link = await shareLink(open, { rights, peers: host.transport ? [host.transport.address] : [], open: entry })
                storage.state!.link = link
                storage.notify()
                return link
            }
            // What was typed reaches the vault (and so the share) first.
            await persistence?.save()
            const store = await host.store(`new-${random()}`)
            const share = await createShare(host.vault, { entry, scope, store, device: host.device, ...(host.keys ? { keys: host.keys } : {}) })
            const link = await shareLink(share, { rights, peers: host.transport ? [host.transport.address] : [], open: entry })
            start(share, link)
            return link
        }

        storage.open = async (link) => {
            const parsed = parseShareLink(link)
            if (!parsed) throw new Error('Not a share link')
            if (!host.transport) throw new Error('No transport to reach the share’s peers')
            const store = await host.store(parsed.share)
            const share = await joinShare(parsed, { store, device: host.device, transport: host.transport })
            start(share, link, parsed.peers)
            const path = (parsed.open ?? share.metadata.entry).split('#')[0]
            // The note arrives with the first exchange.
            const deadline = Date.now() + 10_000
            while (!(await share.log.head(path)) && Date.now() < deadline) {
                await storage.state?.replication?.idle()
                await new Promise((resolve) => setTimeout(resolve, 50))
            }
            if (host.open) {
                await host.open(share, path)
            } else {
                const persistence = persistenceOf(editor)
                if (persistence) {
                    await persistence.flushPendingSave()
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
