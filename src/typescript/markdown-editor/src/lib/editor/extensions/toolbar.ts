// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Tiptap/ProseMirror adapter for the shared ToolbarCore.
 *
 * Renders the file-search / command toolbar and bridges host operations
 * (open file, get content, …) to Tiptap's API. The toolbar is a separate
 * element rendered *outside* the editor body. By default it's a floating pill
 * that sits at the top of the editor's scroll area and auto-hides on scroll
 * down (revealing on scroll up, on hover near the top, and initially) —
 * mirroring the codeblock's auto-hide toolbar. Where it mounts, how it looks,
 * and whether it auto-hides are all configurable.
 */
import { namesNote, noteMoving } from './codeblock'
import { Extension } from '@tiptap/core'
import { drawVaultProgressWith } from './vault-progress'
import { isPageScroller, resolveMount, scrollContainerOf, type Mount } from '../ui/layout'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { ToolbarCore, type ToolbarHost, type HostCommand, type ToolbarTab } from '@joinezco/codeblock'
import { fileOperations, type FileOperations, type FileSearch, type VfsInterface } from '@joinezco/storage'
import type { SlashCommand } from './slash-commands'
import { setToolbarPanel } from '../ui/chrome-end'
import { revealFragment } from './fragment'
import { BLIND_PARAGRAPH, persistenceOf } from './filesystem'
import { applySettingsEntry, confirmSettingsInput, settingsEntries, settingsOf, FILE_KEY, REPAIR_KEY } from '../settings'
import { userCssOf } from './user-css'
import type { Scope } from '@joinezco/config'
import { parseShareLink } from '@joinezco/vault'
import { shareOf } from '../live/share'
import { liveByDefault } from '../live/live'
import { keyFor, keyLabel, keysPlugin, runKeys } from '../keys'
import { vaultCommands, type VaultArchiveOptions } from '../vault-archive'

/** Where the toolbar DOM should be placed. */
export type ToolbarMount = Mount

/**
 * Tabs in the title bar (`ToolbarOptions.tabs`): the files a host keeps
 * open around this editor, drawn by codeblock's toolbar exactly as a code
 * window's tabs are (`ToolbarHost.tabs`): the shown one is the field, the
 * others stand beside it with their ×, "+" after the last. The editor
 * draws them and says what was pressed; which file each is, and what a
 * press does, is the host's (a workspace's tab group: src/lib/workspace).
 */
export interface EditorTabs {
    /** The tabs in order, the shown one `active` (its id is the host's). */
    tabs(): ToolbarTab[]
    /** A tab pressed. */
    activate(id: string): void
    /** A tab's × pressed (the shown tab's is the field's). */
    close(id: string): void
    /** "+" pressed. */
    add(): void
    /** A file's row chosen with ⌘/Ctrl held: `path` in a new tab. Without
     *  it the file opens here, as a row chosen alone does. */
    openInNewTab?(path: string): void
    /** Be told when the tabs change, to draw them again. Returns an unsubscribe. */
    subscribe(changed: () => void): () => void
}

export interface ToolbarOptions {
    /** Virtual filesystem — enables browsing, opening and creating files. */
    fs?: VfsInterface
    /** Finds files by name and notes by their text (a vault's search). The
     *  editor's setup supplies one; without it the toolbar only browses. */
    search?: FileSearch
    /** Creates, moves and deletes files; a vault's keep links working. */
    files?: FileOperations
    /** Editor commands offered in the toolbar, which is also the command
     *  palette (`keys.palette`, ⌘P; `keys.commands` for the commands alone,
     *  like `>` typed first: ⇧⌘P, or ⌥⌘P in Firefox and Safari). */
    commands?: SlashCommand[]
    /** Current file path displayed in the toolbar. */
    filepath?: string
    /**
     * Where to render the toolbar. It always lives *outside* the editor
     * body; this only controls which element it lands in:
     *  - `HTMLElement` → the toolbar is appended into it.
     *  - function → called with the editor's root element; returns the
     *    container to append into, or nothing for the default place.
     *  - `undefined` (default) → inserted as the sibling immediately
     *    before the editor's root element (i.e. above and outside it). For
     *    the auto-hide behaviour to work it should land inside the editor's
     *    scroll container, which the default placement does.
     */
    mount?: ToolbarMount
    /**
     * Where the chrome's small indicators stand (who else is here, whether
     * the note is saved): beside the toolbar, never inside its field.
     * `mount` returns the element they are appended into (a window's
     * title bar, say), asked whenever one draws; nothing, or no option,
     * puts them right after the toolbar, in its mount, outside it.
     */
    indicators?: { mount: () => HTMLElement | null }
    /**
     * Where what stands at the chrome's start goes (the side panel's
     * button): right before the toolbar, in its mount, unless `mount`
     * names an element (a title bar's start, after a window's lights, for
     * a host whose field is centred in the bar).
     */
    start?: { mount: () => HTMLElement | null }
    /**
     * Extra class(es) added to the toolbar root, so consumers can scope
     * their own styling without fighting the defaults.
     */
    className?: string
    /**
     * Auto-hide the toolbar when the editor scrolls down, revealing it on
     * scroll up / hover near the top / initially. Defaults to `false` (the
     * toolbar stays put as a static search field); set `true` to opt into the
     * auto-hiding pill behavior.
     */
    autoHide?: boolean
    /** How long joining a share link typed or pasted into the field may
     *  take before the field says it was not opened, in ms (20 s). A link
     *  naming a share no peer holds is otherwise never answered. */
    joinTimeout?: number
    /** Offer Export vault, Import vault and Clear vault in the Commands
     *  mode (`vault-archive.ts`): the whole of the editor's filesystem as
     *  one archive and back. Off unless given: a host whose files are a
     *  folder on a disk may not want a command that empties it. */
    vault?: VaultArchiveOptions
    /** Tabs around this editor, drawn in its toolbar (`EditorTabs`). A
     *  workspace gives each of its editors its group's. */
    tabs?: EditorTabs
}

