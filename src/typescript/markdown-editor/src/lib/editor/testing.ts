// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Editor } from '@tiptap/core'
import { EditorView as CodeView } from '@codemirror/view'
import { charEdgeX, currentFileField, languageServers, peerCaretsOf, writePending, type LanguageServerState } from '@joinezco/codeblock'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView as PMView } from '@tiptap/pm/view'
import { persistenceOf } from './extensions/filesystem'
import { fenceFilesPending } from './live/fence-files'
import { liveOf } from './live/live'
import { shareOf } from './live/share'
import { settingsOf } from './settings'
import { automaticState } from './extensions/automatic'
import { loadedFrames } from './extensions/rich-embeds'
import { toolbarFieldFor } from './extensions/toolbar'
import { terminalAt, type TerminalState } from './extensions/terminal'
import { vaultProgressOf } from './extensions/vault-progress'

// ==============================================================================
// The editor's test surface: what a test waits on, read-only
// ==============================================================================
//
// The maintainer's rule (operator message m8): "Fixed sleeps seem like they
// should never be a thing. If there isn't an exposed state allowing the test
// to wait for the correct condition, the state should be exposed." A
// scenario (scenarios/, Playwright) or a vitest suite never sleeps for a
// change to reach the other side, a save to land or a caret to be drawn; it
// waits for the state that says so, read here:
//
//     editor.storage.testing.state()       // a plain, JSON-safe snapshot
//     await editor.storage.testing.whenIdle()
//
// `state()` is built from what the editor keeps already (the persistence,
// the save, the live session and its presence, the share, the link
// preview cache, the live writer of fence files): nothing is recorded for
// it, and nothing in it changes the editor. `busy` names whatever is still
// under way; `whenIdle()` resolves when nothing is: no file loading or held
// input, no code block reading its file, no save scheduled or being written, no typing waiting to become a
// live change, nothing being signed, verified or applied, no caret waiting
// to be sent, no share being joined, no preview being fetched, no fence's
// file waiting to be written.
//
// Two pages are in step when both are idle and hold the same changes
// (`live.changes`, the session's change count, applied and held, and the
// same `heads` once nothing is held): the scenarios' `settled(a, b)` in
// lib.mjs. A peer's leaving is seen in `live.people` (its key gone, or
// `away`), which the liveness window decides: a test shortens the window
// (the demo's `?timing=fast`, `LiveHostOptions`) rather than wait it out.
//
// Acting goes through real input, never through this object: it has no
// method that changes anything.

/** Why the editor is not idle: one word per thing under way. */
export type Busy = `host:${string}` | 'settings' | 'loading' | 'blocks' | 'comments' | 'held' | 'save' | 'live-typing' | 'live-work' | 'presence' | 'joining' | 'preview' | 'fence-files' | 'workspace' | 'user-css' | 'restore' | 'history'
/** A caret's box on screen. */
/** A doodle's brush (extensions/doodle.ts): an ink of the palette or ''
 *  with a picked colour, the size, the tip's name, the opacity (0-1). */
export interface DoodleBrushState {
    ink: string
    colour: string
    size: number
    tip: string
    opacity: number
}

export interface CaretRect {
    x: number
    y: number
    width: number
    height: number
}

/** Where a caret is: the note position (null: nowhere), its selection's
 *  other end (null: none), and inside a fence which one (its position, its
 *  index among the note's fences in document order, its file) and where in
 *  its code: `line` 1-based, `column` the characters before the caret on
 *  its line (`anchorLine`/`anchorColumn` the same for the other end, when
 *  it is in that fence). */
export interface CaretPlace {
    pos: number | null
    anchor: number | null
    fence: {
        pos: number
        index: number
        path: string | null
        line: number
        column: number
        anchorLine: number | null
        anchorColumn: number | null
        /** In a suggested fence (a suggestion's code window, not yet the
         *  note's): the suggestion; `pos` is where it is drawn and `index`
         *  the fence's among its window's. */
        suggestion?: string
    } | null
}

/** A caret as drawn (`live.drawnCarets`). */
export type DrawnCaret = { key: string; rect: CaretRect | null; charX: number | null; selection: boolean } & CaretPlace
/** A peer's selection as drawn (`live.drawnSelections`): whose, the note
 *  range it covers (read from the drawing: ProseMirror's positions of the
 *  prose marks, CodeMirror's of the code's, mapped to the note's), the text
 *  under it (a newline where two drawn pieces are not adjacent: between
 *  blocks, between a fence's lines), and every box it is drawn in. */
export interface DrawnSelection {
    key: string
    from: number
    to: number
    text: string
    rects: CaretRect[]
}
/** This page's caret (`live.self`). */
export type SelfCaret = { rect: CaretRect | null; charX: number | null } & CaretPlace


