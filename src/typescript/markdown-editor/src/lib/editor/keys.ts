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
export type KeyPath = 'keys.palette' | 'keys.commands' | 'keys.blockMenu' | 'keys.comment' | 'keys.save'

/** The schema's defaults (a browser's own default may stand in: `browserKeyDefault`). */
export const KEY_DEFAULTS: Record<KeyPath, string> = {
    'keys.palette': 'Mod-p',
    'keys.commands': 'Mod-Shift-p',
    'keys.blockMenu': 'Mod-/',
    'keys.comment': 'Mod-Alt-m',
    'keys.save': 'Mod-s',
}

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
    let hit = false
    keydownHandler({ [binding]: () => (hit = true) })({ state: null, dispatch: null } as unknown as EditorView, event)
    return hit
}

/** A ProseMirror plugin running `bindings` on their keys as they are now
 *  (`keyFor` at every keydown). A command returning false lets the key go
 *  on to what comes after. Placed where the extension's own keymap would
 *  be (Tiptap orders an extension's plugins after its keymap). */
export function keysPlugin(editor: Editor, name: string, bindings: Partial<Record<KeyPath, () => boolean>>): Plugin {
    const entries = Object.entries(bindings) as [KeyPath, () => boolean][]
    let made: { signature: string; handler: Handler } | null = null
    return new Plugin({
        key: new PluginKey(name),
        props: {
            handleKeyDown(view, event) {
                const keys = entries.map(([path, run]): [string, () => boolean] => [keyFor(editor, path), run])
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