/** The editor commands matching `query`: all of them after a `>` (the
 *  toolbar's command mode asks so), else those whose title or description
 *  contains the query; of those, the ones offered in the editor's state now
 *  (`when`), asked at every query, so the list is the state's each time the
 *  palette opens. Listed by their titles: the command mode's glyph says
 *  they are commands, not a `> ` before each. Actions only: a block
 *  insertion (`kind: 'insert'`) is the `/` menu's, never the palette's. */
function matchCommands(commands: SlashCommand[], query: string, editor: unknown, run: (command: SlashCommand) => void): HostCommand[] {
    const explicit = query.startsWith('>')
    const q = (explicit ? query.slice(1) : query).trim().toLowerCase()
    if (!explicit && q.length < 2) return []
    return commands
        .filter((c) => c.kind !== 'insert' && (c.when?.(editor) ?? true))
        .filter((c) => !q || c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
        .map((c) => ({
            id: c.title,
            keywords: [c.description],
            run: () => run(c),
            // A choice among kinds: the palette's fold (mission 11, A4).
            ...(c.choices ? { choices: () => c.choices!(editor).map((kind) => ({ id: kind.title, icon: kind.icon, current: kind.current, run: kind.run })) } : {}),
        }))
}

/** Each editor's toolbar, and a line said before it was made. */
const cores = new WeakMap<object, ToolbarCore>()
const waiting = new WeakMap<object, string>()

/**
 * Say `text` in the editor's toolbar, as one line in place of its list
 * (`ToolbarCore.showStatus`: Escape, a click outside or typing put it
 * away). For a host with news about the vault (the demo's store). Said as
 * soon as the toolbar is made when it is not yet.
 */
export function showToolbarStatus(editor: object, text: string): void {
    const core = cores.get(editor)
    // In the settings mode a press redraws the list once its write lands:
    // the line waits for that (below), or it would be drawn over at once.
    if (core && !core.isSettingsModeActive()) core.showStatus(text)
    else waiting.set(editor, text)
}

/**
 * Have the toolbar's field of `editor` say `title` (with `icon`, a glyph
 * of the toolbar's own font) in place of a file's path: for what is shown
 * in the editor that is no file (the settings page: "Settings" and a
 * cog). Null puts the field back to the file open, or to none. False when
 * the editor has no toolbar yet.
 */
export function titleToolbarField(editor: object, title: string | null, icon?: string): boolean {
    const core = cores.get(editor)
    if (!core) return false
    if (title === null) core.setFilePath((editor as { storage?: { persistence?: { options?: { filepath?: string } } } }).storage?.persistence?.options?.filepath ?? null)
    else core.setFilePath(null, title, icon)
    return true
}

/** The toolbar's field of `editor` put back to rest (no list, the open
 *  file named), as a press elsewhere puts it: for a host that moved the
 *  focus out of the field itself. */
export function restToolbarField(editor: object): void {
    cores.get(editor)?.rest()
}

/** Take down a line `showToolbarStatus` said (the news it gave is over). */
export function clearToolbarStatus(editor: object): void {
    waiting.delete(editor)
    cores.get(editor)?.clearStatus()
}

// ------------------------------------------------------------------------------
// A commenter's blind keys after Enter on a share link (m4)
// ------------------------------------------------------------------------------
//
// Enter on a pasted link joins; an editor's note takes the focus then, and
// keys typed on reach it. A commenter's (or reader's) note takes none (not
// editable until live, and live mode's start rebuilds the toolbar, which
// drops the focus to the page), so keys typed on, without looking, went
// nowhere and nothing said so. Until the person clicks somewhere or the
// note takes the focus, such keys (in the field, or on the page's body) are
// kept from going anywhere and the field says why.

/** The words the field says for keys typed blind after a join. */
export function blindJoinWord(rights: string): string {
    return rights === 'read' ? 'Joined to read: the note takes no typing' : 'Joined as a commenter: click into the note to suggest'
}

function watchBlindKeys(editor: { on(event: 'destroy', fn: () => void): unknown; off?(event: 'destroy', fn: () => void): unknown }, note: HTMLElement, rights: string): { say: () => void; typed: () => boolean } {
    let typed = false
    const say = () => showToolbarStatus(editor, blindJoinWord(rights))
    const onKey = (event: KeyboardEvent) => {
        // A shortcut (the palette's ⇧⌘P, a command) is the person acting:
        // the watch ends, the key goes where it goes.
        if (event.ctrlKey || event.metaKey || event.altKey || event.key === 'Tab') return stop()
        if (event.isComposing) return
        if (event.key.length !== 1 && event.key !== 'Enter' && event.key !== 'Backspace') return
        const target = event.target as Element | null
        // This editor's own field (another editor's on the page is not it).
        const blind = target === document.body || (!!target && cores.get(editor)?.input === target)
        if (!blind) return
        event.preventDefault()
        event.stopPropagation()
        typed = true
        say()
    }
    const stop = () => {
        document.removeEventListener('keydown', onKey, true)
        document.removeEventListener('mousedown', stop, true)
        document.removeEventListener('focusin', stop, true)
        note.removeEventListener('focusin', stop)
        editor.off?.('destroy', stop)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', stop, true)
    // Any move of the focus (Tab, a script, the note taking it) is the
    // person somewhere: keys typed after are theirs (the critique: one Tab
    // from the body reached the field, and its keys were held).
    document.addEventListener('focusin', stop, true)
    note.addEventListener('focusin', stop)
    editor.on('destroy', stop)
    return { say, typed: () => typed }
}

/** A line said while the toolbar could not show it, shown now. */
function sayWaiting(editor: object, core: ToolbarCore): void {
    const said = waiting.get(editor)
    if (!said) return
    waiting.delete(editor)
    // In the settings mode, under its list, which stays for the next press.
    core.showStatus(said, { below: core.isSettingsModeActive() })
}

/** Material's "share-variant" (nf-md, U+F0497): a share link's row. */
const SHARE_ICON = String.fromCodePoint(0xf0497)
const RIGHTS_WORDS = { read: 'read', comment: 'comment', edit: 'edit' } as const

/** A share link typed or pasted as the query, with `share` given: the
 *  command that opens it, offered as the toolbar's prompt ("Open share
 *  link", first and selected) and, declined, as "Open as share link". */
function shareLinkCommand(editor: Parameters<typeof shareOf>[0], query: string, join: (link: string) => void): HostCommand[] {
    const share = shareOf(editor)
    const text = query.trim()
    if (!share?.options || text.startsWith('>')) return []
    const link = parseShareLink(text)
    if (!link) return []
    // What the link says of itself: the rights it carries, the note it opens.
    const detail = [`may ${RIGHTS_WORDS[link.rights]}`, link.name ?? link.open?.split('#')[0]].filter(Boolean).join(' · ')
    return [{
        id: 'Open as share link',
        prompt: 'Open share link',
        detail,
        icon: SHARE_ICON,
        keywords: ['share', 'link', 'join'],
        run: () => join(text),
    }]
}

const RETRACTED_CLASS = 'ezco-mde-toolbar-retracted'

/**
 * Wire up the scroll/hover auto-hide for `panel` against the editor's scroll
 * container. Returns a cleanup function.
 */
function setupAutoHide(panel: HTMLElement, editorRoot: HTMLElement | null, editableDom: HTMLElement): () => void {
    const scroller = scrollContainerOf(editorRoot ?? editableDom)
    const REVEAL_ZONE = 56 // px from the top of the scroller that reveals it

    const scrollTopOf = () => (isPageScroller(scroller) ? window.scrollY : scroller.scrollTop)
    let lastTop = scrollTopOf()

    // Keep visible while the toolbar is being used (focused / showing results).
    const isActive = () => {
        if (panel.contains(document.activeElement)) return true
        const results = panel.querySelector('.cm-search-results')
        return !!results && results.childElementCount > 0
    }
    const retract = () => { if (!isActive()) panel.classList.add(RETRACTED_CLASS) }
    const expand = () => panel.classList.remove(RETRACTED_CLASS)

    // Stay expanded until the initial content load settles, so async layout
    // churn (codeblocks mounting, file load) doesn't spuriously hide it.
    let armed = false
    const armTimer = window.setTimeout(() => { armed = true; lastTop = scrollTopOf() }, 700)

    const onScroll = () => {
        const top = scrollTopOf()
        if (top <= 8) { expand(); lastTop = top; return } // at the top → always show
        if (!armed) { lastTop = top; return }
        const delta = top - lastTop
        lastTop = top
        if (delta > 3) retract()
        else if (delta < -3) expand()
    }
    const onMove = (e: MouseEvent) => {
        const rect = scroller.getBoundingClientRect()
        if (e.clientY >= rect.top && e.clientY < rect.top + REVEAL_ZONE) expand()
    }
    const onBlur = () => window.setTimeout(() => { if (scrollTopOf() > 6) retract() }, 120)

    const scrollTarget: EventTarget =
        isPageScroller(scroller) ? window : scroller
    scrollTarget.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('mousemove', onMove)
    const input = panel.querySelector('.cm-toolbar-input')
    input?.addEventListener('blur', onBlur)

    return () => {
        window.clearTimeout(armTimer)
        scrollTarget.removeEventListener('scroll', onScroll)
        scroller.removeEventListener('mousemove', onMove)
        input?.removeEventListener('blur', onBlur)
        panel.classList.remove(RETRACTED_CLASS)
    }
}

/** Make the query input grow/shrink with its content (a floating field). */
function setupInputGrow(panel: HTMLElement): () => void {
    const input = panel.querySelector<HTMLInputElement>('.cm-toolbar-input')
    if (!input) return () => {}
    const MIN = 12
    const MAX = 48
    const grow = () => {
        const len = input.value.length || (input.placeholder?.length ?? 0)
        input.size = Math.max(MIN, Math.min(MAX, len + 1))
    }
    grow()
    input.addEventListener('input', grow)
    return () => input.removeEventListener('input', grow)
}

export const Toolbar = Extension.create<ToolbarOptions>({
    name: 'toolbar',

    addOptions() {
        return {
            fs: undefined,
            search: undefined,
            files: undefined,
            commands: undefined,
            filepath: undefined,
            mount: undefined,
            indicators: undefined,
            start: undefined,
            className: undefined,
            autoHide: false,
            joinTimeout: 20_000,
        }
    },

    addProseMirrorPlugins() {
        const extension = this
        // The toolbar is the command palette: `keys.palette` (⌘P) finds
        // files, notes and commands; `keys.commands` (⇧⌘P, ⌥⌘P where the
        // browser keeps ⇧⌘P) starts in its command mode. Read at each key
        // (keys.ts): the settings arrive after the editor is made.
        const open = (prefix: string) => openToolbarField(this.editor, prefix)

        return [
            keysPlugin(this.editor, 'toolbarKeys', {
                'keys.palette': () => open(''),
                'keys.commands': () => open('>'),
            }),
            // The same keys where ProseMirror hears none: a file shown as
            // code (a CodeMirror beside the note), and a note that may not
            // be edited, which takes no focus (its selection says it is the
            // one meant).
            new Plugin({
                key: new PluginKey('toolbarKeysOutside'),
                view: (view) => {
                    const doc = view.dom.ownerDocument
                    const onKey = (event: KeyboardEvent) => {
                        if (event.defaultPrevented) return
                        const code = persistenceOf(this.editor)?.codeView
                        const inCode = !!code?.dom.contains(event.target as Node | null)
                        if (!inCode) {
                            const anchor = doc.getSelection()?.anchorNode
                            const active = doc.activeElement
                            if (code || view.editable || !anchor || !view.dom.contains(anchor)) return
                            if (active && active !== doc.body && !view.dom.contains(active)) return
                        }
                        const ran = runKeys([
                            [keyFor(this.editor, 'keys.commands'), () => open('>')],
                            [keyFor(this.editor, 'keys.palette'), () => open('')],
                        ], event)
                        if (!ran) return
                        event.preventDefault()
                        event.stopPropagation()
                    }
                    doc.addEventListener('keydown', onKey, true)
                    return { destroy: () => doc.removeEventListener('keydown', onKey, true) }
                },
            }),
            new Plugin({
                key: new PluginKey('toolbar'),
                view: (editorView) => {
                    const { fs, search, files, commands, filepath, mount, className, autoHide } = extension.options

                    // If no filesystem, don't render the toolbar
                    if (!fs) return { update() {}, destroy() {} }

                    const editor = extension.editor
                    // The settings mode: the reader's settings as entries
                    // (settings.ts), the scope a change goes to cycled at
                    // the top, and the file to open as code.
                    const settings = settingsOf(editor)
                    let scope: Scope = settings?.chromeScope ?? 'global'
                    const settingsHost: Pick<ToolbarHost, 'buildSettingsEntries' | 'handleSettingsEntry' | 'confirmSettingsEdit'> = settings
                        ? {
                            buildSettingsEntries: (filter) => {
                                if (!settings.scopes().includes(scope)) scope = settings.scopes()[0]
                                return settingsEntries(settings, scope, filter)
                            },
                            handleSettingsEntry: (entry) => {
                                if (entry.settingKey === FILE_KEY) {
                                    void settings.ready.then(async () => {
                                        const path = await settings.config?.ensure(scope)
                                        if (!path) return
                                        // Out of the settings mode (as Escape would), then the file.
                                        core.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
                                        await persistenceOf(editor)?.loadFile(path)
                                    })
                                    return
                                }
                                // A settings file that does not parse, made whole
                                // (its text kept in a `.bak`); the list drawn
                                // again without the row, the field saying
                                // where the old text is (`notice`).
                                if (entry.settingKey === REPAIR_KEY) {
                                    void settings.repair(entry.currentValue as Scope).then(() => core.refreshSettingsEntries())
                                    return
                                }
                                void applySettingsEntry(settings, scope, entry).then((next) => {
                                    scope = next
                                    core.refreshSettingsEntries()
                                    sayWaiting(editor, core)
                                })
                            },
                            confirmSettingsEdit: (key, raw) => {
                                void confirmSettingsInput(settings, scope, key, raw).then(() => core.refreshSettingsEntries())
                            },
                        }
                        : {}
                    // A share link from the field joined as the palette's "Open
                    // share link…" dialog joins one, saying so as it goes: the
                    // field keeps the link with "Joining…" under it, and a
                    // failure (or no answer in `joinTimeout`) is said there,
                    // "Not opened: …". A join given up on by the timeout is not
                    // cancelled (the share has no way to): should a peer answer
                    // later, its note still opens.
                    // The latest join: a late answer to an earlier one leaves
                    // a newer join's field and live start alone.
                    let joins = 0
                    const joinShare = (link: string) => {
                        const share = shareOf(editor)
                        if (!share) return
                        const ticket = ++joins
                        core.input.value = link
                        core.showStatus('Joining…')
                        // Until the join and its live start are over, keys typed
                        // on are not sent into the joined note (filesystem.ts,
                        // `joiningFromField`): they once landed in its heading.
                        const persistence = persistenceOf(editor)
                        if (persistence) persistence.joiningFromField = true
                        // Keys typed in the field while it joins (the field's,
                        // dropped as it names the note): counted, so a
                        // commenter is told why they went nowhere.
                        const rights = parseShareLink(link)?.rights ?? 'edit'
                        let typedBlind = 0
                        const countKeys = (event: KeyboardEvent) => {
                            if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) typedBlind++
                        }
                        const input = core.input
                        input.addEventListener('keydown', countKeys)
                        // An editor's keys typed on in the field while it joins
                        // (the acceptance pass: lost in every run, nothing
                        // said): kept, not given to the field (whose text
                        // gives way to the note's name, and whose Enter would
                        // join again), and typed once into the joined note
                        // when it takes the focus, as a joiner's first keys
                        // are (`heldKeys`, replayed when live mode's hold
                        // ends). A commenter's are said instead (below).
                        const kept: string[] = []
                        const keep = (event: KeyboardEvent) => {
                            if (rights !== 'edit' || event.target !== input || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
                            const key = event.key === 'Enter' ? '\n' : event.key === 'Backspace' ? '\b' : event.key.length === 1 ? event.key : null
                            if (key === null) return
                            event.preventDefault()
                            event.stopImmediatePropagation()
                            kept.push(key)
                        }
                        document.addEventListener('keydown', keep, true)
                        // A press anywhere since Enter: the person is no longer
                        // typing blind (a click into the note as the join ends
                        // came before the watch under load, and the watch then
                        // took the keys meant for the note).
                        let pressed = false
                        const onPress = () => (pressed = true)
                        document.addEventListener('mousedown', onPress, true)
                        const joined = () => {
                            document.removeEventListener('keydown', keep, true)
                            document.removeEventListener('mousedown', onPress, true)
                            input.removeEventListener('keydown', countKeys)
                            if (persistence) persistence.joiningFromField = false
                        }
                        // The join's window: past it the field says no peer
                        // answered. The join goes on (the share has no way to
                        // cancel it), and an answer after the window opens the
                        // note as one within it does, live mode started and
                        // the field's "Not opened" taken down. Given up for
                        // good, a slow host's answer (a loaded machine: the
                        // host's page answers in seconds, past the fast
                        // timing's 2 s) opened the note, not live, and what
                        // the joiner typed never reached anyone
                        // (accept-load-relay300-*, m4-load.md).
                        const wait = extension.options.joinTimeout ?? 20_000
                        let gaveUp = false
                        let timer: ReturnType<typeof setTimeout> | undefined
                        const late = new Promise<never>((_, reject) => {
                            timer = setTimeout(() => {
                                gaveUp = true
                                reject(new Error(`no peer answered within ${wait / 1000} s`))
                            }, wait)
                        })
                        const opening = share.open(link)
                        // `late`: the answer came after the window, when the
                        // person may have moved on (a search typed in the
                        // field after "Not opened"): the field and the focus
                        // are theirs then, and only the live start and the
                        // kept keys are this join's
                        // (accept-load-critic-late-answer-keeps-field).
                        const opened = (late = false) => {
                            const fieldOurs = !late || (core.input.value === link && document.activeElement !== core.input)
                            // Opened: the reader is in the share's note, and
                            // the field names it (its load arrived while the
                            // field had the focus, and a load does not take
                            // the field from the one typing in it).
                            if (editor.isDestroyed) return joined()
                            // "Joining…" taken down: the note is open. It
                            // went before only when the toolbar happened
                            // to be built again (live mode's start); with
                            // `live.auto` off it stayed.
                            if (fieldOurs) core.clearStatus()
                            document.removeEventListener('keydown', keep, true)
                            if (fieldOurs && document.activeElement === core.input) editorView.focus()
                            // The editor's kept keys: typed once the hold
                            // live mode's start takes now ends, at the caret.
                            // (A hold of the join's own around the start, so
                            // they are typed with live mode off too.)
                            const holding = kept.length > 0 && !!persistence
                            if (holding) {
                                persistence!.heldKeys.push(BLIND_PARAGRAPH, ...kept.splice(0))
                                persistence!.hold(true)
                            }
                            const letGo = () => {
                                if (holding && !editor.isDestroyed) persistence!.hold(false)
                            }
                            if (fieldOurs) core.setFilePath(persistenceOf(editor)?.options.filepath ?? null)
                            // A note that took no focus (a commenter's, a
                            // reader's): keys typed blind are said, not
                            // dropped without a word.
                            const blind = rights !== 'edit' && !pressed && document.activeElement !== editorView.dom ? watchBlindKeys(editor, editorView.dom, rights) : null
                            // As from the dialogs: live at once (`live.auto`);
                            // when it cannot start, the field says why.
                            void liveByDefault(editor).finally(letGo).then((error) => {
                                joined()
                                if (error && !editor.isDestroyed && fieldOurs) core.showStatus(`Opened, not live: ${error.message}`)
                                // (After the start, which draws the toolbar
                                // again: said in the one shown.)
                                else if (blind && (typedBlind > 0 || blind.typed()) && !editor.isDestroyed) blind.say()
                            }, joined)
                            // The person in the field (a late answer): it is
                            // theirs through live mode's hold and its start's
                            // redraw of the toolbar, as a field pressed during
                            // the hold is (`fieldClaimed`, carried over).
                            if (!fieldOurs && persistence && document.activeElement === core.input) persistence.fieldClaimed = true
                        }
                        // Opened after the window: as within it, once, unless
                        // another link was joined since.
                        opening.then(
                            () => {
                                if (gaveUp && ticket === joins) opened(true)
                            },
                            () => {},
                        )
                        Promise.race([opening, late]).finally(() => clearTimeout(timer)).then(
                            () => opened(),
                            (error: unknown) => {
                                joined()
                                console.warn('[Toolbar] The share link could not be opened:', error)
                                if (editor.isDestroyed) return
                                // Said while the field still holds the link: a
                                // reader who has moved on is not interrupted.
                                if (core.input.value === link) core.showStatus(`Not opened: ${String((error as Error)?.message ?? error)}`)
                            },
                        )
                    }
                    // A joiner's files are the share's store: its file commands
                        // and search go to the share (through its log), asked
                        // at each use, as the editor moves between stores.
                    const held = () => shareOf(editor)?.held() ?? null
                    const ownFiles = files
                    const ownSearch = search
                    const host = {
                        get fs() {
                            return persistenceOf(editor)?.options.fs ?? fs
                        },
                        search: ownSearch || shareOf(editor)?.options ? {
                            search: (query: string, options?: Parameters<FileSearch['search']>[1]) => (held()?.search ?? ownSearch)?.search(query, options) ?? Promise.resolve([]),
                        } : undefined,
                        files: ownFiles || shareOf(editor)?.options ? {
                            // The note's own Markdown written to a new path (Save
                            // as), or the note's file moved (Rename): the note
                            // opens there next, and its self-fences follow it
                            // (`noteMoving`, codeblock.ts).
                            create: (path: string, content?: string | Uint8Array, options?: { overwrite?: boolean }) => {
                                const note = persistenceOf(editor)?.options.filepath
                                if (note && typeof content === 'string' && !persistenceOf(editor)?.codeView && content === (editor.storage as any).markdown?.getMarkdown?.()) noteMoving(editor, note, path)
                                return (held()?.files ?? ownFiles ?? fileOperations(persistenceOf(editor)?.options.fs ?? fs)).create(path, content, options)
                            },
                            mkdir: (path: string) => (held()?.files ?? ownFiles ?? fileOperations(persistenceOf(editor)?.options.fs ?? fs)).mkdir(path),
                            rename: (from: string, to: string) => {
                                if (namesNote(from, persistenceOf(editor)?.options.filepath)) noteMoving(editor, from, to)
                                return (held()?.files ?? ownFiles ?? fileOperations(persistenceOf(editor)?.options.fs ?? fs)).rename(from, to)
                            },
                            remove: (path: string) => (held()?.files ?? ownFiles ?? fileOperations(persistenceOf(editor)?.options.fs ?? fs)).remove(path),
                        } satisfies FileOperations : undefined,
                        // No name may be made, moved or deleted where the share's
                        // grant writes nothing (a reader's, a commenter's).
                        mayNameFiles: () => shareOf(editor)?.mayWrite() !== false,
                        // The file open now, not the one the editor was made
                        // with: the toolbar is built again whenever a plugin
                        // is registered (live mode's, as a share is joined),
                        // and its field said the first file (or nothing).
                        filepath: persistenceOf(editor)?.options.filepath ?? filepath,
                        ...settingsHost,
                        // A new file being made and opened (the toolbar's
                        // "Create new file", "Save as"): the note takes no
                        // input meanwhile (filesystem.ts's input guard).
                        holdInput(on: boolean) {
                            persistenceOf(extension.editor)?.hold(on)
                        },
                        // The host's tabs, drawn as a code window's are.
                        ...(extension.options.tabs
                            ? {
                                tabs: () => extension.options.tabs!.tabs(),
                                activateTab: (id: string) => extension.options.tabs!.activate(id),
                                closeTab: (id: string) => extension.options.tabs!.close(id),
                                addTab: () => extension.options.tabs!.add(),
                                // ⌘/Ctrl on a row asks for a new tab only
                                // where the host can open one.
                                newTabs: !!extension.options.tabs.openInNewTab,
                                // "+" on the bar after the strip, never over
                                // a tab (m8 C6: the strip scrolls under it).
                                addAfterStrip: true,
                            }
                            : {}),
                        openFile(path, options) {
                            // ⌘/Ctrl held on the row: the host's new tab.
                            if (options?.newTab && extension.options.tabs?.openInNewTab) {
                                extension.options.tabs.openInNewTab(path)
                                return
                            }
                            // A content hit: reveal the text the search matched.
                            const reveal = () => {
                                if (options?.find) revealFragment(editor, `:~:text=${encodeURIComponent(options.find)}`)
                            }
                            // Route through the persistence extension when present:
                            // it flushes the outgoing file's pending autosave, points
                            // autosave at the new path, and loads the content without
                            // it counting as an edit — all in the right order, so the
                            // new file's content can't be written to the old file's
                            // path (the autosave file-navigation race).
                            const persistence = persistenceOf(extension.editor)
                            if (typeof persistence?.loadFile === 'function') {
                                return persistence.loadFile(path).then(reveal, (err: unknown) => {
                                    console.warn(`[Toolbar] Failed to open ${path}:`, err)
                                    // The field names the file shown, never the
                                    // one that did not open; and says why.
                                    if (editor.isDestroyed) return
                                    core.resetInputToCurrentFile()
                                    core.showStatus(`Not opened: ${String((err as Error)?.message ?? err)}`)
                                })
                            }
                            // No persistence extension → plain load (nothing autosaves).
                            fs.readFile(path).then(content => {
                                extension.editor.commands.setContent(content)
                                reveal()
                            }).catch(err => {
                                console.warn(`[Toolbar] Failed to open ${path}:`, err)
                            })
                        },
                        // The editor's commands, and a share link in the
                        // query (with `share`) as the command to open it.
                        commands: commands?.length || shareOf(editor)
                            ? (query: string) => [
                                ...shareLinkCommand(editor, query, joinShare),
                                ...matchCommands(commands ?? [], query, editor, (command) => {
                                    const at = editor.state.selection.from
                                    command.command({ editor, range: { from: at, to: at } })
                                }),
                            ]
                            : undefined,
                        // What a vault command did is said by the toolbar
                        // shown when it ends: one that stops live mode
                        // (Clear vault with a share open) has the plugin
                        // views, this toolbar with them, drawn again, and
                        // the line went to the one taken down.
                        ...(extension.options.vault
                            ? {
                                vaultCommands: () => vaultCommands(editor, extension.options.vault!).map((command) => ({
                                    ...command,
                                    run: async (say: (text: string) => void) => {
                                        const said = await command.run((text) => (cores.get(editor) === core ? say(text) : showToolbarStatus(editor, text)))
                                        if (said && cores.get(editor) !== core) showToolbarStatus(editor, said)
                                        return said
                                    },
                                })),
                            }
                            : {}),
                        async persist() {
                            // The open file's unsaved edits land on its path before
                            // it moves (with autosave off, the move is what saves
                            // them), so the move carries them and a rewrite of its
                            // links reads them. The persistence layer knows which
                            // view holds the file (a code file's is not the prose
                            // document) and writes nothing for an image.
                            await persistenceOf(extension.editor)?.save()
                        },
                        async closeFile() {
                            await persistenceOf(extension.editor)?.close({ discard: true })
                        },
                        getDocContent() {
                            // A code file's text is in the code view, not the
                            // (emptied) prose document.
                            const codeView = persistenceOf(extension.editor)?.codeView
                            if (codeView) return codeView.state.doc.toString()
                            try {
                                return (extension.editor.storage as any).markdown.getMarkdown()
                            } catch {
                                return extension.editor.getText()
                            }
                        },
                        focusEditor() {
                            editorView.focus()
                        },
                        getCurrentFilePath() {
                            // The live current file is the persistence layer's
                            // filepath (updated on every open/create/rename).
                            // Without this the toolbar falls back to its *initial*
                            // filepath, so after creating/opening a file the
                            // displayed path reverts to the original on the next
                            // input reset (e.g. clicking into the editor to type).
                            // With a persistence layer its path is the truth, none
                            // included (a closed file, a workspace's empty tab:
                            // the field once fell back to the first file).
                            const persistence = persistenceOf(extension.editor)
                            if (persistence) return persistence.options.filepath ?? null
                            return extension.options.filepath ?? null
                        },
                    } satisfies ToolbarHost
                    const core = new ToolbarCore(host)
                    toolbarInputs.set(editor, core.input)
                    // The palette's keys with the focus in the toolbar
                    // itself: the note's keymap (above) hears a key only
                    // in the note, so the commands' key pressed again
                    // right after a command had run, the focus still in
                    // the field, did nothing. Matched together, as there
                    // (`Mod-p` alone would take ⇧⌘P).
                    core.dom.addEventListener('keydown', (event) => {
                        if (event.defaultPrevented) return
                        const took = runKeys([
                            [keyFor(editor, 'keys.commands'), () => open('>')],
                            [keyFor(editor, 'keys.palette'), () => open('')],
                        ], event)
                        if (!took) return
                        event.preventDefault()
                        event.stopPropagation()
                    })
                    // Escape gives the focus back to where it was before
                    // the field took it (the note, normally). The field
                    // blurs itself on Escape, which left the focus on
                    // nothing: the palette's key, and typing, then did
                    // nothing until the note was pressed. What held the
                    // focus is noted as the toolbar takes it; a blur to
                    // nothing right after an Escape returns it there, or
                    // to the note (its code view, for a file shown as
                    // code) when that is gone.
                    let before: HTMLElement | null = null
                    let escaped = false
                    core.dom.addEventListener('focusin', (event) => {
                        const from = event.relatedTarget
                        if (from instanceof HTMLElement && !core.dom.contains(from)) before = from
                        else if (!from) before = null
                    })
                    core.dom.addEventListener('keydown', (event) => {
                        escaped = event.key === 'Escape'
                    }, true)
                    core.dom.addEventListener('focusout', (event) => {
                        if (!escaped || event.relatedTarget) return
                        escaped = false
                        queueMicrotask(() => {
                            if (editor.isDestroyed || (document.activeElement && document.activeElement !== document.body)) return
                            if (before?.isConnected && before.getClientRects().length) return before.focus()
                            const code = persistenceOf(editor)?.codeView
                            if (code) code.focus()
                            else editor.view.focus()
                        })
                    })
                    cores.set(editor, core)
                    // Once the toolbar stands in its mount (below).
                    queueMicrotask(() => {
                        sayWaiting(editor, core)
                        // The vault's preparation, if the host says one is
                        // under way (vault-progress.ts), in the same list.
                        drawVaultProgressWith(editor, (progress) => {
                            if (cores.get(editor) === core) core.showProgress(progress)
                        })
                    })
                    // The chrome's small indicators (the live status, the
                    // save state) stand beside it, where the host says
                    // (ui/chrome-end.ts).
                    setToolbarPanel(editor, core.dom, extension.options.indicators?.mount, extension.options.start?.mount)
                    // Show the open file however it was opened (a link, the file
                    // tree, the backlinks), not only from the toolbar itself.
                    const unsubscribe: () => void = persistenceOf(editor)?.subscribe((event) => {
                        // With the host's tabs, the field is the shown tab: it names
                        // the file a tab switch loaded even while focused (a
                        // row chosen with ⌘/Ctrl, Escape in a new tab); what is
                        // being typed in it is kept by `setFilePath` itself.
                        const tabbed = !!extension.options.tabs
                        if (event.type === 'load' && (tabbed || document.activeElement !== core.input)) core.setFilePath(event.path)
                        // Closed (Clear vault, a deleted note): the field
                        // names no file, even while it has the focus, unless
                        // it holds something else being typed.
                        if (event.type === 'close' && (tabbed || document.activeElement !== core.input || core.input.value === event.path)) core.setFilePath(null)
                    }) ?? (() => {})
                    // The host's tabs changed: drawn again (the ones that did
                    // not change are kept).
                    const unsubscribeTabs = extension.options.tabs?.subscribe(() => core.refreshTabs()) ?? (() => {})

                    // Tag the toolbar so the rich-text editor's default styles
                    // apply, plus any consumer-provided class for theming.
                    // The codeblock package's own toolbar lacks this class, so
                    // it's untouched.
                    core.dom.classList.add('ezco-mde-toolbar')
                    // The field's title says the palette's keys as they are
                    // now (the reader's, or this browser's defaults).
                    const describeKeys = () => {
                        const palette = keyLabel(keyFor(editor, 'keys.palette'))
                        const only = keyLabel(keyFor(editor, 'keys.commands'))
                        core.input.title = [palette && `Files, notes and commands (${palette})`, only && `commands alone: ${only} or >`].filter(Boolean).join('; ')
                    }
                    describeKeys()
                    // A setting that could not be written (its file does not
                    // parse, say), or the reader's style sheet not found or
                    // with something refused (user-css.ts): said in the
                    // field, once per problem (the save dot that also said
                    // them is gone; the palette's "Repair the settings file"
                    // mends the first).
                    let toldProblem: string | null = null
                    const tellProblem = () => {
                        const problem = settings?.trouble()?.message ?? userCssOf(editor)?.trouble() ?? null
                        // A word once (a file repaired, where its old text is).
                        if (settings?.notice) {
                            core.showStatus(settings.notice)
                            settings.notice = null
                        }
                        if (problem && problem !== toldProblem) core.showStatus(problem)
                        toldProblem = problem
                    }
                    let wasUnread = false
                    const unsubscribeSettings = settings?.subscribe(() => {
                        describeKeys()
                        tellProblem()
                        // The settings mode's rows follow a file that stops or
                        // starts parsing (its Repair row comes or goes); only
                        // then: drawn again on every change, a row being
                        // pressed was replaced under the press.
                        const unread = !!settings?.config?.problems().some((p) => p.message.includes('could not be read'))
                        if (unread !== wasUnread && core.isSettingsModeActive()) core.refreshSettingsEntries()
                        wasUnread = unread
                    }) ?? (() => {})
                    const unsubscribeCss = userCssOf(editor)?.subscribe(tellProblem) ?? (() => {})
                    const unsubscribeKeys = () => {
                        unsubscribeSettings()
                        unsubscribeCss()
                    }
                    tellProblem()
                    if (className) {
                        for (const cls of className.split(/\s+/).filter(Boolean)) {
                            core.dom.classList.add(cls)
                        }
                    }

                    // Tab/keyboard focus into the search field opens the results
                    // dropdown. A pointer click already opens it (the toolbar's own
                    // click handler), so we only act on non-pointer focus — a
                    // `mousedown` flag distinguishes the two — and dispatch a click
                    // to reuse that same open path.
                    const toolbarInput = core.dom.querySelector('.cm-toolbar-input') as HTMLInputElement | null
                    if (toolbarInput) {
                        // A pointer press immediately before focus means a click is
                        // already opening the dropdown (the toolbar's own handler),
                        // so skip those. The flag clears on the next tick so a stray
                        // mousedown (no following focus) can't wedge it on and
                        // suppress a later genuine keyboard focus.
                        let pointerFocus = false
                        toolbarInput.addEventListener('mousedown', () => {
                            pointerFocus = true
                            setTimeout(() => { pointerFocus = false }, 0)
                        })
                        toolbarInput.addEventListener('focus', () => {
                            if (pointerFocus) return
                            const results = core.dom.querySelector('.cm-search-results')
                            if (!results || results.children.length === 0) {
                                // Non-bubbling: the input's own click handler opens
                                // the dropdown, but if this synthetic click reached
                                // `document` the toolbar's freshly-added click-
                                // outside listener would catch it and close again.
                                toolbarInput.dispatchEvent(new MouseEvent('click', { bubbles: false }))
                            }
                        })
                    }

                    // The editor's root element (the node passed as
                    // `options.element`, into which ProseMirror is mounted).
                    const editorRoot = editorView.dom.parentElement as HTMLElement | null

                    const container = resolveMount(mount, editorRoot)
                    if (container) {
                        container.appendChild(core.dom)
                    } else if (editorRoot?.parentElement) {
                        // Default: above + outside the editor's root element
                        // (and inside the scroll container, so it can stick +
                        // auto-hide).
                        editorRoot.parentElement.insertBefore(core.dom, editorRoot)
                    } else if (editorRoot) {
                        // Fallback (root not yet attached): above the body,
                        // still outside the editable element itself.
                        editorRoot.insertBefore(core.dom, editorView.dom)
                    } else {
                        document.body.appendChild(core.dom)
                    }

                    const cleanups: Array<() => void> = []
                    cleanups.push(setupInputGrow(core.dom))
                    if (autoHide !== false) {
                        cleanups.push(setupAutoHide(core.dom, editorRoot, editorView.dom as HTMLElement))
                    }

                    // A field being typed in when the toolbar was drawn again
                    // (live mode's start or end rebuilds every plugin view):
                    // its text, its selection and the focus carried over, so
                    // what a person typed in it is not lost (a joiner typing
                    // in the title bar as its live session started:
                    // final2-first-click-title-bar).
                    const carried = carriedFields.get(editor)
                    if (carried) {
                        carriedFields.delete(editor)
                        core.input.value = carried.value
                        core.input.focus({ preventScroll: true })
                        core.input.setSelectionRange(carried.start, carried.end)
                        core.input.dispatchEvent(new Event('input', { bubbles: true }))
                    }

                    return {
                        update() { /* ToolbarCore is event-driven */ },
                        destroy() {
                            // Only what is being typed: a field naming the
                            // open file is drawn again naming it anyway.
                            // Only a field the person went to during an input
                            // hold (`fieldClaimed`: pressed or focused then),
                            // and not while a file is being opened (the name
                            // typed was the open's). A field left focused by
                            // what it did (a link pasted and joined, a
                            // commenter's note taking no focus yet) is not
                            // being typed in: carried, the link came back and
                            // kept the keys from the note (acc2-b-1-comment).
                            const persistence = persistenceOf(editor)
                            if (document.activeElement === core.input && persistence?.fieldClaimed && persistence.switching > 0 && !persistence.loads && core.input.value !== (persistence.options.filepath ?? '')) carriedFields.set(editor, { value: core.input.value, start: core.input.selectionStart ?? core.input.value.length, end: core.input.selectionEnd ?? core.input.value.length })
                            unsubscribe()
                            unsubscribeTabs()
                            unsubscribeKeys()
                            toolbarInputs.delete(editor)
                            setToolbarPanel(editor, null)
                            cleanups.forEach((c) => c())
                            core.destroy()
                            core.dom.remove()
                        },
                    }
                },
            }),
        ]
    },
})

/** A focused field's text and selection, between a toolbar taken down and
 *  the one drawn in its place. */
const carriedFields = new WeakMap<object, { value: string; start: number; end: number }>()

/** Each editor's toolbar input, for the palette shortcuts. */
const toolbarInputs = new WeakMap<object, HTMLInputElement>()

/** Focus the toolbar's field of `editor` with `prefix` in it (`>` for the
 *  commands alone), its dropdown open: the palette's keys, and a
 *  workspace's new empty tab. False when the editor has no toolbar. */
export function openToolbarField(editor: object, prefix = ''): boolean {
    const input = toolbarInputs.get(editor)
    if (!input) return false
    input.focus()
    input.value = prefix
    input.dispatchEvent(new Event('input', { bubbles: true }))
    if (!prefix) input.dispatchEvent(new MouseEvent('click', { bubbles: false }))
    return true
}

/** The toolbar's field of `editor`, if it has one (the test surface). */
export const toolbarFieldFor = (editor: object): HTMLInputElement | undefined => toolbarInputs.get(editor)
