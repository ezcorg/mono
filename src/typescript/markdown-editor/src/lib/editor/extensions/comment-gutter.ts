// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A comment's tag: the way to a comment, in the line (the study "In the
 * line", /work/handoff/comments-design.html #s1). At the end of each
 * commented range, a small pill in the text's flow: the comment's bubble,
 * and the number of messages in its thread when there is more than one. A
 * range whose text another comment's runs past keeps its tag inside that
 * text; ranges that end on the same character share one tag (a stack: it
 * opens each of them).
 *
 * The tag says the thread's state, nothing more: ink while its thread is
 * open, blue while it holds a message from someone else that this reader
 * has not opened yet (`unread`), faded once resolved, dashed for a comment
 * being written or put down unposted (a draft; a press brings its composer
 * back), with a dot when a reply to it is drafted. A press opens the
 * stack's comments under the range's last line (comment-margin.ts), or
 * closes them; with the panel beside the note it looks at the comment (at
 * each in turn for a stack).
 *
 * Unread is this browser's view state, like a draft: the comments of a
 * note seen here are kept per note (`seen`), the first reading of a note
 * taken as seen in full (a note opened for the first time is not all
 * blue), and a comment, or a reply under it, arriving after that is unread
 * until its thread is opened.
 *
 * The tag replaced the mark in the annotation column (the speech bubble
 * on the range's first line): in the line it says the same, closer to the
 * words, and needs no column. The column stays as the note's right inset.
 *
 * The tags are widgets in the note: drawn again only when what they show
 * changes (their key), so a state change replaces a 22px pill in place, and
 * never styled from outside (a class set on a widget is a change the view
 * reads, CLAUDE.md).
 */
import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { commentsKey, keptDraft, type CommentInfo } from './comments'
import { byline, draftKey, readDraft } from './comment-render'
import { persistenceOf } from './filesystem'
import { button, labelled } from '../ui/dom'
import { readKept, writeKept } from '../ui/kept'

/** The tag's glyph: a speech bubble. */
const BUBBLE = 'M2 3.5A1.5 1.5 0 0 1 3.5 2h9A1.5 1.5 0 0 1 14 3.5v6A1.5 1.5 0 0 1 12.5 11H7l-3.5 3v-3A1.5 1.5 0 0 1 2 9.5z'
const TAG_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${BUBBLE}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`
const DRAFT_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${BUBBLE}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-dasharray="2.4 1.8"/></svg>`

// ==============================================================================
// Unread: what this browser has seen of a note's comments
// ==============================================================================

const SEEN_PREFIX = 'ezco-mde-comments-seen:'

/** Every message of a thread: the comment and its replies, at any depth. */
export function messagesOf(c: CommentInfo): CommentInfo[] {
    return [c, ...c.replies.flatMap(messagesOf)]
}

/** The ids seen of `note`'s comments, or null when the note was never read here. */
function readSeen(note: string): Set<string> | null {
    const kept = readKept(SEEN_PREFIX + note)
    if (kept === null) return null
    try {
        const ids = JSON.parse(kept)
        return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [])
    } catch {
        return new Set()
    }
}

function writeSeen(note: string, ids: Set<string>) {
    writeKept(SEEN_PREFIX + note, JSON.stringify([...ids]))
}

/** Whether `c`'s thread holds a message someone else wrote that this
 *  browser has not seen (`seen` null: the note never read here, nothing
 *  unread). */
export function unreadIn(c: CommentInfo, seen: Set<string> | null, me: string | null): boolean {
    if (!seen) return false
    return messagesOf(c).some((m) => m.author !== me && !seen.has(m.id))
}

/** The seen ids of the open note's comments (null before its first read). */
function seenFor(editor: Editor): Set<string> | null {
    const note = notePath(editor)
    return note ? readSeen(note) : null
}

const notePath = (editor: Editor) => persistenceOf(editor)?.options.filepath ?? null
const me = (editor: Editor) => ((editor.storage as Record<string, any>).comments?.author?.() as string | null | undefined) ?? null

/** Whether comment `id` (a thread) is unread here: for the margin's cards. */
export function isUnread(editor: Editor, c: CommentInfo): boolean {
    return unreadIn(c, seenFor(editor), me(editor))
}

