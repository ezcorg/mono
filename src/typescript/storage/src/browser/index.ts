// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Storage in a browser: vaults in the Origin Private File System or in
 * IndexedDB, kept off the main thread and shared by every page and worker
 * of an origin.
 *
 *     const fs = await browserVfs('notes')                  // a BrowserVfs
 *     const demo = await browserVfs('demo', { snapshot: '/snapshot.bin' })
 *     const vault = await Vault.open(fs)
 *
 * Page → shared worker (the broker, one per origin) → a dedicated worker
 * holding the files (the store, lent by a page; the only place synchronous
 * OPFS access exists). Where there is no shared worker the page talks to a
 * store of its own. Which browser store keeps a vault is `backend`'s
 * (IndexedDB in Firefox, the OPFS elsewhere: `./backends.ts`); where there
 * is neither, the vaults are in memory.
 */
import { peer, remoteVfs, type Peer, type RemoteVfs } from '../remote.js'
import { isBackendChoice, resolveBackend, type Backend, type BackendChoice } from './backends.js'
import type { RestoreProgress } from '../snapshot.js'

export { opfsVfs, opfsBucket, removeOpfsBucket, hasOpfs } from './opfs.js'
export { idbVfs, openIdbVault, removeIdbVault, hasIndexedDb } from './idb.js'
export { BACKEND_CHOICES, defaultBackend, isBackendChoice, isGecko, openVault, resolveBackend, vaultFileCount, type Backend, type BackendChoice } from './backends.js'

export interface BrowserVfsOptions {
    /**
     * Files to put in the vault as it opens: a snapshot (`takeSnapshot`) or
     * the URL of one, fetched by the worker. Files at the same paths are
     * replaced; others are left alone. The snapshot restored last time,
     * unchanged since (the server's ETag or Last-Modified, else the bytes),
     * is neither fetched again nor written again: edits made to its files
     * meanwhile stay until the snapshot itself changes.
     */
    snapshot?: Uint8Array | string | URL
    /**
     * The browser store to keep the vault in: `indexeddb`, `opfs`, or
     * `auto` (the engine's: IndexedDB in Firefox, the OPFS elsewhere).
     * Unset: the choice kept in this origin's localStorage
     * (`setBackendPreference`), else `auto`. The same name in each store
     * is a vault of its own: nothing is moved from the other store (the
     * README's "Switching stores").
     */
    backend?: BackendChoice
    /**
     * Told how far the snapshot's restore has come (`RestoreProgress`:
     * files and bytes written of the whole), from the worker that writes
     * them: once before the first write, after each batch, the last with
     * every file done. Nothing is said when the snapshot is the one already
     * restored (nothing is written then), so a host can show a loading
     * state only while there is one.
     */
    onProgress?: (progress: RestoreProgress) => void
}

/** A vault of this origin, and the store it is in. */
export interface BrowserVfs extends RemoteVfs {
    readonly backend: Backend
}

/** Where a reader's choice of store is kept for the next open: the store
 *  is chosen before the vault (and the settings in it) can be read. */
const PREFERENCE = 'ezco-storage:backend'

/** The store chosen for this origin's vaults (`setBackendPreference`), or
 *  null for none (the engine's default). */
export function backendPreference(): BackendChoice | null {
    try {
        const value = globalThis.localStorage?.getItem(PREFERENCE)
        return isBackendChoice(value) ? value : null
    } catch {
        return null
    }
}

/**
 * Keep `choice` as the store this origin's vaults open in from the next
 * open on (null forgets it). A host that offers the choice as a setting
 * (the editor's `storage.backend`, which lives in the vault) writes it
 * through to here when it changes.
 */
export function setBackendPreference(choice: BackendChoice | null): void {
    try {
        if (!choice || choice === 'auto') globalThis.localStorage?.removeItem(PREFERENCE)
        else globalThis.localStorage?.setItem(PREFERENCE, choice)
    } catch {
        // No localStorage (a worker, storage refused): the default stands.
    }
}

/**
 * The vault `name` of this origin: its own OPFS folder, reached through the
 * origin's shared worker, so every tab and worker (a language server given
 * `connect()`) reads and writes the same files and each one's `watch`
 * hears the others' writes.
 */
export async function browserVfs(name: string, options: BrowserVfsOptions = {}): Promise<BrowserVfs> {
    const { snapshot } = options
    const source = typeof snapshot === 'string' || snapshot instanceof URL ? new URL(snapshot, location.href).href : snapshot
    const asked = resolveBackend(options.backend ?? backendPreference())
    // The restore runs in a worker (the store, or the broker for a vault in
    // memory): its progress comes back on a port of its own, handed along
    // with the mount, rather than as calls back into this page.
    const reports = options.onProgress && source ? new MessageChannel() : null
    let last: RestoreProgress | null = null
    if (reports) {
        const onProgress = options.onProgress!
        reports.port1.onmessage = (event: MessageEvent<RestoreProgress>) => {
            last = event.data
            onProgress(event.data)
        }
    }
    try {
        const { port, backend } = await (await broker()).call<{ port: MessagePort; backend: Backend }>('mount', name, source, asked, ...(reports ? [reports.port2] : []))
        // The mount's answer ends the restore. Reports come on a channel of
        // their own (the store posts on this port directly, the answer
        // comes through the broker), whose order against the answer is not
        // guaranteed: the last ones may still be on their way. They are
        // dropped (below), so none lands after the vault is open, and the
        // whole is said here instead when the last heard fell short of it.
        const heard = last as RestoreProgress | null
        if (heard && heard.done < heard.total) options.onProgress!({ done: heard.total, total: heard.total, bytes: heard.totalBytes, totalBytes: heard.totalBytes })
        return Object.assign(remoteVfs(port), { backend })
    } finally {
        reports?.port1.close()
    }
}

let brokerPeer: Promise<Peer> | null = null
let storePeer: Peer | null = null

/** This page's way to the vaults: the origin's broker, or where there are
 *  no shared workers, a store of its own. */
function broker(): Promise<Peer> {
    brokerPeer ??= (async () => {
        if (typeof SharedWorker === 'undefined') return ownStore()
        const worker = new SharedWorker(new URL('./shared.worker.js', import.meta.url), {
            type: 'module',
            name: 'ezco-storage',
        })
        const control = peer(worker.port, {
            // The broker asks for a store when it has none (the first page
            // to open a vault, or when the page lending one closes).
            host: () => ownStore().call<MessagePort>('connect'),
        })
        await control.call('hello', await holdPageLock())
        return control
    })()
    return brokerPeer
}

function ownStore(): Peer {
    storePeer ??= peer(new Worker(new URL('./store.worker.js', import.meta.url), { type: 'module', name: 'ezco-storage-store' }))
    return storePeer
}

/** Take a lock this page holds until it closes, for the broker to learn
 *  when it has; null where there are no Web Locks. */
async function holdPageLock(): Promise<string | null> {
    if (typeof navigator === 'undefined' || typeof navigator.locks?.request !== 'function') return null
    const name = `ezco-storage:page:${crypto.randomUUID()}`
    await new Promise<void>((held) => {
        void navigator.locks.request(name, () => {
            held()
            return new Promise<never>(() => {})
        })
    })
    return name
}
