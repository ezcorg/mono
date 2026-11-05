// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A vault in IndexedDB: the browser store Firefox makes cheap.
 *
 * Why it exists: Firefox's OPFS commits its metadata database with about
 * 21 fsyncs per file created, opened, closed or deleted (Mozilla bugs
 * 2072928 and 2072923), so on an ordinary encrypted disk each file costs
 * tens to hundreds of milliseconds, and a vault is many small files (notes,
 * version-log entries, comments, settings). An IndexedDB transaction in
 * Firefox costs about a tenth of a millisecond, and a thousand writes in
 * one transaction about as much as one (`bench/vfs-bench.mjs`). Chromium's
 * OPFS has no such cost, so the browser chooser (`./index.ts`) picks this
 * backend in Firefox only.
 *
 * The layout: one database per vault (`ezco-storage:<name>`), one object
 * store of entries keyed by the normalized vault path, each a file (its
 * bytes as they are) or a folder; an index on `[parent, kind]` answers a
 * folder's listing without reading any file's bytes. The vault root is
 * implicit.
 *
 * Semantics kept from the OPFS backend: a write replaces the file whole (a
 * transaction lands all or nothing), the modification time moves on every
 * write, `watch` reports what this instance changed (the store worker is
 * the one owner of a vault for its origin: `browserVfs`). IndexedDB orders
 * read-write transactions on a store by when they began, so no operation
 * on a path interleaves with another's, which is what the OPFS backend's
 * per-path `Locks` gave. A batch (`batch`) is one transaction.
 *
 * Inside a transaction only IndexedDB requests are awaited: a transaction
 * commits itself once no request is pending at the end of a task, and the
 * promise continuations below run as microtasks of the request's success
 * event, while it is still active.
 */
import { FileType, type FileStat, type VfsInterface, type VfsWrite, type WatchEvent } from '../vfs.js'
import { normalizePath } from '../path.js'

/** Whether this context has IndexedDB. */
export function hasIndexedDb(): boolean {
    return typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function'
}

/** The database a vault named `name` lives in. */
export const idbName = (name: string) => `ezco-storage:${name}`

const ENTRIES = 'entries'
const CHILDREN = 'children'

interface Entry {
    path: string
    parent: string
    kind: typeof FileType.File | typeof FileType.Directory
    /** A file's bytes; none for a folder. */
    data?: Uint8Array
    mtime: number
    ctime: number
}

/** Open (creating if missing) the database of the vault `name`. */
export function openIdbVault(name: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(idbName(name), 1)
        request.onupgradeneeded = () => {
            const db = request.result
            const entries = db.createObjectStore(ENTRIES, { keyPath: 'path' })
            entries.createIndex(CHILDREN, ['parent', 'kind'])
        }
        request.onsuccess = () => {
            const db = request.result
            // Another context deleting the database (`removeIdbVault`)
            // must not wait on this connection forever.
            db.onversionchange = () => db.close()
            resolve(db)
        }
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error(`IndexedDB: the database of ${name} is held open at an older version elsewhere`))
    })
}

/** Delete the database of the vault `name`, and everything in it. */
export function removeIdbVault(name: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(idbName(name))
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
        // Connections elsewhere close on `versionchange` (above); the delete
        // goes ahead when they have.
        request.onblocked = () => {}
    })
}

// ==============================================================================
// The filesystem
// ==============================================================================

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * What a transaction sees of the entries: reads go to the store once and
 * are remembered, writes go to the store and to the memory, so a batch of
 * a thousand files under one folder asks for that folder once.
 */
class View {
    private readonly known = new Map<string, Entry | null>()
    readonly events: WatchEvent[] = []

    constructor(readonly store: IDBObjectStore) {}

    async get(path: string): Promise<Entry | null> {
        if (!path) return ROOT
        if (this.known.has(path)) return this.known.get(path)!
        const found = ((await request(this.store.get(path))) as Entry | undefined) ?? null
        this.known.set(path, found)
        return found
    }

    put(entry: Entry): void {
        this.known.set(entry.path, entry)
        this.store.put(entry)
    }

    delete(path: string): void {
        this.known.set(path, null)
        this.store.delete(path)
    }