/**
 * Keep the seen state in step with the open note: its first reading
 * taken as seen in full, and an open thread's messages seen. Returns
 * whether anything changed (the tags are drawn again then).
 */
function noteSeen(editor: Editor, state: EditorState): boolean {
    const comments = commentsKey.getState(state)
    const note = notePath(editor)
    if (!comments || !note || comments.readFor !== note) return false
    const seen = readSeen(note)
    if (!seen) {
        writeSeen(note, new Set(comments.comments.flatMap(messagesOf).map((m) => m.id)))
        return true
    }
    let changed = false
    for (const c of comments.comments) {
        if (!comments.open.includes(c.id) && comments.active !== c.id) continue
        for (const m of messagesOf(c)) {
            if (seen.has(m.id)) continue
            seen.add(m.id)
            changed = true
        }
    }
    if (changed) writeSeen(note, seen)
    return changed
}

// ==============================================================================
// The tags
// ==============================================================================

interface Tag {
    /** Where it stands: the end of the stack's ranges. */
    at: number
    comments: CommentInfo[]
    /** The tag of the comments with no words in the note (on the whole
     *  note, or whose words are gone), at the end of its first line. */
    note?: boolean
    /** A comment being written (open) or put down (kept) ends here. */
    draft?: 'open' | 'kept'
}

/** What the tag shows, as one string: it is drawn again when this changes. */
interface TagLook {
    ids: string[]
    count: number
    open: boolean
    active: boolean
    unread: boolean
    resolved: boolean
    draft: 'open' | 'kept' | null
    replyDrafted: boolean
    title: string
}

export const tagsKey = new PluginKey('commentTags')

function tagsOf(editor: Editor, state: EditorState): Tag[] {
    const comments = commentsKey.getState(state)
    if (!comments) return []
    const tags = new Map<number, Tag>()
    for (const c of comments.comments) {
        const r = c.target.range
        if (!r || c.target.whole || r.to <= r.from) continue
        const tag = tags.get(r.to) ?? { at: r.to, comments: [] }
        tag.comments.push(c)
        tags.set(r.to, tag)
    }
    // Comments with no words here (on the whole note, or whose words were
    // deleted) still need a way in: one tag at the end of the note's first
    // line of text (its title, as a rule), which opens them at the top.
    const placeless = comments.comments.filter((c) => !c.target.range || c.target.whole || c.target.range.to <= c.target.range.from)
    if (placeless.length) {
        let at: number | null = null
        state.doc.descendants((node, pos) => {
            if (at !== null) return false
            if (node.isTextblock && !node.type.spec.code && node.content.size > 0) {
                at = pos + node.nodeSize - 1
                return false
            }
            return true
        })
        if (at !== null) {
            const tag = tags.get(at) ?? { at, comments: [] }
            tag.comments.push(...placeless)
            tag.note = true
            tags.set(at, tag)
        }
    }
    // The comment being written, or a draft put down with its words kept,
    // ends with a tag of its own (or marks the stack ending there).
    const writing = comments.draft?.ranges[0] ?? null
    const draftRange = writing ?? keptDraft(editor)?.range ?? null
    if (draftRange && draftRange.to > draftRange.from) {
        const tag = tags.get(draftRange.to) ?? { at: draftRange.to, comments: [] }
        tag.draft = writing ? 'open' : 'kept'
        tags.set(draftRange.to, tag)
    }
    // In text order within a stack (the narrowest last: it starts last).
    for (const tag of tags.values()) tag.comments.sort((a, b) => (a.target.range?.from ?? -1) - (b.target.range?.from ?? -1))
    return [...tags.values()].sort((a, b) => a.at - b.at)
}

