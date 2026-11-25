// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The settings page (mission 10, item 1): the settings as a person changes
 * them, in plain words, as a macOS settings window lays them out: a
 * sidebar of sections (a tinted column the height of the page, at its
 * left edge) and a pane whose cards stand in one centred column, their
 * rows a label, one quiet line, and a control (a switch, a segmented
 * control, a pop-up, a slider, a field).
 *
 * It edits the same settings the files hold (`settings.ts`): every
 * control reads `settingsOf(editor).get(path)` and writes `set(path,
 * value, scope)`; a change applies at once, there is no Save. The
 * technical editor of the files stays (the toolbar's settings mode, the
 * file opened as code), and is reachable from the page's Advanced section.
 *
 * ## Where it is drawn
 *
 * In the editor, in the note's place: the page is a child of the editor's
 * row (`.ezco-mde-content`), and while it is shown the note's column, its
 * gutter and its comments are not drawn (`ezco-mde--settings` on the root,
 * styles.ts); the side panel stays. A workspace opens it as a tab
 * (`Workspace.openSettings`: a tab whose path is the reserved
 * `SETTINGS_TAB`, its editor holding no file and showing this page); a
 * single editor shows it over its note with a Done button. A file opened
 * in the editor takes the page away, as it takes a note's place.
 *
 * ## One table
 *
 * `SECTIONS` below is the whole page: each row's setting, its label, its
 * quiet line and its control. A setting in the schema with no row here is
 * simply not on the page; `LEFT_TO_FILES` lists those on purpose, and a
 * test holds the two against the schema, so the next setting added is
 * either given a row or added to that list.
 */
import { Extension, type Editor } from '@tiptap/core'
import { COG_ICON } from '@joinezco/codeblock'
import type { Scope } from '@joinezco/config'
import { KEY_DEFAULTS, keyFor, keyLabel, keysPlugin, type KeyPath } from '../keys'
import { settingsOf, type SettingPath, type SettingsStorage } from '../settings'
import { persistenceOf } from './filesystem'
import { hostOf } from '../host'
import { listHistories, removeAllHistories } from './terminal-history'
import { titleToolbarField } from './toolbar'
import { THEME_CHOICES } from '../ui/app-menu'
import { BORDERS_CHOICES } from '../ui/borders'
import { MENU_ICONS } from '../ui/icons'
import { dismissPopoversWithin } from '../ui/popover'
import { segmented, type Segmented } from '../ui/segmented'
import { chromeRange, rangeFill } from '../ui/range'
import { tabsPlacement } from '../ui/tabs-placement'

// ==============================================================================
// The table: sections, cards, rows
// ==============================================================================

type Control =
    | { kind: 'switch' }
    | { kind: 'segmented'; options: readonly { value: string; label: string; icon?: string }[] }
    | { kind: 'select'; options: readonly { value: string; label: string }[] }
    | { kind: 'slider'; min: number; max: number; step: number; low: string; high: string }
    | { kind: 'font'; options: readonly { value: string; label: string }[]; placeholder: string }
    | { kind: 'number'; min: number; step: number; unit: string }

interface RowSpec {
    path: SettingPath
    /** In plain words. */
    label: string
    /** One quiet line under it, where it helps (a line break in it: two).
     *  What stands between backticks is what a person types: drawn in the
     *  monospace face. What stands between « and » is what the note shows
     *  for it: in the note's own face, a size up (`hinted`). */
    hint?: string
    control: Control
}

interface SectionSpec {
    id: string
    title: string
    icon: string
    cards: { caption?: string; rows: RowSpec[] }[]
    /** Drawn by its own function instead of from rows (the shortcuts, the
     *  advanced section). */
    custom?: 'shortcuts' | 'advanced'
}

const toggle = (path: SettingPath, label: string, hint?: string): RowSpec => ({ path, label, hint, control: { kind: 'switch' } })

/**
 * The faces the Note font's pop-up offers: each written to `editor.font`
 * as the CSS font-family list it is (the setting is one), so the file
 * reads as what it does and a face the computer lacks falls to the next.
 * Any other value in the file is the pop-up's "Custom…".
 */
const NOTE_FONTS = [
    { value: '', label: 'Default (Source Serif 4)' },
    { value: 'ui-serif, Georgia, serif', label: 'Serif' },
    { value: 'ui-sans-serif, system-ui, sans-serif', label: 'Sans-serif' },
    { value: 'ui-monospace, Menlo, monospace', label: 'Monospace' },
] as const

