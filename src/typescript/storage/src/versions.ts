// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Every file's version log: who wrote what, on top of what.
 *
 * The files stay the truth; the log is a record beside them, in `.vault/`.
 * A version is a file's bytes (stored once, by their blake3 hash, in
 * `.vault/objects/`) and the versions it follows; its id is a hash over
 * both, so a revert to earlier bytes is a new version. A file's versions and
 * its head are kept under `.vault/versions/<path>/`.
 *
 * A write names the version it was made on: `put(path, base, bytes)` is
 * refused when `base` is no longer the file's head, and the refused bytes
 * are kept beside it as a conflict copy (`Note (conflict, 2026-09-23
 * 12.04).md`, the Syncthing and Obsidian Sync habit), so nobody's work is
 * lost and the conflict is a file anyone can open. A change made by
 * anything else (an editor, git) is taken for a version on the head it
 * replaced the moment the log looks at the file again.
 *
 * Versions are signed when the log is given a `Signer` (a device key); the
 * keys themselves are not this package's.
 *
 * ## What replication adds (RFC §3.1)
 *
 * A log is exchanged between replicas (`./sync`), and three records make
 * that possible without a coordinator:
 *
 * - A **tombstone** (`deleted: true`): a delete is a version too, so a
 *   peer learns of it rather than taking the missing file for one it has
 *   not been sent yet.
 * - A **move record** (`from` on the version at the new path, `movedTo` on
 *   the tombstone left at the old one): a peer moves its copy rather than
 *   deleting one file and creating another, and the history stays joined.
 * - The **tie-break**, a pure function of a path's versions, so replicas
 *   holding the same versions agree whatever order they arrived in: from
 *   the roots down, at every fork the child with the lowest id wins, except
 *   that a branch ending in a live version beats one ending only in
 *   deletes (an edit made concurrently with a delete survives it). The
 *   file is the leaf that walk reaches. Every other branch at every fork,
 *   if it ends in different live bytes, is kept beside the file as a
 *   conflict copy, named from the id of the branch's first version alone
 *   (`plan (conflict a1b2c3).md`), so every replica makes the same copy.
 *
 * The copy's own record is marked `derived`, kept in `<id>.local.json` and
 * never exchanged: each replica derives it again from the same versions.
 */
import { blake3 } from '@noble/hashes/blake3'
import { bytesToHex } from '@noble/hashes/utils'
import { applyBatch, walk, type VfsInterface, type VfsWrite } from './vfs.js'
import { basename, dirname, isHidden, joinPath, normalizePath } from './path.js'
import { Locks } from './lock.js'
import { defaultMerge, type Merge } from './merge.js'

export interface FileVersion {
    /** blake3 over the content hash, the parents and the path (and, for the
     *  kinds below, what makes them that kind): `versionId`. */
    id: string
    /** blake3 of the bytes; `read` finds them by it. Empty for a tombstone. */
    content: string
    /** The versions this one follows (one, or none for a file's first). */
    parents: string[]
    /** Where it was written. */
    path: string
    /** Milliseconds since the epoch. Not covered by the id or the signature. */
    time: number
    size: number
    /** The signer's id, when signed. */
    author?: string
    /** The signer's signature over `id`, base64. */
    signature?: string
    /** For a conflict copy, the file it lost to. */
    conflictOf?: string
    /** A tombstone: the file was deleted here (no bytes). */
    deleted?: true
    /** A move record: the file came here from `from`, with its parent's bytes. */
    from?: string
    /** On the tombstone a move leaves behind: where the file went. */
    movedTo?: string
    /** Derived by this replica from others' versions (a conflict copy's
     *  record): unsigned, and never exchanged. */
    derived?: true
}

export type PutResult =
    | { ok: true; version: FileVersion }
    /** Refused: `base` was not the head. The bytes are kept at `conflict.path`. */
    | { ok: false; head: FileVersion | null; conflict: { path: string; version: FileVersion } }

/** Signs versions: a device key, held wherever the environment keeps keys. */
export interface Signer {
    id: string
    sign(bytes: Uint8Array): Promise<Uint8Array>
}

/** Checks a signature made by a `Signer` whose id is `author`. */
export interface Verifier {
    verify(author: string, bytes: Uint8Array, signature: Uint8Array): boolean | Promise<boolean>
}

/** A version the log would not record, and why. */
export interface Refusal {
    version: FileVersion
    reason: string
}

/**
 * Whether a version may be recorded: a reason to refuse it, or nothing. Asked
 * of every version the log records, its own writes included, with the path
 * whose log it lands in (`at`; a moved file's earlier versions keep the path
 * they were written at). The vault's share policy is one (roles by path).
 */
export type Admit = (version: FileVersion, at: string) => string | null | undefined | Promise<string | null | undefined>

export interface VersionLogOptions {
    /** Where the log lives (default `.vault`). */
    dir?: string
    signer?: Signer
    /** Checks the signature of every signed version a replica sends. Without
     *  one, a replica's signatures are not checked: a signed version is
     *  trusted as an unsigned one is. */
    verifier?: Verifier
    /** Refuse versions a replica sends unsigned. Needs a `verifier`. */
    requireSignatures?: boolean
    admit?: Admit
    /** The merge made in place of a conflict copy where it applies
     *  (`merge.ts`): by default `defaultMerge` (doodles, a union of
     *  strokes); null for none, a copy for every conflict. */
    merge?: Merge | null
    /** The clock (tests). */
    now?: () => number
}

/** What applying a replica's versions to one path did. */
export interface ApplyResult {
    applied: FileVersion[]
    refused: Refusal[]
    /** Conflict copies made or brought up to date settling the path. */
    conflicts: { path: string; version: FileVersion }[]
    /** The path's head after (null: no file). */
    head: FileVersion | null
}

