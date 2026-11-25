// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The workspace: editors in panes, each pane a group of tabs, the panes
 * split side by side or stacked (m4-tabs-splits.md has the design).
 *
 * The editor is one document and stays one: a workspace is a layout around
 * several, made by the host's own `editor(pane)` factory so they share its
 * vault and services. A pane's tabs are files, each kept in an editor of
 * its own (made when the tab is first shown), so a switch loads nothing and
 * keeps everything a tab had: its caret and selection, its scroll, its undo
 * history, its unsaved edits (m5-tabs-2.md). The shown tab's editor and
 * toolbar are drawn, the others' are `hidden`; each toolbar draws the
 * pane's tabs by codeblock's tab strip, the code window's own
 * (`toolbar.tabs`, `EditorTabs`, panels/tab-strip.ts), its own tab as the
 * field. The tab model (`TabGroup`) and the layout (`Splits`) are injected;
 * `createTabGroup` and `createSplits` are the defaults.
 *
 * Keys (`keys.newTab`, `closeTab`, `nextTab`, `previousTab`, `splitRight`,
 * `splitDown`, `nextPane`, `previousPane`) are settings read at each press from the pane's editor, and
 * taken on the workspace's element in the capture phase, so they work from
 * the note, a code block, a file shown as code and the toolbar's field
 * alike. `keys: 'native'` (a host whose keys a browser does not keep:
 * eznote) makes ⌘T, ⌘W, ⌘⇧] and ⌘⇧[ the defaults.
 */
import { getFileIcon, COG_ICON, DEFAULT_FILE_ICON, TAB_STRIP_MEASURE_EVENT, type ToolbarTab } from '@joinezco/codeblock'
import { createEditor, type MarkdownEditor, type MarkdownEditorOptions } from '../editor/index'
import { persistenceOf } from '../editor/extensions/filesystem'
import { hostOf, leaveSafely } from '../editor/host'
import { normalizePath } from '@joinezco/storage'
import { openToolbarField, restToolbarField, toolbarFieldFor, type EditorTabs } from '../editor/extensions/toolbar'
import { SEARCH_ICON } from '../editor/ui/icons'
import { settingsPageOf } from '../editor/extensions/settings-page'
import { KEY_PATTERN, keyFor, keyLabel, runKeys, nativeTabKeys, type KeyPath } from '../editor/keys'
import { settingsOf, type SettingPath, type SettingsStorage } from '../editor/settings'
import { bindWorkspace, type WorkspaceTestState } from '../editor/testing'
import { dismissPopoversWithin } from '../editor/ui/popover'
import { inOutsideChrome } from '../editor/ui/chrome-end'
import { railFor, sidePanelBeside, watchSidePanel } from '../editor/extensions/rail'
import { bindTabsPlacement, type TabsPlacement } from '../editor/ui/tabs-placement'
import { createSideTabs, type SideTabs } from './side-tabs'
import { createTabGroup, SETTINGS_TAB, type TabGroup, type TabGroupInit } from './tabs'
import { createSplits, type LayoutNode, type SplitDirection, type Splits } from './splits'

/** A pane: its tabs, their editors and its element (the head the tab strip
 *  stands in, a body per tab its editor scrolls in). */
export interface WorkspacePane {
    readonly id: string
    readonly tabs: TabGroup
    /** The shown tab's editor (`editors()` has every tab's made so far). */
    readonly editor: MarkdownEditor
    /** Every tab's editor made so far (a tab's is made when first shown). */
    editors(): readonly MarkdownEditor[]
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
    /** `window`: the top panes' heads are the host window's title bar
     *  (`ezco-mde-workspace--window` on the element, styles.ts): as tall as
     *  `--ezco-mde-head-height` (40px), the tabs on its floor, their labels
     *  centred 15px above its bottom edge (a host's controls centred C px
     *  down its bar: the height C + 15px). With either, a host keeps room
     *  at the top heads' ends by `--ezco-mde-head-inset-start` and
     *  `--ezco-mde-head-inset-end`. `plain` (the default): a bar of tabs
     *  over each pane. */
    chrome?: 'plain' | 'window'
    /** Where to draw the tabs until the settings are read (the reader's
     *  choice is `layout.tabs`, in the vault's files, known a moment after
     *  the first editor is made): a host that keeps its own copy of the
     *  last choice (as of its theme, from the `tabs` event) gives it here,
     *  and the window opens as it was left instead of moving its tabs
     *  once the files answer. `top` without it. */
    tabsPlacement?: TabsPlacement
}

export type WorkspaceEvent =
    | { type: 'pane'; pane: WorkspacePane }
    | { type: 'close-pane'; pane: WorkspacePane }
    | { type: 'focus'; pane: WorkspacePane }
    /** A tab's editor was made (a host themes it, tracks its work...). */
    | { type: 'editor'; pane: WorkspacePane; editor: MarkdownEditor }
    /** A pane shows another tab's editor (`pane.editor` changed). */
    | { type: 'show'; pane: WorkspacePane; editor: MarkdownEditor }
    /** The tabs were asked into the bar or the side panel (`layout.tabs`
     *  read, or changed): a host keeps a copy for its next launch
     *  (`WorkspaceOptions.tabsPlacement`). */
    | { type: 'tabs'; placement: TabsPlacement }

/**
 * The settings, for a host of a workspace (mission 10, item 1: the theme
 * is a setting the host applies). Every tab's editor has settings of its
 * own over the same files; this follows the focused pane's shown editor,
 * so a host reads, writes and listens in one place and never chases
 * editors as tabs come and go.
 */
export interface WorkspaceSettings {
    /** The value in effect (the focused pane's shown editor's; undefined
     *  where the editors are made without settings). */
    get: SettingsStorage['get']
    /** Set a value (the chrome's scope by default), through the focused
     *  pane's shown editor; the other editors read the file again at once. */
    set: SettingsStorage['set']
    unset: SettingsStorage['unset']
    /** Hear every change: a choice from here, from any editor, from the
     *  files, and the shown editor changing. */
    subscribe(listener: () => void): () => void
    /** The focused pane's shown editor's own settings, for what this does
     *  not carry (its scopes, its file, its trouble). */
    current(): SettingsStorage | null
}

export interface Workspace {
    readonly element: HTMLElement
    /** The settings in effect, and a way to write and hear them. */
    readonly settings: WorkspaceSettings
    panes(): readonly WorkspacePane[]
    /** The pane holding the focus, or the last one to. */
    focused(): WorkspacePane
    /** `path` in the focused pane's shown tab, or with `newTab` a new one. */
    open(path: string, options?: { newTab?: boolean; pane?: WorkspacePane }): void
    /** A new empty tab, its field focused with the dropdown open. */
    newTab(pane?: WorkspacePane): void
    /** The settings page, in a tab titled "Settings" (one per workspace:
     *  asked for again, the open one is shown, in whichever pane holds it),
     *  at `section` (the page's own id for it: `shortcuts`) or where it was. */
    openSettings(section?: string): void
    /** Close a tab (the shown one by default). The last tab of a pane
     *  closes the pane, unless it is the last pane: that keeps an empty tab. */
    closeTab(id?: string, pane?: WorkspacePane): void
    /** Show the next tab (`1`) or the one before (`-1`), round the end. */
    cycleTab(step: 1 | -1, pane?: WorkspacePane): void
    /** The focus to the next pane (`1`) or the one before (`-1`), in the
     *  order they were made, round the end: into its shown tab's file (the
     *  caret where it was), or its field for an empty tab. False with one
     *  pane. */
    focusPane(step: 1 | -1): boolean
    /** Halve the pane: the new one after it (inline-end for `row`, below for
     *  `column`), an empty tab in it, its field focused with the dropdown open. */
    split(direction: SplitDirection, pane?: WorkspacePane): WorkspacePane
    /** Where the tabs are asked to be (`layout.tabs`): in each pane's bar
     *  (`top`, the default) or as a list in each pane's side panel
     *  (`side`). The wish: a pane whose side panel is hidden, or too
     *  narrow to hold one, keeps its tabs in its bar either way. */
    tabsPlacement(): TabsPlacement
    /** Move the tabs: every pane drawn so at once, the setting written. */
    setTabsPlacement(where: TabsPlacement): void
    subscribe(listener: (event: WorkspaceEvent) => void): () => void
    /** What the test surface reads (`editor.storage.testing.state().workspace`). */
    state(): WorkspaceTestState
    destroy(): void
}

const TAB_KEYS: KeyPath[] = ['keys.newTab', 'keys.closeTab', 'keys.nextTab', 'keys.previousTab', 'keys.splitRight', 'keys.splitDown', 'keys.nextPane', 'keys.previousPane', 'keys.settings', 'keys.sidePanel']

let workspaces = 0

// ==============================================================================
// The strip held under the pointer across a switch (m92 H9, m9 U1)
// ==============================================================================

/** Room added at a strip's inline end so its scroll can be held there, by
 *  strip: the inline-end padding it had without it. */
const heldStrips = new WeakMap<HTMLElement, number>()

/**
 * Scroll `strip` so `field` (the tab just shown, now the field) starts at
 * `left`, where its tab stood when it was pressed. Each tab's toolbar has
 * its own strip, so the scroll is carried over as the place, not as a
 * number. At the strip's very end the place can lie past the strip's
 * limit: the field is a different width from the field the other strip
 * had (`strip-9.md` against `strip-10.md`), so this strip is shorter, the
 * browser clamps its scroll, and the strip moved under the pointer by the
 * difference (H9, in Chromium and Firefox alike). So the shortfall is
 * given to the strip as room at its inline end (padding, which counts in
 * a scroller's overflow), and the scroll set again. The room goes as the
 * strip is scrolled back from its end, never more than keeps the scroll
 * where it is, so nothing jumps when it goes.
 */
function holdStrip(strip: HTMLElement, field: Element, left: number) {
    const base = heldStrips.get(strip) ?? (parseFloat(getComputedStyle(strip).paddingInlineEnd) || 0)
    const room = (px: number) => {
        heldStrips.set(strip, base)
        strip.style.paddingInlineEnd = px > 0.5 ? `${base + px}px` : ''
        if (px <= 0.5) heldStrips.delete(strip)
    }
    // The room another switch left, gone first: this place is measured
    // from the strip as it is.
    if (heldStrips.has(strip)) room(0)
    const off = () => field.getBoundingClientRect().left - left
    strip.scrollLeft += off()
    const short = off()
    if (Math.abs(short) <= 0.5) return
    // Room only where the scroll ran out at the strip's end (m104 H9): in a
    // left-to-right strip a field still right of its place needs more
    // scroll toward the end; in a right-to-left one, a field still left of
    // it. Clamped at the start, room at the end would move nothing.
    const rtl = getComputedStyle(strip).direction === 'rtl'
    if ((short > 0) === rtl) return
    room(Math.abs(short))
    strip.scrollLeft += off()
    if (strip.dataset.held) return
    strip.dataset.held = '1'
    // Scrolled back from the end: the room no longer needed goes, as much
    // as leaves the scroll where it is.
    strip.addEventListener('scroll', () => {
        const held = heldStrips.get(strip)
        if (held === undefined) return
        const extra = (parseFloat(strip.style.paddingInlineEnd) || held) - held
        const fromStart = Math.abs(strip.scrollLeft)
        const needed = fromStart + strip.clientWidth - (strip.scrollWidth - extra)
        if (needed < extra - 0.5) room(Math.max(0, needed))
    }, { passive: true })
}

export function createWorkspace(options: WorkspaceOptions): Workspace {
    const root = options.element
    const prefix = `ws${++workspaces}`
    root.classList.add('ezco-mde-workspace')
    if (options.chrome === 'window') root.classList.add('ezco-mde-workspace--window')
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
    // A pane: its tabs, an editor per tab, and the two kept in step
    // ==========================================================================

    /** A tab's editor and its parts: the bar its toolbar stands in (in the
     *  pane's head) and the body it scrolls in, shown only while the tab is. */
    interface TabView {
        readonly tab: string
        readonly editor: MarkdownEditor
        readonly bar: HTMLElement
        readonly body: HTMLElement
        /** The body's scroll when the tab was last hidden (kept by the
         *  browser too, a hidden body staying laid out; put back by hand,
         *  for a host's `Splits` that hides otherwise). */
        scroll: number
        /** Loads of ours under way in it (the model moved its tab's file). */
        switching: number
    }

    function makePane(path: string | null, beside?: { pane: WorkspacePane; direction: SplitDirection }): WorkspacePane {
        const id = `${prefix}-pane-${++made}`
        const tabs = makeTabs({ id })
        const element = div('ezco-mde-pane')
        const head = div('ezco-mde-pane-head')
        element.append(head)
        element.dataset.pane = id
        splits.add(id, element, beside ? { group: beside.pane.id, direction: beside.direction } : undefined)
        // The first tab before its editor: it opens with the file, no switch.
        // A group that comes with tabs of its own (a host's model, restored)
        // keeps them, and the pane starts on its shown tab (the others'
        // editors are made when they are first shown).
        if (!tabs.active()) tabs.open(path)
        const views = new Map<string, TabView>()
        let shownView: TabView | null = null
        /** The tab closed held the focus: the one shown next takes it. */
        let refocus = false
        const index = panes.length

        /** The view of `tab`, made the first time it is asked for. */
        const viewOf = (tabId: string): TabView | null => {
            const kept = views.get(tabId)
            if (kept) return kept
            const tab = tabs.tabs().find((t) => t.id === tabId)
            if (!tab || destroyed) return null
            const view = makeView(pane, tab.id, tab.path, head, element, index, !!beside || views.size > 0)
            views.set(tabId, view)
            editorOfTab.set(tabId, view.editor)
            return view
        }

        const pane: WorkspacePane = {
            id,
            tabs,
            element,
            get editor() {
                return (shownView ?? viewOf(tabs.active()!.id)!).editor
            },
            editors: () => [...views.values()].map((view) => view.editor),
        }
        panes.push(pane)
        // Its tabs as a list in its side panel, when the reader asks for
        // them there ("Tabs in the side panel", below).
        const side = makeSide(pane, () => shownView)

        /** The shown tab's view drawn and the one before hidden (its scroll
         *  kept): nothing put in or taken out of the page but a new tab's
         *  parts, nothing loaded. The focus follows into the shown tab when
         *  the pane had it (a press on a tab, a key). */
        const showActive = () => {
            const tab = tabs.active()
            if (!tab || destroyed) return
            const next = viewOf(tab.id)
            if (!next || next === shownView) return
            const before = shownView
            const active = document.activeElement
            const hadFocus = refocus || (!!before && (before.bar.contains(active) || before.body.contains(active) || head.contains(active) || active === document.body || active === null))
            refocus = false
            // Where the tab now shown stood in the strip left (a press on it
            // was there): the strip shown is put so it stands there still.
            const stood = before?.bar.querySelector(`.cm-toolbar-tab[data-tab="${CSS.escape(tab.id)}"]`)?.getBoundingClientRect() ?? null
            if (before) {
                before.scroll = before.body.scrollTop
                // What the tab had open on <body> (the slash menu, a link
                // popover, the emoji picker, the selection and block menus)
                // closed as a press elsewhere closes it, and its focus
                // dropped: left drawn, a press on it edited the hidden note.
                // After hiding: the blur's own transaction asked the link
                // popover to show again while the note was still drawn.
                before.bar.hidden = true
                before.body.hidden = true
                before.body.inert = true
                dismissFloating(before)
            }
            next.bar.hidden = false
            next.body.hidden = false
            next.body.inert = false
            next.body.scrollTop = next.scroll
            // Each tab's toolbar has its own strip, so its own sideways
            // scroll: carried over as the shown tab's place, not as a
            // number (the field and a tab need not be as wide), so the strip
            // holds still under the pointer whatever it was scrolled to.
            const strip = next.bar.querySelector<HTMLElement>('.cm-toolbar-strip')
            // Its tabs' floors measured now (tabs drawn while it was hidden
            // had none), so the place read next is the one it keeps.
            strip?.dispatchEvent(new Event(TAB_STRIP_MEASURE_EVENT))
            const field = next.bar.querySelector('.cm-toolbar-input-container')
            if (stood && strip && field) holdStrip(strip, field, stood.left)
            shownView = next
            // The list of tabs goes with the tab shown, into its rail.
            side.refresh()
            say({ type: 'show', pane, editor: next.editor })
            settingsChanged()
            // (A tab closed or moved by a key in the list: the focus stays
            // in the list.)
            if (hadFocus && !side.list.keepsFocus()) focusInto(pane)
        }

        tabs.subscribe((event) => {
            if (destroyed) return
            if (event.type === 'activate') showActive()
            // A tab's file changed in the model (the host's `open`): its
            // editor loads it.
            if (event.type === 'change') {
                const view = views.get(event.tab.id)
                if (view) follow(view, event.tab.path)
            }
            // A tab closed: its parts go at once, its editor once its unsaved
            // edits are written (counted as a switch, so a test, and the
            // same file opened again, see them written). The focus, if it
            // was in the tab, goes to the tab shown next.
            if (event.type === 'close') {
                const view = views.get(event.tab.id)
                if (!view) return
                views.delete(event.tab.id)
                const active = document.activeElement
                if (view.bar.contains(active) || view.body.contains(active)) refocus = true
                if (shownView === view) shownView = null
                dismissFloating(view)
                // (The list of tabs is in this tab's rail: taken out first,
                // or it would go with the body.)
                side.leave(view)
                view.bar.remove()
                view.body.remove()
                retire(view.editor)
            }
        })
        showActive()
        element.addEventListener('focusin', () => focus(pane))
        element.addEventListener('pointerdown', () => focus(pane), true)
        say({ type: 'pane', pane })
        return pane
    }

    // ==========================================================================
    // The bar's search pill (mission 11, A2)
    // ==========================================================================
    //
    // With a pane's tabs listed in its side panel, its bar would hold the
    // shown tab's field alone: the note's name a second time, right beside
    // the row that already says it (the maintainer: "still leaves a tab for
    // the currently open item"). So there the field rests as a search pill
    // in the middle of the bar: a magnifier, what the field does, the key
    // that focuses it; never the note's name. The pill is not a second
    // field: a press focuses the toolbar's own, which is then drawn where
    // the pill stood, exactly as it ever was (the path, its list, a
    // rename, `settings/`), and the pill comes back when the field rests.
    // Which of the two is drawn is the style sheet's (styles.ts, "The bar
    // with the tabs in the side panel": `:focus-within`, and a status
    // line in the field's list), so nothing here keeps a state.
    //
    // One per tab's bar, as the toolbars are; drawn only under
    // `.is-side-tabs`. Out of the Tab order: the field itself is the stop
    // (focused, it shows), and a second stop for the same thing would be
    // one press more for nothing.
    function searchPill(editor: MarkdownEditor): HTMLElement {
        const pill = document.createElement('button')
        pill.type = 'button'
        pill.className = 'ezco-mde-bar-search'
        pill.tabIndex = -1
        // What the field does, in the words the settings use for its key
        // ("the palette: files, notes and commands"), short enough to
        // stand whole in the narrowest pane that lists its tabs (721px:
        // a 288px pill).
        const words = 'Search files and commands'
        pill.setAttribute('aria-label', words)
        const label = document.createElement('span')
        label.className = 'ezco-mde-bar-search-label'
        label.textContent = words
        // The one word, for a bar with too little room for the sentence
        // beside its key (styles.ts shows one of the two).
        const short = document.createElement('span')
        short.className = 'ezco-mde-bar-search-label ezco-mde-bar-search-short'
        short.textContent = 'Search'
        short.setAttribute('aria-hidden', 'true')
        const key = document.createElement('kbd')
        key.className = 'ezco-mde-bar-search-key'
        pill.innerHTML = SEARCH_ICON
        pill.append(label, short, key)
        // The key in effect (a setting: read again whenever they change).
        const keyed = () => {
            if (editor.isDestroyed) return
            const now = keyLabel(keyFor(editor, 'keys.palette'))
            if (key.textContent !== now) key.textContent = now
        }
        keyed()
        const settings = settingsOf(editor)
        void settings?.ready.then(keyed)
        const stop = settings?.subscribe(keyed)
        if (stop) editor.on('destroy', stop)
        // A press is a press on the field: the focus, and the click that
        // opens its list on the path it holds. A tick later: the toolbar
        // takes a click outside its panel for "put the field back", and
        // this press is still on its way up to the document.
        pill.addEventListener('click', () => {
            setTimeout(() => {
                const field = editor.isDestroyed ? undefined : toolbarFieldFor(editor)
                if (!field) return
                field.focus()
                field.dispatchEvent(new MouseEvent('click', { bubbles: false }))
                // The whole name selected: the pill says "Search", so what
                // is typed next replaces the name, as in a browser's
                // address bar (typed after a press it was appended:
                // "Orchard plan.mdprune"). The palette's key is as it was.
                field.select()
            }, 0)
        })
        return pill
    }

    /** The editor of the tab `tabId` (on `path`) in `pane`: its bar in the
     *  head, its body after the others, both hidden until it is shown. */
    function makeView(pane: WorkspacePane, tabId: string, path: string | null, head: HTMLElement, element: HTMLElement, index: number, quiet: boolean): TabView {
        const tabs = pane.tabs
        const bar = div('ezco-mde-pane-bar')
        const body = div('ezco-mde-pane-body')
        const host = div('ezco-mde-pane-editor')
        body.appendChild(host)
        bar.hidden = true
        body.hidden = true
        body.inert = true
        head.appendChild(bar)
        element.appendChild(body)

        // The strip in this tab's toolbar: codeblock's tabs, fed from the
        // model, this tab the field whichever is shown (only the shown tab's
        // toolbar is drawn, so a switch redraws no strip).
        const movers = stripsOf(pane)
        const strip: EditorTabs = {
            // (With the tabs listed in the side panel the bar draws none:
            // no tabs is the single editor's field, no "+" and no ×. The
            // pane's list is asked for at each draw: the first view of a
            // pane can be made before its list is.)
            tabs: () => sides.get(pane)?.inEffect() ? [] : tabs.tabs().map((tab): ToolbarTab => {
                const icon = tabIcon(tab)
                return { id: tab.id, label: tab.title, icon: icon.glyph, iconColor: icon.color || undefined, active: tab.id === tabId, dirty: tab.dirty }
            }),
            activate: (tab) => tabs.activate(tab),
            close: (tab) => closeTab(tab, pane),
            add: () => newTab(pane),
            // A file already in a tab of this pane: that tab shown, not a second.
            openInNewTab: (file) => {
                const open = tabs.tabs().find((tab) => tab.path === file)
                if (open) tabs.activate(open.id)
                else tabs.open(file, { newTab: true })
            },
            // Drawn again when the tabs change, and when they move between
            // the bar and the side panel.
            subscribe: (changed) => {
                const stop = tabs.subscribe(() => changed())
                movers.add(changed)
                return () => {
                    stop()
                    movers.delete(changed)
                }
            },
        }

        // The settings tab holds no file: its editor is made with none (the
        // persistence layer never hears the reserved path) and shows the
        // settings page in the note's place once it is mounted.
        const file = path === SETTINGS_TAB ? null : path
        const base = options.editor({ id: pane.id, index })
        const editor = createEditor({
            ...base,
            element: host,
            // Only a workspace's first editor takes the focus as it mounts: a
            // pane made by a split opens its field, and a tab shown later is
            // focused by the switch.
            ...(quiet ? { autofocus: false } : {}),
            ...(base.fs ? { fs: { ...base.fs, filepath: file ?? undefined } } : {}),
            toolbar: base.toolbar === false
                ? false
                : {
                    ...base.toolbar,
                    filepath: file ?? undefined,
                    mount: base.toolbar?.mount ?? (() => bar),
                    autoHide: false,
                    tabs: strip,
                    className: [base.toolbar?.className, 'ezco-mde-tabbar'].filter(Boolean).join(' '),
                },
        })
        const view: TabView = { tab: tabId, editor, bar, body, scroll: 0, switching: 0 }
        bar.appendChild(searchPill(editor))

        // A native host's tab keys: the browser's own, as host defaults (a
        // reader's choice still wins).
        if (options.keys === 'native') {
            const settings = settingsOf(editor)
            for (const [key, value] of Object.entries(nativeTabKeys())) settings?.setHostDefault(key as SettingPath, value as never)
        }
        bindWorkspace(editor, state)
        // Its settings' changes, to whoever listens to the workspace's.
        settingsOf(editor)?.subscribe(settingsChanged)
        // The settings page of this editor: opened as a tab here (its key,
        // the palette's "Open settings"), written through the workspace's
        // settings, its file opened in a tab of its own.
        const page = settingsPageOf(editor)
        if (page) {
            page.host = {
                open: (section) => openSettings(section),
                settings: () => settings,
                openFile: (filePath) => void pane.tabs.open(filePath, { newTab: true }),
            }
        }
        watchPlacement(pane, view)

        // The editor to the model: a file opened however it was (the field,
        // a link, the file tree) is its tab's; one closed (deleted, the
        // vault cleared) leaves the tab empty. Not while a load of ours is
        // under way: its path is the model's already.
        const persistence = persistenceOf(editor)
        persistence?.subscribe((event) => {
            if (view.switching > 0 || destroyed) return
            const tab = tabs.tabs().find((t) => t.id === tabId)
            if (!tab) return
            const now = persistence.options.filepath ?? null
            // (The settings tab has no file and stays the settings tab until
            // one is opened in it, which takes it over as it would a note's.)
            if ((event.type === 'load' || event.type === 'save') && now !== tab.path && !(now === null && tab.path === SETTINGS_TAB)) tabs.update(tab.id, { path: now })
            // A file chosen in this tab's field: the focus goes into it, as
            // the single editor's does. The editor moves it itself only on a
            // load after its first, and an empty tab has had none.
            if (event.type === 'load' && bar.contains(document.activeElement)) {
                requestAnimationFrame(() => {
                    if (editor.isDestroyed || !bar.contains(document.activeElement)) return
                    const code = persistence.codeView
                    if (code) code.focus()
                    else editor.view.focus()
                })
            }
            if (event.type === 'close' && event.path === tab.path) tabs.update(tab.id, { path: null })
        })
        // The dot: this tab's unsaved edits, told by the code view's edits
        // and the writes (`watchUnsaved`) and by the note's own edits (a
        // transaction). Kept while another tab is shown: a switch writes
        // nothing.
        const dirty = () => {
            if (persistence && !editor.isDestroyed) tabs.update(tabId, { dirty: persistence.unsaved() })
        }
        persistence?.watchUnsaved(dirty)
        persistence?.subscribe(dirty)
        editor.on('transaction', dirty)
        say({ type: 'editor', pane, editor })
        // The settings tab shows the page (at the section asked for), its
        // field saying so; it asks for no file.
        if (path === SETTINGS_TAB) void whenMounted(editor).then(() => {
            if (!editor.isDestroyed && tabs.tabs().find((t) => t.id === tabId)?.path === SETTINGS_TAB) showSettingsIn(editor)
        })
        // An empty tab asks what to open, once its toolbar is there.
        if (path === null) void whenMounted(editor).then(() => {
            if (!editor.isDestroyed && !body.hidden && tabs.tabs().find((t) => t.id === tabId)?.path === null) openToolbarField(editor)
        })
        return view
    }

    /** Each tab's editor, by the tab's id: what closing a tab asks about. */
    const editorOfTab = new Map<string, MarkdownEditor>()

    /** An editor whose tab (or pane) closed: destroyed once its unsaved
     *  edits are written (destroying writes them too, but without waiting:
     *  the same file opened again at once read it as it was). */
    function retire(editor: MarkdownEditor) {
        for (const [tab, held] of editorOfTab) if (held === editor) editorOfTab.delete(tab)
        const persistence = persistenceOf(editor)
        if (!persistence?.unsaved()) {
            editor.destroy()
            return
        }
        switching++
        persistence.save().catch((error: unknown) => console.warn('[workspace] a closed tab not written:', error)).finally(() => {
            switching--
            if (!editor.isDestroyed) editor.destroy()
        })
    }

    /** What a tab's editor has floating outside its box closed, and its
     *  focus dropped (the tab is being hidden or closed). */
    function dismissFloating(view: { bar: HTMLElement; body: HTMLElement }) {
        dismissPopoversWithin(view.body)
        dismissPopoversWithin(view.bar)
        const active = document.activeElement
        if (active instanceof HTMLElement && (view.body.contains(active) || view.bar.contains(active))) active.blur()
    }

    /** `path` into `view`'s editor (the model moved its tab's file). The
     *  settings tab: no file (what was open is closed), and the page. */
    function follow(view: TabView, path: string | null) {
        const persistence = persistenceOf(view.editor)
        if (!persistence || destroyed || view.editor.isDestroyed) return
        const file = path === SETTINGS_TAB ? null : path
        if ((persistence.options.filepath ?? null) === file) {
            if (path === SETTINGS_TAB) showSettingsIn(view.editor)
            return
        }
        // An empty tab asks what to open: its field has the focus, empty,
        // its list shown. A file the host opens in it meanwhile
        // (`Workspace.open`) answers the question: once it is in, the focus
        // goes into it (the field then names it and puts its list away).
        // Left there, the tab stayed an empty field over a note that had
        // loaded under it (m10: the capture's own steps showed it; a
        // person choosing in the field, or pressing anywhere, never saw it).
        const field = view.bar.querySelector<HTMLInputElement>('.cm-toolbar-input')
        const asking = !persistence.options.filepath && !!field && document.activeElement === field && field.value === ''
        view.switching++
        switching++
        const work = file ? persistence.loadFile(file) : persistence.close()
        work.catch((error: unknown) => console.warn(`[workspace] ${file ? `${file} not opened` : 'not closed'}:`, error)).finally(() => {
            view.switching--
            switching--
            if (destroyed || view.editor.isDestroyed) return
            if (path === SETTINGS_TAB) showSettingsIn(view.editor)
            else if (path === null && !view.body.hidden) openToolbarField(view.editor)
            else if (asking && !view.body.hidden && document.activeElement === field && field!.value === '' && persistence.options.filepath === file) {
                const code = persistence.codeView
                if (code) code.focus()
                else view.editor.view.focus()
                restToolbarField(view.editor)
            }
        })
    }

    // ==========================================================================
    // The settings page, as a tab
    // ==========================================================================

    /** The section the page is asked to open at (`openSettings`), until the
     *  tab's editor has shown it. */
    let settingsSection: string | undefined
    /** The settings page in `editor`, in the note's place. */
    function showSettingsIn(editor: MarkdownEditor) {
        const section = settingsSection
        settingsSection = undefined
        ;(editor.commands as unknown as { showSettingsPage?: (section?: string) => boolean }).showSettingsPage?.(section)
    }

    function openSettings(section?: string) {
        if (destroyed || !panes.length) return
        // One per workspace: the open one shown, wherever it is.
        for (const pane of panes) {
            const tab = pane.tabs.tabs().find((t) => t.path === SETTINGS_TAB)
            if (!tab) continue
            settingsSection = section
            pane.tabs.activate(tab.id)
            focus(pane)
            if (section !== undefined) showSettingsIn(pane.editor)
            settingsSection = undefined
            focusInto(pane)
            return
        }
        settingsSection = section
        const pane = current()
        pane.tabs.open(SETTINGS_TAB, { newTab: true })
        focus(pane)
    }

    /** The focus into `pane`'s shown tab: its file (the caret where it was
     *  left), or the field of an empty tab. */
    function focusInto(pane: WorkspacePane) {
        const editor = pane.editor
        void whenMounted(editor).then(() => {
            if (editor.isDestroyed || destroyed) return
            const persistence = persistenceOf(editor)
            // The settings page: its own focus (the section shown).
            const page = settingsPageOf(editor)
            if (page?.shown) {
                page.focus()
                return
            }
            if (!persistence?.options.filepath) {
                openToolbarField(editor)
                return
            }
            const code = persistence.codeView
            if (code) code.focus()
            else editor.view.focus()
        })
    }

    function focus(pane: WorkspacePane) {
        if (focusedPane === pane) return
        focusedPane = pane
        for (const p of panes) p.element.classList.toggle('is-focused', p === pane)
        say({ type: 'focus', pane })
        settingsChanged()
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
    // The settings, as one (`WorkspaceSettings`)
    // ==========================================================================
    //
    // Each editor's settings are a store of their own over the same files,
    // which they watch: a choice written through one reaches the others by
    // the watch, a moment later. So a choice made here is written through
    // the focused pane's shown editor, kept here until it has landed
    // (`written`: what `get` answers meanwhile, whichever editor is asked),
    // and the other editors are told to read the files again at once
    // rather than wait for the watch: a host that paints the theme from
    // `get` after a tab switch would otherwise paint the old one for that
    // moment.

    const settingsListeners = new Set<() => void>()
    const written = new Map<string, unknown>()
    function settingsChanged() {
        if (destroyed) return
        for (const listener of [...settingsListeners]) listener()
    }
    const currentSettings = () => (panes.length ? settingsOf(current().editor) : null)
    /**
     * The editor's settings a write to `scope` goes through. The scope's
     * file open as code in some tab (any pane's, shown or not): that
     * tab's editor, since only it can see lines typed there and not yet
     * saved. Its store then does what a single editor's does (`put`,
     * settings.ts): waits while the file is being typed in, refuses with
     * words while its text does not parse, and lays a choice it takes in
     * under the unsaved lines. Written through any other editor, the file
     * was written beside those lines and the tab took it in unchecked
     * (host review m118, finding 3; m5's stray `s` again). No such tab:
     * the focused pane's shown editor.
     */
    function writerFor(scope: Parameters<SettingsStorage['set']>[2]): SettingsStorage | null {
        const shown = currentSettings()
        if (!shown) return null
        const wanted = scope ?? shown.chromeScope
        const file = shown.file(shown.scopes().includes(wanted) ? wanted : 'global')
        if (!file) return shown
        // TODO: the same settings file open as code in two tabs: the first
        // found is written through, and the other still takes the write in
        // by the files' watch, unchecked against its own unsaved lines.
        for (const editor of panes.flatMap((pane) => pane.editors())) {
            if (editor.isDestroyed) continue
            const persistence = persistenceOf(editor)
            if (persistence?.codeView && persistence.options.filepath && normalizePath(persistence.options.filepath) === normalizePath(file)) return settingsOf(editor) ?? shown
        }
        return shown
    }
    async function writeSetting(path: string, value: unknown, scope: Parameters<SettingsStorage['set']>[2]) {
        const shown = currentSettings()
        const through = writerFor(scope)
        if (!through || !shown) return
        written.set(path, value)
        settingsChanged()
        try {
            await through.write(path, value, scope)
            // Written through another tab's editor: what it said of the
            // write (refused, and why; or nothing, any more) is said where
            // the choice was made, whose row and field read their own
            // editor's settings.
            if (through !== shown) {
                shown.problem = through.problem
                shown.problemScope = through.problemScope
                shown.notify()
            }
            await Promise.all(panes.flatMap((pane) => pane.editors()).map((editor) => {
                const other = editor.isDestroyed ? null : settingsOf(editor)
                return other && other !== through ? other.config?.reload().catch(() => {}) : undefined
            }))
        } finally {
            if (written.get(path) === value) written.delete(path)
            settingsChanged()
        }
    }
    const settings: WorkspaceSettings = {
        get: ((path: SettingPath) => {
            const through = currentSettings()
            // A choice that could not be written is not the setting: the
            // editor's own answer (with its `problem`) once the write ended.
            if (written.has(path) && written.get(path) !== undefined) return written.get(path)
            return through?.get(path)
        }) as SettingsStorage['get'],
        set: (path, value, scope) => writeSetting(path, value, scope),
        unset: (path, scope) => writeSetting(path, undefined, scope),
        subscribe(listener) {
            settingsListeners.add(listener)
            return () => settingsListeners.delete(listener)
        },
        current: currentSettings,
    }

    // ==========================================================================
    // What the keys and the strip do
    // ==========================================================================

    const current = (pane?: WorkspacePane) => pane ?? focusedPane ?? panes[0]

    function newTab(pane = current()) {
        pane.tabs.open(null, { newTab: true })
    }

    /** False when there was nothing to close (the last pane's one empty tab). */
    function closeTab(id?: string, pane = current(), asked = false): boolean {
        const tab = id ?? pane.tabs.active()?.id
        if (!tab) return false
        // A tab whose editor has a host and unsaved words: saved first,
        // and if the host did not take them (it went, it refused), the
        // person is asked before the tab and its words go (host.ts).
        const held = asked ? undefined : editorOfTab.get(tab)
        if (held && !held.isDestroyed && hostOf(held) && persistenceOf(held)?.unsaved()) {
            void leaveSafely([held], { proceed: () => void closeTab(tab, pane, true), verb: 'Close without them' })
            return true
        }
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
        dismissPopoversWithin(pane.element)
        splits.remove(pane.id)
        sides.get(pane)?.destroy()
        sides.delete(pane)
        // Each editor written, then destroyed.
        for (const editor of pane.editors()) retire(editor)
        say({ type: 'close-pane', pane })
        const next = panes[Math.max(0, index - 1)]
        if (focusedPane === pane) focusedPane = null
        if (next) {
            focus(next)
            focusInto(next)
        }
    }

    /** False with one pane: the key is left to whatever else binds it. */
    function focusPane(step: 1 | -1): boolean {
        if (panes.length < 2) return false
        const at = Math.max(0, panes.indexOf(current()))
        const next = panes[(at + step + panes.length) % panes.length]
        focus(next)
        focusInto(next)
        return true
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
        // Its empty tab opens its own field once mounted (`makeView`).
        const pane = makePane(null, { pane: from, direction })
        focus(pane)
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
        'keys.nextPane': () => focusPane(1),
        'keys.previousPane': () => focusPane(-1),
        // The settings page, from anywhere in the workspace.
        'keys.settings': () => (openSettings(), true),
        // The side panel of the pane the key is pressed in (or the focused
        // one): the note's own keymap hears the key only with the focus in
        // the note, and a press on the panel's button, an Escape or a
        // click on a pane's blank part leaves the focus on nothing. False
        // (the key left alone) for a pane whose editor has no side panel.
        'keys.sidePanel': (pane) => pane.editor.commands.toggleSidePanel?.() ?? false,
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
        // (Or on the host's own control for this workspace outside it: the
        // app's menu button keeps the focus after it is used, K1.)
        if (!nowhere && !(target && root.contains(target)) && !inOutsideChrome(api, target)) return
        const pane = paneOf(event.target)
        // Matched together (`runKeys`): one at a time, `Mod-\\` took
        // Ctrl+Shift+\\ (a Shift-held key is tried without its Shift).
        // And the palette's two, from wherever in the workspace the focus
        // is but the note (whose own keymap has them) and the toolbar
        // (which hears them itself): the side panel, a button of the bar,
        // nothing. They opened only from the note.
        const editor = pane.editor
        const elsewhere = !(target instanceof Node && (editor.view.dom.contains(target) || !!(target as Element).closest?.('.cm-toolbar-panel')))
        const took = runKeys([
            ...TAB_KEYS.map((path): [string, () => boolean] => [keyOf(pane, path), () => actions[path](pane)]),
            ...(elsewhere ? ([[keyFor(editor, 'keys.commands'), () => openToolbarField(editor, '>')], [keyFor(editor, 'keys.palette'), () => openToolbarField(editor, '')]] as [string, () => boolean][]) : []),
        ], event)
        if (!took) return
        event.preventDefault()
        event.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)

    // ==========================================================================
    // Tabs in the side panel (`layout.tabs: side`, mission 10 item 4)
    // ==========================================================================
    //
    // The reader's wish is one for the whole workspace: the tabs in each
    // pane's bar (`top`), or listed in each pane's side panel (`side`,
    // what browsers call vertical tabs). With `side` a pane's list
    // (side-tabs.ts) is the first section of its shown tab's rail, and
    // that pane's bar draws the field alone. A pane whose side panel is
    // not drawn beside the note (the reader hid it, the pane is under
    // 720px, its editors have no rail at all) keeps its tabs in its bar:
    // tabs are never out of reach. So "in effect" is per pane, the wish
    // is not.
    //
    // The wish is read from the settings, which every tab's editor has a
    // copy of over the same files; a copy hears of a write a moment after
    // the one it was made through, and a new tab's knows only the
    // defaults until its files are read. So the workspace keeps the wish
    // itself: the value of whichever copy last *changed*, never a copy
    // that is merely behind.

    /** The wish, as last heard (until the settings are read, the host's
     *  copy of it, if it keeps one). */
    let placement: TabsPlacement = options.tabsPlacement === 'side' ? 'side' : 'top'
    /** The wish changed: every pane drawn so, the host told. */
    const place = (where: TabsPlacement) => {
        if (where === placement) return
        placement = where
        refreshSides()
        say({ type: 'tabs', placement })
    }
    /** What each editor's settings said when last asked (once read). */
    const placementSaid = new WeakMap<MarkdownEditor, TabsPlacement>()

    /** A pane's list of tabs and where it stands. */
    interface PaneSide {
        readonly list: SideTabs
        /** Whether the pane's tabs are in its side panel now (so its bar
         *  draws none). */
        inEffect(): boolean
        /** The list put where the wish, the shown tab and its side panel
         *  have it; the bar told when that changed. */
        refresh(): void
        /** `view` is going (its tab closed): the list out of its rail. */
        leave(view: TabView): void
        destroy(): void
    }
    const sides = new Map<WorkspacePane, PaneSide>()
    /** Each pane's toolbars' strips, to draw again when its tabs change
     *  place (kept apart from its list: a pane's first toolbar can be
     *  made before its list is). */
    const strips = new WeakMap<WorkspacePane, Set<() => void>>()
    const stripsOf = (pane: WorkspacePane) => {
        let set = strips.get(pane)
        if (!set) strips.set(pane, (set = new Set()))
        return set
    }

    /** A tab's icon, the strip's and the list's: its file's, or a blank
     *  page for an empty tab. */
    // (The settings tab, item 1's, holds no file: its mark is the cog, in
    // the strip and in the list alike.)
    const tabIcon = (tab: { path: string | null }): { glyph: string; color: string } =>
        tab.path === SETTINGS_TAB ? { glyph: COG_ICON, color: '' } : tab.path ? getFileIcon(tab.path) : { glyph: DEFAULT_FILE_ICON, color: '' }

    function makeSide(pane: WorkspacePane, shown: () => TabView | null): PaneSide {
        /** Whether the list is in effect; null until the pane's first
         *  tab is mounted and its side panel can be asked. */
        let effective: boolean | null = null
        /** Until then, what to expect: the wish, in a pane wide enough for
         *  a side panel. The bar is drawn from this at the window's first
         *  frame, so a window left with its tabs in the panel opens so
         *  (`WorkspaceOptions.tabsPlacement`), with no strip first. */
        const expected = () => placement === 'side' && pane.element.getBoundingClientRect().width > 720
        const said = () => effective ?? expected()
        /** The shown tab's editor is not mounted yet: asked again once it is. */
        let waiting: MarkdownEditor | null = null
        const set = (now: boolean) => {
            const before = said()
            effective = now
            pane.element.classList.toggle('is-side-tabs', now)
            if (now !== before) for (const changed of [...stripsOf(pane)]) changed()
        }
        const refresh = () => {
            if (destroyed || !sides.has(pane)) return
            const view = shown()
            if (!view || view.editor.isDestroyed) return
            if (placement !== 'side') {
                list.moveTo(null)
                set(false)
                return
            }
            // A tab just made: its rail comes with its editor's mount, a
            // tick from now. Until then the list stays where it is (in
            // the rail of the tab before, still drawn: styles.ts) and the
            // bar as it was, so nothing blinks.
            if (!(view.editor as unknown as { isInitialized?: boolean }).isInitialized) {
                pane.element.classList.toggle('is-side-tabs', said())
                if (waiting !== view.editor) {
                    waiting = view.editor
                    void whenMounted(view.editor).then(() => {
                        if (waiting === view.editor) waiting = null
                        refresh()
                    })
                }
                return
            }
            const rail = railFor(view.editor)
            list.moveTo(rail)
            set(!!rail && sidePanelBeside(view.editor))
        }
        // The pane's entry before its list: making the list asks for the
        // new-tab key, which is read from the pane's editor, which makes
        // the pane's first view, whose toolbar asks at once whether to
        // draw a strip.
        let list!: SideTabs
        const side: PaneSide = {
            get list() {
                return list
            },
            inEffect: said,
            refresh,
            leave(view) {
                if (view.body.contains(list.element)) list.moveTo(null)
            },
            destroy() {
                list.destroy()
            },
        }
        sides.set(pane, side)
        list = createSideTabs({
            tabs: pane.tabs,
            icon: tabIcon,
            // The shown tab pressed again: the focus into its note alone.
            show: (id) => (pane.tabs.active()?.id === id ? focusInto(pane) : pane.tabs.activate(id)),
            close: (id) => void closeTab(id, pane),
            add: () => newTab(pane),
            newTabKey: () => keyLabel(keyOf(pane, 'keys.newTab')),
        })
        return side
    }

    /** Every pane drawn as the wish has it. */
    const refreshSides = () => {
        for (const side of sides.values()) side.refresh()
    }

    /** `view`'s editor heard for the wish and for its side panel's state,
     *  and given the word to pass on (`tabsPlacement(editor)`). */
    function watchPlacement(pane: WorkspacePane, view: { editor: MarkdownEditor }) {
        const editor = view.editor
        const settings = settingsOf(editor)
        bindTabsPlacement(editor, { get: () => placement, set: setTabsPlacement })
        // Its side panel shown, hidden, or its pane past the 720px line.
        const unwatch = watchSidePanel(editor, () => {
            if (pane.editors().includes(editor) && sides.get(pane)) sides.get(pane)!.refresh()
        })
        editor.on('destroy', unwatch)
        if (!settings) return
        let read = false
        const hear = () => {
            if (!read || destroyed || editor.isDestroyed) return
            const said: TabsPlacement = settings.get('layout.tabs') === 'side' ? 'side' : 'top'
            const before = placementSaid.get(editor)
            placementSaid.set(editor, said)
            // A copy's first word is news only from the first copy read
            // (the wish the workspace starts from); after that, only a
            // word that changed.
            if (before === undefined ? heard : said === before) return
            heard = true
            place(said)
        }
        void settings.ready.then(() => {
            read = true
            hear()
        })
        const stop = settings.subscribe(hear)
        editor.on('destroy', stop)
    }
    /** Whether any copy of the settings has said where the tabs go. */
    let heard = false

    function setTabsPlacement(where: TabsPlacement) {
        if (destroyed) return
        const settings = settingsOf(current().editor)
        place(where)
        // Written through the focused pane's editor; the other copies say
        // the same as they hear of it. Refused (a settings file that does
        // not parse: the settings say so in the field), the wish is what
        // the files still say.
        void settings?.set('layout.tabs', where).catch(() => {
            if (!destroyed) place(settings.get('layout.tabs') === 'side' ? 'side' : 'top')
        })
    }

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
            behind: panes.reduce((n, pane) => n + pane.editors().filter((editor) => {
                if (editor === pane.editor || editor.isDestroyed) return false
                const p = persistenceOf(editor)
                return !!p && (p.saving > 0 || p.saveTimeout !== null || p.codeSaveScheduled())
            }).length, 0),
        }
    }

    focus(makePane(options.open ?? null))

    const api: Workspace = {
        element: root,
        settings,
        panes: () => panes,
        focused: () => current(),
        open: (path, opts) => void current(opts?.pane).tabs.open(path, { newTab: opts?.newTab }),
        newTab,
        openSettings,
        closeTab,
        cycleTab,
        focusPane,
        split,
        tabsPlacement: () => placement,
        setTabsPlacement,
        subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        state,
        destroy() {
            destroyed = true
            document.removeEventListener('keydown', onKey, true)
            for (const side of sides.values()) side.destroy()
            sides.clear()
            for (const pane of panes.splice(0)) {
                for (const editor of pane.editors()) editor.destroy()
                pane.element.remove()
            }
            splits.destroy()
            listeners.clear()
            settingsListeners.clear()
            root.classList.remove('ezco-mde-workspace', 'ezco-mde-workspace--window')
        },
    }
    return api
}
