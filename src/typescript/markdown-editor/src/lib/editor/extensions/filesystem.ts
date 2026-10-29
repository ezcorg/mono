import { Editor, Extension } from '@tiptap/core'
import {
    extOrLanguageToLanguageId,
    ExtensionOrLanguage,
    codeblock,
    basicSetup,
    persistFile,
    onFileEvent,
    whenFileLoaded,
    type FileEvent,
    type FileVersions,
} from '@joinezco/codeblock'
import { dirname, normalizePath, type VfsInterface } from '@joinezco/storage'
import { Compartment, EditorState, type Extension as CMExtension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isDarkMode } from './codeblock'
import { scrollContainerOf } from '../ui/layout'
import { keyFor, matchesKey } from '../keys'
import { Plugin, PluginKey } from '@tiptap/pm/state'

// File extensions that open as prose (the normal Markdown editor). Everything
// else opens in a standalone code editor (a @joinezco/codeblock instance that
// swaps in for the rich-text editor), which reads the file itself, shows an
// image or a file that is not text rather than decoding it, and writes the
// file back only when it is edited, instead of it being parsed as Markdown
// (which would mangle code — `#` → headings, ``` fences, etc.).
const PROSE_EXTENSIONS = new Set(['md', 'markdown', 'mdx', 'txt', 'text'])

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
    /** Edits to the prose document not yet written. */
    dirty: boolean
    /** Writes of the open file under way now (the save indicator's
     *  "saving"). */
    saving: number
    /** Whether edits are written as they are made: the reader's choice
     *  (`files.autosave`) where they made one, else the host's `autoSave`. */
    autoSave: () => boolean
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
    /** @internal Hand over the real methods once the editor is created;
     *  calls made before then are waiting for them. */
    install: (methods: Pick<FileSystemStorage, 'flushPendingSave' | 'save' | 'refresh' | 'loadFile' | 'close'>) => void
}

