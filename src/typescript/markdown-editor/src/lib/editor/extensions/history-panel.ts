// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The history panel: the note's timeline beside it
// ==============================================================================
//
// On request (⌥⌘Y, `keys.history`, or the palette's "Show history"), the
// note's history (history.ts: its saved versions and, live, its changes)
// stands in a panel beside the note, in the comments panel's place and
// idiom: a list of quiet bubbles in the chrome's type, newest first, each
// one person's stretch of work: their disc and name, when, and what it did
// in words. Nothing shows until asked, and the panel has no head.
//
// Keyboard first. Opening it puts the focus on the newest entry; ↑/↓ move
// through the entries, Enter shows one: the note is replaced, in its own
// column, by a read-only copy of the note as it was before the entry, with
// what the entry took out struck and what it put in drawn as suggestions
// are (history-diff.ts), and the entry's acts under it: "Restore this
// version" (the text after the entry, written as a new edit: a version, or
// a live change by this key) and "Undo this change" (that entry alone,
// rebased over what came after: history.ts's `undoParts`). Escape puts the
// entry away (the note is back, as it was); Escape again closes the panel
// and gives the focus back to the note. A click on an entry shows it too.
//
// The history panel and the comments panel share the side of the note, one
// at a time: opening one puts the other away. (Tabs in one "social" panel
// were weighed: m4-comments.md costs that panel at days, and the comments
// panel is being restyled in parallel; one at a time keeps both simple and
// the rebase easy.)
//
// A share is respected by construction: a joiner's versions are the
// share's log, which holds only what the share covers, and a live session
// is the note's own. Restoring and undoing are offered only to an editor
// that may change the note (`mayNotRewind`): a read link's holder or a
// commenter sees the history, and the acts are not there.

import { Extension, type AnyExtension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { DecorationSet, type EditorView } from '@tiptap/pm/view'
import { createDocument, Editor as TiptapEditor } from '@tiptap/core'
import { el } from '../ui/dom'
import { scrollerOf, sizeObserver } from '../ui/layout'
import { keyFor, keysPlugin, matchesKey } from '../keys'
import { persistenceOf } from './filesystem'
import { openDocuments } from './edits'
import { when } from './comment-render'
import { diffDocs, historyDecorations } from './history-diff'
import { loadHistory, markdownBlocks, markdownShape, mayNotRewind, noteWithFiles, setNoteDoc, setNoteText, undoParts, withFileBodies, withoutFileBodies, wordCounts, wordDiff, type HistoryEntry } from './history'
import { LiveMode } from '../live/sync-plugin'

export interface HistoryPanelOptions {
    /** The extensions the read-only copy of the note is made with (the
     *  note's own syntax, without its chrome: `createEditor`'s). */
    preview?: () => AnyExtension[]
    /** A version log to read the history from where the editor's loads and
     *  saves do not go through one (`versions` takes precedence). */
    versions?: unknown
    /** The host's default for `history.gap` (minutes): one person's saves
     *  or changes closer than this are one entry. */
    gap?: number
}

/** What a test reads (testing.ts's `history`). */
export interface HistoryState {
    open: boolean
    loading: boolean
    entries: { id: string; name: string; source: string; from: number; to: number; count: number; added: number; removed: number; excerpt: string; restores: string | null }[]
    /** The entry with the focus or last moved to. */
    selected: string | null
    /** The entry drawn in place of the note. */
    shown: string | null
    /** The drawn parts of the entry shown: struck, put in, in code. */
    drawn: { struck: number; inserted: number; code: number } | null
    /** Why this editor may not restore or undo (null: it may). */
    refusal: string | null
    /** The last thing the panel said (after a restore or an undo). */
    message: string | null
    /** Restores and undos written since the editor was made. */
    writes: number
    busy: boolean
}

export interface HistoryPanelStorage {
    log: unknown
    gap: number | null
    toggle: () => boolean
    open: () => boolean
    close: () => boolean
    isOpen: () => boolean
    destroy: () => void
    state: () => HistoryState
}

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        historyPanel: {
            /** Show the note's history beside it, or put it away. */
            toggleHistoryPanel: () => ReturnType
        }
    }
}

/** The panel's width beside the note, as the comments panel's
 *  (comment-margin.ts): this wide, narrower when the note would be
 *  squeezed, never narrower than the least. */