function lookOf(editor: Editor, state: EditorState, tag: Tag, seen: Set<string> | null): TagLook {
    const comments = commentsKey.getState(state)!
    const author = me(editor)
    const note = notePath(editor)
    const ids = tag.comments.map((c) => c.id)
    const [first] = tag.comments
    const count = tag.comments.reduce((n, c) => n + messagesOf(c).length, 0)
    const title = !tag.comments.length
        ? tag.draft === 'open'
            ? 'Your comment, being written'
            : 'Your draft comment'
        : tag.note && tag.comments.every((c) => !c.target.range || c.target.whole)
          ? `${tag.comments.length === 1 ? 'A comment' : `${tag.comments.length} comments`} on the note or no longer in it`
          : tag.comments.length === 1
            ? `${first.resolved ? 'Resolved comment' : 'Comment'} by ${byline(first)}${count > 1 ? `, ${count} messages` : ''}`
            : `${tag.comments.length} comments`
    return {
        ids,
        count,
        open: ids.some((id) => comments.open.includes(id)),
        active: ids.includes(comments.active ?? ''),
        // Seen as it opens: an open thread is never unread.
        unread: tag.comments.some((c) => !comments.open.includes(c.id) && comments.active !== c.id && unreadIn(c, seen, author)),
        resolved: tag.comments.length > 0 && tag.comments.every((c) => c.resolved),
        draft: tag.draft ?? null,
        replyDrafted: tag.comments.some((c) => !!readDraft(draftKey(note, c.id, 'reply'))),
        title,
    }
}

/** When a tag was last pressed by the pointer (its click then ignored). */
let lastPress = 0

/** The tag's element: a button in the line, its state in its classes. */
function tagElement(editor: Editor, look: TagLook): HTMLElement {
    // Pressed on `mousedown` (the selection kept where it is); a click that
    // does come (a synthetic one, a key on a focused tag) acts when no
    // press just did.
    const tag = button('ezco-mde-comment-tag')
    tag.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        lastPress = Date.now()
        // The focus to the note (where it is not already, nor in a card):
        // a press after the chrome had the focus left it on a button, and
        // the thread's keys with it.
        const active = tag.ownerDocument.activeElement
        if (editor.view.editable && !editor.view.dom.contains(active) && !active?.closest('.ezco-mde-comment-card')) editor.view.focus()
        press(editor, tag)
    })
    tag.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (Date.now() - lastPress < 700) return
        press(editor, tag)
    })
    tag.contentEditable = 'false'
    tag.tabIndex = -1
    applyLook(tag, look)
    return tag
}

/**
 * What the tag shows, written onto its element: the same element across
 * its state changes (its widget is keyed by its comments alone), so a
 * press never lands on a node replaced under it (Chromium lost the first
 * press on a tag just drawn again). A widget's own mutations are ignored
 * by the view (ProseMirror reads only its selection), so this draws
 * nothing else again.
 */
function applyLook(tag: HTMLElement, look: TagLook) {
    const kind = look.ids.length ? 'comments' : 'draft'
    if (tag.title !== look.title) labelled(tag, look.title)
    // (As JSON: an id has spaces in it.)
    const ids = JSON.stringify(look.ids)
    if (tag.dataset.comments !== ids) tag.dataset.comments = ids
    if (tag.dataset.kind !== kind) tag.dataset.kind = kind
    tag.setAttribute('aria-expanded', String(look.open))
    tag.classList.toggle('is-open', look.open || (kind === 'draft' && look.draft === 'open'))
    tag.classList.toggle('is-active', look.active)
    tag.classList.toggle('is-unread', look.unread)
    tag.classList.toggle('is-resolved', look.resolved && !look.open)
    tag.classList.toggle('is-draft', kind === 'draft')
    tag.classList.toggle('has-draft', kind === 'comments' && (!!look.draft || look.replyDrafted))
    const inner = (kind === 'draft' ? DRAFT_ICON : TAG_ICON) + (look.count > 1 ? `<span class="ezco-mde-comment-tag-count">${look.count}</span>` : '')
    if (tag.dataset.inner !== inner) {
        tag.dataset.inner = inner
        tag.innerHTML = inner
    }
}

/** The comment margin's side of a press (comment-margin.ts). */
function margin(editor: Editor) {
    return (editor.storage as Record<string, any>).commentMargin as { floating?: () => boolean; focusDraft?: () => boolean; leaveInline?: (ids: string[]) => Promise<void> } | undefined
}

/**
 * A tag pressed: a draft's brings its composer back (or to the front);
 * with nothing beside the note, its comments opened under the range, or
 * closed (gone out first, within the note) when they all are; beside the
 * note, its comment looked at, and in a stack the one after the one
 * looked at.
 */