/** The error a write the log's `admit` refuses throws (`code` `EACCES`). */
export class RefusedError extends Error {
    readonly code = 'EACCES'
    constructor(readonly refusal: Refusal) {
        super(`Refused: ${refusal.version.path}: ${refusal.reason}`)
        this.name = 'RefusedError'
    }
}

const encoder = new TextEncoder()
const hash = (bytes: Uint8Array) => bytesToHex(blake3(bytes))

/**
 * A version's id, from what it says. A plain version's is what it always
 * was (`ezco-version`, content, path, parents), so logs written before the
 * other kinds existed keep their ids; a tombstone, a move and a derived
 * record add a line each, none of which can be mistaken for a parent id.
 */
export function versionId(version: Omit<FileVersion, 'id' | 'time' | 'size'>): string {
    const lines = ['ezco-version', version.content, version.path, ...version.parents]
    if (version.deleted) lines.push('deleted')
    if (version.from) lines.push(`from ${version.from}`)
    if (version.movedTo) lines.push(`to ${version.movedTo}`)
    if (version.derived) lines.push('derived')
    return hash(encoder.encode(lines.join('\n')))
}

/**
 * The name of a conflict copy of `path` for the losing version `id`: by
 * `who` at `when` (UTC) when given, `plan (alice, 2026-09-23 12.04
 * a1b2c3).md`, else by the id alone, `plan (conflict a1b2c3).md`. Nothing is
 * probed. A replicated copy is named by the id alone: a version's author and
 * time are not covered by its id, so two replicas that made the same version
 * (the same move, the same delete) hold one id with two authors, and only
 * the id names the copy alike on both.
 */
export function conflictCopyName(path: string, options: { id: string; when?: number; who?: string }): string {
    const clean = normalizePath(path)
    const name = basename(clean)
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    const id = options.id.slice(0, 6)
    const label = options.when === undefined ? `conflict ${id}` : `${options.who ?? 'conflict'}, ${stamp(options.when)} ${id}`
    return joinPath(dirname(clean), `${stem} (${label})${ext}`)
}

/**
 * A free name beside `path` for a copy of it that lost a write, for anything
 * that keeps one without a version to name it by (`plan (conflict,
 * 2026-09-23 12.04).md`, UTC; `who`, a signer's id, in place of `conflict`
 * when there is one; a number after the time when the name is taken). With
 * an `id`, it is `conflictCopyName`, and nothing is probed.
 */
export async function conflictCopyPath(fs: VfsInterface, path: string, options: { when?: number; who?: string; id?: string } = {}): Promise<string> {
    const when = options.when ?? Date.now()
    if (options.id) return conflictCopyName(path, { when, who: options.who, id: options.id })
    const clean = normalizePath(path)
    const name = basename(clean)
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    const who = options.who ?? 'conflict'
    for (let n = 1; ; n++) {
        const candidate = joinPath(dirname(clean), `${stem} (${who}, ${stamp(when)}${n > 1 ? ` ${n}` : ''})${ext}`)
        if (!(await fs.exists(candidate))) return candidate
    }
}