const SIDE_WIDTH = 360
const SIDE_MIN = 240
const SIDE_NARROW = 188
const NOTE_MIN = 400
const NOTE_NARROW = 260

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`

/** When, as a row says it: the time alone today (with seconds: a live
 *  session's entries are seconds apart), the day and time before. */
function at(ms: number): string {
    const date = new Date(ms)
    const today = new Date()
    if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    return when(date.toISOString())
}

/** Whose change, as a sentence says it. */
const whose = (entry: HistoryEntry, capital = false) => (entry.name === 'You' ? (capital ? 'Your' : 'your') : `${entry.name}’s`)

/** An author's disc: the name's first two letters in their tint (the
 *  comments' and live mode's hash, so a person has one colour). */
function disc(entry: HistoryEntry): HTMLElement {
    const key = entry.author ?? entry.name
    let h = 0
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
    const dot = el('span', 'ezco-mde-history-avatar', entry.name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?')
    dot.dataset.authorHue = String(h % 6)
    dot.setAttribute('aria-hidden', 'true')
    return dot
}

/** What an entry did, in words. */
function said(entry: HistoryEntry, counts: { added: number; removed: number }, all: HistoryEntry[]): string {
    if (entry.restores) {
        const earlier = all.find((other) => other.id === entry.restores)
        if (earlier) return `Restored the text after ${whose(earlier)} change of ${at(earlier.to)}`
    }
    if (!entry.before) return 'Created the note'
    if (!entry.after) return 'Emptied the note'
    const parts: string[] = []
    if (counts.added) parts.push(`added ${plural(counts.added, 'word')}`)
    if (counts.removed) parts.push(`took out ${plural(counts.removed, 'word')}`)
    const words = parts.join(', ') || 'changed the spacing'
    return words[0].toUpperCase() + words.slice(1)
}

class HistoryView {
    readonly column: HTMLElement
    readonly dom: HTMLElement
    private readonly list: HTMLElement
    private readonly said: HTMLElement
    private entries: HistoryEntry[] = []
    private readonly counts = new Map<string, { added: number; removed: number; excerpt: string; before: string; after: string }>()
    private readonly rows = new Map<string, HTMLElement>()
    private opened = false
    private loading = 0
    private selected: string | null = null
    private shown: { id: string; editor: TiptapEditor | null; dom: HTMLElement; drawn: { struck: number; inserted: number; code: number } } | null = null
    private message: string | null = null
    private writes = 0
    private working = 0
    private readonly observer: ResizeObserver | null
    private unsubscribe: (() => void) | null = null
    private refreshTimer: ReturnType<typeof setTimeout> | null = null
    private offSaves: (() => void) | null = null
    /** Saves being recorded as versions (`recordSaves`). */
    private recording = 0
    /** The comments panel was shown when this one opened (and put away for it). */
    private lentByComments = false

    constructor(
        readonly editor: Editor,
        readonly view: EditorView,
        private readonly options: HistoryPanelOptions,
    ) {
        this.column = el('div', 'ezco-mde-history')
        this.column.hidden = true
        this.dom = el('section', 'ezco-mde-history-panel')
        this.dom.setAttribute('aria-label', 'History')
        this.list = el('div', 'ezco-mde-history-list')
        this.list.setAttribute('role', 'listbox')
        this.list.setAttribute('aria-label', 'History of the note')
        // What the panel last did (a restore, an undo), over the list.
        this.said = el('div', 'ezco-mde-history-said')
        this.said.setAttribute('role', 'status')
        this.said.hidden = true
        this.dom.append(this.said, this.list)
        this.column.append(this.dom)
        this.dom.addEventListener('keydown', (event) => this.onKey(event))
        this.observer = sizeObserver(() => this.layout())
        view.dom.ownerDocument.addEventListener('keydown', this.readOnlyKeys)
        this.recordSaves()
    }

    /**
     * A host that gives a log for the history alone (`history: { versions }`,
     * its saves not going through it) has each save recorded as a version
     * here, as the save lands: the log takes a file's change as a version
     * only when it next looks (`head`), so without this every save between
     * two looks would be one version.
     */
    private recordSaves() {
        const persistence = persistenceOf(this.editor) as unknown as { options: { versions?: unknown; filepath?: string }; subscribe?: (listener: (event: { type: string; path?: string }) => void) => () => void } | undefined
        const log = this.options.versions as { head?: (path: string) => Promise<unknown>; keeps?: (path: string) => boolean } | undefined
        if (!persistence?.subscribe || !log?.head) return
        this.offSaves = persistence.subscribe((event) => {
            const path = event.path ?? persistence.options.filepath
            if ((event.type !== 'save' && event.type !== 'load') || !path || persistence.options.versions || (log.keeps && !log.keeps(path))) return
            this.recording++
            void log.head!(path).catch(() => {}).finally(() => this.recording--)
        })
    }

    /** A note this replica may not edit (a reader's) is not focusable: its
     *  keys reach the document, not the view (comments.ts takes its key the
     *  same way). The history key taken there while the selection is in
     *  the note. */
    private readonly readOnlyKeys = (event: KeyboardEvent) => {
        if (this.view.editable || event.defaultPrevented) return
        const doc = this.view.dom.ownerDocument
        const selection = doc.getSelection()
        if (!selection?.anchorNode || !this.view.dom.contains(selection.anchorNode)) return
        const active = doc.activeElement
        if (active && active !== doc.body && !this.view.dom.contains(active)) return
        if (matchesKey(keyFor(this.editor, 'keys.history'), event) && this.toggle()) event.preventDefault()
    }

    /** The comments panel shown (⌘⇧M, the palette, a card's menu) while
     *  this one is open: this one goes first, so the comments have the side
     *  (their own room is measured with this panel gone). Its toggle is
     *  wrapped where the comments keep it, once per margin. */
    private yieldToComments() {
        const margin = (this.editor.storage as unknown as { commentMargin?: { togglePanel?: (() => boolean) & { historyYields?: true }; floating?: () => boolean } }).commentMargin
        if (!margin?.togglePanel || margin.togglePanel.historyYields) return
        const toggle = margin.togglePanel
        const wrapped = Object.assign(() => {
            if (this.opened && margin.floating?.()) {
                // The comments asked for: this panel goes, nothing to put back.
                this.lentByComments = false
                this.close(false)
            }
            return toggle()
        }, { historyYields: true as const })
        margin.togglePanel = wrapped
    }

    // --------------------------------------------------------------------------
    // Shown and put away
    // --------------------------------------------------------------------------

    isOpen(): boolean {
        return this.opened
    }

    toggle(): boolean {
        return this.opened ? this.close() : this.open()
    }

    open(): boolean {
        if (!persistenceOf(this.editor)?.options.filepath) return false
        // One panel beside the note at a time: the comments panel goes.
        const margin = (this.editor.storage as unknown as { commentMargin?: { floating?: () => boolean } }).commentMargin
        // (Put back when this one closes: the reader's choice of the
        // comments panel is theirs, and this panel only borrowed the side.)
        this.lentByComments = false
        if (margin?.floating && !margin.floating()) {
            this.editor.commands.toggleCommentsPanel?.()
            this.lentByComments = true
        }
        this.yieldToComments()
        this.opened = true
        const content = this.view.dom.closest('.ezco-mde-content')
        if (content && !this.column.isConnected) content.append(this.column)
        else if (!this.column.isConnected) this.view.dom.after(this.column)
        this.column.hidden = false
        this.observer?.observe(this.view.dom)
        if (this.column.parentElement) this.observer?.observe(this.column.parentElement)
        this.layout()
        this.listen()
        void this.refresh().then(() => this.focusRow(this.selected ?? this.entries[0]?.id ?? null))
        return true
    }

    close(focusNote = true): boolean {
        if (!this.opened) return false
        this.hideEntry()
        this.opened = false
        this.column.hidden = true
        this.observer?.disconnect()
        this.unsubscribe?.()
        this.unsubscribe = null
        if (this.refreshTimer) clearTimeout(this.refreshTimer)
        this.refreshTimer = null
        this.message = null
        this.sayMessage()
        if (this.lentByComments) {
            this.lentByComments = false
            const margin = (this.editor.storage as unknown as { commentMargin?: { floating?: () => boolean } }).commentMargin
            if (margin?.floating?.()) this.editor.commands.toggleCommentsPanel?.()
        }
        if (focusNote) this.editor.commands.focus()
        return true
    }

    /** The panel's width, the comments panel's rule: beside the note at its
     *  measure where there is room, the note narrowing where there is little. */
    private layout() {
        if (!this.opened) return
        // The comments panel shown since (⌘⇧M): it takes the side.
        const margin = (this.editor.storage as unknown as { commentMargin?: { floating?: () => boolean } }).commentMargin
        if (margin?.floating && !margin.floating()) {
            this.close()
            return
        }
        const host = this.view.dom.parentElement
        const row = host?.parentElement
        let room = host?.clientWidth ?? 0
        if (row?.classList.contains('ezco-mde-content')) {
            let taken = 0
            for (const child of row.children) if (child !== host && child !== this.column) taken += (child as HTMLElement).offsetWidth
            room = row.clientWidth - taken
        }
        const measure = parseFloat(getComputedStyle(host ?? this.view.dom).maxWidth)
        const noteMin = Number.isFinite(measure) ? Math.max(NOTE_MIN, measure) : NOTE_MIN
        const width = room - SIDE_MIN >= noteMin
            ? Math.min(SIDE_WIDTH, room - noteMin)
            : room - SIDE_MIN >= NOTE_MIN
                ? SIDE_MIN
                : room - SIDE_NARROW >= NOTE_NARROW ? Math.min(SIDE_MIN, room - NOTE_NARROW) : SIDE_NARROW
        const px = `${Math.round(width)}px`
        if (this.column.style.width !== px) this.column.style.width = px
        // The list scrolls within the frame the note scrolls in.
        const scroller = scrollerOf(this.view.dom)
        const frame = `${Math.round(scroller ? scroller.clientHeight : window.innerHeight)}px`
        if (this.dom.style.maxHeight !== frame) this.dom.style.maxHeight = frame
    }

    /** Read again as the note's history grows: a version recorded (the log
     *  tells), or, live, a change made (an edit, a moment later). */
    private listen() {
        if (this.unsubscribe) return
        const offs: (() => void)[] = []
        const log = (persistenceOf(this.editor)?.options.versions ?? this.options.versions) as { subscribe?: (listener: (path: string) => void) => () => void } | undefined
        if (log?.subscribe) offs.push(log.subscribe((path) => {
            if (path === persistenceOf(this.editor)?.options.filepath) this.later()
        }))
        // Live, a change is made a moment after an edit (and a peer's comes
        // as one): read again then. Not live, the log says when a version
        // lands (a save), and an edit alone changes no history.
        const onUpdate = ({ transaction }: { transaction: { docChanged: boolean } }) => {
            const live = (this.editor.storage as unknown as { liveSession?: { live?: boolean; session?: unknown } }).liveSession
            if (transaction.docChanged && live?.live && live.session) this.later()
        }
        this.editor.on('update', onUpdate)
        offs.push(() => this.editor.off('update', onUpdate))
        // Another note loaded: the entry shown was the last note's.
        const onLoad = () => {
            this.hideEntry()
            this.later(0)
        }
        // A note loaded (another one): its history.
        const persistence = persistenceOf(this.editor) as unknown as { subscribe?: (listener: (event: { type: string }) => void) => () => void } | undefined
        if (persistence?.subscribe) offs.push(persistence.subscribe((event) => {
            if (event.type === 'load') onLoad()
        }))
        this.unsubscribe = () => offs.forEach((off) => off())
    }

    /** A read again a moment later (the edits of a pause are one read). */
    private later(ms = 600) {
        if (this.refreshTimer) clearTimeout(this.refreshTimer)
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null
            void this.refresh()
        }, ms)
    }

    // --------------------------------------------------------------------------
    // The entries
    // --------------------------------------------------------------------------

    async refresh(): Promise<void> {
        if (!this.opened) return
        this.loading++
        try {
            const entries = await loadHistory(this.editor)
            if (!this.opened) return
            this.entries = entries
            // An entry's words counted once per text (it grows while its
            // writer goes on).
            for (const entry of entries) {
                const kept = this.counts.get(entry.id)
                if (!kept || kept.before !== entry.before || kept.after !== entry.after) this.counts.set(entry.id, { ...wordCounts(entry.before, entry.after), before: entry.before, after: entry.after })
            }
            this.draw()
        } catch (error) {
            console.warn('history: the history could not be read', error)
        } finally {
            this.loading--
        }
    }

    /** The rows, patched: a row kept by its entry's id, moved only when the
     *  order changed (nothing flashes as the history grows). */
    private draw() {
        const ids = new Set(this.entries.map((entry) => entry.id))
        for (const [id, row] of this.rows) {
            if (ids.has(id)) continue
            row.remove()
            this.rows.delete(id)
        }
        if (this.entries.length === 0) {
            if (!this.list.querySelector('.ezco-mde-history-empty')) this.list.append(el('div', 'ezco-mde-history-empty', 'No history yet: the note’s saved versions and live changes are listed here.'))
            return
        }
        this.list.querySelector('.ezco-mde-history-empty')?.remove()
        let previous: Element | null = null
        for (const entry of this.entries) {
            let row = this.rows.get(entry.id)
            if (!row) {
                row = this.row(entry)
                this.rows.set(entry.id, row)
            } else this.fill(row, entry)
            const next: Element | null = previous ? previous.nextElementSibling : this.list.firstElementChild
            if (next !== row) {
                if (previous) previous.after(row)
                else this.list.prepend(row)
            }
            previous = row
        }
        if (this.selected && !ids.has(this.selected)) this.selected = null
        if (this.shown && !ids.has(this.shown.id)) this.hideEntry()
    }

    private row(entry: HistoryEntry): HTMLElement {
        const row = el('div', 'ezco-mde-history-entry')
        row.dataset.entry = entry.id
        row.setAttribute('role', 'option')
        row.tabIndex = -1
        const bubble = el('div', 'ezco-mde-history-bubble')
        const head = el('div', 'ezco-mde-history-byline')
        head.append(el('span', 'ezco-mde-history-avatar'), el('span', 'ezco-mde-history-name'), el('span', 'ezco-mde-history-time'))
        bubble.append(head, el('div', 'ezco-mde-history-what'), el('div', 'ezco-mde-history-quote'))
        row.append(bubble)
        row.addEventListener('focus', () => {
            this.selected = entry.id
            this.markSelected()
        })
        row.addEventListener('click', (event) => {
            if ((event.target as HTMLElement).closest('.ezco-mde-history-acts')) return
            const id = row.dataset.entry!
            if (this.shown?.id === id) return
            this.selected = id
            row.focus({ preventScroll: true })
            void this.showEntry(id)
        })
        this.fill(row, entry)
        return row
    }

    /** A row's words, set only where they changed. */
    private fill(row: HTMLElement, entry: HistoryEntry) {
        const set = (selector: string, text: string) => {
            const part = row.querySelector(selector) as HTMLElement
            if (part.textContent !== text) part.textContent = text
        }
        const avatar = row.querySelector('.ezco-mde-history-avatar') as HTMLElement
        const fresh = disc(entry)
        if (avatar.textContent !== fresh.textContent) avatar.textContent = fresh.textContent
        if (avatar.dataset.authorHue !== fresh.dataset.authorHue) avatar.dataset.authorHue = fresh.dataset.authorHue
        set('.ezco-mde-history-name', entry.name)
        set('.ezco-mde-history-time', at(entry.to))
        const counts = this.counts.get(entry.id) ?? { added: 0, removed: 0, excerpt: '' }
        set('.ezco-mde-history-what', said(entry, counts, this.entries))
        // What it said, in short: the words put in (or taken out), quoted;
        // nothing for a whole note (its first version) or a restore.
        set('.ezco-mde-history-quote', entry.before && !entry.restores && counts.excerpt ? `“${counts.excerpt}”` : '')
        const title = `${entry.name}, ${entry.source === 'live' ? plural(entry.count, 'live change') : plural(entry.count, 'saved version')}, ${when(new Date(entry.from).toISOString())} to ${when(new Date(entry.to).toISOString())}`
        if (row.title !== title) row.title = title
        row.setAttribute('aria-label', `${entry.name}, ${when(new Date(entry.to).toISOString())}: ${said(entry, this.counts.get(entry.id) ?? { added: 0, removed: 0 }, this.entries)}`)
    }

    private markSelected() {
        for (const [id, row] of this.rows) {
            const on = id === this.selected
            if (row.classList.contains('is-selected') !== on) row.classList.toggle('is-selected', on)
            if ((row.getAttribute('aria-selected') === 'true') !== on) row.setAttribute('aria-selected', String(on))
            const shown = id === this.shown?.id
            if (row.classList.contains('is-shown') !== shown) row.classList.toggle('is-shown', shown)
        }
    }

    private focusRow(id: string | null) {
        if (!id) {
            this.list.tabIndex = -1
            this.list.focus({ preventScroll: true })
            return
        }
        const row = this.rows.get(id)
        if (!row) return
        this.selected = id
        row.focus({ preventScroll: true })
        row.scrollIntoView({ block: 'nearest' })
        this.markSelected()
    }

    private onKey(event: KeyboardEvent) {
        if (event.defaultPrevented) return
        const index = this.entries.findIndex((entry) => entry.id === this.selected)
        const inActs = !!(event.target as HTMLElement).closest('.ezco-mde-history-acts')
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (inActs && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                // From the acts, ↑ goes back to their entry.
                if (event.key === 'ArrowUp') this.focusRow(this.selected)
                else this.focusRow(this.entries[Math.min(this.entries.length - 1, index + 1)]?.id ?? null)
            } else {
                const next = event.key === 'ArrowDown' ? Math.min(this.entries.length - 1, index + 1) : Math.max(0, index - 1)
                this.focusRow(this.entries[next]?.id ?? null)
            }
            event.preventDefault()
            return
        }
        if (event.key === 'Home' || event.key === 'End') {
            this.focusRow((event.key === 'Home' ? this.entries[0] : this.entries[this.entries.length - 1])?.id ?? null)
            event.preventDefault()
            return
        }
        if (event.key === 'Enter' && !inActs && this.selected) {
            if (this.shown?.id === this.selected) {
                // Enter again: to its acts.
                ;(this.rows.get(this.selected)?.querySelector('.ezco-mde-history-acts button:not([disabled])') as HTMLElement | null)?.focus()
            } else void this.showEntry(this.selected)
            event.preventDefault()
            return
        }
        if (matchesKey(keyFor(this.editor, 'keys.history'), event)) {
            this.close()
            event.preventDefault()
            return
        }
        if (event.key === 'Escape') {
            if (this.shown) {
                const id = this.shown.id
                this.hideEntry()
                this.focusRow(id)
            } else this.close()
            event.preventDefault()
            event.stopPropagation()
        }
    }

    // --------------------------------------------------------------------------
    // An entry shown in place of the note
    // --------------------------------------------------------------------------

    /** The entry asked to be shown last (a show waits for its texts). */
    private showing: string | null = null

    private async showEntry(id: string) {
        const found = this.entries.find((e) => e.id === id)
        if (!found || !this.options.preview) return
        this.hideEntry()
        const host = this.view.dom.parentElement
        if (!host) return
        if (persistenceOf(this.editor)?.codeView) {
            this.showCode(found, host)
            return
        }
        // Both texts with the named fences' bodies as they are now (the
        // history leaves them out: their files' own): drawn as the note
        // shows them, and never as a change of the entry's.
        this.showing = id
        this.working++
        let entry: HistoryEntry
        try {
            entry = { ...found, before: await withFileBodies(this.editor, found.before), after: await withFileBodies(this.editor, found.after) }
        } finally {
            this.working--
        }
        if (this.showing !== id || !this.opened) return
        this.showing = null
        this.hideEntry()
        const dom = el('div', 'ezco-mde-history-preview')
        let decorations = DecorationSet.empty
        const draw = Extension.create({
            name: 'historyDiffDrawing',
            addProseMirrorPlugins: () => [new Plugin({ key: new PluginKey('historyDiffDrawing'), props: { decorations: () => decorations } })],
        })
        const preview = new TiptapEditor({
            element: dom,
            // Live mode without a session: a fence shows the text it holds
            // here, reading and writing no file.
            extensions: [...this.options.preview(), LiveMode, draw],
            content: entry.before,
            editable: false,
            editorProps: { attributes: { class: 'ezco-mde-body ezco-mde-history-body', 'aria-label': 'The note before this change, the change drawn in it' } },
        })
        ;(preview.storage as unknown as Record<string, unknown>).hostEditor = this.editor
        const markdown = (preview.storage as unknown as { markdown: { parser: { parse(text: string): string } } }).markdown
        const parse = (text: string) => createDocument(markdown.parser.parse(text), preview.schema, preview.options.parseOptions)
        const after = parse(entry.after)
        const doc = preview.state.doc
        const regions = diffDocs(doc, after)
        decorations = historyDecorations(doc, regions, preview.schema, `${entry.name}, ${when(new Date(entry.to).toISOString())}`)
        preview.view.dispatch(preview.state.tr.setMeta('historyDiffDrawing', true))
        const drawn = { struck: 0, inserted: 0, code: 0 }
        for (const region of regions) {
            if (region.shape === 'code') drawn.code++
            else {
                if (region.to > region.from) drawn.struck++
                if (region.content.size > 0) drawn.inserted++
            }
        }
        // What is shown, said once above it: this is not the note.
        const head = el('div', 'ezco-mde-history-preview-head', `${whose(entry, true)} change of ${at(entry.to)}, on the note as it was before · Esc returns to the note`)
        dom.prepend(head)
        dom.addEventListener('keydown', this.previewKeys)
        host.classList.add('is-history-shown')
        this.view.dom.after(dom)
        this.shown = { id, editor: preview, dom, drawn }
        this.markSelected()
        this.drawActs(entry)
        // The first change in view.
        this.followChange(dom)
    }

    /**
     * A file shown as code (the settings file, a script): its entry drawn
     * as text, in the code's face, what it took out struck and what it put
     * in tinted, by words (the note's copy would read code as Markdown).
     */
    private showCode(entry: HistoryEntry, host: HTMLElement) {
        const dom = el('div', 'ezco-mde-history-preview is-code')
        const head = el('div', 'ezco-mde-history-preview-head', `${whose(entry, true)} change of ${at(entry.to)} · Esc returns to the file`)
        const code = el('pre', 'ezco-mde-history-code')
        const drawn = { struck: 0, inserted: 0, code: 0 }
        let index = 0
        for (const part of wordDiff(entry.before, entry.after)) {
            if (!part.added && !part.removed) {
                code.append(part.value)
                continue
            }
            const span = el('span', part.added ? 'ezco-mde-suggestion-ins' : 'ezco-mde-suggestion-del', part.value)
            span.dataset.history = String(index++)
            if (part.added) drawn.inserted++
            else drawn.struck++
            code.append(span)
        }
        dom.append(head, code)
        dom.addEventListener('keydown', this.previewKeys)
        host.classList.add('is-history-shown')
        host.append(dom)
        this.shown = { id: entry.id, editor: null, dom, drawn }
        this.markSelected()
        this.drawActs(entry)
        this.followChange(dom)
    }

    /** Stops `followChange`'s following, if any. */
    private unfollow: (() => void) | null = null

    /**
     * The entry's first change in view, and kept there while the copy lays
     * out: its fences named by files fill in and grow after it is drawn (a
     * note's App.tsx fence, thousands of lines), which pushed the change
     * off screen. Scrolled again on every change of the copy's size, until
     * the reader scrolls, presses or types, or the entry is put away.
     */
    private followChange(dom: HTMLElement) {
        this.unfollow?.()
        // Where this following last left each scroller: a scroll to
        // anywhere else is someone else's (the reader's, a script's bringing
        // a row of the panel into view) and ends the following. Firefox
        // fills a named fence's file in late: re-scrolled then, the page
        // moved under a press already aimed at a row of the panel.
        const left = new Map<EventTarget, number>()
        const topOf = (target: EventTarget) => (target instanceof Element ? target.scrollTop : window.scrollY)
        const scroll = () => {
            ;(dom.querySelector('[data-history]') as HTMLElement | null)?.scrollIntoView({ block: 'center' })
            left.clear()
            for (let node: Element | null = dom.parentElement; node; node = node.parentElement) if (node.scrollHeight > node.clientHeight) left.set(node, node.scrollTop)
            left.set(window, window.scrollY)
        }
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => scroll()) : null
        observer?.observe(dom)
        const events = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const
        const onScroll = (event: Event) => {
            const target = event.target === document ? window : event.target
            if (!target || !left.has(target)) return
            if (Math.abs(topOf(target) - left.get(target)!) > 1) stop()
        }
        const stop = () => {
            observer?.disconnect()
            for (const name of events) window.removeEventListener(name, stop, true)
            window.removeEventListener('scroll', onScroll, true)
            if (this.unfollow === stop) this.unfollow = null
        }
        for (const name of events) window.addEventListener(name, stop, true)
        window.addEventListener('scroll', onScroll, true)
        this.unfollow = stop
        requestAnimationFrame(scroll)
    }

    /** Escape in the copy (a click put the focus there) puts the entry away too. */
    private readonly previewKeys = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !this.shown) return
        const id = this.shown.id
        this.hideEntry()
        this.focusRow(id)
        event.preventDefault()
        event.stopPropagation()
    }

    private hideEntry() {
        this.unfollow?.()
        if (!this.shown) return
        const { editor, dom, id } = this.shown
        this.shown = null
        editor?.destroy()
        dom.remove()
        this.view.dom.parentElement?.classList.remove('is-history-shown')
        this.rows.get(id)?.querySelector('.ezco-mde-history-acts')?.remove()
        this.markSelected()
    }

    /** Restore and Undo, under the entry shown; or why not. */
    private drawActs(entry: HistoryEntry) {
        const row = this.rows.get(entry.id)
        if (!row) return
        row.querySelector('.ezco-mde-history-acts')?.remove()
        const acts = el('div', 'ezco-mde-history-acts')
        const refusal = mayNotRewind(this.editor)
        if (refusal) {
            acts.append(el('div', 'ezco-mde-history-note', refusal))
        } else {
            const restore = el('button', 'ezco-mde-history-button', 'Restore this version')
            restore.type = 'button'
            restore.title = 'Make the note’s text what it was after this change (written as a new change: nothing is lost)'
            restore.addEventListener('click', () => void this.restore(entry))
            const undo = el('button', 'ezco-mde-history-button', 'Undo this change')
            undo.type = 'button'
            undo.title = 'Take this change alone out of the note as it is now, leaving every later change'
            undo.addEventListener('click', () => void this.undo(entry))
            // The note's first version has no "before" to go back to but
            // the empty note: undoing it alone would take out every word
            // of it still standing. Its point can be restored.
            acts.append(restore)
            if (entry.before) acts.append(undo)
        }
        if (this.message) acts.append(el('div', 'ezco-mde-history-note is-said', this.message))
        acts.addEventListener('keydown', (event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            const buttons = [...acts.querySelectorAll('button')]
            const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
            buttons[(at + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length]?.focus()
            event.preventDefault()
        })
        row.querySelector('.ezco-mde-history-bubble')!.append(acts)
    }

    /** The open file's text as the history has it: a note's without its
     *  named fences' bodies. */
    private async currentText(): Promise<string> {
        const text = await this.current()
        return persistenceOf(this.editor)?.codeView ? text : withoutFileBodies(text)
    }

    /** The open file's text now, as it would be saved (a note's Markdown,
     *  a code file's text). */
    private async current(): Promise<string> {
        const path = persistenceOf(this.editor)?.options.filepath
        const doc = path ? await openDocuments(this.editor).read(path) : null
        return doc?.text ?? (this.editor.storage as unknown as { markdown: { getMarkdown(): string } }).markdown.getMarkdown()
    }

    private async write(text: string, said: string) {
        this.working++
        try {
            // A note: its document with the named fences as they are (the
            // nodes themselves); a file shown as code: its text.
            const doc = persistenceOf(this.editor)?.codeView ? null : await noteWithFiles(this.editor, text)
            const ok = doc ? await setNoteDoc(this.editor, doc) : await setNoteText(this.editor, text)
            this.message = ok ? said : 'Not written: the note changed meanwhile, or is not open'
            if (ok) this.writes++
        } finally {
            this.working--
        }
        this.hideEntry()
        await this.refresh()
        this.focusRow(this.entries[0]?.id ?? null)
        this.sayMessage()
    }

    /** The panel's last words, under the newest entry, until the next act. */
    private sayMessage() {
        const text = this.message ?? ''
        if (this.said.textContent !== text) this.said.textContent = text
        this.said.hidden = !text
    }

    private async restore(entry: HistoryEntry) {
        if (mayNotRewind(this.editor)) return
        if ((await this.currentText()).trim() === entry.after.trim()) {
            this.message = 'Nothing to restore: the note reads so now'
            const focused = this.rows.get(entry.id)?.contains(document.activeElement)
            this.drawActs(entry)
            if (focused) this.focusRow(entry.id)
            return
        }
        // The named fences keep the bodies they have now (their files'
        // text): the history is the note's, and a restore writes no file.
        await this.write(entry.after, `Restored the text after ${whose(entry)} change of ${at(entry.to)}`)
    }

    private async undo(entry: HistoryEntry) {
        if (mayNotRewind(this.editor)) return
        const code = !!persistenceOf(this.editor)?.codeView
        const result = undoParts(entry.before, entry.after, await this.currentText(), code ? undefined : markdownBlocks(this.editor), code ? undefined : markdownShape(this.editor))
        // What was left, and why: the words a later change touched, by
        // whom when an entry after this one took them out; the words whose
        // undo alone would have changed their block's structure.
        const later = this.entries.slice(0, Math.max(0, this.entries.findIndex((other) => other.id === entry.id))).reverse()
        const quote = (text: string) => `“${text.trim().slice(0, 40)}”`
        const leftWords = result.skipped.filter((part) => (part.text + part.back).trim()).map((part) => {
            const words = part.text.trim() || part.back.trim()
            if (part.why === 'structure') return `${quote(words)}, as undoing it alone would change its block’s markup`
            const by = words ? later.find((other) => other.before.includes(words) && !other.after.includes(words)) : undefined
            return `${quote(words)}, changed since${by ? ` by ${by.name === 'You' ? 'you' : by.name}` : ''}`
        })
        if (result.applied.length === 0) {
            this.message = result.skipped.length
                ? `Not undone. Left as it is: ${leftWords.join('; ')}`
                : 'Nothing to undo: the note already reads as before this change'
            // The acts drawn again with the words under them: the focus,
            // on the act pressed, back on its entry (not lost to the page).
            const focused = this.rows.get(entry.id)?.contains(document.activeElement)
            this.drawActs(entry)
            if (focused) this.focusRow(entry.id)
            return
        }
        await this.write(result.text, result.skipped.length
            ? `Undone in part. Left as it is: ${leftWords.join('; ')}`
            : `Undone: ${whose(entry)} change of ${at(entry.to)}`)
    }

    state(): HistoryState {
        return {
            open: this.opened,
            loading: this.loading > 0 || this.refreshTimer !== null,
            entries: this.entries.map((entry) => {
                const counts = this.counts.get(entry.id)
                return { id: entry.id, name: entry.name, source: entry.source, from: entry.from, to: entry.to, count: entry.count, added: counts?.added ?? 0, removed: counts?.removed ?? 0, excerpt: counts?.excerpt ?? '', restores: entry.restores }
            }),
            selected: this.selected,
            shown: this.shown?.id ?? null,
            drawn: this.shown?.drawn ?? null,
            refusal: mayNotRewind(this.editor),
            message: this.message,
            writes: this.writes,
            busy: this.loading > 0 || this.working > 0 || this.recording > 0 || this.refreshTimer !== null,
        }
    }

    destroy() {
        this.offSaves?.()
        this.view.dom.ownerDocument.removeEventListener('keydown', this.readOnlyKeys)
        this.hideEntry()
        this.observer?.disconnect()
        this.unsubscribe?.()
        if (this.refreshTimer) clearTimeout(this.refreshTimer)
        this.column.remove()
    }
}

export const HistoryPanel = Extension.create<HistoryPanelOptions, HistoryPanelStorage>({
    name: 'historyPanel',

    addOptions() {
        return { preview: undefined, versions: undefined, gap: undefined }
    },

    addStorage() {
        const closed: HistoryState = { open: false, loading: false, entries: [], selected: null, shown: null, drawn: null, refusal: null, message: null, writes: 0, busy: false }
        return {
            log: null,
            gap: null,
            toggle: () => false,
            open: () => false,
            close: () => false,
            isOpen: () => false,
            destroy: () => {},
            state: () => closed,
        }
    },

    addCommands() {
        return {
            toggleHistoryPanel: () => () => this.storage.toggle(),
        }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const storage = this.storage
        const options = this.options
        storage.log = options.versions ?? null
        storage.gap = options.gap ?? null
        // The panel outlives the plugin views (ProseMirror rebuilds them when
        // live mode starts or ends): one per editor, made with the first view.
        let panel: HistoryView | null = null
        return [
            keysPlugin(editor, 'historyKeys', { 'keys.history': () => storage.toggle() }),
            new Plugin({
                key: new PluginKey('historyPanel'),
                view: (view) => {
                    if (!panel) {
                        panel = new HistoryView(editor, view, options)
                        const made = panel
                        storage.toggle = () => made.toggle()
                        storage.open = () => made.open()
                        storage.close = () => made.close()
                        storage.isOpen = () => made.isOpen()
                        storage.destroy = () => made.destroy()
                        storage.state = () => made.state()
                    }
                    return {}
                },
            }),
        ]
    },

    onDestroy() {
        this.storage.destroy()
    },
})