export const SECTIONS: readonly SectionSpec[] = [
    {
        id: 'appearance',
        title: 'Appearance',
        icon: MENU_ICONS.auto,
        cards: [
            {
                rows: [
                    { path: 'appearance.theme', label: 'Theme', hint: 'Auto follows the system.', control: { kind: 'segmented', options: THEME_CHOICES } },
                    // (m11 B: the two designs, docs/borderless.md.)
                    { path: 'appearance.borders', label: 'Borders', hint: 'Lines between the window’s parts, or tints and space alone.', control: { kind: 'segmented', options: BORDERS_CHOICES } },
                ],
            },
            {
                caption: 'The note',
                rows: [
                    { path: 'editor.font', label: 'Note font', hint: 'The face a note’s text is set in.', control: { kind: 'font', options: NOTE_FONTS, placeholder: 'A font on this computer, such as Georgia' } },
                    { path: 'editor.measure', label: 'Text width', hint: 'How wide a note’s column of text is.', control: { kind: 'slider', min: 20, max: 120, step: 1, low: 'Narrow', high: 'Wide' } },
                ],
            },
        ],
    },
    {
        id: 'layout',
        title: 'Layout',
        icon: MENU_ICONS.sidebar,
        // "Tabs" (item 4) only where there are tabs: an editor in a
        // workspace (`offered` below asks `tabsPlacement`).
        cards: [
            {
                rows: [
                    toggle('layout.sidePanel', 'Side panel', 'The outline and the files, beside the note.'),
                    {
                        path: 'layout.tabs',
                        label: 'Tabs',
                        hint: 'In the bar over the note, or as a list in the side panel.',
                        control: { kind: 'segmented', options: [{ value: 'top', label: 'Top bar' }, { value: 'side', label: 'Side panel' }] },
                    },
                ],
            },
        ],
    },
    {
        id: 'typing',
        title: 'Typing',
        icon: MENU_ICONS.typing,
        cards: [
            {
                caption: 'As you type',
                rows: [
                    toggle('typography.emDash', 'Em dashes', '`--` → «—»'),
                    toggle('typography.ellipsis', 'Ellipses', '`...` → «…»'),
                    toggle('typography.doubleQuotes', 'Curly double quotes', '`"x"` → «“x”»'),
                    toggle('typography.singleQuotes', 'Curly single quotes', '`it\'s` → «it’s»'),
                ],
            },
        ],
    },
    {
        id: 'notes',
        title: 'Notes',
        icon: MENU_ICONS.note,
        cards: [
            { rows: [toggle('files.autosave', 'Save as you type', 'Off: a note is saved only when you save it.')] },
            {
                caption: 'Properties',
                rows: [
                    toggle('frontMatter.collapsed', 'Fold a note’s properties', 'The properties at the top of a note, folded to one line.'),
                    {
                        path: 'frontMatter.summary',
                        label: 'The folded line shows',
                        control: {
                            kind: 'select',
                            options: [
                                { value: 'hidden', label: 'A blank line' },
                                { value: 'properties', label: 'The values' },
                                { value: 'count', label: 'How many' },
                                { value: 'none', label: 'No line at all' },
                            ],
                        },
                    },
                ],
            },
            {
                caption: 'Terminal',
                rows: [toggle('terminal.history', 'Keep terminal history', 'What a terminal prints is written to a file in the vault (`.terminal/`), secrets included, so it is there when you reopen the note. The editor does not send it with a share or a live session; an export, a backup or a sync tool of the vault’s folder includes it (git is told to ignore it). Off: nothing is written.')],
            },
            {
                caption: 'History',
                rows: [{ path: 'history.gap', label: 'Group saves within', hint: 'Saves closer together than this are one entry in a note’s history.', control: { kind: 'number', min: 0, step: 1, unit: 'minutes' } }],
            },
        ],
    },
    {
        id: 'comments',
        title: 'Comments',
        icon: MENU_ICONS.comment,
        cards: [
            {
                caption: 'The panel',
                rows: [
                    toggle('comments.panel', 'Show the comments panel', 'All of a note’s comments in a column beside it.'),
                    toggle('comments.anchored', 'Keep each comment level with its text'),
                    toggle('comments.showResolved', 'Show resolved comments'),
                ],
            },
            {
                caption: 'In the note',
                rows: [
                    toggle('comments.openOnClick', 'Open a comment by clicking its text'),
                    toggle('comments.inline', 'Make room in the note for an open comment', 'Off: it opens over the lines that follow.'),
                    toggle('comments.beside', 'Open a comment beside its paragraph', 'Off: under the paragraph.'),
                ],
            },
        ],
    },
    {
        id: 'links',
        title: 'Links and media',
        icon: MENU_ICONS.link,
        cards: [
            {
                caption: 'Link previews',
                rows: [
                    toggle('linkPreviews.cards', 'Link cards', 'A link on a line of its own shows a card under it.'),
                    toggle('linkPreviews.hover', 'Preview a link when the pointer rests on it'),
                    toggle('linkPreviews.popover', 'Preview a link when it is pressed'),
                ],
            },
            {
                caption: 'Media',
                rows: [
                    toggle('embeds.players', 'Players for video and audio links', 'A player loads only when it is pressed.'),
                    toggle('embeds.media', 'Show pictures, media and PDFs kept in the vault'),
                ],
            },
        ],
    },
    {
        id: 'sharing',
        title: 'Sharing',
        icon: MENU_ICONS.people,
        cards: [
            {
                rows: [
                    toggle('live.auto', 'Go live when a note is shared'),
                    toggle('live.showAuthors', 'Colour each writer’s text'),
                    toggle('live.presence', 'Show where the others are typing'),
                    toggle('live.bridge', 'Join the people of two links', 'A note shared by two links: everyone edits live together.'),
                ],
            },
        ],
    },
    { id: 'shortcuts', title: 'Shortcuts', icon: MENU_ICONS.keyboard, cards: [], custom: 'shortcuts' },
    { id: 'advanced', title: 'Advanced', icon: MENU_ICONS.sliders, cards: [], custom: 'advanced' },
]

/**
 * The settings this page leaves to the files, on purpose: said on the page
 * (Advanced, in one sentence: `what` is the README's and the record's
 * wording, not the page's) and in the README. With the keys' own values (shown under
 * Shortcuts, changed in the file), these and `SECTIONS`' rows are every
 * setting of the schema (settings-page.test.ts).
 */
export const LEFT_TO_FILES: readonly { path: SettingPath; what: string }[] = [
    { path: 'editor.css', what: 'a style sheet of your own for the note' },
    { path: 'frontMatter.quiet', what: 'which properties the folded line leaves out' },
    { path: 'comments.step', what: 'how far a comment steps out towards its text' },
    // The editor's own notes to itself.
    { path: 'doodle.colours', what: 'the colours last picked for a doodle' },
    { path: 'doodle.customTip', what: 'the brush tip last drawn' },
    // Only where the host keeps its vault in the browser, on the page's
    // Advanced section then.
]

