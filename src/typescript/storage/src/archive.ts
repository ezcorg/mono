// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A vault as one archive: every file and folder of a `VfsInterface` (the
 * notes, the version log in `.vault/`, comments, settings) in a zip, and
 * back. What "Export vault" downloads and "Import vault" reads, and the
 * way a vault moves from one store to another (the README's "Switching
 * stores").
 *
 * Why a zip, not the snapshot format (`snapshot.ts`, memfs's gzipped
 * CBOR): a zip opens anywhere (a file manager, `unzip`, Rust's `zip`
 * crate, a script), so an export is a person's files in a form they can
 * read without this package, which matters for a backup; the snapshot
 * format is what the demo ships and only this code reads. Every entry's
 * bytes are kept exactly (each one's CRC-32 checked on reading); folders
 * are entries of their own, so empty ones come back too.
 *
 * The archive is deterministic: entries in path order, every one dated
 * 1980-01-01 (the zip epoch). The stores cannot set a file's modification
 * time, so a date in the archive could not come back on import anyway,
 * and an identical vault exports to identical bytes: comparing two exports
 * is how to check a vault came back whole.
 *
 * Files are deflated where the platform compresses (`CompressionStream`'s
 * `deflate-raw`) and the result is smaller, else stored.
 *
 * TODO: ZIP64, for archives past 65,535 entries or 4 GiB; refused until then.
 */
import { applyBatch, FileType, type VfsInterface, type VfsWrite } from './vfs.js'
import { normalizePath } from './path.js'

/** One entry of an archive: a folder, or a file and its bytes. */
export type ArchiveEntry = { path: string; kind: 'dir' } | { path: string; kind: 'file'; data: Uint8Array }

/** The code on the error `importVault` throws for a vault that holds
 *  something already. */
export const NOT_EMPTY = 'ENOTEMPTY'

// ==============================================================================
// Export
// ==============================================================================

/** Every folder and file of `fs`, depth first, folders before what they
 *  hold, names in code-unit order. Hidden ones too: the vault's own state
 *  is part of it. */
export async function vaultEntries(fs: VfsInterface, options: { bytes?: boolean } = {}): Promise<ArchiveEntry[]> {
    const withBytes = options.bytes !== false
    const out: ArchiveEntry[] = []
    const visit = async (dir: string): Promise<void> => {
        const listing = (await fs.readDir(dir || '/')).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        for (const [name, type] of listing) {
            const path = dir ? `${dir}/${name}` : name
            if (type === FileType.Directory) {
                out.push({ path, kind: 'dir' })
                await visit(path)
            } else {
                out.push({ path, kind: 'file', data: withBytes ? await fs.readBytes(path) : new Uint8Array() })
            }
        }
    }
    await visit('')
    return out
}

/** `fs` as a zip (the module's notes). */
export async function exportVault(fs: VfsInterface): Promise<Uint8Array> {
    return writeZip(await vaultEntries(fs))
}

// ==============================================================================
// Import and clear
// ==============================================================================

export interface ImportOptions {
    /**
     * Paths that do not make the vault "not empty", which the archive's
     * entries at the same paths replace (the editor passes its settings
     * folder, which it writes as it opens). Default: none.
     */
    ignore?: (path: string) => boolean
    /** Files per batch (default 500; also about 8 MiB a batch). */
    batchFiles?: number
    /** Told the files written so far and the archive's count: at the start
     *  and after each batch (a long import's progress). */
    onProgress?: (written: number, total: number) => void
}

/**
 * The files of `fs` that would stop an import (all but what `ignore`
 * passes over), notes and other files a person keeps first, then hidden
 * ones: for a host to refuse before asking for an archive.
 */
export async function importBlockers(fs: VfsInterface, options: { ignore?: (path: string) => boolean } = {}): Promise<string[]> {
    const ignore = options.ignore ?? (() => false)
    const files = (await vaultEntries(fs, { bytes: false })).filter((e) => e.kind === 'file' && !ignore(e.path)).map((e) => e.path)
    const hidden = (path: string) => path.split('/').some((seg) => seg.startsWith('.'))
    return [...files.filter((p) => !hidden(p)), ...files.filter(hidden)]
}

/** The error an import into a vault holding `held` throws. */
function notEmpty(held: string[]): Error {
    const named = held.slice(0, 3).join(', ')
    return Object.assign(
        new Error(`This vault is not empty: it holds ${held.length} file${held.length === 1 ? '' : 's'} (${named}${held.length > 3 ? ', …' : ''}). Clear it first, or import into an empty vault.`),
        { code: NOT_EMPTY, count: held.length },
    )
}

/**
 * Write the archive `zip` into `fs`, which must hold nothing (beside what
 * `ignore` passes over): one batch per 500 files, one commit each where the
 * store has transactions. Resolves to the number of files written.
 *
 * A vault that holds anything is refused with `ENOTEMPTY`, naming what it
 * holds: there is no merge. Merging two vaults file by file would leave
 * each path's version-log head naming whichever side's file won while the
 * other side's versions stayed, orphaned; the right merge is the version
 * log's own (`sync`), and an import is not that.
 * TODO: an import that merges through the version log.
 */
export async function importVault(fs: VfsInterface, zip: Uint8Array, options: ImportOptions = {}): Promise<number> {
    // Read the archive whole first: a broken one changes nothing.
    const entries = await readZip(zip)
    const ignore = options.ignore ?? (() => false)
    const listing = await vaultEntries(fs, { bytes: false })
    const present = listing.filter((e) => e.kind === 'file')
    const held = await importBlockers(fs, { ignore })
    if (held.length) throw notEmpty(held)
    const total = entries.filter((e) => e.kind === 'file').length
    options.onProgress?.(0, total)
    const limit = options.batchFiles ?? 500
    // What `ignore` passed over and the archive does not carry goes: the
    // vault is then the archive's, those files included (a settings file
    // of the store left behind would otherwise outvote the archive's).
    const carried = new Set(entries.map((e) => e.path))
    let pending: VfsWrite[] = present.filter((e) => !carried.has(e.path)).map((e) => ({ op: 'unlink', path: e.path }))
    // And a folder the archive does not carry, once nothing it carries is
    // under it (deepest first).
    for (const entry of [...listing].reverse()) {
        if (entry.kind !== 'dir' || carried.has(entry.path)) continue
        if (![...carried].some((path) => path.startsWith(`${entry.path}/`))) pending.push({ op: 'rmdir', path: entry.path })
    }
    let files = 0
    let bytes = 0
    let written = 0
    // A folder is made before what it holds, whether or not the archive
    // lists it (Python's zipfile, `zip -D` and Rust's zip crate write
    // files alone).
    const made = new Set<string>([''])
    const folder = (path: string) => {
        if (made.has(path)) return
        made.add(path)
        pending.push({ op: 'mkdir', path })
    }
    for (const entry of entries) {
        if (entry.kind === 'dir') {
            folder(entry.path)
            continue
        }
        const parent = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : ''
        // A batch that ends here leaves the folder made in an earlier one.
        folder(parent)
        pending.push({ op: 'write', path: entry.path, data: entry.data })
        written++
        files++
        bytes += entry.data.byteLength
        if (files >= limit || bytes >= 8 * 1024 * 1024) {
            await applyBatch(fs, pending)
            options.onProgress?.(written, total)
            pending = []
            files = 0
            bytes = 0
        }
    }
    await applyBatch(fs, pending)
    options.onProgress?.(written, total)
    return written
}

/** What clearing `fs` would remove: its files, by the vault's kinds. */
export interface VaultContents {
    files: number
    folders: number
    /** Notes and other files a person keeps (outside any dot-folder). */
    documents: number
    /** Files of the version log (`.vault/`). */
    versions: number
    /** Settings files (`.settings/`). */
    settings: number
    /** Comment documents (under `comments/`). */
    comments: number
    /** Any other hidden file (a dot-file or one in a dot-folder: a code
     *  block's stand-in, `.test.1.js`): counted, so the kinds add up. */
    hidden: number
}

export async function vaultContents(fs: VfsInterface): Promise<VaultContents> {
    const entries = await vaultEntries(fs, { bytes: false })
    const files = entries.filter((e) => e.kind === 'file').map((e) => e.path)
    const under = (dir: string) => files.filter((p) => p.startsWith(`${dir}/`)).length
    const hidden = files.filter((p) => p.split('/').some((seg) => seg.startsWith('.'))).length
    return {
        files: files.length,
        folders: entries.length - files.length,
        documents: files.length - hidden,
        versions: under('.vault'),
        settings: under('.settings'),
        comments: under('comments'),
        hidden: hidden - under('.vault') - under('.settings'),
    }
}

/** Remove every file and folder of `fs`, in one batch (one commit where the
 *  store has transactions; a store that cannot remove folders keeps them,
 *  empty). Resolves to the number of files removed. */
export async function clearVault(fs: VfsInterface): Promise<number> {
    const entries = await vaultEntries(fs, { bytes: false })
    const writes: VfsWrite[] = []
    for (const entry of entries) if (entry.kind === 'file') writes.push({ op: 'unlink', path: entry.path })
    // Folders after their contents, deepest first.
    for (const entry of [...entries].reverse()) if (entry.kind === 'dir') writes.push({ op: 'rmdir', path: entry.path })
    await applyBatch(fs, writes)
    return writes.filter((w) => w.op === 'unlink').length
}

// ==============================================================================
// The zip format (APPNOTE 6.3.x, the subset written here)
// ==============================================================================

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
/** Bit 11: names are UTF-8. */
const UTF8 = 0x0800
/** 1980-01-01 00:00 in DOS form (date: day 1, month 1, year 0). */
const DOS_TIME = 0
const DOS_DATE = (1 << 5) | 1
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

/** `entries` as a zip archive. */
export async function writeZip(entries: ArchiveEntry[]): Promise<Uint8Array> {
    if (entries.length > 0xffff) throw new Error(`An archive of ${entries.length} entries needs ZIP64, which is not written yet`)
    const parts: Uint8Array[] = []
    const central: Uint8Array[] = []
    let offset = 0
    for (const entry of entries) {
        const name = encoder.encode(entry.kind === 'dir' ? `${entry.path}/` : entry.path)
        const raw = entry.kind === 'file' ? entry.data : new Uint8Array()
        const crc = crc32(raw)
        const packed = raw.byteLength ? await deflate(raw) : null
        const method = packed && packed.byteLength < raw.byteLength ? 8 : 0
        const body = method === 8 ? packed! : raw
        if (offset + body.byteLength > 0xfffffffe) throw new Error('An archive past 4 GiB needs ZIP64, which is not written yet')
        const local = new DataView(new ArrayBuffer(30))
        local.setUint32(0, LOCAL, true)
        local.setUint16(4, 20, true) // version needed: 2.0
        local.setUint16(6, UTF8, true)
        local.setUint16(8, method, true)
        local.setUint16(10, DOS_TIME, true)
        local.setUint16(12, DOS_DATE, true)
        local.setUint32(14, crc, true)
        local.setUint32(18, body.byteLength, true)
        local.setUint32(22, raw.byteLength, true)
        local.setUint16(26, name.byteLength, true)
        local.setUint16(28, 0, true)
        const head = new DataView(new ArrayBuffer(46))
        head.setUint32(0, CENTRAL, true)
        head.setUint16(4, (3 << 8) | 20, true) // made by: Unix, 2.0
        head.setUint16(6, 20, true)
        head.setUint16(8, UTF8, true)
        head.setUint16(10, method, true)
        head.setUint16(12, DOS_TIME, true)
        head.setUint16(14, DOS_DATE, true)
        head.setUint32(16, crc, true)
        head.setUint32(20, body.byteLength, true)
        head.setUint32(24, raw.byteLength, true)
        head.setUint16(28, name.byteLength, true)
        // External attributes: Unix mode in the high half (a folder 0755,
        // a file 0644), MS-DOS's directory bit in the low.
        head.setUint32(38, entry.kind === 'dir' ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0, true)
        head.setUint32(42, offset, true)
        parts.push(new Uint8Array(local.buffer), name, body)
        central.push(new Uint8Array(head.buffer), name)
        offset += 30 + name.byteLength + body.byteLength
    }
    const centralSize = central.reduce((n, part) => n + part.byteLength, 0)
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, END, true)
    end.setUint16(8, entries.length, true)
    end.setUint16(10, entries.length, true)
    end.setUint32(12, centralSize, true)
    end.setUint32(16, offset, true)
    return concat([...parts, ...central, new Uint8Array(end.buffer)])
}

/** The entries of a zip archive, checked: every name a vault path (no
 *  `..`, no leading `/`), every file's size and CRC-32 as recorded. */
export async function readZip(zip: Uint8Array): Promise<ArchiveEntry[]> {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    const fail = (why: string): never => {
        throw Object.assign(new Error(`Not a vault archive this can read: ${why}`), { code: 'EBADARCHIVE' })
    }
    // The end record is the last 22 bytes, unless a comment follows it.
    let end = -1
    for (let i = zip.byteLength - 22; i >= Math.max(0, zip.byteLength - 22 - 0xffff); i--) {
        if (view.getUint32(i, true) === END) {
            end = i
            break
        }
    }
    if (end < 0) fail('no zip end record (is it a zip?)')
    const count = view.getUint16(end + 10, true)
    let at = view.getUint32(end + 16, true)
    if (count === 0xffff || at === 0xffffffff) fail('a ZIP64 archive')
    const out: ArchiveEntry[] = []
    const seen = new Set<string>()
    for (let i = 0; i < count; i++) {
        if (at + 46 > zip.byteLength || view.getUint32(at, true) !== CENTRAL) fail('a broken central directory')
        const flags = view.getUint16(at + 8, true)
        const method = view.getUint16(at + 10, true)
        const crc = view.getUint32(at + 16, true)
        const packedSize = view.getUint32(at + 20, true)
        const size = view.getUint32(at + 24, true)
        const nameLength = view.getUint16(at + 28, true)
        const extraLength = view.getUint16(at + 30, true)
        const commentLength = view.getUint16(at + 32, true)
        const localAt = view.getUint32(at + 42, true)
        const rawName = zip.subarray(at + 46, at + 46 + nameLength)
        at += 46 + nameLength + extraLength + commentLength
        if (flags & 1) fail('an encrypted entry')
        let name: string
        try {
            name = decoder.decode(rawName)
        } catch {
            name = fail('an entry name that is not UTF-8')
        }
        const isDir = name.endsWith('/')
        const path = normalizePath(name)
        if (!path || path !== name.replace(/\/$/, '') || name.includes('\\')) fail(`an entry outside the vault ("${name}")`)
        if (seen.has(path)) fail(`two entries named "${path}"`)
        seen.add(path)
        if (isDir) {
            out.push({ path, kind: 'dir' })
            continue
        }
        if (view.getUint32(localAt, true) !== LOCAL) fail(`a broken entry ("${path}")`)
        const start = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true)
        const body = zip.subarray(start, start + packedSize)
        if (body.byteLength !== packedSize) fail(`a cut-off entry ("${path}")`)
        let data: Uint8Array
        if (method === 0) data = body.slice()
        else if (method === 8) data = await inflate(body)
        else data = fail(`an entry packed in a way this cannot unpack (method ${method}, "${path}")`)
        if (data.byteLength !== size || crc32(data) !== crc) fail(`an entry whose bytes do not check out ("${path}")`)
        out.push({ path, kind: 'file', data })
    }
    return out
}

// ── Deflate, where the platform has it (browsers, Node 21+) ──────────────────

async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
    if (typeof CompressionStream === 'undefined') return null
    try {
        return await pipe(data, new CompressionStream('deflate-raw'))
    } catch {
        return null
    }
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') throw new Error('This platform cannot unpack a deflated archive entry')
    return pipe(data, new DecompressionStream('deflate-raw'))
}

async function pipe(data: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
    const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(transform)
    return new Uint8Array(await new Response(stream).arrayBuffer())
}

// ── CRC-32 (the zip polynomial, 0xEDB88320) ──────────────────────────────────

let table: Uint32Array | null = null

export function crc32(data: Uint8Array): number {
    if (!table) {
        table = new Uint32Array(256)
        for (let n = 0; n < 256; n++) {
            let c = n
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
            table[n] = c >>> 0
        }
    }
    let crc = 0xffffffff
    for (let i = 0; i < data.byteLength; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
    return (crc ^ 0xffffffff) >>> 0
}

function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0))
    let at = 0
    for (const part of parts) {
        out.set(part, at)
        at += part.byteLength
    }
    return out
}
