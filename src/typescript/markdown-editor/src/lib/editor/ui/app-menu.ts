// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The app's menu (mission 10, item 1): a chevron at the end of a host's
 * title bar, where the theme switch stood, and the menu under it. One
 * implementation both hosts mount (the demo, eznote): plain DOM, built on
 * the chrome's own menu (`ContextMenu`: the icon column, the key at a
 * row's end) in the chrome's own popover.
 *
 * What is in it, and why (the maintainer asked for the theme moved into a
 * menu, and for what else belongs there):
 *
 * - **Theme**: light, dark, auto, as a segmented control in the row.
 *   Choosing does not close the menu (the change is seen behind it).
 * - **Hide side panel / Show side panel**: the panel must be findable
 *   when it is hidden; the row's words say what a press does.
 * - **Show tabs in side panel / Show tabs in top bar** (in a workspace):
 *   the setting `layout.tabs` where it is looked for, beside the panel's
 *   own row.
 * - **Command palette…**: the palette is the way to everything else, and
 *   nothing on screen says it exists.
 * - **Keyboard shortcuts** and **Settings…**: the settings page (at its
 *   Shortcuts section, or where it was left).
 * - which host the editor is on, when it was given one (`host.ts`: the
 *   files, the terminals and the model all come from it), with what the
 *   host offers to do about it ("Ask again", "Choose the host again");
 * - a quiet last line: which build this is.
 *
 * Left out on purpose: a new note or tab (the "+" is beside it), splits,
 * the comments panel, export and import (the palette's), help links,
 * updates.
 *
 * The theme is a setting (`appearance.theme`), written here to the
 * chrome's scope. **The host applies it**: this module sets no
 * `data-theme` and themes no code block; a host hears the setting
 * (`workspace.settings`, or `settingsOf(editor)`) and does what its window
 * needs.
 */
import type { Editor } from '@tiptap/core'
import { StyleModule } from 'style-mod'
import { styleModule } from '../styles'
import { keyFor, keyLabel, type KeyPath } from '../keys'
import { settingsOf, type SettingsStorage } from '../settings'
import { railFor, sidePanelShown } from '../extensions/rail'
import { HOST_STATE_EVENT, hostLine, hostOf, hostWord } from '../host'
import { openToolbarField } from '../extensions/toolbar'
import type { Workspace } from '../../workspace/workspace'
import { ContextMenu, type ContextMenuEntry } from './context-menu'
import { MENU_ICONS, TABS_SIDE_ICON, TABS_TOP_ICON } from './icons'
import { setTabsPlacement, tabsPlacement } from './tabs-placement'
import { menuPopover, type Popover } from './popover'
import { registerOutsideChrome } from './chrome-end'

/** The theme's three choices, in the order the control shows them. */
export type ThemeChoice = 'light' | 'dark' | 'auto'
export const THEME_CHOICES: readonly { value: ThemeChoice; label: string; icon: string }[] = [
    { value: 'light', label: 'Light', icon: MENU_ICONS.sun },
    { value: 'dark', label: 'Dark', icon: MENU_ICONS.moon },
    { value: 'auto', label: 'Auto', icon: MENU_ICONS.auto },
]

export interface AppMenuOptions {
    /** The host's workspace, when it has one. A function: a host may draw
     *  its title bar before the workspace is made (eznote opens its vault
     *  first), and the menu asks at each opening. */
    workspace?: () => Workspace | null | undefined
    /** The editor the menu acts on, for a host without a workspace (with
     *  one: the focused pane's shown editor). */
    editor?: () => Editor | null | undefined
    /** The menu's last line: the app and its version ("eznote 0.1.0"),
     *  from the host's own package at build time. None: no line. */
    about?: string
    /** Open the settings page (at a section, by its id). The host's, when
     *  it shows the page some other way; by default the editor's own
     *  `openSettings` (a tab in a workspace, else in the note's place). */
    openSettings?: (section?: string) => void
}

export interface AppMenu {
    /** The button: put it where the menu belongs (a title bar's end). */
    readonly element: HTMLButtonElement
    /** Open the menu, its first row with the keys (as Enter on the
     *  button does). */
    open(): void
    close(): void
    destroy(): void
}

/** How far under the button the menu hangs. */
const MENU_GAP = 6

export function createAppMenu(options: AppMenuOptions = {}): AppMenu {
    // The button can stand in a page before any editor has mounted the
    // chrome's styles (a host's title bar drawn first).
    if (typeof document !== 'undefined') StyleModule.mount(document, styleModule)

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'ezco-mde-app-menu-button'
    button.setAttribute('aria-haspopup', 'menu')
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('aria-label', 'Menu')
    button.title = 'Menu'
    button.innerHTML = MENU_ICONS.chevronDown

    // A host that is not ready is marked on the button itself: its line is
    // in the menu, and a menu is opened only by someone who suspects
    // something. Fed by the host's own state (host.ts tells when it changes).
    const markHost = () => {
        const status = hostOf(editor())?.state?.().status ?? 'ready'
        button.classList.toggle('is-host-trouble', status !== 'ready')
        const name = status === 'ready' ? 'Menu' : `Menu (the host ${status === 'away' ? 'is not answering' : 'refused'})`
        button.setAttribute('aria-label', name)
        button.title = name
    }
    if (typeof document !== 'undefined') document.addEventListener(HOST_STATE_EVENT, markHost)

    let popup: Popover | null = null
    let menu: ContextMenu | null = null
    /** What held the focus when the menu opened (the note, mostly: a
     *  press on the button does not take it). */
    let before: HTMLElement | null = null
    // The button stands outside the workspace it is for (a title bar):
    // keys pressed on it are the workspace's all the same.
    const unregister = registerOutsideChrome(button, () => options.workspace?.() ?? null)

    const workspace = () => options.workspace?.() ?? null
    /** The editor the rows act on: the focused pane's shown one. */
    const editor = (): Editor | null => {
        const ws = workspace()
        const current = ws ? ws.focused().editor : options.editor?.() ?? null
        return current && !current.isDestroyed ? current : null
    }
    /** The settings read and written: the workspace's (one for all its
     *  editors), else the editor's own. */
    const settings = (): Pick<SettingsStorage, 'get' | 'set'> | null => workspace()?.settings ?? (editor() ? settingsOf(editor()!) : null)
    const key = (path: KeyPath) => {
        const current = editor()
        return current ? keyLabel(keyFor(current, path)) || undefined : undefined
    }

    function entries(): ContextMenuEntry[] {
        const current = editor()
        const store = settings()
        const rows: ContextMenuEntry[] = []
        // ---- The theme: what the button replaced. Only where there are
        // settings to keep it in.
        if (store) {
            rows.push({
                type: 'choice',
                label: 'Theme',
                icon: MENU_ICONS.swatches,
                options: THEME_CHOICES,
                value: (store.get('appearance.theme') as ThemeChoice | undefined) ?? 'auto',
                // Written, not applied: the host hears it. The menu stays.
                onChoose: (value) => void store.set('appearance.theme', value as ThemeChoice),
            })
        }
        // ---- What stands around the note.
        if (current && railFor(current)) {
            if (rows.length) rows.push({ type: 'separator' })
            rows.push({
                label: sidePanelShown(current) ? 'Hide side panel' : 'Show side panel',
                icon: MENU_ICONS.sidebar,
                shortcut: key('keys.sidePanel'),
                onSelect: () => {
                    close('before')
                    current.commands.toggleSidePanel()
                },
            })
            // Where the pane's tabs stand (item 4), only where there are
            // tabs (a workspace): the row's words say what a press does.
            const tabs = tabsPlacement(current)
            if (tabs !== null) {
                rows.push({
                    label: tabs === 'side' ? 'Show tabs in top bar' : 'Show tabs in side panel',
                    icon: tabs === 'side' ? TABS_TOP_ICON : TABS_SIDE_ICON,
                    onSelect: () => {
                        close('before')
                        setTabsPlacement(current, tabs === 'side' ? 'top' : 'side')
                    },
                })
            }
        }
        // ---- The ways on: the palette, the shortcuts, the settings.
        const ways: ContextMenuEntry[] = []
        if (current) {
            ways.push({
                label: 'Command palette…',
                icon: MENU_ICONS.command,
                shortcut: key('keys.commands'),
                onSelect: () => {
                    close()
                    // Once the press that chose the row is over: the
                    // toolbar takes a click outside its field for "put the
                    // field back", and this press is still on its way up.
                    setTimeout(() => {
                        if (!current.isDestroyed) openToolbarField(current, '>')
                    }, 0)
                },
            })
        }
        const openSettings = settingsOpener()
        if (openSettings) {
            ways.push({
                label: 'Keyboard shortcuts',
                icon: MENU_ICONS.keyboard,
                onSelect: () => {
                    close()
                    openSettings('shortcuts')
                },
            })
            ways.push({
                label: 'Settings…',
                icon: MENU_ICONS.gear,
                shortcut: key('keys.settings'),
                onSelect: () => {
                    close()
                    openSettings()
                },
            })
        }
        if (ways.length) {
            if (rows.length) rows.push({ type: 'separator' })
            rows.push(...ways)
        }
        // ---- Which host this is (the editor was given one): whose files
        // these are and where a terminal runs is not to be guessed. What
        // the host offers to do about itself stands under its line.
        const host = hostOf(current)
        if (host) {
            if (rows.length) rows.push({ type: 'separator' })
            rows.push({ type: 'note', text: hostLine(host) })
            // What happened to it, or how the editor came to be on it:
            // a sentence, which wraps inside the menu's width (styles).
            const word = hostWord(host)
            if (word) rows.push({ type: 'note', text: word, wrap: true })
            for (const action of host.actions?.() ?? []) {
                rows.push({
                    label: action.label,
                    // No picture of its own: the column is kept, so its
                    // words stand under the other rows' and the host's line.
                    icon: '',
                    onSelect: () => {
                        close()
                        action.run()
                    },
                })
            }
        }
        // ---- Which build this is: the first question of a report.
        if (options.about) {
            // Under the host's line when it stands alone: two quiet lines
            // read as one foot.
            if (rows.length && !(host && !host.actions?.().length)) rows.push({ type: 'separator' })
            rows.push({ type: 'note', text: options.about })
        }
        return rows
    }

    /** How the settings page opens here, or null where it cannot (an
     *  editor made without settings has no page). The editor's own
     *  `openSettings` knows its host: a tab in a workspace, else in the
     *  note's place. */
    function settingsOpener(): ((section?: string) => void) | null {
        if (options.openSettings) return options.openSettings
        const current = editor()
        const open = current && (current.commands as unknown as Record<string, ((section?: string) => boolean) | undefined>).openSettings
        return open ? (section) => void open(section) : null
    }

    /** Open the menu. From the keyboard its first row has the keys (the
     *  theme's chosen segment, ringed); from the pointer nothing is chosen
     *  and nothing ringed until a row is pointed at or a key pressed. */
    function open(keyboard = true) {
        if (popup) return
        const rows = entries()
        if (!rows.length) return
        const active = document.activeElement
        before = active instanceof HTMLElement && active !== button && active !== document.body ? active : null
        menu = new ContextMenu({
            className: 'ezco-mde-app-menu',
            items: rows,
            // Escape, and Tab: the menu goes and the button has the focus
            // (from where Tab moves on).
            onClose: () => close('button'),
        })
        menu.dom.setAttribute('aria-label', 'Menu')
        button.setAttribute('aria-expanded', 'true')
        // Where the button stands in a pane's head (the window's title row,
        // `chrome: 'window'`), the menu hangs from the row, 6px clear of
        // its rule: hung from the button, its top border ran 1 to 2px
        // under that rule, two hairlines side by side.
        const at = button.getBoundingClientRect()
        const row = [...(workspace()?.element.querySelectorAll('.ezco-mde-pane-head') ?? [])].map((head) => head.getBoundingClientRect()).find((head) => head.top <= at.top && head.bottom >= at.bottom && head.left <= at.left && head.right >= at.right)
        popup = menuPopover(button, menu, {
            // Under the button, their right edges together; kept inside
            // the window by the popover (a narrow window moves it left).
            placement: 'bottom-end',
            offset: [0, MENU_GAP + (row ? Math.max(0, row.bottom - at.bottom) : 0)],
            focus: keyboard ? 'first' : 'none',
            onHide: () => {
                popup = null
                menu = null
                button.setAttribute('aria-expanded', 'false')
            },
        })
    }

    /**
     * Close the menu, the focus going somewhere a key still works (K1: it
     * must never be left on a row that is going, which drops it on the
     * page's body, nor anywhere the host's keys are not heard):
     *
     * - `button` (Escape, Tab, a second press): the button, which the
     *   workspace counts as its own chrome (`registerOutsideChrome`), so
     *   its keys (⌘,, the tabs') work from there.
     * - `before` (a row that changes what is around the note: the side
     *   panel, the tabs' place): back where it was before the menu opened
     *   (the note's caret), so the reader goes on as they were; the
     *   button when that is gone or was the button.
     * - `leave` (a row that takes the focus itself: the palette, the
     *   settings page): the button for the moment, the row's action next.
     */
    function close(to: 'button' | 'before' | 'leave' = 'leave') {
        const had = popup
        if (!had) return
        const held = had.dom.contains(document.activeElement)
        if (to === 'before' && before?.isConnected && before.getClientRects().length) before.focus({ preventScroll: true })
        else if (to !== 'leave' || held) button.focus()
        before = null
        had.hide()
    }

    // A press, Enter and Space are the button's click; ↓ opens it too.
    // (The press's `mousedown` keeps the focus where it was: in a note,
    // the selection stays drawn while the menu is up.)
    button.addEventListener('mousedown', (event) => event.preventDefault())
    // Not a handle of the host's window, whatever it listens for.
    button.addEventListener('dblclick', (event) => event.stopPropagation())
    // (A click made by Enter or Space has no `detail`; a pointer's has.)
    button.addEventListener('click', (event) => {
        if (popup) close('button')
        else open(event.detail === 0)
    })
    button.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' || popup) return
        event.preventDefault()
        open()
    })

    return {
        element: button,
        open: () => open(true),
        close: () => close('leave'),
        destroy() {
            document.removeEventListener(HOST_STATE_EVENT, markHost)
            unregister()
            popup?.destroy()
            popup = null
            menu = null
            button.remove()
        },
    }
}
