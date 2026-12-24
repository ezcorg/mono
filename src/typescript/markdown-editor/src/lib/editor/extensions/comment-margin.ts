// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Where a note's comments are read and answered (comments RFC).
 *
 * By default nothing shows beside the note: commented text is marked, and
 * the comment's tag at the end of its words (comment-gutter.ts) opens its
 * thread in a card under them, over what follows (`layout: 'float'`; with
 * `comments.inline` on, within the note's own flow instead,
 * comment-inline.ts); the tag again, Escape or a click elsewhere closes
 * it. On request (⌘⇧M, the palette, a card's menu) every comment stands
 * in a panel beside the note: each card level with its text (`column`,
 * `comments.anchored`) or a list that scrolls on its own (`panel`). With
 * little room the note's column and the panel narrow; with none, there is
 * no panel (the threads open under their tags as with it put away).
 * Nothing goes over the note's edge or slides, and the panel has no head:
 * its switches are settings (m4 comments-2). A panel card whose words are
 * in the frame is at full strength, the others quiet.
 *
 * A thread, after study 01 "In the line": each message its byline (who,
 * how long ago, [−] to collapse it and everything under it) and its text as
 * the note shows text (a read-only editor of the note's make), the
 * reactions given under the text with React at the row's end. Tools show
 * on the message pointed at: React; Reply for a reply and the menu's
 * chevron at the byline's end (the comment's menu: Reply, React | Edit,
 * Resolve, Delete | the panel, Close; none where there is nothing to
 * offer). The comment's replies stand flat under it, a conversation; a
 * reply's own replies are indented on a rule, behind their count until
 * opened. The reply to the comment is the field at the thread's foot,
 * written in where it stands; a reply to a reply, the same field in that
 * reply's thread. Long text folds after a few lines. Beside the note, a
 * card is the way to its text (a click takes the note there), its first
 * bubble quotes the words (comment-quote.ts), and until it is looked at it
 * shows the comment alone, its replies by their count.
 *
 * Writing happens in a bubble: a new comment in a composer over the note
 * by the end of the text it is about, whatever the layout; a reply in its
 * field; an edit in the bubble itself, which keeps its shape. Each is a
 * field and one icon button (comment-composer.ts; no Cancel, and no
 * coloured outline while it is written in: the caret says where the
 * writing is). What is typed is a draft, kept in this browser until
 * posted or given up (Backspace in the empty field); nothing has to be
 * asked for. (Open as file is offered nowhere for now, m5 comments-3;
 * `openCommentAsNote` stays.)
 */
import { Extension, type AnyExtension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { menuPopover } from '../ui/popover'
import { parseTextFragment, type Reaction } from '@joinezco/vault'
import { DELETED_BODY, RESOLVED, REOPENED, commentsKey, type CommentInfo, type CommentsStorage, clearNewDraft, keepDraftAnchor } from './comments'
import { Composer } from './comment-composer'
import { inlineKey } from './comment-inline'
import { isUnread } from './comment-gutter'
import { byline, clearDraft, draftKey, readDraft, refreshTimes, renderReadOnly, timeElement, writeDraft, type ReadOnlyView } from './comment-render'
import { quotedParts, quoteText, type QuotePart } from './comment-quote'
import { openReactionPicker } from './emoji-picker'
import { ContextMenu, isItem, type ContextMenuEntry, type ContextMenuItem } from '../ui/context-menu'
import { button, el, glyph, labelled, pressable } from '../ui/dom'
import { CHEVRON_DOWN_ICON, CLOSE_ICON, FACE_ICON, stroke, svg } from '../ui/icons'
import { readKept, writeKept } from '../ui/kept'
import { settingsOf, type SettingsStorage } from '../settings'
import { rafThrottle, resolveMount, scrollerOf, sizeObserver, type Mount } from '../ui/layout'
import { persistenceOf } from './filesystem'

export type CommentLayout = 'float' | 'column' | 'panel'

export interface CommentMarginOptions {
    /** Where a column or a panel goes (`createEditor` gives it the column
     *  beside the note; without a mount the margin makes one). */
    mount?: Mount
    /** `float` (default): nothing beside the note, a thread opened under
     *  its text; `panel`: every comment in a list beside the note that
     *  scrolls on its own; `column`: every comment beside the note, level
     *  with its text. A panel or column narrows the note where there is
     *  little room, and is not shown where there is none (the threads
     *  open as with `float`). The reader's choice (the panel shown or put
     *  away) is kept over the host's. */
    layout?: CommentLayout
    /** Where nothing beside the note shows the comments, an open comment
     *  stands within the note under its text (default), or floats over the
     *  note's edge (`false`). The reader's choice (`comments.inline`) is
     *  kept over the host's. */
    inline?: boolean
    /** The extensions a comment is written and shown with (the note's setup
     *  without its chrome, from `createEditor`); `minimalSetup` without. */
    composer?: () => AnyExtension[]
}

export interface CommentMarginStorage {
    /** Every comment in a panel beside the note, or back to how the host
     *  had them. */
    togglePanel: () => boolean
    /** Whether the comments float over the note (nothing beside it shows them). */
    floating: () => boolean
    /** Whether the note is scrolling smoothly for a card (a card brought
     *  into the frame, a thread's text into its middle): what is drawn is
     *  still moving (the test surface's `comments.scrolling`). */
    scrolling?: () => boolean
    /** Whether open comments stand within the note (`comments.inline`; over the note floating). */
    inline: () => boolean
    /** The box an inline comment's card stands in (comment-inline.ts): the same each time. */
    inlineBox: (id: string) => HTMLElement
    /** Whether a comment stands beside its text, its block narrowed into
     *  a column, rather than under its block. */
    beside: () => boolean
    /** The style of a block as a row with cards beside it (comment-inline.ts). */
    rowStyle: (block: number, key: string) => string
    /** Focus the composer of the comment being written, if one is. */
    focusDraft: () => boolean
    /** Close every open comment, the inline ones going out first; true when there was one. */
    closeAll: () => boolean
    /** The inline cards of `ids` gone out, before they are closed. */
    leaveInline: (ids: string[]) => Promise<void>
}

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        commentMargin: {
            /** Show every comment in a panel beside the note, or put the panel away. */
            toggleCommentsPanel: () => ReturnType
        }
    }
}

/** The note keeps its text column whole (`--ezco-mde-measure`), and never
 *  less than this, before anything beside it gets room. */
const NOTE_MIN = 400
/** Where the reader's choice of the panel is kept, across notes and sessions. */
const PANEL_KEY = 'ezco-mde-comments-panel'
/** Where the reader's choice of anchoring is kept: comments level with
 *  their text, or a list that scrolls on its own. */
const ANCHORED_KEY = 'ezco-mde-comments-anchored'
/** A column or panel beside the note: this wide, narrower when the note
 *  would otherwise be squeezed, never narrower than the least. */
const SIDE_WIDTH = 360
const SIDE_MIN = 240
/** In a narrow window (under the room for the two above), the panel and
 *  the note narrow further, as the study's do under 640 px; under even
 *  that, no panel (the comments open under their tags). */
const SIDE_NARROW = 188
const NOTE_NARROW = 260
const GAP = 8
/** Reactions shown on a comment before the rest fold behind "+n". */
const REACTIONS_SHOWN = 4
/** Where in the frame the note is read: a comment whose text is nearest
 *  this line, from the top, is the current one as the note scrolls. */
const READING = 0.3
/** How far from the reading line, as a share of the frame's height, a
 *  comment's text can be before its card stops stepping out. */
const REACH = 0.5
/** How long after an alignment the scroll is the editor's, not the reader's. */
const QUIET = 1500
const EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)'
/** How often the bylines' relative times are brought up to date. */
const CLOCK = 30_000
const stillness = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** A card's control: `label` in a button of `className`, acting on a press
 *  (not a click on the card, nor focus taken from what is being typed in),
 *  named `title` when given. */
const control = (label: string, onPress: (b: HTMLButtonElement) => void, className = 'ezco-mde-comment-button', title?: string) => {
    const b = pressable(button(className, label), onPress)
    return title ? labelled(b, title) : b
}

/** The React control's glyph: a face, as reactions are drawn. */
const REACT_ICON = FACE_ICON
/** The menu's glyph, in a bubble's corner: a chevron. */
const CHEVRON_ICON = CHEVRON_DOWN_ICON
// The menu's glyphs, one per thing to do.
const REPLY_ICON = svg(`<path ${stroke} d="M6.5 4.5 3 8l3.5 3.5M3 8h6a4 4 0 0 1 4 4v.5"/>`)
const RESOLVE_ICON = svg(`<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path ${stroke} d="m5.5 8 1.8 1.8L10.8 6"/>`)
const REOPEN_ICON = svg(`<path ${stroke} d="M13 8a5 5 0 1 1-1.5-3.6M13 3v2.5h-2.5"/>`)
const EDIT_ICON = svg(`<path ${stroke} d="M3 13h3l7-7-3-3-7 7zM9 4l3 3"/>`)
const DELETE_ICON = svg(`<path ${stroke} d="M3 4.5h10M6.5 4.5v-1h3v1M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4"/>`)
const PANEL_ICON = svg(`<path ${stroke} d="M3 4.5h10M3 8h10M3 11.5h6"/>`)

// (No "Open as file" in a menu or a composer any more, m5 comments-3: the
// maintainer is weighing whether opening a comment's document belongs to
// this component at all. `openCommentAsNote` stays a command.)
// TODO: a way to open a comment's document, once where it belongs is decided.
const SEPARATOR: ContextMenuEntry = { type: 'separator' }

/** What an orphaned comment pointed at, to show in its place. */
function quoteOf(fragment: string | null): string {
    if (!fragment) return 'the note'
    if (fragment.startsWith(':~:text=')) {
        const f = parseTextFragment(fragment)
        return f ? `“${f.end === null ? f.start : `${f.start} … ${f.end}`}”` : fragment
    }
    return fragment.startsWith('^') ? `block ^${fragment.slice(1)}` : `“${fragment}”`
}

/** A comment's reactions by emoji, most given first, resolution left out. */
function reactionsOf(c: CommentInfo): [string, Reaction[]][] {
    const by = new Map<string, Reaction[]>()
    for (const r of c.reactions) {
        if (r.emoji === RESOLVED || r.emoji === REOPENED) continue
        by.set(r.emoji, [...(by.get(r.emoji) ?? []), r])
    }
    // The most given first; among equals, the earliest.
    return [...by].sort((a, b) => b[1].length - a[1].length || a[1][0].at.localeCompare(b[1][0].at))
}

/** How many answers `c` has, at every depth. */
function count(c: CommentInfo): number {
    return c.replies.reduce((n, r) => n + 1 + count(r), 0)
}

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word.replace(/y$/, 'ie')}s`}`

/** The layout the reader chose over the host's, if they did (kept in this
 *  browser; an editor with settings keeps the choice there instead). */
function keptLayout(): CommentLayout | null {
    const kept = readKept(PANEL_KEY)
    return kept === 'panel' || kept === 'float' || kept === 'column' ? kept : null
}

const keepLayout = (layout: CommentLayout | null) => writeKept(PANEL_KEY, layout)

/** Whether the reader chose comments anchored to their text, if they did. */
function keptAnchored(): boolean | null {
    const kept = readKept(ANCHORED_KEY)
    return kept === '1' ? true : kept === '0' ? false : null
}

const keepAnchored = (anchored: boolean) => writeKept(ANCHORED_KEY, anchored ? '1' : '0')

/**
 * A menu of `items` under `anchor`, in the chrome's menu look, gone on a
 * choice, Escape, or a click elsewhere; `onClose` hears when it is.
 */
function openMenu(anchor: HTMLElement, items: ContextMenuEntry[], onClose: () => void, before?: HTMLElement): () => void {
    const close = () => popup.hide()
    const menu = new ContextMenu({
        className: 'ezco-mde-comment-menu',
        items: items.map((item) =>
            isItem(item)
                ? {
                      ...item,
                      onSelect: () => {
                          close()
                          item.onSelect?.()
                      },
                  }
                : item,
        ),
        onClose: close,
    })
    if (before) menu.dom.prepend(before)
    const popup = menuPopover(anchor, menu, {
        placement: 'bottom-end',
        flip: ['top-end', 'bottom-start', 'top-start'],
        onHide: onClose,
    })
    return close
}

/** The chevron in a bubble's corner, with `items` behind it (and `before`
 *  them, when given, the reactions to give). */
