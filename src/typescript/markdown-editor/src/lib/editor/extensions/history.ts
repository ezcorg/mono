// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// A note's history: what changed, by whom, and how to go back
// ==============================================================================
//
// The editor already keeps two histories of a note, and the history panel
// (history-panel.ts) reads both into one list:
//
// - the version log (`@joinezco/storage`'s `VersionLog`, the vault's
//   `versions`): every save a version, its parent the one it was made on,
//   signed by the device that wrote it when the log has a signer. It is the
//   note's history whenever the note is not live, and a joiner's is the
//   share's log, which holds only what the share covers;
// - live mode's Automerge document (live/sync-plugin.ts): every pause in
//   typing one change, signed by its author's key. While a session runs it
//   is the finer history: who typed what, word by word.
//
// An entry is a stretch of one person's work: consecutive versions (or
// changes) by the same author, each less than `history.gap` minutes after
// the one before. One save per pause would otherwise be one entry per
// sentence typed. While live, the versions older than the session's first
// change come first, then the changes; the versions written while live are
// renders of those changes (by whichever replica writes the file) and are
// left out, as they would show every change twice, under the writer's name.
//
// Going back writes forward. Restoring a point (`restore`) makes the note's
// text that point's text as an edit of the note: a new version when saved,
// a new change by the restoring key when live. Undoing one entry
// (`undoEntry`) is that entry's inverse, rebased over what came after it: a
// three-way merge whose base is the text the entry left, "ours" the text
// now and "theirs" the text before the entry. Its parts (runs of words the
// entry changed) are undone where no later change touched the same words;
// a part a later change touched is left as it is and named. None left: the
// undo is refused with a word. The log only grows.

import { createDocument, type Editor } from '@tiptap/core'
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { diffArrays } from 'diff'
import type { FileVersion } from '@joinezco/storage'
import { covers } from '@joinezco/vault'
import { persistenceOf } from './filesystem'
import { openDocuments } from './edits'
import { settingsOf } from '../settings'
import { shareOf } from '../live/share'
import type { LiveStorage } from '../live/live'

/** One stretch of one person's work on the note. */
export interface HistoryEntry {
    /** Stable while the entry stands: its source and its first member. */
    id: string
    source: 'version' | 'live'
    /** The author's key (base64url, the vault device key's spelling), or
     *  null for an unsigned version. */
    author: string | null
    /** The author as the chrome says them ("You", a grant's name, the key's start). */
    name: string
    /** When its first and last member were made (ms since the epoch). */
    from: number
    to: number
    /** How many versions or changes it groups. */
    count: number
    /** The note's Markdown before the entry and after it. */
    before: string
    after: string
    /** An entry whose text is an earlier entry's (a restore): that one's id. */
    restores: string | null
}

/** What `history.gap` says when nothing chose otherwise (minutes). */
export const DEFAULT_GAP_MINUTES = 5
/** The versions read at most (newest first): a note saved for years keeps
 *  thousands, and the panel shows a person's recent work. */
const MAX_VERSIONS = 400
/** The live changes read at most (the latest): a few thousand words' typing. */
const MAX_CHANGES = 600

/** The version log's reading side, as the vault's `VersionLog` has it (the
 *  editor's `versions` option is typed as codeblock's narrower `FileVersions`). */
interface ReadableLog {
    history(path: string): Promise<FileVersion[]>
    read(version: FileVersion): Promise<Uint8Array>
}

const readable = (log: unknown): ReadableLog | null =>
    log && typeof (log as ReadableLog).history === 'function' && typeof (log as ReadableLog).read === 'function' ? (log as ReadableLog) : null

const decoder = new TextDecoder()

// ------------------------------------------------------------------------------
// Words
// ------------------------------------------------------------------------------

/** A text as the history compares it: runs of letters and digits, runs of
 *  spaces, and every other character (punctuation, Markdown's syntax) on
 *  its own. jsdiff's own word split kept a word's full stop with it, so
 *  " for spring" taken out before a period was drawn as "spring." struck
 *  and "." put in. */
export const WORD_TOKENS = /[\p{L}\p{N}_']+|\s+|[^\p{L}\p{N}_'\s]/gu

/** A run of the comparison: kept, added or removed text. */
export interface WordChange {
    value: string
    added?: boolean
    removed?: boolean
}

