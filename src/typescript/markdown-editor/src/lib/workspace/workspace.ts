// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The workspace: editors in panes, each pane a group of tabs, the panes
 * split side by side or stacked (m4-tabs-splits.md has the design).
 *
 * The editor is one document and stays one: a workspace is a layout around
 * several, made by the host's own `editor(pane)` factory so they share its
 * vault and services. A pane's tabs are files its one editor switches
 * between (`loadFile`, which writes the file left first), drawn in that
 * editor's toolbar by codeblock's tab strip, the code window's own
 * (`toolbar.tabs`, `EditorTabs`). The tab model (`TabGroup`) and the layout
 * (`Splits`) are injected; `createTabGroup` and `createSplits` are the
 * defaults.
 *
 * Keys (`keys.newTab`, `closeTab`, `nextTab`, `previousTab`, `splitRight`,
 * `splitDown`) are settings read at each press from the pane's editor, and
 * taken on the workspace's element in the capture phase, so they work from
 * the note, a code block, a file shown as code and the toolbar's field
 * alike. `keys: 'native'` (a host whose keys a browser does not keep:
 * eznote) makes ⌘T, ⌘W, ⌘⇧] and ⌘⇧[ the defaults.
 */
import { getFileIcon, DEFAULT_FILE_ICON, type ToolbarTab } from '@joinezco/codeblock'
import { createEditor, type MarkdownEditor, type MarkdownEditorOptions } from '../editor/index'
import { persistenceOf } from '../editor/extensions/filesystem'
import { openToolbarField, type EditorTabs } from '../editor/extensions/toolbar'
import { KEY_PATTERN, keyFor, runKeys, nativeTabKeys, type KeyPath } from '../editor/keys'
import { settingsOf, type SettingPath } from '../editor/settings'
import { bindWorkspace, type WorkspaceTestState } from '../editor/testing'
import { createTabGroup, type TabGroup, type TabGroupInit } from './tabs'
import { createSplits, type LayoutNode, type SplitDirection, type Splits } from './splits'

/** A pane: its tabs, its editor and its element (the head the tab strip
 *  stands in, the body the editor scrolls in). */
export interface WorkspacePane {
    readonly id: string
    readonly tabs: TabGroup
    readonly editor: MarkdownEditor
    readonly element: HTMLElement
}

export interface WorkspaceOptions {
    /** The area the panes fill: give it a size (the panes are placed in it). */
    element: HTMLElement
    /** Each pane's editor's options (the vault, search, files, links...).
     *  The workspace sets `element`, `fs.filepath` and the toolbar's
     *  `filepath`, `tabs`, `autoHide` (off) and, unless given, `mount` (the
     *  pane's head). */
    editor: (pane: { id: string; index: number }) => MarkdownEditorOptions
    /** The first pane's first tab (none: an empty tab). */
    open?: string | null
    /** The tab model of a pane (`createTabGroup` by default). */
    tabs?: (init: TabGroupInit) => TabGroup
    /** The layout (`createSplits` over `element` by default). */
    splits?: (container: HTMLElement) => Splits
    /** `native`: the browser's own tab keys as the defaults (⌘T, ⌘W, ⌘⇧],
     *  ⌘⇧[), for a host whose keys reach the page (eznote). `web` (the
     *  default) keeps the ⌥ ones a web page can take. */
    keys?: 'web' | 'native'
}

export type WorkspaceEvent =
    | { type: 'pane'; pane: WorkspacePane }
    | { type: 'close-pane'; pane: WorkspacePane }
    | { type: 'focus'; pane: WorkspacePane }

export interface Workspace {
    readonly element: HTMLElement
    panes(): readonly WorkspacePane[]
    /** The pane holding the focus, or the last one to. */
    focused(): WorkspacePane
    /** `path` in the focused pane's shown tab, or with `newTab` a new one. */
    open(path: string, options?: { newTab?: boolean; pane?: WorkspacePane }): void
    /** A new empty tab, its field focused with the dropdown open. */
    newTab(pane?: WorkspacePane): void
    /** Close a tab (the shown one by default). The last tab of a pane
     *  closes the pane, unless it is the last pane: that keeps an empty tab. */
    closeTab(id?: string, pane?: WorkspacePane): void
    /** Show the next tab (`1`) or the one before (`-1`), round the end. */
    cycleTab(step: 1 | -1, pane?: WorkspacePane): void
    /** Halve the pane: the new one after it (inline-end for `row`, below for
     *  `column`), an empty tab in it, its field focused with the dropdown open. */
    split(direction: SplitDirection, pane?: WorkspacePane): WorkspacePane
    subscribe(listener: (event: WorkspaceEvent) => void): () => void
    /** What the test surface reads (`editor.storage.testing.state().workspace`). */
    state(): WorkspaceTestState
    destroy(): void
}

const TAB_KEYS: KeyPath[] = ['keys.newTab', 'keys.closeTab', 'keys.nextTab', 'keys.previousTab', 'keys.splitRight', 'keys.splitDown']

let workspaces = 0

export function createWorkspace(options: WorkspaceOptions): Workspace {
    const root = options.element
    const prefix = `ws${++workspaces}`
    root.classList.add('ezco-mde-workspace')
    const splits = (options.splits ?? createSplits)(root)
    const makeTabs = options.tabs ?? createTabGroup
    const panes: WorkspacePane[] = []
    let focusedPane: WorkspacePane | null = null
    let made = 0
    let switching = 0
    let destroyed = false
    const listeners = new Set<(event: WorkspaceEvent) => void>()
    const say = (event: WorkspaceEvent) => {
        for (const listener of [...listeners]) listener(event)
    }
    const div = (className: string) => {
        const element = document.createElement('div')
        element.className = className
        return element
    }

    // ==========================================================================
    // A pane: its tabs, its editor, and the two kept in step
    // ==========================================================================

    function makePane(path: string | null, beside?: { pane: WorkspacePane; direction: SplitDirection }): WorkspacePane {
        const id = `${prefix}-pane-${++made}`
        const tabs = makeTabs({ id })
        const element = div('ezco-mde-pane')
        const head = div('ezco-mde-pane-head')
        const body = div('ezco-mde-pane-body')
        const host = div('ezco-mde-pane-editor')
        body.appendChild(host)
        element.append(head, body)
        element.dataset.pane = id
        splits.add(id, element, beside ? { group: beside.pane.id, direction: beside.direction } : undefined)
        // The first tab before the editor: it opens with the file, no switch.
        // A group that comes with tabs of its own (a host's model, restored)
        // keeps them, and the editor starts on its shown tab.
        if (!tabs.active()) tabs.open(path)
        else path = tabs.active()!.path

        // The strip in the editor's toolbar: codeblock's tabs, fed from the
        // model. The shown tab is the toolbar's field; its label is the path.
        const strip: EditorTabs = {
            tabs: () => {
                const shown = tabs.active()
                return tabs.tabs().map((tab): ToolbarTab => {
                    const icon = tab.path ? getFileIcon(tab.path) : { glyph: DEFAULT_FILE_ICON, color: '' }
                    return { id: tab.id, label: tab.title, icon: icon.glyph, iconColor: icon.color || undefined, active: tab.id === shown?.id, dirty: tab.dirty }
                })
            },
            activate: (tab) => tabs.activate(tab),
            close: (tab) => closeTab(tab, pane),
            add: () => newTab(pane),
            // A file already in a tab of this pane: that tab shown, not a second.
            openInNewTab: (file) => {
                const open = tabs.tabs().find((tab) => tab.path === file)
                if (open) tabs.activate(open.id)
                else tabs.open(file, { newTab: true })
            },
            subscribe: (changed) => tabs.subscribe(() => changed()),
        }

        const base = options.editor({ id, index: panes.length })
        const editor = createEditor({
            ...base,
            element: host,
            // A pane made by a split opens its field, not the note.
            ...(beside ? { autofocus: false } : {}),
            ...(base.fs ? { fs: { ...base.fs, filepath: path ?? undefined } } : {}),
            toolbar: base.toolbar === false
                ? false
                : {
                    ...base.toolbar,
                    filepath: path ?? undefined,
                    mount: base.toolbar?.mount ?? (() => head),
                    autoHide: false,
                    tabs: strip,
                    className: [base.toolbar?.className, 'ezco-mde-tabbar'].filter(Boolean).join(' '),
                },
        })
        const pane: WorkspacePane = { id, tabs, editor, element }
        panes.push(pane)

        // A native host's tab keys: the browser's own, as host defaults (a
        // reader's choice still wins).
        if (options.keys === 'native') {
            const settings = settingsOf(editor)
            for (const [key, value] of Object.entries(nativeTabKeys())) settings?.setHostDefault(key as SettingPath, value as never)
        }
        bindWorkspace(editor, state)

        // The model to the editor: the shown tab's file loaded (or, for an
        // empty tab, the editor's file put down and its field opened).
        tabs.subscribe((event) => {
            if (event.type === 'activate' || (event.type === 'change' && event.tab.id === tabs.active()?.id)) show(pane)
        })
        // The editor to the model: a file opened however it was (the field,
        // a link, the file tree) is the shown tab's; one closed (deleted,
        // the vault cleared) leaves the tab empty. Not while a switch of
        // ours is under way: its loads are the tabs'.
        const persistence = persistenceOf(editor)
        persistence?.subscribe((event) => {
            if (switching > 0 || destroyed) return
            const tab = tabs.active()
            if (!tab) return
            const now = persistence.options.filepath ?? null
            if ((event.type === 'load' || event.type === 'save') && now !== tab.path) tabs.update(tab.id, { path: now })
            // A file chosen in this pane's field: the focus goes into it, as
            // the single editor's does. The editor moves it itself only on a
            // load after its first, and a pane made by a split or a new tab
            // has had none (the code file stayed with the focus in the field).
            if (event.type === 'load' && head.contains(document.activeElement)) {
                requestAnimationFrame(() => {
                    if (editor.isDestroyed || !head.contains(document.activeElement)) return
                    const code = persistence.codeView
                    if (code) code.focus()
                    else editor.view.focus()
                })
            }
            if (event.type === 'close' && event.path === tab.path) tabs.update(tab.id, { path: null })
        })
        // The dot: the shown tab's unsaved edits (a tab not shown has none).
        // Told by the code view's edits and the writes (`watchUnsaved`), and
        // by the note's own edits (a transaction), as the save dot is.
        const dirty = () => {
            const tab = tabs.active()
            if (tab && persistence && !editor.isDestroyed) tabs.update(tab.id, { dirty: persistence.unsaved() })
        }
        persistence?.watchUnsaved(dirty)
        persistence?.subscribe(dirty)
        editor.on('transaction', dirty)

        element.addEventListener('focusin', () => focus(pane))
        element.addEventListener('pointerdown', () => focus(pane), true)
        say({ type: 'pane', pane })
        return pane
    }

    /** The shown tab's file into the pane's editor. */
    function show(pane: WorkspacePane) {
        const tab = pane.tabs.active()
        const persistence = persistenceOf(pane.editor)
        if (!tab || !persistence || destroyed) return
        // The tabs not shown have nothing unsaved: leaving them wrote them.
        for (const other of pane.tabs.tabs()) if (other.id !== tab.id && other.dirty) pane.tabs.update(other.id, { dirty: false })
        const open = persistence.options.filepath ?? null
        if (tab.path === open) {
            if (tab.path === null) void whenMounted(pane.editor).then(() => openToolbarField(pane.editor))
            return
        }
        switching++
        const path = tab.path
        const work = path ? persistence.loadFile(path) : persistence.close()
        work.catch((error: unknown) => console.warn(`[workspace] ${path ? `${path} not opened` : 'not closed'}:`, error)).finally(() => {
            switching--
            if (destroyed || pane.editor.isDestroyed) return
            // Tabs pressed faster than files load: the last one pressed wins.
            const now = pane.tabs.active()
            if (switching === 0 && now && now.path !== (persistence.options.filepath ?? null)) return show(pane)
            if (path === null && now?.path === null) openToolbarField(pane.editor)
        })
    }

    function focus(pane: WorkspacePane) {
        if (focusedPane === pane) return
        focusedPane = pane
        for (const p of panes) p.element.classList.toggle('is-focused', p === pane)
        say({ type: 'focus', pane })
    }

    /** The editor mounted, and its toolbar with it (Tiptap mounts a tick
     *  after it is made). */
    function whenMounted(editor: MarkdownEditor): Promise<void> {
        const made = (editor as unknown as { isInitialized?: boolean }).isInitialized
            ? Promise.resolve()
            : new Promise<void>((resolve) => editor.on('create', () => resolve()))
        return made.then(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    }

    // ==========================================================================
    // What the keys and the strip do
    // ==========================================================================

    const current = (pane?: WorkspacePane) => pane ?? focusedPane ?? panes[0]

    function newTab(pane = current()) {
        pane.tabs.open(null, { newTab: true })
    }

    /** False when there was nothing to close (the last pane's one empty tab). */
    function closeTab(id?: string, pane = current()): boolean {
        const tab = id ?? pane.tabs.active()?.id
        if (!tab) return false
        if (pane.tabs.tabs().length > 1) {
            pane.tabs.close(tab)
            return true
        }
        if (panes.length > 1) {
            closePane(pane)
            return true
        }
        // The last tab of the last pane: an empty one in its place (nothing
        // to do when it is one already).
        if (pane.tabs.tabs().find((t) => t.id === tab)?.path === null) return false
        pane.tabs.open(null, { newTab: true })
        pane.tabs.close(tab)
        return true
    }

    function closePane(pane: WorkspacePane) {
        const index = panes.indexOf(pane)
        if (index < 0) return
        panes.splice(index, 1)
        splits.remove(pane.id)
        // Destroying the editor writes its unsaved edits (filesystem.ts).
        pane.editor.destroy()
        say({ type: 'close-pane', pane })
        const next = panes[Math.max(0, index - 1)]
        if (focusedPane === pane) focusedPane = null
        if (next) {
            focus(next)
            next.editor.commands.focus()
        }
    }

    /** False with one tab: the key is left to whatever else binds it. */
    function cycleTab(step: 1 | -1, pane = current()): boolean {
        const list = pane.tabs.tabs()
        const shown = pane.tabs.active()
        if (list.length < 2 || !shown) return false
        const at = list.findIndex((tab) => tab.id === shown.id)
        pane.tabs.activate(list[(at + step + list.length) % list.length].id)
        return true
    }

    function split(direction: SplitDirection, from = current()): WorkspacePane {
        const pane = makePane(null, { pane: from, direction })
        focus(pane)
        void whenMounted(pane.editor).then(() => {
            if (!pane.editor.isDestroyed && pane.tabs.active()?.path === null) openToolbarField(pane.editor)
        })
        return pane
    }

    /** Each key's action; true when it did something (only then is the
     *  key taken from what comes after: a code block's own binding). */
    const actions: Record<string, (pane: WorkspacePane) => boolean> = {
        'keys.newTab': (pane) => (newTab(pane), true),
        'keys.closeTab': (pane) => closeTab(undefined, pane),
        'keys.nextTab': (pane) => cycleTab(1, pane),
        'keys.previousTab': (pane) => cycleTab(-1, pane),
        'keys.splitRight': (pane) => (split('row', pane), true),
        'keys.splitDown': (pane) => (split('column', pane), true),
    }

    /** The pane a key was pressed in, else the focused one. */
    const paneOf = (target: EventTarget | null) => {
        const element = target instanceof Element ? target.closest<HTMLElement>('.ezco-mde-pane') : null
        return panes.find((pane) => pane.element === element) ?? current()
    }
    /** The key in effect for `path` in `pane`: the reader's choice, else a
     *  native host's own (also its settings' host default, which an editor
     *  without settings has not), else the web's. */
    const keyOf = (pane: WorkspacePane, path: KeyPath) => {
        const chosen = settingsOf(pane.editor)?.chosen(path as SettingPath)
        if (options.keys === 'native' && !(typeof chosen === 'string' && new RegExp(KEY_PATTERN).test(chosen))) return nativeTabKeys()[path] ?? keyFor(pane.editor, path)
        return keyFor(pane.editor, path)
    }
    const onKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented || panes.length === 0) return
        // On the document: the workspace's own keys, and keys pressed with
        // the focus on nothing (a click on an empty pane's blank body leaves
        // it on <body>): the focused pane's.
        const target = event.target as Node | null
        const nowhere = target === document.body || target === document.documentElement || target === document
        if (!nowhere && !(target && root.contains(target))) return
        const pane = paneOf(event.target)
        // Matched together (`runKeys`): one at a time, `Mod-\\` took
        // Ctrl+Shift+\\ (a Shift-held key is tried without its Shift).
        const took = runKeys(TAB_KEYS.map((path) => [keyOf(pane, path), () => actions[path](pane)]), event)
        if (!took) return
        event.preventDefault()
        event.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)

    // ==========================================================================
    // The test surface's view
    // ==========================================================================

    function state(): WorkspaceTestState {
        const splitsOf = (node: LayoutNode | null): WorkspaceTestState['splits'] =>
            !node || node.type === 'group' ? [] : [{ id: node.id, direction: node.direction, fraction: node.fraction }, ...splitsOf(node.children[0]), ...splitsOf(node.children[1])]
        return {
            focused: focusedPane?.id ?? null,
            groups: panes.map((pane) => {
                const shown = pane.tabs.active()
                const r = pane.element.getBoundingClientRect()
                return {
                    id: pane.id,
                    tabs: pane.tabs.tabs().map((tab) => ({ id: tab.id, path: tab.path, title: tab.title, dirty: tab.dirty, active: tab.id === shown?.id })),
                    file: pane.editor.isDestroyed ? null : persistenceOf(pane.editor)?.options.filepath ?? null,
                    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
                }
            }),
            splits: splitsOf(splits.layout()),
            resizing: splits.resizing?.() ?? false,
            switching,
        }
    }

    focus(makePane(options.open ?? null))

    return {
        element: root,
        panes: () => panes,
        focused: () => current(),
        open: (path, opts) => void current(opts?.pane).tabs.open(path, { newTab: opts?.newTab }),
        newTab,
        closeTab,
        cycleTab,
        split,
        subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        state,
        destroy() {
            destroyed = true
            document.removeEventListener('keydown', onKey, true)
            for (const pane of panes.splice(0)) {
                pane.editor.destroy()
                pane.element.remove()
            }
            splits.destroy()
            listeners.clear()
            root.classList.remove('ezco-mde-workspace')
        },
    }
}