function chevron(items: () => ContextMenuEntry[], holder: { menu: (() => void) | null }, before?: (close: () => void, anchor: HTMLElement) => HTMLElement): HTMLButtonElement {
    const toggle = (b: HTMLButtonElement) => {
        if (holder.menu) {
            holder.menu()
            return
        }
        more.setAttribute('aria-expanded', 'true')
        const close = () => holder.menu?.()
        holder.menu = openMenu(b, items(), () => {
            holder.menu = null
            more.setAttribute('aria-expanded', 'false')
        }, before?.(close, b))
    }
    // Acting on the press (as a tag does), the click after it ignored: a
    // card drawn again between the press and the release (a late reading
    // of the comments, Firefox) took the click, and the menu never opened.
    // A click with no press before it (Enter, Space) still acts.
    let pressed = 0
    const more = glyph(CHEVRON_ICON, 'Comment menu', 'ezco-mde-comment-menu-button', (b) => {
        if (Date.now() - pressed < 1000) return
        toggle(b)
    })
    more.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return
        pressed = Date.now()
        toggle(more)
    })
    more.setAttribute('aria-haspopup', 'menu')
    more.setAttribute('aria-expanded', 'false')
    return more
}

/** A bubble's foot holding `controls` in its row: where a comment's
 *  reactions and count stand, a deletion's question stands too, so the
 *  bubble is whole. */
function footWith(...controls: Node[]): HTMLElement {
    const foot = el('div', 'ezco-mde-comment-foot')
    const row = el('div', 'ezco-mde-comment-foot-actions')
    row.append(...controls)
    foot.append(row)
    return foot
}

/**
 * The composer for a new comment as a bubble of its own, in one row
 * (mission 10, item 2): the writer's disc in a column of its own at the
 * field's top left, the field, and the composer's one button over the
 * field's bottom right corner (the text's last line keeps clear of it). No head: the maintainer asked for it to go ("at
 * most, include the current author's icon (not their full name, or @)"),
 * so who writes is the disc alone, as in the reply field. No foot either:
 * Cancel is gone (Escape, or Backspace in the empty field), and the
 * button stands beside the text, so a comment of one line is a card of
 * one line. (No menu: its one entry, Open as file, is gone, m5
 * comments-3.)
 */
function composerBlock(composer: Composer, author: string): HTMLElement {
    const box = el('div', 'ezco-mde-comment-message is-composer')
    const bubble = el('div', 'ezco-mde-comment-bubble is-editing')
    const content = el('div', 'ezco-mde-comment-content is-editing')
    content.append(composer.field)
    bubble.append(avatar(author), content, composer.post)
    box.append(bubble)
    return box
}

/**
 * The reply field (study 01's): the reader's disc and a field that reads
 * "Reply…". Pressed, it stays where it is, as it is, and takes the caret:
 * the composer is written in the field itself, which grows with what is
 * typed, and Reply (the composer's icon button) stands inside it, at its
 * bottom right, so a reply of one line keeps the field one line tall (no
 * Cancel: Escape puts it away, its draft kept; Backspace in the empty
 * field puts it away with nothing kept). Under a comment's thread, and in
 * a reply's own thread for a reply to it. It says whom it answers by
 * where it stands.
 */
function replyField(author: string, composer: Composer | null, onPress: () => void, nested: boolean): HTMLElement {
    const foot = el('div', nested ? 'ezco-mde-comment-reply is-nested' : 'ezco-mde-comment-reply')
    foot.append(avatar(author))
    if (composer) {
        const field = el('div', 'ezco-mde-comment-reply-field is-composing')
        field.append(composer.field, composer.post)
        foot.append(field)
    } else foot.append(control('Reply…', onPress, 'ezco-mde-comment-reply-field', 'Reply (in the editor’s own syntax)'))
    return foot
}

// ── A card: one comment's bubbles ───────────────────────────────────────────

class Card {
    readonly dom: HTMLElement
    private readonly context: HTMLElement
    private readonly messages: HTMLElement
    /** The comment a reply is being written under, and its composer. */
    private replying: { id: string; composer: Composer; watch: ResizeObserver | null } | null = null
    /** A comment being edited: its composer stands where its text was. */
    private editing: { id: string; composer: Composer } | null = null
    /** The comment whose deletion is being asked about. */
    private confirming: string | null = null
    /** Threads opened or closed by hand (the default: a comment's open, a
     *  reply's closed). */
    private threads = new Map<string, boolean>()
    /** Messages collapsed to their byline, everything under them with them. */
    private collapsed = new Set<string>()
    /** Comments whose reactions are all shown, not the first few. */
    private allReactions = new Set<string>()
    /** Comments whose long text is shown in full. */
    private expanded = new Set<string>()
    /** The menu open, if one is. */
    readonly holder: { menu: (() => void) | null } = { menu: null }
    /** The read-only views showing the texts, gone with the next render. */
    private views: ReadOnlyView[] = []
    /** Watches the texts for growth, to fold them again. */
    private readonly sizes = sizeObserver(() => this.clamp())
    private key = ''
    /** Whether the card was last told it is the one looked at. */
    private isActive = false
    /** How near the note's reading line is to the text, 0 to 1 (the card
     *  steps out by it). */
    private near = ''
    /** A press on the comment's text, until it is released. */
    private pressed: { x: number; y: number; at: number } | null = null
    info!: CommentInfo