/** What each key does, in plain words (the Shortcuts section). */
const KEY_NAMES: Record<KeyPath, string> = {
    'keys.palette': 'Open a file or a note',
    'keys.commands': 'Command palette',
    'keys.settings': 'Settings',
    'keys.save': 'Save',
    'keys.sidePanel': 'Side panel',
    'keys.blockMenu': 'Block menu',
    'keys.comment': 'Comment on the selection',
    'keys.history': 'History',
    'keys.bold': 'Bold',
    'keys.italic': 'Italic',
    'keys.strike': 'Strikethrough',
    'keys.code': 'Inline code',
    'keys.link': 'Link',
    'keys.newTab': 'New tab',
    'keys.closeTab': 'Close tab',
    'keys.nextTab': 'Next tab',
    'keys.previousTab': 'Previous tab',
    'keys.splitRight': 'Split right',
    'keys.splitDown': 'Split down',
    'keys.nextPane': 'Next pane',
    'keys.previousPane': 'Previous pane',
}
/** The Shortcuts section's cards: the keys in the order a person looks. */
const KEY_GROUPS: { caption: string; keys: KeyPath[]; workspace?: boolean }[] = [
    { caption: 'Finding things', keys: ['keys.palette', 'keys.commands', 'keys.settings', 'keys.save'] },
    { caption: 'The note', keys: ['keys.bold', 'keys.italic', 'keys.strike', 'keys.code', 'keys.link', 'keys.blockMenu', 'keys.comment'] },
    { caption: 'Around the note', keys: ['keys.sidePanel', 'keys.history'] },
    { caption: 'Tabs and panes', keys: ['keys.newTab', 'keys.closeTab', 'keys.nextTab', 'keys.previousTab', 'keys.splitRight', 'keys.splitDown', 'keys.nextPane', 'keys.previousPane'], workspace: true },
]

const SCOPE_NAMES: Record<Scope, string> = { device: 'This device', global: 'Everywhere', instance: 'This app' }
/** What each scope means: its second words in the pop-up that picks one. */
const SCOPE_MEANS: Record<Scope, string> = { device: 'only here', global: 'every device that opens this vault', instance: 'only in this app' }

// ==============================================================================
// The extension
// ==============================================================================

/** What a host that draws the page some other way (a workspace: as a tab)
 *  gives the page's editor. */
export interface SettingsPageHost {
    /** Open the page (the workspace's tab); `openSettings` goes here. */
    open?: (section?: string) => void
    /** Where the page writes (a workspace's one settings for all its
     *  editors), instead of this editor's own. */
    settings?: () => Pick<SettingsStorage, 'set' | 'unset'>
    /** Open a settings file as code (in a tab of its own), instead of in
     *  this editor. */
    openFile?: (path: string) => void
}

export interface SettingsPageStorage {
    /** Whether the page stands in the note's place. */
    shown: boolean
    /** The section shown, or last shown (a `SECTIONS` id). */
    section: string
    /** Set by a workspace on each of its editors. */
    host: SettingsPageHost | null
    /** The focus into the page: on the page itself, which draws no ring
     *  (Tab, or an arrow, goes to the shown section's row of the sidebar). */
    focus(): void
    /** @internal The page, while it is built. */
    page: Page | null
    /** @internal Stop hearing of files loaded in the editor (`onCreate`). */
    unsubscribe: (() => void) | null
}

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        settingsPage: {
            /** Open the settings page (at `section`, a `SECTIONS` id): as
             *  a tab where the host has tabs, else in the note's place. */
            openSettings: (section?: string) => ReturnType
            /** Show the settings page in this editor, in the note's place. */
            showSettingsPage: (section?: string) => ReturnType
            /** Put the note back. */
            hideSettingsPage: () => ReturnType
        }
    }
}

/** The settings page of `editor`, or null in an editor without settings. */
export function settingsPageOf(editor: Editor): SettingsPageStorage | null {
    const s = (editor.storage as unknown as Record<string, unknown>).settingsPage as SettingsPageStorage | undefined
    return s && typeof s.focus === 'function' ? s : null
}

export const SettingsPage = Extension.create<Record<string, never>, SettingsPageStorage>({
    name: 'settingsPage',

    addStorage() {
        return {
            shown: false,
            section: SECTIONS[0].id,
            host: null,
            page: null,
            unsubscribe: null,
            focus() {
                this.page?.focus()
            },
        }
    },

    addCommands() {
        return {
            openSettings:
                (section) =>
                ({ editor }) => {
                    const storage = settingsPageOf(editor)
                    if (!storage) return false
                    if (storage.host?.open) storage.host.open(section)
                    else editor.commands.showSettingsPage(section)
                    return true
                },
            showSettingsPage:
                (section) =>
                ({ editor }) => {
                    const storage = settingsPageOf(editor)
                    const settings = settingsOf(editor)
                    const root = editor.view.dom.closest<HTMLElement>('.ezco-mde')
                    const row = root?.querySelector<HTMLElement>(':scope > .ezco-mde-content')
                    if (!storage || !settings || !root || !row) return false
                    if (section && SECTIONS.some((s) => s.id === section)) storage.section = section
                    if (!storage.page) storage.page = buildPage(editor, storage, settings)
                    const page = storage.page
                    if (!page.element.isConnected) row.appendChild(page.element)
                    // What the note had floating (a menu, a popover) goes
                    // with it; so does a file shown as code.
                    dismissPopoversWithin(root)
                    root.classList.add('ezco-mde--settings')
                    storage.shown = true
                    page.show(storage.section)
                    // The field says what the editor shows (no file: a
                    // cog and "Settings"), where it names a file otherwise.
                    if (!persistenceOf(editor)?.options.filepath) titleToolbarField(editor, 'Settings', COG_ICON)
                    page.focus()
                    return true
                },
            hideSettingsPage:
                () =>
                ({ editor }) => {
                    const storage = settingsPageOf(editor)
                    if (!storage?.shown) return false
                    const root = editor.view.dom.closest<HTMLElement>('.ezco-mde')
                    root?.classList.remove('ezco-mde--settings')
                    storage.page?.element.remove()
                    storage.shown = false
                    titleToolbarField(editor, null)
                    return true
                },
        }
    },

    onCreate() {
        // A file opened in the editor (the field, ⌘P, a link) takes the
        // page's place, as it takes a note's.
        // (Stopped with the editor: the listener holds the editor, and a
        // file's load that ends after the editor went would ask a
        // destroyed editor for a command.)
        const editor = this.editor
        this.storage.unsubscribe =
            persistenceOf(editor)?.subscribe((event) => {
                if (event.type === 'load' && settingsPageOf(editor)?.shown) editor.commands.hideSettingsPage()
            }) ?? null
    },

    onDestroy() {
        this.storage.unsubscribe?.()
        this.storage.unsubscribe = null
        this.storage.page?.destroy()
        this.storage.page = null
    },

    addProseMirrorPlugins() {
        // `keys.settings` (⌘,) from the note. (A workspace takes the key
        // itself, from anywhere in it, before this.)
        return [keysPlugin(this.editor, 'settingsPageKeys', { 'keys.settings': () => this.editor.commands.openSettings() })]
    },
})

