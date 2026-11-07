// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Replication of the version log between two replicas, as request kinds of
 * the port protocol (`peer()`), over any port a transport gives.
 *
 * The log is a set of versions per path, and replication makes each side's
 * set the union of both: what one side has and the other lacks is sent, and
 * applied with the receiving log's own rules (`VersionLog.apply`: checked,
 * signed and admitted, then settled by the tie-break). Nothing is pushed
 * unasked. A pull is driven by the side that lacks something:
 *
 * 1. `sync.summary`: the two sides find the paths where they differ by
 *    comparing digests down a tree of paths (bucketed by the hash of the
 *    path, sixteen ways at each level, until a bucket is small enough to
 *    list), so what both have costs one round trip, and one changed file
 *    in a vault of thousands a few.
 * 2. `sync.ids`: for those paths, the ids of the versions the other has.
 * 3. `sync.records`: the versions this side lacks.
 * 4. `sync.objects`: the bytes this side lacks, one message each, a group
 *    of paths at a time, each group applied as it arrives (so a pull that
 *    is cut off leaves every path either as it was or settled).
 *
 * `sync` is a pull, then `sync.pull`: the other side pulls back over the
 * same port. Either side may start; both serve the same handlers.
 *
 * Each side keeps its own scope (`paths`), applied to what it answers and
 * to what it accepts; the initiator's scope is sent along and the two
 * intersect. A replica answers for nothing outside its scope, bytes
 * included: `sync.objects` serves only bytes of versions it sent.
 */
import { blake3 } from '@noble/hashes/blake3'
import { bytesToHex } from '@noble/hashes/utils'
import { isStreaming, peer, streaming, type Handler, type Peer, type PortLike } from '../remote.js'
import { HEX64, type FileVersion, type Refusal, type VersionLog } from '../versions.js'

export interface SyncOptions {
    /** The paths exchanged: exact paths, or folders ending in `/`. Default
     *  every path in the log. */
    paths?: string[]
    /** A test every path exchanged must pass as well, asked each time (a
     *  share's coverage, which grows as its owner extends it: a list fixed
     *  when the session starts would not follow). Not sent to the other
     *  side: each side applies its own to what it answers and accepts. */
    scope?: (path: string) => boolean
    /** Paths whose bytes are fetched and applied together (default 32). */
    batch?: number
    /** Told of every version this side refused. */
    onRefused?: (refusal: Refusal & { at: string }) => void
    /** Which of this side's versions the other may see (default all): a
     *  version not offered is neither listed nor sent, so the other side
     *  never learns of it. A vault following a share offers only what came
     *  after the versions it shared, never their history. */
    offer?: (version: FileVersion, path: string) => boolean | Promise<boolean>
    /** More request kinds served on the same port (a share's metadata and
     *  auth records ride along this way). */
    handlers?: Record<string, (...args: any[]) => unknown>
    /** Run at the start of every exchange this side starts, before the log
     *  is compared (a share exchanges its auth records here, so a version's
     *  grant is known before the version arrives). */
    beforeSync?: (remote: Peer) => Promise<void>
    /** Whether the other side may be answered at all, asked before every
     *  request but those in `open` (a share serves only a holder whose
     *  grant it has verified). Refused requests fail with `EACCES`. */
    authorize?: (remote: string | undefined) => boolean | Promise<boolean>
    /** Request kinds answered without `authorize` (how a holder presents
     *  their grant). */
    open?: string[]
}

/** What one pull did on the side that pulled. */
export interface PullReport {
    /** Paths whose versions changed. */
    paths: string[]
    applied: number
    refused: (Refusal & { at: string })[]
    conflicts: { path: string; version: FileVersion }[]
}

/** One exchange both ways: `pulled` here, `pushed` (pulled by the other). */
export interface SyncReport {
    pulled: PullReport
    pushed: PullReport
}

/** Replication on one port: answering the other side, and asking it. */
export interface SyncSession {
    /** The other side's identity, when the port is a transport's connection. */
    readonly remote: string | undefined
    readonly peer: Peer
    /** One exchange both ways. */
    sync(options?: Pick<SyncOptions, 'paths'>): Promise<SyncReport>
    /** Resolves when the port closes, from either end. */
    readonly done: Promise<void>
    close(reason?: string): void
}

/** A node of the path tree, as `sync.summary` answers. */
interface SummaryNode {
    prefix: string
    digest: string
    /** The paths under it and their digests, when there are few. */
    paths?: Record<string, string>
    /** Else the digest of each non-empty child, by its hex digit. */
    children?: Record<string, string>
}

/** A bucket small enough to be listed rather than divided. */
const LEAF = 16

/** The largest piece of a file's bytes in one message. */
const CHUNK = 1024 * 1024