export function press(editor: Editor, tag: HTMLElement) {
    const view = editor.view
    if (tag.dataset.kind === 'draft') {
        if (commentsKey.getState(view.state)?.draft) {
            margin(editor)?.focusDraft?.()
            return
        }
        const kept = keptDraft(editor)
        if (kept) editor.chain().focus().setTextSelection(kept.range).startComment().run()
        return
    }
    const ids = JSON.parse(tag.dataset.comments ?? '[]') as string[]
    if (!ids.length) return
    if (margin(editor)?.floating?.() ?? true) {
        // One thread (or stack) open at a time, as the study has it: the
        // tag's opened, any other closed; pressed again, closed.
        const open = commentsKey.getState(view.state)?.open ?? []
        const closing = ids.every((id) => open.includes(id))
        const others = open.filter((id) => !ids.includes(id))
        if (!closing && others.length) editor.commands.toggleComments(others)
        const leave = closing ? margin(editor)?.leaveInline?.(ids) : undefined
        if (leave) void leave.then(() => editor.commands.toggleComments(ids))
        else editor.commands.toggleComments(ids)
        return
    }
    const active = commentsKey.getState(view.state)?.active ?? ''
    editor.commands.focusComment(ids[(ids.indexOf(active) + 1) % ids.length])
}

/** The tags as widgets at the ends of their ranges, each keyed by what it shows. */
function decorations(editor: Editor, state: EditorState, drawn: Map<string, HTMLElement>): DecorationSet {
    const tags = tagsOf(editor, state)
    const keys = new Set<string>()
    const seen = seenFor(editor)
    const widgets = tags.map((tag) => {
        const look = lookOf(editor, state, tag, seen)
        // Keyed by its comments (and whether a draft's): its state is
        // written onto the element it already has (`applyLook`).
        const key = `comment-tag:${JSON.stringify([look.ids, look.ids.length ? null : look.draft])}`
        keys.add(key)
        const el = drawn.get(key)
        if (el) applyLook(el, look)
        return Decoration.widget(
            tag.at,
            () => {
                const made = tagElement(editor, look)
                drawn.set(key, made)
                return made
            },
            {
                // Before what follows the range, after its last character.
                side: -1,
                key,
                ignoreSelection: true,
                stopEvent: () => true,
                destroy: (dom: Node) => {
                    if (drawn.get(key) === dom) drawn.delete(key)
                },
            },
        )
    })
    for (const key of [...drawn.keys()]) if (!keys.has(key)) drawn.delete(key)
    return widgets.length ? DecorationSet.create(state.doc, widgets) : DecorationSet.empty
}

/** The annotation column beside `view`'s note, when the layout has one
 *  (empty now: the note's right inset). */
export function annotationColumn(view: EditorView): HTMLElement | null {
    const row = view.dom.parentElement?.parentElement
    return row?.classList.contains('ezco-mde-content') ? row.querySelector<HTMLElement>(':scope > .ezco-mde-annotations') : null
}

// ==============================================================================
// Stepping through the threads: ⌥↓ and ⌥↑
// ==============================================================================

/** The comments with text in the note, in its order. */
function inOrder(state: EditorState): CommentInfo[] {
    const comments = commentsKey.getState(state)?.comments ?? []
    return comments.filter((c) => c.target.range && !c.target.whole && c.target.range.to > c.target.range.from).sort((a, b) => a.target.range!.from - b.target.range!.from || a.target.range!.to - b.target.range!.to)
}

/**
 * The next (or previous) thread in the note's order, opened, and the one
 * open before closed: with nothing beside the note, its card under its
 * range; beside it, looked at. From none open, the first after the caret
 * (or the last before it, going up). Wraps around the note's ends.
 */
export function stepComment(editor: Editor, dir: 1 | -1): boolean {
    const state = editor.state
    const all = inOrder(state)
    if (!all.length) return false
    const comments = commentsKey.getState(state)!
    const current = comments.active ?? comments.open[0] ?? null
    let i = all.findIndex((c) => c.id === current)
    if (i < 0) {
        const caret = state.selection.head
        i = dir > 0 ? all.findIndex((c) => c.target.range!.from >= caret) : all.map((c) => c.target.range!.from < caret).lastIndexOf(true)
        if (i < 0) i = dir > 0 ? 0 : all.length - 1
    } else i = (i + dir + all.length) % all.length
    const next = all[i]
    if (margin(editor)?.floating?.() ?? true) {
        const open = comments.open.filter((id) => id !== next.id)
        if (open.length) editor.commands.toggleComments(open)
    }
    return editor.commands.focusComment(next.id)
}