export interface TestState {
    /** The open file and its writes. */
    file: {
        path: string | null
        /** A load replacing the document, or a switch to another file. */
        loading: boolean
        /** Input held (a file being made and opened, a joiner's note not
         *  ready): keys typed meanwhile are typed into what opens. */
        held: boolean
        /** Edits not yet written (the note's or the code view's). */
        unsaved: boolean
        /** A save scheduled (autosave's pause) or a write under way. */
        saving: boolean
        /** The file is shown as code (the settings file, a script). */
        code: boolean
        /** The version the file was loaded or last saved as. */
        version: string | null
    }
    /** The note's code blocks, those still reading their file, and those
     *  naming the note itself (self-fences: windows on its Markdown), and
     *  those with a write of their file coming or under way (busy as
     *  `save`). */
    blocks: { total: number; loading: number; writing: number; self: number }
    /** The language servers the page holds (codeblock's, one per
     *  language, for every editor on the page): how many code views use
     *  each, and whether it is still starting. A built-in one is stopped,
     *  and leaves this list, a stop delay after its last view goes. */
    languageServers: LanguageServerState[]
    /** The open file's save: written (`saved`), edits waiting (`dirty`) or
     *  a write under way (`saving`), and whether autosave is on; null with
     *  no file open. (Read from the persistence: the save dot that drew it
     *  is gone.) */
    save: { state: 'saved' | 'dirty' | 'saving'; autosave: boolean } | null
    /** The live status's words (its `title`), or null when hidden. */
    status: string | null
    /** The live session, or null without live mode. */
    live: {
        /** A session runs on the open note. */
        on: boolean
        /** Live on a note this editor has left for another file. */
        suspended: boolean
        /** The notes left live, one per share, with the live connections
         *  kept for each (`LiveStorage.awayFrom`). */
        away: { share: string | null; docId: string; connections: number }[]
        /** The bridges this replica runs beside its session, one per other
         *  share of the note it administers: the share, its peers
         *  connected, whether its document is in, its change count. */
        bridges: { share: string; peers: number; ready: boolean; changes: number }[]
        /** Why the last live start ended not live without its note
         *  (`LiveStorage.notLive`: `other-link`, `no-answer`), or null. */
        notLive: 'other-link' | 'no-answer' | null
        /** The live envelopes received lately, by the share whose channel
         *  brought them (`LiveStorage.received`): `doc` is the note's id. */
        received: { share: string; doc: string; t: string }[]
        docId: string | null
        /** The note is shown (false while a joiner waits for it). */
        ready: boolean
        readOnly: boolean
        /** This replica writes the note's file. */
        owner: boolean
        /** Edits typed and not yet a change (the flush pause). */
        pending: number
        /** Changes being signed, verified or applied. */
        working: boolean
        /** A peer's changes held for their author's grant or their
         *  dependencies. */
        waiting: number
        /** Changes this replica holds: applied, and kept as suggestions. */
        changes: number
        heads: string[]
        /** When the last change was made here (ms since the epoch), or 0. */
        lastFlush: number
        /** Heartbeats since the session started (a window waited for is
         *  a heartbeat counted, not a sleep). */
        beats: number
        /** The live peers connected now: their key, when last heard from,
         *  and whether they left the note for another file. */
        people: { key: string; seen: number | null; away: boolean }[]
        /** The session's live connections now: the other end's key and
         *  when it was connected (ms since the epoch). A connection
         *  replaced shows as a later `since` (accept-load-steady-*). */
        connections: { key: string | null; since: number | null }[]
        /** How many connections the session has been given since it
         *  started: one per peer while none is replaced. */
        connects: number
        /** The others' carets as this editor places them: who, the note
         *  position (null: placed nowhere), their selection's other end, and
         *  inside a fence which one and the line and column (`CaretPlace`). */
        carets: ({ key: string; name: string } & CaretPlace)[]
        /** The others' carets as drawn: whose, where (as above, read from
         *  the drawing: a widget's position in prose, codeblock's caret in a
         *  fence), the bar's box, and `charX`, the x of the edge of the
         *  character it follows (or, at a line's start, precedes), measured
         *  with a DOM `Range` over the drawn text: equal to the bar's x
         *  within a pixel when the caret is drawn where it is reported. */
        drawnCarets: DrawnCaret[]
        /** The others' selections as drawn (`DrawnSelection`), one per
         *  person, in prose and in fences together. */
        drawnSelections: DrawnSelection[]
        /** This page's own caret: where it is (as above) and drawn (the
         *  native caret in prose, CodeMirror's in a fence). */
        self: SelfCaret | null
        /** This replica's caret waits to be sent (presence's throttle). */
        presencePending: boolean
        /** Suggestions held (not dropped) and drawn as bars in the note. */
        suggestions: { held: number; drawn: number }
        /** Changes refused, as the status counts them. */
        refused: number
    } | null
    /** The editor's toolbar (the title bar's field in the demo): what the
     *  field says, the text its list was last drawn for (`answered`; the
     *  list answers what is typed when it equals `query` and nothing is
     *  `searching`), and the status line it shows ("Joining…", a vault
     *  command's words), or null. */
    toolbar: { query: string; answered: string | null; searching: boolean; status: string | null } | null
    /** The settings: choices being written (`writing`, also busy as
     *  `settings`), and what is wrong (`trouble`: a choice refused, a file
     *  that does not parse; its first line), or null without settings. */
    settings: { writing: number; trouble: string | null } | null
    /** The automatic transactions (extensions/automatic.ts): the rule of the
     *  last one while nothing else has happened (`last`), and the rule an
     *  undo armed, whose key typed next goes in plain (`armed`). */
    automatic: { last: string | null; armed: string | null }
    /** The link popover's preview: the URL it shows and whether one is
     *  coming (its rest, or a fetch), or null without a popover open. */
    popover: { input: string; previewFor: string | null; previewPending: boolean } | null
    /** Players (embeds) in the note: drawn, loaded (pressed: a frame
     *  in), and those frames whose page has loaded. Images: drawn, and
     *  still loading. Not part of `busy` (a provider's page may never
     *  come back offline): wait on them where a step needs them. */
    media: { players: number; playing: number; framesLoaded: number; images: number; imagesLoading: number }
    /** The note's terminals (extensions/terminal.ts), in the note's order:
     *  each one's session, size, whole normal buffer row by row (the
     *  scrollback is not in the DOM), how many of its rows are a restored
     *  record's, and the records it has written. Only those drawn as a
     *  terminal (not the "how to link a shell" message). */
    terminals: TerminalState[]
    /** The note's doodles (extensions/doodle.ts), as drawn: each one's
     *  file, its strokes (`author/t` keys, in the drawing's order), whether
     *  a stroke is being drawn, and the refusal said (a commenter's press),
     *  or null. */
    doodles: {
        file: string | null
        strokes: string[]
        drawing: boolean
        refused: string | null
        /** What the next stroke is drawn with. */
        brush: DoodleBrushState | null
        /** The tips offered in the brush's panel (drawn while it is open). */
        tips: string[]
        /** Whether the brush's panel is open. */
        panel: boolean
    }[]
    /** The current share (the note shown is in it), or null; `all`: every
     *  share open here, in the order opened. */
    share: { id: string; role: string | null; peers: number; joining: boolean; all: { id: string; entry: string; role: string | null; peers: number }[] } | null
    /** Link previews being fetched. */
    previews: number
    /** The workspace this editor is a pane of (src/lib/workspace), or null
     *  for an editor on its own: every pane's tabs, which is focused, the
     *  splits, and whether a handle is held. */
    workspace: WorkspaceTestState | null
    /** The open note's comments: how many threads, for which note they
     *  were last read, the threads open and the one looked at, the tags
     *  drawn and those unread, and the comments whose ranges the pointer
     *  lights (`hovered`: on their words, tag or card), and whether the
     *  note is scrolling smoothly for a card (`scrolling`: its controls
     *  still slide). */
    comments: { threads: number; readFor: string | null; open: string[]; active: string | null; revealing: string | null; tags: number; unread: number; hovered: string[]; scrolling: boolean } | null
    /** The reader's style sheet (`editor.css`, user-css.ts): the path named,
     *  whether it is applied, what was refused or missing, how many times
     *  its text was put in. Null without the extension. */
    userCss: { path: string | null; applied: boolean; problems: string[]; writes: number } | null
    /** The history panel (history-panel.ts): open, its entries (who, when,
     *  words added and taken out, a restore of which), the one selected and
     *  the one shown in place of the note with what is drawn of it, why
     *  this editor may not restore (null: it may), the last words said, the
     *  restores and undos written. Busy as `history` while it reads or
     *  writes. Null without the extension. */
    history: import('./extensions/history-panel').HistoryState | null
    /** The URLs whose preview this editor asked of the host, in order
     *  (the last 200): a peer typing a URL live is asked for once. */
    previewsAsked: string[]
    /** The host's preparation of the vault (a snapshot's restore,
     *  vault-progress.ts): the last count it said (kept after the end),
     *  whether it is under way, and whether the toolbar draws its line
     *  now. Null when the host never said one. Busy (`restore`) while
     *  under way. */
    restore: { done: number; total: number; active: boolean; drawn: boolean; error: string | null } | null
    busy: Busy[]
}