const encoder = new TextEncoder()
const hash = (text: string) => bytesToHex(blake3(encoder.encode(text)))

// ── What each side compares ──────────────────────────────────────────────────

interface Entry {
    key: string
    path: string
    digest: string
    ids: Set<string>
}

/**
 * Each log's paths and their digests, kept between exchanges: built once,
 * then only a path the log reports changed is read again. (A second
 * `VersionLog` over the same store, another tab's, is not heard: its
 * changes are read when this one's next are, or never. TODO: listen to the
 * store's watch for `.vault/versions/` too.)
 */
class LogIndex {
    private entries = new Map<string, Entry>()
    private dirty: Set<string> | 'all' = 'all'

    constructor(private readonly log: VersionLog) {
        log.subscribe((path) => {
            if (this.dirty !== 'all') this.dirty.add(path)
        })
    }

    async current(): Promise<Entry[]> {
        const dirty = this.dirty
        this.dirty = new Set()
        if (dirty === 'all') {
            this.entries.clear()
            for (const path of await this.log.paths()) await this.refresh(path)
        } else {
            for (const path of dirty) await this.refresh(path)
        }
        return [...this.entries.values()]
    }

    private async refresh(path: string): Promise<void> {
        const ids = await this.log.ids(path)
        if (!ids.length) this.entries.delete(path)
        else this.entries.set(path, { key: hash(path), path, digest: hash(ids.join('\n')), ids: new Set(ids) })
    }
}

const logIndexes = new WeakMap<VersionLog, LogIndex>()

class Index {
    private readonly byPath: Map<string, Entry>
    private readonly keys: string[]

    constructor(private readonly entries: Entry[]) {
        entries.sort((a, b) => (a.key < b.key ? -1 : 1))
        this.byPath = new Map(entries.map((e) => [e.path, e]))
        this.keys = entries.map((e) => e.key)
    }

    static async of(log: VersionLog, within: (path: string) => boolean, offer?: SyncOptions['offer']): Promise<Index> {
        if (offer) {
            // What is offered depends on each version: read them.
            const entries: Entry[] = []
            for (const path of await log.paths()) {
                if (!within(path)) continue
                const ids = await offered(log, path, offer)
                if (ids.length) entries.push({ key: hash(path), path, digest: hash(ids.join('\n')), ids: new Set(ids) })
            }
            return new Index(entries)
        }
        let cache = logIndexes.get(log)
        if (!cache) logIndexes.set(log, (cache = new LogIndex(log)))
        return new Index((await cache.current()).filter((e) => within(e.path)))
    }

    digest(path: string): string | undefined {
        return this.byPath.get(path)?.digest
    }

    has(path: string, id: string): boolean {
        return this.byPath.get(path)?.ids.has(id) ?? false
    }

    /** The entries whose key starts with `prefix`: a range of the sorted keys. */
    private range(prefix: string): Entry[] {
        const lower = (bound: string) => {
            let lo = 0
            let hi = this.keys.length
            while (lo < hi) {
                const mid = (lo + hi) >> 1
                if (this.keys[mid] < bound) lo = mid + 1
                else hi = mid
            }
            return lo
        }
        // Every key is hex, so `prefix + 'g'` sorts after all that start with it.
        return this.entries.slice(lower(prefix), lower(`${prefix}g`))
    }

    node(prefix: string): SummaryNode {
        const under = this.range(prefix)
        const digestOf = (list: Entry[]) => (list.length ? hash(list.map((e) => `${e.path} ${e.digest}`).join('\n')) : '')
        if (under.length <= LEAF) return { prefix, digest: digestOf(under), paths: Object.fromEntries(under.map((e) => [e.path, e.digest])) }
        const groups = new Map<string, Entry[]>()
        for (const e of under) {
            const digit = e.key[prefix.length]
            let group = groups.get(digit)
            if (!group) groups.set(digit, (group = []))
            group.push(e)
        }
        const children: Record<string, string> = {}
        for (const [digit, group] of groups) children[digit] = digestOf(group)
        return { prefix, digest: digestOf(under), children }
    }
}

/** The ids of `path`'s versions that `offer` lets the other side see. */
async function offered(log: VersionLog, path: string, offer: SyncOptions['offer']): Promise<string[]> {
    const ids = await log.ids(path)
    if (!offer) return ids
    const out: string[] = []
    for (const id of ids) {
        const version = await log.version(path, id)
        if (version && (await offer(version, path))) out.push(id)
    }
    return out
}

/** Whether `path` is within `scope` (no scope: everything). */
function within(scope: readonly string[] | null | undefined, path: string): boolean {
    if (!scope) return true
    return scope.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry))
}

// ── Serving and asking ───────────────────────────────────────────────────────

/**
 * Serve replication of `log` on `port`, and ask the other side through the
 * returned session. The other side must serve too (`serveSync`, or
 * `replicate` for every connection a transport gives).
 */
