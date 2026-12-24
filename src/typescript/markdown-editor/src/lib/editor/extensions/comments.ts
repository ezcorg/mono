// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Comments (comments RFC): every comment is a document. A note may hold
 * reference blocks, an embed of a range of another document with text
 * under it (`![[Plan#:~:text=ship%20it]]` and then the commentary); each is
 * a comment on that range. A reply is a document referencing a range of a
 * comment's text; a thread is what the index gathers by following
 * references. Reactions (and resolution, a ✅) are per-identity state the
 * host keeps (`Reactions`), never documents.
 *
 * This extension finds, for the open note, every comment about it
 * (`CommentIndex.about`), where each one's target is in the note (a text
 * fragment, a pin, a block id or a heading), the replies under each and
 * their reactions; highlights the targets; keeps a comment's link pointing
 * at its text as the note is edited here (rewritten where the comment lives
 * when the note is saved); and has the commands. Creating a comment makes a
 * document, `comments/<note>/<author> <time>.md`, whose first line is the
 * reference and whose body is the comment; "open" loads that document in
 * the editor itself, where a longer comment is written. What is typed and
 * not yet posted is a draft, kept in this browser on its own.
 */
import { Extension, type Editor } from '@tiptap/core'
import { settingsOf } from '../settings'
import { keyFor, keysPlugin, matchesKey } from '../keys'
import { clearDraft, draftKey, readDraft, writeDraft } from './comment-render'
import { HOVER_SCOPE, commentsUnder, hoverOf, rangeClass } from './comment-hover'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Selection, type Transaction } from '@tiptap/pm/state'
import type { Mapping } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { basename, dirname, joinPath, normalizePath, type FileOperations, type VfsInterface } from '@joinezco/storage'
import { findTextFragment, formatReference, formatTextFragment, parseTextFragment, referenceKey, referencesIn, spliceReference, textFragmentFor, type CommentIndex, type CommentRef, type Reaction, type Reactions, type Wikilink } from '@joinezco/vault'
import { docText, findBlockId, findFragment, findPin, locateTextFragment, textOffset, type DocText } from './fragment'
import { documentId } from './front-matter'
import { loadedDocumentMeta, openNotePath, persistenceOf } from './filesystem'
import { shareOf } from '../live/share'

// ── What the plugin knows ───────────────────────────────────────────────────

export interface Range {
    from: number
    to: number
}

export interface CommentTarget {
    link: Wikilink
    /** Where it is in this note; null for the whole note or one not found. */
    range: Range | null
    /** Found only approximately: its text changed outside the editor. */
    approximate: boolean
    /** Names a place in this note that is not there. */
    orphaned: boolean
    /** The whole of this note: no fragment, or a quote of all its text (a
     *  reply quotes the whole of the comment it answers). Nothing to
     *  highlight; its card sits at the top. */
    whole: boolean
}

/** A comment: a reference in a document, with what answers it. */
export interface CommentInfo {
    /** The document and line the reference is at. */
    id: string
    ref: CommentRef
    /** Who wrote it and when, as the document's name says (`theo 2026-09-26
     *  14.02.md`); the document's name otherwise. */
    author: string
    time: string
    body: string
    target: CommentTarget
    /** Documents referencing this comment's text (or its document). */
    replies: CommentInfo[]
    /** Every identity's reactions to it; a ✅ resolves it. */
    reactions: Reaction[]
    resolved: boolean
    /** Where it sits in the note (its target found here), or null. */
    anchor: number | null
}

interface CommentsState {
    comments: CommentInfo[]
    /** The comment looked at. */
    active: string | null
    /** The comments open over the note (where nothing beside the note
     *  shows them): the one looked at is among them. */
    open: string[]
    /** Text chosen for a comment not yet written. */
    draft: { ranges: Range[] } | null
    decorations: DecorationSet
    /** The note whose comments were last read in full (null before the
     *  first read lands): what is shown is what its index answered. */
    readFor: string | null
    /** A comment just posted, to look at once a reading has it. */
    reveal: string | null
}

interface CommentsMeta {
    /** Look at this comment once it is read (one just posted). */
    reveal?: string
    /** What the index found (a read). */
    found?: CommentInfo[]
    /** The note `found` is for. */
    readFor?: string | null
    /** Look at a comment (opened too), or at none (every one closed). */
    active?: string | null
    /** Open these comments over the note, or, all of them open, close them. */
    toggle?: string[]
    draft?: { ranges: Range[] } | null
}

export const commentsKey = new PluginKey<CommentsState>('comments')

/** The mark of a resolved comment: a ✅ reaction from anyone. */
export const RESOLVED = '✅'
/** A reopening: a reaction line of the reopener's own (no emoji shown).
 *  A thread is resolved when its latest ✅ or reopening, across every
 *  identity's reactions (by time, then identity), is a ✅: a reopening is
 *  the reopener's, since nobody writes another's reactions file (m5). */
export const REOPENED = 'reopened'

/** Whether `reactions` leave a thread resolved: its latest ✅ or reopening. */
export function resolvedBy(reactions: Reaction[]): boolean {
    const marks = reactions.filter((r) => r.emoji === RESOLVED || r.emoji === REOPENED)
    marks.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0))
    return marks[marks.length - 1]?.emoji === RESOLVED
}
/** What a deleted comment's body says when replies keep it in place. */
export const DELETED_BODY = '[deleted]'
/** Where a note's comments go: `comments/<note>/`. */
const COMMENTS_DIR = 'comments'