/** A workspace as its panes' test surfaces read it. */
export interface WorkspaceTestState {
    /** The pane holding the focus (or last to), by its group's id. */
    focused: string | null
    groups: {
        id: string
        /** Its tabs in order; `active` the one shown. */
        tabs: { id: string; path: string | null; title: string; dirty: boolean; active: boolean }[]
        /** The file its editor has open (the shown tab's, once loaded). */
        file: string | null
        /** Its pane's box on the page, in px. */
        rect: { x: number; y: number; width: number; height: number }
    }[]
    /** The splits, outermost first: their direction and first share. */
    splits: { id: string; direction: 'row' | 'column'; fraction: number }[]
    /** A split's handle is being dragged. */
    resizing: boolean
    /** Tab switches (a file loading into a pane) not yet done, and closed
     *  tabs' edits being written. */
    switching: number
    /** Editors of tabs not shown with a write pending or under way (a tab
     *  keeps its editor, and its autosave, while another is shown). */
    behind: number
}

const workspaces = new WeakMap<Editor, () => WorkspaceTestState>()

/** Have `editor`'s test surface read its workspace's state (the
 *  workspace's own call, for each editor it makes). */
export function bindWorkspace(editor: Editor, read: () => WorkspaceTestState): void {
    workspaces.set(editor, read)
}

export interface Testing {
    state(): TestState
    /** Whether nothing is under way (`state().busy` is empty). */
    idle(): boolean
    /** Count the host's `work` (a vault indexing, say) as busy, named
     *  `host:<name>`, until it settles: the editor cannot see a host's
     *  work, and what it draws when that work lands (the comments panel
     *  once the vault's index is read) moves the note. Bookkeeping only:
     *  nothing in the editor changes. */
    track(name: string, work: Promise<unknown>): void
    /** Resolves when the editor is idle; rejects after `timeout` ms (10 s)
     *  naming what was still busy. Checked every 16 ms (a condition polled, not a time waited out). */
    whenIdle(options?: { timeout?: number }): Promise<void>
    /** Start (again) counting what the page's chrome panels change in their
     *  DOM (`CHROME_PANELS`): elements added and removed, text changed, and
     *  whether a panel's root itself was taken out. Watching only: a
     *  `MutationObserver` on the document. */
    watchChrome(): void
    /** What `watchChrome` counted since it started, or since the last call
     *  with `reset` (then counting starts afresh). */
    chromeMutations(reset?: boolean): Record<ChromePanel, ChromeMutations>
}

