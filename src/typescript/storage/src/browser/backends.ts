// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Which browser store holds a vault, and moving a vault from one to the
 * other when that changes.
 *
 * The rule (`defaultBackend`): IndexedDB in Firefox, the OPFS everywhere
 * else. Firefox's OPFS makes about 21 fsyncs per file opened, written or
 * deleted (Mozilla bugs 2072928, 2072923): on an encrypted disk a file costs
 * ~120 ms there, against ~0.1 ms for an IndexedDB transaction, and a vault
 * is many small files. Chromium's and WebKit's OPFS cost about a millisecond
 * a file and are the store the rest of this package was built on, so they
 * keep it. Where the preferred store is missing, the other; where both are,
 * memory.
 *
 * Nothing moves a vault from one store to the other: a vault is in the
 * store it was opened in, and the other store's copy, if any, is left as
 * it is (the maintainer: there are no users to migrate). Switching stores
 * is a recipe on the vault's archive (`archive.ts`): export, clear, switch,
 * reload, import (the README's "Switching stores").
 */
import type { VfsInterface } from '../vfs.js'
import { memoryVfs } from '../memory.js'
import { hasOpfs, isSwapFile, opfsBucket, opfsVfs } from './opfs.js'
import { hasIndexedDb, idbName, idbVfs, openIdbVault } from './idb.js'

/** What a host or reader asks for: a store, or the engine's default. */
export type BackendChoice = 'auto' | 'opfs' | 'indexeddb'
/** Where a vault is kept. */
export type Backend = 'opfs' | 'indexeddb' | 'memory'

export const BACKEND_CHOICES: readonly BackendChoice[] = ['auto', 'opfs', 'indexeddb']

/** Whether the engine is Gecko (Firefox, and browsers built on it: Zen,
 *  LibreWolf). Its user agent names `Gecko/<date>`; every other engine's
 *  says `like Gecko`. */
export function isGecko(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
    return /\bGecko\/\d/.test(userAgent) && !/like Gecko/i.test(userAgent)
}

/** The engine's store: IndexedDB in Firefox, the OPFS elsewhere (the rule
 *  above), the other where the one preferred is missing. */
export function defaultBackend(): Backend {
    const opfs = hasOpfs()
    const idb = hasIndexedDb()
    if (isGecko()) return idb ? 'indexeddb' : opfs ? 'opfs' : 'memory'
    return opfs ? 'opfs' : idb ? 'indexeddb' : 'memory'
}

/** `choice` as a store this context has: `auto` (or nothing) is the
 *  engine's default; a store asked for and missing gives the default. */
export function resolveBackend(choice?: BackendChoice | null): Backend {
    if (choice === 'opfs' && hasOpfs()) return 'opfs'
    if (choice === 'indexeddb' && hasIndexedDb()) return 'indexeddb'
    return defaultBackend()
}

export function isBackendChoice(value: unknown): value is BackendChoice {
    return typeof value === 'string' && (BACKEND_CHOICES as readonly string[]).includes(value)
}

/** The vault `name` in `backend`, on this thread (the store worker's,
 *  for `browserVfs`). */
export async function openVault(name: string, backend: Backend): Promise<VfsInterface> {
    if (backend === 'memory') return memoryVfs()
    if (backend === 'indexeddb') return idbVfs(await openIdbVault(name))
    return opfsVfs(await opfsBucket(name))
}

/**
 * How many files the vault `name` holds in `backend`, outside the
 * settings folder (`.settings/`, which an editor writes as it opens), and
 * without creating anything to ask: 0 for a vault that store never held.
 * For a host to say, at open, that the other store holds a vault of the
 * same name (a store switched without bringing the vault along).
 */
export async function vaultFileCount(name: string, backend: 'opfs' | 'indexeddb'): Promise<number> {
    const counted = (path: string) => path !== '.settings' && !path.startsWith('.settings/')
    if (backend === 'opfs') {
        if (!hasOpfs()) return 0
        const root = await navigator.storage.getDirectory().catch(() => null)
        const dir = root ? await root.getDirectoryHandle(name).catch(() => null) : null
        if (!dir) return 0
        let n = 0
        const visit = async (handle: FileSystemDirectoryHandle, at: string): Promise<void> => {
            for await (const [entry, child] of (handle as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
                const path = at ? `${at}/${entry}` : entry
                if (!counted(path) || isSwapFile(entry)) continue
                if (child.kind === 'directory') await visit(child as FileSystemDirectoryHandle, path)
                else n++
            }
        }
        await visit(dir, '')
        return n
    }
    if (!hasIndexedDb()) return 0
    if (typeof indexedDB.databases === 'function' && !(await indexedDB.databases()).some((db) => db.name === idbName(name))) return 0
    const db = await openIdbVault(name)
    try {
        return await new Promise<number>((resolve, reject) => {
            // Keys only, through the `[parent, kind]` index: no file's bytes read.
            const request = db.transaction('entries', 'readonly').objectStore('entries').index('children').openKeyCursor()
            let n = 0
            request.onsuccess = () => {
                const cursor = request.result
                if (!cursor) return resolve(n)
                if ((cursor.key as [string, number])[1] === 1 && counted(cursor.primaryKey as string)) n++
                cursor.continue()
            }
            request.onerror = () => reject(request.error)
        })
    } finally {
        db.close()
    }
}
