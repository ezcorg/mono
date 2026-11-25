// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A terminal block's stored history: the record, its file, and who writes it.
 *
 * What a terminal showed when it was last seen (its screen and scrollback,
 * serialised by terminal.ts) is kept in a hidden file of the vault that the
 * fence names with its info string's second word:
 *
 *     ```terminal .terminal/k3x9qa7b.log
 *     ```
 *
 * The design, and every trade-off behind it, is `docs/terminal-history.md`.
 * In short: a hidden path is already outside the version log, shares, live
 * sessions and replication (`isHidden`), so what a terminal prints never
 * leaves this replica through the editor; the note carries one word.
 *
 * This module knows nothing of xterm.js or ProseMirror. terminal.ts hands
 * it serialised text and gets records back; codeblock.ts tells it which
 * note and which fence it is working for (`terminalHistory`).
 */
import { FileType, type VfsInterface } from '@joinezco/storage'

// ==============================================================================
// Limits
// ==============================================================================

/** The folder the records live in, at the vault's root. Hidden on purpose. */
export const HISTORY_DIR = '.terminal'
/** The record's format, the header's `ezco-terminal`. */
export const HISTORY_FORMAT = 1
/** Rows of scrollback kept above the screen: the terminal's own scrollback,
 *  so the oldest rows are cut by xterm before a record ever sees them. */
export const HISTORY_SCROLLBACK = 1000
/** The most a record's body may weigh, in UTF-8 bytes. */
export const HISTORY_MAX_BYTES = 256 * 1024
/** The most a file may weigh to be read as a record at all: the body's
 *  cap four times over (a megabyte), with room for a header. */
export const RECORD_MAX_BYTES = 4 * HISTORY_MAX_BYTES
/** A record is written this long after output stops… */
export const HISTORY_SAVE_PAUSE = 1000
/** …and at least this often while output keeps coming. */
export const HISTORY_SAVE_MAX_WAIT = 5000
/** How long a record outlives its block's removal from the note: the time
 *  an undo or a paste has to bring the block back with its history. */
export const HISTORY_ORPHAN_GRACE = 30_000
/**
 * The history's windows, for a host to set (a test sets short ones, as
 * live mode's are set): how long after output stops a record is written
 * (`pause`), how often at least while output keeps coming and how long
 * before a refused write is tried again (`maxWait`), and how long a
 * record outlives its block's removal (`orphanGrace`). Milliseconds.
 */
export interface TerminalHistoryTiming {
    pause?: number
    maxWait?: number
    orphanGrace?: number
}

/** The first row of a record whose older output was dropped. */
export const CUT_MARK = '── earlier output was not kept ──'

// ==============================================================================
// The link
// ==============================================================================

/**
 * Whether `word` (a fence's second info word) is a link to a record.
 *
 * Exactly `.terminal/<name>.log`, nothing else: the word comes from a note,
 * and a note can come from anyone. A terminal reads, writes and deletes the
 * file its link names, so a link that could name `../notes/plan.md` would
 * let a shared note point those writes and deletes at any file. A word of
 * another shape is kept in the Markdown as written and never followed.
 */
export function isHistoryPath(word: unknown): word is string {
    return typeof word === 'string' && /^\.terminal\/[A-Za-z0-9_-]{1,64}\.log$/.test(word)
}

/** The folder's own ignore file: everything in it, itself included. */
export const HISTORY_IGNORE = `${HISTORY_DIR}/.gitignore`

/**
 * The records' folder, made if it is not there, with an ignore file in it.
 *
 * A vault is often a git repository, and the setting is on by default: a
 * `git add -A` after the first terminal prints would otherwise commit
 * whatever it printed. `.terminal/.gitignore` holding `*` keeps the whole
 * folder (the ignore file too) out of git with nothing asked of the
 * reader. Written whenever it is missing, so a folder from a build before
 * it gets one at its next write; to commit records on purpose, change
 * what the file says rather than deleting it.
 */
