// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The editor's configurable keys: the palette's (⌘P, and its commands
 * alone), the block menu's and the comment's, as settings (`keys.*` in
 * `EditorSettingsSchema`), with a default per browser where a browser
 * keeps the editor's default for itself.
 *
 * ## Why per browser
 *
 * Firefox (and Zen, a Firefox) opens a private window on Ctrl/⌘+Shift+P
 * and gives the page no say: the keydown never arrives. So the palette's
 * commands, ⇧⌘P elsewhere, could not be reached there at all. Where the
 * user agent says Firefox or Safari, the commands' default is `Mod-Alt-p`
 * (⌥⌘P, Ctrl+Alt+P), which no browser binds. ProseMirror's keymap matches
 * an Alt combination by its key code as well as by its character, so a
 * Mac's ⌥P typing `π` still matches `p`. A key the reader chose is theirs
 * in every browser: the browser's default stands only for the schema's.
 *
 * ## Why read at each key
 *
 * The settings are a file read after the editor is made (they arrive
 * asynchronously and change while it runs), so a key is looked up when it
 * is pressed (`keyFor`), never fixed in a keymap made at creation.
 *
 * This module imports nothing of `settings.ts` at run time: the schema
 * there is built from `KEY_DEFAULTS` as the module loads, and a cycle
 * would leave it undefined.
 */
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { keydownHandler } from '@tiptap/pm/keymap'
import type { SettingsStorage } from './settings'

/** The keys a reader may choose. */
export type KeyPath =
    | 'keys.palette' | 'keys.commands' | 'keys.blockMenu' | 'keys.comment' | 'keys.save' | 'keys.history'
    // A workspace's (src/lib/workspace): its tabs and splits.
    | 'keys.newTab' | 'keys.closeTab' | 'keys.nextTab' | 'keys.previousTab' | 'keys.splitRight' | 'keys.splitDown'
    | 'keys.nextPane' | 'keys.previousPane'
    // The window's: the side panel beside the note, and the settings page.
    | 'keys.sidePanel' | 'keys.settings'

    // The marks a selection's menu shows a key for (extensions/mark-keys.ts).
    | 'keys.bold' | 'keys.italic' | 'keys.strike' | 'keys.code' | 'keys.link'

/** The schema's defaults (a browser's own default may stand in: `browserKeyDefault`). */
export const KEY_DEFAULTS: Record<KeyPath, string> = {
    'keys.palette': 'Mod-p',
    'keys.commands': 'Mod-Shift-p',
    'keys.blockMenu': 'Mod-/',
    'keys.comment': 'Mod-Alt-m',
    'keys.save': 'Mod-s',
    // ⌘Y is the browsers' own History on a Mac; with ⌥ no browser or
    // desktop binds it (⌥⌘H, the obvious one, is macOS's "hide others").
    'keys.history': 'Mod-Alt-y',
    // A web page never sees Ctrl/⌘ with T, W, N or Tab (nor ⇧ with them) in
    // Chromium or Firefox: a web host's tab keys take ⌥ as well, as ⌥⌘P
    // does. Not Ctrl+Alt+T (GNOME's, Ubuntu's and KDE's "open a terminal",
    // ChromeOS's crosh: the page never gets it), and not ⌥⌘[ or ⌥⌘] (and
    // Ctrl+Alt+[ ]): CodeMirror's fold keys in a code block. Checked
    // against the bindings each documents (Chromium, Firefox, GNOME, KDE,
    // Windows, macOS), not by pressing them: Playwright cannot show what
    // an OS takes (m4-tabs-splits.md). A native host (eznote) gives the
    // browser's own keys as host defaults (`nativeTabKeys`). ⌘\ is VS
    // Code's split, and no browser's.
    'keys.newTab': 'Mod-Alt-n',
    'keys.closeTab': 'Mod-Alt-w',
    'keys.nextTab': 'Mod-Alt-.',
    'keys.previousTab': 'Mod-Alt-,',
    'keys.splitRight': 'Mod-\\',
    'keys.splitDown': 'Mod-Shift-\\',
    // The focus to the next pane, and the one before: O for "other", as
    // Emacs's `C-x o` (other-window), with the tab keys' ⌥. No browser,
    // desktop or CodeMirror keymap binds Ctrl/⌘+Alt+O (Ctrl+Shift+O is
    // Firefox's bookmarks; ⌥⌘← → are Chromium's tabs on a Mac and
    // Ctrl+Alt+← → GNOME's workspaces, so no arrows). The same for a
    // native host: no browser key to give back there.
    'keys.nextPane': 'Mod-Alt-o',
    'keys.previousPane': 'Mod-Alt-Shift-o',
    // ⌥⌘B was the rail's fold before it was a setting (VS Code's ⌘B with
    // the ⌥ a web page needs: ⌘B is bold in the note).
    'keys.sidePanel': 'Mod-Alt-b',
    // ⌘, is every Mac app's Settings; no browser keeps Ctrl+, from a page.
    'keys.settings': 'Mod-,',

    // The marks' keys, Tiptap's own until mission 10 (every editor's:
    // ⌘B, ⌘I, ⇧⌘S, ⌘E), now settings so that the key the selection menu
    // shows beside a mark is the key in effect.
    'keys.bold': 'Mod-b',
    'keys.italic': 'Mod-i',
    'keys.strike': 'Mod-Shift-s',
    'keys.code': 'Mod-e',
    // A link on the selection (mission 10's fix round: the key people
    // expect, and the one hole in the selection menu's first group).
    // Nothing of the editor's or CodeMirror's binds ⌘K; Firefox's own
    // (the search bar) gives way to a page that takes the key, as it does
    // for every editor that links with it.
    'keys.link': 'Mod-k',
}