/**
 * The note's keys for its threads: ⌥↓ and ⌥↑ step through them in the
 * note's order; Escape closes what is open (the caret and the selection
 * left where they are, so typing goes on where it was).
 */
function keys(editor: Editor, event: KeyboardEvent): boolean {
    // ⌘⇧M from outside the note (the margin's own shortcut is the note's).
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'm' && !editor.view.dom.contains(editor.view.dom.ownerDocument.activeElement)) {
        return editor.commands.toggleCommentsPanel?.() ?? false
    }
    if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const comments = commentsKey.getState(editor.state)
        if (!comments || (!comments.open.length && !comments.active)) return false
        const closeAll = (editor.storage as Record<string, any>).commentMargin?.closeAll as (() => boolean) | undefined
        if (!closeAll?.()) editor.commands.focusComment(null)
        return true
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false
    return stepComment(editor, event.key === 'ArrowDown' ? 1 : -1)
}

export const CommentMarks = Extension.create({
    name: 'commentMarks',
    // After `Comments` (its state read in `decorations`; CLAUDE.md, the
    // plugin order).
    priority: 90,

    addProseMirrorPlugins() {
        const editor = this.editor
        let cache: { comments: unknown; doc: unknown; version: number; set: DecorationSet } | null = null
        let version = 0
        const drawn = new Map<string, HTMLElement>()
        return [
            new Plugin({
                key: tagsKey,
                props: {
                    decorations(state) {
                        const comments = commentsKey.getState(state)
                        if (cache && cache.comments === comments && cache.doc === state.doc && cache.version === version) return cache.set
                        const set = decorations(editor, state, drawn)
                        cache = { comments, doc: state.doc, version, set }
                        return set
                    },
                    handleKeyDown: (_view, event) => keys(editor, event),
                },
                view: (view) => {
                    const seen = () => {
                        if (!noteSeen(editor, view.state)) return
                        // Drawn again: a thread just opened is no longer unread.
                        version++
                        cache = null
                    }
                    seen()
                    // The thread's keys are the page's while a thread is
                    // open, not the note's alone: after a press on the
                    // chrome (the theme switch, a reaction's grid) the focus
                    // is on that button or on the body, and Escape left the
                    // card open. A note this replica may not edit is not
                    // focusable at all (a share's, read or commented, not
                    // live): its keys reach the document too. Where the note
                    // holds the focus ProseMirror's handler has them; a
                    // field (an input, a composer, a code block) keeps its own.
                    const doc = view.dom.ownerDocument
                    const readOnly = (event: KeyboardEvent) => {
                        if (event.defaultPrevented) return
                        const active = doc.activeElement as HTMLElement | null
                        if (active && view.editable && view.dom.contains(active)) return
                        if (active && active !== doc.body && (active.matches('input, textarea, select') || (active.isContentEditable && !view.dom.contains(active)))) return
                        const comments = commentsKey.getState(view.state)
                        const threadOpen = !!comments && (comments.open.length > 0 || !!comments.active)
                        const selection = doc.getSelection()
                        const inNote = !!selection?.anchorNode && view.dom.contains(selection.anchorNode)
                        // ⌥↑/⌥↓ where the note is what is being read; Escape
                        // and ⌘⇧M whenever a thread is open.
                        if (event.key === 'Escape' && !threadOpen) return
                        // (With nothing focused, the body, the page's keys are the note's.)
                        const nothingFocused = !active || active === doc.body
                        if (event.key !== 'Escape' && !inNote && !threadOpen && !nothingFocused) return
                        if (keys(editor, event)) event.preventDefault()
                    }
                    doc.addEventListener('keydown', readOnly)
                    return {
                        update: seen,
                        destroy: () => doc.removeEventListener('keydown', readOnly),
                    }
                },
            }),
        ]
    },
})