export async function ensureFolder(fs: VfsInterface): Promise<void> {
    if (!(await fs.exists(HISTORY_DIR))) await fs.mkdir(HISTORY_DIR, { recursive: true })
    // A folder that is a link leads wherever whoever made the vault
    // pointed it (a cloned or synced vault): nothing is written under it.
    // Where the filesystem can say; eznote's also refuses on its own side.
    else if ((await fs.stat(HISTORY_DIR))?.type === FileType.SymbolicLink) throw new Error(`${HISTORY_DIR} is a link: terminal records are not written through one`)
    if (!(await fs.exists(HISTORY_IGNORE))) await fs.writeFile(HISTORY_IGNORE, '*\n')
}

/** A new record's path: eight random characters, so two notes (or two
 *  blocks of one) never share a record by accident. */
export function newHistoryPath(): string {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
    const random = crypto.getRandomValues(new Uint8Array(8))
    return `${HISTORY_DIR}/${[...random].map((n) => alphabet[n % alphabet.length]).join('')}.log`
}

// ==============================================================================
// The record
// ==============================================================================

/** What terminal.ts hands over to be stored. */
export interface TerminalSnapshot {
    /** The size the body was serialised at. */
    cols: number
    rows: number
    /** The shell's working directory, as the host reported it. */
    cwd?: string
    /** The note's folder as the host names it: where a session of this
     *  terminal starts when it is given no directory. Kept so the rule
     *  can say where a restored shell starts only when that is somewhere
     *  else. */
    folder?: string
    /** Older output was dropped (the scrollback's cap, or the bytes'). */
    cut: boolean
    /** A full-screen program held the alternate screen, which is not kept. */
    alt: boolean
    /** The serialised normal buffer (text and escape sequences). */
    body: string
}

/** A record as read back. */
export interface TerminalRecord extends TerminalSnapshot {
    /** When it was written (ISO 8601). */
    saved: string
    /** The note that wrote it (a vault path). */
    note?: string
    /** False when the body is not as long as its header says: a write that
     *  was cut short. What is there is still shown. */
    complete: boolean
}

/** A record's text: one line of JSON, then the body. */
export function encodeRecord(snapshot: TerminalSnapshot, saved: string, note?: string): string {
    const header = {
        'ezco-terminal': HISTORY_FORMAT,
        saved,
        cols: snapshot.cols,
        rows: snapshot.rows,
        ...(snapshot.cwd ? { cwd: snapshot.cwd } : {}),
        ...(snapshot.folder ? { folder: snapshot.folder } : {}),
        cut: snapshot.cut,
        alt: snapshot.alt,
        ...(note ? { note } : {}),
        length: snapshot.body.length,
    }
    return `${JSON.stringify(header)}\n${snapshot.body}`
}

/** Read a record's text. Null for anything that is not one (another
 *  format's version, a header that does not parse): nothing is restored
 *  from it, and the next write replaces it. */
export function parseRecord(text: string): TerminalRecord | null {
    // Far over anything this editor writes: not ours, and not worth
    // feeding to a terminal.
    if (text.length > RECORD_MAX_BYTES) return null
    const end = text.indexOf('\n')
    if (end < 0) return null
    let header: Record<string, unknown>
    try {
        header = JSON.parse(text.slice(0, end))
    } catch {
        return null
    }
    if (!header || typeof header !== 'object' || header['ezco-terminal'] !== HISTORY_FORMAT) return null
    const cols = Number(header.cols), rows = Number(header.rows)
    // A size xterm would refuse, or one meant to exhaust it, is no record.
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 500) return null
    const body = text.slice(end + 1)
    return {
        saved: typeof header.saved === 'string' ? header.saved : '',
        cols,
        rows,
        ...(typeof header.cwd === 'string' && header.cwd ? { cwd: header.cwd } : {}),
        ...(typeof header.folder === 'string' && header.folder ? { folder: header.folder } : {}),
        cut: header.cut === true,
        alt: header.alt === true,
        ...(typeof header.note === 'string' && header.note ? { note: header.note } : {}),
        complete: header.length === body.length,
        body,
    }
}

/** The record at `path`, read: null when there is none, or what is there
 *  is not one. */
