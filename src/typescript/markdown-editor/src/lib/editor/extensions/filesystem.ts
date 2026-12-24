// SPDX-License-Identifier: AGPL-3.0-only
import { Editor, Extension } from '@tiptap/core'
import {
    extOrLanguageToLanguageId,
    ExtensionOrLanguage,
    codeblock,
    basicSetup,
    persistFile,
    unsavedIn,
    onFileEvent,
    syncFromHost,
    whenFileLoaded,
    type FileEvent,
    type FileVersions,
} from '@joinezco/codeblock'
import { saveFailed } from '../host'
import { conflictCopyName, dirname, normalizePath, type VfsInterface } from '@joinezco/storage'
import { ChangeSet, Compartment, EditorState, Text, Transaction, type Extension as CMExtension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isDarkMode } from './codeblock'
import { scrollContainerOf } from '../ui/layout'
import { keyFor, matchesKey } from '../keys'
import { chromeOutside } from '../ui/chrome-end'
import { lineHunks } from '../ui/line-change'
import { Plugin, PluginKey, TextSelection, type Transaction as PMTransaction } from '@tiptap/pm/state'
import type { EditorView as PMView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { diffRange, keptPosition } from './doc-diff'

// File extensions that open as prose (the normal Markdown editor). Everything
// else opens in a standalone code editor (a @joinezco/codeblock instance that
// swaps in for the rich-text editor), which reads the file itself, shows an
// image or a file that is not text rather than decoding it, and writes the
// file back only when it is edited, instead of it being parsed as Markdown
// (which would mangle code — `#` → headings, ``` fences, etc.).
const PROSE_EXTENSIONS = new Set(['md', 'markdown', 'mdx', 'txt', 'text'])

/** A held key that opens a paragraph of its own before the caret's block
 *  first (an editor's keys typed blind in the field during a join:
 *  toolbar.ts). */
export const BLIND_PARAGRAPH = 'P:blind'

/** True for Markdown / plain-text files (and extensionless paths). */
function isProseFile(path: string): boolean {
    const base = path.split('/').pop() ?? path
    if (!base.includes('.')) return true
    const ext = base.split('.').pop()!.toLowerCase()
    return PROSE_EXTENSIONS.has(ext)
}

/**
 * Reset the editor's scroll to the top — so a newly-opened file starts at the
 * top of the view rather than inheriting the previous file's scroll offset
 * (which can land on empty space when the new file is shorter). Scrolls the
 * editor's nearest scrollable ancestor, or the page if the editor itself isn't
 * the scroll container.
 */
function scrollEditorToTop(el: HTMLElement | null): void {
    scrollContainerOf(el).scrollTo({ top: 0 })
}

/** CodeMirror language id for a (non-prose) file path. */
function languageForPath(path: string): string {
    const ext = path.split('.').pop()?.toLowerCase() ?? ''
    return extOrLanguageToLanguageId[ext as ExtensionOrLanguage] ?? ext ?? 'plaintext'
}

/** Current Markdown serialization of the rich-text document. */
function getMarkdown(editor: Editor): string {
    // @ts-expect-error markdown storage is provided by the Markdown extension
    return editor.storage.markdown.getMarkdown()
}

/** What happened to the open file (the codeblock's lifecycle, which a code
 *  file in the code view goes through): loaded into the editor, written, or
 *  failed to open or save. */
export type { FileEvent }

export interface LoadOptions {
    /** Create the file (empty) when it does not exist. */
    create?: boolean
    /** Move focus into the loaded file (default: the `focusOnLoad` option).
     *  A caller managing focus itself (a file tree naming a new note) passes
     *  `false`. */
    focus?: boolean
}

export interface FileSystemOptions {
    fs?: VfsInterface
    filepath?: string
    autoSave?: boolean
    /** When a file is opened/created (every load after the initial mount),
     *  move focus to the start of the file. Default `true`; set `false` to leave
     *  focus where it is (e.g. on the toolbar). */
    focusOnLoad?: boolean
    /** Handed the persistence once the editor is created, for code built
     *  before there is an editor (the extension list) to reach it. */
    bind?: (storage: FileSystemStorage) => void
    /** Loads and saves go through this log when given (a vault's
     *  `versions`): a save names the version it was made on, and one made on
     *  a stale version is kept as a conflict copy (a `conflict` event). */
    versions?: FileVersions
    /** Be told when files may have changed (a vault's `subscribe`): the open
     *  note is re-read when its file changed and nothing here is unsaved. */
    follow?: (listener: () => void) => () => void
    /** More for the code view a non-prose file opens in (a settings file's
     *  schema support, say), by the file's path; may come later. */
    extensionsFor?: (path: string, editor: Editor) => Promise<CMExtension[]> | CMExtension[] | null | undefined
}

export interface FileSystemStorage {
    options: FileSystemOptions
    /** Pending debounced-save handle for the rich-text editor (null when idle). */
    saveTimeout: ReturnType<typeof setTimeout> | null
    /** True while a programmatic load is replacing the document. */
    loadingFile: boolean
    /**
     * The standalone code editor swapped in for a non-prose file (null when a
     * Markdown/text file is shown in the rich-text editor). While it's non-null
     * the ProseMirror editable is hidden and this view owns the document + its
     * own (raw, fence-less) autosave.
     */
    codeView: EditorView | null
    /** Host element the code editor mounts into (a sibling of the hidden
     *  ProseMirror editable). */
    codeHost: HTMLElement | null
    /**
     * Persist the current document to the current filepath *now* if (and only
     * if) a debounced save is pending, cancelling that pending save. No-ops
     * when there are no unsaved edits / autosave is off / no file is set.
     * Resolves once every write of the open file already started has landed,
     * so a caller about to move or read the file sees it current.
     */
    flushPendingSave: () => Promise<void>
    /**
     * Write the open file's unsaved edits now, whether or not autosave is on
     * (a move is about to carry the file, say): the prose document's, or the
     * code view's through its codeblock. Nothing when there are none, or for
     * an image. Resolves once the writes have landed.
     */
    save: () => Promise<void>
    /**
     * Re-read the open note if its file changed under it (a rename rewrote
     * its links), keeping the caret. Not while it has unsaved edits: those
     * are written first by whoever changes the file (`save`).
     */
    refresh: () => Promise<void>
    /**
     * Write the file shown as code from elsewhere (a setting chosen from the
     * chrome, into the settings file open here): `write` runs after every
     * write of the view already started has landed, with none starting
     * until it is done, and the view then takes the file's change in under
     * its unsaved edits. One writer at a time: the view's saves and
     * `write` go one after another. Without a code view, `write` alone.
     */
    writeCodeFile: (write: () => Promise<void>) => Promise<void>
    /** Edits to the prose document not yet written. */
    dirty: boolean
    /** Edits to the code view (a file shown as code: the settings file, a
     *  script) not yet written. Kept apart from `dirty`, which the note's
     *  own loads and saves read. */
    codeDirty: boolean
    /** Whether the open file has edits not yet written, in the note or in
     *  the code view: what a workspace tab's dot shows. */
    unsaved: () => boolean
    /** Be told when the open file's unsaved state may have changed (an
     *  edit in the code view, a write): cheaper than a file event, which
     *  the panels re-read on. Returns an unsubscribe. */
    watchUnsaved: (listener: () => void) => () => void
    /** Writes of the open file under way now (the test surface's
     *  "saving"). */
    saving: number
    /** Whether edits are written as they are made: the reader's choice
     *  (`files.autosave`) where they made one, else the host's `autoSave`. */
    autoSave: () => boolean
    /** @internal Whether to write as you type, once the reader's choice is
     *  read (the settings arrive a moment after the editor is made: until
     *  then `autoSave()` is the host's default, and a reader who turned it
     *  off would have the first keystrokes written). */
    autoSaveDecided: () => Promise<boolean>
    /** @internal Whether the settings are read (`autoSave()` is the reader's). */
    autoSaveKnown: () => boolean
    /** @internal When the code view was last typed in (ms), or 0. */
    codeEditedAt: number
    /** @internal Whether the code view's autosave has a save scheduled
     *  (its pause running): read by the test surface. */
    codeSaveScheduled: () => boolean
    /** @internal The code view's autosave held back: a settings file whose
     *  text does not parse is not written at the pause (⌘S writes it). */
    codeSaveWithheld: boolean
    /** @internal The code view's text were its file to become `text` (the
     *  merge under unsaved edits, not applied), or null. */
    codeMerged: (text: string) => string | null
    /** @internal Loads under way: while any is, the note takes no input
     *  (keys typed meanwhile are kept, and typed into the file opened). */
    switching: number
    /** @internal Hold the input (a file being made and opened), or let it
     *  go: the keys typed while held are typed into what is open then. */
    hold: (on: boolean) => void
    /** @internal Keys typed while held: characters, `\n` (Enter), `\b`
     *  (Backspace). */
    heldKeys: string[]
    /** @internal Where a click in the note while held put the caret (a
     *  joiner's note may not take the focus yet), or null: the held keys
     *  are typed there. */
    heldClick: number | null
    /** @internal A press on a control in the note while held (a task's box,
     *  a callout's fold, a code block's bar or code), or null: pressed
     *  again once the hold is over (`replayPress`). */
    heldPress: HeldPress | null
    /** @internal The note the held keys are for (live mode's hold for a
     *  joiner's document, `liveByDefault`), or null: another note opened
     *  meanwhile drops them rather than have them typed into it. */
    heldFor: string | null
    /** @internal Why `path` may not be opened here, or null (a joined
     *  share's: a note it does not take, `share.ts`). `loadFile` rejects
     *  with it, before anything is held or read. */
    refuseOpen: ((path: string) => Promise<string | null>) | null
    /** @internal A share link opened from the toolbar's field is being
     *  joined (the join and its live start): keys typed meanwhile are not
     *  the note's unless the person clicked into the note first. */
    joiningFromField: boolean
    /** @internal Files being opened now (`loadFile` calls not yet done). */
    loads: number
    /** @internal The person went to a text field of the chrome while held
     *  (pressed it, or moved the focus there): its keys are its own. */
    fieldClaimed: boolean
    /** @internal The note had the focus and lost it to nothing while held
     *  (made not editable): keys on the page's body are the note's. */
    noteFocusLost: boolean
    /** @internal What held the focus when the hold began. */
    holdFocus: Element | null
    /** The version the open note was loaded or last saved as, when loads
     *  and saves go through a version log. */
    version: string | null
    /** The open document's version as an editor of it sees it: moves on with
     *  every change, saved or not (LSP's document version). */
    documentVersion: number
    /**
     * Switch the active file. Persists the outgoing file's unsaved edits to
     * *its* path first, then loads `path` — without the load looking like a
     * user edit, so it can never schedule a save against the wrong file. This
     * is the safe way to change files while autosave is on; the toolbar routes
     * its "open file" through here. With `create`, a missing file is created
     * empty first (following a link to a note not written yet).
     */
    loadFile: (path: string, options?: LoadOptions) => Promise<void>
    /** Close the open file: the editor is left empty, attached to no file.
     *  Its unsaved edits are written first, or with `discard` (it is being
     *  deleted) dropped. */
    close: (options?: { discard?: boolean }) => Promise<void>
    /** Be told when a file is loaded or saved. Returns an unsubscribe. */
    subscribe: (listener: (event: FileEvent) => void) => () => void
    /** @internal Write the open file's content and announce the save. */
    write: (fs: VfsInterface, path: string, content: string) => void
    /** @internal Who is subscribed (kept from the start, since plugin views
     *  subscribe before `onCreate` runs). */
    listeners: Set<(event: FileEvent) => void>
    /**
     * @internal Told, synchronously, just before the document is replaced by
     * a file's (a load, the same file's included) or emptied (a close):
     * live mode ends its session on the note shown here first, so nothing
     * of the next file is ever taken for an edit of the shared one
     * (live/live.ts). `next` is the path about to be shown (none on close).
     */
    leaving: Set<(next: string | null) => void>
    /** @internal Hand over the real methods once the editor is created;
     *  calls made before then are waiting for them. */
    install: (methods: Pick<FileSystemStorage, 'flushPendingSave' | 'save' | 'refresh' | 'writeCodeFile' | 'loadFile' | 'close'>) => void
}

// ==============================================================================
// A press kept while the input is held
// ==============================================================================

/** A press on a control drawn in the note, kept while the input is held:
 *  the control found again by its kind and place among its like, and the
 *  press's point within it. */
export interface HeldPress {
    /** The element pressed (gone, maybe, once the note is drawn again). */
    target: Element
    /** Its tag and classes, and its index among the elements matching them
     *  inside its block's DOM. */
    selector: string
    inBlock: number
    /** The press's offset in the element's box. */
    dx: number
    dy: number
    /** The position before the block it stands in (the task item, the
     *  callout, the code block, the paragraph), mapped through every change
     *  of the note while held (`mapHeldPress`), or null once it cannot be
     *  (the block deleted, or the note read in whole and the block's text
     *  ambiguous there). */
    pos: number | null
    /** The block's type and own text: the mapped block must still be it. */
    type: string
    text: string
    /** Being pressed again (`replayPress`): let through. */
    replaying?: boolean
}

type PressView = Pick<PMView, 'dom' | 'state' | 'posAtDOM' | 'nodeDOM'>

/** The press of `event` as a `HeldPress` when it lands on a control the
 *  note draws (inside a `contenteditable="false"` part of it: a node view's
 *  box or button, a widget, a code block), or null for a press in the
 *  note's text, whose caret the session keeps (live.ts, `keepCaret`). */
function heldPressOf(view: PressView, event: MouseEvent): HeldPress | null {
    const pressed = event.target as Element | null
    if (!pressed || event.button !== 0 || !(pressed instanceof Element)) return null
    const control = pressed.closest('[contenteditable="false"]')
    if (!control || control === view.dom || !view.dom.contains(control)) return null
    // The control itself, not the glyph drawn in it: a press on a button's
    // icon lands on an SVG `<path>`, found again by nothing reliable and no
    // `HTMLElement` (a player's ×: final2-first-click-player-remove).
    // (Not in text being edited, a code block's: its line is the target,
    // and its scroller, focusable, is no control.)
    const lifted = pressed.closest('[contenteditable="true"]') ? null : (pressed.closest('button, a, input, select, textarea, label, [role="button"], [role="link"], [tabindex]') as Element | null)
    const target = lifted ?? pressed
    if (!control.contains(target) && target !== control) return null
    // The block: the innermost node of the note whose DOM holds the control.
    let at: number
    try {
        at = view.posAtDOM(target, 0)
    } catch {
        return null
    }
    const $at = view.state.doc.resolve(Math.min(at, view.state.doc.content.size))
    let pos: number | null = null
    let blockDom: Element | null = null
    for (let depth = $at.depth; depth >= 1 && pos === null; depth--) {
        const dom = view.nodeDOM($at.before(depth))
        if (dom instanceof Element && (dom === target || dom.contains(target))) {
            pos = $at.before(depth)
            blockDom = dom
        }
    }
    // A node right after the position (an atom, a node view starting there).
    if (pos === null) {
        const dom = view.nodeDOM(at)
        if (dom instanceof Element && dom.contains(target)) {
            pos = at
            blockDom = dom
        }
    }
    const node = pos === null ? null : view.state.doc.nodeAt(pos)
    if (pos === null || !blockDom || !node) return null
    const selector = target.tagName.toLowerCase() + [...target.classList].map((name) => `.${CSS.escape(name)}`).join('')
    const inBlock = [...blockDom.querySelectorAll(selector)].indexOf(target)
    if (inBlock < 0 && blockDom !== target) return null
    const box = target.getBoundingClientRect()
    return { target, selector, inBlock, dx: event.clientX - box.left, dy: event.clientY - box.top, pos, type: node.type.name, text: node.textContent }
}

/** Whether `tr` reads the whole note in (live mode's first sight of a joined
 *  note: one step from 0 to the end), which maps no position. */
const readsWholeNote = (tr: PMTransaction) => tr.steps.length === 1 && (tr.steps[0] as unknown as { from?: number }).from === 0 && (tr.steps[0] as unknown as { to?: number }).to === tr.before.content.size

/** How many nodes of `type` with `text` the document holds. */
function twins(doc: PMNode, type: string, text: string): number {
    let count = 0
    doc.descendants((node) => {
        if (node.type.name === type && node.textContent === text) count++
        return true
    })
    return count
}

/**
 * Carry a kept press's block across `tr`. A change is mapped (a block added
 * above moves it, text typed in it leaves it where it is, the block deleted
 * drops it). A whole note read in maps nothing, so the block is carried by
 * where the two documents agree (`diffRange`), and kept only when that is
 * certain:
 *
 * - the block's text the same, and no block of its type and text appeared
 *   or went (or it is the only one now): with twins changing, which one was
 *   pressed cannot be told, and a guess pressed another task
 *   (critic4-first-click-twin-tasks-host-splits);
 * - the block's text changed (the host typing in the clicked task's own
 *   line: final4-first-click-same-block-while-host-types) only when every
 *   difference lies inside it, so the block there is the one pressed,
 *   edited, and not the next one moved into its place (the line deleted).
 *
 * Otherwise the press is dropped.
 */
export function mapHeldPress(press: HeldPress, tr: PMTransaction): void {
    if (press.pos === null || !tr.docChanged) return
    if (readsWholeNote(tr)) {
        const pos = press.pos
        press.pos = null
        const node = tr.before.nodeAt(pos)
        if (!node) return
        const range = diffRange(tr.before, tr.doc)
        if (!range) {
            press.pos = pos
            return
        }
        const kept = keptPosition(tr.before, tr.doc)(pos)
        const now = kept === null ? null : tr.doc.nodeAt(kept)
        if (kept === null || !now || now.type.name !== press.type) return
        if (now.textContent === node.textContent) {
            const before = twins(tr.before, press.type, node.textContent)
            const after = twins(tr.doc, press.type, node.textContent)
            if (before === after || after === 1) press.pos = kept
            return
        }
        // Edited: every difference inside the block's content.
        if (range.start > pos && range.endA < pos + node.nodeSize - 1 && kept === pos) press.pos = kept
        return
    }
    // Its inside, not the boundary before it: a block deleted whole leaves
    // that boundary standing (it maps to the next block's), while every
    // position inside it is deleted.
    const inside = tr.mapping.mapResult(press.pos + 1, -1)
    press.pos = inside.deleted ? null : inside.pos - 1
}

/** Press a kept press again, on the same control: in the block it was
 *  pressed in, found by its position mapped through what changed meanwhile
 *  (the session's reading-in, the others' changes; `mapHeldPress`) and
 *  confirmed by its type and a control of the kind pressed in it. Nothing
 *  when the block is gone or could not be told from twins: a press on
 *  another control is never made. Its mousedown (a code block places its caret by it), the
 *  focus where the browser would give it, its mouseup and click (a
 *  checkbox ticks on a click, synthetic or not). */
function replayPress(view: PressView, press: HeldPress): void {
    if (press.pos === null) return
    // The block the position was carried to: still a block of that kind
    // (its text may have changed: the mapping, not the text, says it is the
    // one pressed), holding a control of the kind pressed.
    const node = view.state.doc.nodeAt(press.pos)
    if (!node || node.type.name !== press.type) return
    const blockDom = view.nodeDOM(press.pos)
    if (!(blockDom instanceof Element)) return
    const target = press.inBlock < 0 ? blockDom : blockDom.querySelectorAll(press.selector)[press.inBlock]
    if (!target) return
    const box = target.getBoundingClientRect()
    const init: MouseEventInit = { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, clientX: box.left + press.dx, clientY: box.top + press.dy, view: target.ownerDocument.defaultView }
    press.replaying = true
    const down = target.dispatchEvent(new MouseEvent('mousedown', init))
    // A synthetic press moves no focus: given as the browser would, to
    // the focusable element pressed, unless its mousedown said not to.
    const focusable = target.closest('input, textarea, select, button, [tabindex], [contenteditable="true"]') as HTMLElement | null
    if (down && focusable && view.dom.contains(focusable) && target.ownerDocument.activeElement !== focusable) focusable.focus({ preventScroll: true })
    target.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }))
    target.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }))
}