const unfollow = new WeakMap<Editor, () => void>()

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
        // The object returned here is not necessarily the one hooks see as
        // `this.storage`, so the early calls reach the real methods through
        // this closure rather than through the object.
        let methods!: Pick<FileSystemStorage, 'flushPendingSave' | 'save' | 'refresh' | 'loadFile' | 'close'>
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
            dirty: false,
            saving: 0,
            autoSave: () => !!this.options.autoSave,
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
            new Plugin({
                key: new PluginKey('saveKey'),
                view: (view) => {
                    const root = (view.dom.closest('.ezco-mde') as HTMLElement | null) ?? view.dom.parentElement ?? view.dom
                    const onKey = (event: KeyboardEvent) => {
                        if (event.defaultPrevented || !matchesKey(keyFor(editor, 'keys.save'), event)) return
                        if (!storage.options.fs || !storage.options.filepath) return
                        event.preventDefault()
                        void storage.save()
                    }
                    root.addEventListener('keydown', onKey, true)
                    return { destroy: () => root.removeEventListener('keydown', onKey, true) }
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
        const settings = (editor.storage as unknown as { settings?: { setHostDefault?: (path: 'files.autosave', value: boolean) => void; get?: (path: 'files.autosave') => boolean } }).settings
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
        // Every write of the open file goes through here: in order (a later
        // save never lands before an earlier one), announced when it lands,
        // and awaitable as a whole by `flushPendingSave`.
        let writing: Promise<void> = Promise.resolve()
        // Live mode's say over writes (live/live.ts), taken now: a save that
        // lands as the editor is destroyed finds the editor's storage gone.
        const liveMode = (editor.storage as unknown as Record<string, { canSave?: () => boolean; unsavable?: () => string | null } | undefined>).liveSession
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

        const save = (fs: VfsInterface, path: string, unended: string) =>
            (writing = writing.then(async () => {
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
                storage.saving++
                try {
                    if (versions) {
                        const result = await versions.put(path, storage.version, content)
                        if (result.ok === false) return conflicted(fs, path, unended, result.conflict.path)
                        storage.version = result.version.id
                    } else {
                        await fs.writeFile(path, content)
                    }
                    emit({ type: 'save', path })
                } catch (error) {
                    console.error(`[Filesystem] Failed to save content to ${path}:`, error)
                } finally {
                    storage.saving--
                }
            }))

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
            if (!open) return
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
            storage.codeView?.destroy()
            storage.codeView = null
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
                            settings: { ...settings, autosave: storage.autoSave() },
                            versions: storage.options.versions,
                        }),
                    ],
                }),
                parent: host,
            })
            storage.codeHost = host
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
                if (storage.codeView === codeView) emit(event)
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
            try {
                const path = storage.options.filepath
                const fs = storage.options.fs
                if (path && fs && !isProseFile(path)) {
                    showCodeEditor(content, languageForPath(path), fs, path)
                } else {
                    hideCodeEditor()
                    setDocument(editor, content)
                }
            } finally {
                storage.loadingFile = false
            }
            // A code file is loaded when its codeblock says so.
            const loaded = storage.options.filepath
            if (loaded && !storage.codeView) emit({ type: 'load', path: loaded })
            if (didInitialLoad) {
                scrollEditorToTop(editor.view.dom as HTMLElement)
                // Move the caret to the start of the freshly-opened file (focus
                // follows from the toolbar into the document), unless opted out.
                if (focus) {
                    if (storage.codeView) storage.codeView.focus()
                    else editor.commands.focus('start', { scrollIntoView: false })
                }
            }
            didInitialLoad = true
        }

        const flushPendingSave = () => {
            // Only flush when a save is actually pending — i.e. there are
            // unsaved edits. With nothing queued there's nothing to persist, so
            // we must not write (a redundant re-serialize would needlessly
            // rewrite the file, e.g. normalising a trailing newline).
            const { fs, filepath } = storage.options
            const autoSave = storage.autoSave()
            // Rich-text editor's pending save.
            if (storage.saveTimeout !== null) {
                clearTimeout(storage.saveTimeout)
                storage.saveTimeout = null
                if (fs && filepath && autoSave && !storage.codeView) {
                    storage.dirty = false
                    void save(fs, filepath, getMarkdown(editor))
                }
            }
            // The code editor's, which it owns.
            const code = storage.codeView && autoSave ? persistFile(storage.codeView) : undefined
            return code ? Promise.all([writing, code]).then(() => {}) : writing
        }
        storage.flushPendingSave = flushPendingSave

        storage.save = () => {
            if (storage.codeView) return persistFile(storage.codeView)
            if (storage.saveTimeout !== null) {
                clearTimeout(storage.saveTimeout)
                storage.saveTimeout = null
            }
            const { fs, filepath } = storage.options
            if (fs && filepath && storage.dirty) {
                storage.dirty = false
                void save(fs, filepath, getMarkdown(editor))
            }
            return writing
        }

        storage.refresh = () =>
            // After any save in flight, so a note's own save is not taken for
            // someone else's change.
            (writing = writing.then(async () => {
                const { fs, filepath } = storage.options
                if (!fs || !filepath || storage.codeView || storage.dirty || storage.saveTimeout !== null) return
                // A live note's text comes from the CRDT (live/live.ts): the
                // file one replica writes back is not taken back in as an edit.
                if ((editor.storage as unknown as Record<string, { live?: boolean } | undefined>).liveSession?.live) return
                const ticket = latestLoad
                const note = await readNote(fs, filepath).catch(() => null)
                // Moved on, or edited, meanwhile: the newer state stands.
                if (!note || ticket !== latestLoad || storage.dirty || storage.options.filepath !== filepath) return
                if (note.version !== null && note.version === storage.version) return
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

        storage.loadFile = async (path: string, options: LoadOptions = {}) => {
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
            storage.version = version
            // 3. Retarget autosave at the new file *before* swapping content,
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
            ;(isProseFile(filepath) ? readNote(fs, filepath) : Promise.resolve({ content: '', version: null }))
                .then(({ content, version }) => {
                    if (ticket !== latestLoad) return
                    storage.version = version
                    loadContent(content)
                })
                .catch(error => {
                    console.warn(`[Filesystem] Failed to load content from ${filepath}:`, error)
                })
        }
        this.options.bind?.(storage)
        unfollow.set(editor, this.options.follow?.(() => void storage.refresh()) ?? (() => {}))
        storage.install({
            flushPendingSave: storage.flushPendingSave,
            save: storage.save,
            refresh: storage.refresh,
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
        if (!storage.autoSave()) return

        // Debounced auto-save.
        if (storage.saveTimeout !== null) clearTimeout(storage.saveTimeout)
        storage.saveTimeout = setTimeout(() => {
            storage.saveTimeout = null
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
        // Edits made in the last moments before the editor goes (a window
        // closed, a view unmounted) are written, not dropped with the timer.
        if (storage.saveTimeout !== null) {
            clearTimeout(storage.saveTimeout)
            storage.saveTimeout = null
            const { fs, filepath } = storage.options
            if (fs && filepath && !storage.codeView) {
                storage.dirty = false
                storage.write(fs, filepath, getMarkdown(this.editor))
            }
        }
        if (storage.codeView) void persistFile(storage.codeView)
        storage.codeView?.destroy()
        storage.codeHost?.remove()
    },
})