// ==============================================================================
// The page
// ==============================================================================

interface Page {
    readonly element: HTMLElement
    show(section: string): void
    focus(): void
    destroy(): void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

/** A quiet line: what stands between backticks drawn as typed text, what
 *  stands between « and » as the note shows it. */
/** How many terminal records "Delete all terminal history" deleted in an
 *  editor's page: said on the row until the page goes, however often the
 *  page is drawn again in between. */
const deletedRecords = new WeakMap<object, number>()

function hinted(text: string, className = 'ezco-mde-settings-hint'): HTMLElement {
    const node = el('div', className)
    for (const part of text.split(/(`[^`]*`|«[^»]*»)/)) {
        if (!part) continue
        if (part.startsWith('`')) node.append(el('code', 'ezco-mde-settings-code', part.slice(1, -1)))
        else if (part.startsWith('«')) node.append(el('span', 'ezco-mde-settings-result', part.slice(1, -1)))
        else node.append(part)
    }
    return node
}

/** A binding as keycaps: one per modifier and one for the key. */
export function keycaps(binding: string, mac?: boolean): string[] {
    const label = keyLabel(binding, mac)
    if (!label) return []
    // Off the Mac the label is `Ctrl+Alt+P`; on it `⌥⌘P`, the modifiers
    // one symbol each and the rest the key (`F1`, `Enter`).
    if (label.includes('+')) return label.split('+')
    const mods = [...label].filter((ch) => '⌃⌥⇧⌘'.includes(ch))
    return [...mods, [...label].slice(mods.length).join('')]
}

let pages = 0

function buildPage(editor: Editor, storage: SettingsPageStorage, settings: SettingsStorage): Page {
    const id = `ezco-mde-settings-${++pages}`
    // The page: [ side: the tinted column, the sidebar's rows in it,
    // staying at the top while a long section scrolls | pane: the rest,
    // its one column of cards centred in it ].
    const element = el('div', 'ezco-mde-settings-page')
    // The page takes the focus itself when it opens (`focus` below): a
    // ring belongs to a key pressed on the sidebar, not to opening.
    element.tabIndex = -1
    const layout = el('div', 'ezco-mde-settings')
    const side = el('div', 'ezco-mde-settings-side')
    const sidebar = el('div', 'ezco-mde-settings-sidebar')
    sidebar.setAttribute('role', 'tablist')
    sidebar.setAttribute('aria-label', 'Settings')
    sidebar.setAttribute('aria-orientation', 'vertical')
    side.appendChild(sidebar)
    const pane = el('div', 'ezco-mde-settings-pane')
    pane.setAttribute('role', 'tabpanel')
    pane.id = `${id}-pane`
    const column = el('div', 'ezco-mde-settings-column')
    pane.appendChild(column)
    layout.append(side, pane)
    element.appendChild(layout)

    /** The scope the page edits: where the chrome's own choices go (the
     *  device) until another is picked under Advanced. */
    let scope: Scope = settings.chromeScope
    /** What each drawn control does when the settings change. */
    let syncs: (() => void)[] = []
    /** The row whose control was last used: where a failed write is said. */
    let last: SettingPath | null = null

    /** The sections this editor offers: a row only where the editor's
     *  schema has its setting (no Comments while comments are off, no
     *  link previews without a host that fetches them, no Sharing
     *  without a share), a section only with a row left. */
    const offered = (path: string): boolean => {
        // Where a pane's tabs stand means nothing to an editor that is not
        // in a workspace (it has no tabs).
        if (path === 'layout.tabs' && tabsPlacement(editor) === null) return false
        const [group, key] = path.split('.')
        const properties = (settings.schema.properties ?? {}) as Record<string, { properties?: Record<string, unknown> }>
        return !!properties[group]?.properties && key in properties[group].properties!
    }
    const sections = SECTIONS.map((section) => ({ ...section, cards: section.cards.map((card) => ({ ...card, rows: card.rows.filter((row) => offered(row.path)) })).filter((card) => card.rows.length > 0) })).filter(
        (section) => section.custom || section.cards.length > 0,
    )

    const writer = () => storage.host?.settings?.() ?? settings
    const write = (path: SettingPath, value: unknown) => {
        last = path
        void (writer().set as (path: SettingPath, value: unknown, scope: Scope) => Promise<void>)(path, value, scope)
    }
    /**
     * Reset: the default again, so the choice is taken out of every scope
     * that holds it. (Out of the page's scope alone, a Reset shown for a
     * choice made Everywhere did nothing on a page editing This device:
     * host review m118, finding 5.) One after another: each is a write to
     * its own file.
     */
    const reset = (path: SettingPath) => {
        last = path
        const held = settings.chosenIn(path)
        void (async () => {
            for (const each of held.length ? held : [scope]) await writer().unset(path, each)
        })()
    }
    const openFile = (path: string | null) => {
        if (!path) return
        if (storage.host?.openFile) storage.host.openFile(path)
        else void persistenceOf(editor)?.loadFile(path)
    }

    // ---- The sidebar: one row per section, the shown one filled; ↑/↓
    // (←/→ too: under 620px it is a row of pills) move and show.
    const tabs = sections.map((section) => {
        const tab = el('button', 'ezco-mde-settings-tab')
        tab.type = 'button'
        tab.setAttribute('role', 'tab')
        tab.id = `${id}-tab-${section.id}`
        tab.dataset.section = section.id
        tab.setAttribute('aria-controls', pane.id)
        const icon = el('span', 'ezco-mde-settings-tab-icon')
        icon.innerHTML = section.icon
        tab.append(icon, el('span', 'ezco-mde-settings-tab-label', section.title))
        tab.addEventListener('click', () => show(section.id))
        sidebar.appendChild(tab)
        return tab
    })
    const onArrows = (event: KeyboardEvent) => {
        const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : event.key === 'Home' ? -Infinity : event.key === 'End' ? Infinity : 0
        if (!step) return
        event.preventDefault()
        event.stopPropagation()
        const at = sections.findIndex((s) => s.id === storage.section)
        const next = Math.max(0, Math.min(sections.length - 1, step === -Infinity ? 0 : step === Infinity ? sections.length - 1 : at + step))
        show(sections[next].id)
        tabs[next].focus()
    }
    sidebar.addEventListener('keydown', onArrows)
    // With the focus on the page itself (as it opens), the arrows are the
    // sidebar's all the same: there is nothing else they could mean yet.
    element.addEventListener('keydown', (event) => {
        if (event.target === element) onArrows(event)
    })

    // ---- Under 720px the sidebar is a row of pills that scrolls: an edge
    // with more past it fades (`data-more`, styles.ts), and the chosen
    // pill is brought to the middle of what shows.
    const more = () => {
        const start = sidebar.scrollLeft > 1
        const end = sidebar.scrollLeft + sidebar.clientWidth < sidebar.scrollWidth - 1
        const at = start && end ? 'both' : start ? 'start' : end ? 'end' : ''
        if (at) sidebar.dataset.more = at
        else delete sidebar.dataset.more
    }
    const reveal = (tab: HTMLElement) => {
        if (sidebar.scrollWidth > sidebar.clientWidth) sidebar.scrollLeft = tab.offsetLeft - sidebar.offsetLeft - (sidebar.clientWidth - tab.offsetWidth) / 2
        more()
    }
    sidebar.addEventListener('scroll', more, { passive: true })
    // The page's width changes (a pane resized, a side panel shown): the
    // pills may fit now, or no longer.
    const resizes = typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
              more()
              level()
          })
        : null
    resizes?.observe(sidebar)
    // ---- The pop-ups of a section are one width (S8): each is as wide as
    // its own longest choice by itself, and three widths down one right
    // edge read as a mistake. Measured, since the words decide it.
    const level = () => {
        const selects = [...column.querySelectorAll<HTMLElement>('.ezco-mde-select > select')]
        for (const select of selects) select.style.minWidth = ''
        const widest = Math.max(0, ...selects.map((select) => select.offsetWidth))
        // (Not drawn yet, a hidden tab's page: measured when it is.)
        if (widest > 0 && selects.length > 1) for (const select of selects) select.style.minWidth = `${widest}px`
    }