async function readRecord(fs: VfsInterface, path: string): Promise<TerminalRecord | null> {
    try {
        if (!(await fs.exists(path))) return null
        // What it is and what it weighs, asked before a byte is read: a
        // link is no record (it could point at any file), and a file far
        // over the cap (a sync conflict, a vault from elsewhere: two
        // gigabytes read through a host's IPC hangs the page) is not ours.
        const stat = await fs.stat(path)
        if (stat && (stat.type !== FileType.File || (typeof stat.size === 'number' && stat.size > RECORD_MAX_BYTES))) return null
        return parseRecord(await fs.readFile(path))
    } catch {
        return null
    }
}

/** A body's weight as the cap counts it. */
export const bytesOf = (body: string) => new TextEncoder().encode(body).length

// ==============================================================================
// One writer per record, in a page
// ==============================================================================

/**
 * Who writes each record in this page: the first view to ask.
 *
 * Two views of one note (two tabs, two panes) each run a shell of their
 * own on the same fence. Both writing one file would leave whichever saved
 * last, flipping between two unrelated screens; so the first view owns the
 * record and the other writes nothing until the owner is gone.
 *
 * Keyed by the store and the path (`recordKey`): two vaults in one page
 * that hold copies of one note (the demo's peers) name the same path in
 * different stores, and each has its own writer.
 * Across windows and devices nothing is shared; there a write is a
 * compare and swap on the record itself (`write`).
 */
const owners = new Map<string, object>()

/** The stores seen in this page, numbered: a store is the filesystem a
 *  host gave its editors, found under whatever wraps it (a wrapper names
 *  what it wraps by the well-known symbol codeblock's change buses use,
 *  `ezco.vfs.underlying`). Editors of one vault are given one store. */
const stores = new WeakMap<object, number>()
let storeCount = 0
const UNDERLYING = Symbol.for('ezco.vfs.underlying')
function storeOf(fs: VfsInterface): number {
    let store = fs as unknown as Record<symbol, unknown>
    for (let next = store[UNDERLYING]; next && next !== store; next = store[UNDERLYING]) store = next as Record<symbol, unknown>
    if (!stores.has(store)) stores.set(store, ++storeCount)
    return stores.get(store)!
}
/** A record's name in this page: which store, which path. */
const recordKey = (fs: VfsInterface, path: string) => `${storeOf(fs)}\u0000${path}`

function claim(key: string, who: object): boolean {
    const owner = owners.get(key)
    if (owner && owner !== who) return false
    owners.set(key, who)
    return true
}

/** Everything `who` claimed (a fence's link can change while it lives). */
function release(who: object): void {
    for (const [key, owner] of owners) if (owner === who) owners.delete(key)
}

/**
 * Every view of each record in this page, to be told when the record is
 * cleared. "Clear history" is the reader's wish to forget what a terminal
 * showed: asked in one view, it must hold in the others, or a view still
 * showing the old screen writes it back at its next output.
 */
const viewers = new Map<string, Map<object, () => void>>()

// ==============================================================================
// A block's history
// ==============================================================================

/** What a clearing did: the record `cleared` (deleted, or there was none),
 *  `kept` because it is another note's (a copy that has no record of its
 *  own yet), or `failed` to be deleted. */
export type Cleared = 'cleared' | 'kept' | 'failed'