function stamp(when: number): string {
    const date = new Date(when)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}.${pad(date.getUTCMinutes())}`
}

/** A signer's id as a conflict copy names it: a key (hex, base64url)
 *  shortened to its first eight characters, a short name as it is. */
function shortWho(author: string | undefined): string | undefined {
    if (!author) return undefined
    return author.length > 16 ? author.slice(0, 8) : author
}

// ── The tie-break ────────────────────────────────────────────────────────────

/** Where a path's versions settle: the leaf the file is (null: none), and
 *  each losing branch, by its first version and the leaf it ends in. */
export interface Settled {
    leaf: FileVersion | null
    /** Each losing branch: its first version, the leaf it ends in, and the
     *  version it forked from (null: a root, the file made apart). */
    losers: { branch: FileVersion; tip: FileVersion; fork: FileVersion | null }[]
}

/**
 * The tie-break over a path's versions (derived records are left out). From
 * the roots (versions none of whose parents are here) down, at each fork the
 * children are taken by id, lowest first, and the first whose branch ends in
 * a live version wins (the lowest outright when none does). A pure function
 * of the set: replicas with the same versions settle alike, in whatever
 * order the versions came.
 */
export function settleVersions(versions: readonly FileVersion[]): Settled {
    const authored = versions.filter((v) => !v.derived)
    const ids = new Set(authored.map((v) => v.id))
    const ROOT = ''
    const children = new Map<string, FileVersion[]>()
    const under = (key: string) => {
        let list = children.get(key)
        if (!list) children.set(key, (list = []))
        return list
    }
    for (const v of authored) {
        const known = v.parents.filter((p) => ids.has(p))
        if (!known.length) under(ROOT).push(v)
        for (const p of new Set(known)) under(p).push(v)
    }
    for (const list of children.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1))
    const live = new Map<string, boolean>()
    const endsLive = (v: FileVersion, seen = new Set<string>()): boolean => {
        const known = live.get(v.id)
        if (known !== undefined) return known
        if (seen.has(v.id)) return false
        seen.add(v.id)
        const kids = children.get(v.id) ?? []
        const result = kids.length ? kids.some((k) => endsLive(k, seen)) : !v.deleted
        live.set(v.id, result)
        return result
    }
    const choose = (list: FileVersion[]) => list.find((v) => endsLive(v)) ?? list[0]
    const tip = (from: FileVersion): FileVersion => {
        const seen = new Set<string>()
        let v = from
        for (let kids = children.get(v.id); kids?.length && !seen.has(v.id); kids = children.get(v.id)) {
            seen.add(v.id)
            v = choose(kids)
        }
        return v
    }
    const byId = new Map(authored.map((v) => [v.id, v]))
    const losers: Settled['losers'] = []
    for (const [key, list] of children) {
        if (list.length < 2) continue
        const won = choose(list)
        const fork = byId.get(key) ?? null
        for (const branch of list) if (branch !== won) losers.push({ branch, tip: tip(branch), fork })
    }
    const roots = children.get(ROOT) ?? []
    return { leaf: roots.length ? tip(choose(roots)) : null, losers }
}

// ── The log ──────────────────────────────────────────────────────────────────

export class VersionLog {
    /** The filesystem the log and its files are in. */
    readonly fs: VfsInterface
    private readonly dir: string
    private readonly now: () => number
    private readonly merge: Merge | null
    private readonly locks = new Locks()
    private readonly listeners = new Set<(path: string) => void>()
    /** Paths a crash left between storing versions and settling. */
    private readonly recovered: Promise<void>

    constructor(
        fs: VfsInterface,
        private readonly options: VersionLogOptions = {},
    ) {
        if (options.requireSignatures && !options.verifier) throw new Error('VersionLog: requireSignatures needs a verifier')
        this.fs = fs
        this.dir = normalizePath(options.dir ?? '.vault')
        this.now = options.now ?? Date.now
        this.merge = options.merge === undefined ? defaultMerge : options.merge
        this.recovered = this.recover().catch(() => {})
    }

    /**
     * Whether the log keeps `path`'s versions: never a hidden path (its own
     * `.vault/`, `.git/`, `.settings/`, any dot-folder or dot-file), which
     * `put` refuses. A writer holding the log writes such a file straight
     * to `fs` instead (codeblock's `store`, the editor's saves).
     */
    keeps(path: string): boolean {
        const clean = normalizePath(path)
        return !!clean && !isHidden(clean)
    }

    /**
     * The file's current version: the log's head, or, when the file has
     * changed since, a new version for what is there now (on that head).
     * Null when the file does not exist. A missing file is not taken for a
     * delete (an editor saving by delete-then-rename, a store failing a
     * read): only `remove` records one. Null, too, for a path the log does
     * not keep (`keeps`): looking must not store a hidden file's text.
     */
    async head(path: string): Promise<FileVersion | null> {
        const clean = normalizePath(path)
        if (!this.keeps(clean)) return null
        await this.recovered
        return this.locks.run(clean, () => this.observe(clean))
    }

    /** The file's versions, newest first, back along first parents. A move
     *  record is left out (the versions either side of it say where the file
     *  was); a conflict copy's history continues into the file it lost to. */
    async history(path: string): Promise<FileVersion[]> {
        const clean = normalizePath(path)
        const out: FileVersion[] = []
        let next = (await this.head(clean))?.id ?? (await this.storedHead(clean))?.id
        let near: FileVersion | null = null
        const seen = new Set<string>()
        while (next && !seen.has(next)) {
            seen.add(next)
            const version = await this.find(next, [clean, near?.path, near?.conflictOf, near?.from])
            if (!version) break
            if (!version.from) out.push(version)
            near = version
            next = version.parents[0]
        }
        return out
    }

    /** Every version recorded in the path's log, derived ones included,
     *  by id. A deleted file's are still here: `history` starts at a head. */
    async versions(path: string): Promise<FileVersion[]> {
        const log = this.logPath(normalizePath(path))
        const names = await this.fs.readDir(log).catch(() => [])
        const out: FileVersion[] = []
        for (const [name] of names) {
            if (!name.endsWith('.json')) continue
            const json = await this.fs.readFile(joinPath(log, name)).catch(() => null)
            if (json) out.push(JSON.parse(json) as FileVersion)
        }
        return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    }

    /** The ids of the versions in the path's log that are exchanged with
     *  replicas (every one but the derived). */
    async ids(path: string): Promise<string[]> {
        const names = await this.fs.readDir(this.logPath(normalizePath(path))).catch(() => [])
        return names
            .map(([name]) => name)
            .filter((name) => name.endsWith('.json') && !name.endsWith('.local.json'))
            .map((name) => name.slice(0, -'.json'.length))
            .sort()
    }

    /** One version of the path's log, by id. */
    version(path: string, id: string): Promise<FileVersion | null> {
        return this.entry(normalizePath(path), id)
    }

    /** Every path with versions in the log (a deleted file's too), sorted.
     *  Hidden paths (a log written before they were refused) are left out. */
    async paths(): Promise<string[]> {
        return (await this.logsUnder('')).filter((path) => !isHidden(path))
    }

    /** A version's bytes. */
    async read(version: FileVersion | string): Promise<Uint8Array> {
        if (typeof version !== 'string' && version.deleted) throw new Error(`${version.path}: a tombstone has no bytes`)
        const content = typeof version === 'string' ? version : version.content
        return this.fs.readBytes(this.objectPath(content))
    }

    /** Whether the bytes with this hash are stored. */
    hasObject(content: string): Promise<boolean> {
        return this.fs.exists(this.objectPath(content))
    }

    /** Be told the path whenever its log changes (a version recorded, its
     *  head moved). Returns an unsubscribe. */
    subscribe(listener: (path: string) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    /**
     * Write `bytes` to `path` if `base` is its head (null: the file must not
     * exist). Otherwise nothing at `path` changes: the bytes go to a conflict
     * copy beside it, recorded as a version on `base`. A base the head only
     * moved from (a rename since) is still current. A file written where one
     * was deleted follows the delete. Throws a `RefusedError` when the log's
     * `admit` refuses the version, and for a hidden path (`.vault/…`, any
     * dot-folder), which the log never keeps.
     *
     * `base` may be a function of the head, asked inside the path's lock:
     * a writer that writes on whichever head it accepts (a live note's
     * render, on the last writer's render) names it there, so a head that
     * moves between reading it and writing makes no conflict copy.
     */
    async put(path: string, base: string | null | ((head: FileVersion | null) => string | null), bytes: Uint8Array | string): Promise<PutResult> {
        const clean = loggable(path)
        let data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes
        await this.recovered
        return this.locks.run(clean, async () => {
            const head = await this.observe(clean)
            if (typeof base === 'function') base = base(head)
            // A stale write the log's merge takes (a doodle drawn on while
            // a replica's strokes came in) is merged with the head and
            // written on it, rather than kept as a copy.
            if (head && !head.deleted && !(await this.isCurrent(clean, head, base))) {
                const baseVersion = base ? await this.entry(clean, base) : null
                const merged = await this.mergeBytes(clean, baseVersion, head, data)
                if (merged) {
                    data = merged
                    base = head.id
                }
            }
            const content = hash(data)
            if (!(await this.isCurrent(clean, head, base))) {
                const parents = base ? [base] : []
                // Named by the version it would have been, so the name is
                // a function of the losing write.
                const lost = versionId({ content, path: clean, parents })
                const copy = conflictCopyName(clean, { when: this.now(), who: shortWho(this.options.signer?.id), id: lost })
                const version = await this.make({ path: copy, content, size: data.length, parents, conflictOf: clean })
                await this.admitOwn(version)
                // The copy and its log in one commit (`applyBatch`).
                await applyBatch(this.fs, [...folderOf(copy), { op: 'write', path: copy, data }, ...(await this.storeWrites(version, data, { head: true }))])
                this.emit(copy)
                return { ok: false, head, conflict: { path: copy, version } }
            }
            if (head && head.content === content) return { ok: true, version: head }
            const parents = head ? [head.id] : await this.parentsForNew(clean)
            const version = await this.make({ path: clean, content, size: data.length, parents })
            await this.admitOwn(version)
            // The file, its bytes' object, the version and the head in one
            // commit where the store has transactions (IndexedDB), so an
            // append costs one; elsewhere the same writes in this order, the
            // file first (a crash after it leaves a change `observe` takes
            // up as a version on the old head).
            await applyBatch(this.fs, [...folderOf(clean), { op: 'write', path: clean, data }, ...(await this.storeWrites(version, data, { head: true }))])
            this.emit(clean)
            return { ok: true, version }
        })
    }

    /**
     * The file (or folder) at `from` moved to `to`: its history follows, and
     * a move record says so (a version at `to` with `from`, the same bytes
     * and the moved head for parent, and a tombstone at `from` with
     * `movedTo`), so a replica moves its copy too. A log already at `to` is
     * one a file removed outside the vault left behind: it is closed with a
     * tombstone, and the moved versions join it.
     *
     * Every record is made and admitted first: a move the log's `admit`
     * refuses throws and changes nothing. Then `rename`, when given, moves
     * the file itself while the log holds both paths, so nothing reading
     * either in between sees a file without its log; if it fails, nothing
     * has changed either.
     */
    async move(from: string, to: string, options: { rename?: () => Promise<void> } = {}): Promise<void> {
        const source = loggable(from)
        const target = loggable(to)
        if (source === target) return void (await options.rename?.())
        await this.recovered
        const sources = await this.logsUnder(source)
        const taken = await this.logsUnder(target)
        const pairs = sources.map((path) => [path, target + path.slice(source.length)] as const)
        const keys = [source, target, ...sources, ...taken, ...pairs.map(([, b]) => b)]
        await this.locks.runAll(keys, async () => {
            // The records, made and admitted before anything moves.
            const retired: FileVersion[] = []
            for (const path of taken) {
                const stored = await this.storedHead(path)
                if (stored) retired.push(await this.make({ path, content: '', size: 0, parents: [stored.id], deleted: true }))
            }
            const moves: { a: string; b: string; moved?: FileVersion; left?: FileVersion }[] = []
            for (const [a, b] of pairs) {
                const head = await this.storedHead(a)
                if (!head) {
                    moves.push({ a, b })
                    continue
                }
                const moved = await this.make({ path: b, content: head.content, size: head.size, parents: [head.id], from: a })
                const left = await this.make({ path: a, content: '', size: 0, parents: [head.id], deleted: true, movedTo: b })
                moves.push({ a, b, moved, left })
            }
            for (const version of [...retired, ...moves.flatMap((m) => (m.moved ? [m.moved, m.left!] : []))]) await this.admitOwn(version)

            await options.rename?.()
            for (const gone of retired) {
                await this.store(gone, null, {})
                await this.clearHead(gone.path)
                if (gone.path !== target) await this.resettle(gone.path)
                this.emit(gone.path)
            }
            // A file that arrives with no log starts one of its own, rather
            // than following the delete of the log it replaced.
            if (!pairs.length && retired.some((gone) => gone.path === target) && (await this.fs.exists(target))) {
                const bytes = await this.fs.readBytes(target)
                const fresh = await this.make({ path: target, content: hash(bytes), size: bytes.length, parents: [] })
                if (!(await this.refusal(fresh, target))) {
                    await this.store(fresh, bytes, { head: true })
                    this.emit(target)
                }
            }
            for (const { a, b, moved, left } of moves) {
                await this.moveRecords(a, b)
                if (moved && left) {
                    await this.store(moved, null, { head: true })
                    await this.store(left, null, {})
                    this.emit(a)
                }
                // The moved versions may hold a fork the new path's log has
                // not settled: every replica settles it the same way.
                await this.resettle(b)
                this.emit(b)
            }
        })
    }

    /**
     * The file (a folder: every file under it) deleted: a tombstone on its
     * head, so its history ends with the delete and a replica deletes it too.
     * Its versions and bytes stay; a file written there again follows the
     * tombstone.
     */
    async remove(path: string): Promise<void> {
        await this.recovered
        for (const file of await this.logsUnder(loggable(path))) {
            await this.locks.run(file, () => this.retire(file))
        }
    }

    /**
     * Versions a replica sent for `path`, applied as a write here would be:
     * under the path's lock, after taking a change made outside the log for a
     * version, each checked (its id, its bytes, its signature, `admit`) and
     * refused if it fails or follows one refused (now or before: a refusal is
     * remembered until the version is admitted). Then the path is settled by
     * the tie-break (`settleVersions`): the leaf it reaches is written to the
     * file, and every losing branch that ends in other bytes is kept in its
     * conflict copy. A tombstone a move left takes the file to where it went
     * when this replica's file is the one that moved and nothing is there.
     * Nothing is applied to a hidden path.
     */
    async apply(path: string, incoming: FileVersion[], objects: ReadonlyMap<string, Uint8Array> = new Map()): Promise<ApplyResult> {
        const clean = normalizePath(path)
        await this.recovered
        if (!clean || isHidden(clean)) {
            return { applied: [], refused: incoming.map((version) => ({ version, reason: 'the log keeps no hidden path' })), conflicts: [], head: null }
        }
        const moves = incoming
            .filter((v) => v.deleted && v.movedTo && !v.derived)
            .map((v) => normalizePath(v.movedTo!))
            .filter((to) => to && !isHidden(to))
        return this.locks.runAll([clean, ...moves], async () => {
            const before = await this.observe(clean)
            const result: ApplyResult = { applied: [], refused: [], conflicts: [], head: before }
            const refused = new Set<string>()
            const valid: { version: FileVersion; bytes: Uint8Array | null }[] = []
            for (const version of parentsFirst(incoming.filter((v) => v && typeof v === 'object'))) {
                // A malformed version is refused before any of it reaches a
                // path (its id names files), and is not remembered.
                if (!wellFormed(version)) {
                    result.refused.push({ version, reason: 'it is not a well-formed version' })
                    continue
                }
                if (await this.has(clean, version.id)) continue
                const bytes = version.deleted ? null : (objects.get(version.content) ?? null)
                const reason = await this.check(version, clean, bytes, refused)
                if (reason) {
                    refused.add(version.id)
                    result.refused.push({ version, reason })
                    // Only a version that is what its id says is remembered:
                    // a forged id must not name a file, nor hold back the
                    // real version with that id.
                    if (versionId(version) === version.id) await this.remember(version, reason)
                    continue
                }
                valid.push({ version, bytes })
            }
            if (!valid.length) return result
            // Journalled: a crash between storing and settling is settled
            // when the log next opens.
            const journal = this.journalPath(clean)
            await this.ensureDir(dirname(journal))
            await this.fs.writeFile(journal, clean)
            for (const { version, bytes } of valid) {
                await this.store(version, bytes, { at: clean })
                await this.forget(version.id)
                result.applied.push(version)
            }
            const head = await this.settle(clean, before, result)
            await this.fs.unlink(journal).catch(() => {})
            result.head = head
            this.emit(clean)
            return result
        })
    }

    // ── Records ──────────────────────────────────────────────────────────────

    private logPath(path: string): string {
        return joinPath(this.dir, 'versions', path)
    }

    private objectPath(content: string): string {
        return joinPath(this.dir, 'objects', content.slice(0, 2), content)
    }

    private journalPath(path: string): string {
        return joinPath(this.dir, 'settling', hash(encoder.encode(path)))
    }

    private refusedPath(id: string): string {
        return joinPath(this.dir, 'refused', id)
    }

    /** Settle every path a crash left journalled. */
    private async recover(): Promise<void> {
        const dir = joinPath(this.dir, 'settling')
        const names = await this.fs.readDir(dir).catch(() => [])
        for (const [name] of names) {
            const file = joinPath(dir, name)
            const path = normalizePath(await this.fs.readFile(file).catch(() => ''))
            if (path && !isHidden(path)) {
                await this.locks.run(path, () => this.resettle(path))
            }
            await this.fs.unlink(file).catch(() => {})
        }
    }

    private async storedHead(path: string): Promise<FileVersion | null> {
        const id = await this.fs.readFile(joinPath(this.logPath(path), 'HEAD')).catch(() => null)
        return id ? this.entry(path, id.trim()) : null
    }

    private async entry(path: string, id: string): Promise<FileVersion | null> {
        const log = this.logPath(path)
        const json =
            (await this.fs.readFile(joinPath(log, `${id}.json`)).catch(() => null)) ??
            (await this.fs.readFile(joinPath(log, `${id}.local.json`)).catch(() => null))
        return json ? (JSON.parse(json) as FileVersion) : null
    }

    /** A version looked for in each of `paths`' logs, in order. */
    private async find(id: string, paths: (string | undefined)[]): Promise<FileVersion | null> {
        for (const path of new Set(paths.filter((p): p is string => !!p))) {
            const found = await this.entry(path, id)
            if (found) return found
        }
        return null
    }

    private async has(path: string, id: string): Promise<boolean> {
        const log = this.logPath(path)
        return (await this.fs.exists(joinPath(log, `${id}.json`))) || (await this.fs.exists(joinPath(log, `${id}.local.json`)))
    }

    /** Paths with a log at `path` or under it. */
    private async logsUnder(path: string): Promise<string[]> {
        const root = this.logPath(path)
        if (!(await this.fs.exists(root))) return []
        const found = new Set<string>()
        const prefix = `${joinPath(this.dir, 'versions')}/`
        for await (const file of walk(this.fs, root)) {
            const clean = normalizePath(file)
            if (!clean.endsWith('.json') && basename(clean) !== 'HEAD') continue
            found.add(dirname(clean).slice(prefix.length))
        }
        return [...found].sort()
    }

    /** The head, after taking what is on disk now for a version if it
     *  differs. A version `admit` refuses is not recorded, and the head
     *  stays as it was. */
    private async observe(path: string): Promise<FileVersion | null> {
        const stored = await this.storedHead(path)
        const bytes = (await this.fs.exists(path)) ? await this.fs.readBytes(path).catch(() => null) : null
        if (!bytes) return null
        const content = hash(bytes)
        if (stored && stored.content === content) return stored
        const parents = stored ? [stored.id] : await this.parentsForNew(path)
        const version = await this.make({ path, content, size: bytes.length, parents })
        if (await this.refusal(version, path)) return stored
        await this.store(version, bytes, { head: true })
        this.emit(path)
        return version
    }

    /** The parents of a file written where the log has no head: the
     *  delete it follows, if the path's versions settle on one. */
    private async parentsForNew(path: string): Promise<string[]> {
        const { leaf } = settleVersions(await this.versions(path))
        return leaf?.deleted ? [leaf.id] : []
    }

    /** Whether a write on `base` is a write on `head`: it is, or `head` only
     *  moved the file since. */
    private async isCurrent(path: string, head: FileVersion | null, base: string | null): Promise<boolean> {
        if ((head?.id ?? null) === base) return true
        let version = head
        const seen = new Set<string>()
        while (version?.from && !seen.has(version.id)) {
            seen.add(version.id)
            if (version.parents[0] === base) return true
            version = await this.entry(path, version.parents[0])
        }
        return false
    }

    /** A version of this replica's, with its id, time and signature. */
    private async make(fields: Omit<FileVersion, 'id' | 'time'>): Promise<FileVersion> {
        const version: FileVersion = { id: versionId(fields), ...fields, time: this.now() }
        const signer = this.options.signer
        if (signer && !version.derived) {
            version.author = signer.id
            version.signature = toBase64(await signer.sign(encoder.encode(version.id)))
        }
        return version
    }

    private async refusal(version: FileVersion, at: string): Promise<string | null> {
        return (await this.options.admit?.(version, at)) || null
    }

    private async admitOwn(version: FileVersion): Promise<void> {
        const reason = await this.refusal(version, version.path)
        if (reason) throw new RefusedError({ version, reason })
    }

    /** Why a replica's version cannot be recorded at `path`, or null. */
    private async check(version: FileVersion, path: string, bytes: Uint8Array | null, refused: Set<string>): Promise<string | null> {
        if (version.derived) return 'a derived record is not exchanged'
        if (typeof version.path !== 'string' || isHidden(version.path)) return 'the log keeps no hidden path'
        for (const named of [version.movedTo, version.from]) {
            if (named !== undefined && (typeof named !== 'string' || !normalizePath(named) || isHidden(named))) return 'the log keeps no hidden path'
        }
        if (versionId(version) !== version.id) return 'its id does not match what it says'
        for (const parent of version.parents) {
            if (refused.has(parent) || (await this.fs.exists(this.refusedPath(parent)))) return 'it follows a refused version'
        }
        if (!version.deleted) {
            const present = bytes ? hash(bytes) === version.content : await this.hasObject(version.content)
            if (!present) return 'its bytes are missing'
        }
        if (version.signature) {
            const verifier = this.options.verifier
            if (verifier && !(version.author && (await verifier.verify(version.author, encoder.encode(version.id), fromBase64(version.signature))))) {
                return 'its signature does not verify'
            }
        } else if (this.options.requireSignatures) {
            return 'it is not signed'
        }
        return this.refusal(version, path)
    }

    /** A refused version remembered, so what follows it is held back too
     *  until it is admitted (a replica offers it again next time). */
    private async remember(version: FileVersion, reason: string): Promise<void> {
        if (!HEX64.test(version.id)) return
        const file = this.refusedPath(version.id)
        await this.ensureDir(dirname(file))
        await this.fs.writeFile(file, JSON.stringify({ path: version.path, reason }))
    }

    private async forget(id: string): Promise<void> {
        const file = this.refusedPath(id)
        if (await this.fs.exists(file)) await this.fs.unlink(file)
    }

    /** Record `version` in the log of `at` (its own path's unless a
     *  replica's versions are applied elsewhere), bytes first when given. */
    private async store(version: FileVersion, bytes: Uint8Array | null, options: { head?: boolean; at?: string }): Promise<void> {
        await applyBatch(this.fs, await this.storeWrites(version, bytes, options))
    }

    /** What recording `version` writes (`store`), as one batch: the bytes'
     *  object when not stored yet, the version, the head. */
    private async storeWrites(version: FileVersion, bytes: Uint8Array | null, { head = false, at = version.path }: { head?: boolean; at?: string }): Promise<VfsWrite[]> {
        const writes: VfsWrite[] = []
        if (bytes && !version.deleted) {
            const object = this.objectPath(version.content)
            if (!(await this.fs.exists(object))) writes.push(...folderOf(object), { op: 'write', path: object, data: bytes })
        }
        const log = this.logPath(at)
        writes.push({ op: 'mkdir', path: log })
        writes.push({ op: 'write', path: joinPath(log, `${version.id}${version.derived ? '.local' : ''}.json`), data: JSON.stringify(version) })
        if (head) writes.push({ op: 'write', path: joinPath(log, 'HEAD'), data: version.id })
        return writes
    }

    private async clearHead(path: string): Promise<void> {
        const head = joinPath(this.logPath(path), 'HEAD')
        if (await this.fs.exists(head)) await this.fs.unlink(head)
    }

    /** A log left behind (or a file deleted): a tombstone on its head. */
    private async retire(path: string): Promise<void> {
        const stored = await this.storedHead(path)
        if (!stored) return
        const gone = await this.make({ path, content: '', size: 0, parents: [stored.id], deleted: true })
        await this.admitOwn(gone)
        await this.store(gone, null, {})
        await this.clearHead(path)
        // A delete can hand the file to a branch that lost to the one
        // deleted: the tie-break says which, as it does on every replica.
        await this.resettle(path)
        this.emit(path)
    }

    /** Every record of `a`'s log into `b`'s: the folder renamed when `b` has
     *  none, else file by file (no store renames a folder onto one that
     *  exists, and none can remove one, so the emptied folder stays). */
    private async moveRecords(a: string, b: string): Promise<void> {
        const source = this.logPath(a)
        const target = this.logPath(b)
        if (!(await this.fs.exists(target))) {
            await this.ensureDir(dirname(target))
            await this.fs.rename(source, target)
            return
        }
        for (const [name] of await this.fs.readDir(source)) {
            if (name === 'HEAD') {
                await this.fs.unlink(joinPath(source, name))
                continue
            }
            await this.fs.rename(joinPath(source, name), joinPath(target, name))
        }
    }

    /**
     * Settle `path` by the tie-break, then make the file and the conflict
     * copies what it says. A change on disk the log could not record
     * (`admit` refused it) is kept beside the file, unrecorded, rather than
     * written over.
     */
    private async settle(path: string, before: FileVersion | null, result: ApplyResult): Promise<FileVersion | null> {
        await this.mergeForks(path)
        const { leaf, losers } = settleVersions(await this.versions(path))
        const head = leaf && !leaf.deleted ? leaf : null
        // The copies the versions call for, and only those: one a branch
        // no longer needs (it won, it ended in a delete, it came to the
        // winner's bytes) goes, unless someone has edited it since.
        const wanted = new Set<string>()
        for (const { branch, tip } of losers) {
            if (tip.deleted || tip.content === head?.content) continue
            const copy = await this.keepCopy(path, branch, tip)
            if (copy.path) wanted.add(copy.path)
            if (copy.made) result.conflicts.push(copy.made)
        }
        const list = joinPath(this.logPath(path), 'COPIES')
        const kept = JSON.parse((await this.fs.readFile(list).catch(() => null)) ?? '[]') as string[]
        for (const old of kept) if (!wanted.has(old)) await this.dropCopy(old)
        if (wanted.size || kept.length) {
            await this.ensureDir(this.logPath(path))
            await this.fs.writeFile(list, JSON.stringify([...wanted].sort()))
        }
        if ((before?.id ?? null) === (head?.id ?? null)) return head
        const disk = (await this.fs.exists(path)) ? await this.fs.readBytes(path).catch(() => null) : null
        const onDisk = disk ? hash(disk) : null
        if (disk && onDisk !== (before?.content ?? null) && onDisk !== head?.content) {
            const when = this.now()
            await this.fs.writeBytes(conflictCopyName(path, { when, who: shortWho(this.options.signer?.id), id: onDisk! }), disk)
        }
        if (head) {
            if (onDisk !== head.content) {
                await this.ensureDir(dirname(path))
                await this.fs.writeBytes(path, await this.read(head))
            }
            await this.fs.writeFile(joinPath(this.logPath(path), 'HEAD'), head.id)
            return head
        }
        await this.clearHead(path)
        if (!disk) return head
        const move = result.applied.find((v) => v.deleted && v.movedTo && before && v.parents[0] === before.id)
        if (move && onDisk === before?.content && (await this.adopt(path, move))) return head
        await this.fs.unlink(path)
        return head
    }

    /**
     * Merge the forks the log's `merge` takes (merge.ts), before any copy
     * is made: for each losing branch ending in other live bytes than the
     * leaf, a version on both (its parents the leaf and the branch's tip,
     * sorted, so the version's id is the same on every replica that makes
     * it) holding the merge of the two over the version they forked from;
     * settled again until no fork is left that the merge takes. The merge
     * is then the leaf, and the losing branch ends in it: no copy. A merge
     * `admit` refuses (a replica that may not write the path) is not made,
     * and the copy stands. The merge is a version like any write, signed
     * and exchanged; a replica making the same one finds it recorded.
     */
    private async mergeForks(path: string): Promise<void> {
        if (this.merge === null) return
        const tried = new Set<string>()
        // Bounded: each round merges one fork, and a log has few.
        for (let round = 0; round < 32; round++) {
            const { leaf, losers } = settleVersions(await this.versions(path))
            if (!leaf || leaf.deleted) return
            let made = false
            for (const { tip, fork } of losers) {
                if (tip.deleted || tip.content === leaf.content) continue
                const parents = [leaf.id, tip.id].sort()
                if (tried.has(parents.join())) continue
                tried.add(parents.join())
                const bytes = await this.mergeBytes(path, fork, leaf, null, tip)
                if (!bytes) continue
                const version = await this.make({ path, content: hash(bytes), size: bytes.length, parents })
                if (await this.refusal(version, path)) continue
                if (!(await this.has(path, version.id))) await this.store(version, bytes, { at: path })
                made = true
                break
            }
            if (!made) return
        }
    }

    /** The log's merge of `theirs` (a version, or bytes) into `ours` over
     *  `base` (a deleted or missing base: none), or null. */
    private async mergeBytes(path: string, base: FileVersion | null, ours: FileVersion, theirsBytes: Uint8Array | null, theirs?: FileVersion): Promise<Uint8Array | null> {
        if (!this.merge) return null
        const read = (v: FileVersion) => this.read(v).catch(() => null)
        const mine = await read(ours)
        const other = theirsBytes ?? (theirs ? await read(theirs) : null)
        if (!mine || !other) return null
        const fork = base && !base.deleted ? await read(base) : null
        try {
            return (await this.merge(path, { base: fork, ours: mine, theirs: other })) ?? null
        } catch {
            // A merge that fails is no merge: the copy stands.
            return null
        }
    }

    /**
     * The conflict copy of a losing branch, brought up to the leaf the branch
     * ends in: named from the branch's first version, its record derived (so
     * the same on every replica). A copy someone has since edited is theirs,
     * and left alone.
     */
    private async keepCopy(path: string, branch: FileVersion, tip: FileVersion): Promise<{ path: string | null; made?: { path: string; version: FileVersion } }> {
        const copyPath = conflictCopyName(path, { id: branch.id })
        if (isHidden(copyPath)) return { path: null }
        const record = await this.make({ path: copyPath, content: tip.content, size: tip.size, parents: [tip.id], conflictOf: path, derived: true })
        return this.locks.run(copyPath, async () => {
            if ((await this.storedHead(copyPath))?.id === record.id) return { path: copyPath }
            // Taken over by an edit: theirs now, and no longer this path's.
            if ((await this.ids(copyPath)).length) return { path: null }
            for (const old of await this.versions(copyPath)) {
                if (old.derived) await this.fs.unlink(joinPath(this.logPath(copyPath), `${old.id}.local.json`)).catch(() => {})
            }
            await this.ensureDir(dirname(copyPath))
            await this.fs.writeBytes(copyPath, await this.read(tip))
            await this.store(record, null, { head: true })
            this.emit(copyPath)
            return { path: copyPath, made: { path: copyPath, version: record } }
        })
    }

    /** A conflict copy the versions no longer call for, removed, unless
     *  someone has edited it (then it is theirs). */
    private async dropCopy(copyPath: string): Promise<void> {
        await this.locks.run(copyPath, async () => {
            if ((await this.ids(copyPath)).length) return
            const head = await this.storedHead(copyPath)
            if (head && (await this.fs.exists(copyPath))) {
                const bytes = await this.fs.readBytes(copyPath).catch(() => null)
                // Changed on disk and not yet recorded: left alone too.
                if (bytes && hash(bytes) === head.content) await this.fs.unlink(copyPath)
            }
            for (const old of await this.versions(copyPath)) {
                if (old.derived) await this.fs.unlink(joinPath(this.logPath(copyPath), `${old.id}.local.json`)).catch(() => {})
            }
            await this.clearHead(copyPath)
            this.emit(copyPath)
        })
    }

    /** Settle `path` as it stands (its log changed by a move, not an apply). */
    private async resettle(path: string): Promise<void> {
        const before = await this.storedHead(path)
        await this.settle(path, before, { applied: [], refused: [], conflicts: [], head: before })
    }

    /** Follow a replica's move: the file and its log go where its tombstone
     *  says, when nothing is there yet. */
    private async adopt(path: string, tombstone: FileVersion): Promise<boolean> {
        const to = normalizePath(tombstone.movedTo!)
        if (!to || isHidden(to)) return false
        if ((await this.storedHead(to)) || (await this.fs.exists(to))) return false
        await this.ensureDir(dirname(to))
        await this.fs.rename(path, to)
        // The versions it had, not the tombstone: the move record itself
        // arrives with `to`'s log.
        for (const version of await this.versions(path)) {
            if (version.deleted || version.derived || (await this.has(to, version.id))) continue
            await this.store(version, null, { at: to })
        }
        await this.fs.writeFile(joinPath(this.logPath(to), 'HEAD'), tombstone.parents[0])
        await this.resettle(to)
        this.emit(to)
        return true
    }

    private emit(path: string): void {
        for (const listener of this.listeners) {
            try {
                listener(path)
            } catch {
                // A listener's failure is its own.
            }
        }
    }

    private async ensureDir(path: string): Promise<void> {
        if (path && !(await this.fs.exists(path))) await this.fs.mkdir(path, { recursive: true })
    }
}

/** The folder `path` is in, made in a batch before it (none at the root). */
function folderOf(path: string): VfsWrite[] {
    const parent = dirname(path)
    return parent ? [{ op: 'mkdir', path: parent }] : []
}

/** An id, a content hash: 64 hex digits. */
export const HEX64 = /^[0-9a-f]{64}$/

/** Whether a replica's version has the shape of one: every id and hash 64
 *  hex digits (they name files), the rest of the right types. */
function wellFormed(v: FileVersion): boolean {
    return (
        typeof v.id === 'string' &&
        HEX64.test(v.id) &&
        Array.isArray(v.parents) &&
        v.parents.every((p) => typeof p === 'string' && HEX64.test(p)) &&
        typeof v.content === 'string' &&
        (v.deleted ? v.content === '' : HEX64.test(v.content)) &&
        typeof v.path === 'string' &&
        typeof v.time === 'number' &&
        typeof v.size === 'number' &&
        (v.author === undefined || typeof v.author === 'string') &&
        (v.signature === undefined || typeof v.signature === 'string') &&
        (v.movedTo === undefined || typeof v.movedTo === 'string') &&
        (v.from === undefined || typeof v.from === 'string') &&
        (v.conflictOf === undefined || typeof v.conflictOf === 'string')
    )
}

/** `path`, normalized, if the log may keep it: never the root, never a
 *  hidden path (its own `.vault/`, `.git/`, any dot-folder or dot-file). */
function loggable(path: string): string {
    const clean = normalizePath(path)
    if (!clean || isHidden(clean)) {
        throw Object.assign(new Error(`The version log keeps no hidden path: '${path}'`), { code: 'EINVAL' })
    }
    return clean
}

/** Versions ordered so each comes after any of its parents among them. */
function parentsFirst(versions: FileVersion[]): FileVersion[] {
    const byId = new Map(versions.map((v) => [v.id, v]))
    const out: FileVersion[] = []
    const done = new Set<string>()
    const visit = (v: FileVersion, path: Set<string>) => {
        if (done.has(v.id) || path.has(v.id)) return
        path.add(v.id)
        for (const p of v.parents) {
            const parent = byId.get(p)
            if (parent) visit(parent, path)
        }
        done.add(v.id)
        out.push(v)
    }
    for (const v of [...versions].sort((a, b) => (a.id < b.id ? -1 : 1))) visit(v, new Set())
    return out
}

export function toBase64(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
}

export function fromBase64(text: string): Uint8Array {
    const binary = atob(text)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
}
