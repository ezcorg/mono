// SPDX-License-Identifier: AGPL-3.0-only
// The benchmark's body, in a dedicated worker (where the store runs and
// where OPFS has synchronous access handles). Given { files, size, cases },
// it runs each case and posts back per-file costs in milliseconds.
//
// The shape is the maintainer's (bug 2072928): many small files, each
// created, written, closed, then deleted. Each case is one way of doing
// that, raw (the browser's API as the bug report uses it) or through a
// storage backend's `VfsInterface` (what the vault pays).

const now = () => performance.now()
const per = (ms, n) => Math.round((ms / n) * 1000) / 1000

async function opfsRoot(name) {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry(name, { recursive: true }).catch(() => {})
    return root.getDirectoryHandle(name, { create: true })
}

function idbOpen(name) {
    return new Promise((resolve, reject) => {
        const del = indexedDB.deleteDatabase(name)
        del.onsuccess = del.onerror = () => {
            const req = indexedDB.open(name, 1)
            req.onupgradeneeded = () => req.result.createObjectStore('files')
            req.onsuccess = () => resolve(req.result)
            req.onerror = () => reject(req.error)
        }
    })
}
const done = (tx) => new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(tx.error)
})

const CASES = {
    // getFileHandle({ create }), createSyncAccessHandle, write, close; then removeEntry.
    async 'opfs raw (sync handle)'({ files, size }) {
        const dir = await opfsRoot('bench-raw')
        const data = new Uint8Array(size).fill(97)
        let t = now()
        for (let i = 0; i < files; i++) {
            const handle = await dir.getFileHandle(`f${i}`, { create: true })
            const access = await handle.createSyncAccessHandle()
            access.write(data, { at: 0 })
            access.close()
        }
        const write = now() - t
        t = now()
        for (let i = 0; i < files; i++) await dir.removeEntry(`f${i}`)
        return { write: per(write, files), remove: per(now() - t, files) }
    },
    // One transaction per file, then one per delete.
    async 'idb raw (a transaction a file)'({ files, size }) {
        const db = await idbOpen('bench-raw-each')
        const data = new Uint8Array(size).fill(97)
        let t = now()
        for (let i = 0; i < files; i++) {
            const tx = db.transaction('files', 'readwrite')
            tx.objectStore('files').put(data, `f${i}`)
            await done(tx)
        }
        const write = now() - t
        t = now()
        for (let i = 0; i < files; i++) {
            const tx = db.transaction('files', 'readwrite')
            tx.objectStore('files').delete(`f${i}`)
            await done(tx)
        }
        const remove = now() - t
        db.close()
        return { write: per(write, files), remove: per(remove, files) }
    },
    // Every file in one transaction, every delete in another.
    async 'idb raw (one transaction)'({ files, size }) {
        const db = await idbOpen('bench-raw-batch')
        const data = new Uint8Array(size).fill(97)
        let t = now()
        let tx = db.transaction('files', 'readwrite')
        for (let i = 0; i < files; i++) tx.objectStore('files').put(data, `f${i}`)
        await done(tx)
        const write = now() - t
        t = now()
        tx = db.transaction('files', 'readwrite')
        for (let i = 0; i < files; i++) tx.objectStore('files').delete(`f${i}`)
        await done(tx)
        const remove = now() - t
        db.close()
        return { write: per(write, files), remove: per(remove, files) }
    },
}

// The backends, through `VfsInterface`: a file at a time (writeBytes,
// readBytes, unlink), and, where `batch` exists, all at once.
async function backend(kind) {
    if (kind === 'opfs') {
        const { opfsVfs } = await import('/dist/browser/opfs.js')
        return opfsVfs(await opfsRoot('bench-vfs'))
    }
    const idb = await import('/dist/browser/idb.js').catch(() => null)
    if (!idb) return null
    await idb.removeIdbVault('bench-vfs')
    return idb.idbVfs(await idb.openIdbVault('bench-vfs'))
}

for (const kind of ['opfs', 'indexeddb']) {
    CASES[`${kind} vfs (a file at a time)`] = async ({ files, size }) => {
        const fs = await backend(kind)
        if (!fs) return { skipped: 'no such backend in this build' }
        const data = new Uint8Array(size).fill(97)
        await fs.mkdir('bench', { recursive: true })
        let t = now()
        for (let i = 0; i < files; i++) await fs.writeBytes(`bench/f${i}.md`, data)
        const write = now() - t
        t = now()
        for (let i = 0; i < files; i++) await fs.readBytes(`bench/f${i}.md`)
        const read = now() - t
        t = now()
        for (let i = 0; i < files; i++) await fs.unlink(`bench/f${i}.md`)
        return { write: per(write, files), read: per(read, files), remove: per(now() - t, files) }
    }
    CASES[`${kind} vfs (batch)`] = async ({ files, size }) => {
        const fs = await backend(kind)
        if (!fs) return { skipped: 'no such backend in this build' }
        if (!fs.batch) return { skipped: 'no batch in this build' }
        const data = new Uint8Array(size).fill(97)
        let t = now()
        await fs.batch([{ op: 'mkdir', path: 'bench' }, ...Array.from({ length: files }, (_, i) => ({ op: 'write', path: `bench/f${i}.md`, data }))])
        const write = now() - t
        t = now()
        await fs.batch(Array.from({ length: files }, (_, i) => ({ op: 'unlink', path: `bench/f${i}.md` })))
        return { write: per(write, files), remove: per(now() - t, files) }
    }
}

self.onmessage = async (event) => {
    const { files, size, cases, limits = {} } = event.data
    const results = []
    for (const name of cases ?? Object.keys(CASES)) {
        const n = Math.min(files, limits[name] ?? files)
        const t = now()
        try {
            results.push({ name, files: n, ...(await CASES[name]({ files: n, size })), totalMs: Math.round(now() - t) })
        } catch (error) {
            results.push({ name, files: n, error: String(error?.message ?? error) })
        }
        self.postMessage({ progress: results.at(-1) })
    }
    self.postMessage({ results })
}