/** What terminal.ts is given for a block (`mountTerminal`'s `history`). */
export interface TerminalHistory {
    /** Whether records are kept now (the setting, read at each use). */
    enabled(): boolean
    /**
     * The stored record, if there is one to show: null with the setting
     * off, no link, no file, or a file that is no record. `owner` is false
     * when another view of the page writes this record (this one will
     * not). `writer`: whether this view can write at all (it has a shell).
     * One that only shows a record (no host, a note only shown) claims
     * nothing, or a preview drawn first would keep the real terminal from
     * ever recording.
     */
    load(writer?: boolean): Promise<{ record: TerminalRecord; owner: boolean } | null>
    /**
     * Give the fence its link now, if it has none of its own yet (a new
     * terminal, a copied note's): asked when a session first prints, so
     * the note is saved with the link long before the block goes, when
     * a note being closed can no longer be changed. False when it could
     * not be (the setting off, a note only shown).
     */
    link(): boolean
    /**
     * Store a snapshot as the record, whole. False when nothing was
     * written: the setting off, another view the owner, a note that cannot
     * be given a link. Writes of one block land in order, and a snapshot
     * overtaken by a newer one before its turn is dropped.
     */
    save(snapshot: TerminalSnapshot): Promise<boolean>
    /**
     * Delete the record, whichever view asks (a clearing is the reader's
     * wish, not a write to be raced for), and tell every other view of it
     * in the page (`onCleared`). The link stays; the next save writes a
     * new file. Says what was done, for the line the reader is shown.
     */
    clear(): Promise<Cleared>
    /** Be told when another view cleared this record: drop what is shown
     *  of it. */
    onCleared(listener: () => void): void
    /**
     * How this view records on from a record newer than the one it holds,
     * where that is safe (`write`): given the newer record, the snapshot
     * to store in its place (that record, a rule, this view's own session
     * from its start), or null if it cannot make one.
     */
    onNewer(join: (newer: TerminalRecord) => Promise<TerminalSnapshot | null>): void
    /** False once this view was told it may not write: a newer record
     *  that is not its own was found where it would have written. */
    recording(): boolean
    /**
     * Whether a write is worth trying now, asked before the screen is
     * serialised for one: `never` (this view records no more), or how
     * many milliseconds to wait (0: now; more while another view of the
     * page is the writer, or after a write that failed).
     */
    mayWrite(): 'never' | number
    /** Whether this view has written a record under its fence's link. */
    wrote(): boolean
    /** The fence's link was changed by someone else (another pane's
     *  editor, a live peer naming the same fence) and this view goes on
     *  under the new one. */
    relinked(): void
    /** This view is going: another may write the record. */
    release(): void
}

export interface TerminalHistoryOptions {
    /** The editor's filesystem, where notes are read and written. */
    fs(): VfsInterface | undefined
    /** The open note's path. */
    note(): string | undefined
    /** The fence's link now (its `history` attribute), if it has one. */
    path(): string | null
    /** Write `path` into the fence as its link. False if the note cannot
     *  be changed (it is only shown, or the block is gone). */
    name(path: string): boolean
    /** The setting `terminal.history`. */
    enabled(): boolean
    /** Say a line to the reader (the toolbar's status line): what the
     *  history did that they did not ask for. */
    say?(text: string): void
    /** The host's windows, where it set any. */
    timing?: TerminalHistoryTiming
    /** Resolves once `enabled` can be believed (the settings are read from
     *  a file, a moment after the editor is made). */
    ready?(): Promise<unknown> | undefined
}