    constructor(private readonly margin: Margin, readonly id: string) {
        this.dom = el('article', 'ezco-mde-comment-card')
        this.dom.dataset.comment = id
        this.dom.tabIndex = 0
        this.context = el('div', 'ezco-mde-comment-context')
        this.messages = el('div', 'ezco-mde-comment-messages')
        // What the card holds scrolls when there is more than fits the frame.
        const inside = el('div', 'ezco-mde-comment-inside')
        inside.append(this.context, this.messages)
        this.dom.append(inside)
        // Looking at the card is looking at its comment; beside the note, a
        // click on it (or Enter) takes the note to the comment's text as well.
        this.dom.addEventListener('mousedown', (e) => {
            const target = e.target as HTMLElement
            if (target.closest('a, button, [data-wikilink], .ezco-mde-comment-input')) return
            this.lookAt()
            if (this.margin.floating) return
            // On the text itself, the note goes there on release, unless the
            // press turns out to be a drag that selects some of it. (Not on
            // `click`: looking at the comment draws the card again, so the
            // element pressed is gone by the release and no click is made.)
            if (target.closest('.ezco-mde-readonly')) this.pressed = { x: e.clientX, y: e.clientY, at: Date.now() }
            else this.margin.goTo(this.id)
        })
        this.dom.addEventListener('mouseup', (e) => {
            const pressed = this.pressed
            this.pressed = null
            if (!pressed || this.margin.floating) return
            const target = e.target as HTMLElement
            if (target.closest('a, button, [data-wikilink]') || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 4 || Date.now() - pressed.at > 600) return
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed && this.dom.contains(selection.anchorNode)) return
            this.margin.goTo(this.id)
        })
        this.dom.addEventListener('focusin', () => this.lookAt())
        // Pointing at the card lights its words in the note (comment-hover.ts).
        this.dom.addEventListener('mouseenter', () => this.margin.comments.hover([this.id]))
        this.dom.addEventListener('mouseleave', () => this.margin.comments.hover([]))
        this.dom.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target === this.dom && !this.margin.floating) {
                e.preventDefault()
                this.margin.goTo(this.id)
                return
            }
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            if (this.holder.menu) {
                this.holder.menu()
                return
            }
            if (this.editing || this.confirming || this.replying) {
                this.stopEditing()
                this.stopReplying()
                this.confirming = null
                this.render()
                return
            }
            this.margin.close(this.margin.floating ? this.id : undefined)
        })
    }

    private lookAt() {
        if (this.margin.active() !== this.id) this.margin.editor.commands.focusComment(this.id)
    }

    /** Beside the note, the card steps out from the others by how near the
     *  reading line is to its text: all the way when it is looked at. */
    setNear(near: number) {
        const value = near.toFixed(3)
        if (value === this.near) return
        this.near = value
        this.dom.style.setProperty('--ezco-mde-comment-near', value)
    }

    /** Whether the replies under `c` are shown: a comment's are, a reply's
     *  are not, unless asked otherwise. */
    private threadOpen(c: CommentInfo, depth: number): boolean {
        return this.threads.get(c.id) ?? depth === 0
    }

    update(info: CommentInfo, active: boolean) {
        this.info = info
        this.isActive = active
        this.dom.classList.toggle('is-active', active)
        this.dom.classList.toggle('is-resolved', info.resolved)
        this.dom.classList.toggle('is-orphaned', info.target.orphaned)
        this.dom.classList.toggle('is-unread', !active && isUnread(this.margin.editor, info))
        this.dom.setAttribute('aria-label', `Comment by ${byline(info)}`)
        if (!active) {
            this.stopEditing()
            this.stopReplying()
            this.confirming = null
        }
        if (this.keyOf() !== this.key) this.render()
        else this.patchQuote()
    }

    /** What the card is built from, as one string: a render is owed when it changes. */
    private keyOf(): string {
        return JSON.stringify([
            summary(this.info),
            this.isActive,
            this.margin.author(),
            this.margin.floating,
            this.margin.panel,
            this.editing?.id ?? null,
            this.replying?.id ?? null,
            this.confirming,
            [...this.threads],
            [...this.collapsed],
            [...this.allReactions],
            [...this.expanded],
        ])
    }

    private render() {
        // What this render shows: the margin's next pass (`update`) owes no
        // render for it. (A reply or an edit renders as it starts; a second
        // render moved the composer into a new bubble and took its focus.)
        this.key = this.keyOf()
        const { editor } = this.margin
        const info = this.info
        const author = this.margin.author()
        // What held the focus inside the card (not the card itself, nor a
        // composer, which is kept across renders), to be given back after:
        // a control pressed by the keyboard (Show more, a fold, a reply
        // count), or a card's control reached by Tab, whose focus looks at
        // the card and so draws it again (Shift+Tab into the card above
        // fell to the page's body).
        const held = this.heldFocus()
        for (const view of this.views) view.destroy()
        this.views = []
        this.sizes?.disconnect()

        const context: Node[] = []
        if (info.target.orphaned) {
            const orphan = el('div', 'ezco-mde-comment-orphan')
            orphan.append(el('span', 'ezco-mde-comment-quote', quoteOf(info.target.link.fragment)), el('span', undefined, ' is no longer in the note.'))
            if (author) orphan.append(control('Anchor to selection', () => editor.commands.anchorComment(this.id), 'ezco-mde-comment-link', 'Point this at the selected text instead'))
            context.push(orphan)
        }
        this.context.replaceChildren(...context)
        this.context.hidden = !context.length

        this.messages.replaceChildren(this.message(info, 0, author))
        if (held) this.giveFocusBack(held)
        requestAnimationFrame(() => this.clamp())
        // A text grows after it is shown (a quoted passage arrives once its
        // document is read): the fold is measured again.
        if (this.sizes) for (const view of this.views) this.sizes.observe(view.dom)
        this.margin.schedule()
    }

    /** The control holding the focus in the card, by what finds it again
     *  after a render (its message, its class, its label). */
    private heldFocus(): { message: string | null; cls: string; label: string } | null {
        const active = document.activeElement as HTMLElement | null
        if (!active || active === this.dom || !this.messages.contains(active) || active.closest('.ezco-mde-comment-input')) return null
        return { message: active.closest<HTMLElement>('.ezco-mde-comment-message')?.dataset.comment ?? null, cls: active.classList[0] ?? '', label: active.getAttribute('aria-label') ?? active.textContent ?? '' }
    }

    /** The focus back on the control `held` names (its label may have
     *  turned: Show more to Show less), else on the card. */
    private giveFocusBack(held: { message: string | null; cls: string; label: string }) {
        if (this.messages.contains(document.activeElement)) return
        const scope = held.message ? this.dom.querySelector<HTMLElement>(`.ezco-mde-comment-message[data-comment="${CSS.escape(held.message)}"]`) : this.dom
        const own = [...(scope ?? this.dom).querySelectorAll<HTMLElement>(held.cls ? `.${CSS.escape(held.cls)}` : 'button')].filter((el) => !held.message || el.closest('.ezco-mde-comment-message') === scope)
        const target = own.find((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '') === held.label) ?? (own.length === 1 ? own[0] : null)
        ;(target ?? this.dom).focus({ preventScroll: true })
    }

    /** After a render: the focus on message `id`'s nested thread (opened)
     *  or its "N replies" toggle (hidden), when the card held it. */
    private focusAfter(id: string, what: 'thread' | 'toggle') {
        const message = this.dom.querySelector<HTMLElement>(`.ezco-mde-comment-message[data-comment="${CSS.escape(id)}"]`)
        const target = what === 'thread' ? message?.querySelector<HTMLElement>(':scope > .ezco-mde-comment-thread') : message?.querySelector<HTMLElement>(':scope > .ezco-mde-comment-replies-toggle')
        if (!target) return
        if (what === 'thread') target.tabIndex = -1
        target.focus({ preventScroll: true })
    }

    /** Long texts folded after a few lines, each with its fold to open it. */
    private clamp() {
        if (!this.dom.isConnected) return
        for (const text of this.dom.querySelectorAll<HTMLElement>('.ezco-mde-comment-content')) {
            const more = text.nextElementSibling as HTMLElement | null
            if (!more?.classList.contains('ezco-mde-comment-more')) continue
            if (text.classList.contains('is-expanded') || text.classList.contains('is-editing')) {
                text.classList.remove('is-clamped')
                more.hidden = text.classList.contains('is-editing')
                continue
            }
            // The text's own height against the fold (not the wrapper's scroll
            // height, which counts what the editor keeps beside the text).
            const body = text.querySelector<HTMLElement>('.ezco-mde-readonly > .ezco-mde-body')
            const over = (body ? body.offsetHeight : text.scrollHeight) > text.clientHeight + 1
            text.classList.toggle('is-clamped', over)
            more.hidden = !over
        }
        // The quote, looked at: folded after four lines when it is longer
        // ("Show more"), and "Show less" once shown in full.
        const q = this.quote
        if (q?.box.isConnected) {
            const open = q.box.classList.contains('is-open')
            const full = q.box.classList.contains('is-full')
            if (open && !full) this.quoteLong = q.text.scrollHeight > q.text.clientHeight + 1
            q.more.hidden = !open || !this.quoteLong
        }
        this.margin.schedule()
    }

    /** A message: its bubble (the byline with its tools; in the panel,
     *  the comment's quoted words; the text; the reactions given, and React
     *  on the message pointed at), then its replies, then, for the comment,
     *  the reply field. While the text is edited, or its deletion asked
     *  about, the bubble's foot holds the composer's buttons, or the
     *  question. */
    private message(c: CommentInfo, depth: number, author: string | null): HTMLElement {
        const { editor } = this.margin
        const deleted = c.body === DELETED_BODY
        const box = el('div', depth ? 'ezco-mde-comment-message is-reply' : 'ezco-mde-comment-message')
        box.dataset.comment = c.id
        box.classList.toggle('is-deleted', deleted)
        box.classList.toggle('is-mine', author !== null && c.author === author)
        const collapsed = this.collapsed.has(c.id)
        const editing = !collapsed && this.editing?.id === c.id
        // In the panel, a thread not looked at shows its comment alone, its
        // replies behind their count (study 01's margin cards): looked at
        // (pressed, focused, stepped to), the whole thread and its field.
        const compact = !depth && !this.margin.floating && !this.isActive

        const bubble = el('div', 'ezco-mde-comment-bubble')
        bubble.classList.toggle('is-editing', editing)
        bubble.classList.toggle('is-collapsed', collapsed)
        if (!depth) bubble.classList.add('is-anchor')

        const head = el('div', 'ezco-mde-comment-head')
        head.append(avatar(c.author), el('span', 'ezco-mde-comment-author', byline(c)))
        // How long ago, short (`5m`, `1d`, a date past four weeks), the full
        // time in its title; kept current in place by the margin's clock.
        if (c.time) head.append(timeElement(c.time))
        // As threads fold on a news site: the message and everything under
        // it, to its byline.
        head.append(
            control(collapsed ? '[+]' : '[–]', () => {
                if (collapsed) this.collapsed.delete(c.id)
                else {
                    this.collapsed.add(c.id)
                    if (this.editing?.id === c.id) this.stopEditing()
                    if (this.replying?.id === c.id) this.stopReplying()
                }
                this.render()
            }, 'ezco-mde-comment-fold', collapsed ? 'Expand' : 'Collapse'),
        )
        if (c.resolved) head.append(el('span', 'ezco-mde-comment-status', 'Resolved'))
        if (editing) head.append(el('span', 'ezco-mde-comment-status is-editing', 'Editing'))
        if (collapsed && count(c)) head.append(el('span', 'ezco-mde-comment-folded-hint', plural(count(c), 'reply')))
        const me = this.margin.identity()
        const items = () => (editing ? [] : this.menuFor(c, depth, author, deleted))
        // The message's tools at the byline's end, shown on the message
        // pointed at (or holding the focus): Reply for a reply (the
        // comment's own reply is the field at the thread's foot) and the
        // menu's chevron, when it has something to offer (a reply someone
        // else wrote has none). React is in the reactions' row.
        const tools = el('span', 'ezco-mde-comment-tools')
        if (depth && author && !editing && !deleted) tools.append(glyph(REPLY_ICON, `Reply to ${byline(c)}`, 'ezco-mde-comment-tool-button is-reply', () => this.reply(c)))
        if (items().length) tools.append(chevron(items, this.holder))
        if (tools.childElementCount) head.append(tools)
        bubble.append(head)
        box.append(bubble)
        if (collapsed) return box

        // The comment's words, quoted (in the panel only: floating, the card
        // stands under them).
        if (!depth && !this.margin.floating && this.info.target.range && !this.info.target.whole && !this.info.target.orphaned) bubble.append(this.quoteBox())

        // The text, as the note shows text, folded after a few lines; or
        // the composer editing it, in its place.
        const content = el('div', 'ezco-mde-comment-content')
        if (editing) {
            // The text in a field, as a reply is written in one, with the
            // composer's button (Save) inside it at its bottom right: no
            // row of its own under the text, where it read as a stray
            // badge (mission 10, item 2's fix round). The field stands
            // out past the text on both sides (styles.ts), so the text
            // keeps its width and wraps as it did before the edit (but
            // for a last word that has no room beside Save).
            content.classList.add('is-editing')
            content.append(this.editing!.composer.field, this.editing!.composer.post)
        } else if (deleted) {
            content.append(el('div', 'ezco-mde-body ezco-mde-comment-body is-deleted', 'Deleted'))
        } else {
            const view = renderReadOnly(editor, c.body, { extensions: this.margin.composerExtensions(), className: 'ezco-mde-comment-body' })
            this.views.push(view)
            content.append(view.dom)
        }
        if (this.expanded.has(c.id)) content.classList.add('is-expanded')
        const more = control(this.expanded.has(c.id) ? 'Show less' : 'Show more', () => {
            if (this.expanded.has(c.id)) this.expanded.delete(c.id)
            else this.expanded.add(c.id)
            this.render()
        }, 'ezco-mde-comment-more', this.expanded.has(c.id) ? 'Fold the text' : 'Show the whole text')
        more.hidden = !this.expanded.has(c.id)
        bubble.append(content, more)

        // Under the text, in the bubble: the reactions given, and React at
        // the row's end, shown on the message pointed at (or holding the
        // focus). The row stands whenever one may react, so pointing at the
        // message moves nothing. Under the bubble, the replies: the
        // comment's flat under it as the study's thread, a reply's own
        // indented on a rule, behind their count until opened. Last, under
        // the comment's thread, its reply field.
        if (!editing && this.confirming !== c.id) {
            const reactions = reactionsOf(c)
            const canReact = !!me && !deleted
            if (reactions.length || canReact) {
                const row = el('div', 'ezco-mde-comment-reactions')
                row.classList.toggle('is-empty', !reactions.length)
                const all = this.allReactions.has(c.id)
                const shown = all || reactions.length <= REACTIONS_SHOWN ? reactions : reactions.slice(0, REACTIONS_SHOWN - 1)
                for (const [emoji, given] of shown) {
                    const chip = control(`${emoji} ${given.length}`, () => editor.commands.reactToComment(c.id, emoji), 'ezco-mde-comment-reaction', given.map((r) => `@${r.by}`).join(', '))
                    chip.setAttribute('aria-pressed', String(!!me && given.some((r) => r.by === me)))
                    chip.disabled = !me
                    row.append(chip)
                }
                if (reactions.length > REACTIONS_SHOWN) {
                    row.append(
                        control(all ? 'fewer' : `+${reactions.length - shown.length}`, () => {
                            if (all) this.allReactions.delete(c.id)
                            else this.allReactions.add(c.id)
                            this.render()
                        }, 'ezco-mde-comment-reaction is-more', all ? 'Show fewer reactions' : `Show all ${reactions.length} reactions`),
                    )
                }
                if (canReact) row.append(glyph(REACT_ICON, 'React', 'ezco-mde-comment-tool-button is-react', (b) => this.react(c, b)))
                bubble.append(row)
            }
            const n = c.replies.length
            const replying = this.replying?.id === c.id
            if (compact) {
                if (count(c)) {
                    box.append(control(plural(count(c), 'reply'), () => {
                        this.lookAt()
                        this.margin.goTo(this.id)
                    }, 'ezco-mde-comment-replies-summary', `Show the ${plural(count(c), 'reply')}`))
                }
                return box
            }
            // A reply being written to a reply stands in that reply's
            // thread; to the comment, at the thread's foot.
            const nestedReply = replying && depth > 0 && !!author
            const open = this.threadOpen(c, depth) || nestedReply
            if (n && depth && !open) {
                box.append(control(`${plural(n, 'reply')}`, () => {
                    this.threads.set(c.id, true)
                    this.render()
                    // The card is drawn again: the focus goes to what the
                    // press opened (the next Tab reaches its first control),
                    // not to the page's body.
                    this.focusAfter(c.id, 'thread')
                }, 'ezco-mde-comment-replies-toggle', `Show ${plural(n, 'reply')}`))
            }
            if (open && (n || nestedReply)) {
                const thread = el('div', depth ? 'ezco-mde-comment-thread is-nested' : 'ezco-mde-comment-thread')
                for (const r of c.replies) thread.append(this.message(r, depth + 1, author))
                if (nestedReply) thread.append(replyField(author!, this.replying!.composer, () => this.reply(c), true))
                box.append(thread)
                if (depth && n) {
                    box.append(control('Hide replies', () => {
                        this.threads.set(c.id, false)
                        this.render()
                        this.focusAfter(c.id, 'toggle')
                    }, 'ezco-mde-comment-replies-toggle', `Hide the ${plural(n, 'reply')} to ${byline(c)}`))
                }
            }
            if (!depth && author && !deleted) box.append(replyField(author, replying ? this.replying!.composer : null, () => this.reply(c), false))
        }

        // In the foot: a deletion asked about. (An edit has no foot: its
        // Save is in its field, above.)
        if (!editing && this.confirming === c.id) {
            const foot = footWith(
                el('span', 'ezco-mde-comment-question', 'Delete this comment?'),
                control('Delete', () => {
                    this.confirming = null
                    editor.commands.deleteComment(c.id)
                }, 'ezco-mde-comment-action is-danger', 'Delete this comment'),
                control('Keep', () => {
                    this.confirming = null
                    this.render()
                }, 'ezco-mde-comment-action', 'Keep it'),
            )
            foot.classList.add('is-confirming')
            bubble.append(foot)
        }
        return box
    }

    /** The reactions to give `c`, by `anchor` (its React, or the menu's chevron). */
    private react(c: CommentInfo, anchor: HTMLElement) {
        const me = this.margin.identity()
        openReactionPicker(anchor, (emoji) => this.margin.editor.commands.reactToComment(c.id, emoji), new Set(c.reactions.filter((r) => r.by === me).map((r) => r.emoji)))
    }

    // ── The quoted words ────────────────────────────────────────────────

    /** The quote's box, made once per card and kept across renders: its
     *  words are patched in place as the note changes (`patchQuote`). */
    private quote: { box: HTMLElement; text: HTMLElement; more: HTMLButtonElement; key: string } | null = null
    /** Whether the long quote is shown in full (after "Show more"), and
     *  whether, looked at, it was found longer than its fold. */
    private quoteFull = false
    private quoteLong = false

    private quoteBox(): HTMLElement {
        if (!this.quote) {
            const box = el('div', 'ezco-mde-comment-quoted')
            const text = el('div', 'ezco-mde-comment-quoted-text')
            // Shown in full or folded in place: the card is not drawn again
            // (the button keeps the focus).
            const more = control('Show more', () => {
                this.quoteFull = !this.quoteFull
                this.quoteBox()
                this.clamp()
            }, 'ezco-mde-comment-more', 'Show the whole quote')
            more.hidden = true
            box.append(text, more)
            this.quote = { box, text, more, key: '' }
        }
        const q = this.quote
        // At rest one line; looked at, wrapped, folded after a few lines
        // unless shown in full.
        q.box.classList.toggle('is-open', this.isActive)
        q.box.classList.toggle('is-full', this.isActive && this.quoteFull)
        q.more.textContent = this.quoteFull ? 'Show less' : 'Show more'
        labelled(q.more, this.quoteFull ? 'Fold the quote' : 'Show the whole quote')
        this.patchQuote()
        return q.box
    }

    /** The quote's words from the note as it is now, put in only when they
     *  changed (the card is not drawn again for an edit of its words). */
    patchQuote() {
        const q = this.quote
        const range = this.info?.target.range
        if (!q || !range) return
        const parts = quotedParts(this.margin.view.state.doc, range.from, range.to)
        const key = JSON.stringify(parts)
        if (key === q.key) return
        q.key = key
        q.text.replaceChildren(...parts.map((part: QuotePart) => (part.kind === 'text' ? document.createTextNode(part.text) : el(part.kind === 'code' ? 'code' : 'span', part.kind === 'code' ? 'ezco-mde-comment-quoted-code' : 'ezco-mde-comment-quoted-embed', part.text))))
        q.box.title = quoteText(parts)
    }

    /** What the chevron offers for `c`, in groups: for the comment, Reply
     *  and React (the field and the row's React do the same; the menu is
     *  where one looks for them too, m5 comments-3); then what changes or
     *  settles it, together: Edit (one's own), Resolve or Reopen, Delete;
     *  last, for the comment, the panel and Close (the card put away). */
    private menuFor(c: CommentInfo, depth: number, author: string | null, deleted: boolean): ContextMenuEntry[] {
        const { editor } = this.margin
        const me = this.margin.identity()
        const groups: ContextMenuItem[][] = []
        if (!depth && !deleted) {
            const first: ContextMenuItem[] = []
            if (author) first.push({ label: 'Reply', icon: REPLY_ICON, onSelect: () => this.reply(c) })
            if (me) {
                first.push({
                    label: 'React',
                    icon: REACT_ICON,
                    onSelect: () => {
                        // By the message's React (in its row), where the
                        // reaction will show; the chevron if there is none.
                        const message = this.dom.querySelector<HTMLElement>(`.ezco-mde-comment-message[data-comment="${CSS.escape(c.id)}"]`)
                        const anchor = message?.querySelector<HTMLElement>(':scope > .ezco-mde-comment-bubble .is-react') ?? message?.querySelector<HTMLElement>(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-menu-button')
                        if (anchor) this.react(c, anchor)
                    },
                })
            }
            if (first.length) groups.push(first)
        }
        const change: ContextMenuItem[] = []
        if (author && !deleted) change.push({ label: 'Edit', icon: EDIT_ICON, onSelect: () => this.edit(c) })
        if (me && !depth) {
            change.push(
                c.resolved
                    ? { label: 'Reopen', icon: REOPEN_ICON, onSelect: () => editor.commands.reopenComment(c.id) }
                    : {
                          label: 'Resolve',
                          icon: RESOLVE_ICON,
                          onSelect: () => {
                              editor.commands.resolveComment(c.id)
                              this.margin.close()
                          },
                      },
            )
        }
        if (author && !deleted) {
            change.push({
                label: 'Delete',
                icon: DELETE_ICON,
                onSelect: () => {
                    this.confirming = c.id
                    this.render()
                },
            })
        }
        if (change.length) groups.push(change)
        if (!depth) {
            const last: ContextMenuItem[] = []
            if (!this.margin.floating) last.push({ label: 'Hide comments panel', icon: PANEL_ICON, onSelect: () => this.margin.togglePanel() })
            else last.push({ label: 'Show in comments panel', icon: PANEL_ICON, onSelect: () => this.margin.togglePanel() })
            if (this.margin.floating) last.push({ label: 'Close', icon: CLOSE_ICON, onSelect: () => this.margin.close(this.id) })
            if (last.length) groups.push(last)
        }
        return groups.flatMap((group, i) => (i ? [SEPARATOR, ...group] : group))
    }

    private draftKey(id: string) {
        return draftKey(this.margin.notePath(), id, 'reply')
    }

    /** Write a reply under comment `c`, from its draft if one was kept: in
     *  the reply field itself, which stays where it is. */
    private reply(c: CommentInfo) {
        const { editor } = this.margin
        this.lookAt()
        if (this.replying?.id === c.id) {
            this.replying.composer.focus()
            return
        }
        this.stopReplying()
        this.stopEditing()
        this.collapsed.delete(c.id)
        // The reply is written in the thread, so the thread shows.
        this.threads.set(c.id, true)
        const draft = this.draftKey(c.id)
        const posted = () => {
            clearDraft(draft)
            this.stopReplying()
            // The new reply, in view under its comment.
            this.threads.set(c.id, true)
            this.render()
        }
        // Put away: the field back as it was and holding the focus (Escape
        // again closes the card).
        const putAway = () => {
            this.stopReplying()
            this.render()
            const field = this.dom.querySelector<HTMLElement>(c.id === this.id ? ':scope .ezco-mde-comment-reply:not(.is-nested) > .ezco-mde-comment-reply-field' : `.ezco-mde-comment-message[data-comment="${CSS.escape(c.id)}"] > .ezco-mde-comment-bubble .is-reply`)
            ;(field ?? this.dom).focus({ preventScroll: true })
        }
        const composer = new Composer({
            editor,
            extensions: this.margin.composerExtensions(),
            // Whom it answers is where it stands (under the thread, or in a
            // reply's own): a reply is not always to the thread's author.
            placeholder: 'Reply…',
            submitLabel: 'Reply',
            initial: readDraft(draft) ?? '',
            onChange: (markdown) => writeDraft(draft, markdown),
            onSubmit: (body) => {
                if (editor.commands.replyToComment(c.id, body)) posted()
            },
            // Escape: put away for now, the draft kept.
            onCancel: putAway,
            // Backspace or Delete in the empty field: put away, and no
            // draft kept (an emptied field has none already; said again so
            // the two never part).
            onDiscard: () => {
                clearDraft(draft)
                putAway()
            },
        })
        this.replying = { id: c.id, composer, watch: null }
        this.render()
        composer.focus()
        // As it grows with what is typed, it stays in the frame (and its
        // Reply button with it).
        if (typeof ResizeObserver === 'function') {
            const watch = new ResizeObserver(() => {
                const box = composer.field.closest<HTMLElement>('.ezco-mde-comment-reply')
                if (box?.isConnected) this.margin.bringIntoFrame(box)
            })
            watch.observe(composer.field)
            this.replying.watch = watch
        }
        // The composer and its button in the frame: the card grew under
        // its text, and the focus taken may have cut short the scroll the
        // growth asked for.
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const box = composer.field.closest<HTMLElement>('.ezco-mde-comment-reply')
            if (box?.isConnected) this.margin.bringIntoFrame(box)
        }))
    }

    private stopReplying() {
        this.replying?.watch?.disconnect()
        this.replying?.composer.destroy()
        this.replying = null
    }

    /** Edit a comment where it is: its text gives way to a composer, in the
     *  same bubble. Escape leaves the edit (there is no Cancel), the text
     *  as it was. No `onDiscard`: Backspace in an emptied edit must never
     *  delete the comment (that is the menu's Delete, which asks first),
     *  so there it does nothing, and Save is disabled until there is text. */
    private edit(c: CommentInfo) {
        this.lookAt()
        this.stopEditing()
        this.stopReplying()
        this.collapsed.delete(c.id)
        const { editor } = this.margin
        const draft = draftKey(this.margin.notePath(), c.id, 'edit')
        const composer = new Composer({
            editor,
            extensions: this.margin.composerExtensions(),
            placeholder: 'Comment…',
            submitLabel: 'Save',
            submitIcon: 'check',
            // A card closed under an edit (a click in the note) keeps it.
            initial: readDraft(draft) ?? c.body,
            onChange: (markdown) => (markdown === c.body ? clearDraft(draft) : writeDraft(draft, markdown)),
            onSubmit: (body) => {
                if (editor.commands.editComment(c.id, body)) {
                    clearDraft(draft)
                    this.stopEditing()
                    this.render()
                }
            },
            onCancel: () => {
                clearDraft(draft)
                this.stopEditing()
                this.render()
                this.dom.focus()
            },
        })
        this.editing = { id: c.id, composer }
        this.render()
        composer.focus()
        // The end of a long text, into view: that is where the edit goes.
        // With what is under it in the card (the reply field), which the
        // composer pushed down.
        requestAnimationFrame(() => {
            composer.field.scrollIntoView({ block: 'nearest' })
            const foot = [...this.dom.querySelectorAll<HTMLElement>('.ezco-mde-comment-reply')].pop()
            if (foot?.isConnected) this.margin.bringIntoFrame(foot)
        })
    }

    private stopEditing() {
        this.editing?.composer.destroy()
        this.editing = null
    }

    destroy() {
        this.holder.menu?.()
        this.stopEditing()
        this.stopReplying()
        this.sizes?.disconnect()
        for (const view of this.views) view.destroy()
        this.views = []
        this.dom.remove()
    }
}