/** The document name a comment is given: who and when. */
export function commentFileName(author: string, now = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${author} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.md`
}

/** Who and when, read back from a comment document's name (`theo
 *  2026-09-26 14.02.md`, `… 14.02 2.md` for another in the same minute, or
 *  either with the ` (…)` a conflict's copy is named by). */
export function authorOf(path: string): { author: string; time: string } {
    const stem = basename(path).replace(/\.md$/i, '')
    const m = /^(\S+) (\d{4}-\d{2}-\d{2}) (\d{2})\.(\d{2})(?: \d+)?(?: \([^)]*\))?$/.exec(stem)
    return m ? { author: m[1], time: `${m[2]}T${m[3]}:${m[4]}` } : { author: stem, time: '' }
}

/** The folder a comment on `doc` goes in: the note's (`comments/` and its
 *  path without `.md`: `comments/plan/` for `plan.md`, `comments/docs/plan/`
 *  for `docs/plan.md`), or the folder the commented document already sits
 *  in when it is itself a comment. By the full path, not the name alone: a
 *  share of `notes/plan.md` replicates its comment folder, and comments on
 *  an unshared `docs/plan.md` once landed in it (5b). The vault's
 *  `commentFolderOf` (share.ts) agrees. */
export function commentsFolderFor(doc: string): string {
    const clean = normalizePath(doc)
    const dir = dirname(clean)
    if (dir === COMMENTS_DIR || dir.startsWith(`${COMMENTS_DIR}/`)) return dir
    return joinPath(COMMENTS_DIR, clean.replace(/\.md$/i, ''))
}

/** The link to `doc` (a vault path) as a wikilink target: the path without `.md`. */
export const linkTarget = (doc: string) => normalizePath(doc).replace(/\.md$/i, '')

/** A reaction's `ref` for a comment: its link as written, without brackets. */
export const refKey = referenceKey

/**
 * Where a target is in this note. A text fragment is looked for as
 * written; when the note was read afresh (`approximate`), also where its
 * text nearly matches; while the note is edited here, where the quote was
 * is mapped through the edit instead (`mapped`), so a quote whose words
 * are being changed stays with them and is rewritten to what they are now.
 */
function locate(doc: PMNode, link: Wikilink, text: () => DocText, approximate: boolean, mapped: Range | null): CommentTarget {
    const target: CommentTarget = { link, range: null, approximate: false, orphaned: false, whole: false }
    const fragment = link.fragment?.trim()
    if (!fragment) return { ...target, whole: true }
    const at = (range: Range, approximate: boolean): CommentTarget => ({ ...target, range, approximate, whole: coversAll(doc, range) })
    if (fragment.startsWith(':~:text=')) {
        const found = locateTextFragment(doc, fragment, undefined, text(), approximate)
        if (found) return at({ from: found.from, to: found.to }, !found.exact)
        if (mapped && mapped.to > mapped.from) return at(mapped, true)
        return { ...target, orphaned: true }
    }
    const range = fragment.startsWith('^') ? findBlockId(doc, fragment.slice(1)) : findPin(doc, fragment) ?? findFragment(doc, fragment)
    return range ? at({ from: range.from, to: range.to }, false) : { ...target, orphaned: true }
}

/** Whether `range` holds all of the note's text: no words outside it
 *  (blank space, and what is not text, such as the reference a comment's
 *  document opens with, aside). */
function coversAll(doc: PMNode, range: Range): boolean {
    let all = true
    doc.descendants((node, pos) => {
        if (!all) return false
        if (!node.isText || !node.text) return true
        const before = node.text.slice(0, Math.max(0, Math.min(node.text.length, range.from - pos)))
        const after = node.text.slice(Math.max(0, Math.min(node.text.length, range.to - pos)))
        if (before.trim() || after.trim()) all = false
        return true
    })
    return all
}

/** The comments, their targets found in `doc`. */
function place(doc: PMNode, comments: CommentInfo[], approximate: boolean, previous?: { comments: CommentInfo[]; mapping: Mapping }): CommentInfo[] {
    let flat: DocText | null = null
    const text = () => (flat ??= docText(doc))
    const mapped = (id: string): Range | null => {
        const was = previous?.comments.find((c) => c.id === id)?.target.range
        if (!was || !previous) return null
        return { from: previous.mapping.map(was.from, 1), to: previous.mapping.map(was.to, -1) }
    }
    return comments.map((c) => {
        const target = locate(doc, c.ref.link, text, approximate, mapped(c.id))
        return { ...c, target, anchor: target.range?.from ?? null }
    })
}

/** Those of `ids` whose ranges lie wholly inside another comment's. */
function innerOf(comments: CommentInfo[], ids: string[]): string[] {
    const ranges = comments.filter((c) => c.target.range && !c.target.whole)
    return ids.filter((id) => {
        const r = ranges.find((c) => c.id === id)?.target.range
        return !!r && ranges.some((o) => o.id !== id && o.target.range!.from <= r.from && o.target.range!.to >= r.to)
    })
}

/**
 * A selection's range trimmed to the characters it holds: a drag ending at
 * the last character before a code window put the selection's end inside
 * the window (no character of it chosen), and the comment's range ran
 * into it (m5 acceptance). The ends move in past what holds no character
 * (a block's opening, an empty block, a code block's start); null when
 * nothing is left.
 */
export function trimmedToText(doc: PMNode, from: number, to: number): Range | null {
    let first = -1
    let last = -1
    doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isInline) return true
        const a = Math.max(pos, from)
        const b = Math.min(pos + node.nodeSize, to)
        if (b > a) {
            if (first < 0) first = a
            last = b
        }
        return false
    })
    return first >= 0 && last > first ? { from: first, to: last } : null
}

function decorate(doc: PMNode, comments: CommentInfo[], active: string | null, draft: CommentsState['draft']): DecorationSet {
    const decorations: Decoration[] = []
    const ranges: Range[] = []
    for (const c of comments) {
        const r = c.target.range
        if (!r || r.to <= r.from || c.target.whole) continue
        ranges.push(r)
    }
    for (const c of comments) {
        const r = c.target.range
        if (!r || r.to <= r.from || c.target.whole) continue
        // Every piece ProseMirror draws of the range (one per text node, and
        // more where another decoration splits it) carries the comment's
        // class, so a hover lights them all (comment-hover.ts).
        const classes = ['ezco-mde-comment', rangeClass(c.id)]
        if (c.id === active) classes.push('is-active')
        if (c.resolved) classes.push('is-resolved')
        decorations.push(Decoration.inline(r.from, r.to, { class: classes.join(' ') }))
        // Only the range's own first and last characters reach past their
        // glyphs (the tint's rounded ends), each by a one-character
        // decoration of its own, so no split (an overlapping comment, a
        // peer's selection) hands the reach to a piece in the middle: a
        // piece reaching over its neighbour painted over that neighbour's
        // last glyph (m5 comments-3). An end inside or against another
        // comment's range reaches nowhere: it would cover that one's glyph.
        const covered = (at: number, side: -1 | 1) => ranges.some((o) => o !== r && (side < 0 ? o.from < at && o.to >= at : o.from <= at && o.to > at))
        if (!covered(r.from, -1)) decorations.push(Decoration.inline(r.from, r.from + 1, { class: 'is-start' }))
        if (!covered(r.to, 1)) decorations.push(Decoration.inline(r.to - 1, r.to, { class: 'is-end' }))
    }
    // Where two comments' text overlaps, the overlap is marked deeper, so
    // it can be told from one comment's; clicking it looks at each in turn.
    for (const [from, to] of overlaps(ranges)) decorations.push(Decoration.inline(from, to, { class: 'ezco-mde-comment-stack' }))
    for (const r of draft?.ranges ?? []) {
        if (r.to <= r.from) continue
        decorations.push(Decoration.inline(r.from, r.to, { class: 'ezco-mde-comment is-draft' }))
        decorations.push(Decoration.inline(r.from, r.from + 1, { class: 'is-start' }), Decoration.inline(r.to - 1, r.to, { class: 'is-end' }))
    }
    return DecorationSet.create(doc, decorations)
}

// ── A draft's place ─────────────────────────────────────────────────────────
// What is typed for a new comment is kept in this browser until posted
// (comment-render.ts); its words are kept with it, as the quote the comment
// would carry, so the draft is found on its line again once the composer
// has closed, and opened there.

const DRAFT_TEXT = ''
const DRAFT_AT = 'at'

export interface KeptDraft {
    range: Range
    text: string
}

/** The note the drafts are keyed by (its path as the host gave it). */
function draftNote(editor: Editor): string | null {
    return persistenceOf(editor)?.options.filepath ?? null
}

/** Keep the words a draft is about (none: forget them). */
export function keepDraftAnchor(editor: Editor, range: Range | null): void {
    const key = draftKey(draftNote(editor), 'new', DRAFT_AT)
    if (!range || range.to <= range.from) return clearDraft(key)
    const flat = docText(editor.state.doc)
    const f = textFragmentFor(flat.text, textOffset(flat, range.from), textOffset(flat, range.to))
    if (f) writeDraft(key, formatTextFragment(f))
    else clearDraft(key)
}

/** Where a kept draft was found in a document, by the document: asked on
 *  every pass of the annotation column, found once per note and draft. */
const keptIn = new WeakMap<PMNode, { text: string; at: string; found: KeptDraft | null }>()

/** A draft kept for the note, found at its words. */
export function keptDraft(editor: Editor): KeptDraft | null {
    const note = draftNote(editor)
    const text = readDraft(draftKey(note, 'new', DRAFT_TEXT))
    const at = readDraft(draftKey(note, 'new', DRAFT_AT))
    if (!text || !at) return null
    const { doc } = editor.state
    const hit = keptIn.get(doc)
    if (hit && hit.text === text && hit.at === at) return hit.found
    const found = locateTextFragment(doc, at)
    const kept = found ? { range: { from: found.from, to: found.to }, text } : null
    keptIn.set(doc, { text, at, found: kept })
    return kept
}

/** The draft posted, or given up: nothing kept. */
export function clearNewDraft(editor: Editor): void {
    const note = draftNote(editor)
    clearDraft(draftKey(note, 'new', DRAFT_TEXT))
    clearDraft(draftKey(note, 'new', DRAFT_AT))
}

/** `open` with `id` among them. */
function opened(open: string[], id: string): string[] {
    return open.includes(id) ? open : [...open, id]
}

/** The stretches covered by two or more of `ranges`. */
function overlaps(ranges: Range[]): [number, number][] {
    const edges = [...new Set(ranges.flatMap((r) => [r.from, r.to]))].sort((a, b) => a - b)
    const out: [number, number][] = []
    for (let i = 0; i + 1 < edges.length; i++) {
        const [a, b] = [edges[i], edges[i + 1]]
        if (ranges.filter((r) => r.from <= a && r.to >= b).length < 2) continue
        const last = out[out.length - 1]
        if (last && last[1] === a) last[1] = b
        else out.push([a, b])
    }
    return out
}

/** The comment whose text is exactly `selection`: what following a link to
 *  the comment selects. */
function exactly(comments: CommentInfo[], selection: Selection): CommentInfo | null {
    if (selection.empty || !(selection instanceof TextSelection)) return null
    return comments.find((c) => c.target.range && c.target.range.from === selection.from && c.target.range.to === selection.to) ?? null
}

/** Ids of every pin in the document. */
function pinIds(doc: PMNode): Set<string> {
    const ids = new Set<string>()
    doc.descendants((node) => {
        for (const m of node.marks) if (m.type.name === 'span' && m.attrs.id) ids.add(m.attrs.id)
        return true
    })
    return ids
}

/** A pin id: `c-` and the time, then `-2`, `-3`… */
function freshPinId(taken: Set<string>): string {
    const base = `c-${Date.now().toString(36)}`
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
    taken.add(id)
    return id
}

/** A target for the text `range` holds: a text fragment unique in the note,
 *  or (when none can be) a pin put around it. */
function anchorFor(tr: Transaction, range: Range, note: string, flat: DocText, taken: Set<string>): Wikilink {
    const f = textFragmentFor(flat.text, textOffset(flat, range.from), textOffset(flat, range.to))
    if (f) return { target: note, fragment: formatTextFragment(f), alias: null }
    const id = freshPinId(taken)
    tr.addMark(range.from, range.to, tr.doc.type.schema.marks.span.create({ id }))
    return { target: note, fragment: id, alias: null }
}

/** The comment at `id`, wherever it is in the tree. */
export function commentAt(comments: CommentInfo[], id: string): CommentInfo | null {
    for (const c of comments) {
        if (c.id === id) return c
        const inner = commentAt(c.replies, id)
        if (inner) return inner
    }
    return null
}

// ── Reading: comments about a document, threaded ────────────────────────────

/** The text of a comment document, read once per gathering. */
type Texts = Map<string, Promise<string | null>>

/**
 * The comments about `doc`: every reference to it, each with the replies
 * that reference its text (or its document) and its reactions, recursively,
 * a document never followed twice.
 */
async function gather(
    doc: string,
    index: CommentIndex,
    reactions: Reactions | undefined,
    fs: VfsInterface | undefined,
    texts: Texts,
    seen: Set<string>,
): Promise<CommentInfo[]> {
    const refs = await index.about(doc).catch(() => [] as CommentRef[])
    const out: CommentInfo[] = []
    for (const ref of refs) {
        const { author, time } = authorOf(ref.source)
        const id = `${ref.source}#${ref.line}`
        const on = reactions ? await reactions.on(ref.source).catch(() => [] as Reaction[]) : []
        const key = refKey(ref.link)
        const mine = on.filter((r) => r.to.ref === key)
        const replies = seen.has(ref.source) ? [] : await gather(ref.source, index, reactions, fs, texts, new Set([...seen, ref.source]))
        // A reply references this comment's text: keep the ones whose target
        // falls in it (or names the whole document, when this is its only
        // comment).
        const siblings = await index.in(ref.source).catch(() => [] as CommentRef[])
        const text = fs ? await (texts.get(ref.source) ?? texts.set(ref.source, fs.readFile(ref.source).catch(() => null)).get(ref.source)!) : null
        const own = replies.filter((r) => {
            const f = r.ref.link.fragment?.trim()
            if (!f) return siblings.length <= 1 || siblings[0].line === ref.line
            if (!f.startsWith(':~:text=') || text === null) return true
            const parsed = parseTextFragment(f)
            const found = parsed ? findTextFragment(text, parsed) : null
            return !found || (found.from >= ref.start && found.to <= ref.end + 1)
        })
        out.push({
            id,
            ref,
            author,
            time,
            body: ref.body,
            target: { link: ref.link, range: null, approximate: false, orphaned: false, whole: false },
            replies: own,
            reactions: mine,
            resolved: resolvedBy(mine),
            anchor: null,
        })
    }
    return out
}