/** `a` against `b`, by `WORD_TOKENS` (Myers' diff on the tokens). */
export function wordDiff(a: string, b: string): WordChange[] {
    const split = (text: string) => text.match(WORD_TOKENS) ?? []
    const left = split(a)
    const right = split(b)
    // Myers' diff costs by the edits, not the lengths: a long note with a
    // sentence changed is quick. Past this many edits (a file replaced
    // whole) it is one change.
    const changes = diffArrays(left, right, { maxEditLength: 20_000 })
    if (!changes) return [...(a ? [{ value: a, removed: true }] : []), ...(b ? [{ value: b, added: true }] : [])]
    return changes.map((change) => ({ value: change.value.join(''), added: change.added || undefined, removed: change.removed || undefined }))
}

// ------------------------------------------------------------------------------
// Who
// ------------------------------------------------------------------------------

/** Automerge's authors are hex; the vault's keys base64url (live.ts's `keyOf`,
 *  repeated: importing live.ts here would bring live mode into every editor). */
function keyOfHex(hex: string): string {
    const bytes = new Uint8Array((hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** This device's key, when the editor has one (a share's host options). */
function ownKey(editor: Editor): string | null {
    return (shareOf(editor)?.options as { device?: { id?: string } } | null | undefined)?.device?.id ?? null
}

/** An author as the chrome names them. An unsigned version was written by
 *  this vault (a host without a signer): the person here. */
export function authorName(editor: Editor, key: string | null): string {
    if (!key || key === ownKey(editor)) return 'You'
    const live = (editor.storage as unknown as { liveSession?: LiveStorage }).liveSession
    if (live && typeof live.nameOf === 'function') return live.nameOf(key)
    return key.slice(0, 8)
}

// ------------------------------------------------------------------------------
// Reading the history
// ------------------------------------------------------------------------------

/** A member of an entry before grouping: one version, or one live change. */
interface Step {
    id: string
    author: string | null
    time: number
    /** The note after it (Markdown), read when needed. */
    text: () => Promise<string>
    /** The bytes' hash, where the source has one (a version's `content`). */
    content?: string
}

/** The gap, in ms, that separates two entries of one author: the reader's
 *  `history.gap`, else the host's (`history: { gap }`), else 5 minutes. */
function gapOf(editor: Editor): number {
    const settings = settingsOf(editor)
    const host = (editor.storage as unknown as { historyPanel?: { gap?: number | null } }).historyPanel?.gap
    const minutes = (settings?.chosen('history.gap') as number | undefined) ?? host ?? (settings?.get('history.gap') as number | undefined) ?? DEFAULT_GAP_MINUTES
    return Math.max(0, Number(minutes) || 0) * 60_000
}

/**
 * Steps, oldest first, into entries, newest first: consecutive steps of one
 * author less than `gap` apart are one. `base` is the text before the first
 * step. Entries that change nothing (a save of the same words, a live change
 * with no text: an acceptance's marker) are left out.
 */
async function group(editor: Editor, source: HistoryEntry['source'], steps: Step[], base: string, gap: number): Promise<HistoryEntry[]> {
    const runs: Step[][] = []
    // A version whose bytes an earlier one had (not the one just before):
    // a restore, an entry of its own whatever its time, so it is never
    // merged into the typing around it.
    const seen = new Set<string>()
    let alone = false
    // Live, a run also goes on while its author's changes keep to the
    // stretch of text the run changed so far (as a suggester's changes are
    // one suggestion, live/workspace.ts): a sentence typed live is one
    // entry whatever its pauses, and a change elsewhere starts another.
    let stretch: { from: number; to: number } | null = null
    let previous = base
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        // Live, each step reads the note at its prefix (a view of the
        // document, a few ms): the page is given back now and then, so a
        // long session's first read does not freeze it.
        if (source === 'live' && i > 0 && i % 25 === 0) await new Promise((resolve) => setTimeout(resolve))
        let change: { from: number; to: number; toBefore: number } | null = null
        // Every step's text read (cached): its hash tells a restore.
        const now = await step.text()
        if (source === 'live') change = changedRange(previous, now)
        previous = now
        const restore = !!step.content && seen.has(step.content) && steps[i - 1]?.content !== step.content
        if (steps[i - 1]?.content) seen.add(steps[i - 1].content!)
        const run = runs[runs.length - 1]
        const last = run?.[run.length - 1]
        let continues = !!run && !restore && !alone && last.author === step.author
        if (continues && step.time - last.time >= gap) {
            continues = source === 'live' && !!stretch && !!change && change.from <= stretch.to && change.toBefore >= stretch.from
        }
        if (continues) run.push(step)
        else {
            runs.push([step])
            stretch = null
        }
        // The run's stretch, carried to the text after this change.
        if (change) {
            const c = change
            const map = (p: number) => (p <= c.from ? p : p >= c.toBefore ? p + c.to - c.toBefore : c.to)
            stretch = stretch ? { from: Math.min(map(stretch.from), c.from), to: Math.max(map(stretch.to), c.to) } : { from: c.from, to: c.to }
        }
        alone = restore
    }
    const out: HistoryEntry[] = []
    let before = base
    for (const run of runs) {
        const after = await run[run.length - 1].text()
        // A change of the text's ends alone (a trailing blank line, a live
        // document's last empty paragraph) is no change a person made.
        if (after.trim() !== before.trim()) {
            out.push({
                // By its first member: a run grows at its end only (the
                // person typing on), so its row stays the same row.
                id: `${source === 'version' ? 'v' : 'l'}:${run[0].id}`,
                source,
                author: run[0].author,
                name: authorName(editor, run[0].author),
                from: run[0].time,
                to: run[run.length - 1].time,
                count: run.length,
                before,
                after,
                restores: null,
            })
        }
        before = after
    }
    return out.reverse()
}

/** Where `b` differs from `a`: from the common start to the common end
 *  (`toBefore` in `a`, `to` in `b`). */
function changedRange(a: string, b: string): { from: number; to: number; toBefore: number } | null {
    if (a === b) return null
    let from = 0
    while (from < a.length && from < b.length && a[from] === b[from]) from++
    let end = 0
    while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
    return { from, to: b.length - end, toBefore: a.length - end }
}

/** The note's saved versions, oldest first, as steps. */
async function versionSteps(log: ReadableLog, path: string): Promise<{ steps: Step[]; base: string }> {
    const newestFirst = (await log.history(path).catch(() => [] as FileVersion[])).slice(0, MAX_VERSIONS + 1)
    // The version before the oldest read is the base (when there is one past the cap).
    const capped = newestFirst.length > MAX_VERSIONS
    const kept = capped ? newestFirst.slice(0, MAX_VERSIONS) : newestFirst
    const textOf = async (version: FileVersion) => {
        if (version.deleted) return ''
        let text = versionTexts.get(version.id)
        if (text === undefined) {
            // A note's named fences' bodies left out: their files' history,
            // not the note's.
            text = decoder.decode(await log.read(version))
            if (/\.md$/i.test(version.path)) text = withoutFileBodies(text)
            // Kept for the panel's next read (a note's recent versions;
            // a few hundred texts at most are read each time).
            if (versionTexts.size > 2000) versionTexts.clear()
            versionTexts.set(version.id, text)
        }
        return text
    }
    const base = capped ? await textOf(newestFirst[MAX_VERSIONS]).catch(() => '') : ''
    const steps = kept.reverse().map((version) => {
        let text: Promise<string> | null = null
        // The text's hash, not the bytes' (`version.content`): the history's
        // texts leave named fences' bodies out, so a restore (written with
        // the bodies of now) is told by the text it restores.
        const step: Step = { id: version.id, author: version.author ?? null, time: version.time, text: () => (text ??= textOf(version).catch(() => '').then((t) => ((step.content = hashText(t)), t))) }
        return step
    })
    return { steps, base }
}

/** The texts of a session's prefixes (`liveSteps`). */
const liveTexts = new WeakMap<object, Map<string, string>>()
/** The versions' texts, by version id (a version never changes). */
const versionTexts = new Map<string, string>()

/** A short hash of a text (FNV-1a), to tell texts apart. */
function hashText(text: string): string {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
    return `${(h >>> 0).toString(16)}:${text.length}`
}

/** The live session's changes, oldest first, as steps (each one's text the
 *  note with it and every change before it). */
function liveSteps(editor: Editor, live: LiveStorage): { steps: Step[]; base: (() => string) | null } {
    const session = live.session
    if (!session) return { steps: [], base: null }
    const serializer = (editor.storage as unknown as { markdown: { serializer: { serialize(doc: PMNode): string } } }).markdown.serializer
    const all = session.changeLog()
    // The latest changes only (a session kept for months holds tens of
    // thousands); the note before them is the base, as the oldest step's
    // "before": the first step kept reads the text of all before it.
    const log = all.slice(-MAX_CHANGES)
    const offset = all.length - log.length
    // The heads after each prefix, carried along the log once: a change
    // added takes its deps' place among the heads.
    const heads = new Set<string>()
    const headsAfter: string[][] = []
    for (const change of all) {
        for (const dep of change.deps) heads.delete(dep)
        heads.add(change.hash)
        headsAfter.push([...heads])
    }
    // The note after the first i changes, kept per session: Automerge keeps
    // its changes in order and appends new ones, so a prefix read once is
    // the same prefix at the next read (the key names its length and its
    // last change: a reordering misses it, and reads again).
    let kept = liveTexts.get(session)
    if (!kept) liveTexts.set(session, (kept = new Map()))
    const cache = kept
    const textAt = (i: number) => {
        const key = `${i}:${all[i].hash}`
        let markdown = cache.get(key)
        if (markdown === undefined) {
            const doc = session.docAt(headsAfter[i])
            markdown = doc ? withoutFileBodies(serializer.serialize(doc)) : ''
            cache.set(key, markdown)
        }
        return markdown
    }
    const base = offset > 0 ? () => textAt(offset - 1) : null
    const steps = log.map((change, j) => {
        const i = offset + j
        let text: Promise<string> | null = null
        const step: Step = {
            id: change.hash,
            author: change.author ? keyOfHex(change.author) : null,
            time: change.time * 1000,
            text: () => (text ??= Promise.resolve().then(() => {
                const markdown = textAt(i)
                // The text's own hash, a version's `content` (a restore is
                // told by it).
                step.content = hashText(markdown)
                return markdown
            })),
        }
        return step
    })
    return { steps, base }
}

/**
 * The note's history, newest first: its versions and, while it is live, its
 * live changes after them (above). Empty when the editor has neither (no
 * version log, not live) or no note is open.
 */
export async function loadHistory(editor: Editor): Promise<HistoryEntry[]> {
    const persistence = persistenceOf(editor)
    const path = persistence?.options.filepath
    if (!persistence || !path) return []
    const gap = gapOf(editor)
    const live = (editor.storage as unknown as { liveSession?: LiveStorage }).liveSession
    const { steps: changes, base: liveBase } = live?.session && live.live ? liveSteps(editor, live) : { steps: [], base: null }
    const log = readable(persistence.options.versions ?? historyLogOf(editor))
    const versions = log ? await versionSteps(log, path) : { steps: [], base: '' }
    let entries: HistoryEntry[]
    if (changes.length === 0) {
        entries = await group(editor, 'version', versions.steps, versions.base, gap)
    } else {
        // The versions before the session's first change, then the changes,
        // the first of them on the last such version's text.
        const start = changes[0].time
        const older = versions.steps.filter((step) => step.time < start)
        const olderEntries = await group(editor, 'version', older, versions.base, gap)
        const base = liveBase ? liveBase() : older.length ? await older[older.length - 1].text() : versions.base
        entries = [...(await group(editor, 'live', changes, base, gap)), ...olderEntries]
    }
    // An entry whose text is an earlier one's: a restore of it, said so.
    for (let i = 0; i < entries.length; i++) {
        const earlier = entries.slice(i + 2).find((other) => other.after === entries[i].after)
        entries[i].restores = earlier?.id ?? null
    }
    return entries
}

/** The host's log for the history alone (`history: { versions }`), where
 *  the editor's loads and saves do not go through one. */
function historyLogOf(editor: Editor): unknown {
    return (editor.storage as unknown as { historyPanel?: { log?: unknown } }).historyPanel?.log ?? null
}

// ------------------------------------------------------------------------------
// What an entry did, in words
// ------------------------------------------------------------------------------

/** How many words an entry added and took out, and the words themselves,
 *  in short (what was added, else what was taken out): the row's quote. */
export function wordCounts(before: string, after: string): { added: number; removed: number; excerpt: string } {
    let added = 0
    let removed = 0
    let put = ''
    let taken = ''
    const words = (text: string) => (text.match(/[\p{L}\p{N}_']+/gu) ?? []).length
    for (const part of wordDiff(before, after)) {
        if (part.added) {
            added += words(part.value)
            if (put.length < 120) put += `${put ? ' … ' : ''}${part.value.trim()}`
        } else if (part.removed) {
            removed += words(part.value)
            if (taken.length < 120) taken += `${taken ? ' … ' : ''}${part.value.trim()}`
        }
    }
    const quote = (put.trim() || taken.trim()).replace(/\s+/g, ' ')
    return { added, removed, excerpt: quote.length > 80 ? `${quote.slice(0, 79)}…` : quote }
}

// ------------------------------------------------------------------------------
// Going back
// ------------------------------------------------------------------------------

/** Why this editor may not restore or undo, or null when it may. */
export function mayNotRewind(editor: Editor): string | null {
    const share = shareOf(editor)?.state?.share
    if (share && !covers(share.role, 'contribute')) return share.role === 'read' ? 'Read only: this link may not change the note' : 'Commenting only: this link may not change the note'
    if (!editor.isEditable) return 'Read only'
    return null
}

/** Make the note's text `markdown`, as an edit of the note (one step in the
 *  undo history, the part that differs replaced), then saved. */
export async function setNoteText(editor: Editor, markdown: string): Promise<boolean> {
    const path = persistenceOf(editor)?.options.filepath
    if (!path) return false
    const docs = openDocuments(editor)
    const doc = await docs.read(path)
    if (!doc) return false
    if (doc.text === markdown) return true
    const result = await docs.edit(path, doc.version, [{ range: { from: 0, to: doc.text.length }, text: markdown }])
    return result.ok
}

/** A run of words an entry changed: where in the text it left (`from`–`to`
 *  of `after`), and what stood there before. */
export interface Part {
    from: number
    to: number
    /** What the entry put there (taken out by the undo). */
    text: string
    /** What the undo puts back. */
    back: string
}

/** The parts that turn `a` into `b`, each as a range of `a` and its replacement. */
function partsOf(changes: WordChange[]): { from: number; to: number; insert: string; text: string }[] {
    const out: { from: number; to: number; insert: string; text: string }[] = []
    let at = 0
    let open: { from: number; to: number; insert: string; text: string } | null = null
    for (const change of changes) {
        if (change.added) {
            open ??= { from: at, to: at, insert: '', text: '' }
            open.insert += change.value
        } else if (change.removed) {
            open ??= { from: at, to: at, insert: '', text: '' }
            open.text += change.value
            at += change.value.length
            open.to = at
        } else {
            if (open) out.push(open)
            open = null
            at += change.value.length
        }
    }
    if (open) out.push(open)
    return out
}

export interface UndoResult {
    /** The text with the parts undone that still could be. */
    text: string
    applied: Part[]
    /** Parts left as they are: a later change touched them (`changed`), or
     *  undoing them alone would have changed their block's structure
     *  (`structure`). */
    skipped: (Part & { why: 'changed' | 'structure' })[]
}

/** Markdown's syntax: a part holding any of it changes structure (a
 *  fence's backticks, a link's brackets, emphasis, a list's marker, a line
 *  break), and is undone with the rest of its block's syntax or not at
 *  all. A part of words, spaces and sentence punctuation is undone alone. */
const SYNTAX = /[*_`[\]()<>#|~!\\+=\n-]/

/**
 * Undo one entry over what came after it: a three-way merge of the entry's
 * inverse (`after` → `before`) into `now`, whose common base is `after`.
 *
 * Its parts are runs of words (`wordDiff`), each undone where its words
 * stand, in `now`, as the entry left them: a later change over them or
 * right against them (closed ranges: a word rewritten next to the
 * asterisks the entry put round it left `quite**`) leaves the part as it
 * is (`changed`). A part of words alone is undone alone, so one word fixed
 * since in another's sentence leaves the rest of the sentence undoable.
 * A part with Markdown's syntax in it goes with every syntax part of its
 * block (markdown-it's blocks of `after` and of `before`, `blocks`: a
 * fence open to close, a list item, a table, a paragraph): half a fence's
 * change undone left it open. Then a check: each block of the result that
 * an undo of words alone touched is read again (`shape`) and must have the
 * structure it had (its nodes, marks and their extents); a block that does
 * not is left as it is (`structure`).
 */
export function undoParts(before: string, after: string, now: string, blocks?: (text: string) => [number, number][], shape?: (block: string) => string): UndoResult {
    const syntax = (part: { text: string; insert: string }) => SYNTAX.test(part.text) || SYNTAX.test(part.insert)
    // The entry's words taken out a word at a time: a sentence it added
    // is one run, and one word of it fixed since must leave the rest of
    // the sentence undoable (a replacement stays whole: its words have no
    // place of their own to go back to).
    const runs = partsOf(wordDiff(after, before))
    const inverse = runs.flatMap((part, run) => {
        if (part.insert || syntax(part)) return [{ ...part, run, word: true }]
        return [...part.text.matchAll(WORD_TOKENS)].map((token) => ({ from: part.from + token.index!, to: part.from + token.index! + token[0].length, text: token[0], insert: '', run, word: /[\p{L}\p{N}_']/u.test(token[0]) }))
    })
    const since = partsOf(wordDiff(after, now))
    // Touched: a later change over the part or right against it.
    const against = (part: { from: number; to: number }) => since.some((later) => later.from <= part.to && part.from <= later.to)
    // A run split into words: each word kept where touched; a space kept
    // when the word after it is (the last space, when the word before it
    // is); punctuation kept with the word before it (the first, with the
    // next word): "late" fixed since in " Quince ripens late in autumn."
    // leaves " early", and a full stop right against later words is no
    // word of its own to keep.
    const kept = inverse.map((part) => part.word && against(part))
    inverse.forEach((part, i) => {
        if (part.word) return
        const same = (j: number) => j >= 0 && j < inverse.length && inverse[j].run === part.run
        if (/^\s+$/.test(part.text)) kept[i] = same(i + 1) ? kept[i + 1] : same(i - 1) && kept[i - 1]
    })
    inverse.forEach((part, i) => {
        if (part.word || /^\s+$/.test(part.text)) return
        const same = (j: number) => j >= 0 && j < inverse.length && inverse[j].run === part.run
        let next = i + 1
        while (same(next) && /^\s+$/.test(inverse[next].text)) next++
        kept[i] = same(i - 1) ? kept[i - 1] : same(next) && kept[next]
    })
    const touched = (_part: unknown, i: number) => kept[i]
    // The blocks tile the text: each runs to the next one's start.
    const tiles = (text: string) => {
        const found = blocks ? blocks(text).sort((x, y) => x[0] - y[0]) : []
        return found.map(([from], i): [number, number] => [i === 0 ? 0 : from, i + 1 < found.length ? found[i + 1][0] : text.length + 1])
    }
    const within = (spans: [number, number][], range: { from: number; to: number }, offset = 0) =>
        spans.flatMap(([from, to], i) => (range.to > range.from ? range.from < to && from < range.to : range.from >= from && range.from < to) ? [offset + i] : [])
    const spansAfter = tiles(after)
    const spansBefore = tiles(before)
    let shiftBefore = 0
    const inBefore = inverse.map((part) => {
        const from = part.from + shiftBefore
        shiftBefore += part.insert.length - (part.to - part.from)
        return { from, to: from + part.insert.length }
    })
    // Syntax parts sharing a block (of either text) are one group.
    const group = inverse.map((_, i) => i)
    const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])))
    const owner = new Map<number, number>()
    inverse.forEach((part, i) => {
        if (!syntax(part)) return
        for (const block of [...within(spansAfter, part), ...within(spansBefore, inBefore[i], spansAfter.length)]) {
            const other = owner.get(block)
            if (other === undefined) owner.set(block, i)
            else group[find(i)] = find(other)
        }
    })
    const left = new Set(inverse.flatMap((part, i) => (touched(part, i) ? [find(i)] : [])))
    // The edits to `now`, each part at its place there.
    const edits = inverse.map((part, i) => {
        let shift = 0
        for (const later of since) if (later.to <= part.from) shift += later.insert.length - (later.to - later.from)
        return { i, from: part.from + shift, to: part.to + shift, insert: part.insert, ok: !left.has(find(i)) }
    })
    // The check: a block of `now` given undos of words alone keeps its shape.
    const why = new Map<number, 'changed' | 'structure'>()
    for (const edit of edits) if (!edit.ok) why.set(edit.i, 'changed')
    if (shape && blocks) {
        for (const [from, to] of tiles(now)) {
            const mine = edits.filter((edit) => edit.ok && edit.from >= from && edit.from < to)
            if (!mine.length || mine.some((edit) => syntax(inverse[edit.i]))) continue
            const block = now.slice(from, Math.min(to, now.length))
            let undone = block
            for (const edit of [...mine].sort((x, y) => y.from - x.from)) undone = undone.slice(0, edit.from - from) + edit.insert + undone.slice(edit.to - from)
            if (shape(block) === shape(undone)) continue
            for (const edit of mine) {
                edit.ok = false
                why.set(edit.i, 'structure')
            }
        }
    }
    let text = now
    for (const edit of edits.filter((e) => e.ok).sort((x, y) => y.from - x.from)) text = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
    const record = (i: number) => ({ from: inverse[i].from, to: inverse[i].to, text: inverse[i].text, back: inverse[i].insert })
    return {
        text,
        applied: edits.filter((e) => e.ok).map((e) => record(e.i)),
        skipped: edits.filter((e) => !e.ok).map((e) => ({ ...record(e.i), why: why.get(e.i) ?? 'changed' })),
    }
}

/**
 * A block's structure as the editor reads it, its words aside: its nodes'
 * types and attributes (a link's target among them), and each text run's
 * marks with the run's place in the block's words (so a mark that grew or
 * shrank over a word shows). `undoParts`'s check.
 */
export function markdownShape(editor: Editor): (block: string) => string {
    const storage = (editor.storage as unknown as { markdown: { parser: { parse(text: string): string } } }).markdown
    return (block) => {
        const doc = createDocument(storage.parser.parse(block), editor.schema, editor.options.parseOptions)
        const out: string[] = []
        let words = 0
        doc.descendants((node) => {
            if (node.isText) {
                const count = (node.text!.match(/[\p{L}\p{N}_']+/gu) ?? []).length
                if (node.marks.length) out.push(`${node.marks.map((mark) => `${mark.type.name}${JSON.stringify(mark.attrs)}`).join('+')}@${words}:${count}`)
                words += count
                return false
            }
            out.push(`${node.type.name}${node.isTextblock || node.isLeaf ? JSON.stringify(node.attrs) : ''}`)
            return true
        })
        return out.join(' ')
    }
}

// ------------------------------------------------------------------------------
// Blocks, and the files named fences show
// ------------------------------------------------------------------------------

/**
 * The blocks of a note's Markdown, as character ranges: markdown-it's
 * blocks (each item of a list, each block of a quote, a fence whole, a
 * table whole), read with the editor's own parser. What `undoParts` keeps
 * whole.
 */
export function markdownBlocks(editor: Editor): (text: string) => [number, number][] {
    const md = (editor.storage as unknown as { markdown?: { parser?: { md?: { parse(src: string, env: object): { type: string; map: [number, number] | null; level: number; nesting: number }[] } } } }).markdown?.parser?.md
    return (text) => {
        if (!md) return [[0, text.length]]
        const starts = [0]
        for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
        const offset = (line: number) => (line < starts.length ? starts[line] : text.length)
        const out: [number, number][] = []
        let inside = -1
        for (const token of md.parse(text, {})) {
            if (inside >= 0) {
                if (token.level === inside && token.nesting === -1) inside = -1
                continue
            }
            if (!token.map || token.nesting === -1) continue
            // Containers are gone into: their items and blocks are the blocks.
            if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open' || token.type === 'blockquote_open') continue
            out.push([offset(token.map[0]), Math.max(offset(token.map[0]), offset(token.map[1]) - 1)])
            if (token.nesting === 1) inside = token.level
        }
        return out
    }
}

/** A fence's opening line whose info names a file (a word with a dot in
 *  it, codeblock.ts's `fenceInfo`; a doodle's second word). */
const NAMED_FENCE = /^([ \t>]*(?:[-*+]|\d+[.)])?[ \t]*)(`{3,}|~{3,})[ \t]*(?:doodle[ \t]+)?([^\s`]*\.[^\s`]*)/

/**
 * The note's text without its named fences' bodies: what such a fence
 * holds is its file's text (read into it as the note loads, written back
 * to the file as it is edited), the file's history, not the note's. Without
 * this, a note's first save after the seed (whose named fences are empty)
 * was "Added 5613 words", and a restore wrote an old body into the file.
 */
export function withoutFileBodies(text: string): string {
    const lines = text.split('\n')
    const out: string[] = []
    for (let i = 0; i < lines.length; i++) {
        out.push(lines[i])
        const open = NAMED_FENCE.exec(lines[i])
        if (!open) continue
        const marker = open[2]
        let close = -1
        for (let j = i + 1; j < lines.length; j++) {
            const line = lines[j].replace(/^[ \t>]*/, '')
            if (line.startsWith(marker[0].repeat(marker.length)) && /^[`~]+[ \t]*$/.test(line)) {
                close = j
                break
            }
        }
        if (close < 0) continue
        out.push(lines[close])
        i = close
    }
    return out.join('\n')
}

/**
 * `text` (bodies stripped, `withoutFileBodies`) with each named fence's
 * body as it stands now: the note's own fence of that file and lines if it
 * has one, else the file's text (those lines of it). So a restore or an
 * undo of the note writes nothing into another file.
 */
export async function withFileBodies(editor: Editor, text: string): Promise<string> {
    const storage = (editor.storage as unknown as { markdown: { serializer: { serialize(doc: PMNode): string } } }).markdown
    const doc = await noteWithFiles(editor, text)
    return doc === null ? text : storage.serializer.serialize(doc)
}

/**
 * `text` parsed as the note, each named fence the note's own node of that
 * file and lines (the very node: a fence's body keeps its file's last
 * newline, which Markdown drops, so a fence put back as text differed
 * from the one in the note, was replaced, and wrote its file again
 * without it), or one with its file's text; null when it names none.
 */
export async function noteWithFiles(editor: Editor, text: string): Promise<PMNode | null> {
    const storage = (editor.storage as unknown as { markdown: { parser: { parse(text: string): string } } }).markdown
    const doc = createDocument(storage.parser.parse(text), editor.schema, editor.options.parseOptions)
    const keyOf = (node: PMNode) => `${node.attrs.file}#${node.attrs.lines ?? ''}`
    const named = (node: PMNode) => node.type.name === 'ezcodeBlock' && !!node.attrs.file
    // The note's own fences now, by file and lines, in order.
    const current = new Map<string, PMNode[]>()
    editor.state.doc.descendants((node) => {
        if (named(node)) current.set(keyOf(node), [...(current.get(keyOf(node)) ?? []), node])
        return true
    })
    const fs = persistenceOf(editor)?.options.fs as { readFile?: (path: string) => Promise<string> } | undefined
    const places: { pos: number; node: PMNode }[] = []
    doc.descendants((node, pos) => {
        if (named(node)) places.push({ pos, node })
        return true
    })
    if (!places.length) return doc
    const nodes: PMNode[] = []
    for (const { node } of places) {
        const same = current.get(keyOf(node))?.shift()
        if (same) {
            nodes.push(same)
            continue
        }
        const file = await fs?.readFile?.(node.attrs.file).catch(() => null)
        if (file == null) {
            nodes.push(node)
            continue
        }
        const range = /^L(\d+)(?:-L(\d+))?$/.exec(node.attrs.lines ?? '')
        const body = range ? String(file).split('\n').slice(Number(range[1]) - 1, Number(range[2] ?? range[1])).join('\n') : String(file)
        nodes.push(node.type.create(node.attrs, body ? editor.schema.text(body) : null, node.marks))
    }
    let out = doc
    for (let k = places.length - 1; k >= 0; k--) {
        const { pos, node } = places[k]
        out = out.replace(pos, pos + node.nodeSize, new Slice(Fragment.from(nodes[k]), 0, 0))
    }
    return out
}

/** Make the note `next` (a document of its schema), replacing only the part
 *  that differs, as one step in the undo history; then saved. */
export async function setNoteDoc(editor: Editor, next: PMNode): Promise<boolean> {
    const persistence = persistenceOf(editor)
    if (!persistence?.options.filepath) return false
    const current = editor.state.doc
    const start = current.content.findDiffStart(next.content)
    if (start !== null) {
        let { a: endA, b: endB } = current.content.findDiffEnd(next.content)!
        const overlap = start - Math.min(endA, endB)
        if (overlap > 0) {
            endA += overlap
            endB += overlap
        }
        editor.view.dispatch(closeHistory(editor.state.tr.replace(start, endA, next.slice(start, endB))).setMeta('ezco-edit', true))
    }
    await persistence.save()
    return true
}
