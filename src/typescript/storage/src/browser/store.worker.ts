// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The store: a dedicated worker holding vaults in the OPFS or IndexedDB (in
 * memory where there is neither). Only a dedicated worker gets synchronous
 * OPFS access handles, and Chromium lets no shared worker start one, so a
 * page starts this and, when asked, lends it to the origin's broker
 * (`shared.worker.ts`).
 *
 * It answers, on its own scope and on every port it hands out:
 *   connect()                              another port answering the same
 *   mount(name, snapshot?, backend?)   { port, backend }: a port serving the
 *                                      vault `name`, the snapshot restored
 *                                      into it first
 *   restore(name, snapshot, backend?)  restore a snapshot into it
 *
 * Both take a last `progress` port, optional: the restore's progress is
 * posted on it (`RestoreProgress`), and it is closed when the restore ends.
 *
 * `backend` is the store the page chose (`browserVfs`, `resolveBackend`).
 * A vault is kept per store and name: the same name in the OPFS and in
 * IndexedDB are two vaults, each open at once if pages ask for both.
 */
import { openVault, resolveBackend, type Backend } from './backends.js'
import { restoreFresh, restoreReporting, type SnapshotSource } from './snapshots.js'
import { peer, serveVfs, type PortLike } from '../remote.js'
import type { VfsInterface } from '../vfs.js'

const vaults = new Map<string, Promise<VfsInterface>>()

/** One instance per vault (a store and a name), so every port sees the
 *  others' writes. */
function vault(name: string, backend: Backend): Promise<VfsInterface> {
    const key = `${backend}:${name}`
    let fs = vaults.get(key)
    if (!fs) {
        fs = openVault(name, backend)
        vaults.set(key, fs)
        // A failed open is tried again by the next mount, not remembered.
        fs.catch(() => {
            if (vaults.get(key) === fs) vaults.delete(key)
        })
    }
    return fs
}

async function restore(name: string, snapshot: SnapshotSource, backend: Backend = resolveBackend(), progress?: MessagePort): Promise<number> {
    const fs = await vault(name, backend)
    return restoreReporting(progress, (onProgress) => restoreFresh(fs, snapshot, onProgress))
}

const handlers = {
    connect(): MessagePort {
        const { port1, port2 } = new MessageChannel()
        peer(port1, handlers)
        return port2
    },
    async mount(name: string, snapshot?: SnapshotSource, asked?: Backend, progress?: MessagePort): Promise<{ port: MessagePort; backend: Backend }> {
        const backend = asked ?? resolveBackend()
        const fs = await vault(name, backend)
        if (snapshot) await restore(name, snapshot, backend, progress)
        else progress?.close()
        const { port1, port2 } = new MessageChannel()
        serveVfs(fs, port1)
        return { port: port2, backend }
    },
    restore,
}

peer(self as unknown as PortLike, handlers)