/**
 * Keys the editor's keymaps bind that are not settings, named so a menu
 * can show them beside the item that does the same (`keyLabel`): Tiptap's
 * own for a heading (`Mod-Alt-<level>`), and the lists' Tab and Shift-Tab.
 * A menu showing one of these shows a fixed key: if one becomes a setting,
 * it moves to `KEY_DEFAULTS` and the menu to `keyFor`.
 *
 * Not here: a quote. Tiptap binds `Mod-Shift-b` for it, but its bold also
 * binds `Mod-B` (for Caps Lock), which prosemirror-keymap matches for a
 * Shift-held B first: ⇧⌘B makes the selection bold, never a quote
 * (selection-menu.test.ts holds this), so no menu may show it.
 */
export const FIXED_KEYS = {
    heading: (level: number) => `Mod-Alt-${level}`,
    /** Tiptap's paragraph key: a heading turned back into text. */
    paragraph: 'Mod-Alt-0',
    indent: 'Tab',
    outdent: 'Shift-Tab',
} as const

/** A native host's tab keys (the keys reach the page there): the ones a
 *  browser keeps for its own tabs. ⌘⇧] and ⌘⇧[ on a Mac; elsewhere
 *  Ctrl+Tab and Ctrl+Shift+Tab, since Ctrl+Shift+[ ] are CodeMirror's
 *  fold keys off the Mac. */
export function nativeTabKeys(mac = isMac()): Partial<Record<KeyPath, string>> {
    return {
        'keys.newTab': 'Mod-t',
        'keys.closeTab': 'Mod-w',
        'keys.nextTab': mac ? 'Mod-Shift-]' : 'Ctrl-Tab',
        'keys.previousTab': mac ? 'Mod-Shift-[' : 'Ctrl-Shift-Tab',
    }
}

/** AltGr held: on Windows it arrives as Ctrl+Alt, and with it a German or
 *  Polish layout types `[`, `]`, `\`, `@`: a character, never a binding. */
const altGraph = (event: KeyboardEvent) => !!event.getModifierState?.('AltGraph')

/** A key as ProseMirror's keymap names it: modifiers (`Mod`, `Ctrl`,
 *  `Alt`, `Shift`, `Meta`, `Cmd`) each followed by `-`, then the key: a
 *  letter, a digit, F1–F12, one of the named keys (Enter, Escape, Space,
 *  Tab, the arrows, Backspace, Delete) or one of `/ . , ; ' [ ] \ - =` and the backquote;
 *  or nothing, for no key. Any other name (`Mod-Foo`) would bind nothing,
 *  so it is not a key: the default stands instead (`effectiveKey`). */
export const KEY_PATTERN = "^$|^(?:(?:Mod|Cmd|Meta|Ctrl|Control|Alt|Shift)-)*(?:[A-Za-z0-9]|F(?:[1-9]|1[0-2])|Enter|Escape|Space|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Backspace|Delete|[/.,;'\\[\\]\\\\=`-])$"