    // ---- A row of the pane: label and quiet line at the left, the
    // control at the right, a Reset beside it while the value is a choice.
    function rowOf(spec: RowSpec): HTMLElement {
        const row = el('div', 'ezco-mde-settings-row')
        row.dataset.path = spec.path
        const text = el('div', 'ezco-mde-settings-row-text')
        const label = el('div', 'ezco-mde-settings-label', spec.label)
        label.id = `${id}-label-${spec.path}`
        text.appendChild(label)
        if (spec.hint) text.appendChild(hinted(spec.hint))
        // Said while a scope more particular than the one being edited
        // holds this setting: what is written here is hidden by it (the
        // control goes back to that scope's value), and the row says why.
        const over = el('div', 'ezco-mde-settings-hint ezco-mde-settings-over')
        over.hidden = true
        text.appendChild(over)
        const status = el('div', 'ezco-mde-settings-status')
        status.hidden = true
        text.appendChild(status)
        const end = el('div', 'ezco-mde-settings-control')
        const undo = el('button', 'ezco-mde-settings-reset')
        undo.type = 'button'
        undo.innerHTML = MENU_ICONS.reset
        undo.title = 'Reset to the default'
        undo.setAttribute('aria-label', `Reset ${spec.label} to the default`)
        undo.addEventListener('click', () => reset(spec.path))
        end.appendChild(undo)
        const value = () => settings.get(spec.path) as unknown
        const control = spec.control
        let sync: () => void
        /** A line of the row's own under its two sides (the font's field). */
        let under: HTMLElement | null = null
        if (control.kind === 'switch') {
            const button = el('button', 'ezco-mde-switch')
            button.type = 'button'
            button.setAttribute('role', 'switch')
            button.setAttribute('aria-labelledby', label.id)
            button.addEventListener('click', () => write(spec.path, !(value() as boolean)))
            end.appendChild(button)
            sync = () => button.setAttribute('aria-checked', String(!!value()))
        } else if (control.kind === 'segmented') {
            const group: Segmented<string> = segmented({ options: control.options, value: String(value()), label: spec.label, labels: true, onChoose: (next) => write(spec.path, next) })
            end.appendChild(group.element)
            sync = () => group.set(String(value()))
        } else if (control.kind === 'select') {
            const wrap = el('span', 'ezco-mde-select')
            const select = el('select')
            select.setAttribute('aria-labelledby', label.id)
            for (const option of control.options) {
                const node = el('option', undefined, option.label)
                node.value = option.value
                select.appendChild(node)
            }
            select.addEventListener('change', () => write(spec.path, select.value))
            wrap.append(select)
            wrap.insertAdjacentHTML('beforeend', MENU_ICONS.chevronDown)
            end.appendChild(wrap)
            sync = () => {
                select.value = String(value())
            }
        } else if (control.kind === 'slider') {
            const wrap = el('span', 'ezco-mde-slider')
            const range = el('input')
            range.type = 'range'
            range.min = String(control.min)
            range.max = String(control.max)
            range.step = String(control.step)
            range.setAttribute('aria-labelledby', label.id)
            // No number beside it (S3: "38" of what?): its ends say what
            // the travel means. Let go, the setting is written (a write
            // per pixel of travel would be a file write per pixel).
            chromeRange(range)
            range.addEventListener('change', () => write(spec.path, Number(range.value)))
            wrap.append(el('span', 'ezco-mde-slider-end', control.low), range, el('span', 'ezco-mde-slider-end', control.high))
            end.appendChild(wrap)
            sync = () => {
                if (document.activeElement === range) return
                range.value = String(value())
                rangeFill(range)
            }
        } else if (control.kind === 'font') {
            // A pop-up of the faces by name; "Custom…" shows a field under
            // the row for any other. A value that is none of the named
            // ones (typed here, or in the file) is Custom.
            const CUSTOM = 'custom'
            const wrap = el('span', 'ezco-mde-select')
            const select = el('select')
            select.setAttribute('aria-labelledby', label.id)
            for (const option of [...control.options, { value: CUSTOM, label: 'Custom…' }]) {
                const node = el('option', undefined, option.label)
                node.value = option.value
                select.appendChild(node)
            }
            wrap.append(select)
            wrap.insertAdjacentHTML('beforeend', MENU_ICONS.chevronDown)
            end.appendChild(wrap)
            const line = el('div', 'ezco-mde-settings-under')
            const input = el('input', 'ezco-mde-settings-field')
            input.type = 'text'
            input.placeholder = control.placeholder
            input.spellcheck = false
            input.setAttribute('aria-label', `${spec.label}: a font’s name`)
            line.appendChild(input)
            under = line
            /** Custom… was picked here: the field stays while the value is
             *  still a named face's (nothing typed yet). */
            let asked = false
            select.addEventListener('change', () => {
                asked = select.value === CUSTOM
                if (!asked) return write(spec.path, select.value)
                sync()
                input.focus()
                input.select()
            })
            input.addEventListener('change', () => write(spec.path, input.value.trim()))
            sync = () => {
                const now = String(value() ?? '')
                const custom = asked || !control.options.some((option) => option.value === now)
                select.value = custom ? CUSTOM : now
                line.hidden = !custom
                if (document.activeElement !== input) input.value = now
            }
        } else {
            const wrap = el('span', 'ezco-mde-number')
            const input = el('input', 'ezco-mde-settings-field')
            input.type = 'number'
            input.min = String(control.min)
            input.step = String(control.step)
            input.setAttribute('aria-labelledby', label.id)
            input.addEventListener('change', () => {
                // The field's number, not its text: emptied or half typed
                // ("1e") its text is '', and `Number('')` is 0, which was
                // written (host review m118, finding 7). No number, or
                // one under the least: nothing written, the setting shown
                // again.
                const next = input.valueAsNumber
                if (Number.isFinite(next) && next >= control.min) write(spec.path, next)
                else input.value = String(value())
            })
            wrap.append(input, el('span', 'ezco-mde-number-unit', control.unit))
            end.appendChild(wrap)
            sync = () => {
                if (document.activeElement !== input) input.value = String(value())
            }
        }
        syncs.push(() => {
            sync()
            // Reset: only for a value someone chose (a default has nothing
            // to go back to).
            undo.hidden = settings.chosen(spec.path) === undefined
            const order = settings.scopes()
            const editing = order.includes(scope) ? scope : 'global'
            const above = settings.chosenIn(spec.path).filter((each) => order.indexOf(each) > order.indexOf(editing))
            over.hidden = above.length === 0
            if (above.length) over.textContent = `${SCOPE_NAMES[above[above.length - 1]]} has its own choice, which is the one used here. Reset clears it.`
            // A choice not written, said where it was made, with its cure.
            const trouble = last === spec.path ? settings.trouble() : null
            status.hidden = !trouble
            if (trouble) {
                status.replaceChildren(el('span', undefined, trouble.message.replace(/; Repair it with the palette.*$/, '.')))
                if (/does not parse|not read/.test(trouble.message)) status.appendChild(repairButton())
            }
        })
        // The terminal's records (terminal-history.ts): how many are kept
        // in this vault, and all of them deleted at a press. Under the
        // switch whichever way it is set: off writes nothing more but
        // deletes nothing, and a record hidden while it is off (or one no
        // fence names any more) can be reached from nowhere else.
        if (spec.path === 'terminal.history') {
            const line = el('div', 'ezco-mde-settings-under ezco-mde-settings-records')
            const said = el('span', 'ezco-mde-settings-hint')
            const remove = el('button', 'ezco-mde-settings-button', 'Delete all terminal history')
            remove.type = 'button'
            line.append(said, remove)
            line.hidden = true
            const fs = () => persistenceOf(editor)?.options.fs
            const count = async (deleted = deletedRecords.get(editor)) => {
                if (deleted !== undefined) deletedRecords.set(editor, deleted)
                const store = fs()
                const kept = store ? (await listHistories(store)).length : 0
                const records = (n: number) => `${n} terminal record${n === 1 ? '' : 's'}`
                said.textContent = deleted !== undefined ? `Deleted ${records(deleted)}.${kept ? ` ${records(kept)} could not be deleted.` : ''}` : `${records(kept)} ${kept === 1 ? 'is' : 'are'} kept in this vault.`
                remove.hidden = kept === 0
                line.hidden = kept === 0 && deleted === undefined
            }
            remove.addEventListener('click', () => {
                const store = fs()
                if (store) void removeAllHistories(store).then((deleted) => count(deleted))
            })
            void count()
            // Counted again when the switch is flipped: that is when the
            // reader asks what is left.
            const flipped = sync
            sync = () => {
                flipped()
                void count()
            }
            under = line
        }
        row.append(text, end)
        if (under) {
            row.classList.add('ezco-mde-settings-row--under')
            row.appendChild(under)
        }
        return row
    }