const unfollow = new WeakMap<Editor, () => void>()
/** The page's `pagehide` listener, by editor. */
const unhide = new WeakMap<Editor, () => void>()
/** How long the code view waits after an edit to write it, saving as you
 *  type (codeblock's own pause). */
const CODE_AUTOSAVE_MS = 500
/** The `watchUnsaved` listeners, by the storage's file listeners (the
 *  storage hooks see is a copy of the one made; the sets are shared). */
const unsavedOf = new WeakMap<object, Set<() => void>>()

/** Replace the document with a file's contents, outside the undo history:
 *  undo never brings back the file shown before, nor empties a new one. */
/** On the transaction that puts a file's text in place of the document:
 *  what reads the document afresh (comments finding their text) keys on it. */
export const loadedDocumentMeta = 'ezcoLoadedDocument'

/** On a transaction that only brings a file's text into a block that shows
 *  it (a fence reading its file): not an edit of the note, so not saved. */
export const fileReadMeta = 'ezcoFileRead'

function setDocument(editor: Editor, content: string): void {
    editor
        .chain()
        .command(({ tr }) => {
            tr.setMeta('addToHistory', false)
            tr.setMeta(loadedDocumentMeta, true)
            return true
        })
        .setContent(content)
        .run()
}

/** The editor's filesystem (`FileSystem`'s storage, `editor.storage.persistence`),
 *  or undefined in an editor made without one. */