/** What a card shows of a comment, for telling whether to draw it again. */
/** How many tints there are for writers (live mode's `AUTHOR_HUES`). */
const HUES = 6
/** A writer's tint: live mode's hash (`hueOf`, live/live.ts), so a person
 *  has one colour across the chrome; not imported, to keep live mode's
 *  code out of a comment's card. */
function hueOf(key: string): number {
    let h = 0
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
    return h % HUES
}

/** An author's disc: their handle's first two letters, in their tint. */
function avatar(author: string): HTMLElement {
    const disc = el('span', 'ezco-mde-comment-avatar', author.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?')
    disc.dataset.authorHue = String(hueOf(author))
    disc.setAttribute('aria-hidden', 'true')
    return disc
}

function summary(c: CommentInfo): unknown {
    return [c.ref.source, c.ref.line, c.ref.text, c.body, c.resolved, c.target.orphaned, c.reactions.map((r) => [r.by, r.emoji]), c.replies.map(summary)]
}

/**
 * The composer for a new comment: a bubble by the end of the text it is
 * about, the writer's disc beside its field. What is typed is kept until
 * posted or given up.
 *
 * Its ways out (mission 10, item 2; there is no Cancel):
 *
 * - posted (⌘/Ctrl+Enter, the button): the comment is made, nothing kept;
 * - Escape: closed, what was typed kept as a draft (its dashed tag in the
 *   line brings it back); nothing typed, nothing kept;
 * - Backspace or Delete in the empty field (a press of its own, never a
 *   held key's repeat): closed and the draft given up, so no tag stays
 *   and nothing comes back; the note's caret at the end of the words;
 * - a press anywhere else: closed as by Escape, but the focus is left to
 *   the press. Until item 2 a press elsewhere did nothing and the
 *   composer stood until its Cancel was pressed; with Cancel gone a
 *   pointer had no way to put it down.
 */
class NewComment {
    readonly dom: HTMLElement
    private readonly composer: Composer
    private readonly stopListening: () => void
    constructor(margin: Margin, author: string) {
        const { editor } = margin
        this.dom = el('article', 'ezco-mde-comment-card is-draft is-active')
        this.dom.setAttribute('aria-label', 'New comment')
        const key = draftKey(margin.notePath(), 'new', '')
        const ranges = () => ((editor.storage as any).comments.draft() as { ranges: { from: number; to: number }[] } | null)?.ranges ?? []
        this.composer = new Composer({
            editor,
            extensions: margin.composerExtensions(),
            placeholder: 'Comment…',
            submitLabel: 'Comment',
            initial: readDraft(key) ?? '',
            // The words kept with the text, so a draft put down is found on
            // its line again.
            onChange: (markdown) => {
                writeDraft(key, markdown)
                keepDraftAnchor(editor, markdown.trim() ? ranges()[0] ?? null : null)
            },
            onSubmit: (body) => {
                if (!editor.commands.addComment({ body, ranges: ranges() })) return
                clearNewDraft(editor)
                // Back to the note, where the writing was (the composer
                // goes with the draft): Escape there puts the new thread
                // away, and typing goes on.
                editor.commands.focus()
            },
            // Back to the note either way: its selection is still the
            // words the comment was to be about.
            onCancel: () => {
                editor.commands.cancelComment()
                editor.commands.focus()
            },
            // The draft given up (Backspace or Delete in the empty field):
            // the note takes the focus back with its caret at the end of
            // the words, not with the words selected. The key that closed
            // the composer is the one that deletes a selection, and one
            // press more of it took the words out of the note (host
            // review m118, 1).
            onDiscard: () => {
                clearNewDraft(editor)
                editor.commands.cancelComment()
                editor.chain().setTextSelection(editor.state.selection.to).focus().run()
            },
            // Floating over the note: Tab stays between the field and
            // the button (what follows the card in the page is not the
            // writer's next stop, and may be nothing at all).
            cycle: true,
        })
        const inside = el('div', 'ezco-mde-comment-inside')
        inside.append(composerBlock(this.composer, author))
        this.dom.append(inside)
        if (readDraft(key)) keepDraftAnchor(editor, ranges()[0] ?? null)
        this.composer.focus()

        // A press elsewhere closes the composer. What was typed is a
        // draft already (`onChange`), so with text nothing more is done
        // than closing; with none the draft is cleared, so no tag stays.
        // Not elsewhere: the card itself; the draft's own tag (its press
        // brings the composer to the front, comment-gutter.ts); and the
        // chrome's popovers (ui/popover.ts appends each to the body: the
        // composer's own `:emoji:`, `/` and link menus are among them).
        // On `mousedown` in the capture phase, as the popovers close
        // (before the note places the press's caret, so the transaction
        // cannot write an old selection over it), and listened for only
        // after this turn: the press that opened the composer (the
        // selection menu's Comment) is not the one that closes it.
        const page = editor.view.dom.ownerDocument
        const outside = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target : null
            if (!target || this.dom.contains(target) || target.closest('.ezco-mde-comment-tag[data-kind="draft"], [data-tippy-root]')) return
            if (!this.composer.value().trim()) clearNewDraft(editor)
            editor.commands.cancelComment()
        }
        const soon = setTimeout(() => page.addEventListener('mousedown', outside, true), 0)
        this.stopListening = () => {
            clearTimeout(soon)
            page.removeEventListener('mousedown', outside, true)
        }
    }

    focus() {
        this.composer.focus()
    }

    destroy() {
        this.stopListening()
        this.composer.destroy()
        this.dom.remove()
    }
}