// ── Export ──────────────────────────────────────────────────────────────────

/** A W3C Web Annotation (https://www.w3.org/TR/annotation-model/). */
export type WebAnnotation = Record<string, unknown>

function annotationsOf(editor: Editor, comments: CommentInfo[]): WebAnnotation[] {
    const flat = docText(editor.state.doc)
    const noteId = documentId(editor)
    const source = noteId ? `urn:ezco:note:${noteId}` : openNotePath(editor) ?? 'urn:ezco:note'
    const quote = (from: number, to: number) => {
        const start = textOffset(flat, from)
        const end = textOffset(flat, to)
        return {
            source,
            selector: [
                { type: 'TextQuoteSelector', exact: flat.text.slice(start, end), prefix: flat.text.slice(Math.max(0, start - 32), start), suffix: flat.text.slice(end, end + 32) },
                { type: 'TextPositionSelector', start, end },
            ],
        }
    }
    const out: WebAnnotation[] = []
    const base = (c: CommentInfo) => ({
        '@context': 'http://www.w3.org/ns/anno.jsonld',
        id: `urn:ezco:comment:${c.ref.source}#${c.ref.line}`,
        type: 'Annotation',
        creator: { type: 'Person', nickname: c.author },
        ...(c.time ? { created: `${c.time}:00Z` } : {}),
        body: { type: 'TextualBody', value: c.body, format: 'text/markdown' },
    })
    const walk = (c: CommentInfo, parent: string | null) => {
        const id = `urn:ezco:comment:${c.ref.source}#${c.ref.line}`
        out.push({ ...base(c), motivation: parent ? 'replying' : 'commenting', target: parent ?? (c.target.range ? quote(c.target.range.from, c.target.range.to) : source) })
        for (const r of c.replies) walk(r, id)
    }
    for (const c of comments) walk(c, null)
    return out
}