    const repairButton = () => {
        const button = el('button', 'ezco-mde-settings-button', 'Repair the settings file')
        button.type = 'button'
        button.addEventListener('click', () => void settings.repair())
        return button
    }
    const card = (rows: HTMLElement[], caption?: string) => {
        const group = el('section', 'ezco-mde-settings-group')
        if (caption) group.appendChild(el('div', 'ezco-mde-settings-caption', caption))
        const box = el('div', 'ezco-mde-settings-card')
        box.append(...rows)
        group.appendChild(box)
        return group
    }
    /** A row that holds something other than a setting's control. */
    const plainRow = (label: string, hint: string | null, ...controls: HTMLElement[]) => {
        const row = el('div', 'ezco-mde-settings-row')
        const text = el('div', 'ezco-mde-settings-row-text')
        text.appendChild(el('div', 'ezco-mde-settings-label', label))
        for (const each of hint?.split('\n') ?? []) text.appendChild(hinted(each))
        const end = el('div', 'ezco-mde-settings-control')
        end.append(...controls)
        row.append(text, end)
        return row
    }
    const button = (label: string, press: () => void) => {
        const b = el('button', 'ezco-mde-settings-button', label)
        b.type = 'button'
        b.addEventListener('click', press)
        return b
    }

    // ---- Shortcuts: every key, read-only, as keycaps.
    function shortcuts(): HTMLElement[] {
        const groups = KEY_GROUPS.filter((group) => !group.workspace || !!storage.host?.open).map((group) =>
            card(
                group.keys
                    .filter((path) => path in KEY_DEFAULTS && offered(path))
                    .map((path) => {
                        const keys = el('span', 'ezco-mde-keycaps')
                        const row = plainRow(KEY_NAMES[path], null, keys)
                        row.dataset.path = path
                        syncs.push(() => {
                            const caps = keycaps(keyFor(editor, path))
                            keys.replaceChildren(...(caps.length ? caps.map((cap) => el('kbd', 'ezco-mde-keycap', cap)) : [el('span', 'ezco-mde-settings-hint', 'None')]))
                        })
                        return row
                    }),
                group.caption,
            ),
        )
        // TODO: a key recorder, so a key is changed here. Until then the
        // keys are changed where they are kept.
        const change = card([
            plainRow(
                'Change a shortcut',
                'In the settings file, a line for each key.\n`bold: Mod-Shift-b` (Mod is ⌘ on a Mac, Ctrl elsewhere)',
                button('Change in the settings file', () => openFile(settings.file(scope) ?? settings.file('global'))),
            ),
        ])
        return [...groups, change]
    }