/** How long a card within the note takes to slide in from under its mark, or back out. */
const MOTION = 300
/** A card beside its text: as wide as this, or half its block if that is
 *  less; and the gap between the text's column and the card's. */
const BESIDE = 300
const BESIDE_GAP = 16

/** How wide a card beside `block`'s text is: up to BESIDE, and half the
 *  block (its width without its own left padding; its right padding is
 *  taken to be the column's alone). */
function columnOf(block: HTMLElement): number {
    const style = getComputedStyle(block)
    const full = block.offsetWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) - parseFloat(style.paddingLeft)
    return Math.max(0, Math.min(BESIDE, Math.floor(full / 2)))
}

/** A box clipping its card while it moves (the row opening or shutting,
 *  the card sliding in from the box's edge), with the bubble's shadow
 *  spared; or not. */
function clip(box: HTMLElement, on: boolean) {
    box.style.overflow = on ? 'clip' : ''
    box.style.overflowClipMargin = on ? '4px' : ''
}

/** A box's row shut: no height, and no margins either (through a box of
 *  no height they would still hold the paragraphs apart). */
const shut = () => ({ height: '0px', marginTop: '0px', marginBottom: '0px' })
/** A box's margins as styled, for its row open. */
function margins(box: HTMLElement) {
    const { marginTop, marginBottom } = getComputedStyle(box)
    return { marginTop, marginBottom }
}

// ── The margin ──────────────────────────────────────────────────────────────

class Margin {
    readonly dom: HTMLElement
    private readonly list: HTMLElement
    /** Over the note: the composer for a new comment, by its text, in
     *  every layout. */
    private readonly over: HTMLElement
    private readonly cards = new Map<string, Card>()
    private draft: NewComment | null = null
    /** The boxes inline cards stand in (comment-inline.ts draws them into
     *  the note), by comment, kept across redraws; and which cards are in one. */
    private readonly boxes = new Map<string, HTMLElement>()
    private readonly inlined = new Set<string>()
    /** The blocks with cards beside them, as rows, by their first comment:
     *  the right padding that makes their column, the height that holds
     *  their cards (0 until measured), and whether the row is new (its
     *  column not yet open). Given to the view through the decoration. */
    private readonly rows = new Map<string, { pad: number; min: number; fresh: boolean }>()
    /** What is clipping while something moves in it, and how many movements. */
    private readonly clipped = new Map<HTMLElement, number>()
    private showResolved = false
    /** How comments are shown now: the host's choice, or the reader's. */
    private layout: CommentLayout
    /** A column the margin made for itself (the host gave none). */
    private column: HTMLElement | null = null
    /** Comments float over the note, under their text (the layout, or a
     *  column or panel with no room at all). */
    floating: boolean
    /** Comments level with their text, scrolling with the note (a column),
     *  rather than a list beside it that scrolls on its own (a panel). */
    private anchored: boolean
    /** The reader's settings, when the editor has them: where the panel's
     *  choices (shown, anchored, the resolved ones) are kept, and read. */
    private readonly settings: SettingsStorage | null
    private unsubscribe: (() => void) | null = null
    /** A panel: a list beside the note that scrolls on its own. */
    get panel() {
        return this.layout === 'panel' && !this.floating
    }
    /** The comment the reader is at: the one looked at, or, as the note
     *  scrolls, the one whose text is nearest the reading line. */
    private current: string | null = null
    private lastActive: string | null = null
    /** Until when the scroll is the editor's (an alignment), not the reader's. */
    private quietUntil = 0
    /** Until when a smooth scroll of the editor's own is under way (0: none):
     *  `scrollend` ends it, the deadline if a browser sends none. */
    private scrollingUntil = 0
    private scrollTarget: EventTarget | null = null
    private readonly spying = rafThrottle(() => {
        // The reader scrolled (not a scroll of ours, going to a comment).
        if (Date.now() >= this.quietUntil) this.lookedAt = null
        this.spy()
    })
    /** The host's layout: the panel, unless it said otherwise. */
    private get base(): CommentLayout {
        return this.options.layout ?? 'float'
    }
    /** The reader chose over the host's layout. */
    get switched() {
        return this.layout !== this.base
    }
    /** What the note keeps for itself: its column at its measure. */
    private noteMin(): number {
        const host = this.view.dom.parentElement
        const measure = parseFloat(getComputedStyle(host ?? this.view.dom).maxWidth)
        return Number.isFinite(measure) ? Math.max(NOTE_MIN, measure) : NOTE_MIN
    }
    /** The room for the note's column and a column or panel beside it:
     *  what is left of the row once the rail and the gutter have theirs. */
    private room(): number {
        const host = this.view.dom.parentElement
        if (!host) return 0
        const row = host.parentElement
        if (!row?.classList.contains('ezco-mde-content')) return host.clientWidth + (this.floating ? 0 : this.dom.offsetWidth)
        let taken = 0
        for (const child of row.children) {
            if (child === host || child === this.column || child.contains(this.dom)) continue
            taken += (child as HTMLElement).offsetWidth
        }
        return row.clientWidth - taken
    }
    /** Whether there is room beside the note for a column or panel. */
    fits(): boolean {
        return this.room() - SIDE_MIN >= this.noteMin()
    }
    /** How the layout is shown now: beside the note at this width, or,
     *  with no room even for a narrowed note beside a narrow panel, not at
     *  all (the comments open under their tags, as with the panel off).
     *  Nothing goes over the note's edge or slides (the maintainer: "just
     *  keep the regular panel"). */
    private decide(): { floating: boolean; width: string } {
        if (this.layout === 'float') return { floating: true, width: '' }
        const room = this.room()
        const noteMin = this.noteMin()
        if (room - SIDE_MIN >= noteMin) return { floating: false, width: `${Math.round(Math.min(SIDE_WIDTH, Math.max(SIDE_MIN, room - noteMin)))}px` }
        // The note's column narrows below its measure (to NOTE_MIN at
        // least) and the panel stands beside it, as the study's does; in
        // a narrow window both narrow further (the study's 640 px step).
        if (room - SIDE_MIN >= NOTE_MIN) return { floating: false, width: `${SIDE_MIN}px` }
        if (room - SIDE_NARROW >= NOTE_NARROW) return { floating: false, width: `${Math.round(Math.min(SIDE_MIN, room - NOTE_NARROW))}px` }
        return { floating: true, width: '' }
    }
    private readonly pass = rafThrottle(() => this.layout_())
    /** The comment the panel last scrolled to. */
    private scrolledTo: string | null = null
    /** The comment last looked at, until the reader scrolls the note. */
    private lookedAt: string | null = null
    /** Each floating card's height as last laid out: one that grew is
     *  brought into view again. */
    private readonly heights = new Map<string, number>()
    /** How much the note's end has been extended, so a card under the
     *  last lines could be scrolled into view. */
    private grown = 0
    private readonly observer: ResizeObserver | null
    private extensions: AnyExtension[] | null = null

    constructor(
        readonly editor: Editor,
        readonly view: EditorView,
        private readonly options: CommentMarginOptions,
        private readonly storage: CommentMarginStorage,
    ) {
        this.settings = settingsOf(editor)
        this.anchored = this.settings?.chosen('comments.anchored') ?? keptAnchored() ?? this.base !== 'panel'
        const panel = this.settings?.chosen('comments.panel')
        const kept = panel === undefined ? keptLayout() : panel ? this.shownKind() : 'float'
        this.layout = kept === 'float' ? 'float' : kept || this.base !== 'float' ? this.shownKind() : 'float'
        this.floating = this.layout === 'float'
        this.showResolved = this.settings?.get('comments.showResolved') ?? false
        this.dom = el('section', 'ezco-mde-comment-margin')
        this.dom.setAttribute('aria-label', 'Comments')
        // No head (the maintainer asked for it to go): the panel's switches
        // are settings (`comments.anchored`, `comments.showResolved`), and
        // ⌘⇧M or the palette puts it away.
        this.list = el('div', 'ezco-mde-comment-list')
        this.dom.append(this.list)
        this.over = el('div', 'ezco-mde-comment-over')
        this.over.hidden = true
        view.dom.after(this.over)
        this.place()
        this.observer = sizeObserver(this.schedule)
        this.observer?.observe(view.dom)
        if (view.dom.parentElement) this.observer?.observe(view.dom.parentElement)
        storage.togglePanel = () => this.togglePanel()
        storage.floating = () => this.floating
        storage.scrolling = () => Date.now() < this.scrollingUntil
        storage.inline = () => this.inlineNow()
        storage.inlineBox = (id) => this.box(id)
        storage.beside = () => this.besideNow()
        storage.rowStyle = (block, key) => this.rowStyle(block, key)
        storage.focusDraft = () => {
            if (!this.draft) return false
            this.draft.focus()
            return true
        }
        storage.closeAll = () => this.closeAll()
        storage.leaveInline = (ids) => this.leave(ids)
        this.step()
        this.unsubscribe = this.settings?.subscribe(() => this.settingsChanged()) ?? null
        // The bylines' times ("5m", "1h") kept current, each in place.
        this.clock = setInterval(() => {
            for (const card of this.cards.values()) refreshTimes(card.dom)
        }, CLOCK)
        this.update()
    }

    private readonly clock: ReturnType<typeof setInterval>

    /** Every card's quote from the note as it is now (an edit of the words). */
    patchQuotes() {
        for (const card of this.cards.values()) card.patchQuote()
    }

    /** How far a card steps out, from the settings. */
    private step() {
        const px = this.settings?.get('comments.step')
        this.dom.style.setProperty('--ezco-mde-comment-step', px === undefined ? '' : `${px}px`)
    }

    /** The settings changed (a file edited, the toolbar, another editor):
     *  what the panel shows follows them. */
    private settingsChanged() {
        const settings = this.settings
        if (!settings) return
        this.step()
        let changed = false
        const anchored = settings.chosen('comments.anchored') ?? keptAnchored() ?? this.base !== 'panel'
        if (anchored !== this.anchored) {
            this.anchored = anchored
            changed = true
        }
        const panel = settings.chosen('comments.panel')
        const layout: CommentLayout = panel === false ? 'float' : panel === true || this.layout !== 'float' ? this.shownKind() : 'float'
        if (layout !== this.layout) {
            this.layout = layout
            changed = true
        }
        const showResolved = settings.get('comments.showResolved')
        if (showResolved !== this.showResolved) {
            this.showResolved = showResolved
            changed = true
        }
        if (changed) this.relayout()
        else this.refreshInline()
    }

    // ── Within the note ──────────────────────────────────────────────────

    /** Whether open comments stand within the note: floating, and asked
     *  for (the reader's choice over the host's). */
    private inlineNow(): boolean {
        return this.floating && (this.settings?.chosen('comments.inline') ?? this.options.inline ?? false)
    }

    /** Whether a comment within the note stands beside its text (the
     *  reader's choice; on unless turned off). */
    private besideNow(): boolean {
        return this.settings?.get('comments.beside') ?? true
    }

    /** The box comment `id`'s card stands in within the note. */
    private box(id: string): HTMLElement {
        let box = this.boxes.get(id)
        if (!box) {
            box = el('div', 'ezco-mde-comment-inline')
            box.contentEditable = 'false'
            box.dataset.comment = id
            this.boxes.set(id, box)
        }
        return box
    }

    /** The note drawn again with the boxes as they should be now (a layout
     *  changed): asked for outside the view's own update. */
    private refreshInline() {
        queueMicrotask(() => {
            if (this.view.isDestroyed) return
            this.view.dispatch(this.view.state.tr.setMeta(inlineKey, true))
            this.update()
        })
    }

    /** The style of the block at `block` as the row `key` (comment-inline.ts
     *  asks, drawing the decoration): its column's padding, from the
     *  block's width, and the height that holds its cards once measured. */
    private rowStyle(block: number, key: string): string {
        let row = this.rows.get(key)
        if (!row) {
            const dom = this.view.nodeDOM(block)
            row = { pad: (dom instanceof HTMLElement ? columnOf(dom) : BESIDE) + BESIDE_GAP, min: 0, fresh: true }
            this.rows.set(key, row)
        }
        return `padding-right: ${row.pad}px; min-height: ${row.min}px`
    }

    /** The first comment of a row: the one whose text starts first. */
    private keyOf(row: HTMLElement): string | null {
        const state = commentsKey.getState(this.view.state)
        const from = (id: string) => state?.comments.find((c) => c.id === id)?.target.range?.from ?? 0
        const ids = [...row.querySelectorAll<HTMLElement>(':scope > .ezco-mde-comment-inline')].map((b) => b.dataset.comment ?? '')
        return ids.sort((a, b) => from(a) - from(b))[0] ?? null
    }