export function serveSync(log: VersionLog, port: PortLike, options: SyncOptions = {}): SyncSession {
    const own = options.paths ?? null
    const test = options.scope
    const inScope = (requested: string[] | null) => (path: string) => within(own, path) && within(requested, path) && (!test || test(path))

    const indexFor = (requested: string[] | null) => Index.of(log, inScope(requested), options.offer)
    // The bytes this side has offered, by the versions it sent: nothing
    // else is served by hash.
    const served = new Set<string>()

    const handlers = {
        ...options.handlers,
        'sync.summary': async (requested: string[] | null, prefixes: string[]) => {
            const index = await indexFor(requested)
            return prefixes.map((prefix) => index.node(prefix))
        },
        'sync.ids': async (requested: string[] | null, paths: string[]) => {
            const out: Record<string, string[]> = {}
            const ok = inScope(requested)
            for (const path of paths) if (ok(path)) out[path] = await offered(log, path, options.offer)
            return out
        },
        'sync.records': async (requested: string[] | null, want: Record<string, string[]>) => {
            const out: Record<string, FileVersion[]> = {}
            const ok = inScope(requested)
            for (const [path, ids] of Object.entries(want)) {
                if (!ok(path)) continue
                const found: FileVersion[] = []
                for (const id of ids) {
                    const version = await log.version(path, id)
                    if (!version || version.derived) continue
                    if (options.offer && !(await options.offer(version, path))) continue
                    if (!version.deleted) served.add(version.content)
                    found.push(version)
                }
                out[path] = found
            }
            return out
        },
        'sync.objects': streaming(async function* (signal, hashes: string[]) {
            for (const content of hashes) {
                if (signal.aborted) return
                if (!served.has(content) || !(await log.hasObject(content))) continue
                const bytes = await log.read(content)
                // In chunks, so no frame is larger than a chunk.
                const count = Math.max(1, Math.ceil(bytes.length / CHUNK))
                for (let i = 0; i < count; i++) yield [content, i, count, bytes.slice(i * CHUNK, (i + 1) * CHUNK)]
            }
        }),
        'sync.pull': (requested: string[] | null) => pull(log, endpoint, requested, inScope(requested), options),
    }
    const open = new Set(options.open ?? [])
    const gated: Record<string, Handler> = {}
    for (const [method, handler] of Object.entries(handlers) as [string, Handler][]) {
        if (!options.authorize || open.has(method)) {
            gated[method] = handler
            continue
        }
        const check = options.authorize
        const remote = (port as { remote?: string }).remote
        const authorize = () => check(remote)
        const refuse = () => Object.assign(new Error(`Not authorized: ${method}`), { code: 'EACCES' })
        gated[method] = isStreaming(handler)
            ? streaming(async function* (signal, ...args: unknown[]) {
                  if (!(await authorize())) throw refuse()
                  yield* (handler as (...a: unknown[]) => AsyncIterable<unknown>)(signal, ...args)
              })
            : async (...args: unknown[]) => {
                  if (!(await authorize())) throw refuse()
                  return handler(...args)
              }
    }
    const endpoint = peer(port, gated)

    let closed = false
    let finish!: () => void
    const done = new Promise<void>((resolve) => (finish = resolve))
    const onClose = () => close('the other end hung up')
    port.addEventListener('close', onClose)
    const close = (reason?: string) => {
        if (closed) return
        closed = true
        port.removeEventListener('close', onClose)
        endpoint.close(reason)
        finish()
    }

    return {
        remote: (port as { remote?: string }).remote,
        peer: endpoint,
        done,
        close,
        async sync(asked = {}) {
            const requested = asked.paths ?? own
            await options.beforeSync?.(endpoint)
            const pulled = await pull(log, endpoint, requested, inScope(requested), options)
            const pushed = await endpoint.call<PullReport>('sync.pull', requested)
            return { pulled, pushed }
        },
    }
}

/** One exchange both ways over `port`, whose other end serves replication
 *  (`serveSync`), then the port closed. */
export async function sync(log: VersionLog, port: PortLike, options: SyncOptions = {}): Promise<SyncReport> {
    const session = serveSync(log, port, options)
    try {
        return await session.sync()
    } finally {
        session.close()
    }
}