    // ---- Advanced: which file the page writes, the file itself, what the
    // page leaves to it.
    function advanced(): HTMLElement[] {
        const out: HTMLElement[] = []
        const scopes = settings.scopes()
        const wrap = el('span', 'ezco-mde-select')
        const select = el('select')
        select.setAttribute('aria-label', 'Apply changes to')
        for (const each of scopes) {
            const option = el('option', undefined, SCOPE_NAMES[each])
            option.value = each
            select.appendChild(option)
        }
        // What each scope means is said in the list, as each choice's
        // second words; the pop-up at rest shows the name alone (a
        // platform's pop-up is as wide as its longest choice: with the
        // meanings in it at rest it was 350px of "This device"). So the
        // choices are spelled out while the pop-up has the focus, its
        // width held as it was.
        const spell = (out: boolean) => {
            select.style.width = out ? `${select.offsetWidth}px` : ''
            for (const option of select.options) option.textContent = out ? `${SCOPE_NAMES[option.value as Scope]} (${SCOPE_MEANS[option.value as Scope]})` : SCOPE_NAMES[option.value as Scope]
        }
        select.addEventListener('focus', () => spell(true))
        select.addEventListener('blur', () => spell(false))
        // The file's path on a line of its own: its folders give way (an
        // ellipsis in the middle) before its name does; whole in its title.
        const path = el('code', 'ezco-mde-settings-path')
        const [folders, fileName] = [el('span', 'ezco-mde-settings-path-start'), el('span', 'ezco-mde-settings-path-end')]
        path.append(folders, fileName)
        select.addEventListener('change', () => {
            scope = select.value as Scope
            sync()
        })
        wrap.append(select)
        wrap.insertAdjacentHTML('beforeend', MENU_ICONS.chevronDown)
        // What the page leaves to the file (`LEFT_TO_FILES`, the keys),
        // in one sentence a person can act on, beside the way there.
        const file = plainRow(
            'Settings file',
            'A few settings have no control on this page: they are in this file.',
            button('Open settings file', () => openFile(settings.file(scope) ?? settings.file('global'))),
        )
        file.querySelector('.ezco-mde-settings-row-text')!.appendChild(path)
        const repair = plainRow('The settings file does not read', null, repairButton())
        repair.classList.add('ezco-mde-settings-row--trouble')
        const repairWhy = el('div', 'ezco-mde-settings-hint')
        repair.querySelector('.ezco-mde-settings-row-text')!.appendChild(repairWhy)
        syncs.push(() => {
            select.value = scopes.includes(scope) ? scope : 'global'
            const whole = settings.file(scopes.includes(scope) ? scope : 'global') ?? ''
            const cut = whole.lastIndexOf('/')
            folders.textContent = cut > 0 ? whole.slice(0, cut) : ''
            fileName.textContent = cut > 0 ? whole.slice(cut) : whole
            path.title = whole
            const trouble = settings.trouble()
            repair.hidden = !trouble || !/does not parse|not read/.test(trouble.message)
            repairWhy.textContent = trouble?.message.replace(/; Repair it with the palette.*$/, '.') ?? ''
        })
        out.push(card([plainRow('Apply changes to', 'For changes made on this page.', wrap), file, repair], 'Where settings are kept'))
        // Which host the editor is on (`host.ts`): whose files these are,
        // where a terminal runs and which model answers, in one row, with
        // what the host offers to do about itself. Not a setting: the
        // choice is the shell's (it decides where the settings' own file
        // is), so the row holds buttons, not a control.
        const host = hostOf(editor)
        if (host) {
            const row = plainRow(host.label, null)
            row.classList.add('ezco-mde-settings-host')
            const text = row.querySelector('.ezco-mde-settings-row-text')!
            const end = row.querySelector('.ezco-mde-settings-control')!
            const words = el('div', 'ezco-mde-settings-hint')
            text.appendChild(words)
            syncs.push(() => {
                const state = host.state?.() ?? { status: 'ready' as const }
                const functions = ['files', ...(host.terminal ? ['terminals'] : []), ...(host.inference ? ['writing help'] : [])]
                const lacking = [...(host.terminal ? [] : ['terminals']), ...(host.inference ? [] : ['writing help'])]
                words.textContent =
                    (state.detail ? `${state.detail.replace(/\.$/, '')}. ` : state.status === 'ready' ? '' : `${state.status === 'away' ? 'Not answering' : 'Refused'}. `) +
                    `${host.detail ? `${host.detail}. ` : ''}Gives the ${functions.join(', ').replace(/, ([^,]*)$/, ' and $1')}` +
                    (lacking.length ? `; no ${lacking.join(' and no ')} on this host.` : '.')
                row.classList.toggle('ezco-mde-settings-row--trouble', state.status !== 'ready')
                end.replaceChildren(...(host.actions?.() ?? []).map((action) => button(action.label, action.run)))
            })
            out.push(card([row], 'Host'))
        }
        if (offered('storage.backend')) {
            const note = settings.hostNotes['storage.backend']
            out.push(
                card(
                    [
                        rowOf({
                            path: 'storage.backend',
                            label: 'Where the vault is kept',
                            hint: note ? `${note}. Takes effect on the next reload.` : 'In this browser. Takes effect on the next reload.',
                            control: {
                                kind: 'select',
                                options: [
                                    { value: 'auto', label: 'Automatic' },
                                    { value: 'opfs', label: 'Private file system' },
                                    { value: 'indexeddb', label: 'IndexedDB' },
                                ],
                            },
                        }),
                    ],
                    'Storage',
                ),
            )
        }
        return out
    }