    /** The blocks with cards beside them, measured: each a row narrowed
     *  into a column by its right padding (the card's width and a gap, the
     *  width up to BESIDE and half the block), its cards at the line their
     *  text starts on (one under the other where they share a block), and
     *  the block as tall as it must be to hold them. The cards' boxes are
     *  placed here; the block's padding and height go through the
     *  decoration, drawn again when they change. Measured on every update
     *  (the text re-wraps as it is edited) and as the cards change size. */
    private placeBeside() {
        const state = commentsKey.getState(this.view.state)
        const rows = new Map<HTMLElement, { id: string; box: HTMLElement; from: number }[]>()
        for (const id of this.inlined) {
            const box = this.boxes.get(id)
            const row = box?.parentElement
            const range = state?.comments.find((c) => c.id === id)?.target.range
            if (!box || !row || !range || !row.classList.contains('ezco-mde-beside')) {
                if (box?.classList.contains('is-beside')) {
                    box.classList.remove('is-beside')
                    box.style.top = ''
                    box.style.width = ''
                }
                continue
            }
            box.classList.add('is-beside')
            let cards = rows.get(row)
            if (!cards) rows.set(row, (cards = []))
            cards.push({ id, box, from: range.from })
        }
        const seen = new Set<string>()
        let changed = false
        for (const [row, cards] of rows) {
            cards.sort((a, b) => a.from - b.from)
            const key = cards[0].id
            seen.add(key)
            const style = getComputedStyle(row)
            const width = columnOf(row)
            const pad = width + BESIDE_GAP
            // The text in its column: the line each card's text starts on.
            const top = row.getBoundingClientRect().top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop)
            const line = parseFloat(style.lineHeight)
            let floor = 0
            let min = 0
            for (const { box, from } of cards) {
                box.style.width = `${width}px`
                let at = 0
                try {
                    at = this.view.coordsAtPos(from).top - top
                } catch {
                    /* a range past the note: at the block's top */
                }
                if (Number.isFinite(line) && line > 0) at = Math.floor((at + 1) / line) * line
                at = Math.max(floor, Math.round(Math.max(0, at)))
                box.style.top = `${at}px`
                min = at + box.offsetHeight
                floor = min + GAP
            }
            const was = this.rows.get(key)
            if (!was || was.pad !== pad || was.min !== min) {
                this.rows.set(key, { pad, min, fresh: false })
                changed = true
            } else was.fresh = false
        }
        for (const key of [...this.rows.keys()]) if (!seen.has(key)) this.rows.delete(key)
        if (changed) this.refreshInline()
    }

    /** `el` clipping while something moves in it (a card sliding in from
     *  its edge, a row opening), and until the last movement ends. */
    private hold(el: HTMLElement) {
        this.clipped.set(el, (this.clipped.get(el) ?? 0) + 1)
        clip(el, true)
    }

    private release(el: HTMLElement) {
        const left = (this.clipped.get(el) ?? 1) - 1
        if (left > 0) this.clipped.set(el, left)
        else {
            this.clipped.delete(el)
            clip(el, false)
        }
    }

    /** How far right of its place a card under its block starts, or ends:
     *  its left edge at its box's right edge, under the mark's column,
     *  where the eye is. */
    private slide(box: HTMLElement, dom: HTMLElement): number {
        return Math.max(0, box.getBoundingClientRect().right - dom.getBoundingClientRect().left)
    }

    /** From the mark to its place: the whole of the box brought into view
     *  (the note scrolls for it, as for a floating card); then, beside its
     *  text, the block's column narrows (its text re-wrapping into it) as
     *  the card slides in at full size from under the mark's column, the
     *  block clipping it so it passes over nothing, and the block grows to
     *  hold it; under its block, the card slides in from the box's right
     *  edge the same way while its row opens and what follows moves down. */
    private enter(box: HTMLElement, dom: HTMLElement) {
        const row = box.parentElement?.classList.contains('ezco-mde-beside') ? box.parentElement : null
        // The row as it was before this card: another's column, or none.
        const key = row ? this.keyOf(row) : null
        const was = key ? this.rows.get(key) : undefined
        const prev = row ? (was && !was.fresh ? { pad: was.pad, min: was.min } : { pad: 0, min: 0 }) : null
        requestAnimationFrame(() => {
            if (!box.isConnected) return
            const still = stillness()
            this.quietUntil = Date.now() + QUIET
            box.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' })
            if (still) return
            const motion = { duration: MOTION, easing: EASE }
            if (row && prev && row.isConnected) {
                const style = getComputedStyle(row)
                const pad = parseFloat(style.paddingRight) || 0
                const min = parseFloat(style.minHeight) || 0
                // Placed again at rest: a measurement taken while the text re-wrapped was of the moment.
                const settled = () => this.placeBeside()
                row.animate([{ paddingRight: `${prev.pad}px`, minHeight: `${prev.min}px` }, { paddingRight: `${pad}px`, minHeight: `${min}px` }], motion).finished.then(settled, settled)
                box.animate([{ transform: `translateX(${pad}px)` }, { transform: 'none' }], motion)
                return
            }
            const height = box.offsetHeight
            const dx = this.slide(box, dom)
            this.hold(box)
            box.animate([shut(), { height: `${height}px`, ...margins(box) }], motion).finished.then(() => this.release(box), () => this.release(box))
            dom.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], motion)
        })
    }

    /** The inline cards of `ids` back out under the mark's column, their
     *  block's column given back (the text re-wrapping to its width) or
     *  their row shut, before the comments are (the boxes go with them). */
    private leave(ids: string[]): Promise<void> {
        const going = ids.filter((id) => this.inlined.has(id))
        if (!going.length || stillness()) return Promise.resolve()
        const motion = { duration: MOTION, easing: EASE, fill: 'forwards' as const }
        const made: Animation[] = []
        const held: HTMLElement[] = []
        const emptied = new Set<HTMLElement>()
        for (const id of going) {
            const box = this.boxes.get(id)
            const dom = this.cards.get(id)?.dom
            if (!box || !dom || !box.isConnected) continue
            const row = box.parentElement
            if (row?.classList.contains('ezco-mde-beside')) {
                const style = getComputedStyle(row)
                const pad = parseFloat(style.paddingRight) || 0
                made.push(box.animate([{ transform: 'none' }, { transform: `translateX(${pad}px)` }], motion))
                // The last card leaving a block: its column given back, the text re-wrapping to the width.
                const staying = [...this.inlined].some((other) => !going.includes(other) && this.boxes.get(other)?.parentElement === row)
                if (!staying && !emptied.has(row)) {
                    emptied.add(row)
                    made.push(row.animate([{ paddingRight: `${pad}px`, minHeight: style.minHeight }, { paddingRight: '0px', minHeight: '0px' }], motion))
                }
                continue
            }
            const dx = this.slide(box, dom)
            this.hold(box)
            held.push(box)
            made.push(box.animate([{ height: `${box.offsetHeight}px`, ...margins(box) }, shut()], motion))
            made.push(dom.animate([{ transform: 'none' }, { transform: `translateX(${dx}px)` }], motion))
        }
        const settle = () => {
            for (const a of made) a.cancel()
            for (const el of held) this.release(el)
        }
        return Promise.all(made.map((a) => a.finished)).then(settle, settle)
    }

    /** Every open comment closed, the inline ones going out first. */
    private closeAll(): boolean {
        const open = this.comments.open()
        if (!open.length) return false
        void this.leave(open).then(() => this.editor.commands.focusComment(null))
        return true
    }

    /** The panel's choices, kept: in the settings when the editor has
     *  them, else in this browser. */
    private keep() {
        if (this.settings) {
            const writing = Promise.all([this.settings.set('comments.panel', this.layout !== 'float'), this.settings.set('comments.anchored', this.anchored)])
            // Busy until written (the test surface's `track`): a reload
            // right after ⌘⇧M once lost the choice to the write in flight.
            ;(this.editor.storage as any).testing?.track?.('comments-panel-choice', writing)
            void writing.catch(() => {})
        } else {
            keepLayout(this.switched ? this.layout : null)
            keepAnchored(this.anchored)
        }
    }

    /** The margin where its layout puts it: over the note (its cards
     *  under their text), or beside it. */
    private place() {
        if (this.floating) {
            // Over the note it is as wide as the note; a width kept from a
            // column or panel would pen the cards in.
            this.dom.style.width = ''
            this.view.dom.after(this.dom)
            if (this.column) {
                this.column.remove()
                this.column = null
            }
            return
        }
        const root = (this.view.dom.closest('.ezco-mde') as HTMLElement | null) ?? this.view.dom
        let host = resolveMount(this.options.mount, root)
        if (!host) {
            // No column from the host: one of the margin's own, right of the note.
            const content = this.view.dom.closest('.ezco-mde-content') as HTMLElement | null
            if (content) {
                host = this.column ?? el('div', 'ezco-mde-comments')
                if (!host.isConnected) content.append(host)
                this.column = host
            }
        }
        if (host) host.appendChild(this.dom)
        else this.view.dom.after(this.dom)
    }

    /** The room kept left of the row as wide as the panel beside the note
     *  (styles.ts, `--ezco-mde-comments-balance`), so the note's column
     *  stays where it was when the panel opens; '' takes it away. Set on
     *  the row, outside ProseMirror's DOM, only when it changes. */
    private balance(width: string) {
        const row = this.view.dom.closest('.ezco-mde-content') as HTMLElement | null
        if (!row || row.style.getPropertyValue('--ezco-mde-comments-balance') === width) return
        if (width) row.style.setProperty('--ezco-mde-comments-balance', width)
        else row.style.removeProperty('--ezco-mde-comments-balance')
    }

    /** How comments are shown when shown beside the note: anchored to
     *  their text, or a list of their own. */
    private shownKind(): CommentLayout {
        return this.anchored ? 'column' : 'panel'
    }

    /** Every comment beside the note, or put away; the choice kept. */
    togglePanel(): boolean {
        // The reader's choice turned: beside the note where there is room
        // (with none, the comments open under their tags until there is).
        this.layout = this.layout !== 'float' ? 'float' : this.shownKind()
        this.keep()
        this.relayout()
        return true
    }

    /** The layout changed: placed and drawn again. */
    private relayout() {
        // The panel shown or put away re-wraps the note (its column narrows
        // or widens): the line in the middle of the frame is kept there, or
        // the note would show some other part of itself (a long note jumped
        // into an unrelated code block).
        const keep = this.readingPlace()
        const wide = this.view.dom.getBoundingClientRect().width
        const { floating, width } = this.decide()
        this.floating = floating
        this.dom.style.width = width
        this.balance(floating ? '' : width)
        this.scrolledTo = null
        this.place()
        this.update()
        this.refreshInline()
        // Only when the note did re-wrap; and a frame later only if nothing
        // (the reader) scrolled it in between.
        if (keep && Math.abs(this.view.dom.getBoundingClientRect().width - wide) >= 1) {
            this.restore(keep)
            const scroller = scrollerOf(this.view.dom)
            const at = () => (scroller ? scroller.scrollTop : window.scrollY)
            const was = at()
            requestAnimationFrame(() => {
                if (at() === was) this.restore(keep)
            })
        }
    }

    /** The note's position in the middle of the frame, and where it is on screen. */
    private readingPlace(): { pos: number; top: number } | null {
        // The middle of the frame: what is being read (the line at the top
        // kept, re-wrapping pushed the words under it out of the frame).
        const scroller = scrollerOf(this.view.dom)
        const frame = scroller ? scroller.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight)
        const note = this.view.dom.getBoundingClientRect()
        const y = Math.min(Math.max(frame.top + frame.height / 2, note.top + 4), note.bottom - 4)
        if (y <= note.top) return null
        const at = this.view.posAtCoords({ left: note.left + Math.min(40, note.width / 2), top: y })
        if (!at) return null
        const top = this.coords(at.pos, 1)?.top
        return top === undefined ? null : { pos: at.pos, top }
    }

    /** The note scrolled so that `place.pos` is where it was on screen. */
    private restore(place: { pos: number; top: number }) {
        if (this.view.isDestroyed) return
        const now = this.coords(place.pos, 1)?.top
        if (now === undefined || Math.abs(now - place.top) < 1) return
        // (Not quieting the spy: the place kept is the reader's own.)
        const scroller = scrollerOf(this.view.dom)
        if (scroller) scroller.scrollTop += now - place.top
        else window.scrollBy(0, now - place.top)
    }

    get comments(): CommentsStorage {
        return (this.editor.storage as any).comments as CommentsStorage
    }

    author(): string | null {
        return this.comments.author()
    }

    /** Who reacts (null: reactions cannot be made). */
    identity(): string | null {
        return this.comments.canReact() ? this.author() : null
    }

    active(): string | null {
        return commentsKey.getState(this.view.state)?.active ?? null
    }

    /** Scroll the note (its scroller, or the window) smoothly to `top`, and
     *  say it is moving until it stops: the cards and their controls slide
     *  with it, so a test presses one only once it stands (Firefox's smooth
     *  scroll takes about 600 ms; a press during it lands on what slid
     *  under the pointer). Nothing waits on it here. */
    private scrollSmoothly(scroller: HTMLElement | null, top: number) {
        const target: HTMLElement | Window = scroller ?? window
        const now = scroller ? scroller.scrollTop : window.scrollY
        const most = scroller ? scroller.scrollHeight - scroller.clientHeight : document.documentElement.scrollHeight - window.innerHeight
        target.scrollTo({ top, behavior: 'smooth' })
        // A scroll that moves nothing sends no `scrollend`.
        if (Math.abs(Math.max(0, Math.min(most, top)) - now) < 1) return
        // The deadline is a bound for a browser without `scrollend`, not a
        // wait: the event ends it first.
        this.scrollingUntil = Date.now() + 1500
        const done = () => (this.scrollingUntil = 0)
        ;(scroller ?? document).addEventListener('scrollend', done, { once: true })
    }

    /** Bring the text comment `id` is about into the middle of the frame. */
    reveal(id: string) {
        const state = commentsKey.getState(this.view.state)
        const range = state?.comments.find((c) => c.id === id)?.target.range
        if (!range) return
        let top: number
        try {
            top = this.view.coordsAtPos(range.from).top
        } catch {
            return
        }
        const scroller = scrollerOf(this.view.dom)
        if (scroller) {
            const box = scroller.getBoundingClientRect()
            this.scrollSmoothly(scroller, scroller.scrollTop + (top - box.top) - scroller.clientHeight / 2)
        } else this.scrollSmoothly(null, window.scrollY + top - window.innerHeight / 2)
    }

    /** Take the note to the text of comment `id`: level with its bubble in
     *  a panel; in view beside a column (whose cards stand level with their
     *  text already). */
    goTo(id: string) {
        if (this.panel) this.align(id)
        else this.reveal(id)
    }

    /** Scroll the note so that the text of comment `id` starts level with
     *  the top of its bubble: what is read and what is said about it on one
     *  line. The panel beside the note scrolls with it until it sticks at
     *  the top of the frame, which the
     *  scroll allows for; what the note cannot do (its end reached, or the
     *  panel moving with it), the list does, the bubble brought to the text
     *  instead. */
    private align(id: string) {
        const card = this.cards.get(id)
        const range = commentsKey.getState(this.view.state)?.comments.find((c) => c.id === id)?.target.range
        if (!card || !range) return
        this.scrolledTo = id
        this.setCurrent(id)
        const bubble = card.dom.querySelector<HTMLElement>('.ezco-mde-comment-bubble.is-anchor') ?? card.dom
        let text: number
        try {
            text = this.view.coordsAtPos(range.from, 1).top
        } catch {
            return
        }
        const scroller = scrollerOf(this.view.dom)
        const frameTop = scroller ? scroller.getBoundingClientRect().top : 0
        const now = scroller ? scroller.scrollTop : window.scrollY
        const most = scroller ? scroller.scrollHeight - scroller.clientHeight : document.documentElement.scrollHeight - window.innerHeight
        const panelTop = this.dom.getBoundingClientRect().top
        const columnTop = this.dom.parentElement?.getBoundingClientRect().top ?? panelTop
        const inPanel = bubble.getBoundingClientRect().top - panelTop
        // Where the panel's top is once the note is scrolled to `s`: where
        // its column puts it, or stuck at the frame's top.
        const panelAt = (s: number) => Math.max(frameTop, columnTop + now - s)
        const to = Math.max(0, Math.min(most, text + now - frameTop - inPanel))
        this.quietUntil = Date.now() + QUIET
        if (to !== now) {
            this.scrollSmoothly(scroller, to)
        }
        const left = text + now - to - (panelAt(to) + inPanel)
        if (Math.abs(left) > 1) this.list.scrollTo({ top: Math.max(0, this.list.scrollTop - left), behavior: 'smooth' })
    }

    /** As the note scrolls, beside the note: every card whose text is in
     *  the frame is drawn at full strength (`is-in-view`), the others quiet
     *  (the maintainer: "fully opaque (appear focused) when the editor
     *  scrolls to their position"), a class turned only when it changes,
     *  so nothing is drawn again. In a panel, besides, every card steps out
     *  by how near the reading line is to its text (by that alone: a click
     *  on a card takes the note to its text, and the scroll does the
     *  rest), and the comment whose text is nearest the line, among those
     *  in view, is the current one (not while the scroll is the editor's
     *  own: an alignment). Anchored to their text, the cards are still. */
    private spy() {
        this.keepPlace()
        if (this.floating || this.dom.hidden || !this.view.dom.isConnected) return
        const state = commentsKey.getState(this.view.state)
        if (!state) return
        const scroller = scrollerOf(this.view.dom)
        const frameTop = scroller ? scroller.getBoundingClientRect().top : 0
        const frameHeight = scroller ? scroller.clientHeight : window.innerHeight
        const line = frameTop + frameHeight * READING
        const reach = Math.max(1, frameHeight * REACH)
        let best: { id: string; away: number } | null = null
        for (const c of state.comments) {
            const card = this.cards.get(c.id)
            const range = c.target.whole ? null : c.target.range
            if (!card || card.dom.hidden || this.inlined.has(c.id)) continue
            let near = 0
            // A comment on the whole note (or one whose words are gone) is
            // about all of it: always in view.
            let inView = !range
            if (range) {
                let top: number
                let bottom: number
                try {
                    top = this.view.coordsAtPos(range.from, 1).top
                    bottom = this.view.coordsAtPos(range.to, -1).bottom
                } catch {
                    continue
                }
                const away = Math.abs(top - line)
                near = Math.max(0, 1 - away / reach)
                inView = bottom > frameTop && top < frameTop + frameHeight
                if (inView && (!best || away < best.away)) best = { id: c.id, away }
            }
            card.dom.classList.toggle('is-in-view', inView)
            if (this.panel) card.setNear(near)
        }
        // The comment looked at stays the current one until the note is
        // scrolled: at the note's top another may be nearer the reading line.
        const active = commentsKey.getState(this.view.state)?.active
        const held = !!active && this.lookedAt === active
        if (this.panel && best && !held && Date.now() >= this.quietUntil) this.setCurrent(best.id)
    }

    /** Mark comment `id` the current one, and keep its card in view in a panel. */
    private setCurrent(id: string | null) {
        if (id === this.current) return
        this.current = id
        for (const [cid, card] of this.cards) card.dom.classList.toggle('is-current', cid === id)
        const card = id ? this.cards.get(id) : null
        if (card && this.panel) this.keepInView(card.dom)
    }

    /** The card being looked at (or written), when it is newly shown or has
     *  grown, brought into the frame: the note scrolled down by what the
     *  frame cannot show of the card, its end extended first when the note
     *  cannot scroll that far (a card under the last lines). The card stays
     *  under its text. */
    private keepFloatingInView(cards: { id: string; dom: HTMLElement; height: number }[], scroller: HTMLElement | null) {
        const frame = scroller ? scroller.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight)
        for (const card of cards) {
            const was = this.heights.get(card.id)
            this.heights.set(card.id, card.height)
            if (was !== undefined && card.height <= was) continue
            const bottom = card.dom.getBoundingClientRect().bottom + GAP
            const over = bottom - frame.bottom
            if (over <= 0) continue
            const now = scroller ? scroller.scrollTop : window.scrollY
            // The note's end must reach the card's bottom for the scroll to:
            // what it falls short by is added to it. (Not the scroll range:
            // the card, floating past the end, is in that range already.)
            const host = this.view.dom.parentElement
            const end = host ? host.getBoundingClientRect().bottom : frame.bottom
            if (bottom > end) this.grow(bottom - end)
            this.quietUntil = Date.now() + QUIET
            this.scrollSmoothly(scroller, now + over)
        }
    }

    /** `el` (a composer in a card under its text) brought into the frame:
     *  the note scrolled down by what the frame cannot show of it, its end
     *  grown first where the note cannot scroll so far, a layout forced
     *  before the scroll (CLAUDE.md). Over the note only: a panel's
     *  list keeps its own. */
    bringIntoFrame(el: HTMLElement) {
        // In a panel (a list scrolling on its own), the list scrolls to it,
        // within the note's frame.
        if (this.panel) {
            const list = this.list.getBoundingClientRect()
            const scroller = scrollerOf(this.view.dom)
            const frameBottom = Math.min(list.bottom, scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight)
            const over = el.getBoundingClientRect().bottom + GAP - frameBottom
            if (over > 0) this.list.scrollTop += over
            return
        }
        // Floating, or anchored beside the note (its cards scroll with the
        // note): the note scrolls, its end grown where it cannot go so far.
        const scroller = scrollerOf(this.view.dom)
        const frame = scroller ? scroller.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight)
        const bottom = el.getBoundingClientRect().bottom + GAP
        const over = bottom - frame.bottom
        if (over <= 0) return
        const host = this.view.dom.parentElement
        const end = host ? host.getBoundingClientRect().bottom : frame.bottom
        if (bottom > end) this.grow(bottom - end)
        else if (host) void host.offsetHeight
        this.quietUntil = Date.now() + QUIET
        // At once, not smoothly: in Chromium the composer's own caret
        // scrolling (typing starts at once) cut a smooth scroll short.
        const now = scroller ? scroller.scrollTop : window.scrollY
        if (scroller) scroller.scrollTo({ top: now + over })
        else window.scrollTo({ top: now + over })
    }

    /** Room under the note's last lines, by `px` more; laid out at once,
     *  so a scroll asked for next can reach it (a smooth scroll is held to
     *  the range as it was when asked for). */
    private grow(px: number) {
        const host = this.view.dom.parentElement
        if (!host) return
        this.grown += px
        host.style.paddingBottom = `${Math.ceil(this.grown)}px`
        void host.offsetHeight
    }

    /** The note's end as it was: nothing floats over it any more. */
    private ungrow() {
        this.heights.clear()
        if (!this.grown) return
        this.grown = 0
        const host = this.view.dom.parentElement
        if (host) host.style.paddingBottom = ''
    }

    /** `dom` in view in the panel's list: the list scrolled, never the note
     *  (`scrollIntoView` would scroll the note too, and undo an alignment
     *  under way). */
    private keepInView(dom: HTMLElement) {
        const list = this.list.getBoundingClientRect()
        const box = dom.getBoundingClientRect()
        if (box.top < list.top) this.list.scrollTo({ top: this.list.scrollTop + (box.top - list.top) - GAP, behavior: 'smooth' })
        else if (box.bottom > list.bottom) this.list.scrollTo({ top: this.list.scrollTop + (box.bottom - list.bottom) + GAP, behavior: 'smooth' })
    }

    /** Hear the note's scroll (its scroller may be mounted after the margin). */
    private listen() {
        const target: EventTarget = scrollerOf(this.view.dom) ?? window
        if (target === this.scrollTarget) return
        this.scrollTarget?.removeEventListener('scroll', this.spying.schedule)
        this.scrollTarget?.removeEventListener('scroll', this.schedule)
        this.scrollTarget = target
        target.addEventListener('scroll', this.spying.schedule, { passive: true })
        // A pass too (the cards placed again, once a frame at most): a
        // keyboard scroll (Ctrl+End) through a note whose blocks change
        // size as they come into view left the cards where they were.
        target.addEventListener('scroll', this.schedule, { passive: true })
    }

    /** Done looking: the card closed (`id`, over the note), or every one;
     *  the caret back in the note when none is left. */
    close(id?: string) {
        void this.leave(id ? [id] : this.comments.open()).then(() => {
            if (id) this.editor.commands.toggleComments([id])
            else this.editor.commands.focusComment(null)
            if (!this.comments.open().length) this.editor.commands.focus()
        })
    }

    /** The open note's path (drafts are kept per note). */
    notePath(): string | null {
        return persistenceOf(this.editor)?.options.filepath ?? null
    }


    /** What a comment is written and shown with; the host's list, made once. */
    composerExtensions(): AnyExtension[] | undefined {
        if (!this.options.composer) return undefined
        return (this.extensions ??= this.options.composer())
    }

    // ── The cards ────────────────────────────────────────────────────────

    update() {
        const state = commentsKey.getState(this.view.state)
        if (!state) return
        // The composer for a new comment: over the note, by its text,
        // whatever the layout.
        const author = this.author()
        if (state.draft && author) {
            if (!this.draft) {
                this.draft = new NewComment(this, author)
                this.over.append(this.draft.dom)
                this.observer?.observe(this.draft.dom)
            }
        } else if (this.draft) {
            this.observer?.unobserve(this.draft.dom)
            this.draft.destroy()
            this.draft = null
            this.heights.delete('new')
        }
        this.over.hidden = !this.draft
        const visible = this.floating
            ? state.comments.filter((c) => state.open.includes(c.id))
            : state.comments.filter((c) => !c.resolved || this.showResolved || c.id === state.active)
        this.dom.hidden = this.floating ? !state.open.length : !state.comments.length
        if ((!this.floating || this.dom.hidden) && !this.draft) this.ungrow()
        this.dom.classList.toggle('is-floating', this.floating)
        this.dom.classList.toggle('is-panel', this.panel)
        // A thread looked at: the others recede with the note (the spotlight).
        this.dom.classList.toggle('has-active', !!state.active)

        const seen = new Set<string>()
        const inline = this.inlineNow()
        let outside = 0
        for (const info of visible) {
            let card = this.cards.get(info.id)
            if (!card) {
                card = new Card(this, info.id)
                this.cards.set(info.id, card)
                this.observer?.observe(card.dom)
            }
            // Within the note, in its box (comment-inline.ts), or in the margin.
            const within = inline && !!info.target.range && !info.target.whole
            const host = within ? this.box(info.id) : this.list
            if (card.dom.parentElement !== host) {
                host.append(card.dom)
                if (within) this.enter(host, card.dom)
            }
            if (within) this.inlined.add(info.id)
            else {
                this.inlined.delete(info.id)
                outside++
            }
            card.update(info, state.active === info.id)
            seen.add(info.id)
        }
        // Within the note, nothing floats: the margin is out of the way.
        if (this.floating && !this.dom.hidden && !outside) {
            this.dom.hidden = true
            if (!this.draft) this.ungrow()
        }
        // The comment looked at is the current one.
        if (state.active !== this.lastActive) {
            this.lastActive = state.active
            if (state.active) this.setCurrent(state.active)
        }
        for (const [id, card] of this.cards) {
            if (seen.has(id)) continue
            this.observer?.unobserve(card.dom)
            card.destroy()
            this.cards.delete(id)
            this.inlined.delete(id)
        }
        this.placeBeside()
        this.schedule()
    }

    /** The cards laid out in the next frame, once, however often asked. */
    readonly schedule = this.pass.schedule

    /** Where each card goes. The composer for a new comment: over the
     *  note, under the end of its text, in every layout. Over the note: a
     *  card under its text, never past the note's frame. Beside the note:
     *  level with its text, none overlapping, the one looked at exactly at
     *  its text. In a panel: in the note's order. Every card fits the frame. */
    /** Where the reader was, beside the panel: the place in the middle of
     *  the frame and the note's width then. A layout pass that finds the
     *  note re-wrapped (a window resized, the panel narrowed or widened)
     *  puts that place back. */
    private kept: { place: { pos: number; top: number }; width: number } | null = null

    private layout_() {
        if (!this.view.dom.isConnected) return
        const kept = this.kept
        this.layoutPass()
        const width = this.view.dom.getBoundingClientRect().width
        // Kept while the panel is asked for, shown or (no room) not.
        if (this.layout === 'float') {
            this.kept = null
            return
        }
        if (kept && Math.abs(width - kept.width) >= 1) this.restore(kept.place)
        const place = this.readingPlace()
        this.kept = place ? { place, width } : null
    }

    /** The reading place taken again as the reader scrolls (not while the
     *  note has re-wrapped and a pass has yet to put it back). */
    private keepPlace() {
        if (this.layout === 'float' || !this.kept) return
        const width = this.view.dom.getBoundingClientRect().width
        if (Math.abs(width - this.kept.width) >= 1) return
        const place = this.readingPlace()
        if (place) this.kept = { place, width }
    }

    private layoutPass() {
        this.placeBeside()
        this.listen()
        if (this.draft) this.placeDraft(commentsKey.getState(this.view.state)?.draft?.ranges[0] ?? null)
        // A column or panel beside the note takes what is past the note's
        // column, down to SIDE_MIN, then narrows the note (`decide`); with
        // no room at all, it is not shown. Decided before anything else,
        // hidden or not: asked for and floating for want of room, the
        // margin is hidden with nothing open, and the panel must come
        // back when the window widens.
        if (this.layout !== 'float') {
            const { floating, width } = this.decide()
            this.dom.style.width = width
            this.balance(floating ? '' : width)
            if (floating !== this.floating) {
                this.floating = floating
                this.place()
                this.update()
                this.refreshInline()
                return
            }
        }
        if (this.dom.hidden) return
        const state = commentsKey.getState(this.view.state)
        if (!state) return
        const scroller = scrollerOf(this.list)
        const frameHeight = scroller ? scroller.clientHeight : window.innerHeight
        // Capped to the frame before anything is measured, so a card is
        // placed at its real height.
        for (const [id, card] of this.cards) {
            if (this.inlined.has(id)) {
                card.dom.style.maxHeight = ''
                card.dom.classList.remove('is-capped')
                continue
            }
            this.cap(card.dom, this.panel ? null : frameHeight)
        }
        const box = this.list.getBoundingClientRect()
        const origin = box.top
        type Placed = { id: string; dom: HTMLElement; range: { from: number; to: number } | null; height: number; top: number; fixed: boolean }
        const placed: Placed[] = []
        for (const info of state.comments) {
            const card = this.cards.get(info.id)
            if (!card || card.dom.hidden || this.inlined.has(info.id)) continue
            placed.push({ id: info.id, dom: card.dom, range: info.target.whole ? null : info.target.range, height: card.dom.offsetHeight, top: 0, fixed: info.id === state.active && !state.draft })
        }

        if (this.panel) {
            // In the note's order, the list scrolling on its own, the one
            // looked at brought into view.
            this.dom.style.setProperty('--ezco-mde-comment-frame', `${Math.round(frameHeight)}px`)
            const at = (p: Placed) => (p.range ? this.coords(p.range.from, 1)?.top ?? 0 : 0)
            placed.sort((a, b) => at(a) - at(b))
            // Moved only when the order changed: an append of a card already
            // in its place takes it out and puts it back (every key typed,
            // every pass: "nothing flashes").
            const doms = new Set(placed.map((p) => p.dom))
            const order = [...this.list.children].filter((child) => doms.has(child as HTMLElement))
            const inOrder = order.length === placed.length && placed.every((p, i) => order[i] === p.dom)
            for (const p of placed) {
                p.dom.style.top = ''
                p.dom.style.left = ''
                p.dom.style.right = ''
                if (!inOrder) this.list.append(p.dom)
            }
            if (state.active && state.active !== this.scrolledTo) {
                this.scrolledTo = state.active
                const dom = placed.find((p) => p.id === state.active)?.dom
                if (dom) this.keepInView(dom)
                this.lookedAt = state.active
                this.setCurrent(state.active)
            }
            this.spy()
            return
        }

        if (this.floating) {
            // Over the note. Each card under its text, where it stays: what
            // the frame cannot show of it is scrolled to, never the card
            // moved. Cards whose texts share a line (one mark opens them
            // all) stand one under the other.
            for (const p of placed) p.top = this.under(p.dom, p.range, box, scroller)
            placed.sort((a, b) => a.top - b.top || (a.range?.from ?? 0) - (b.range?.from ?? 0))
            let floor = -Infinity
            for (const p of placed) {
                if (p.top < floor) {
                    p.top = floor
                    p.dom.style.top = `${Math.round(p.top)}px`
                }
                floor = p.top + p.height + GAP
            }
            this.list.style.minHeight = ''
            this.keepFloatingInView(placed.filter((p) => p.fixed).map((p) => ({ id: p.id, dom: p.dom, height: p.height })), scroller)
            return
        }

        // Beside the note: level with its text; the card being looked at
        // exactly there, the others pushed out of its way.
        for (const p of placed) p.top = p.range ? (this.coords(p.range.from, 1)?.top ?? origin) - origin : 0
        placed.sort((a, b) => a.top - b.top || Number(b.fixed) - Number(a.fixed))
        const want = placed.map((p) => p.top)
        const pin = placed.findIndex((p) => p.fixed)
        if (pin < 0) {
            let y = 0
            for (const [i, p] of placed.entries()) y = (p.top = Math.max(want[i], y)) + p.height + GAP
        } else {
            placed[pin].top = Math.max(0, want[pin])
            let limit = placed[pin].top - GAP
            for (let i = pin - 1; i >= 0; i--) limit = (placed[i].top = Math.min(want[i], limit - placed[i].height)) - GAP
            const overflow = Math.min(0, ...placed.slice(0, pin + 1).map((p) => p.top))
            if (overflow < 0) for (let i = 0; i <= pin; i++) placed[i].top -= overflow
            let y = placed[pin].top + placed[pin].height + GAP
            for (let i = pin + 1; i < placed.length; i++) y = (placed[i].top = Math.max(want[i], y)) + placed[i].height + GAP
        }
        // Placed with `top`, not a transform: text on a transformed layer
        // renders soft in some engines.
        let bottom = 0
        for (const p of placed) {
            p.dom.style.top = `${Math.round(p.top)}px`
            p.dom.style.left = ''
            p.dom.style.right = ''
            bottom = Math.max(bottom, p.top + p.height)
        }
        this.list.style.minHeight = `${Math.ceil(bottom)}px`
        this.spy()
    }

    private coords(pos: number, side: -1 | 1) {
        try {
            return this.view.coordsAtPos(Math.min(pos, this.view.state.doc.content.size), side)
        } catch {
            return null
        }
    }

    /** No card taller than the frame, less a line of the text it is under
     *  (which stays in view over it): what is more scrolls inside it. (In a
     *  panel, `frameHeight` null, the list is what scrolls.) */
    private cap(dom: HTMLElement, frameHeight: number | null) {
        dom.style.maxHeight = frameHeight === null ? '' : `${Math.round(Math.max(160, frameHeight - 2 * GAP - 32))}px`
        const inside = dom.firstElementChild as HTMLElement | null
        dom.classList.toggle('is-capped', frameHeight !== null && !!inside && inside.scrollHeight > inside.clientHeight + 1)
    }

    /** `dom`, in a layer over the note whose box is `box`, under the end of
     *  its text (a card on the whole note at the top of the frame), left by
     *  the text's end but on the note. Its top in the layer. */
    private under(dom: HTMLElement, range: { from: number; to: number } | null, box: DOMRect, scroller: HTMLElement | null): number {
        const end = range ? this.coords(range.to, -1) : null
        const frameTop = (scroller ? scroller.getBoundingClientRect().top : 0) - box.top
        const top = end ? end.bottom - box.top + GAP : Math.max(0, frameTop + GAP)
        dom.style.top = `${Math.round(top)}px`
        if (end) {
            // From the range's end (its tag), or, where the card would run
            // past the text's right edge, flush with that edge.
            const width = dom.offsetWidth
            dom.style.left = `${Math.round(Math.max(0, Math.min(end.left - box.left, box.width - width)))}px`
            dom.style.right = 'auto'
        } else {
            dom.style.left = ''
            dom.style.right = ''
        }
        return top
    }

    /** The composer for a new comment: over the note, under the end of the
     *  text it is about, brought into the frame as a floating card is. */
    private placeDraft(range: { from: number; to: number } | null) {
        const dom = this.draft!.dom
        const scroller = scrollerOf(this.view.dom)
        this.cap(dom, scroller ? scroller.clientHeight : window.innerHeight)
        this.under(dom, range, this.over.getBoundingClientRect(), scroller)
        this.keepFloatingInView([{ id: 'new', dom, height: dom.offsetHeight }], scroller)
    }

    destroy() {
        this.pass.cancel()
        this.spying.cancel()
        this.unsubscribe?.()
        clearInterval(this.clock)
        this.ungrow()
        this.scrollTarget?.removeEventListener('scroll', this.spying.schedule)
        this.scrollTarget?.removeEventListener('scroll', this.schedule)
        this.observer?.disconnect()
        for (const card of this.cards.values()) card.destroy()
        this.cards.clear()
        this.draft?.destroy()
        this.storage.togglePanel = () => false
        this.storage.floating = () => true
        this.storage.inline = () => false
        this.storage.beside = () => false
        this.storage.rowStyle = () => ''
        this.rows.clear()
        this.storage.closeAll = () => false
        this.storage.leaveInline = async () => {}
        this.storage.focusDraft = () => false
        this.boxes.clear()
        this.inlined.clear()
        this.dom.remove()
        this.over.remove()
        this.column?.remove()
    }
}

export const CommentMargin = Extension.create<CommentMarginOptions, CommentMarginStorage>({
    name: 'commentMargin',

    addOptions() {
        return { mount: undefined, layout: 'float', composer: undefined }
    },

    addStorage() {
        return { togglePanel: () => false, floating: () => true, inline: () => false, beside: () => false, rowStyle: () => '', inlineBox: () => document.createElement('div'), focusDraft: () => false, closeAll: () => false, leaveInline: async () => {} }
    },

    addCommands() {
        return {
            toggleCommentsPanel: () => () => this.storage.togglePanel(),
        }
    },

    addKeyboardShortcuts() {
        return { 'Mod-Shift-m': () => this.editor.commands.toggleCommentsPanel() }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const options = this.options
        const storage = this.storage
        return [
            new Plugin({
                key: new PluginKey('commentMargin'),
                view: (view) => {
                    const margin = new Margin(editor, view, options, storage)
                    return {
                        update: (_view, previous) => {
                            if (commentsKey.getState(view.state) !== commentsKey.getState(previous)) margin.update()
                            else if (!view.state.doc.eq(previous.doc)) margin.patchQuotes()
                        },
                        destroy: () => margin.destroy(),
                    }
                },
            }),
        ]
    },
})