/** The chrome panels `watchChrome` tells apart, by their root's selector. A
 *  toolbar inside the note (a code window's) is not the title bar. */
export const CHROME_PANELS = {
    outline: '.ezco-mde-sidebar',
    files: '.ezco-mde-files',
    comments: '.ezco-mde-comment-margin',
    links: '.ezco-mde-links-panel',
    history: '.ezco-mde-history-panel',
    toolbar: '.cm-toolbar-panel',
    status: '.ezco-mde-chrome-end',
} as const
export type ChromePanel = keyof typeof CHROME_PANELS

export interface ChromeMutations {
    /** Elements put in, and taken out, anywhere under the panel's root. */
    added: number
    removed: number
    /** Text nodes whose characters changed (and text nodes put in or out). */
    text: number
    /** The panel's root (or an element holding it) was taken out. */
    rootReplaced: boolean
    /** The first few elements taken out, as `tag.class` (what to look at). */
    samples: string[]
}

/** `tag.class` of an element, for `samples`. */
const sampleOf = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`

const noMutations = (): Record<ChromePanel, ChromeMutations> =>
    Object.fromEntries(Object.keys(CHROME_PANELS).map((k) => [k, { added: 0, removed: 0, text: 0, rootReplaced: false, samples: [] as string[] } satisfies ChromeMutations])) as Record<ChromePanel, ChromeMutations>

/** The panel `node` stands in, or null (a toolbar in the note is not one). */
function panelOf(node: Node): ChromePanel | null {
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement
    if (!el) return null
    for (const [panel, selector] of Object.entries(CHROME_PANELS) as [ChromePanel, string][]) {
        const root = el.closest(selector)
        if (!root) continue
        if (panel === 'toolbar' && root.closest('.ezco-mde-body')) continue
        return panel
    }
    return null
}

/** One observer per page, shared by its editors' surfaces. */
let chromeWatch: { observer: MutationObserver; counts: Record<ChromePanel, ChromeMutations> } | null = null

/** `records` counted into `counts`, per panel. */
function countMutations(records: MutationRecord[], counts: Record<ChromePanel, ChromeMutations>): void {
    for (const record of records) {
        const panel = panelOf(record.target)
        if (record.type === 'characterData') {
            if (panel) counts[panel].text++
            continue
        }
        // A root taken out: the record's target is outside every panel (a
        // card holding a bubble editor's corner, in the comments panel, is
        // that panel's row, not the status's root).
        if (!panel) for (const node of record.removedNodes) {
            if (node.nodeType !== 1) continue
            const el = node as Element
            for (const [name, selector] of Object.entries(CHROME_PANELS) as [ChromePanel, string][]) {
                if (name === 'toolbar' && (record.target as Element).closest?.('.ezco-mde-body')) continue
                if (el.matches(selector) || el.querySelector(selector)) {
                    counts[name].rootReplaced = true
                    if (counts[name].samples.length < 5) counts[name].samples.push(`root: ${sampleOf(el)} from ${sampleOf(record.target as Element)}`)
                }
            }
        }
        if (!panel) continue
        for (const node of record.addedNodes) {
            if (node.nodeType === 1) counts[panel].added++
            else if (node.nodeType === 3) counts[panel].text++
        }
        for (const node of record.removedNodes) {
            if (node.nodeType === 1 && counts[panel].samples.length < 5) counts[panel].samples.push(sampleOf(node as Element))
            if (node.nodeType === 1) counts[panel].removed++
            else if (node.nodeType === 3) counts[panel].text++
        }
    }
}

function watchChrome(): void {
    chromeWatch?.observer.disconnect()
    const observer = new MutationObserver((records) => {
        if (chromeWatch) countMutations(records, chromeWatch.counts)
    })
    chromeWatch = { observer, counts: noMutations() }
    observer.observe(document, { subtree: true, childList: true, characterData: true })
}

function chromeMutations(reset = false): Record<ChromePanel, ChromeMutations> {
    if (!chromeWatch) return noMutations()
    // What is queued but not yet delivered counts too.
    countMutations(chromeWatch.observer.takeRecords(), chromeWatch.counts)
    const out = JSON.parse(JSON.stringify(chromeWatch.counts)) as Record<ChromePanel, ChromeMutations>
    if (reset) chromeWatch.counts = noMutations()
    return out
}

/** The editor's test surface (`editor.storage.testing`). */
export function testingOf(editor: Editor): Testing | undefined {
    return (editor.storage as unknown as Record<string, unknown>).testing as Testing | undefined
}

/** The parts of other modules' storage read here that their own types keep
 *  internal (each is optional: an editor without live mode has none). */
interface Internals {
    session?: {
        ready: boolean
        heads(): string[]
        waiting(): number
        pendingOps?(): number
        busy?(): boolean
        changeCount?(): number
        lastFlushAt?(): number
        beats?: number
        suggestions(): { dropped: boolean }[]
        rejected: unknown[]
    } | null
    presence?: { pending?(): boolean }
}

/** The editor's toolbar field (`toolbar.ts` keeps it per editor). */
function toolbarFieldOf(editor: Editor): HTMLInputElement | null {
    return (toolbarFieldFor as (editor: object) => HTMLInputElement | undefined)(editor) ?? null
}

// ------------------------------------------------------------------------------
// Carets: where they are reported, where they are drawn
// ------------------------------------------------------------------------------

/** `pos` (and `anchor`) of `doc` as a `CaretPlace`. */
function placeOf(doc: PMNode, pos: number | null, anchor: number | null = null): CaretPlace {
    if (pos === null || pos < 0 || pos > doc.content.size) return { pos, anchor, fence: null }
    const $pos = doc.resolve(pos)
    if ($pos.parent.type.name !== 'ezcodeBlock') return { pos, anchor, fence: null }
    const start = $pos.start()
    const fencePos = $pos.before()
    let index = 0
    doc.descendants((node, at) => {
        if (at >= fencePos) return false
        if (node.type.name === 'ezcodeBlock') index++
        return !node.isTextblock
    })
    const text = $pos.parent.textContent
    const lineCol = (offset: number) => {
        const before = text.slice(0, offset)
        const line = before.split('\n').length
        return { line, column: offset - (before.lastIndexOf('\n') + 1) }
    }
    const here = lineCol(pos - start)
    const there = anchor !== null && anchor >= start && anchor <= $pos.end() ? lineCol(anchor - start) : null
    return { pos, anchor, fence: { pos: fencePos, index, path: ($pos.parent.attrs.file as string | null) ?? null, line: here.line, column: here.column, anchorLine: there?.line ?? null, anchorColumn: there?.column ?? null } }
}

const rectOf = (r: DOMRect | null | undefined): CaretRect | null => (r && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null)

/** The x of the drawn edge of the character before `pos` (its right), or
 *  at a textblock's start of the one after (its left), from a DOM `Range`
 *  over the note's text (the same measure as codeblock's `charEdgeX`). */
function proseCharX(view: PMView, pos: number): number | null {
    const measure = (node: Node, from: number, to: number, edge: 'left' | 'right') => {
        const range = document.createRange()
        range.setStart(node, from)
        range.setEnd(node, to)
        const rects = [...range.getClientRects()].filter((r) => r.width > 0)
        const rect = edge === 'right' ? rects[rects.length - 1] : rects[0]
        return rect ? rect[edge] : null
    }
    try {
        const before = view.domAtPos(pos, -1)
        if (before.node.nodeType === 3 && before.offset > 0) return measure(before.node, before.offset - 1, before.offset, 'right')
        const after = view.domAtPos(pos, 1)
        if (after.node.nodeType === 3 && after.offset < (after.node.textContent?.length ?? 0)) return measure(after.node, after.offset, after.offset + 1, 'left')
    } catch {}
    return null
}

/** The CodeMirror of the fence at `fencePos`, if drawn. */
function codeViewAt(view: PMView, fencePos: number): CodeView | null {
    const dom = view.nodeDOM(fencePos)
    return dom instanceof HTMLElement ? CodeView.findFromDOM(dom) : null
}

/** The others' carets as drawn in this note: in prose the presence
 *  widgets, in a fence its code block's (`peerCaretsOf`). */
function drawnCaretsOf(view: PMView): DrawnCaret[] {
    const doc = view.state.doc
    const out: DrawnCaret[] = []
    for (const el of view.dom.querySelectorAll<HTMLElement>('.ezco-mde-presence')) {
        let pos: number | null = null
        try {
            pos = view.posAtDOM(el, 0)
        } catch {}
        const bar = el.querySelector('.ezco-mde-presence-bar')
        out.push({ key: el.dataset.author ?? '', ...placeOf(doc, pos), rect: rectOf(bar?.getBoundingClientRect()), charX: pos === null ? null : proseCharX(view, pos), selection: false })
    }
    doc.descendants((node, at) => {
        if (node.type.name !== 'ezcodeBlock') return !node.isTextblock
        const cm = codeViewAt(view, at)
        if (!cm) return false
        for (const caret of peerCaretsOf(cm)) {
            const head = at + 1 + caret.head
            const anchor = caret.anchor !== caret.head ? at + 1 + caret.anchor : null
            const place = placeOf(doc, head, anchor)
            // The line and column as codeblock draws it: a caret in a
            // suggester's pending words is past them, where the note's text
            // has none (its `head` is where they go).
            if (place.fence) Object.assign(place.fence, { line: caret.line, column: caret.column })
            out.push({ key: caret.key, ...place, rect: caret.rect, charX: caret.charX, selection: anchor !== null && !!cm.dom.querySelector(`.cm-peer-selection[data-peer="${CSS.escape(caret.key)}"]`) })
        }
        return false
    })
    // Suggested fences: code windows a suggestion draws (suggested-code.ts).
    for (const win of view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-window')) {
        let at: number | null = null
        try {
            at = view.posAtDOM(win, 0)
        } catch {}
        ;[...win.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-fence')].forEach((part, index) => {
            const cm = CodeView.findFromDOM(part.querySelector<HTMLElement>('.cm-editor') ?? part)
            if (!cm) return
            for (const caret of peerCaretsOf(cm)) {
                out.push({
                    key: caret.key,
                    pos: at,
                    anchor: null,
                    fence: { pos: at ?? -1, index, path: part.dataset.file ?? null, line: caret.line, column: caret.column, anchorLine: null, anchorColumn: null, suggestion: win.dataset.suggestion },
                    rect: caret.rect,
                    charX: caret.charX,
                    selection: false,
                })
            }
        })
    }
    return out
}

/** The others' selections as drawn: the prose's marks
 *  (`.ezco-mde-presence-selection`) and each fence's
 *  (`.cm-peer-selection`), gathered per person. */
function drawnSelectionsOf(view: PMView): DrawnSelection[] {
    const pieces = new Map<string, { from: number; to: number; text: string; rects: CaretRect[] }[]>()
    const add = (key: string, from: number, to: number, el: HTMLElement) => {
        const rects = [...el.getClientRects()].map((r) => rectOf(r)).filter((r): r is CaretRect => r !== null && r.width > 0)
        const list = pieces.get(key) ?? []
        list.push({ from, to, text: el.textContent ?? '', rects })
        pieces.set(key, list)
    }
    for (const el of view.dom.querySelectorAll<HTMLElement>('.ezco-mde-presence-selection[data-author]')) {
        if (el.closest('.cm-editor')) continue
        try {
            add(el.dataset.author!, view.posAtDOM(el, 0), view.posAtDOM(el, el.childNodes.length), el)
        } catch {}
    }
    view.state.doc.descendants((node, at) => {
        if (node.type.name !== 'ezcodeBlock') return !node.isTextblock
        const cm = codeViewAt(view, at)
        if (!cm) return false
        for (const el of cm.contentDOM.querySelectorAll<HTMLElement>('.cm-peer-selection[data-peer]')) {
            try {
                add(el.dataset.peer!, at + 1 + cm.posAtDOM(el, 0), at + 1 + cm.posAtDOM(el, el.childNodes.length), el)
            } catch {}
        }
        return false
    })
    return [...pieces].map(([key, list]) => {
        list.sort((a, b) => a.from - b.from)
        let text = ''
        for (const [i, piece] of list.entries()) text += (i > 0 && piece.from > list[i - 1].to ? '\n' : '') + piece.text
        return { key, from: list[0].from, to: Math.max(...list.map((p) => p.to)), text, rects: list.flatMap((p) => p.rects) }
    })
}

/** This page's caret: where it is and where it is drawn. */
function selfOf(view: PMView): SelfCaret {
    const { head, anchor, empty } = view.state.selection
    const place = placeOf(view.state.doc, head, empty ? null : anchor)
    if (place.fence) {
        const cm = codeViewAt(view, place.fence.pos)
        const offset = head - place.fence.pos - 1
        const cursor = cm?.dom.querySelector('.cm-cursor-primary, .cm-cursor')
        return { ...place, rect: rectOf(cursor?.getBoundingClientRect()), charX: cm ? charEdgeX(cm, Math.min(offset, cm.state.doc.length)) : null }
    }
    let rect: CaretRect | null = null
    try {
        const c = view.coordsAtPos(head)
        rect = { x: c.left, y: c.top, width: 0, height: c.bottom - c.top }
    } catch {}
    return { ...place, rect, charX: proseCharX(view, head) }
}

/** The host's work tracked per editor (`Testing.track`). */
const hostWork = new WeakMap<Editor, Map<string, number>>()

/** Editors whose settings have been read (or failed to be): until then
 *  every reader choice is the default, and a test waits. */
const settingsRead = new WeakSet<Editor>()

function readState(editor: Editor): TestState {
    const busy: Busy[] = []
    const persistence = persistenceOf(editor)
    const live = liveOf(editor) as (ReturnType<typeof liveOf> & Internals) | undefined
    const share = shareOf(editor)
    const dom = (() => {
        try {
            return editor.isDestroyed ? null : editor.view.dom
        } catch {
            return null
        }
    })()
    // The chrome's indicators stand outside the editable (the host's title
    // bar, the chrome's end): looked for in the editor's own document.
    const root = dom?.ownerDocument ?? document

    const settingsNow = settingsOf(editor)
    if (settingsNow && (!settingsRead.has(editor) || settingsNow.writing > 0)) busy.push('settings')
    for (const [name, n] of hostWork.get(editor) ?? []) if (n > 0) busy.push(`host:${name}`)

    // The file.
    const loading = !!persistence && (persistence.loadingFile || persistence.switching > 0)
    if (loading) busy.push('loading')
    const held = !!persistence && persistence.heldKeys.length > 0
    if (held) busy.push('held')
    const unsaved = !!persistence?.unsaved()
    // Whether this editor writes its file at all now: a share read or
    // commented on writes nothing, nor does a live replica that is not the
    // file's writer; their unsaved edits are nobody's to wait for.
    const writes = !!persistence?.options.filepath && share?.mayWrite?.() !== false && (live?.live ? live.canSave() : true)
    const saving = !!persistence && (persistence.saving > 0 || persistence.saveTimeout !== null || persistence.codeSaveScheduled() || (writes && unsaved && persistence.autoSave() && !persistence.codeSaveWithheld))
    if (saving) busy.push('save')

    // The code blocks: a block reading its file has not shown it yet (and
    // its text, when it comes, is forwarded into the note).
    const fences = dom ? [...dom.querySelectorAll<HTMLElement>('.cm-editor[data-fence]')] : []
    const blocksLoading = fences.filter((el) => !!CodeView.findFromDOM(el)?.state.field(currentFileField, false)?.loading).length
    if (blocksLoading > 0) busy.push('blocks')
    // A named fence's own write of its file, waiting out its pause or under
    // way (codeblock writes it, not the note's save): the file is not as
    // the fence says until it lands.
    const blocksWriting = fences.filter((el) => { const v = CodeView.findFromDOM(el); return !!v && writePending(v) }).length
    if (blocksWriting > 0 && !busy.includes('save')) busy.push('save')

    // The note's comments being read (they land beside the note and move it).
    if (((editor.storage as unknown as { comments?: { reading?: number } }).comments?.reading ?? 0) > 0) busy.push('comments')

    const status = root.querySelector<HTMLElement>('.ezco-mde-live-status')

    // The live session.
    let liveState: TestState['live'] = null
    if (live) {
        const session = live.session ?? null
        const pending = session?.pendingOps?.() ?? 0
        if (pending > 0) busy.push('live-typing')
        const working = !!session?.busy?.()
        if (working) busy.push('live-work')
        const presencePending = !!live.presence?.pending?.()
        if (presencePending) busy.push('presence')
        if (fenceFilesPending(editor)) busy.push('fence-files')
        liveState = {
            on: !!session,
            suspended: live.suspended(),
            away: live.awayFrom?.() ?? [],
            bridges: live.bridges?.() ?? [],
            notLive: live.notLive?.why ?? null,
            received: live.received?.() ?? [],
            docId: live.docId,
            ready: !!session?.ready,
            readOnly: !!session && live.readOnly(),
            owner: !!session && live.owner(),
            pending,
            working,
            waiting: session?.waiting() ?? 0,
            changes: session?.changeCount?.() ?? 0,
            heads: session ? [...session.heads()].sort() : [],
            lastFlush: session?.lastFlushAt?.() ?? 0,
            beats: session?.beats ?? 0,
            people: live.people(),
            connects: session?.connects ?? 0,
            connections: (session?.peers() ?? []).map((port) => ({ key: (port as { remote?: string }).remote ?? null, since: session!.connectedAt(port) })),
            carets: live.carets().map((caret) => ({ key: caret.key, name: caret.name, ...placeOf(editor.state.doc, caret.pos, caret.anchor) })),
            drawnCarets: dom ? drawnCaretsOf(editor.view) : [],
            drawnSelections: dom ? drawnSelectionsOf(editor.view) : [],
            self: dom ? selfOf(editor.view) : null,
            presencePending,
            suggestions: {
                held: session ? session.suggestions().filter((s) => !s.dropped).length : 0,
                drawn: dom ? dom.querySelectorAll('.ezco-mde-suggestion-controls').length : 0,
            },
            refused: session?.rejected.length ?? 0,
        }
    }

    // The share.
    let shareState: TestState['share'] = null
    const opened = share?.state?.share as { id?: string; role?: string | null } | undefined
    const joining = ((share as unknown as { opening?: number } | undefined)?.opening ?? 0) > 0
    if (joining) busy.push('joining')
    // Every share open here (a share per note), the current one first in `id`.
    const all = (share?.shares?.() ?? []).map((state) => ({ id: state.share.id, entry: state.share.metadata.entry, role: state.share.role ?? null, peers: new Set([...(state.replication?.sessions ?? [])].map((s) => s.remote).filter(Boolean)).size }))
    if (share && (opened || joining)) shareState = { id: opened?.id ?? '', role: opened?.role ?? null, peers: share.peers(), joining, all }

    // The toolbar, by its field.
    const field = toolbarFieldOf(editor)
    const panel = field?.closest<HTMLElement>('.cm-toolbar-panel') ?? null
    const toolbar = field
        ? {
              query: field.value,
              answered: panel?.dataset.answered ?? null,
              searching: panel?.dataset.searching === 'true',
              status: panel?.querySelector('.cm-search-status')?.textContent ?? null,
          }
        : null
    // The link popover shown, if any.
    const form = [...root.querySelectorAll<HTMLElement>('.ezco-mde-link-popover')].find((f) => f.getBoundingClientRect().height > 0)
    const popover = form
        ? { input: form.querySelector<HTMLInputElement>('.ezco-mde-link-popover-input')?.value ?? '', previewFor: form.dataset.previewFor ?? null, previewPending: form.dataset.previewPending === 'true' }
        : null
    // Players and images.
    const players = dom ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-player')] : []
    const frames = players.flatMap((p) => [...p.querySelectorAll('iframe')])
    const images = dom ? [...dom.querySelectorAll<HTMLImageElement>('.ezco-mde-image img')] : []
    const media = {
        players: players.length,
        playing: players.filter((p) => p.classList.contains('is-loaded')).length,
        framesLoaded: frames.filter((f) => loadedFrames.has(f)).length,
        images: images.length,
        imagesLoading: images.filter((img) => !img.complete).length,
    }

    // Terminals, from the boxes drawn.
    const terminals = dom ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-terminal')].flatMap((box) => terminalAt(box)?.state() ?? []).filter((terminal) => terminal.cols > 0) : []

    // Doodles, from their drawing.
    const doodles = dom
        ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-doodle')].map((box) => ({
              file: box.dataset.file ?? null,
              strokes: [...box.querySelectorAll<SVGPathElement>('.ezco-mde-doodle-sheet g > path')].map((p) => `${p.dataset.author}/${p.dataset.t}`),
              drawing: box.dataset.drawing === 'true',
              refused: box.dataset.refused || null,
              brush: box.dataset.brush ? (JSON.parse(box.dataset.brush) as DoodleBrushState) : null,
              tips: [...box.querySelectorAll<HTMLElement>('.ezco-mde-doodle-tip')].map((b) => b.dataset.tip ?? ''),
              panel: !!box.querySelector('.ezco-mde-doodle-brush:not([hidden])'),
          }))
        : []

    // Link previews in flight.
    // (The extension's storage is `linkPreviews`: read as `linkPreview`
    // before m4, `previews` was always 0 and idle never waited for one.)
    const cache = (editor.storage as unknown as { linkPreviews?: { cache?: { pending?: number; asked?: string[] } | null } }).linkPreviews?.cache
    const previews = cache?.pending ?? 0
    if (previews > 0) busy.push('preview')

    // The workspace this editor is a pane of: a tab switch under way (in any
    // pane) is busy, as a load is.
    const workspace = workspaces.get(editor)?.() ?? null
    if (workspace && (workspace.switching > 0 || workspace.behind > 0)) busy.push('workspace')
    // Comments (comments.ts) and their tags (comment-gutter.ts).
    const c = (editor.storage as unknown as { comments?: { comments?: () => unknown[]; readFor?: () => string | null; revealing?: () => string | null; open?: () => string[]; active?: () => string | null; hovered?: () => string[] } }).comments
    const tags = dom ? [...dom.querySelectorAll<HTMLElement>('.ezco-mde-comment-tag')] : []
    // The note scrolling smoothly for a card (comment-margin.ts): its
    // controls are still sliding.
    const margin = (editor.storage as unknown as { commentMargin?: { scrolling?: () => boolean } }).commentMargin
    const comments = c?.comments
        ? { threads: c.comments().length, readFor: c.readFor?.() ?? null, open: c.open?.() ?? [], active: c.active?.() ?? null, revealing: c.revealing?.() ?? null, tags: tags.length, unread: tags.filter((t) => t.classList.contains('is-unread')).length, hovered: c.hovered?.() ?? [], scrolling: !!margin?.scrolling?.() }
        : null

    // The reader's style sheet being read (a change of the setting or the
    // vault).
    const css = (editor.storage as unknown as { userCss?: { state?: () => { path: string | null; applied: boolean; problems: string[]; writes: number; busy: boolean } } }).userCss?.state?.() ?? null
    if (css?.busy) busy.push('user-css')

    // The history panel reading the history, or writing a restore.
    const history = (editor.storage as unknown as { historyPanel?: { state?: () => import('./extensions/history-panel').HistoryState } }).historyPanel?.state?.() ?? null
    if (history?.busy) busy.push('history')

    // The vault being prepared by the host (a snapshot restored).
    const preparing = vaultProgressOf(editor)
    if (preparing.active) busy.push('restore')
    const progressLine = toolbarFieldOf(editor)?.closest('.cm-toolbar-panel')?.querySelector<HTMLElement>('.cm-search-progress')
    const restore = preparing.last || preparing.error
        ? { done: preparing.last?.done ?? 0, total: preparing.last?.total ?? 0, active: !!preparing.active, drawn: !!progressLine && progressLine.getBoundingClientRect().height > 0, error: preparing.error }
        : null

    return {
        file: {
            path: persistence?.options.filepath ?? null,
            loading,
            held,
            unsaved,
            saving,
            code: !!persistence?.codeView,
            version: persistence?.version ?? null,
        },
        blocks: { total: fences.length, loading: blocksLoading, writing: blocksWriting, self: fences.filter((el) => el.hasAttribute('data-self-fence')).length },
        languageServers: languageServers(),
        save: persistence?.options.filepath ? { state: persistence.saving > 0 ? 'saving' : persistence.unsaved() ? 'dirty' : 'saved', autosave: persistence.autoSave() } : null,
        status: status && !status.hidden ? status.getAttribute('title') : null,
        live: liveState,
        toolbar,
        automatic: dom ? automaticState(editor.state) : { last: null, armed: null },
        settings: settingsNow ? { writing: settingsNow.writing, trouble: settingsNow.trouble()?.message.split('\n')[0] ?? null } : null,
        popover,
        media,
        terminals,
        doodles,
        share: shareState,
        previews,
        workspace,
        comments,
        userCss: css ? { path: css.path, applied: css.applied, problems: css.problems, writes: css.writes } : null,
        history,
        previewsAsked: [...(cache?.asked ?? [])],
        restore,
        busy,
    }
}

export const Testing = Extension.create({
    name: 'testing',

    addStorage() {
        // The editor is not this hook's (Tiptap gives it to the later
        // ones): `onBeforeCreate` hands it over.
        let made: Editor | null = null
        const editor = () => made
        const testing: Testing & { bind(editor: Editor): void } = {
            bind: (e) => (made = e),
            track: (name, work) => {
                const ed = editor()
                if (!ed) return
                const counts = hostWork.get(ed) ?? new Map<string, number>()
                hostWork.set(ed, counts)
                counts.set(name, (counts.get(name) ?? 0) + 1)
                const done = () => counts.set(name, (counts.get(name) ?? 1) - 1)
                work.then(done, done)
            },
            state: () => readState(editor()!),
            watchChrome,
            chromeMutations,
            idle: () => readState(editor()!).busy.length === 0,
            whenIdle: ({ timeout = 10_000 } = {}) =>
                new Promise<void>((resolve, reject) => {
                    const t0 = performance.now()
                    const check = () => {
                        const ed = editor()
                        if (!ed || ed.isDestroyed) return reject(new Error('the editor is gone'))
                        const { busy } = readState(ed)
                        if (!busy.length) return resolve()
                        if (performance.now() - t0 > timeout) return reject(new Error(`not idle within ${timeout} ms: ${busy.join(', ')}`))
                        setTimeout(check, 16)
                    }
                    check()
                }),
        }
        return testing
    },

    onBeforeCreate() {
        ;(this.storage as { bind(editor: Editor): void }).bind(this.editor)
    },

    onCreate() {
        const editor = this.editor
        const settings = settingsOf(editor)
        if (settings) void settings.ready.then(() => settingsRead.add(editor), () => settingsRead.add(editor))
    },
})