    /** Every entry under the folder `path` (not the folder itself). */
    async under(path: string): Promise<Entry[]> {
        // Keys under `a/b/` are those from `a/b/` up to, not including,
        // `a/b0` ('0' follows '/').
        const range = IDBKeyRange.bound(`${path}/`, `${path}0`, false, true)
        const entries = (await request(this.store.getAll(range))) as Entry[]
        for (const entry of entries) {
            // What this batch already changed under the folder wins.
            if (!this.known.has(entry.path)) this.known.set(entry.path, entry)
        }
        const seen = new Set(entries.map((e) => e.path))
        const out = entries.map((e) => this.known.get(e.path)).filter((e): e is Entry => !!e)
        for (const [known, entry] of this.known) {
            if (entry && !seen.has(known) && known.startsWith(`${path}/`)) out.push(entry)
        }
        return out
    }

    emit(eventType: WatchEvent['eventType'], filename: string): void {
        this.events.push({ eventType, filename })
    }
}

/** The vault root: a folder that is always there and never stored. */
const ROOT: Entry = { path: '', parent: '', kind: FileType.Directory, mtime: 0, ctime: 0 }

/** The vault in `db`, an open vault database (`openIdbVault`). */
export function idbVfs(db: IDBDatabase): VfsInterface & { batch(writes: VfsWrite[]): Promise<void> } {
    const watchers = new Set<(event: WatchEvent) => void>()
    // A clock that always moves forward, so two writes in one millisecond
    // still read as two modifications to anything comparing times.
    let last = 0
    const now = () => (last = Math.max(Date.now(), last + 1))

    /**
     * Run `fn` in one transaction over the entries and resolve once it has
     * committed, then tell the watchers what it changed. An error `fn`
     * throws aborts the transaction: nothing it wrote lands.
     */
    const transact = async <T>(mode: IDBTransactionMode, fn: (view: View) => Promise<T>): Promise<T> => {
        const tx = db.transaction(ENTRIES, mode)
        const done = completion(tx)
        const view = new View(tx.objectStore(ENTRIES))
        let result: T
        try {
            result = await fn(view)
        } catch (error) {
            try {
                tx.abort()
            } catch {
                // Already finished or aborted (a failed request aborts it).
            }
            await done.catch(() => {})
            throw error
        }
        await done
        for (const event of view.events) for (const watcher of watchers) watcher(event)
        return result
    }

    // ── The operations, each on a transaction's view ─────────────────────────

    /** The folder `path`, which must exist and be one. */
    const folder = async (view: View, path: string, shown = path): Promise<Entry> => {
        const entry = await view.get(path)
        if (!entry) throw enoent(shown)
        if (entry.kind !== FileType.Directory) throw enotdir(shown)
        return entry
    }

    const write = async (view: View, path: string, data: Uint8Array): Promise<void> => {
        const clean = normalizePath(path)
        if (!clean) throw eisdir(path)
        const parent = parentOf(clean)
        await folder(view, parent, path)
        const existing = await view.get(clean)
        if (existing?.kind === FileType.Directory) throw eisdir(path)
        const t = now()
        view.put({ path: clean, parent, kind: FileType.File, data: own(data), mtime: t, ctime: existing?.ctime ?? t })
        view.emit(existing ? 'change' : 'rename', clean)
    }

    const mkdir = async (view: View, path: string, recursive: boolean): Promise<void> => {
        const clean = normalizePath(path)
        if (!clean) return
        const existing = await view.get(clean)
        if (existing) {
            if (existing.kind === FileType.Directory && recursive) return
            throw eexist(path)
        }
        const parent = parentOf(clean)
        if (recursive) await mkdirAbove(view, parent, path)
        else await folder(view, parent, path)
        const t = now()
        view.put({ path: clean, parent, kind: FileType.Directory, mtime: t, ctime: t })
        view.emit('rename', clean)
    }

    /** Every folder from the root down to `path`, made where missing. */
    const mkdirAbove = async (view: View, path: string, shown: string): Promise<void> => {
        if (!path) return
        const existing = await view.get(path)
        if (existing?.kind === FileType.Directory) return
        if (existing) throw enotdir(shown)
        await mkdirAbove(view, parentOf(path), shown)
        const t = now()
        view.put({ path, parent: parentOf(path), kind: FileType.Directory, mtime: t, ctime: t })
    }

    const unlink = async (view: View, path: string): Promise<void> => {
        const clean = normalizePath(path)
        const existing = clean ? await view.get(clean) : ROOT
        if (!existing) throw enoent(path)
        if (existing.kind === FileType.Directory) throw eisdir(path)
        view.delete(clean)
        view.emit('rename', clean)
    }

    const rmdir = async (view: View, path: string): Promise<void> => {
        const clean = normalizePath(path)
        if (!clean) throw Object.assign(new Error('EBUSY: the vault root'), { code: 'EBUSY' })
        await folder(view, clean, path)
        // Requests in a transaction run in order, so the count sees the
        // deletes this batch made before it (a vault cleared in one batch).
        const index = view.store.index(CHILDREN)
        const [dirs, files] = await Promise.all([
            request(index.count(IDBKeyRange.only([clean, FileType.Directory]))),
            request(index.count(IDBKeyRange.only([clean, FileType.File]))),
        ])
        if (dirs + files) throw Object.assign(new Error(`ENOTEMPTY: '${path}'`), { code: 'ENOTEMPTY' })
        view.delete(clean)
        view.emit('rename', clean)
    }

    const rename = async (view: View, oldPath: string, newPath: string): Promise<void> => {
        const from = normalizePath(oldPath)
        const to = normalizePath(newPath)
        if (!from || !to) throw eisdir(from ? newPath : oldPath)
        if (from === to) return
        const source = await view.get(from)
        if (!source) throw enoent(oldPath)
        if (to.startsWith(`${from}/`)) throw Object.assign(new Error(`EINVAL: cannot move '${oldPath}' into itself`), { code: 'EINVAL' })
        await folder(view, parentOf(to), newPath)
        const existing = await view.get(to)
        if (source.kind === FileType.File) {
            if (existing?.kind === FileType.Directory) throw eisdir(newPath)
            view.delete(from)
            view.put({ ...source, path: to, parent: parentOf(to) })
        } else {
            if (existing) throw eexist(newPath)
            const inside = await view.under(from)
            view.delete(from)
            for (const entry of inside) view.delete(entry.path)
            view.put({ ...source, path: to, parent: parentOf(to) })
            for (const entry of inside) {
                const moved = to + entry.path.slice(from.length)
                view.put({ ...entry, path: moved, parent: parentOf(moved) })
            }
        }
        view.emit('rename', from)
        view.emit('rename', to)
    }

    const read = (path: string): Promise<Uint8Array> =>
        transact('readonly', async (view) => {
            const clean = normalizePath(path)
            const entry = clean ? await view.get(clean) : ROOT
            if (!entry) throw enoent(path)
            if (entry.kind === FileType.Directory) throw eisdir(path)
            return entry.data ?? new Uint8Array()
        })

    const vfs = {
        async readFile(path: string) {
            return decoder.decode(await read(path))
        },
        readBytes: read,
        writeFile: (path: string, data: string) => transact('readwrite', (view) => write(view, path, encoder.encode(data))),
        writeBytes: (path: string, data: Uint8Array) => transact('readwrite', (view) => write(view, path, data)),
        mkdir: (path: string, options: { recursive: boolean }) => transact('readwrite', (view) => mkdir(view, path, options.recursive)),
        unlink: (path: string) => transact('readwrite', (view) => unlink(view, path)),
        rmdir: (path: string) => transact('readwrite', (view) => rmdir(view, path)),
        rename: (oldPath: string, newPath: string) => transact('readwrite', (view) => rename(view, oldPath, newPath)),

        /** Every write in one transaction: all of them land, or none. */
        batch: (writes: VfsWrite[]) =>
            transact('readwrite', async (view) => {
                for (const w of writes) {
                    if (w.op === 'write') await write(view, w.path, typeof w.data === 'string' ? encoder.encode(w.data) : w.data)
                    else if (w.op === 'mkdir') await mkdir(view, w.path, true)
                    else if (w.op === 'unlink') await unlink(view, w.path)
                    else if (w.op === 'rmdir') await rmdir(view, w.path)
                    else throw new Error(`Unknown batch write ${JSON.stringify((w as { op: unknown }).op)}`)
                }
            }),

        readDir: (path: string) =>
            transact('readonly', async (view): Promise<[string, FileType][]> => {
                const clean = normalizePath(path)
                await folder(view, clean, path)
                // Keys only: the index's primary keys are the children's
                // paths, and a folder's listing never reads a file's bytes.
                const index = view.store.index(CHILDREN)
                const [dirs, files] = await Promise.all([
                    request(index.getAllKeys(IDBKeyRange.only([clean, FileType.Directory]))),
                    request(index.getAllKeys(IDBKeyRange.only([clean, FileType.File]))),
                ])
                const cut = clean ? clean.length + 1 : 0
                const out: [string, FileType][] = [
                    ...(dirs as string[]).map((p): [string, FileType] => [p.slice(cut), FileType.Directory]),
                    ...(files as string[]).map((p): [string, FileType] => [p.slice(cut), FileType.File]),
                ]
                return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            }),

        exists: (path: string) =>
            transact('readonly', async (view) => {
                const clean = normalizePath(path)
                if (!clean) return true
                return (await request(view.store.getKey(clean))) !== undefined
            }),

        stat: (path: string) =>
            transact('readonly', async (view): Promise<FileStat | null> => {
                const clean = normalizePath(path)
                // TODO: a stat reads the file's bytes with its record (one
                // store); a large attachment's stat could read a record of
                // its own instead, should one ever be slow.
                const entry = clean ? await view.get(clean) : ROOT
                if (!entry) return null
                if (entry.kind === FileType.Directory) return { name: path, type: FileType.Directory, size: 0, mtime: entry.mtime || null, ctime: entry.ctime || null }
                return { name: path, type: FileType.File, size: entry.data?.byteLength ?? 0, mtime: entry.mtime, ctime: entry.ctime }
            }),

        async *watch(path: string, { signal }: { signal: AbortSignal }): AsyncGenerator<WatchEvent> {
            const scope = normalizePath(path)
            const queue: WatchEvent[] = []
            let wake: (() => void) | null = null
            const watcher = (event: WatchEvent) => {
                const full = event.filename
                if (scope && full !== scope && !full.startsWith(`${scope}/`)) return
                queue.push({ eventType: event.eventType, filename: scope ? full.slice(scope.length + 1) : full })
                wake?.()
            }
            watchers.add(watcher)
            const onAbort = () => wake?.()
            signal.addEventListener('abort', onAbort, { once: true })
            try {
                while (!signal.aborted) {
                    const next = queue.shift()
                    if (next) {
                        yield next
                        continue
                    }
                    await new Promise<void>((resolve) => (wake = resolve))
                    wake = null
                }
            } finally {
                watchers.delete(watcher)
                signal.removeEventListener('abort', onAbort)
            }
        },
    }
    return vfs
}

// ==============================================================================
// Helpers
// ==============================================================================

function parentOf(clean: string): string {
    const i = clean.lastIndexOf('/')
    return i < 0 ? '' : clean.slice(0, i)
}

/**
 * Bytes that are only theirs: IndexedDB stores a typed array's whole
 * buffer, so a file sliced out of a larger buffer (a snapshot's, decoded
 * in place) would store all of it.
 */
function own(data: Uint8Array): Uint8Array {
    return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice()
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
    })
}

function completion(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error ?? new DOMException('The transaction was aborted', 'AbortError'))
        tx.onerror = () => reject(tx.error)
    })
}

// ── Errors, in the shape the other stores throw ──────────────────────────────

function enoent(path: string): Error {
    return Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: 'ENOENT' })
}

function eisdir(path: string): Error {
    return Object.assign(new Error(`EISDIR: '${path}'`), { code: 'EISDIR' })
}

function enotdir(path: string): Error {
    return Object.assign(new Error(`ENOTDIR: '${path}'`), { code: 'ENOTDIR' })
}

function eexist(path: string): Error {
    return Object.assign(new Error(`EEXIST: '${path}'`), { code: 'EEXIST' })
}