/** The browser, when it is one that keeps one of the editor's default keys. */
export function reservingBrowser(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): 'firefox' | 'safari' | null {
    if (/Firefox\//.test(userAgent)) return 'firefox'
    // Chrome, Edge and the other Chromiums say "Safari" too.
    if (/Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\//.test(userAgent)) return 'safari'
    return null
}

/** The default this browser gets instead of the schema's, if any. */
export function browserKeyDefault(path: KeyPath, userAgent?: string): string | undefined {
    // ⇧⌘P is Firefox's private window (and Zen's); Safari is treated alike.
    // TODO: Safari's binding was not checked on a Mac here; it is on the
    // lead's word, and costs Safari readers nothing but a different key.
    if (path === 'keys.commands' && reservingBrowser(userAgent)) return 'Mod-Alt-p'
    return undefined
}

/** The key in effect for `path`: the reader's choice, else this browser's
 *  default, else the schema's. */
export function effectiveKey(settings: Pick<SettingsStorage, 'chosen' | 'get'> | null, path: KeyPath): string {
    const chosen = settings?.chosen(path)
    // A choice that names no key is no choice (the file's checker drops
    // it too; this holds without one).
    if (typeof chosen === 'string' && new RegExp(KEY_PATTERN).test(chosen)) return chosen
    return browserKeyDefault(path) ?? (settings ? (settings.get(path) as string) : KEY_DEFAULTS[path])
}

function settingsIn(editor: Editor): SettingsStorage | null {
    const s = (editor.storage as unknown as Record<string, unknown>).settings as SettingsStorage | undefined
    return s && typeof s.get === 'function' ? s : null
}

/** The key in effect for `path` in `editor`. */
export const keyFor = (editor: Editor, path: KeyPath): string => effectiveKey(settingsIn(editor), path)

// ==============================================================================
// Matching a key against a binding
// ==============================================================================

// prosemirror-keymap's own matcher (it normalises the names, resolves
// `Mod`, and matches Alt and Shift combinations by key code where the
// character differs), made from all of a plugin's bindings at once: its
// fallbacks (a Shift-held key tried without Shift) come after every exact
// match, so `Mod-p` does not take the `Mod-Shift-p` meant for another
// binding. Kept per set of bindings; a name it cannot read binds nothing.
type Handler = (view: EditorView, event: KeyboardEvent) => boolean

const readable = (binding: string) => {
    if (!binding || !new RegExp(KEY_PATTERN).test(binding)) return false
    try {
        keydownHandler({ [binding]: () => true })
        return true
    } catch {
        return false
    }
}

function handlerFor(bindings: [string, () => boolean][]): Handler {
    const map: Record<string, () => boolean> = {}
    for (const [binding, run] of bindings) {
        if (!readable(binding)) continue
        // Two paths on one key: the first that acts takes it.
        const before = map[binding]
        map[binding] = before ? () => before() || run() : run
    }
    return keydownHandler(Object.fromEntries(Object.entries(map).map(([binding, run]) => [binding, () => run()])))
}

/** Whether `event` is the key `binding` names (prosemirror-keymap's
 *  matching), for a key taken outside ProseMirror's own keydown: in a code
 *  block's CodeMirror, say, whose keys ProseMirror never sees. */
export function matchesKey(binding: string, event: KeyboardEvent): boolean {
    if (!readable(binding)) return false
    // prosemirror-keymap tries a letter held with Shift without its Shift
    // too: `Mod-s` would take the `Mod-Shift-s` meant for another key.
    if (event.shiftKey && /^\p{L}$/u.test(event.key) && !/(?:^|-)Shift-/i.test(binding)) return false
    let hit = false
    keydownHandler({ [binding]: () => (hit = true) })({ state: null, dispatch: null } as unknown as EditorView, event)
    return hit
}

/** Run the first of `bindings` whose key `event` is, all matched at once
 *  (`handlerFor`: an exact match before a Shift-held key tried without
 *  its Shift, so `Mod-\\` does not take the `Mod-Shift-\\` meant for
 *  another), for keys taken outside ProseMirror (a workspace's, on its
 *  element). True when one ran and took the key. */
export function runKeys(bindings: [string, () => boolean][], event: KeyboardEvent): boolean {
    const signature = bindings.map(([binding]) => binding).join('\n')
    let made = handlers.get(signature)
    if (!made) {
        const runs: (() => boolean)[] = []
        made = { runs, handler: handlerFor(bindings.map(([binding], i) => [binding, () => runs[i]()])) }
        handlers.set(signature, made)
    }
    if (altGraph(event)) return false
    // This call's commands, behind the handler made for these keys.
    made.runs.splice(0, made.runs.length, ...bindings.map(([, run]) => run))
    return made.handler({ state: null, dispatch: null } as unknown as EditorView, event)
}
const handlers = new Map<string, { runs: (() => boolean)[]; handler: Handler }>()

/** A ProseMirror plugin running `bindings` on their keys as they are now
 *  (`keyFor` at every keydown). A command returning false lets the key go
 *  on to what comes after. Placed where the extension's own keymap would
 *  be (Tiptap orders an extension's plugins after its keymap).
 *
 *  `builtIn` names, per path, the keys a keymap further down binds for
 *  the same thing (Tiptap's own for a mark, which cannot be configured
 *  away). While the path is on one of them nothing changes; once the
 *  reader has moved the path to another key, a built-in key no binding
 *  here has is taken and does nothing, or that keymap would still answer
 *  it and the old key would go on working beside the new. */
export function keysPlugin(editor: Editor, name: string, bindings: Partial<Record<KeyPath, () => boolean>>, builtIn: Partial<Record<KeyPath, readonly string[]>> = {}): Plugin {
    const entries = Object.entries(bindings) as [KeyPath, () => boolean][]
    const own = Object.entries(builtIn) as [KeyPath, readonly string[]][]
    let made: { signature: string; handler: Handler } | null = null
    return new Plugin({
        key: new PluginKey(name),
        props: {
            handleKeyDown(view, event) {
                if (altGraph(event)) return false
                const keys = entries.map(([path, run]): [string, () => boolean] => [keyFor(editor, path), run])
                for (const [path, built] of own) {
                    const now = keyFor(editor, path)
                    if (built.includes(now)) continue
                    for (const key of built) if (!keys.some(([binding]) => binding === key)) keys.push([key, () => true])
                }
                // A plugin standing ahead of other keymaps (one with
                // `builtIn`) takes a key only with the Shift its binding
                // names. prosemirror-keymap tries a Shift-held letter
                // without its Shift too, which is right for one keymap
                // and wrong for the first of several: `Mod-e` here took
                // ⇧⌘E from the file tree's own keymap further down.
                if (own.length) {
                    const shifted = (binding: string) => /(^|-)Shift-/i.test(binding)
                    for (let i = keys.length - 1; i >= 0; i--) if (shifted(keys[i][0]) !== event.shiftKey) keys.splice(i, 1)
                    if (!keys.length) return false
                }
                const signature = keys.map(([binding]) => binding).join('\n')
                if (made?.signature !== signature) made = { signature, handler: handlerFor(keys) }
                return made.handler(view, event)
            },
        },
    })
}

// ==============================================================================
// Saying a key
// ==============================================================================

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)

/** A binding as a person reads it: `⌥⌘P` on a Mac, `Ctrl+Alt+P` elsewhere. */
export function keyLabel(binding: string, mac = isMac()): string {
    if (!binding) return ''
    const parts = binding.split(/-(?!$)/)
    let key = parts.pop()!
    const mods = new Set(parts.map((p) => p.toLowerCase()))
    if (key.length === 1) key = key.toUpperCase()
    const has = (...names: string[]) => names.some((n) => mods.has(n))
    if (mac) {
        // macOS's order: ⌃ ⌥ ⇧ ⌘.
        return `${has('ctrl', 'control', 'c') ? '⌃' : ''}${has('alt', 'a') ? '⌥' : ''}${has('shift', 's') ? '⇧' : ''}${has('mod', 'cmd', 'meta', 'm') ? '⌘' : ''}${key}`
    }
    const names = [has('mod', 'ctrl', 'control', 'c') && 'Ctrl', has('meta', 'cmd', 'm') && 'Meta', has('alt', 'a') && 'Alt', has('shift', 's') && 'Shift'].filter(Boolean)
    return [...names, key].join('+')
}