/** The history of one terminal block of one note. */
export function terminalHistory(options: TerminalHistoryOptions): TerminalHistory {
    const who = {}
    // The record this fence names belongs to another note that still
    // exists: this note is a copy. It is shown, never written or deleted;
    // the first save gives this fence a record of its own.
    let foreign = false
    // Writes, one after another; `queued` is the newest snapshot waiting.
    let writing: Promise<boolean> = Promise.resolve(false)
    let queued: TerminalSnapshot | null = null
    // When the record this view last read or wrote says it was written
    // (its header's `saved`); null when it has read and written none.
    let known: string | null = null
    // A newer record that is not this view's was found on disk: this view
    // writes no more (`write`).
    let unrecorded = false
    // The note `foreign` was last worked out for (undefined: never).
    let judged: string | undefined
    // The view is gone.
    let released = false
    // This view was kept from writing by another view of the page; the
    // record was there but not read (the setting was off when this view
    // was drawn); and how the terminal joins a newer record (`onNewer`).
    let waited = false
    let unread = false
    let joining: ((newer: TerminalRecord) => Promise<TerminalSnapshot | null>) | null = null
    // Writes that failed one after another, and when the next may be tried.
    let failures = 0
    let notBefore = 0
    // This view has written a record under its fence's link.
    let wrote = false

    const linked = () => {
        const path = options.path()
        return isHistoryPath(path) ? path : null
    }

    // Another view cleared the record this one shows or writes: this
    // view's listener drops its rows at once (which also stops a write
    // about to be made), and a write already on its way to the disk is
    // waited out and deleted again.
    let listener: (() => void) | null = null
    const forgotten = () => {
        listener?.()
        queued = null
        known = null
        const path = linked()
        const fs = options.fs()
        void writing
            .catch(() => false)
            .then(async () => {
                if (fs && path && (await fs.exists(path))) await fs.unlink(path)
            })
            .catch(() => {})
    }
    // Listed under the record this fence names now (its link can change).
    const watch = () => {
        for (const [, views] of viewers) views.delete(who)
        const path = linked()
        const fs = options.fs()
        if (!path || !fs) return
        const key = recordKey(fs, path)
        const views = viewers.get(key) ?? new Map<object, () => void>()
        views.set(who, forgotten)
        viewers.set(key, views)
    }

    // A fence with no link yet (or a copy's, naming the original's
    // record): named now, a change to the note of one word, made once.
    function link(): string | null {
        if (!options.fs() || !options.enabled()) return null
        const path = linked()
        if (path && !foreign) return path
        const fresh = newHistoryPath()
        if (!options.name(fresh)) return null
        foreign = false
        watch()
        return fresh
    }

    async function write(snapshot: TerminalSnapshot): Promise<boolean> {
        // Gone (a write queued behind another as the view was taken down
        // would otherwise claim the record for a view that is no more, and
        // nothing would ever release it), or told it may not write.
        if (released || unrecorded) return false
        const fs = options.fs()
        if (!fs) return false
        // Whose record the fence names is asked before the first write,
        // and again whenever the note is another than it was asked for:
        // not only when the record was read. A copy opened with the
        // setting off read nothing, and a note saved under another name
        // goes on in the same view; both name the first note's record,
        // and neither may write it. Found another's, the fence is given a
        // record of its own (`link`).
        const note = options.note()
        const named = linked()
        if (named && judged !== note) {
            foreign = await anothersRecord(fs, named, await readRecord(fs, named), note)
            judged = note
        }
        const path = link()
        if (!path) return false
        if (!claim(recordKey(fs, path), who)) {
            waited = true
            return false
        }
        // Compare and swap, on the header's `saved`. This view's buffer is
        // the record as it last read or wrote it, plus its own session. A
        // record on disk that is newer than that, and not this view's
        // doing, holds history this view has never seen: another view of
        // the page that was the writer until it closed, another window of
        // the app, another device through a sync tool. Written over, that
        // history is gone. So this view does not write, from here on, and
        // says so once; reopened, it reads what is there and records on.
        // TODO: read the newer record in above this view's session, so it
        // can go on recording instead.
        const there = await readRecord(fs, path)
        if (there && there.saved !== known && (!known || there.saved > known)) {
            // Two cases in which the newer record is settled, and this
            // view can record on from it (`joining`): it waited for a
            // writer of this page that has now gone (what that writer
            // left is final), or the record was there all along and the
            // setting was off when this view was drawn (it never read
            // it). The terminal then gives a snapshot of that record, a
            // rule, and its own session from its start.
            // Anything else is a writer this page knows nothing of
            // (another window, another device), which may still be
            // writing: joining its record each time it writes would copy
            // each window's session into the other's again and again. So
            // there this view stops, and says so.
            const joined = (waited || unread) && joining ? await joining(there).catch(() => null) : null
            if (!joined) {
                unrecorded = true
                release(who)
                options.say?.('Another view kept this terminal’s history; this session is not recorded')
                return false
            }
            snapshot = joined
            waited = unread = false
            options.say?.('This terminal’s earlier history is kept above this session (shown when the note is reopened)')
        }
        const saved = new Date().toISOString()
        try {
            await ensureFolder(fs)
            // Beside the record, then moved over it. A write in place
            // empties the file first: a crash, a full disk or a folder
            // gone read-only in that moment left no record at all. A
            // rename is one step, and puts the new file where the old
            // one's name was, whatever that name was (a link there is
            // replaced, not followed). Anything already standing where
            // the new file is to be written is removed first, for the
            // same reason: it is never written into.
            const beside = `${path}.tmp`
            if (await fs.exists(beside)) await fs.unlink(beside)
            await fs.writeFile(beside, encodeRecord(snapshot, saved, options.note()))
            try {
                await fs.rename(beside, path)
            } catch (error) {
                // The move was refused (eznote: Tauri's scope refuses every
                // write at a name that is a link): what was to replace the
                // record holds the screen too, and is not left lying there.
                await fs.unlink(beside).catch(() => {})
                throw error
            }
        } catch (error) {
            // Said once, in the reader's sight (a console is not), and
            // tried again after longer each time (`mayWrite`): a folder
            // gone read-only is not hammered every second.
            failures++
            notBefore = Date.now() + Math.min(60_000, (options.timing?.maxWait ?? HISTORY_SAVE_MAX_WAIT) * 2 ** (failures - 1))
            if (failures === 1) options.say?.(`The terminal’s history could not be written: ${error instanceof Error ? error.message : String(error)}`)
            throw error
        }
        failures = 0
        notBefore = 0
        known = saved
        wrote = true
        return true
    }

    return {
        enabled: () => options.enabled(),
        link: () => link() !== null,
        async load(writer = true) {
            // The settings first: a terminal drawn before they are read
            // would take the default, and write a record its reader had
            // turned off.
            await Promise.resolve(options.ready?.()).catch(() => {})
            const fs = options.fs()
            const path = linked()
            watch()
            if (fs && path && !options.enabled()) unread = true
            if (!fs || !path || !options.enabled()) return null
            const record = await readRecord(fs, path)
            if (!record) return null
            known = record.saved
            judged = options.note()
            foreign = await anothersRecord(fs, path, record, judged)
            // A copy owns nothing of the original's: it will write its own.
            const owner = foreign || !writer ? true : claim(recordKey(fs, path), who)
            if (!owner) waited = true
            return { record, owner }
        },
        save(snapshot) {
            queued = snapshot
            writing = writing
                .catch(() => false)
                .then(() => {
                    // Overtaken while waiting: the newer snapshot's turn writes.
                    if (queued !== snapshot) return false
                    queued = null
                    return write(snapshot)
                })
            return writing.catch((error) => {
                console.error('The terminal history could not be written:', error)
                return false
            })
        },
        async clear() {
            queued = null
            known = null
            await writing.catch(() => false)
            const fs = options.fs()
            const path = linked()
            // No link: nothing was ever stored for this fence.
            if (!fs || !path) return 'cleared'
            if (foreign) {
                // The original's record is not this note's to delete: this
                // fence is given a link of its own, with nothing behind it.
                if (options.name(newHistoryPath())) {
                    foreign = false
                    watch()
                }
                return 'kept'
            }
            try {
                if (await fs.exists(path)) await fs.unlink(path)
            } catch (error) {
                console.error('The terminal history could not be deleted:', error)
                return 'failed'
            }
            for (const [view, forget] of viewers.get(recordKey(fs, path)) ?? []) if (view !== who) forget()
            return 'cleared'
        },
        onCleared(heard) {
            listener = heard
        },
        onNewer(join) {
            joining = join
        },
        recording: () => !unrecorded,
        mayWrite() {
            if (released || unrecorded) return 'never'
            const wait = Math.max(0, notBefore - Date.now())
            if (wait) return wait
            // Another view of the page is this record's writer for now.
            const path = linked()
            const fs = options.fs()
            const owner = path && fs ? owners.get(recordKey(fs, path)) : undefined
            return owner && owner !== who ? options.timing?.maxWait ?? HISTORY_SAVE_MAX_WAIT : 0
        },
        wrote: () => wrote,
        relinked() {
            // Another record now: nothing is known of it, and whose it is
            // is asked again before the first write.
            known = null
            foreign = false
            judged = undefined
            release(who)
            watch()
        },
        release() {
            released = true
            release(who)
            for (const [, views] of viewers) views.delete(who)
            listener = null
        },
    }
}

