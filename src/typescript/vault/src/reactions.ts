// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Reactions: a statement by an identity about a document or one of its
 * references (an emoji), kept as per-identity state rather than as a
 * document. `Vault.reactions` implements `Reactions`.
 *
 * Each identity's reactions are one file in the vault's state directory,
 * `.vault/state/<identity>/reactions.jsonl`, one JSON object per line:
 *
 *     {"at":"2026-09-26T14:02Z","doc":"Plan.md","ref":"Plan#:~:text=ship%20it","emoji":"👍"}
 *
 * except reactions on a **comment** (a document under `comments/`, and so
 * a ✅ resolving one): those are in the comment's own folder,
 * `comments/<note>/<identity>.reactions.jsonl`, the same lines, so they
 * travel with the comments wherever the folder does (a share covers the
 * documents of its note's comment folder: m5-share-coverage.md). The
 * state file would publish an identity's reactions on every note. Ones
 * made in the state file before are still read, and a toggle takes one out
 * where it is.
 *
 * `ref` is the reference's link as `formatWikilink` writes it, without the
 * brackets or an alias (`referenceKey`), or null for the document itself. The identity
 * is the folder's name (`[A-Za-z0-9_.-]+`). Reading takes in every
 * identity's file; toggling rewrites the identity's own.
 */
import { FileType, Locks, joinPath, normalizePath, type VfsInterface } from '@joinezco/storage'
import { formatWikilink, type Wikilink } from './links/syntax.js'

export interface ReactionTarget {
    /** The document, a vault path. */
    doc: string
    /** The reference's link as `referenceKey` writes it (`Plan#:~:text=…`);
     *  null for the document itself. */
    ref: string | null
}

export interface Reaction {
    /** The identity that made it. */
    by: string
    /** UTC, ISO 8601 to the second: `2026-09-26T14:02:05Z` (to the minute before m5). */
    at: string
    to: ReactionTarget
    emoji: string
}

export interface Reactions {
    /** The identity reactions are made as (null: read-only). */
    identity: string | null
    /** Every identity's reactions on `doc` and on its references. */
    on(doc: string): Promise<Reaction[]>
    /** Add the identity's `emoji` on `to`, or take it away if it is there. */
    toggle(to: ReactionTarget, emoji: string): Promise<void>
    /** In one write: take the identity's `remove` emoji off `to`, and put
     *  `emoji` on anew (now, the latest of its marks): a resolution or a
     *  reopening. */
    mark?(to: ReactionTarget, emoji: string, remove: string[]): Promise<void>
    /** Be told when the answers above may have changed. */
    subscribe?(listener: () => void): () => void
}

export interface ReactionsOptions {
    /** The vault's state directory (default `.vault`); reactions live under
     *  `state/` in it. */
    dir?: string
    /** The identity to react as; none makes the store read-only. */
    identity?: string | null
    /** The clock (tests). */
    now?: () => number
    /** How a comment folder's reactions file is written (default the
     *  filesystem): a vault writes it through its version log, a share's
     *  replica through the share's, so it replicates. */
    write?: (path: string, text: string) => Promise<void>
    /** The device key the folder files are written under (the version
     *  log's signer): a comment folder's reactions file is named by the
     *  identity and the key, `<identity>.<key>.reactions.jsonl`, and a
     *  share admits it only from that key, so no one writes reactions in
     *  another's name. None: `<identity>.reactions.jsonl` (no share). */
    key?: string | null
    /** Keep comment folders' reactions as read until told they changed
     *  (\`invalidate\`): only for a store whose changes are watched. */
    cacheFolders?: boolean
}

/** The comment folder a reaction on `doc` is kept in, or null when `doc`
 *  is no comment (its reactions are per-identity state). */
export function reactionFolderOf(doc: string): string | null {
    const clean = normalizePath(doc)
    if (!clean.startsWith('comments/')) return null
    const slash = clean.lastIndexOf('/')
    return clean.slice(0, slash + 1)
}

/** Where `identity`'s reactions on the comments in `folder` are kept. */
export const reactionFileOf = (folder: string, identity: string, key: string | null = null) => `${folder}${identity}${key ? `.${key}` : ''}.reactions.jsonl`
/** A folder's reactions file: the identity, and the key it was written
 *  under (43 characters of base64url: an Ed25519 public key). */
export const REACTIONS_FILE = /^([A-Za-z0-9_.-]+?)(?:\.([A-Za-z0-9_-]{43}))?\.reactions\.jsonl$/

export const IDENTITY = /^[A-Za-z0-9_.-]+$/

/** A reference's link as reactions name it: `formatWikilink` without the
 *  brackets or the alias (`Plan#:~:text=ship%20it`), so a reference keeps
 *  its reactions however its link is displayed. */
export function referenceKey(link: Wikilink): string {
    return formatWikilink({ ...link, alias: null }).slice(2, -2)
}

/** A reaction's time, as the file writes it: UTC to the second. */
export function reactionTime(now: number = Date.now()): string {
    // To the second: a resolution and a reopening a moment apart are told
    // apart by it (a line written to the minute before still reads).
    return `${new Date(now).toISOString().slice(0, 19)}Z`
}

interface Line {
    at: string
    doc: string
    ref: string | null
    emoji: string
}

export class ReactionStore implements Reactions {
    readonly identity: string | null
    private readonly dir: string
    private readonly now: () => number
    private readonly write: (path: string, text: string) => Promise<void>
    private readonly key: string | null
    private readonly cacheFolders: boolean
    /** Each identity's reactions as last read (null: read and not there). */
    private readonly cache = new Map<string, Line[]>()
    /** Each comment folder's reactions files as last read, by identity:
     *  a thread's every message asks for its folder, which is read once
     *  until something in it changes (\`invalidate\`, a toggle here). */
    private readonly folders = new Map<string, Promise<{ by: string; lines: Line[] }[]>>()
    private readonly locks = new Locks()
    private readonly listeners = new Set<() => void>()

    constructor(
        private readonly fs: VfsInterface,
        options: ReactionsOptions = {},
    ) {
        const identity = options.identity ?? null
        if (identity !== null && !IDENTITY.test(identity)) throw new Error(`Not an identity: ${JSON.stringify(identity)} (allowed: A-Z a-z 0-9 _ . -)`)
        this.identity = identity
        this.dir = joinPath(normalizePath(options.dir ?? '.vault'), 'state')
        this.now = options.now ?? Date.now
        this.write = options.write ?? ((path, text) => this.fs.writeFile(path, text))
        this.key = options.key ?? null
        this.cacheFolders = options.cacheFolders ?? false
    }

    /** Where every identity's state lives (`.vault/state`). */
    get stateDir(): string {
        return this.dir
    }

    async on(doc: string): Promise<Reaction[]> {
        const clean = normalizePath(doc)
        const out: Reaction[] = []
        for (const identity of await this.identities()) {
            for (const line of await this.read(identity)) {
                if (line.doc === clean) out.push({ by: identity, at: line.at, to: { doc: line.doc, ref: line.ref }, emoji: line.emoji })
            }
        }
        // A comment's: its folder's files too (read each time: they change
        // by the sync as much as by this store).
        const folder = reactionFolderOf(clean)
        if (folder) {
            for (const { by, lines } of await this.folderFiles(folder)) {
                for (const line of lines) if (line.doc === clean) out.push({ by, at: line.at, to: { doc: line.doc, ref: line.ref }, emoji: line.emoji })
            }
        }
        return out
    }

    private folderFiles(folder: string): Promise<{ by: string; lines: Line[] }[]> {
        let read = this.folders.get(folder)
        if (!read) {
            read = (async () => {
                const out: { by: string; lines: Line[] }[] = []
                for (const [name] of await this.fs.readDir(folder.slice(0, -1)).catch(() => [] as [string, FileType][])) {
                    const by = REACTIONS_FILE.exec(name)?.[1]
                    if (by) out.push({ by, lines: parseLines(await this.fs.readFile(folder + name).catch(() => '')) })
                }
                return out
            })()
            if (this.cacheFolders) this.folders.set(folder, read)
        }
        return read
    }

    /** Forget every comment folder read (the store changed without a
     *  watch telling: a share's replica, read again after its sync). */
    forgetFolders(): void {
        this.folders.clear()
    }

    toggle(to: ReactionTarget, emoji: string): Promise<void> {
        const identity = this.identity
        if (identity === null) return Promise.reject(new Error('Reactions are read-only without an identity'))
        if (!emoji.trim()) return Promise.reject(new Error('A reaction needs an emoji'))
        const target: ReactionTarget = { doc: normalizePath(to.doc), ref: to.ref }
        const same = (l: Line) => l.doc === target.doc && l.ref === target.ref && l.emoji === emoji
        const text = (lines: Line[]) => lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : '')
        return this.locks.run(identity, async () => {
            this.cache.delete(identity)
            const lines = await this.read(identity)
            const at = lines.findIndex(same)
            const folder = reactionFolderOf(target.doc)
            if (folder && at < 0) {
                // A comment's: in its folder, written as the store says.
                const file = reactionFileOf(folder, identity, this.key)
                const kept = parseLines(await this.fs.readFile(file).catch(() => ''))
                const there = kept.findIndex(same)
                const next = there < 0 ? [...kept, { at: reactionTime(this.now()), doc: target.doc, ref: target.ref, emoji }] : kept.filter((_, i) => i !== there)
                await this.write(file, text(next))
                this.folders.delete(folder)
                this.notify()
                return
            }
            const next = at < 0 ? [...lines, { at: reactionTime(this.now()), doc: target.doc, ref: target.ref, emoji }] : lines.filter((_, i) => i !== at)
            const dir = joinPath(this.dir, identity)
            if (!(await this.fs.exists(dir))) await this.fs.mkdir(dir, { recursive: true })
            await this.fs.writeFile(this.file(identity), text(next))
            this.cache.set(identity, next)
            this.notify()
        })
    }

    mark(to: ReactionTarget, emoji: string, remove: string[]): Promise<void> {
        const identity = this.identity
        if (identity === null) return Promise.reject(new Error('Reactions are read-only without an identity'))
        const target: ReactionTarget = { doc: normalizePath(to.doc), ref: to.ref }
        const drop = new Set([...remove, emoji])
        const keep = (l: Line) => !(l.doc === target.doc && l.ref === target.ref && drop.has(l.emoji))
        const text = (lines: Line[]) => lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : '')
        return this.locks.run(identity, async () => {
            this.cache.delete(identity)
            const lines = await this.read(identity)
            const folder = reactionFolderOf(target.doc)
            const line = { at: reactionTime(this.now()), doc: target.doc, ref: target.ref, emoji }
            if (folder) {
                // Any of these in the state file (made before m5) go too.
                if (lines.some((l) => !keep(l))) await this.fs.writeFile(this.file(identity), text(lines.filter(keep)))
                const file = reactionFileOf(folder, identity, this.key)
                const kept = parseLines(await this.fs.readFile(file).catch(() => '')).filter(keep)
                await this.write(file, text([...kept, line]))
                this.folders.delete(folder)
            } else {
                const dir = joinPath(this.dir, identity)
                if (!(await this.fs.exists(dir))) await this.fs.mkdir(dir, { recursive: true })
                await this.fs.writeFile(this.file(identity), text([...lines.filter(keep), line]))
            }
            this.cache.delete(identity)
            this.notify()
        })
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    /** Something under the state directory changed at `path` (the vault's
     *  watch): forget what was read of the identity it belongs to, or of
     *  every identity when the path is the directory itself. Returns false
     *  when the path is not under the state directory. */
    invalidate(path: string): boolean {
        const clean = normalizePath(path)
        // A comment folder's file changed (or the folder): read it again.
        if (clean.startsWith('comments/')) {
            const folder = clean.endsWith('.reactions.jsonl') ? clean.slice(0, clean.lastIndexOf('/') + 1) : `${clean}/`
            for (const key of [...this.folders.keys()]) if (key === folder || key.startsWith(folder) || folder.startsWith(key)) this.folders.delete(key)
            if (clean.endsWith('.reactions.jsonl')) this.notify()
            return false
        }
        if (clean.startsWith(`${this.dir}/`)) {
            this.cache.delete(clean.slice(this.dir.length + 1).split('/')[0])
        } else if (clean === this.dir || clean === '' || this.dir.startsWith(`${clean}/`)) {
            this.cache.clear()
        } else return false
        this.notify()
        return true
    }

    private file(identity: string): string {
        return joinPath(this.dir, identity, 'reactions.jsonl')
    }

    private async identities(): Promise<string[]> {
        const entries = await this.fs.readDir(this.dir).catch(() => [] as [string, FileType][])
        return entries
            .filter(([name, type]) => type === FileType.Directory && IDENTITY.test(name))
            .map(([name]) => name)
            .sort()
    }

    private async read(identity: string): Promise<Line[]> {
        const cached = this.cache.get(identity)
        if (cached) return cached
        const lines = parseLines(await this.fs.readFile(this.file(identity)).catch(() => ''))
        this.cache.set(identity, lines)
        return lines
    }

    private notify(): void {
        for (const listener of this.listeners) listener()
    }
}

/** A reactions file's lines; a line that is not JSON is passed over. */
function parseLines(text: string): Line[] {
    const lines: Line[] = []
    for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line) continue
        try {
            const parsed = JSON.parse(line) as Partial<Line>
            if (typeof parsed.doc !== 'string' || typeof parsed.emoji !== 'string') continue
            lines.push({
                at: typeof parsed.at === 'string' ? parsed.at : '',
                doc: normalizePath(parsed.doc),
                ref: typeof parsed.ref === 'string' ? parsed.ref : null,
                emoji: parsed.emoji,
            })
        } catch {
            // Passed over, not fatal.
        }
    }
    return lines
}
