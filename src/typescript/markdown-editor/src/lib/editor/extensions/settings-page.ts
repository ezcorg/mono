// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The settings page (mission 10, item 1): the settings as a person changes
 * them, in plain words, as a macOS settings window lays them out: a
 * sidebar of sections and a pane of cards whose rows have a label, one
 * quiet line, and a control (a switch, a segmented control, a pop-up, a
 * slider, a field).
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
import { titleToolbarField } from './toolbar'
import { THEME_CHOICES } from '../ui/app-menu'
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
    | { kind: 'text'; placeholder: string }
    | { kind: 'number'; min: number; step: number; unit: string }

interface RowSpec {
    path: SettingPath
    /** In plain words. */
    label: string
    /** One quiet line under it, where it helps. */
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


export const SECTIONS: readonly SectionSpec[] = [
    {
        id: 'appearance',
        title: 'Appearance',
        icon: MENU_ICONS.auto,
        cards: [
            { rows: [{ path: 'appearance.theme', label: 'Theme', hint: 'Auto follows the system.', control: { kind: 'segmented', options: THEME_CHOICES } }] },
            {
                caption: 'The note',
                rows: [
                    { path: 'editor.font', label: 'Note font', hint: 'Any font on this computer.', control: { kind: 'text', placeholder: 'Source Serif 4' } },
                    { path: 'editor.measure', label: 'Text width', hint: 'How wide the note’s column of text is.', control: { kind: 'slider', min: 20, max: 120, step: 1, low: 'Narrow', high: 'Wide' } },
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
                    toggle('typography.emDash', 'Em dashes', '-- becomes —'),
                    toggle('typography.ellipsis', 'Ellipses', '... becomes …'),
                    toggle('typography.doubleQuotes', 'Curly double quotes', '"quoted" becomes “quoted”'),
                    toggle('typography.singleQuotes', 'Curly single quotes', 'it\'s becomes it’s'),
                ],
            },
        ],
    },
    {
        id: 'notes',
        title: 'Notes',
        icon: MENU_ICONS.note,
        cards: [
            { rows: [toggle('files.autosave', 'Save as you type', 'Off, a note is saved when you ask.')] },
            {
                caption: 'Properties',
                rows: [
                    toggle('frontMatter.collapsed', 'Fold properties', 'A note’s front matter, to one line.'),
                    {
                        path: 'frontMatter.summary',
                        label: 'The folded line shows',
                        control: {
                            kind: 'select',
                            options: [
                                { value: 'hidden', label: 'Nothing' },
                                { value: 'properties', label: 'The values' },
                                { value: 'count', label: 'A count' },
                                { value: 'none', label: 'No line' },
                            ],
                        },
                    },
                ],
            },
            {
                caption: 'History',
                rows: [{ path: 'history.gap', label: 'Group history within', hint: 'Saves closer together than this are one entry.', control: { kind: 'number', min: 0, step: 1, unit: 'minutes' } }],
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
                    toggle('comments.panel', 'Comments panel', 'Every comment, beside the note.'),
                    toggle('comments.anchored', 'Keep each comment level with its text'),
                    toggle('comments.showResolved', 'Show resolved comments'),
                ],
            },
            {
                caption: 'In the note',
                rows: [
                    toggle('comments.openOnClick', 'Open a comment by clicking its text'),
                    toggle('comments.inline', 'Open comments inside the note', 'The text moves aside for the comment.'),
                    toggle('comments.beside', 'Beside the text', 'Off, under it.'),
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
                    toggle('linkPreviews.cards', 'Link cards', 'A card under a link on a line of its own.'),
                    toggle('linkPreviews.hover', 'Preview on hover'),
                    toggle('linkPreviews.popover', 'Preview in the link popover'),
                ],
            },
            {
                caption: 'Media',
                rows: [
                    toggle('embeds.players', 'Players for video and audio links', 'Loaded only when pressed.'),
                    toggle('embeds.media', 'Media and PDFs from the vault'),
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
                    toggle('live.presence', 'Show the others’ carets'),
                    toggle('live.bridge', 'Bridge two shares of one note'),
                ],
            },
        ],
    },
    { id: 'shortcuts', title: 'Shortcuts', icon: MENU_ICONS.keyboard, cards: [], custom: 'shortcuts' },
    { id: 'advanced', title: 'Advanced', icon: MENU_ICONS.sliders, cards: [], custom: 'advanced' },
]

