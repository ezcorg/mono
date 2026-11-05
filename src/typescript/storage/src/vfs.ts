// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The filesystem contract every environment implements.
 *
 * A vault is a folder of files, and everything above this interface (the
 * editor, the code block, the indexes in this package) reaches files only
 * through it. Implementations live where the environment is: an OPFS or
 * in-memory worker in the browser, the host disk through Tauri, a granted
 * directory through the icanhaz daemon, Node's `fs` in tests. Paths are
 * vault-relative with `/` as the separator; a leading `/` means the vault
 * root, never the host's.
 */

/** Entry kinds, numerically identical to `@volar/language-service`'s
 *  `FileType` so a listing can be handed to a language server as is. */
export const FileType = {
    Unknown: 0,
    File: 1,
    Directory: 2,
    SymbolicLink: 64,
} as const
export type FileType = (typeof FileType)[keyof typeof FileType]

export interface FileStat {
    type: FileType
    size: number
    /** Last modification, as a `Date` or milliseconds since the epoch. Absent
     *  (or 0) when the backing store does not track it. */
    mtime?: Date | number | null
    ctime?: Date | number | null
    atime?: Date | number | null
    name?: string
}

export interface WatchEvent {
    /** `change` for new contents; `rename` for an entry created, removed or moved. */
    eventType: 'rename' | 'change'
    /** The entry's path relative to the watched path (so, watching the
     *  root, a vault path). */
    filename: string
}

/**
 * One write of a batch (`VfsInterface.batch`): plain data, so a batch
 * crosses a message port whole and is applied where the files are.
 *
 * - `write`: the file's contents replaced (text or bytes), as `writeFile`
 *   or `writeBytes`; its folder must exist (or be made earlier in the batch).
 * - `mkdir`: a folder and any above it, as `mkdir(path, { recursive: true })`
 *   (nothing for one already there).
 * - `unlink`: a file removed, as `unlink`.
 * - `rmdir`: an empty folder removed, as `rmdir` (nothing, on a store
 *   that cannot remove folders).
 */
export type VfsWrite =
    | { op: 'write'; path: string; data: string | Uint8Array }
    | { op: 'mkdir'; path: string }
    | { op: 'unlink'; path: string }
    | { op: 'rmdir'; path: string }
// TODO: `rename` in a batch (a version log's move); nothing needs it yet.

// TODO: consider changing interface to allow writes at specific offsets within files
export interface VfsInterface {
    /**
     * Reads the entire contents of a file asynchronously
     * @param path A path to a file
     */
    readFile: (path: string) => Promise<string>

    /**
     * Writes data to a file asynchronously
     * @param path A path to a file
     * @param data The data to write
     */
    writeFile: (path: string, data: string) => Promise<void>

    /**
     * Reads a file's bytes: attachments (images, PDFs) and anything else that
     * is not UTF-8 text.
     */
    readBytes: (path: string) => Promise<Uint8Array>

    /** Writes bytes to a file, creating it or replacing its contents. */
    writeBytes: (path: string, data: Uint8Array) => Promise<void>

    /**
     * Moves a file or directory. The destination's parent must exist; a file
     * already at the destination is replaced.
     */
    rename: (oldPath: string, newPath: string) => Promise<void>

    /**
     * Watch for changes to a file or directory
     * @param path A path to a file/directory
     * @param options Configuration options for watching
     */
    watch: (path: string, options: { signal: AbortSignal }) => AsyncGenerator<WatchEvent>

    /**
     * Creates a directory asynchronously
     * @param path A path to a directory
     * @param options Configuration options for directory creation
     */
    mkdir: (path: string, options: { recursive: boolean }) => Promise<void>

    readDir: (path: string) => Promise<[string, FileType][]>

    /**
     * Checks whether a given file or folder exists
     * @param path A path to a file or folder
     * @returns A promise that resolves to true if the file or folder exists, false otherwise
     */
    exists: (path: string) => Promise<boolean>

    stat: (path: string) => Promise<FileStat | null | undefined>

    /**
     * Deletes a file
     * @param path A path to a file
     */
    unlink: (path: string) => Promise<void>

    /**
     * Optional: removes an empty folder (an error for a file, a folder with
     * anything in it, or the root). Clearing a vault takes its folders with
     * it where the store has this; elsewhere they stay, empty.
     */
    rmdir?: (path: string) => Promise<void>

    /**
     * Optional: apply `writes` in order as one commit. A backend with
     * transactions (IndexedDB) applies all of them or none, in one
     * transaction, so a thousand small files cost one commit rather than a
     * thousand; one without (memory, Node, OPFS) groups nothing and applies
     * them one after another, stopping at the first that fails (those before
     * it stay). Watchers hear of each write, after the commit where there is one.
     *
     * Call it through `applyBatch(fs, writes)`, which falls back to the
     * single calls for a filesystem that has no `batch`.
     */
    batch?: (writes: VfsWrite[]) => Promise<void>

    /**
     * Optional: another port reaching this same filesystem, for a worker to
     * use directly rather than through this thread. A filesystem served from
     * a worker has it (`remoteVfs`); `vfsPort` gives a port for any.
     */
    connect?: () => Promise<MessagePort>
}

/**
 * Apply `writes` to `fs` as one commit where it can (`fs.batch`), else one
 * after another through its single calls. The way every caller that writes
 * several files at once (a snapshot's restore, a version log's append, a
 * new comment's folder and file) reaches the store.
 */
export async function applyBatch(fs: VfsInterface, writes: VfsWrite[]): Promise<void> {
    if (!writes.length) return
    if (fs.batch) return fs.batch(writes)
    await applyInOrder(fs, writes)
}

/** `writes` through `fs`'s single calls, in order: the batch of a backend
 *  without transactions. */
export async function applyInOrder(fs: VfsInterface, writes: VfsWrite[]): Promise<void> {
    for (const write of writes) {
        if (write.op === 'write') {
            if (typeof write.data === 'string') await fs.writeFile(write.path, write.data)
            else await fs.writeBytes(write.path, write.data)
        } else if (write.op === 'mkdir') {
            await fs.mkdir(write.path, { recursive: true })
        } else if (write.op === 'unlink') {
            await fs.unlink(write.path)
        } else if (write.op === 'rmdir') {
            // A store that cannot remove folders keeps them (empty).
            if (fs.rmdir) await fs.rmdir(write.path)
        } else {
            throw new Error(`Unknown batch write ${JSON.stringify((write as { op: unknown }).op)}`)
        }
    }
}

/** Milliseconds since the epoch for a stat time, or 0 when unknown. */
export function statTime(time: FileStat['mtime']): number {
    if (time == null) return 0
    return typeof time === 'number' ? time : time.getTime()
}

/**
 * Every file under `path`, depth first, as rooted paths (`/notes/a.md`).
 * Directories are descended into, not yielded.
 */
export async function* walk(fs: VfsInterface, path = '/'): AsyncIterable<string> {
    const files = await fs.readDir(path)
    for (const [filename, type] of files) {
        const joined = `${path === '/' ? '' : path}/${filename}`
        if (type === FileType.Directory) {
            yield* walk(fs, joined)
        } else {
            yield joined
        }
    }
}