// ── Writing: through the open note's version log ────────────────────────────

/** Who writes comments here: the host's author, unless the note shown is a
 *  share's held under a read grant (its log would refuse the document). */
function writer(editor: Editor, options: CommentsOptions): string | null {
    if (!options.author) return null
    return shareOf(editor)?.mayComment?.() === false ? null : options.author
}

/** Where the open note's comments are read: a joined share's own index
 *  while the editor's files are its store (`ShareStorage.heldComments`),
 *  else the host's. */
function sourceOf(editor: Editor, options: CommentsOptions): { index?: CommentIndex; reactions?: Reactions } {
    const held = shareOf(editor)?.heldComments?.(options.author ?? null)
    return held ?? { index: options.index, reactions: options.reactions }
}

/** The comment documents' writes for `editor`. */
function writesOf(editor: Editor, opts: () => CommentsOptions) {
    const persistence = () => persistenceOf(editor)
    const index = () => sourceOf(editor, opts()).index
    // The open note's files: a joined share's (through its log, which
    // refuses what the grant does not allow) while they are the
    // editor's, else the host's.
    const files = (): FileOperations | undefined => {
        const held = shareOf(editor)?.held()
        if (held) return held.files
        const codeblock = editor.extensionManager.extensions.find((e) => e.name === 'ezcodeBlock')
        return (codeblock?.options as { files?: FileOperations } | undefined)?.files
    }
    /**
     * Write a comment's document through the open note's version log
     * when it has one that keeps the path, else through `files` (a new
     * document) or the index (a change). A share replicates versions,
     * never bare files: written past the log (the vault's `files`, its
     * index's own write), a comment on a shared note stayed on this
     * replica (m4 item 1).
     */
    const logOf = () => {
        const versions = persistence()?.options.versions
        return versions && typeof versions.put === 'function' ? versions : undefined
    }
    const createDocument = async (path: string, text: string) => {
        const log = logOf()
        if (log && log.keeps(path)) {
            const result = await log.put(path, null, text)
            if (!result.ok) throw new Error(`${path} was written meanwhile`)
            return
        }
        const ops = files()
        if (!ops) throw new Error('Comments need the vault\'s files')
        await ops.create(path, text)
    }
    const updateReference = async (ref: CommentRef, next: { link: Wikilink; body: string } | null) => {
        const log = logOf()
        const fs = persistence()?.options.fs
        const ix = index()
        if (!log || !fs || !log.keeps(ref.source)) {
            if (!ix) throw new Error('No comment index')
            return void (await ix.update(ref, next))
        }
        // The vault's `update`, through the log: the reference found as
        // it was read, spliced, the document written on its head (or
        // removed when nothing is left of it).
        const head = await log.head(ref.source)
        const text = await fs.readFile(ref.source)
        const refs = referencesIn(text)
        const found = refs.find((r) => r.start === ref.start && r.text === ref.text) ?? refs.find((r) => r.text === ref.text)
        if (!found) throw new Error(`The reference in ${ref.source} changed since it was read`)
        const updated = spliceReference(text, found, next === null ? null : formatReference(next.link, next.body))
        if (next === null && !updated.trim()) {
            const ops = files()
            if (!ops) throw new Error('Comments need the vault\'s files')
            return void (await ops.remove(ref.source))
        }
        const result = await log.put(ref.source, head?.id ?? null, updated)
        if (!result.ok) throw new Error(`${ref.source} was written meanwhile`)
    }
    return { files, createDocument, updateReference }
}

// ── The extension ───────────────────────────────────────────────────────────

export interface CommentsOptions {
    /** The handle comments are written as. Without one they are shown, not written. */
    author?: string
    /** Comments about the note, wherever they live (a vault's `comments`). */
    index?: CommentIndex
    /** Reactions and resolution, per identity (a vault's `reactions`). */
    reactions?: Reactions
    /** A click on commented text looks at its comment (each in turn where
     *  comments overlap). Off by default: the comment's mark beside the
     *  note is the way to it, and a click on the text only places the caret. */
    openOnClick?: boolean
}