/** Take from `remote` the versions this side lacks within `scope`. */
async function pull(log: VersionLog, remote: Peer, requested: string[] | null, ok: (path: string) => boolean, options: SyncOptions): Promise<PullReport> {
    const report: PullReport = { paths: [], applied: 0, refused: [], conflicts: [] }
    // This side's own view, unfiltered by `offer`: what it holds, whether
    // or not it would show it.
    const mine = await Index.of(log, ok)

    // Down the tree, to the paths whose versions differ.
    const differing = new Set<string>()
    let frontier = ['']
    while (frontier.length) {
        const nodes = await remote.call<SummaryNode[]>('sync.summary', requested, frontier)
        frontier = []
        for (const node of nodes) {
            if (mine.node(node.prefix).digest === node.digest) continue
            if (node.paths) {
                for (const [path, digest] of Object.entries(node.paths)) if (ok(path) && mine.digest(path) !== digest) differing.add(path)
            } else {
                for (const [digit, digest] of Object.entries(node.children ?? {})) {
                    if (mine.node(node.prefix + digit).digest !== digest) frontier.push(node.prefix + digit)
                }
            }
        }
    }
    if (!differing.size) return report

    // The versions this side lacks.
    const theirs = await remote.call<Record<string, string[]>>('sync.ids', requested, [...differing].sort())
    const want: Record<string, string[]> = {}
    for (const [path, ids] of Object.entries(theirs ?? {})) {
        // Ids name files here: anything but 64 hex digits is not asked for.
        if (!Array.isArray(ids)) continue
        const missing = ids.filter((id) => typeof id === 'string' && HEX64.test(id) && !mine.has(path, id))
        if (missing.length && ok(path)) want[path] = missing
    }
    if (!Object.keys(want).length) return report
    // Only what was asked for, at the paths it was asked for: a peer's
    // answer is not trusted to keep to the question.
    const answered = await remote.call<Record<string, FileVersion[]>>('sync.records', requested, want)
    const records: Record<string, FileVersion[]> = {}
    for (const [path, ids] of Object.entries(want)) {
        const asked = new Set(ids)
        const list = Array.isArray(answered?.[path]) ? answered[path] : []
        const kept = list.filter((v) => v && typeof v === 'object' && asked.has(v.id))
        if (kept.length) records[path] = kept
    }

    // A move's old path first, so a clean copy moves rather than being
    // written anew at its new path and deleted at its old one.
    const moving = (path: string) => (records[path] ?? []).some((v) => v.deleted && v.movedTo)
    const paths = Object.keys(records).sort((a, b) => Number(moving(b)) - Number(moving(a)) || (a < b ? -1 : 1))

    const size = Math.max(1, options.batch ?? 32)
    for (let i = 0; i < paths.length; i += size) {
        const group = paths.slice(i, i + size)
        const needed = new Set<string>()
        // The size each object should be, from the versions naming it: a
        // chunk past it, or a count it does not need, is refused.
        const sizes = new Map<string, number>()
        for (const path of group) {
            for (const v of records[path] ?? []) {
                if (v.deleted || typeof v.content !== 'string' || !HEX64.test(v.content) || !Number.isSafeInteger(v.size) || v.size < 0) continue
                if (await log.hasObject(v.content)) continue
                needed.add(v.content)
                sizes.set(v.content, Math.max(sizes.get(v.content) ?? 0, v.size))
            }
        }
        const objects = new Map<string, Uint8Array>()
        if (needed.size) {
            // Chunks reassembled per hash; anything not asked for, out of
            // order or of another count is dropped (the version then lacks
            // its bytes and is refused).
            const parts = new Map<string, { count: number; chunks: Uint8Array[] }>()
            const controller = new AbortController()
            for await (const item of remote.stream<[string, number, number, Uint8Array]>('sync.objects', [[...needed]], controller.signal)) {
                if (!Array.isArray(item)) continue
                const [content, index, count, bytes] = item
                if (typeof content !== 'string' || !needed.has(content) || !(bytes instanceof Uint8Array)) continue
                if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1) continue
                const size = sizes.get(content) ?? 0
                if (count !== Math.max(1, Math.ceil(size / CHUNK))) continue
                let part = parts.get(content)
                if (!part || index === 0) {
                    part = { count, chunks: [] }
                    parts.set(content, part)
                }
                if (part.count !== count || part.chunks.length !== index) continue
                const held = part.chunks.reduce((n, c) => n + c.length, 0)
                if (held + bytes.length > size) {
                    parts.delete(content)
                    continue
                }
                part.chunks.push(bytes)
                if (part.chunks.length === count) {
                    const whole = new Uint8Array(part.chunks.reduce((n, c) => n + c.length, 0))
                    let at = 0
                    for (const c of part.chunks) (whole.set(c, at), (at += c.length))
                    objects.set(content, whole)
                    parts.delete(content)
                }
            }
        }
        for (const path of group) {
            const result = await log.apply(path, records[path] ?? [], objects)
            if (result.applied.length) report.paths.push(path)
            report.applied += result.applied.length
            report.conflicts.push(...result.conflicts)
            for (const refusal of result.refused) {
                const entry = { ...refusal, at: path }
                report.refused.push(entry)
                options.onRefused?.(entry)
            }
        }
    }
    return report
}