/**
 * The settings this page leaves to the files, on purpose: said on the page
 * (Advanced) and in the README. With the keys' own values (shown under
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
    /** The focus into the page: the shown section's row of the sidebar. */
    focus(): void
    /** @internal The page, while it is built. */
    page: Page | null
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
        const editor = this.editor
        persistenceOf(editor)?.subscribe((event) => {
            if (event.type === 'load' && settingsPageOf(editor)?.shown) editor.commands.hideSettingsPage()
        })
    },

    onDestroy() {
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
    const element = el('div', 'ezco-mde-settings-page')
    const layout = el('div', 'ezco-mde-settings')
    const sidebar = el('div', 'ezco-mde-settings-sidebar')
    sidebar.setAttribute('role', 'tablist')
    sidebar.setAttribute('aria-label', 'Settings')
    sidebar.setAttribute('aria-orientation', 'vertical')
    const pane = el('div', 'ezco-mde-settings-pane')
    pane.setAttribute('role', 'tabpanel')
    pane.id = `${id}-pane`
    layout.append(sidebar, pane)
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
    const reset = (path: SettingPath) => {
        last = path
        void writer().unset(path, scope)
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
        tab.append(icon, section.title)
        tab.addEventListener('click', () => show(section.id))
        sidebar.appendChild(tab)
        return tab
    })
    sidebar.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : event.key === 'Home' ? -Infinity : event.key === 'End' ? Infinity : 0
        if (!step) return
        event.preventDefault()
        event.stopPropagation()
        const at = sections.findIndex((s) => s.id === storage.section)
        const next = Math.max(0, Math.min(sections.length - 1, step === -Infinity ? 0 : step === Infinity ? sections.length - 1 : at + step))
        show(sections[next].id)
        tabs[next].focus()
    })

    // ---- A row of the pane: label and quiet line at the left, the
    // control at the right, a Reset beside it while the value is a choice.
    function rowOf(spec: RowSpec): HTMLElement {
        const row = el('div', 'ezco-mde-settings-row')
        row.dataset.path = spec.path
        const text = el('div', 'ezco-mde-settings-row-text')
        const label = el('div', 'ezco-mde-settings-label', spec.label)
        label.id = `${id}-label-${spec.path}`
        text.appendChild(label)
        if (spec.hint) text.appendChild(el('div', 'ezco-mde-settings-hint', spec.hint))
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
            const number = el('output', 'ezco-mde-slider-value')
            // As it moves, the number follows; let go, the setting is
            // written (a write per pixel of travel would be a file write
            // per pixel).
            range.addEventListener('input', () => {
                number.textContent = range.value
            })
            chromeRange(range)
            range.addEventListener('change', () => write(spec.path, Number(range.value)))
            wrap.append(el('span', 'ezco-mde-slider-end', control.low), range, el('span', 'ezco-mde-slider-end', control.high), number)
            end.appendChild(wrap)
            sync = () => {
                if (document.activeElement === range) return
                range.value = String(value())
                rangeFill(range)
                number.textContent = String(value())
            }
        } else if (control.kind === 'text') {
            const input = el('input', 'ezco-mde-settings-field')
            input.type = 'text'
            input.placeholder = control.placeholder
            input.spellcheck = false
            input.setAttribute('aria-labelledby', label.id)
            input.addEventListener('change', () => write(spec.path, input.value.trim()))
            end.appendChild(input)
            sync = () => {
                if (document.activeElement !== input) input.value = String(value() ?? '')
            }
        } else {
            const wrap = el('span', 'ezco-mde-number')
            const input = el('input', 'ezco-mde-settings-field')
            input.type = 'number'
            input.min = String(control.min)
            input.step = String(control.step)
            input.setAttribute('aria-labelledby', label.id)
            input.addEventListener('change', () => {
                const next = Number(input.value)
                if (Number.isFinite(next) && next >= control.min) write(spec.path, next)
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
            // A choice not written, said where it was made, with its cure.
            const trouble = last === spec.path ? settings.trouble() : null
            status.hidden = !trouble
            if (trouble) {
                status.replaceChildren(el('span', undefined, trouble.message.replace(/; Repair it with the palette.*$/, '.')))
                if (/does not parse|not read/.test(trouble.message)) status.appendChild(repairButton())
            }
        })
        row.append(text, end)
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
        if (hint) text.appendChild(el('div', 'ezco-mde-settings-hint', hint))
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
        const note = el('p', 'ezco-mde-settings-note', 'Shortcuts are changed in the settings file for now. Each is written as its keys, such as Mod-Shift-p (Mod is ⌘ on a Mac and Ctrl elsewhere).')
        const change = card([plainRow('Change a shortcut', 'Opens the settings file, where each key is a line.', button('Change in the settings file', () => openFile(settings.file(scope) ?? settings.file('global'))))])
        return [...groups, change, note]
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
        const path = el('code', 'ezco-mde-settings-path')
        select.addEventListener('change', () => {
            scope = select.value as Scope
            sync()
        })
        wrap.append(select)
        wrap.insertAdjacentHTML('beforeend', MENU_ICONS.chevronDown)
        const file = plainRow('Settings file', null, button('Open settings file', () => openFile(settings.file(scope) ?? settings.file('global'))))
        file.querySelector('.ezco-mde-settings-row-text')!.appendChild(path)
        const repair = plainRow('The settings file does not read', null, repairButton())
        repair.classList.add('ezco-mde-settings-row--trouble')
        const repairWhy = el('div', 'ezco-mde-settings-hint')
        repair.querySelector('.ezco-mde-settings-row-text')!.appendChild(repairWhy)
        syncs.push(() => {
            select.value = scopes.includes(scope) ? scope : 'global'
            path.textContent = settings.file(scopes.includes(scope) ? scope : 'global') ?? ''
            const trouble = settings.trouble()
            repair.hidden = !trouble || !/does not parse|not read/.test(trouble.message)
            repairWhy.textContent = trouble?.message.replace(/; Repair it with the palette.*$/, '.') ?? ''
        })
        out.push(card([plainRow('Apply changes to', 'This device keeps a choice on this computer; Everywhere takes it wherever the vault goes.', wrap), file, repair], 'Where settings are kept'))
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
        const left = el('p', 'ezco-mde-settings-note')
        left.textContent = `This page leaves a few things to the settings file: ${LEFT_TO_FILES.filter((entry) => offered(entry.path))
            .map((entry) => entry.what)
            .join(', ')}, and the shortcuts’ own keys.`
        out.push(left)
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
        pane.replaceChildren(head, ...body)
        sync()
        // The shown section's pill in view (the narrow layout scrolls them).
        tabs.find((tab) => tab.dataset.section === section.id)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
    const sync = () => {
        for (const each of syncs) each()
    }
    const unsubscribe = settings.subscribe(sync)

    return {
        element,
        show,
        focus() {
            tabs.find((tab) => tab.getAttribute('aria-selected') === 'true')?.focus({ preventScroll: true })
        },
        destroy() {
            unsubscribe()
            element.remove()
        },
    }
}
