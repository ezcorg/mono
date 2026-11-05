// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A filesystem that is not open yet: every call waits for `opening`, then
 * goes to the filesystem it resolves to.
 *
 * For a host that wants its chrome up before the vault is (a vault whose
 * first open restores a snapshot takes seconds): the editor, or a code
 * block, is made over this at once, can say how the opening goes (a
 * loading state), and reads its file once the files are there. A failed
 * open fails every call with its error.
 *
 *     const opening = browserVfs('notes', { snapshot, onProgress })
 *     const editor = createEditor({ fs: { fs: deferredVfs(opening), filepath } })
 */
import { applyBatch, type VfsInterface, type VfsWrite, type WatchEvent } from './vfs.js'
import { vfsPort } from './remote.js'

export function deferredVfs(opening: Promise<VfsInterface>): VfsInterface {
    // Waited for by each call; a rejection is each call's (and none is left
    // unhandled when nothing has called yet).
    opening.catch(() => {})
    const on = async <T>(fn: (fs: VfsInterface) => Promise<T>): Promise<T> => fn(await opening)
    return {
        readFile: (path) => on((fs) => fs.readFile(path)),
        writeFile: (path, data) => on((fs) => fs.writeFile(path, data)),
        readBytes: (path) => on((fs) => fs.readBytes(path)),
        writeBytes: (path, data) => on((fs) => fs.writeBytes(path, data)),
        rename: (oldPath, newPath) => on((fs) => fs.rename(oldPath, newPath)),
        mkdir: (path, options) => on((fs) => fs.mkdir(path, options)),
        readDir: (path) => on((fs) => fs.readDir(path)),
        exists: (path) => on((fs) => fs.exists(path)),
        stat: (path) => on((fs) => fs.stat(path)),
        unlink: (path) => on((fs) => fs.unlink(path)),
        // Whether the filesystem will have these is not known yet: they are
        // offered, and do what the filesystem's own would (a store without
        // `rmdir` keeps its folders, as `applyBatch` does; one without
        // `batch` takes the writes in order; any is given a port: `vfsPort`).
        rmdir: (path) => on(async (fs) => void (await fs.rmdir?.(path))),
        batch: (writes: VfsWrite[]) => on((fs) => applyBatch(fs, writes)),
        connect: () => on((fs) => vfsPort(fs)),
        async *watch(path, options): AsyncGenerator<WatchEvent> {
            const fs = await opening
            if (options.signal.aborted) return
            yield* fs.watch(path, options)
        },
    }
}