export interface CommentsStorage {
    /** Every comment about the open note, threaded. */
    comments: () => CommentInfo[]
    /** The note whose comments were last read in full (null before). */
    readFor: () => string | null
    /** A comment just posted, to be looked at once a reading has it. */
    revealing: () => string | null
    active: () => string | null
    /** The comments open over the note. */
    open: () => string[]
    draft: () => { ranges: Range[] } | null
    focus: (id: string | null) => void
    exportAnnotations: () => WebAnnotation[]
    /** Read the comments again. */
    refresh: () => Promise<void>
    /** Who is writing (null: nobody; comments are read-only). */
    author: () => string | null
    /** Whether reactions can be made. */
    canReact: () => boolean
    /** The comments whose ranges are lit by the pointer (on a piece of
     *  their words, their tag or their card), or set them (none: at rest). */
    hovered: () => string[]
    hover: (ids: string[]) => void
}

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        comments: {
            /** Choose the selection for a comment (the margin opens a composer
             *  by it). */
            startComment: () => ReturnType
            cancelComment: () => ReturnType
            /** A new comment document about `ranges` (the selection when none
             *  are given; none, and no selection, is a comment on the note),
             *  with `body`; `open` loads it as the note in the editor, to
             *  write at length. */
            addComment: (options: { body: string; ranges?: Range[]; open?: boolean }) => ReturnType
            /** A new document answering comment `id` (its text is what the
             *  reply references); `open` opens it as `addComment` does. */
            replyToComment: (id: string, body: string, options?: { open?: boolean }) => ReturnType
            editComment: (id: string, body: string) => ReturnType
            /** Delete a comment. One others have answered stays as a
             *  tombstone so the replies keep their place. */
            deleteComment: (id: string) => ReturnType
            /** Resolve (a ✅ reaction) or reopen (take one's ✅ away). */
            resolveComment: (id: string) => ReturnType
            reopenComment: (id: string) => ReturnType
            /** Add the identity's `emoji` to a comment, or take it away. */
            reactToComment: (id: string, emoji: string) => ReturnType
            /** Load the comment's document as the note in the editor. */
            openCommentAsNote: (id: string) => ReturnType
            /** Point comment `id` at `range` (the selection by default): how
             *  an orphaned one is anchored again. */
            anchorComment: (id: string, range?: Range) => ReturnType
            focusComment: (id: string | null) => ReturnType
            /** Open these comments over the note (the first looked at), or,
             *  all of them open already, close them. */
            toggleComments: (ids: string[]) => ReturnType
        }
    }
}

