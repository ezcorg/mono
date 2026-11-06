// SPDX-License-Identifier: AGPL-3.0-only
/**
 * One hover per commented range (m5 comments-3).
 *
 * ProseMirror draws an inline decoration as one element per text node, so a
 * range over `*Italic* and **Bold**` is four elements, and `:hover` lit only
 * the one under the pointer: each piece read as a comment of its own. Each
 * piece carries its comment's class (`rangeClass`), and pointing at any
 * piece (or the comment's tag, or its card in the panel) lights every piece
 * of the range from a sheet of the editor's own: never a class set on the
 * pieces themselves, which are elements ProseMirror draws (a class set on
 * one is a change it observes, and it would draw the block again, as
 * `pointAt` in live/workspace.ts says for suggestions).
 */
import type { Editor } from '@tiptap/core'
import type { EditorView } from '@tiptap/pm/view'

/** The class every piece of comment `id`'s range carries: a short hash of
 *  the id (ids hold spaces and slashes, which a class cannot). */
export function rangeClass(id: string): string {
    // FNV-1a, 32 bits: enough to tell a note's comments apart; two that
    // collided would light together, nothing worse.
    let h = 0x811c9dc5
    for (let i = 0; i < id.length; i++) {
        h ^= id.charCodeAt(i)
        h = Math.imul(h, 0x01000193) >>> 0
    }
    return `ezco-mde-cr-${h.toString(36)}`
}

/** The attribute that scopes a view's hover rules to that view (two
 *  editors on one page may show the same note). */
export const HOVER_SCOPE = 'data-comments-view'

let views = 0

/** A view's hover: which comments' ranges are lit, and the sheet that lights them. */
export class RangeHover {
    readonly scope = String(++views)
    private sheet: HTMLStyleElement | null = null
    private ids: string[] = []
    private key = ''

    /** Light the ranges of `ids` (none: every range at rest); those of
     *  `inner` (ranges wholly inside another's) a tint deeper. */
    set(ids: string[], inner: string[] = []) {
        const next = [...new Set(ids)].sort()
        const key = [...next, '|', ...inner.filter((id) => next.includes(id)).sort()].join('\n')
        if (key === this.key) return
        this.key = key
        inner = inner.filter((id) => next.includes(id))
        this.ids = next
        if (!this.sheet) {
            this.sheet = document.createElement('style')
            this.sheet.dataset.ezcoMde = 'comment-hover'
            document.head.append(this.sheet)
        }
        if (!next.length) {
            this.sheet.textContent = ''
            return
        }
        // Lit as `:hover` once lit one piece: deeper; while another thread
        // is open (the note spotlit), back up to the plain tint, as the
        // study's `.spot mark.rng.hov`. The open thread's own range keeps
        // its deepest tint either way (`is-active`), and a resolved one its
        // grey (it asks nothing any more).
        const pieces = next.map((id) => `.${rangeClass(id)}`).join(', ')
        const scope = `.ezco-mde-body[${HOVER_SCOPE}="${this.scope}"]`
        this.sheet.textContent =
            `${scope} :is(${pieces}):not(.is-active, .is-resolved) { background: var(--ezco-mde-comment-highlight-hover); }\n` +
            // A range wholly inside another's is all overlap, drawn at rest
            // in the hover's tint already: lit, it goes deeper still, so an
            // inner comment pointed at reads apart (m5 acceptance).
            (inner.length ? `${scope} :is(${inner.map((id) => `.${rangeClass(id)}`).join(', ')}):not(.is-active, .is-resolved) { background: var(--ezco-mde-comment-highlight-strong); }\n` : '') +
            `${scope}.is-spotlit :is(${pieces}):not(.is-active, .is-resolved) { background: var(--ezco-mde-comment-highlight); }`
    }

    hovered(): string[] {
        return this.ids
    }

    destroy() {
        this.sheet?.remove()
        this.sheet = null
        this.ids = []
        this.key = ''
    }
}

const hovers = new WeakMap<Editor, RangeHover>()

/** Editor `editor`'s hover (made on first ask). */
export function hoverOf(editor: Editor): RangeHover {
    let hover = hovers.get(editor)
    if (!hover) {
        hover = new RangeHover()
        hovers.set(editor, hover)
    }
    return hover
}

/** The comments whose ranges the pointer is on at `target`: a piece's (all
 *  of them, where comments overlap) or a tag's; none elsewhere. */
export function commentsUnder(view: EditorView, target: EventTarget | null, ids: (cls: string) => string | undefined): string[] {
    const el = target instanceof Element ? target : null
    if (!el || !view.dom.contains(el)) return []
    const tag = el.closest<HTMLElement>('.ezco-mde-comment-tag')
    if (tag) {
        try {
            return JSON.parse(tag.dataset.comments ?? '[]') as string[]
        } catch {
            return []
        }
    }
    const piece = el.closest('.ezco-mde-comment')
    if (!piece || !view.dom.contains(piece)) return []
    return [...piece.classList].filter((c) => c.startsWith('ezco-mde-cr-')).map(ids).filter((id): id is string => !!id)
}