// ==============================================================================
// A note that moved
// ==============================================================================

/** The renames the editor made lately, through its own file operations. */
const renames: { from: string; to: string; at: number }[] = []

/** The editor is renaming `from` to `to` (a note, or a folder of notes). */
export function noteRenamed(from: string, to: string): void {
    renames.push({ from, to, at: Date.now() })
    if (renames.length > 16) renames.shift()
}

/**
 * Whether the note at `to` is the note that was at `from`, moved by the
 * editor a moment ago. A terminal's view asks when its note's path
 * changes under it: a rename keeps its shell; another note loaded in its
 * place is another terminal. A fence's link tells the two apart when it
 * has one; with the setting off it has none, and this is all there is.
 */
export function noteMovedTo(from: string | undefined, to: string | undefined): boolean {
    if (!from || !to) return false
    return renames.some((rename) => Date.now() - rename.at < 60_000 && ((rename.from === from && rename.to === to) || (from.startsWith(`${rename.from}/`) && to === rename.to + from.slice(rename.from.length))))
}

// ==============================================================================
// Orphans
// ==============================================================================

/**
 * Whether the record at `path` is not `note`'s to write or delete: `note`
 * then shows it and, before its first write, takes a record of its own.
 *
 * A record is one note's. Two notes come to name one when a note is
 * copied (in the editor or outside it), and the record's header says who
 * wrote it last, by a path that a rename leaves stale. So:
 *
 * - The header names this note: its own.
 * - It names another note that exists **and whose text still names this
 *   record**: that note's. (Existing alone is not enough: a note renamed,
 *   with a new note made under its old name, was taken for a copy.)
 * - It names a note that is gone, or one that no longer names the record:
 *   a rename, if no other note names the record. If one does (a copy made
 *   outside the editor, the original then renamed: nothing in the record
 *   or in either file says which is which), the record is neither's to
 *   write: each takes a record of its own, holding the past they share
 *   and its own session from there, and the shared one is deleted when
 *   the last of them has let go of it. So no session of one note lands in
 *   the other's history, whichever is opened first.
 *
 * The last case walks the vault's notes (`namedElsewhere`): only then,
 * once for a view, before its first write.
 */
