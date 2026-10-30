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

/**
 * Write the files of `snapshot` into `fs` under `path` (default: the root),
 * creating folders as needed and replacing files that are there. Resolves
 * to the number of files written.
 *
 * The writes go to the store in batches (`applyBatch`: 500 files or about
 * 8 MiB each), one commit per batch where the store has transactions: a
 * thousand-file restore into IndexedDB is two commits rather than a
 * thousand, and into a store without them the same writes in order.
 */
export async function restoreSnapshot(fs: VfsInterface, snapshot: Uint8Array, options: { path?: string; batchFiles?: number } = {}): Promise<number> {
    const tree = decodeCbor(await gunzip(snapshot)) as SnapshotNode | null
    const limit = options.batchFiles ?? 500
    const byteLimit = 8 * 1024 * 1024
    let written = 0
    let pending: VfsWrite[] = []
    let files = 0
    let bytes = 0
    const flush = async () => {
        await applyBatch(fs, pending)
        pending = []
        files = 0
        bytes = 0
    }
    const restore = async (node: SnapshotNode, path: string): Promise<void> => {
        if (node[0] === 0) {
            if (path) pending.push({ op: 'mkdir', path })
            for (const [name, child] of Object.entries(node[2])) {
                if (child) await restore(child, path ? `${path}/${name}` : name)
            }
        } else if (node[0] === 1 && path) {
            pending.push({ op: 'write', path, data: node[2] })
            written++
            files++
            bytes += node[2].byteLength
            if (files >= limit || bytes >= byteLimit) await flush()
        }
    }
    if (tree) await restore(tree, normalizePath(options.path ?? ''))
    await flush()
    return written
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