export function persistenceOf(editor: Editor): FileSystemStorage | undefined {
    return (editor.storage as unknown as Record<string, unknown>).persistence as FileSystemStorage | undefined
}

/** The open note's vault path (normalized), or null when no file is open
 *  or the editor has no filesystem. */
export function openNotePath(editor: Editor): string | null {
    const path = persistenceOf(editor)?.options.filepath
    return path ? normalizePath(path) : null
}

export const FileSystem = Extension.create<FileSystemOptions>({
    name: 'persistence',

    addOptions() {
        return {
            fs: undefined,
            filepath: undefined,
            autoSave: false,
        }
    },

    // All mutable per-editor state lives in storage: it's the one object Tiptap
    // guarantees is shared across every lifecycle hook *and* reachable as
    // `editor.storage.persistence`, which the toolbar uses to drive file loads.
    addStorage(): FileSystemStorage {
        const listeners = new Set<(event: FileEvent) => void>()
        const unsavedListeners = new Set<() => void>()
        unsavedOf.set(listeners, unsavedListeners)
        // The object returned here is not necessarily the one hooks see as
        // `this.storage`, so the early calls reach the real methods through
        // this closure rather than through the object.
        let methods!: Pick<FileSystemStorage, 'flushPendingSave' | 'save' | 'refresh' | 'writeCodeFile' | 'loadFile' | 'close'>
        let installed!: () => void
        const ready = new Promise<void>((resolve) => (installed = resolve))
        return {
            options: this.options,
            saveTimeout: null,
            loadingFile: false,
            codeView: null,
            codeHost: null,
            // Real implementations are installed in onCreate (they need the
            // live editor), which Tiptap runs a tick after construction; a
            // call before then waits for it rather than doing nothing.
            flushPendingSave: () => ready.then(() => methods.flushPendingSave()),
            save: () => ready.then(() => methods.save()),
            refresh: () => ready.then(() => methods.refresh()),
            writeCodeFile: (write) => ready.then(() => methods.writeCodeFile(write)),
            dirty: false,
            codeDirty: false,
            unsaved() {
                return this.dirty || this.codeDirty
            },
            watchUnsaved: (listener) => {
                unsavedListeners.add(listener)
                return () => unsavedListeners.delete(listener)
            },
            saving: 0,
            autoSave: () => !!this.options.autoSave,
            autoSaveDecided: () => Promise.resolve(!!this.options.autoSave),
            autoSaveKnown: () => true,
            switching: 0,
            codeEditedAt: 0,
            codeSaveScheduled: () => false,
            codeSaveWithheld: false,
            codeMerged: () => null,
            hold: () => {},
            heldKeys: [],
            heldClick: null,
            heldPress: null,
            heldFor: null,
            refuseOpen: null,
            loads: 0,
            joiningFromField: false,
            fieldClaimed: false,
            noteFocusLost: false,
            holdFocus: null,
            version: null,
            documentVersion: 0,
            loadFile: (path, options) => ready.then(() => methods.loadFile(path, options)),
            close: (options) => ready.then(() => methods.close(options)),
            // Live from the start: plugin views (the toolbar) are built before
            // `onCreate` runs, and subscribe as they are built.
            subscribe: (listener) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
            write: () => {},
            listeners,
            leaving: new Set(),
            install: (real) => {
                methods = real
                installed()
            },
        }
    },

    addProseMirrorPlugins() {
        // The save key (`keys.save`, ⌘S): the note written now (with autosave
        // off, the way to save; on, a pending save sooner). Taken on the
        // editor's root in the capture phase, not in ProseMirror's keydown:
        // in a code block (or a code file's view) the key goes to
        // CodeMirror, which ProseMirror never hears, and the browser's own
        // Save Page would run. The key is read at each press (keys.ts).
        const editor = this.editor
        const storage = this.storage as FileSystemStorage
        return [
            // While a file is being switched to, keys, typing, pastes and
            // drops go nowhere (see `loadFile`).
            new Plugin({
                key: new PluginKey('switchGuard'),
                // Keys typed while a file is switched to are kept, from the
                // note, a file shown as code or the toolbar's field (where
                // the focus is just after "Create new file"), and typed into
                // the file once it is open: none dropped, none into the file
                // being left.
                view: (view) => {
                    // A click in the note while held: where it was, for the
                    // keys after it (live mode holds while a joined note's
                    // live document is attached, and a commenter's note
                    // takes no focus until then: its keys go to the body).
                    const onDown = (event: MouseEvent) => {
                        if (storage.switching <= 0 || !view.dom.contains(event.target as Node)) return
                        // A press on a control drawn in the note (not its
                        // text) is kept and pressed again when the hold is
                        // over. Let through, it acted on the note as it was
                        // then: a joined note's live session, once ready,
                        // reads its document in whole and draws every block
                        // again, so a task's box ticked meanwhile was
                        // unticked, a callout's fold or a code block's field
                        // lost what the press did (final-task-ticked-edit).
                        const press = heldPressOf(view, event)
                        if (press) {
                            event.preventDefault()
                            event.stopPropagation()
                            storage.heldPress = press
                            storage.heldClick = null
                            return
                        }
                        storage.heldClick = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null
                    }
                    // The rest of a kept press goes nowhere either (a click
                    // on a checkbox ticks it whatever its mousedown did).
                    const onUp = (event: MouseEvent) => {
                        const press = storage.heldPress
                        if (!press || press.replaying || !press.target.contains(event.target as Node)) return
                        event.preventDefault()
                        event.stopPropagation()
                    }
                    const isChromeField = (target: Node | null) => !!target && chromeOutside(editor).some((part) => part.contains(target)) && !!(target as Element).closest?.('input, textarea, [contenteditable="true"]')
                    // The person going to a text field of the chrome while
                    // held: its keys are the field's (above).
                    const onFocusOut = (event: FocusEvent) => {
                        if (storage.switching > 0 && !event.relatedTarget) storage.noteFocusLost = true
                    }
                    view.dom.addEventListener('focusout', onFocusOut)
                    const onClaim = (event: Event) => {
                        if (storage.switching <= 0 || !isChromeField(event.target as Node | null)) return
                        if (event.type === 'focusin' && event.target === storage.holdFocus) return
                        storage.fieldClaimed = true
                    }
                    const onKey = (event: KeyboardEvent) => {
                        if (storage.switching <= 0) return
                        // A word step (Ctrl+←/→, Alt on a Mac; Shift to select)
                        // is a caret key too (the acceptance pass:
                        // Ctrl+Shift+← then a word typed went in after it).
                        const wordStep = (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && (event.ctrlKey || event.altKey) && !event.metaKey
                        if (!wordStep && (event.ctrlKey || event.metaKey || event.altKey)) return
                        // Keys meant for the note: in it, in a file shown as
                        // code, or in the toolbar's field. Not another input
                        // of the editor's (the file tree's rename, a comment's
                        // composer), which takes its own keys.
                        const target = event.target as Node | null
                        // On the page's body: the note's when the person clicked
                        // into it, or when it had the focus and lost it to the
                        // hold (a joined note made not editable until its live
                        // document is in: Chromium drops the focus then, and the
                        // keys typed on after Tab went nowhere: critic4-join-keys-tab).
                        const afterClick = target === document.body && (storage.heldClick !== null || storage.noteFocusLost)
                        // In the chrome outside the note, only its text field
                        // (the toolbar's): a button there (the live status,
                        // the save dot) takes its own keys. Kept, Enter on
                        // the live status in the second after sharing (live
                        // mode's hold) opened nothing and was typed into the
                        // note as a new line once the hold ended.
                        // Not once a live session is ready (a joiner's hold
                        // can outlast it by the frames its release waits):
                        // keys typed into the palette then are the palette's
                        // ("Stop editing live" became a heading in the note).
                        const liveReady = !!(editor.storage as unknown as { liveSession?: { session?: { ready?: boolean } | null } }).liveSession?.session?.ready
                        // Nor once the person went to the field during the
                        // hold (a press on it, the focus moved there): the
                        // field takes its keys from then on (a joiner's
                        // click into the title bar typed into the note's
                        // heading: final2-first-click-title-bar). Kept only
                        // where the field had the focus when the hold began
                        // ("Create new file": the name's field, then the
                        // new file's first words).
                        // A share link opened by Enter in the field: while the
                        // field still has the focus, its keys are the field's
                        // (its text gives way to the note's name once joined);
                        // once the focus is in the note (the join put it there,
                        // or Tab or a click moved it) they are the note's, kept
                        // and typed at the caret as a joiner's first keys are
                        // (critic4-join-keys-tab: dropped, they reached
                        // neither).
                        if (storage.joiningFromField && isChromeField(target)) return
                        const chromeField = !liveReady && !storage.fieldClaimed && isChromeField(target)
                        if (!target || !(afterClick || view.dom.contains(target) || !!storage.codeHost?.contains(target) || chromeField)) return
                        // Caret keys too, in the note (End after a click, as a
                        // person does), not in a field.
                        const caretKey = ['End', 'Home', 'ArrowLeft', 'ArrowRight'].includes(event.key) && !(target as Element).closest?.('input, .cm-editor')
                        if (wordStep && !caretKey) return
                        const caretName = wordStep ? (event.key === 'ArrowLeft' ? 'WordLeft' : 'WordRight') : event.key
                        // (Shift held on a caret key: the selection extended, `S:End`.)
                        const key = event.key === 'Enter' ? '\n' : event.key === 'Backspace' ? '\b' : event.key.length === 1 ? event.key : caretKey ? (event.shiftKey ? `S:${caretName}` : caretName) : null
                        if (key === null) return
                        storage.heldKeys.push(key)
                        event.preventDefault()
                        event.stopPropagation()
                    }
                    document.addEventListener('keydown', onKey, true)
                    document.addEventListener('mousedown', onClaim, true)
                    document.addEventListener('focusin', onClaim, true)
                    document.addEventListener('mousedown', onDown, true)
                    document.addEventListener('mouseup', onUp, true)
                    document.addEventListener('click', onUp, true)
                    return {
                        destroy: () => {
                            view.dom.removeEventListener('focusout', onFocusOut)
                            document.removeEventListener('keydown', onKey, true)
                            document.removeEventListener('mousedown', onClaim, true)
                            document.removeEventListener('focusin', onClaim, true)
                            document.removeEventListener('mousedown', onDown, true)
                            document.removeEventListener('mouseup', onUp, true)
                            document.removeEventListener('click', onUp, true)
                        },
                    }
                },
                // A kept press's block carried through every change while
                // held: the joined note read in, the others' changes after.
                appendTransaction: (transactions) => {
                    const press = storage.heldPress
                    if (press) for (const tr of transactions) mapHeldPress(press, tr)
                    return null
                },
                props: {
                    handleKeyDown: () => storage.switching > 0,
                    handleTextInput: () => storage.switching > 0,
                    handlePaste: () => storage.switching > 0,
                    handleDrop: () => storage.switching > 0,
                    handleDOMEvents: {
                        beforeinput: (_view, event) => {
                            if (storage.switching > 0) event.preventDefault()
                            return storage.switching > 0
                        },
                    },
                },
            }),
            new Plugin({
                key: new PluginKey('saveKey'),
                view: (view) => {
                    const root = (view.dom.closest('.ezco-mde') as HTMLElement | null) ?? view.dom.parentElement ?? view.dom
                    // On the document, for the editor's root and its chrome
                    // outside it (the toolbar's field, the save dot and the
                    // live status in a title bar: the dot takes the focus
                    // back when its menu closes), so the browser's Save Page
                    // never opens there instead.
                    const onKey = (event: KeyboardEvent) => {
                        if (event.defaultPrevented || !matchesKey(keyFor(editor, 'keys.save'), event)) return
                        const target = event.target as Node | null
                        if (!target || !(root.contains(target) || chromeOutside(editor).some((part) => part.contains(target)))) return
                        if (!storage.options.fs || !storage.options.filepath) return
                        event.preventDefault()
                        void storage.save()
                    }
                    document.addEventListener('keydown', onKey, true)
                    return { destroy: () => document.removeEventListener('keydown', onKey, true) }
                },
            }),
        ]
    },

    onCreate() {
        const editor = this.editor
        const storage = this.storage as FileSystemStorage
        // Keep storage.options pointing at the live options object so the
        // toolbar can read/update `filepath` through it.
        storage.options = this.options
        // Autosave: the host's option is the default, the reader's choice
        // (`files.autosave`, the save indicator's menu) wins where made.
        // Read through the storage, not an import: settings.ts imports this.
        // The host's option is the setting's default, so `get` and what is
        // in effect agree.
        const settings = (editor.storage as unknown as { settings?: { setHostDefault?: (path: 'files.autosave', value: boolean) => void; get?: (path: 'files.autosave') => boolean; subscribe?: (listener: () => void) => () => void } }).settings
        settings?.setHostDefault?.('files.autosave', !!this.options.autoSave)
        storage.autoSave = () => (settings?.get ? !!settings.get('files.autosave') : !!this.options.autoSave)

        const editableEl = () => editor.view.dom as HTMLElement

        /** The version log `path` is read and written through, or none: a
         *  path the log does not keep (a hidden one: the settings files
         *  under `.settings/`) is a plain file of `fs`, log or not. */
        const logFor = (path: string): FileVersions | undefined => {
            const versions = storage.options.versions
            return versions && versions.keeps(path) ? versions : undefined
        }

        const emit = (event: FileEvent) => {
            for (const listener of storage.listeners) listener(event)
        }
        // The settings (settings.ts), reached through the storage: settings.ts
        // imports this file.
        const settingsOfEditor = () => (editor.storage as unknown as { settings?: { isSettingsFile?: (path: string) => boolean; parses?: (path: string, text: string) => boolean; config?: { reload(): Promise<void> } | null } }).settings
        // The code view's pending write, saving as you type.
        let codeSave: ReturnType<typeof setTimeout> | null = null
        storage.codeSaveScheduled = () => codeSave !== null
        // What the code view's file held when last read, written or taken in
        // (`codeBase`), and the person's edits since (`codeEdits`): so a
        // change to the file from elsewhere (a setting chosen from the
        // chrome writes the settings file open here) is taken in *under*
        // edits not yet saved, rather than lost to their next save or
        // overwriting them. Null: not known (nothing read yet).
        let codeBase: string | null = null
        let codeEdits: ChangeSet | null = null
        // One writer at a time for the file shown as code: the view's saves
        // (`writeCode`) and a write of the same file from elsewhere
        // (`writeCodeFile`: the settings) go one after another on this
        // chain. With two writers unordered, the settings file lost a
        // choice (the view's older text landing after it) or a typed line
        // (the choice's text, read before the line was written, landing
        // after it).
        let codeChain: Promise<unknown> = Promise.resolve()
        const onCodeChain = <T>(task: () => Promise<T>): Promise<T> => {
            const next = codeChain.then(task, task)
            codeChain = next.catch(() => {})
            return next
        }
        // The settings are read from a file, a moment after the editor is
        // made: until then `autoSave()` says the host's default, not the
        // reader's choice. A write as you type waits for them (`decided`).
        const settingsReady = (editor.storage as unknown as { settings?: { ready?: Promise<void> } }).settings?.ready
        let settingsRead = !settingsReady
        void settingsReady?.then(() => (settingsRead = true), () => (settingsRead = true))
        /** Whether to write as you type, once the reader's choice is known. */
        const decided = async (): Promise<boolean> => {
            if (!settingsRead) await settingsReady!.catch(() => {})
            return storage.autoSave()
        }
        storage.autoSaveDecided = decided
        storage.autoSaveKnown = () => settingsRead
        const notifyUnsaved = () => {
            for (const listener of unsavedOf.get(storage.listeners) ?? []) listener()
        }
        // Every write of the open file goes through here: in order (a later
        // save never lands before an earlier one), announced when it lands,
        // and awaitable as a whole by `flushPendingSave`.
        let writing: Promise<void> = Promise.resolve()
        // Live mode's say over writes (live/live.ts), taken now: a save that
        // lands as the editor is destroyed finds the editor's storage gone.
        const liveMode = (editor.storage as unknown as Record<string, { live?: boolean; canSave?: () => boolean; unsavable?: () => string | null; isRender?: (head: { id: string; author?: string | null }) => boolean } | undefined>).liveSession
        // ==============================================================
        // Line endings, and the newline a file ends with
        // ==============================================================
        //
        // markdown-it's `normalize` turns every CRLF into LF on parse, so a
        // note read with CRLF line endings was written back with LF, every
        // line of it changed; and the serializer writes no newline after
        // the last block, so a note that ended with one (most files do)
        // lost it on its first save, an edit undone included. The editor
        // works in LF without a final newline; the file keeps what it was
        // read with (each read of a prose file goes through `readNote`): a
        // note read with a CRLF in it is written with CRLF, and one read
        // ending with newlines ends with them again. Kept here, not in the
        // serializer, since only the file has these: the document, a copy,
        // an edit's offsets are all LF without the ending.
        // A file of mixed endings is written all CRLF; one with only lone
        // `\r` endings (old Mac) is read as LF and written LF.
        const endings = new Map<string, { crlf: boolean; tail: string }>()
        const withEndings = (path: string, content: string) => {
            const read = endings.get(normalizePath(path))
            if (!read) return content
            const ended = read.tail && !content.endsWith('\n') ? content + read.tail : content
            return read.crlf ? ended.replace(/\r?\n/g, '\r\n') : ended
        }

        // Counted from the moment a save is asked for, not when its turn on
        // the chain comes: between two queued saves nothing was counted, so
        // the dot said "Saved" with writes still waiting (a reload then lost
        // them; seen on a slow disk with a save per round).
        const save = (fs: VfsInterface, path: string, unended: string) => {
            storage.saving++
            return (writing = writing.then(async () => {
                try {
                    const content = withEndings(path, unended)
                    // A live note holding a newer schema's content (a peer's block
                    // or mark this editor does not know) would lose it as
                    // Markdown: not written (live/sync-plugin.ts, `canSave`).
                    if (liveMode?.canSave && !liveMode.canSave()) {
                        // Another replica writes a live note, and a reader or a
                        // commenter writes none: nothing to say. Content of a
                        // newer schema would be lost: that is said.
                        if (liveMode.unsavable?.() === 'schema') console.warn(`[Filesystem] Not saving ${path}: it holds content of a newer schema, which Markdown would lose`)
                        return
                    }
                    const versions = logFor(path)
                    if (versions) {
                        // A live note's file is written by one replica at a
                        // time, each write the CRDT's render, and the writer
                        // moves (the sharer leaves the note a while: a peer
                        // that may edit writes it then). The version a writer
                        // loaded is then behind the one the last writer put
                        // (it came by the share's sync and was not taken in:
                        // the note's text is the CRDT's). That is no
                        // conflict: the CRDT holds the last writer's words
                        // too, so its render goes on the head. Put on the
                        // version loaded, the write was refused (a conflict
                        // copy in the share), the file as the last writer had
                        // it replaced the note, and the live session sent
                        // that as an edit, deleting every word typed since on
                        // every side (acc2-a-5b-edit).
                        //
                        // Only a render, though: a head written outside live
                        // mode (an editor not live, a tool) holds words the
                        // CRDT has not. Its bytes are kept as a conflict copy
                        // first, said by the notice (`kept: 'theirs'`), then
                        // the render goes on top: nothing lost, as a refused
                        // save keeps its own words.
                        let result
                        if (liveMode?.live) {
                            const isRender = (head: { id: string; author?: string | null }) => head.id === storage.version || !!liveMode.isRender?.(head)
                            const head = await versions.head(path).catch(() => null)
                            if (head && !isRender(head)) {
                                // Named by the version alone, so two replicas
                                // keeping the same head make the same copy.
                                const copy = conflictCopyName(path, { id: head.id })
                                if (!(await versions.head(copy).catch(() => null))) await versions.put(copy, null, await versions.read(head))
                                emit({ type: 'conflict', path, copy, kept: 'theirs' })
                            }
                            // Named inside the log's lock: a head moved since
                            // (another writer for a moment, as the liveness
                            // window moves the writing) is taken when it is a
                            // render, with no conflict copy made for it.
                            result = await versions.put(path, (now) => (now && (now.id === head?.id || isRender(now)) ? now.id : (head?.id ?? null)), content)
                        } else {
                            result = await versions.put(path, storage.version, content)
                        }
                        if (result.ok === false) return conflicted(fs, path, unended, result.conflict.path)
                        storage.version = result.version.id
                    } else {
                        await fs.writeFile(path, content)
                        onDisk.set(normalizePath(path), content.replace(/\r\n?/g, '\n'))
                    }
                    emit({ type: 'save', path })
                } catch (error) {
                    console.error(`[Filesystem] Failed to save content to ${path}:`, error)
                    // The words are still only in the window: the note is
                    // unsaved again (the flag was cleared when the save
                    // set out), so its tab keeps its mark, the next edit
                    // tries again, and closing asks first. Only for the
                    // note that is open still: another's failed save is
                    // not this document's state.
                    if (storage.options.filepath && normalizePath(storage.options.filepath) === normalizePath(path)) {
                        storage.dirty = true
                        for (const listener of [...(unsavedOf.get(storage.listeners) ?? [])]) listener()
                    }
                    // The person is told, not only the console: with a
                    // host, a line over the note that stays (host.ts).
                    saveFailed(editor, error)
                } finally {
                    storage.saving--
                }
            }))
        }

        /** A save of `path` was refused: its file changed since it was loaded.
         *  The edits are in the conflict copy (the latest of them, if typing
         *  went on) and the note takes the file as it now is. */
        const conflicted = async (fs: VfsInterface, path: string, saved: string, copy: string) => {
            // An editor gone meanwhile (a save landing after it was closed)
            // has no note to show the conflict in; the copy is the log's.
            if (editor.isDestroyed) return
            const open = storage.options.filepath === path && !storage.codeView
            let latest = open ? getMarkdown(editor) : saved
            if (latest !== saved) await fs.writeFile(copy, latest).catch((e) => console.error(e))
            emit({ type: 'conflict', path, copy })
            // A live note's text is the CRDT's: the file is never taken in
            // over it (that would be sent to every peer as an edit).
            if (!open || liveMode?.live) return
            const head = await readNote(fs, path).catch(() => null)
            if (!head || storage.options.filepath !== path || storage.codeView) return
            // Typing went on while the file was read: the copy gets those
            // keystrokes too, so nothing typed is in neither place.
            const now = getMarkdown(editor)
            if (now !== latest) {
                latest = now
                await fs.writeFile(copy, latest).catch((e) => console.error(e))
                if (storage.options.filepath !== path || storage.codeView) return
            }
            if (storage.saveTimeout !== null) clearTimeout(storage.saveTimeout)
            storage.saveTimeout = null
            storage.dirty = false
            takeExternal(path, head)
        }

        /** A note's text as last read or written here (LF), by path: with
         *  no version log, what tells `refresh` whether the file changed. */
        const onDisk = new Map<string, string>()

        /** The note's text and the version it is, read together when there is
         *  a version log. */
        const readNote = async (fs: VfsInterface, path: string): Promise<{ content: string; version: string | null }> => {
            const versions = logFor(path)
            const note = async () => {
                if (!versions) return { content: await fs.readFile(path), version: null }
                const head = await versions.head(path)
                if (!head) throw Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: 'ENOENT' })
                return { content: new TextDecoder().decode(await versions.read(head)), version: head.id }
            }
            const read = await note()
            // Its line endings and final newlines noted for the writes
            // (above), and the text given as the editor holds it, so
            // comparing it with the document (`takeExternal`) compares the
            // words.
            const content = read.content.replace(/\r\n?/g, '\n')
            endings.set(normalizePath(path), { crlf: read.content.includes('\r\n'), tail: /\n*$/.exec(content)![0] })
            onDisk.set(normalizePath(path), content)
            return { ...read, content }
        }

        /** Show `note` (read from the open file) in place of what is shown,
         *  keeping the caret. A file that differs from the document only at
         *  its end (the newline a file ends with, a paragraph not yet
         *  written in) is the same note: taking it would only move the
         *  caret and drop that paragraph. */
        const takeExternal = (path: string, note: { content: string; version: string | null }) => {
            storage.version = note.version
            if (note.content.trimEnd() === getMarkdown(editor).trimEnd()) return
            const { from, to } = editor.state.selection
            storage.loadingFile = true
            try {
                setDocument(editor, note.content)
                const end = editor.state.doc.content.size
                editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) })
            } finally {
                storage.loadingFile = false
            }
            emit({ type: 'load', path })
        }
        storage.write = (fs, path, content) => void save(fs, path, content)

        // Tear down the swapped-in code editor and restore the rich-text editor.
        const hideCodeEditor = () => {
            if (codeSave) clearTimeout(codeSave)
            codeSave = null
            codeBase = null
            codeEdits = null
            storage.codeView?.destroy()
            storage.codeView = null
            if (storage.codeDirty) {
                storage.codeDirty = false
                notifyUnsaved()
            }
            storage.codeHost?.remove()
            storage.codeHost = null
            const editable = editableEl()
            editable.style.display = ''
            editable.closest('.ezco-mde')?.classList.remove('ezco-mde--code-file')
        }

        // Swap the rich-text editor out for a standalone code editor. The
        // codeblock's own search toolbar is hidden (`toolbar: false`) — the
        // markdown-editor's toolbar stays in control of open/save — so the
        // document area simply appears to swap from rich text to code.
        const showCodeEditor = (content: string, language: string, fs: VfsInterface, filepath: string) => {
            const editable = editableEl()
            const parent = editable.parentElement
            // Empty the now-hidden rich-text document so doc-derived chrome —
            // e.g. the outline sidebar — reflects the code file (no Markdown
            // headings) instead of the previously open file. (Gated by
            // `loadingFile`, so it schedules no save.)
            setDocument(editor, '')
            // Rebuilt fresh on each load: a CodeMirror instance is configured
            // for one language/file and can't cleanly hot-swap them.
            storage.codeView?.destroy()
            storage.codeHost?.remove()
            if (codeSave) clearTimeout(codeSave)
            codeSave = null
            codeBase = null
            codeEdits = null
            storage.codeDirty = false
            storage.codeSaveWithheld = false

            const host = document.createElement('div')
            host.className = 'ezco-mde-code-host'
            // Match the surrounding editor's theme. The host lives *outside* the
            // themed editable, so copy the editor's resolved `data-theme` onto it
            // — that way both the codeblock's own theme AND consumer styles keyed
            // on `[data-theme="dark"]` (e.g. a dark code surface) apply here too.
            const themed = editable.closest('[data-theme]') as HTMLElement | null
            const themeAttr = themed?.getAttribute('data-theme')
            if (themeAttr === 'dark' || themeAttr === 'light') {
                host.setAttribute('data-theme', themeAttr)
            }
            const dark = isDarkMode(editable)
            // Match the embedded codeblocks' defaults: soft-wrap on, and the code
            // font nudged 2px below the prose size (monospace reads larger at an
            // equal px). Measured before the editable is hidden, below.
            const baseFontPx = parseFloat(getComputedStyle(editable).fontSize) || 0
            const settings = baseFontPx
                ? { lineWrap: true, fontSize: Math.max(baseFontPx - 2, 1) }
                : { lineWrap: true }
            // Flag the wrapper so the (now-redundant) block-action gutter is
            // hidden — a full-file code editor brings its own line-number gutter.
            editable.closest('.ezco-mde')?.classList.add('ezco-mde--code-file')
            if (parent) parent.insertBefore(host, editable)
            else editable.before(host)
            editable.style.display = 'none'

            // What the host adds for this file (by its path), when it arrives.
            const more = new Compartment()
            storage.codeView = new EditorView({
                state: EditorState.create({
                    doc: content,
                    extensions: [
                        basicSetup,
                        more.of([]),
                        EditorView.updateListener.of((update) => {
                            if (update.docChanged) storage.documentVersion++
                            // A person's edit (CodeMirror marks those, and
                            // only those, with a user event; a file arriving
                            // or a settings write taken in has none): unsaved
                            // until written, and written after a pause when
                            // saving as you type.
                            let edited = false
                            for (const tr of update.transactions) {
                                if (!tr.docChanged || tr.annotation(syncFromHost)) continue
                                if (tr.annotation(Transaction.userEvent) === undefined) {
                                    // Text from elsewhere (a load, another
                                    // view of the file): the base is no
                                    // longer known until the next event.
                                    codeBase = null
                                    codeEdits = null
                                    continue
                                }
                                edited = true
                                if (codeBase !== null) codeEdits = codeEdits ? codeEdits.compose(tr.changes) : tr.changes
                            }
                            if (!edited) return
                            storage.codeEditedAt = Date.now()
                            if (!storage.codeDirty) {
                                storage.codeDirty = true
                                notifyUnsaved()
                            }
                            if (codeSave) clearTimeout(codeSave)
                            codeSave = null
                            saveCodeSoon(update.view)
                        }),
                        codeblock({
                            content,
                            fs,
                            // The codeblock owns the file: it reads it (an image or
                            // bytes that are not text are shown, not decoded), wires
                            // its language server (a `RemoteLspProvider` such as
                            // rust-analyzer over wRPC is requested per file), and
                            // writes it back only when edited, with `didSave` for
                            // on-save diagnostics. Autosave follows this editor's.
                            filepath,
                            language: language as ExtensionOrLanguage,
                            toolbar: false,
                            dark,
                            // Never the codeblock's own autosave: it is fixed
                            // when the view is made, and the reader may turn
                            // "Save as you type" on or off with the file open
                            // (from the dot, the palette, or the settings
                            // file itself). The update listener above saves
                            // as the setting says at each edit.
                            settings: { ...settings, autosave: false },
                            versions: storage.options.versions,
                        }),
                    ],
                }),
                parent: host,
            })
            storage.codeHost = host
            // The text it was made with is the file's, as read: the base until
            // codeblock's own load (when it makes one) says again.
            codeBase = content
            codeEdits = null
            // The code view's lifecycle is the open file's.
            const codeView = storage.codeView
            const extra = storage.options.extensionsFor?.(filepath, editor)
            if (extra) {
                Promise.resolve(extra)
                    .then((extensions) => {
                        if (storage.codeView === codeView) codeView.dispatch({ effects: more.reconfigure(extensions) })
                    })
                    .catch((error) => console.warn(`[Filesystem] Nothing more for ${filepath}:`, error))
            }
            onFileEvent(codeView, (event) => {
                if (storage.codeView !== codeView) return
                // Read afresh (or closed): nothing unsaved, the file's text the
                // base. (A save sets them in `writeCode`, from the text it
                // wrote, not the view's text when the write lands.)
                if (event.type === 'load' || event.type === 'close') {
                    storage.codeDirty = false
                    notifyUnsaved()
                    codeBase = event.type === 'close' ? null : codeView.state.doc.toString()
                    codeEdits = null
                }
                emit(event)
            })
        }

        // Replace the document *without it counting as a user edit*, so a
        // programmatic load never schedules an autosave (a load isn't a change
        // to the file — it *is* the file). The update is still emitted so other
        // listeners (e.g. a live-preview pane) react; only this extension's own
        // onUpdate is gated, via `loadingFile`. That gating is what stops the
        // load from scheduling a save against the file being navigated away
        // from — the source of the cross-file overwrite.
        //
        // Non-prose files (.ts, .json, …) swap the rich-text editor out for a
        // standalone code editor (`showCodeEditor`); prose files tear it down
        // and parse as Markdown as before.
        // The very first load is the initial mount (already at the top); every
        // load after it is a file *switch*, so reset the scroll to the top of the
        // new file rather than inheriting the previous file's scroll offset.
        let didInitialLoad = false
        // Every load takes a ticket; only the latest may put its file in the
        // editor, so the last file asked for is the one shown, whichever
        // read ends last (the first file's, say, overtaken by an open).
        let latestLoad = 0
        const loadContent = (content: string, focus = storage.options.focusOnLoad !== false) => {
            storage.dirty = false
            storage.loadingFile = true
            // The note's first text (below), where its caret starts.
            let first: number | null = null
            try {
                const path = storage.options.filepath
                const fs = storage.options.fs
                if (path && fs && !isProseFile(path)) {
                    showCodeEditor(content, languageForPath(path), fs, path)
                } else {
                    hideCodeEditor()
                    setDocument(editor, content)
                    // The caret starts at the note's first text: its first
                    // textblock that is not code. Replacing the document
                    // leaves it at the end, and the note focused on mount
                    // (`autofocus`, a frame later, scrolling to its
                    // selection) then scrolled the page to the note's end,
                    // where typing went. Not in a code block: a caret there
                    // reaches its node view's `setSelection`, which focuses
                    // the block's field; nor in the front matter. A note of
                    // code alone keeps the selection it has.
                    editor.state.doc.descendants((child, pos) => {
                        if (first !== null || child.type.spec.code) return false
                        if (!child.isTextblock) return true
                        first = pos + 1
                        return false
                    })
                    if (first !== null) editor.commands.setTextSelection(first)
                }
            } finally {
                storage.loadingFile = false
            }
            // A code file is loaded when its codeblock says so.
            const loaded = storage.options.filepath
            if (loaded && !storage.codeView) emit({ type: 'load', path: loaded })
            if (didInitialLoad) {
                scrollEditorToTop(editor.view.dom as HTMLElement)
                // Move the caret to the freshly-opened file's first text (focus
                // follows from the toolbar into the document), unless opted out.
                // Not 'start': in a note that starts with a code block that is
                // inside the block, and its node view's `setSelection` gave
                // the block's field the focus (typing went into it). A note of
                // code alone is not focused: the focus stays where it was.
                if (focus) {
                    if (storage.codeView) storage.codeView.focus()
                    else if (first !== null) editor.commands.focus(first, { scrollIntoView: false })
                }
            }
            didInitialLoad = true
        }

        /** The code view's unsaved edits written after a pause in the typing,
         *  while autosave is on (or not yet known). */
        const saveCodeSoon = (view: EditorView) => {
            if (codeSave || (settingsRead && !storage.autoSave())) return
            codeSave = setTimeout(() => {
                codeSave = null
                void decided().then((auto) => {
                    if (!auto || storage.codeView !== view) return
                    // A settings file is written as you type only
                    // while it parses: a key half typed (`s`
                    // before its `:`) once went to the file at
                    // the pause, the settings said "not read"
                    // while one typed, and a choice from the
                    // chrome then met a broken file. ⌘S, and
                    // leaving the file, still write what is
                    // there (a person's text is never dropped),
                    // and a file so saved says so (settings.ts).
                    const path = storage.options.filepath
                    const settings = settingsOfEditor()
                    storage.codeSaveWithheld = !!(path && settings?.isSettingsFile?.(path) && settings.parses && !settings.parses(path, view.state.doc.toString()))
                    if (!storage.codeSaveWithheld) void writeCode(view)
                })
            }, CODE_AUTOSAVE_MS)
        }
        // Autosave on again (a choice of "off" that could not be written, or
        // one taken back) takes up what was typed while it was off.
        // (`subscribe` ends with the settings, which end with the editor.)
        settings?.subscribe?.(() => {
            if (storage.codeView && storage.codeDirty && storage.autoSave()) saveCodeSoon(storage.codeView)
        })
        /**
         * Write the code view's edits, on the chain. The text written is the
         * base from here; edits typed while it is written are the edits
         * since (still unsaved). A settings file written is read again on
         * the same chain, so the settings follow it (where OPFS cannot be
         * watched, as in Firefox, they would not) and no other write of it
         * comes between.
         */
        const writeCode = (view: EditorView): Promise<void> =>
            onCodeChain(async () => {
                if (storage.codeView !== view) return
                const path = storage.options.filepath
                const fs = storage.options.fs
                // A file with no log of versions (a settings file) has nothing
                // that would see a change made elsewhere since it was read:
                // that change is taken in first, not written over. (One made
                // between this read and the write is still lost.)
                if (fs && path && codeBase !== null && !logFor(path)) await refreshCode(view, fs, path)
                if (storage.codeView !== view) return
                const written = view.state.doc.toString()
                const had = codeBase
                codeBase = written
                codeEdits = null
                try {
                    await persistFile(view)
                } catch {
                    codeBase = had
                }
                if (storage.codeView !== view) return
                storage.codeDirty = codeEdits !== null || view.state.doc.toString() !== written
                if (!storage.codeDirty) storage.codeSaveWithheld = false
                notifyUnsaved()
                if (path && settingsOfEditor()?.isSettingsFile?.(path)) await settingsOfEditor()?.config?.reload()
            })

        /** The hunks of a file's change the view takes under its unsaved
         *  edits `ours` (see `refreshCode`). */
        const takenHunks = (hunks: ReturnType<typeof lineHunks>, ours: ChangeSet | null) => {
            // Never a line the unsaved edits touch: each hunk of the file's
            // change (whole lines that differ) is taken only where no
            // unsaved edit meets it, an end included. A hunk that meets
            // one is left: the person's text stands there, and their next
            // save writes it (the settings follow the file). So the view
            // after is the view before with only the settings' own lines
            // changed (a writer's redoing of lines elsewhere, a comment
            // re-indented, is left where it meets the typing).
            const touched = (hunk: { from: number; to: number }) => {
                let meets = false
                ours?.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
                    if (toA < hunk.from || fromA > hunk.to) return
                    // A new line begun right after the hunk's last line (Enter
                    // at its end, then typing), or ended right before its
                    // first, leaves the hunk's lines as they were.
                    const text = inserted.toString()
                    if (fromA === toA && fromA === hunk.to && text.startsWith('\n')) return
                    if (fromA === toA && fromA === hunk.from && text.endsWith('\n')) return
                    meets = true
                })
                return meets
            }
            return hunks.filter((hunk) => !touched(hunk))
        }

        /** The view's text were the file to become `text` and be taken in
         *  under the unsaved edits (`refreshCode`'s merge, not applied), or
         *  null with no view or no base known: for a writer that must check
         *  the result before writing (the settings: a choice whose group the
         *  unsaved lines already hold would stand in the view twice). */
        storage.codeMerged = (text) => {
            const code = storage.codeView
            const base = codeBase
            if (!code || base === null) return null
            const taken = takenHunks(lineHunks(base, text), codeEdits)
            if (!taken.length) return code.state.doc.toString()
            const theirs = ChangeSet.of(taken, base.length)
            return (codeEdits ? theirs.map(codeEdits, true) : theirs).apply(code.state.doc).toString()
        }

        /** The file's change taken into the code view under its unsaved
         *  edits (see `refresh`). Runs on the chain, or inside a task on it. */
        const refreshCode = async (code: EditorView, fs: VfsInterface, filepath: string): Promise<void> => {
            // Not before the view has its file: a read begun before the write
            // and landing after it (Firefox's OPFS takes seconds) would put
            // the old text back over this one.
            await whenFileLoaded(code, filepath).catch(() => {})
            const text = await fs.readFile(filepath).then((t) => (typeof t === 'string' ? t : null)).catch(() => null)
            if (text === null || storage.codeView !== code || storage.options.filepath !== filepath) return
            const base = codeBase
            if (base === null) {
                const now = code.state.doc.toString()
                if (!storage.codeDirty && text !== now) code.dispatch({ changes: { from: 0, to: now.length, insert: text }, annotations: [syncFromHost.of(true), Transaction.addToHistory.of(false)] })
                if (!storage.codeDirty) codeBase = text
                return
            }
            if (text === base) return
            const hunks = lineHunks(base, text)
            if (!hunks.length) return
            // Keys typed and not yet read by CodeMirror (a mutation its
            // observer has not taken, a space at a word's end) are read now:
            // a change dispatched over them dropped one (`# round` lost its
            // space, Firefox on a disk profile). Not during a composition.
            for (let waited = 0; code.composing && waited < 3000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
            if (storage.codeView !== code) return
            ;(code as unknown as { observer?: { flush?: () => unknown } }).observer?.flush?.()
            const ours = codeEdits
            const taken = takenHunks(hunks, ours)
            if (!taken.length) return
            const theirs = ChangeSet.of(taken, base.length)
            code.dispatch({ changes: ours ? theirs.map(ours, true) : theirs, annotations: [syncFromHost.of(true), Transaction.addToHistory.of(false)] })
            codeEdits = ours ? ours.map(theirs, false) : null
            // The base is what the view's text was laid on, with the hunks
            // taken (the file may still differ where one was left).
            codeBase = theirs.apply(Text.of(base.split('\n'))).toString()
        }

        storage.writeCodeFile = (write) => {
            const code = storage.codeView
            const { fs, filepath } = storage.options
            if (!code || !fs || !filepath) return write()
            return onCodeChain(async () => {
                await whenFileLoaded(code, filepath).catch(() => {})
                await write()
                await refreshCode(code, fs, filepath)
            })
        }

        /** Those holding the document shown are told it is about to go. */
        const leave = (next: string | null) => {
            for (const listener of [...storage.leaving]) {
                try {
                    listener(next)
                } catch (error) {
                    console.error('[Filesystem] leaving', error)
                }
            }
        }

        const flushPendingSave = () => {
            // Only flush when a save is actually pending — i.e. there are
            // unsaved edits. With nothing queued there's nothing to persist, so
            // we must not write (a redundant re-serialize would needlessly
            // rewrite the file, e.g. normalising a trailing newline).
            //
            // Leaving a file (another opened, the editor closed, the page
            // hidden) writes its unsaved edits whether or not autosave is
            // on: "save as you type" off means no write per keystroke, not
            // that edits are thrown away on the way out (the dot said
            // "Unsaved changes"; leaving dropped them).
            const { fs, filepath } = storage.options
            // Rich-text editor's unsaved edits.
            if (storage.saveTimeout !== null) {
                clearTimeout(storage.saveTimeout)
                storage.saveTimeout = null
            }
            if (fs && filepath && storage.dirty && !storage.codeView) {
                storage.dirty = false
                void save(fs, filepath, getMarkdown(editor))
            }
            // The code view's.
            if (codeSave) clearTimeout(codeSave)
            codeSave = null
            const code = storage.codeView && storage.codeDirty ? writeCode(storage.codeView) : undefined
            return code ? Promise.all([writing, code]).then(() => {}) : writing
        }
        storage.flushPendingSave = flushPendingSave
        // The page going away (a tab closed, a reload): the unsaved edits
        // written, as on leaving a file.
        if (typeof window !== 'undefined') {
            const onHide = () => void flushPendingSave()
            window.addEventListener('pagehide', onHide)
            unhide.set(editor, () => window.removeEventListener('pagehide', onHide))
        }

        storage.save = () => {
            if (storage.codeView) {
                if (codeSave) clearTimeout(codeSave)
                codeSave = null
                return writeCode(storage.codeView)
            }
            if (storage.saveTimeout !== null) {
                clearTimeout(storage.saveTimeout)
                storage.saveTimeout = null
            }
            const { fs, filepath } = storage.options
            if (fs && filepath && storage.dirty) {
                storage.dirty = false
                void save(fs, filepath, getMarkdown(editor))
            }
            // The note's named fences write their own files: with autosave
            // off they wait for this save as the note does (codeblock asks
            // the note's `autoSave` at each edit).
            const fences: Promise<void>[] = []
            for (const el of editor.view.dom.querySelectorAll<HTMLElement>('.cm-editor[data-fence]')) {
                const code = EditorView.findFromDOM(el)
                if (code && unsavedIn(code)) fences.push(persistFile(code))
            }
            return fences.length ? Promise.all([writing, ...fences]).then(() => {}) : writing
        }

        storage.refresh = () =>
            // After any save in flight, so a note's own save is not taken for
            // someone else's change.
            (writing = writing.then(async () => {
                const { fs, filepath } = storage.options
                // A file shown as code takes in its file's change (a setting
                // chosen from the chrome writes the settings file open here)
                // as the host's, not an edit: it marks nothing unsaved and
                // writes nothing back. The file's change (from the text last
                // read to the text now, as one replaced span) is laid under
                // the edits not yet saved, mapped through them, so neither
                // is lost; with no base known, it is taken only when there
                // are no such edits.
                const code = storage.codeView
                if (code && fs && filepath) return onCodeChain(() => refreshCode(code, fs, filepath))
                if (!fs || !filepath || storage.codeView || storage.dirty || storage.saveTimeout !== null) return
                // A live note's text comes from the CRDT (live/live.ts): the
                // file one replica writes back is not taken back in as an edit.
                if ((editor.storage as unknown as Record<string, { live?: boolean } | undefined>).liveSession?.live) return
                const ticket = latestLoad
                // Without a version log, the text the file had when last read
                // or written here says whether it changed. The note itself
                // is no measure: a note whose Markdown is not byte for byte
                // its file's (a fence reading its file, a list marker written
                // anew) was read in again on every change anywhere in the
                // vault (each wakes `refresh`), its caret put back at the
                // start, a click made meanwhile lost (accept-focus-*).
                const known = onDisk.get(normalizePath(filepath))
                const note = await readNote(fs, filepath).catch(() => null)
                // Moved on, or edited, meanwhile: the newer state stands.
                if (!note || ticket !== latestLoad || storage.dirty || storage.options.filepath !== filepath) return
                if (note.version !== null ? note.version === storage.version : note.content === known) return
                // A stroke being drawn in one of the note's doodles: the note
                // is taken once the pen is up. Taking it now may build the
                // doodle's block anew (a list around it read with other
                // attributes), and the new sheet never saw the pen go down:
                // the stroke was dropped. Once up, the stroke is an edit, so
                // the note is unsaved and its save (merged by the log) comes
                // first; the refresh after that takes what is new.
                if (editor.view.dom.querySelector('.ezco-mde-doodle[data-drawing]')) {
                    const again = () => {
                        window.removeEventListener('pointerup', again, true)
                        window.removeEventListener('pointercancel', again, true)
                        // After the sheet's own handler has made the stroke an edit.
                        setTimeout(() => void storage.refresh())
                    }
                    window.addEventListener('pointerup', again, true)
                    window.addEventListener('pointercancel', again, true)
                    return
                }
                takeExternal(filepath, note)
            }))

        storage.close = async (options = {}) => {
            latestLoad++
            const closed = storage.options.filepath
            if (options.discard) {
                if (storage.saveTimeout !== null) clearTimeout(storage.saveTimeout)
                storage.saveTimeout = null
            } else {
                await flushPendingSave()
            }
            if (closed) leave(null)
            storage.loadingFile = true
            try {
                // Destroying the code view drops its pending save with it.
                hideCodeEditor()
                storage.options.filepath = undefined
                setDocument(editor, '')
                storage.dirty = false
            } finally {
                storage.loadingFile = false
            }
            if (closed) emit({ type: 'close', path: closed })
        }

        // While a file is being switched to (the outgoing edits written, the
        // new one read: seconds on a slow disk), the note takes no keys, so
        // nothing typed meanwhile lands in the file being left.
        // (Input is held off by the `switchGuard` plugin, not by
        // `setEditable`: a share may make the note read-only meanwhile, and
        // putting editability back after would undo it.)
        // (The load's own promise is returned, not a wrapper's: a promise
        // that settles a tick later reordered the comments' "open as file"
        // with the note's reload, and the note took the comment's text.)
        storage.hold = (on) => {
            if (on && storage.switching === 0) {
                storage.heldClick = null
                storage.fieldClaimed = false
                storage.noteFocusLost = false
                storage.holdFocus = document.activeElement
            }
            storage.switching = Math.max(0, storage.switching + (on ? 1 : -1))
            if (on || storage.switching > 0) return
            // Let go: the keys kept are typed into what is open now, once
            // the focus has landed there (Tiptap focuses a frame or two
            // later: keys typed until then are still kept, not sent to
            // wherever the focus was, the toolbar's field).
            // Still held (counted once more) until then.
            storage.switching++
            let frames = 0
            const landed = () => {
                const code = storage.codeView
                return code ? code.hasFocus : editor.view.hasFocus()
            }
            const settle = () => {
                if (editor.isDestroyed) return
                if (!landed() && frames++ < 6) {
                    requestAnimationFrame(settle)
                    return
                }
                storage.switching--
                // A hold taken meanwhile (another file being opened) keeps
                // the keys for its own end.
                if (storage.switching > 0) return
                const press = storage.heldPress
                storage.heldPress = null
                if (press) replayPress(editor.view, press)
                if (!storage.heldKeys.length) return
                replay(storage.heldKeys.splice(0))
            }
            requestAnimationFrame(settle)
        }
        const replay = (keys: string[]) => {
            if (editor.isDestroyed) return
            {
                const code = storage.codeView
                if (code) {
                    code.focus()
                    for (const key of keys) {
                        if (key.length > 1) continue // (a caret key: the note's)
                        const { from, to } = code.state.selection.main
                        if (key === '\b') {
                            if (from === to && from > 0) code.dispatch({ changes: { from: from - 1, to }, userEvent: 'delete.backward' })
                            else if (from !== to) code.dispatch({ changes: { from, to }, userEvent: 'delete.backward' })
                        } else code.dispatch(code.state.replaceSelection(key), { userEvent: 'input.type' })
                    }
                    return
                }
                // A note this replica may not edit (a reader's, a commenter's
                // not live) takes no held keys: replayed by dispatch, they went
                // past `editable` into a read-only note ("# tyPlan" for a
                // reader: live.test.ts).
                if (!editor.isEditable || !editor.view.editable) return
                if (!editor.view.hasFocus()) editor.view.focus()
                // Where a click while held put the caret: unless the note holds
                // a selection now (a word double-clicked, a drag, Shift and an
                // arrow while held), carried across the session's reading-in
                // (`keepCaret`) and the others' changes like any selection: the
                // keys are typed over it, once. Set to the press point, they
                // went in before the word selected ("SRharing":
                // critic5-join-keys-over-selection).
                const click = storage.heldClick
                storage.heldClick = null
                if (click !== null && editor.state.selection.empty) {
                    try {
                        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(Math.min(click, editor.state.doc.content.size)))))
                    } catch {
                        // (a position the note no longer has: the caret stays)
                    }
                }
                for (const key of keys) {
                    if (key === BLIND_PARAGRAPH) {
                        // Keys typed blind in the field during a join (an
                        // editor's): a paragraph of their own before the
                        // caret's block, so they do not split the title the
                        // caret starts in.
                        const { $from } = editor.state.selection
                        const paragraph = editor.schema.nodes.paragraph
                        if (!paragraph || $from.depth < 1) continue
                        const at = $from.before($from.depth)
                        const tr = editor.state.tr.insert(at, paragraph.create())
                        editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)))
                        continue
                    }
                    if (key.length > 1) {
                        // A caret key, within the line's block; with Shift, the
                        // selection extended from its anchor. `Word…`: a word
                        // step (Ctrl+←/→; Alt on a Mac), over spaces then a word.
                        const extend = key.startsWith('S:')
                        const name = extend ? key.slice(2) : key
                        const { $head, anchor } = editor.state.selection
                        const start = $head.start()
                        const end = $head.end()
                        const text = $head.parent.textBetween(0, $head.parent.content.size, undefined, '\ufffc')
                        const wordStep = (dir: number) => {
                            let at = $head.parentOffset
                            const word = (i: number) => /[\p{L}\p{N}_]/u.test(text[i] ?? '')
                            if (dir < 0) {
                                while (at > 0 && !word(at - 1)) at--
                                while (at > 0 && word(at - 1)) at--
                            } else {
                                while (at < text.length && !word(at)) at++
                                while (at < text.length && word(at)) at++
                            }
                            return start + at
                        }
                        const to = name === 'End' ? end : name === 'Home' ? start : name === 'WordLeft' ? wordStep(-1) : name === 'WordRight' ? wordStep(1) : name === 'ArrowLeft' ? Math.max(start, $head.pos - 1) : Math.min(end, $head.pos + 1)
                        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, extend ? anchor : to, to)))
                        continue
                    }
                    if (key === '\n') editor.commands.keyboardShortcut('Enter')
                    else if (key === '\b') {
                        // A character before the caret is the browser's to
                        // delete (no command does it); joining blocks is the
                        // keymap's.
                        const { empty, $from } = editor.state.selection
                        if (empty && $from.parentOffset > 0) editor.view.dispatch(editor.state.tr.delete($from.pos - 1, $from.pos))
                        else editor.commands.keyboardShortcut('Backspace')
                    }
                    else editor.view.dispatch(editor.state.tr.insertText(key))
                }
            }
        }
        storage.loadFile = (path: string, options: LoadOptions = {}) => {
            const refuse = storage.refuseOpen
            if (refuse) {
                // Asked first (a read of the share's log), then the load as
                // ever; refused, nothing is held, read or made.
                return refuse(path).then((refused) => {
                    if (refused) throw new Error(refused)
                    return loadHeld(path, options)
                })
            }
            return loadHeld(path, options)
        }
        const loadHeld = (path: string, options: LoadOptions) => {
            storage.hold(true)
            storage.loads++
            const loading = loadFileNow(path, options)
            const done = () => {
                storage.loads--
                storage.hold(false)
            }
            loading.then(done, done)
            return loading
        }
        const loadFileNow = async (path: string, options: LoadOptions = {}) => {
            const { fs } = storage.options
            if (!fs) return
            const ticket = ++latestLoad
            // 1. Persist the outgoing file's unsaved edits to *its* path first,
            //    so they're neither lost nor written to the incoming file, and
            //    wait for them: reopening the same file must read them back.
            await flushPendingSave()
            if (options.create && !(await fs.exists(path))) {
                const parent = dirname(path)
                if (parent && !(await fs.exists(parent))) await fs.mkdir(parent, { recursive: true })
                const versions = logFor(path)
                if (versions) await versions.put(path, null, '')
                else await fs.writeFile(path, '')
            }
            // 2. Read the new file (may reject — let the caller handle it). A
            //    file that is not prose is read by the code view itself.
            const { content, version } = isProseFile(path) ? await readNote(fs, path) : { content: '', version: null }
            if (ticket !== latestLoad) return
            // 3. Whoever holds the outgoing document lets it go first (live
            //    mode's session, which would take the new file for an edit).
            //    Nothing is awaited from here to the swap below.
            leave(path)
            // Keys held for another note (live mode's hold for a joiner's
            // document that had not come when the person opened this one):
            // that note's, dropped, not typed here.
            if (storage.heldFor !== null && storage.heldFor !== path) {
                storage.heldKeys.splice(0)
                storage.heldClick = null
                storage.heldPress = null
            }
            storage.heldFor = null
            storage.version = version
            //    Retarget autosave at the new file *before* swapping content,
            //    and load without scheduling a save.
            storage.options.filepath = path
            loadContent(content, options.focus ?? storage.options.focusOnLoad !== false)
            // Resolves once the file is in the editor, a code file included
            // (its codeblock reads it); rejects if it cannot be opened.
            if (storage.codeView) await whenFileLoaded(storage.codeView, path)
        }

        // Initial load (also a non-editing load → no spurious save).
        const { fs, filepath } = storage.options
        if (fs && filepath) {
            const ticket = ++latestLoad
            // The input held while the first file is read, as for a switch
            // (`loadHeld`): a host's store may take seconds to open (the
            // demo's first open restores a snapshot behind `deferredVfs`,
            // minutes in Firefox's OPFS), and keys typed into the empty
            // note meanwhile were replaced by the file when it came. Kept,
            // they are typed into the note once it is loaded, as a
            // paragraph of their own before its first block: a click into
            // the empty note named no place in the file (mapped, it put the
            // words inside the title's first word).
            storage.hold(true)
            ;(isProseFile(filepath) ? readNote(fs, filepath) : Promise.resolve({ content: '', version: null }))
                .then(({ content, version }) => {
                    if (ticket !== latestLoad) return
                    storage.version = version
                    loadContent(content)
                })
                .catch(error => {
                    console.warn(`[Filesystem] Failed to load content from ${filepath}:`, error)
                })
                .finally(() => {
                    if (storage.heldKeys.length && storage.heldKeys[0] !== BLIND_PARAGRAPH) {
                        storage.heldClick = null
                        storage.heldKeys.unshift(BLIND_PARAGRAPH)
                    }
                    storage.hold(false)
                })
        }
        this.options.bind?.(storage)
        unfollow.set(editor, this.options.follow?.(() => void storage.refresh()) ?? (() => {}))
        storage.install({
            flushPendingSave: storage.flushPendingSave,
            save: storage.save,
            refresh: storage.refresh,
            writeCodeFile: storage.writeCodeFile,
            loadFile: storage.loadFile,
            close: storage.close,
        })
    },

    onUpdate({ transaction }) {
        if (transaction.getMeta(fileReadMeta)) return
        const storage = this.storage as FileSystemStorage
        if (!storage.codeView) storage.documentVersion++
        if (storage.loadingFile) return // programmatic load, not a user edit
        // A code file is shown in the swapped-in code editor, which owns its own
        // (raw) saving; the rich-text editor's autosave must not fire for it.
        if (storage.codeView) return

        const { fs, filepath } = storage.options
        if (!fs || !filepath) return
        storage.dirty = true
        // Off (the reader's choice, once read): nothing written as typed.
        if (storage.autoSaveKnown() && !storage.autoSave()) return

        // Debounced auto-save; before the settings are read, decided when
        // they are (the reader may have turned it off).
        if (storage.saveTimeout !== null) clearTimeout(storage.saveTimeout)
        storage.saveTimeout = setTimeout(async () => {
            storage.saveTimeout = null
            if (!(await storage.autoSaveDecided()) || !storage.dirty || storage.saveTimeout !== null) return
            // Read the filepath *at fire time*, not when the save was scheduled:
            // during the 500ms debounce the active file can change (the user
            // opened another file), and the current document must always be
            // written to the file it currently represents — never the previous
            // one.
            const { fs: currentFs, filepath: currentPath } = storage.options
            if (!currentFs || !currentPath || storage.codeView) return
            storage.dirty = false
            storage.write(currentFs, currentPath, getMarkdown(this.editor))
        }, 500) // debounce by 500ms
    },

    onDestroy() {
        const storage = this.storage as FileSystemStorage
        unfollow.get(this.editor)?.()
        unfollow.delete(this.editor)
        unhide.get(this.editor)?.()
        unhide.delete(this.editor)
        // Edits not yet written when the editor goes (a window closed, a
        // view unmounted) are written, autosave on or off, not dropped.
        if (storage.saveTimeout !== null) {
            clearTimeout(storage.saveTimeout)
            storage.saveTimeout = null
        }
        const { fs: outFs, filepath: outPath } = storage.options
        if (outFs && outPath && storage.dirty && !storage.codeView) {
            storage.dirty = false
            storage.write(outFs, outPath, getMarkdown(this.editor))
        }
        if (storage.codeView) void persistFile(storage.codeView)
        storage.codeView?.destroy()
        storage.codeHost?.remove()
    },
})