async function anothersRecord(fs: VfsInterface, path: string, record: TerminalRecord | null, note: string | undefined): Promise<boolean> {
    const writer = record?.note
    if (!record || !note || writer === note) return false
    try {
        if (writer && (await fs.exists(writer)) && historyPathsIn(await fs.readFile(writer)).includes(path)) return true
    } catch {
        // The writer could not be read: looked for among the others below.
    }
    return (await namedElsewhere(fs, path, note)) !== null
}

/** The most notes looked through for one that names a record. Past it, no
 *  other is taken to (a vault of more notes than this pays no more). */
const NOTES_LOOKED_THROUGH = 5000

/**
 * A note of the vault other than `except` whose terminal fences name the
 * record at `path`, or null. A walk of the vault's Markdown files (hidden
 * folders left out), each read and its fences looked at: as dear as the
 * vault is large, so asked only where two notes may share a record.
 */
async function namedElsewhere(fs: VfsInterface, path: string, except: string | undefined): Promise<string | null> {
    const skip = except?.replace(/^\/+/, '')
    let looked = 0
    const within = async (dir: string): Promise<string | null> => {
        let entries: [string, FileType][]
        try {
            entries = await fs.readDir(dir)
        } catch {
            return null
        }
        for (const [name, type] of entries) {
            if (name.startsWith('.')) continue
            const at = dir ? `${dir}/${name}` : name
            if (type === FileType.Directory) {
                const found = await within(at)
                if (found) return found
            } else if (/\.(md|markdown)$/i.test(name) && at !== skip) {
                if (++looked > NOTES_LOOKED_THROUGH) return null
                try {
                    const stat = await fs.stat(at)
                    if (stat && typeof stat.size === 'number' && stat.size > RECORD_MAX_BYTES) continue
                    if (historyPathsIn(await fs.readFile(at)).includes(path)) return at
                } catch {
                    // Unreadable: not a note that names it, as far as can be told.
                }
            }
        }
        return null
    }
    return within('')
}