    // ---- The pane, drawn again for each section shown.
    const done = button('Done', () => void editor.commands.hideSettingsPage())
    done.classList.add('ezco-mde-settings-done')
    function show(sectionId: string) {
        const section = sections.find((s) => s.id === sectionId) ?? sections[0]
        storage.section = section.id
        for (const tab of tabs) {
            const on = tab.dataset.section === section.id
            tab.setAttribute('aria-selected', String(on))
            tab.tabIndex = on ? 0 : -1
        }
        pane.setAttribute('aria-labelledby', `${id}-tab-${section.id}`)
        pane.dataset.section = section.id
        syncs = []
        const head = el('div', 'ezco-mde-settings-head')
        head.appendChild(el('h2', 'ezco-mde-settings-title', section.title))
        // A single editor's way back to its note (a tab is closed instead).
        if (!storage.host?.open) head.appendChild(done)
        const body = section.custom === 'shortcuts' ? shortcuts() : section.custom === 'advanced' ? advanced() : section.cards.map((each) => card(each.rows.map(rowOf), each.caption))
        column.replaceChildren(head, ...body)
        sync()
        level()
        // The shown section's pill in view (the narrow layout scrolls them).
        const shown = tabs.find((tab) => tab.dataset.section === section.id)
        if (shown) reveal(shown)
    }
    const sync = () => {
        for (const each of syncs) each()
    }
    const unsubscribe = settings.subscribe(sync)
    // The host's row follows the host (a grant revoked, a daemon gone).
    const unhost = hostOf(editor)?.subscribe?.(sync)

    return {
        element,
        show,
        focus() {
            element.focus({ preventScroll: true })
        },
        destroy() {
            resizes?.disconnect()
            unsubscribe()
            unhost?.()
            element.remove()
        },
    }
}
