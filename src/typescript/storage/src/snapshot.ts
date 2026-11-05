// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Snapshots: a folder of files as one blob, to ship a vault with a page (a
 * demo, a template, a package's own sources) and restore it into any
 * `VfsInterface`.
 *
 * The format is memfs's: CBOR of `[0, meta, { name: node }]` for a folder
 * and `[1, meta, bytes]` for a file (`[2, { target }]`, a link, is read and
 * skipped), gzipped.
 */
import { decodeCbor, encodeCbor } from './cbor.js'
import { FileType, applyBatch, type VfsInterface, type VfsWrite } from './vfs.js'
import { normalizePath } from './path.js'

export type SnapshotNode =
    | [0, Record<string, unknown>, Record<string, SnapshotNode>]
    | [1, Record<string, unknown>, Uint8Array]
    | [2, { target: string }]

export interface TakeSnapshotOptions {
    /** The folder to take (default: the root). */
    path?: string
    /** Keep a file or folder (a vault path); a folder left out is not read. */
    filter?: (path: string, type: FileType) => boolean | Promise<boolean>
}

/** `path` of `fs` (every file under it, as bytes), encoded and gzipped. */
export async function takeSnapshot(fs: VfsInterface, options: TakeSnapshotOptions = {}): Promise<Uint8Array> {
    const given = options.filter
    // The secrets a store keeps (`.vault/keys/`, a vault's share keys when
    // there is no key store of the host's) are never in a snapshot.
    const filter = async (path: string, type: FileType) => !isSecret(path) && (!given || (await given(path, type)))
    const folder = async (dir: string): Promise<SnapshotNode> => {
        const entries: Record<string, SnapshotNode> = {}
        for (const [name, type] of (await fs.readDir(dir || '/')).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            const path = dir ? `${dir}/${name}` : name
            if (filter && !(await filter(path, type))) continue
            if (type === FileType.Directory) entries[name] = await folder(path)
            else if (type === FileType.File) entries[name] = [1, {}, await fs.readBytes(path)]
        }
        return [0, {}, entries]
    }
    return gzip(encodeCbor(await folder(normalizePath(options.path ?? ''))))
}

function isSecret(path: string): boolean {
    const clean = normalizePath(path)
    return clean === '.vault/keys' || clean.startsWith('.vault/keys/')
}

/** How far a restore has come (`restoreSnapshot`'s `onProgress`): files
 *  and their bytes written so far, of the snapshot's whole. */
export interface RestoreProgress {
    /** Files written. */
    done: number
    /** Files in the snapshot. */
    total: number
    /** Their bytes written. */
    bytes: number
    /** Every file's bytes. */
    totalBytes: number
}

export interface RestoreOptions {
    /** The folder to restore under (default: the root). */
    path?: string
    /** Files per batch (default 500). */
    batchFiles?: number
    /**
     * Told how far the restore has come: once before the first write (none
     * done), then after each batch lands, the last with every file done.
     * With it, a batch holds at most a twentieth of the files (and no
     * fewer than 25), so a person watching sees the count move; without
     * it, the batches are as large as `batchFiles` allows.
     */
    onProgress?: (progress: RestoreProgress) => void
}

/**
 * Write the files of `snapshot` into `fs` under `path` (default: the root),
 * creating folders as needed and replacing files that are there. Resolves
 * to the number of files written.
 *
 * The writes go to the store in batches (`applyBatch`: 500 files or about
 * 8 MiB each), one commit per batch where the store has transactions: a
 * thousand-file restore into IndexedDB is two commits rather than a
 * thousand, and into a store without them the same writes in order.
 * Reported (`onProgress`), the batches are smaller: about twenty steps,
 * a few more commits for a count that moves.
 */
export async function restoreSnapshot(fs: VfsInterface, snapshot: Uint8Array, options: RestoreOptions = {}): Promise<number> {
    // What is not a snapshot (a server's HTML page for a missing file,
    // answered 200 by a dev server's fallback) is said as such, not as
    // the codec's "bad length", and before anything is written.
    let tree: SnapshotNode | null
    try {
        tree = decodeCbor(await gunzip(snapshot)) as SnapshotNode | null
    } catch (error) {
        throw new Error(`Not a snapshot: ${(error as Error)?.message ?? error}`, { cause: error })
    }
    if (tree !== null && (!Array.isArray(tree) || tree[0] !== 0)) throw new Error('Not a snapshot: no folder at its root')
    const { onProgress } = options
    // The whole first, when someone is told how far along it is: a walk of
    // the decoded tree, no reading.
    const whole = onProgress && tree ? measure(tree) : { files: 0, bytes: 0 }
    const limit = onProgress ? Math.min(options.batchFiles ?? 500, Math.max(25, Math.ceil(whole.files / 20))) : (options.batchFiles ?? 500)
    const byteLimit = 8 * 1024 * 1024
    let written = 0
    let writtenBytes = 0
    let pending: VfsWrite[] = []
    let files = 0
    let bytes = 0
    const report = () => onProgress?.({ done: written, total: whole.files, bytes: writtenBytes, totalBytes: whole.bytes })
    const flush = async () => {
        await applyBatch(fs, pending)
        written += files
        writtenBytes += bytes
        pending = []
        files = 0
        bytes = 0
        report()
    }
    const restore = async (node: SnapshotNode, path: string): Promise<void> => {
        if (node[0] === 0) {
            if (path) pending.push({ op: 'mkdir', path })
            for (const [name, child] of Object.entries(node[2])) {
                if (child) await restore(child, path ? `${path}/${name}` : name)
            }
        } else if (node[0] === 1 && path) {
            pending.push({ op: 'write', path, data: node[2] })
            files++
            bytes += node[2].byteLength
            if (files >= limit || bytes >= byteLimit) await flush()
        }
    }
    report()
    if (tree) await restore(tree, normalizePath(options.path ?? ''))
    // The last batch, reported even when it is empty: the last report
    // says every file is done.
    await flush()
    return written
}

/** The files a snapshot's tree holds, and their bytes. */
function measure(node: SnapshotNode): { files: number; bytes: number } {
    if (node[0] === 1) return { files: 1, bytes: node[2].byteLength }
    if (node[0] !== 0) return { files: 0, bytes: 0 }
    let files = 0
    let bytes = 0
    for (const child of Object.values(node[2])) {
        if (!child) continue
        const inner = measure(child)
        files += inner.files
        bytes += inner.bytes
    }
    return { files, bytes }
}

// ── Compression, where the platform has it (browsers, Node 18+, Deno) ────────

const isGzip = (data: Uint8Array) => data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b

async function gzip(data: Uint8Array): Promise<Uint8Array> {
    if (typeof CompressionStream === 'undefined') return data
    return pipe(data, new CompressionStream('gzip'))
}

/** `data` unzipped; data that is not gzip is returned as it is. */
async function gunzip(data: Uint8Array): Promise<Uint8Array> {
    if (!isGzip(data)) return data
    if (typeof DecompressionStream === 'undefined') throw new Error('This platform cannot read a gzipped snapshot')
    return pipe(data, new DecompressionStream('gzip'))
}

async function pipe(data: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
    const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(transform)
    return new Uint8Array(await new Response(stream).arrayBuffer())
}