/** The records the terminal fences of `markdown` name: for a note about to
 *  be deleted, read as text (no editor has it open). */
export function historyPathsIn(markdown: string): string[] {
    const found = new Set<string>()
    for (const match of markdown.matchAll(/^[ \t>]*(?:`{3,}|~{3,})terminal[ \t]+(\S+)/gm)) if (isHistoryPath(match[1])) found.add(match[1])
    return [...found]
}

/**
 * Delete the records `paths` name, for `note` (the note whose fences named
 * them). One already gone is no error. A record another note wrote and
 * still names (`anothersRecord`), or that any other note of the vault
 * names (`namedElsewhere`), is left alone.
 */
export async function removeHistories(fs: VfsInterface, paths: Iterable<string>, note: string | undefined): Promise<void> {
    for (const path of paths) {
        if (!isHistoryPath(path)) continue
        try {
            if (!(await fs.exists(path))) continue
            // Another note's, or one another note still names (a copy that
            // has not yet taken a record of its own): nothing a living
            // note names is deleted.
            if (await anothersRecord(fs, path, await readRecord(fs, path), note)) continue
            if (await namedElsewhere(fs, path, note)) continue
            await fs.unlink(path)
        } catch {
            // Left behind: an orphan, which harms nothing.
        }
    }
}

/** Every record in the vault: the files of a record's name under
 *  `.terminal/`, whether a fence names them or not. */
export async function listHistories(fs: VfsInterface): Promise<string[]> {
    try {
        if (!(await fs.exists(HISTORY_DIR))) return []
        return (await fs.readDir(HISTORY_DIR)).map(([name]) => `${HISTORY_DIR}/${name}`).filter(isHistoryPath)
    } catch {
        return []
    }
}

/**
 * Delete every record in the vault ("Delete all terminal history", the
 * settings page): those fences name and the orphans nothing else can
 * reach, whichever note wrote them. Every terminal drawn in the page
 * drops what it shows of a record first, so none is written back. How
 * many were deleted.
 */
export async function removeAllHistories(fs: VfsInterface): Promise<number> {
    // Listed before anything is told: a terminal told to forget deletes
    // its own record as well, and that one is counted all the same.
    const listed = await listHistories(fs)
    // (The terminals of this store alone: another vault in the page keeps its own.)
    const ours = `${storeOf(fs)}\u0000`
    for (const [key, views] of viewers) if (key.startsWith(ours)) for (const [, forget] of views) forget()
    // What a write cut short left beside a record goes too, uncounted.
    try {
        for (const [name] of await fs.readDir(HISTORY_DIR)) if (isHistoryPath(`${HISTORY_DIR}/${name.replace(/\.tmp$/, '')}`) && name.endsWith('.tmp')) await fs.unlink(`${HISTORY_DIR}/${name}`)
    } catch {
        // No folder, or a leftover that would not go: nothing to count.
    }
    let removed = 0
    for (const path of listed) {
        try {
            if (await fs.exists(path)) await fs.unlink(path)
            removed++
        } catch {
            // Gone all the same (its terminal deleted it in the same
            // moment), or left: counted as kept the next time the page looks.
            if (!(await fs.exists(path).catch(() => true))) removed++
        }
    }
    return removed
}

/** A note is about to be deleted: the records its terminal fences name go
 *  with it. Read from the file (no editor need have it open). */
export async function removeHistoriesOf(fs: VfsInterface | undefined, note: string): Promise<void> {
    if (!fs || !/\.(md|markdown)$/i.test(note)) return
    try {
        if (!(await fs.exists(note))) return
        await removeHistories(fs, historyPathsIn(await fs.readFile(note)), note)
    } catch {
        // The note could not be read: its records, if any, are orphans.
    }
}