export const Comments = Extension.create<CommentsOptions, CommentsStorage>({
    name: 'comments',

    addOptions() {
        return { author: undefined, index: undefined, reactions: undefined, openOnClick: false }
    },

    addStorage() {
        return {
            comments: () => [],
            readFor: () => null,
            revealing: () => null,
            active: () => null,
            open: () => [],
            draft: () => null,
            focus: () => {},
            exportAnnotations: () => [],
            refresh: async () => {},
            author: () => null,
            canReact: () => false,
            hovered: () => [],
            hover: () => {},
        }
    },

    onBeforeCreate() {
        const editor = this.editor
        const state = () => commentsKey.getState(editor.state)
        this.storage.comments = () => state()?.comments ?? []
        this.storage.readFor = () => state()?.readFor ?? null
        this.storage.revealing = () => state()?.reveal ?? null
        this.storage.active = () => state()?.active ?? null
        this.storage.open = () => state()?.open ?? []
        this.storage.draft = () => state()?.draft ?? null
        this.storage.focus = (id) => {
            editor.commands.focusComment(id)
        }
        this.storage.exportAnnotations = () => annotationsOf(editor, state()?.comments ?? [])
        this.storage.author = () => writer(editor, this.options)
        this.storage.canReact = () => !!sourceOf(editor, this.options).reactions?.identity
        this.storage.hovered = () => hoverOf(editor).hovered()
        this.storage.hover = (ids) => hoverOf(editor).set(ids, innerOf(state()?.comments ?? [], ids))
    },

    addCommands() {
        const editor = this.editor
        const author = () => writer(editor, this.options)
        const index = () => sourceOf(editor, this.options).index
        const reactions = () => sourceOf(editor, this.options).reactions
        const refresh = () => this.storage.refresh()
        const persistence = () => persistenceOf(editor)
        const { files, createDocument, updateReference } = writesOf(editor, () => this.options)
        const find = (state: EditorState, id: string) => commentAt(commentsKey.getState(state)?.comments ?? [], id)

        /**
         * Load a comment's document to write in it: the caret at the end of
         * its text, in a paragraph put under the reference when there is
         * none yet (a document that is only its reference has nowhere to
         * type: the embed's paragraph must stay the embed alone for the line
         * to read as a reference). Neither the paragraph nor the caret is an
         * edit or a step undo takes back.
         */
        const openForWriting = async (path: string) => {
            const p = persistence()
            if (!p) return
            await p.loadFile(path, { focus: false })
            if (p.codeView || normalizePath(p.options.filepath ?? '') !== normalizePath(path)) return
            const { state, view } = editor
            const tr = state.tr
            const last = state.doc.lastChild
            const reference = !!last && last.isTextblock && last.childCount > 0 && last.content.content.every((n) => n.type.name === 'embed')
            if (!last || !last.isTextblock || reference) tr.insert(state.doc.content.size, state.schema.nodes.paragraph.create())
            tr.setSelection(TextSelection.atEnd(tr.doc)).setMeta('addToHistory', false).setMeta('preventUpdate', true).scrollIntoView()
            view.dispatch(tr)
            view.focus()
        }

        /** A document opened to be written before anything was: it goes
         *  again if the editor leaves it with nothing under its reference. */
        const discardIfLeftEmpty = (path: string, ops: FileOperations, fs: VfsInterface) => {
            const p = persistence()
            if (!p?.subscribe) return
            const off = p.subscribe((event) => {
                if (event.type !== 'close' && (event.type !== 'load' || normalizePath(event.path) === normalizePath(path))) return
                off()
                void fs
                    .readFile(path)
                    .then((text) => (referencesIn(text).length ? undefined : ops.remove(path)))
                    .catch(() => undefined)
            })
        }

        /** A document at `folder` named for the author now, holding `link` and `body`. */
        const writeDocument = async (folder: string, link: Wikilink, body: string, named?: (path: string) => void) => {
            const fs = persistence()?.options.fs
            if (!fs) throw new Error('Comments need the vault\'s files')
            let path = joinPath(folder, commentFileName(author()!))
            for (let n = 2; await fs.exists(path); n++) path = path.replace(/\.md$/, ` ${n}.md`)
            named?.(path)
            await createDocument(path, formatReference(link, body) + '\n')
            return path
        }
        /** The document as the note in the editor; one left with nothing written goes again. */
        const openAsNote = async (path: string, body: string) => {
            await openForWriting(path)
            if (!body) {
                const ops = files()
                const fs = persistence()?.options.fs
                if (ops && fs) discardIfLeftEmpty(path, ops, fs)
            }
        }
        const write = async (folder: string, link: Wikilink, body: string, open: boolean, written?: (path: string) => void) => {
            // Told its name before it is written: no reading can have it
            // before (the index's own, on the write, may land first).
            const path = await writeDocument(folder, link, body, written)
            await refresh()
            if (open) await openAsNote(path, body)
            return path
        }

        /** The link a reply to `c` holds: the comment's text, in its document. */
        const replyLink = async (c: CommentInfo, fs: VfsInterface): Promise<Wikilink> => {
            const text = await fs.readFile(c.ref.source)
            const bodyStart = text.indexOf(c.ref.body, c.ref.start)
            const f = c.ref.body && bodyStart >= 0 ? textFragmentFor(text, bodyStart, bodyStart + c.ref.body.length) : null
            return { target: linkTarget(c.ref.source), fragment: f ? formatTextFragment(f) : null, alias: null }
        }

        /** Change a comment where it lives (null deletes it). */
        const change =
            (id: string, next: (c: CommentInfo) => { link: Wikilink; body: string } | null) =>
            ({ state, dispatch }: { state: EditorState; dispatch?: (tr: Transaction) => void }) => {
                const ix = index()
                const c = find(state, id)
                if (!author() || !c || !ix) return false
                if (dispatch) {
                    void updateReference(c.ref, next(c)).then(refresh, (error) => {
                        console.error('The comment could not be changed where it lives', error)
                        return refresh()
                    })
                }
                return true
            }

        const react = (id: string, emoji: string) => ({ state, dispatch }: { state: EditorState; dispatch?: (tr: Transaction) => void }) => {
            const rx = reactions()
            const c = find(state, id)
            if (!rx?.identity || !c) return false
            if (dispatch) void rx.toggle({ doc: c.ref.source, ref: refKey(c.ref.link) }, emoji).then(refresh, (error) => console.error('The reaction could not be made', error))
            return true
        }

        /** Resolve or reopen: this identity's mark of the one, its mark of the
         *  other taken away, made anew (now) if it was there, so it is the
         *  latest. */
        const mark = (id: string, emoji: typeof RESOLVED | typeof REOPENED) => ({ state, dispatch }: { state: EditorState; dispatch?: (tr: Transaction) => void }) => {
            const rx = reactions()
            const c = find(state, id)
            if (!rx?.identity || !c) return false
            if (dispatch) {
                const to = { doc: c.ref.source, ref: refKey(c.ref.link) }
                const mine = (emoji: string) => c.reactions.some((r) => r.by === rx.identity && r.emoji === emoji)
                const other = emoji === RESOLVED ? REOPENED : RESOLVED
                void (async () => {
                    if (rx.mark) return rx.mark(to, emoji, [other])
                    if (mine(other)) await rx.toggle(to, other)
                    if (mine(emoji)) await rx.toggle(to, emoji)
                    await rx.toggle(to, emoji)
                })().then(refresh, (error) => console.error('The thread could not be resolved or reopened', error))
            }
            return true
        }

        return {
            startComment:
                () =>
                ({ state, tr, dispatch }) => {
                    if (!author() || state.selection.empty) return false
                    const range = trimmedToText(state.doc, state.selection.from, state.selection.to)
                    if (!range) return false
                    dispatch?.(tr.setMeta(commentsKey, { draft: { ranges: [range] }, active: null } satisfies CommentsMeta))
                    return true
                },
            cancelComment:
                () =>
                ({ tr, dispatch }) => {
                    dispatch?.(tr.setMeta(commentsKey, { draft: null } satisfies CommentsMeta))
                    return true
                },
            addComment:
                ({ body, ranges, open }) =>
                ({ state, tr, dispatch }) => {
                    const note = openNotePath(editor)
                    if (!author() || !note || (!body.trim() && !open)) return false
                    const chosen = (ranges ?? (state.selection.empty ? [] : [trimmedToText(state.doc, state.selection.from, state.selection.to)].filter((r): r is Range => !!r))).filter((r) => r.to > r.from)
                    if (!dispatch) return true
                    const flat = docText(tr.doc)
                    const link = chosen.length ? anchorFor(tr, chosen[0], linkTarget(note), flat, pinIds(tr.doc)) : { target: linkTarget(note), fragment: null, alias: null }
                    tr.setMeta(commentsKey, { draft: null } satisfies CommentsMeta)
                    dispatch(tr)
                    // A pin was written into the note: it must be in the file
                    // before the comment's document refers to it.
                    void (async () => {
                        await persistence()?.save()
                        // Posted: its thread shows, once read back (its
                        // reference on the document's first line). Once:
                        // Escape puts it away.
                        await write(commentsFolderFor(note), link, body.trim(), !!open, (path) => {
                            if (!open && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(commentsKey, { reveal: `${path}#1` } satisfies CommentsMeta).setMeta('addToHistory', false))
                        })
                    })().catch((error) => console.error('The comment could not be written', error))
                    return true
                },
            replyToComment:
                (id, body, options = {}) =>
                ({ state, dispatch }) => {
                    const c = find(state, id)
                    const fs = persistence()?.options.fs
                    if (!author() || !c || !fs || (!body.trim() && !options.open)) return false
                    if (!dispatch) return true
                    void (async () => {
                        // The reply references the comment's text in its document.
                        const link = await replyLink(c, fs)
                        await write(commentsFolderFor(c.ref.source), link, body.trim(), !!options.open)
                    })().catch((error) => console.error('The reply could not be written', error))
                    return true
                },
            editComment: (id, body) => change(id, (c) => ({ link: c.ref.link, body: body.trim() })),
            deleteComment: (id) => change(id, (c) => (c.replies.length ? { link: c.ref.link, body: DELETED_BODY } : null)),
            resolveComment: (id) => mark(id, RESOLVED),
            reopenComment: (id) => mark(id, REOPENED),
            reactToComment: (id, emoji) => react(id, emoji),
            openCommentAsNote:
                (id) =>
                ({ state, dispatch }) => {
                    const c = find(state, id)
                    if (!c) return false
                    if (dispatch) void openForWriting(c.ref.source)
                    return true
                },
            anchorComment:
                (id, range) =>
                ({ state, tr, dispatch }) => {
                    const note = openNotePath(editor)
                    const c = find(state, id)
                    const chosen = range ?? (state.selection.empty ? null : { from: state.selection.from, to: state.selection.to })
                    if (!author() || !note || !c || !chosen) return false
                    if (!dispatch) return true
                    const link = anchorFor(tr, chosen, linkTarget(note), docText(tr.doc), pinIds(tr.doc))
                    tr.setMeta(commentsKey, { active: id } satisfies CommentsMeta)
                    dispatch(tr)
                    void (async () => {
                        await persistence()?.save()
                        await updateReference(c.ref, { link, body: c.ref.body })
                        await refresh()
                    })().catch((error) => console.error('The comment could not be anchored', error))
                    return true
                },
            focusComment:
                (id) =>
                ({ tr, dispatch }) => {
                    dispatch?.(tr.setMeta(commentsKey, { active: id } satisfies CommentsMeta))
                    return true
                },
            toggleComments:
                (ids) =>
                ({ tr, dispatch }) => {
                    if (!ids.length) return false
                    dispatch?.(tr.setMeta(commentsKey, { toggle: ids } satisfies CommentsMeta))
                    return true
                },
        }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const options = this.options
        const storage = this.storage

        return [
            // `keys.comment`, `Mod-Alt-m` by default: Google Docs' and
            // Word's shortcut for a new comment (read at each key).
            keysPlugin(editor, 'commentsKeys', { 'keys.comment': () => editor.commands.startComment() }),
            new Plugin<CommentsState>({
                key: commentsKey,
                state: {
                    init: (_, state) => ({ comments: [], active: null, open: [], draft: null, decorations: DecorationSet.create(state.doc, []), readFor: null, reveal: null }),
                    apply(tr, value, old, state) {
                        const meta = tr.getMeta(commentsKey) as CommentsMeta | undefined
                        // Unchanged (a selection moved): the same value, which is
                        // how the margin knows there is nothing to draw. Unless
                        // the selection became exactly a comment's text, which is
                        // what following a link to the comment does: that looks
                        // at the comment.
                        if (!meta && !tr.docChanged) {
                            const hit = tr.selectionSet && !value.active && !tr.selection.eq(old.selection) ? exactly(value.comments, tr.selection) : null
                            return hit ? { ...value, active: hit.id, open: opened(value.open, hit.id), decorations: decorate(state.doc, value.comments, hit.id, value.draft) } : value
                        }
                        let draft = value.draft
                        if (draft && tr.docChanged) {
                            draft = { ranges: draft.ranges.map((r) => ({ from: tr.mapping.map(r.from, 1), to: tr.mapping.map(r.to, -1) })) }
                        }
                        if (meta && 'draft' in meta) draft = meta.draft ?? null
                        // Read afresh (from the index, or the file loaded): a
                        // quote is found where it nearly is. Edited here: where
                        // it is exactly, else where it was.
                        const read = !!meta?.found || !!tr.getMeta(loadedDocumentMeta)
                        const comments = meta?.found
                            ? place(state.doc, meta.found, true)
                            : tr.docChanged
                              ? place(state.doc, value.comments, read, read ? undefined : { comments: value.comments, mapping: tr.mapping })
                              : value.comments
                        let active = meta && 'active' in meta ? meta.active ?? null : value.active
                        // Looked at: open too; at none: every one closed.
                        let open = meta && 'active' in meta ? (meta.active ? opened(value.open, meta.active) : []) : value.open
                        if (meta?.toggle) {
                            const all = meta.toggle.every((id) => open.includes(id))
                            open = all ? open.filter((id) => !meta.toggle!.includes(id)) : [...open, ...meta.toggle.filter((id) => !open.includes(id))]
                            active = all ? (active && open.includes(active) ? active : open[0] ?? null) : meta.toggle[0]
                        }
                        open = open.filter((id) => commentAt(comments, id))
                        if (active && !commentAt(comments, active)) active = null
                        // Read with the comment's text already selected (its link
                        // followed before the index answered): look at it.
                        // Only on a note's first reading: a later one (a new
                        // comment written, a peer's arriving) found the words
                        // just commented still selected and opened the thread
                        // again after Escape had put it away.
                        if (!active && meta?.found && meta.readFor !== value.readFor) active = exactly(comments, tr.selection)?.id ?? null
                        // A comment just posted, looked at once it is read: once.
                        // (Forgotten once the reader acts on the threads first:
                        // a reading landing after their press opened what
                        // they had just closed.)
                        let reveal = meta?.reveal ?? (meta && (meta.toggle || 'active' in meta) ? null : value.reveal)
                        if (reveal && commentAt(comments, reveal)) {
                            active = reveal
                            open = [reveal]
                            reveal = null
                        }
                        if (active && !open.includes(active)) open = [...open, active]
                        const readFor = meta && 'readFor' in meta ? meta.readFor ?? null : value.readFor
                        return { comments, active, open, draft, decorations: decorate(state.doc, comments, active, draft), readFor, reveal }
                    },
                },
                props: {
                    decorations: (state) => commentsKey.getState(state)?.decorations,
                    // A thread open: the note's other text recedes, so the
                    // range and its card are what reads (the study's
                    // spotlight; styles.ts, `is-spotlit`).
                    attributes: (state): Record<string, string> => {
                        const s = commentsKey.getState(state)
                        // The scope of this view's hover rules (comment-hover.ts).
                        const scope = { [HOVER_SCOPE]: hoverOf(editor).scope }
                        return s && (s.active || s.open.length) ? { ...scope, class: 'is-spotlit' } : scope
                    },
                    // Pointing at any piece of a comment's words, or at its
                    // tag, lights the whole range (comment-hover.ts).
                    handleDOMEvents: {
                        mouseover(view, event) {
                            const comments = commentsKey.getState(view.state)?.comments ?? []
                            const byClass = new Map(comments.map((c) => [rangeClass(c.id), c.id]))
                            const ids = commentsUnder(view, event.target, (cls) => byClass.get(cls))
                            hoverOf(editor).set(ids, innerOf(comments, ids))
                            return false
                        },
                        mouseleave() {
                            hoverOf(editor).set([])
                            return false
                        },
                    },
                    // A click on commented text looks at its comment (the caret
                    // still goes where it was clicked), when the host asks for
                    // that; a click elsewhere closes what is open over the note.
                    handleClick(view, pos) {
                        const state = commentsKey.getState(view.state)
                        if (!state) return false
                        // The reader's choice over the host's.
                        if (!(settingsOf(editor)?.chosen('comments.openOnClick') ?? options.openOnClick)) {
                            const on = state.comments.some((c) => c.target.range && !c.target.whole && c.target.range.from <= pos && pos <= c.target.range.to)
                            // (The margin closes what stands in the note itself, with its going out.)
                            const margin = (editor.storage as Record<string, any>).commentMargin as { closeAll?: () => boolean } | undefined
                            if (!on && state.active) {
                                // The click's caret taken first. This runs on the
                                // release, before ProseMirror has read the caret the
                                // browser placed (Chromium tells it a task later);
                                // a transaction dispatched now wrote the old
                                // selection back over the DOM, and after a comment
                                // card had the focus the keys went where the caret
                                // was before the card.
                                ;(view as unknown as { domObserver: { flush(): void } }).domObserver.flush()
                                if (!margin?.closeAll?.()) view.dispatch(view.state.tr.setMeta(commentsKey, { active: null } satisfies CommentsMeta))
                            }
                            return false
                        }
                        // Every comment on the clicked spot, the narrowest first;
                        // where one of them is looked at already, the next.
                        const size = (c: CommentInfo) => c.target.range!.to - c.target.range!.from
                        const hits = state.comments
                            .filter((c) => c.target.range && !c.target.whole && c.target.range.from <= pos && pos <= c.target.range.to)
                            .sort((a, b) => size(a) - size(b))
                        const at = hits.findIndex((c) => c.id === state.active)
                        const next = hits.length ? hits[(at + 1) % hits.length] : null
                        if ((next?.id ?? null) !== state.active) view.dispatch(view.state.tr.setMeta(commentsKey, { active: next?.id ?? null } satisfies CommentsMeta))
                        return false
                    },
                },
                view(view: EditorView) {
                    let token = 0
                    let destroyed = false
                    const read = async () => {
                        // Reads under way, for the test surface (testing.ts,
                        // `comments`): the comments arriving move the note.
                        const counter = storage as unknown as { reading?: number }
                        counter.reading = (counter.reading ?? 0) + 1
                        try {
                            await readNow()
                        } finally {
                            counter.reading! -= 1
                        }
                    }
                    const readNow = async () => {
                        const path = openNotePath(editor)
                        const source = follow()
                        const ix = source.index
                        const mine = ++token
                        const fs = persistenceOf(editor)?.options.fs
                        const gathered = ix && path ? await gather(path, ix, source.reactions, fs, new Map(), new Set([path])) : []
                        if (mine !== token || destroyed) return
                        const found = gathered
                        const before = commentsKey.getState(view.state)
                        if (!found.length && !before?.comments.length && before?.readFor === (path ?? null)) return
                        view.dispatch(view.state.tr.setMeta(commentsKey, { found, readFor: path ?? null } satisfies CommentsMeta).setMeta('addToHistory', false))
                    }
                    // A comment whose text was changed here is pointed at what
                    // the text is now, where the comment lives, when the note
                    // is saved (its file is then what the fragment is made of).
                    const reanchor = async () => {
                        const ix = sourceOf(editor, options).index
                        const note = openNotePath(editor)
                        if (!ix || !writer(editor, options) || !note) return
                        const state = commentsKey.getState(view.state)
                        const flat = docText(view.state.doc)
                        for (const c of state?.comments ?? []) {
                            const t = c.target
                            if (!t.range || !t.approximate || !t.link.fragment?.startsWith(':~:text=')) continue
                            const f = textFragmentFor(flat.text, textOffset(flat, t.range.from), textOffset(flat, t.range.to))
                            if (!f) continue
                            await writes.updateReference(c.ref, { link: { ...c.ref.link, fragment: formatTextFragment(f) }, body: c.ref.body }).catch(() => null)
                        }
                    }
                    storage.refresh = read
                    const writes = writesOf(editor, () => options)
                    const persistence = persistenceOf(editor)
                    const offFile = persistence?.subscribe?.((event) => {
                        // Closed (a workspace's empty tab, a deleted note): no
                        // note, so none of its comments stay beside the blank.
                        if (event.type === 'load' || event.type === 'close') void read()
                        if (event.type === 'save') void reanchor().then(read)
                    })
                    // The index and reactions listened to: the host's, or a
                    // joined share's while its store is the editor's files
                    // (`sourceOf`), changed when a share is joined or left.
                    let followed: { index?: CommentIndex; reactions?: Reactions } = {}
                    let offIndex: (() => void) | undefined
                    let offReactions: (() => void) | undefined
                    function follow() {
                        const source = sourceOf(editor, options)
                        if (source.index !== followed.index) {
                            offIndex?.()
                            offIndex = source.index?.subscribe?.(() => void read())
                        }
                        if (source.reactions !== followed.reactions) {
                            offReactions?.()
                            offReactions = source.reactions?.subscribe?.(() => void read())
                        }
                        const moved = source.index !== followed.index
                        followed = source
                        return Object.assign(source, { moved })
                    }
                    const offShare = shareOf(editor)?.subscribe?.(() => {
                        if (!destroyed && follow().moved) void read()
                    })
                    follow()
                    void read()
                    // A note this replica may not edit (a share's, not live,
                    // under a comment grant) is not focusable: its keys reach
                    // the document, not the view, and the comment key was
                    // lost there. Taken from the document while the
                    // selection is in the note.
                    const readOnlyKeys = (event: KeyboardEvent) => {
                        if (view.editable || event.defaultPrevented) return
                        const selection = view.dom.ownerDocument.getSelection()
                        if (!selection?.anchorNode || !view.dom.contains(selection.anchorNode)) return
                        const active = view.dom.ownerDocument.activeElement
                        if (active && active !== view.dom.ownerDocument.body && !view.dom.contains(active)) return
                        if (matchesKey(keyFor(editor, 'keys.comment'), event) && editor.commands.startComment()) event.preventDefault()
                    }
                    view.dom.ownerDocument.addEventListener('keydown', readOnlyKeys)
                    return {
                        destroy() {
                            view.dom.ownerDocument.removeEventListener('keydown', readOnlyKeys)
                            hoverOf(editor).set([])
                            destroyed = true
                            offFile?.()
                            offIndex?.()
                            offReactions?.()
                            offShare?.()
                        },
                    }
                },
            }),
        ]
    },
})
