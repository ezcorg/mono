// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Generic keyboard-accessible context menu. Intended for use behind any
 * affordance that opens a list of actions (the block-action indicator
 * today; slash commands, link previews, etc. in the future).
 *
 * Behaviour:
 * - Items are rendered as `<button role="menuitem">` inside a
 *   `role="menu"` container; a separator entry draws a line between
 *   groups of them (`sectioned` makes those from items that know their
 *   section). It takes no focus: the arrows pass over it.
 * - `focus()` puts focus on the first item; subsequent ArrowUp/Down
 *   moves focus through items with wraparound; Home/End jump to the
 *   ends; Enter/Space activates; Escape calls `onClose`.
 * - An item may show the key that does the same at its end (`shortcut`),
 *   and may open a nested list beside itself instead of acting
 *   (`submenu`; "Submenus" below).
 * - The component owns its DOM; pass `el.dom` as the content of
 *   whatever popover host you're using (Tippy, native popover, etc.).
 */
import { CHEVRON_RIGHT_ICON } from './icons'
import { segmented, type Segmented, type SegmentedOption } from './segmented'

export interface ContextMenuItem {
    label: string
    icon?: string
    disabled?: boolean
    /** A setting rather than an action: on or off, shown as a switch at
     *  the item's end (`role="menuitemcheckbox"`); `onSelect` turns it. */
    checked?: boolean
    /** One of a set of choices (a callout's kind): the chosen one has a
     *  check at its end (`role="menuitemradio"`); `onSelect` chooses it. */
    selected?: boolean
    /** The key that does what the item does, as a person reads it
     *  (`keyLabel` of the binding in effect), shown muted at the item's
     *  end. The menu only shows it: the key is bound elsewhere. */
    shortcut?: string
    /** More than the label says, for a pointer resting on the item (its
     *  `title`) and a screen reader (its description): a short label's
     *  full sentence ("Numbers": "Nested list to numbers"). */
    description?: string
    /** A nested list: the item opens it beside itself (a `›` at its end)
     *  and does nothing else; its own `onSelect` is never called. */
    submenu?: ContextMenuEntry[]
    /** What the item does. Not needed by an item that opens a `submenu`. */
    onSelect?: () => void
}

/** A line between groups of items. */
export interface ContextMenuSeparator {
    type: 'separator'
}

/**
 * A row that holds one of a few choices as a segmented control at its end
 * (the app menu's Theme: light, dark, auto), each a `menuitemradio`. ↑/↓
 * reach the row as any other (the focus is the chosen segment's); ←/→
 * move the choice and apply it at once; a press on a segment chooses it.
 * Choosing never closes the menu: the owner sees the change behind it.
 */
export interface ContextMenuChoice {
    type: 'choice'
    label: string
    icon?: string
    options: readonly SegmentedOption<string>[]
    value: string
    onChoose: (value: string) => void
}

/** A quiet line of words, not an item: nothing focuses or presses it (the
 *  app menu's foot, which says the build). */
export interface ContextMenuNote {
    type: 'note'
    text: string
    /** A sentence: it wraps inside the menu's width instead of setting
     *  it (a short line, the default, never wraps). */
    wrap?: boolean
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuSeparator | ContextMenuChoice | ContextMenuNote

export const isSeparator = (entry: ContextMenuEntry): entry is ContextMenuSeparator => 'type' in entry && entry.type === 'separator'
const isChoice = (entry: ContextMenuEntry): entry is ContextMenuChoice => 'type' in entry && entry.type === 'choice'
const isNote = (entry: ContextMenuEntry): entry is ContextMenuNote => 'type' in entry && entry.type === 'note'
/** An entry that is an item (not a separator, a choice or a note). */
export const isItem = (entry: ContextMenuEntry): entry is ContextMenuItem => !('type' in entry)

/**
 * `items` in sections, a separator between one section and the next: the
 * sections in the order they first appear, each with its items in order;
 * items of no section first. For a menu built from a flat list of actions
 * that know their section, divided as the comment menus are.
 */
export function sectioned<T extends { section?: string }>(items: T[], toEntry: (item: T) => ContextMenuItem): ContextMenuEntry[] {
    const groups = new Map<string, ContextMenuItem[]>()
    for (const item of items) {
        const key = item.section ?? ''
        let list = groups.get(key)
        if (!list) groups.set(key, (list = []))
        list.push(toEntry(item))
    }
    const entries: ContextMenuEntry[] = []
    for (const list of groups.values()) {
        if (entries.length) entries.push({ type: 'separator' })
        entries.push(...list)
    }
    return entries
}

export type ContextMenuCloseReason = 'escape' | 'tab'

export interface ContextMenuOptions {
    items: ContextMenuEntry[]
    className?: string
    /** Fires when the user dismisses the menu without selecting an
     *  item — currently via Escape or Tab. Consumers can use the
     *  reason to decide whether to e.g. return focus to the previous
     *  caller. */
    onClose?: (reason: ContextMenuCloseReason) => void
}

/** How long the pointer rests on an item before its submenu opens, and
 *  how long after it has left before the submenu closes: long enough to
 *  cross the rows between without opening each, and to travel from the
 *  item to its submenu without losing it. */
const SUBMENU_OPEN_DELAY = 150
const SUBMENU_CLOSE_DELAY = 250
/** The space between a menu and its submenu, and how far inside the
 *  window a submenu is kept (the popovers' own 8px, ui/popover.ts). */
const SUBMENU_GAP = 4
const SUBMENU_PADDING = 8

export class ContextMenu {
    public readonly dom: HTMLDivElement
    private readonly options: ContextMenuOptions
    /** What the arrows move through: the items, and the choice rows (each
     *  as an item with no action, its control in `choices`). */
    private readonly items: ContextMenuItem[] = []
    private readonly itemButtons: (HTMLButtonElement | HTMLElement)[] = []
    private readonly choices = new Map<number, Segmented<string>>()
    private focusedIndex = 0
    private readonly onKeyDown: (e: KeyboardEvent) => void
    private docListenerAttached = false
    /** The menu this one is the submenu of, if any. */
    private readonly parent: ContextMenu | null
    /** The submenu standing open, and the item it belongs to. */
    private sub: { index: number; menu: ContextMenu } | null = null
    /** The item the pointer last moved onto and has not left (-1: none). */
    private pointedAt = -1
    private openTimer: ReturnType<typeof setTimeout> | null = null
    private closeTimer: ReturnType<typeof setTimeout> | null = null

    constructor(options: ContextMenuOptions, parent: ContextMenu | null = null) {
        this.options = options
        this.parent = parent
        this.dom = this.buildDom()
        this.onKeyDown = (e) => this.handleKeyDown(e)
    }

    /** Attach the document-level keydown listener. Call this as soon
     *  as the menu becomes "active" — typically *before* the popover
     *  host's show animation starts, not after — so Escape / arrow
     *  keys work during the animation, not only once it's done.
     *
     *  Why document-level (capture phase) instead of on `this.dom`?
     *  Tippy moves the menu around the DOM and focus can land
     *  somewhere unexpected during the open transition; a listener
     *  bound to the container is fragile. Listening on document with
     *  capture means we get keystrokes regardless of who's focused,
     *  and ahead of any editor keymap. */
    enable(): void {
        if (this.docListenerAttached) return
        document.addEventListener('keydown', this.onKeyDown, true)
        this.docListenerAttached = true
    }

    /** Move focus to the first enabled item. Call from `onShown` (or
     *  equivalent) so the focused item is actually in the DOM by the
     *  time `.focus()` runs. */
    focus(): void {
        // The one in force of a set of choices, where the menu is one (a
        // fold's kinds: a heading's level, a list's kind): the highlight
        // and the check on one row, not on two (mission 11, A fix 7; the
        // palette's kinds open so too).
        const current = this.items.findIndex((item) => !('separator' in item) && item.selected === true && !item.disabled)
        const first = current >= 0 ? current : this.firstEnabledIndex()
        if (first >= 0) {
            this.setFocus(first)
        } else {
            this.dom.focus()
        }
    }

    /** The focus on the menu itself, no item chosen: for a menu opened by
     *  the pointer, which has pointed at nothing yet (a row lit before the
     *  pointer reached it looked pre-hovered). The keys still work: ↓
     *  goes to the first item, ↑ to the last. */
    focusNone(): void {
        if (!this.choices.has(this.focusedIndex)) this.itemButtons[this.focusedIndex]?.setAttribute('tabindex', '-1')
        this.focusedIndex = -1
        this.dom.focus({ preventScroll: true })
    }

    /** Detach the keydown listener. Call from the host's `onHide`. */
    disable(): void {
        this.clearTimers()
        if (!this.docListenerAttached) return
        document.removeEventListener('keydown', this.onKeyDown, true)
        this.docListenerAttached = false
    }

    destroy(): void {
        this.disable()
        this.sub?.menu.destroy()
        this.sub = null
        this.dom.remove()
    }

    private buildDom(): HTMLDivElement {
        const root = document.createElement('div')
        // NB: do NOT add the bare `.ezco-mde` class here — it carries the
        // editor's *content* layout rules (e.g. `& > * + * { margin-top }`),
        // which would space the menu items apart. The menu's own variables
        // are defined at `:root`, so they resolve without it.
        root.className = ['ezco-mde-context-menu', this.options.className]
            .filter(Boolean)
            .join(' ')
        root.setAttribute('role', 'menu')
        root.tabIndex = -1

        this.options.items.forEach((entry) => {
            if (isSeparator(entry)) {
                const line = document.createElement('div')
                line.className = 'ezco-mde-context-menu-separator'
                line.setAttribute('role', 'separator')
                root.appendChild(line)
                return
            }
            if (isNote(entry)) {
                const note = document.createElement('div')
                note.className = entry.wrap ? 'ezco-mde-context-menu-note ezco-mde-context-menu-note--wrap' : 'ezco-mde-context-menu-note'
                note.textContent = entry.text
                root.appendChild(note)
                return
            }
            if (isChoice(entry)) {
                root.appendChild(this.buildChoice(entry))
                return
            }
            const item = entry
            const index = this.itemButtons.length
            this.items.push(item)
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = 'ezco-mde-context-menu-item'
            btn.setAttribute('role', 'menuitem')
            btn.tabIndex = index === 0 ? 0 : -1
            if (item.disabled) {
                btn.disabled = true
                btn.setAttribute('aria-disabled', 'true')
            }
            if (item.description) {
                btn.title = item.description
                btn.setAttribute('aria-description', item.description)
            }

            if (item.icon !== undefined) {
                const icon = document.createElement('span')
                icon.className = 'ezco-mde-context-menu-item-icon'
                // A glyph (SVG markup) or a character.
                if (item.icon.startsWith('<svg')) icon.innerHTML = item.icon
                else icon.textContent = item.icon
                btn.appendChild(icon)
            }

            // The label is the item's own text, no element of its own: the
            // item's padding and line height set it, and a switch or check
            // after it is pushed to the end by its own margin (styles.ts).
            btn.append(item.label)
            if (item.checked !== undefined) {
                btn.setAttribute('role', 'menuitemcheckbox')
                btn.setAttribute('aria-checked', String(item.checked))
                const state = document.createElement('span')
                state.className = 'ezco-mde-context-menu-switch'
                state.setAttribute('aria-hidden', 'true')
                btn.appendChild(state)
            } else if (item.selected !== undefined) {
                btn.setAttribute('role', 'menuitemradio')
                btn.setAttribute('aria-checked', String(item.selected))
                const check = document.createElement('span')
                check.className = 'ezco-mde-context-menu-check'
                check.setAttribute('aria-hidden', 'true')
                check.textContent = '✓'
                btn.appendChild(check)
            }
            // The key that does the same, at the item's end. An element of
            // its own (the label stays the item's only bare text), and
            // part of the item's name for a screen reader, which reads
            // "Bold, Ctrl+B" as a sighted reader does.
            // TODO: `aria-keyshortcuts` instead, once a binding can be
            // said in ARIA's form (`Control+B`, `Meta+B`): `shortcut` is
            // the form a person reads (`⌘B`), which is not it.
            if (item.shortcut) {
                const key = document.createElement('span')
                key.className = 'ezco-mde-context-menu-shortcut'
                key.textContent = item.shortcut
                btn.appendChild(key)
            }
            // A nested list behind the item: said to a screen reader, and
            // drawn as a chevron at the item's end.
            if (item.submenu) {
                btn.setAttribute('aria-haspopup', 'menu')
                btn.setAttribute('aria-expanded', 'false')
                const chevron = document.createElement('span')
                chevron.className = 'ezco-mde-context-menu-chevron'
                chevron.setAttribute('aria-hidden', 'true')
                chevron.innerHTML = CHEVRON_RIGHT_ICON
                btn.appendChild(chevron)
            }

            // macOS-style single highlight: pointing at a row *selects* it
            // (moves DOM focus to it) rather than lighting up a second row
            // via `:hover`. Keyboard nav then continues from the pointed-at
            // item, so there's only ever one highlighted row.
            //
            // Pointing also opens the item's submenu after a pause, and
            // starts the pause after which another item's submenu closes.
            //
            // Pointing is the pointer *moving* onto the row (`mousemove`,
            // once per visit), not the row arriving under a pointer at
            // rest (`mouseenter` fires for that too): a submenu opened by
            // → next to where the pointer happens to lie must not hand the
            // focus to whichever of its rows landed under it.
            btn.addEventListener('mousemove', () => {
                if (item.disabled || this.pointedAt === index) return
                this.pointedAt = index
                this.setFocus(index)
                if (item.submenu) this.openSoon(index)
                else this.closeSoon()
            })
            // Leaving an item whose submenu is open, for anywhere but the
            // submenu (entering it cancels this), closes it after the pause.
            btn.addEventListener('mouseleave', () => {
                if (this.pointedAt === index) this.pointedAt = -1
                this.cancelOpen()
                if (this.sub?.index === index) this.closeSoon()
            })

            // Prevent the parent editor from receiving the mousedown and
            // moving focus/selection out from under us before the click
            // fires.
            btn.addEventListener('mousedown', (e) => e.preventDefault())
            btn.addEventListener('click', (e) => {
                e.preventDefault()
                if (item.disabled) return
                // A press opens a submenu at once. The focus stays on the
                // item pressed (the pointer is on it): nothing in the
                // submenu is chosen until pointed at or arrowed to.
                if (item.submenu) {
                    this.openSubmenu(index)
                    return
                }
                item.onSelect?.()
            })

            this.itemButtons.push(btn)
            root.appendChild(btn)
        })

        // The pointer inside a submenu keeps it open: the pause its
        // parent started when the pointer left the item is called off.
        // Leaving the submenu (for anything but its item, whose own
        // `mouseenter` calls it off again) starts it.
        if (this.parent) {
            root.addEventListener('mouseenter', () => this.parent?.cancelClose())
            root.addEventListener('mouseleave', () => this.parent?.closeSoon())
        }

        return root
    }

    /** A choice row: its glyph and label as an item's, a segmented control
     *  at its end. The row is a stop of the arrows like an item; what holds
     *  the focus there is the chosen segment (a `menuitemradio`), so a
     *  screen reader says the choice, and the row is tinted, not accented
     *  (`:focus-within`, styles.ts): the control must stay readable. */
    private buildChoice(entry: ContextMenuChoice): HTMLElement {
        const index = this.itemButtons.length
        this.items.push({ label: entry.label })
        const row = document.createElement('div')
        row.className = 'ezco-mde-context-menu-item ezco-mde-context-menu-choice'
        row.setAttribute('role', 'group')
        row.setAttribute('aria-label', entry.label)
        if (entry.icon !== undefined) {
            const icon = document.createElement('span')
            icon.className = 'ezco-mde-context-menu-item-icon'
            if (entry.icon.startsWith('<svg')) icon.innerHTML = entry.icon
            else icon.textContent = entry.icon
            row.appendChild(icon)
        }
        row.append(entry.label)
        const control = segmented({ options: entry.options, value: entry.value, label: entry.label, role: 'menuitemradio', onChoose: entry.onChoose })
        row.appendChild(control.element)
        this.choices.set(index, control)
        // Pointed at, the row is the arrows' place (as an item is), but
        // it lights nothing: it is no thing to press as a row, and its
        // control has its own marks (the chosen segment raised; a ring
        // only for the keyboard). The focus leaves whichever item had it
        // (so no other row stays lit) for the menu itself; ←/→ then still
        // move the choice. A press on a segment chooses it.
        row.addEventListener('mousemove', () => {
            if (this.pointedAt === index) return
            this.pointedAt = index
            if (!row.contains(document.activeElement)) {
                this.focusNone()
                this.focusedIndex = index
            }
            this.closeSoon()
        })
        row.addEventListener('mouseleave', () => {
            if (this.pointedAt === index) this.pointedAt = -1
        })
        row.addEventListener('mousedown', (e) => e.preventDefault())
        row.addEventListener('focusin', () => {
            this.focusedIndex = index
        })
        this.itemButtons.push(row)
        return row
    }

    // ==========================================================================
    // Submenus
    // ==========================================================================
    //
    // An item with a `submenu` opens a nested list beside itself: another
    // `ContextMenu`, made when it opens and destroyed when it closes, its
    // element a child of this menu's (so a press in it is a press inside
    // the popover, and it goes when the menu goes), placed by hand.
    //
    // Keys: → or Enter (or Space) on the item opens it with its first item
    // focused; ← or Escape in it goes back to the item; ↑/↓, Home/End and
    // Enter work in it as in any menu. Only the outermost menu listens for
    // keys: it hands each key to the innermost submenu holding the focus.
    //
    // Pointer: a press opens it at once, pointing opens it after a short
    // pause, and leaving the item or the submenu (for anywhere but the
    // other) closes it after one. The item stays marked while its submenu
    // is open (`aria-expanded`, styles.ts), the one accented row being
    // wherever the focus is.

    /** Open the submenu of the item at `index`, closing any other; with
     *  `focus`, its first item takes the focus (the keys' way in). */
    private openSubmenu(index: number, focus = false): void {
        this.clearTimers()
        const item = this.items[index]
        if (!item?.submenu || item.disabled) return
        if (this.sub?.index !== index) {
            this.closeSubmenu()
            const menu = new ContextMenu(
                {
                    items: item.submenu,
                    className: 'ezco-mde-context-submenu',
                    // Escape in the submenu steps back to its item; Tab
                    // closes the whole menu, as it does at the top.
                    onClose: (reason) => {
                        if (reason === 'tab') this.options.onClose?.('tab')
                        else this.closeSubmenu(true)
                    },
                },
                this,
            )
            menu.dom.setAttribute('aria-label', item.label)
            this.dom.appendChild(menu.dom)
            this.sub = { index, menu }
            this.itemButtons[index].setAttribute('aria-expanded', 'true')
            this.placeSubmenu()
        }
        if (focus) this.sub?.menu.focus()
    }

    /** Close the open submenu (and its own); with `refocus`, or when the
     *  focus was inside it, the focus goes back to its item. */
    private closeSubmenu(refocus = false): void {
        this.clearTimers()
        const sub = this.sub
        if (!sub) return
        const held = sub.menu.dom.contains(document.activeElement)
        this.sub = null
        sub.menu.destroy()
        this.itemButtons[sub.index]?.setAttribute('aria-expanded', 'false')
        if (refocus || held) this.setFocus(sub.index)
    }

    /**
     * Stand the open submenu beside its item: to the menu's right, its
     * first item level with the item; to the left when the right has no
     * room (a menu by the window's edge, a narrow window); and never past
     * the window's edges, 8px inside them. Coordinates are worked out in
     * the window's and written relative to this menu, which is the
     * submenu's containing block (`position: relative`, styles.ts): the
     * popover holding the menu is moved by a transform, so `fixed` would
     * not be the window's.
     */
    private placeSubmenu(): void {
        const sub = this.sub
        if (!sub) return
        const el = sub.menu.dom
        const menu = this.dom.getBoundingClientRect()
        const item = this.itemButtons[sub.index].getBoundingClientRect()
        const size = el.getBoundingClientRect()
        const width = document.documentElement.clientWidth
        const height = document.documentElement.clientHeight

        let side: 'right' | 'left' = 'right'
        let left = menu.right + SUBMENU_GAP
        if (left + size.width > width - SUBMENU_PADDING) {
            const other = menu.left - SUBMENU_GAP - size.width
            if (other >= SUBMENU_PADDING) {
                side = 'left'
                left = other
            } else {
                // No room on either side (a window narrower than the two
                // lists): the roomier one, held inside the window. It
                // then lies over part of its parent.
                side = menu.left > width - menu.right ? 'left' : 'right'
                left = side === 'left' ? SUBMENU_PADDING : Math.max(SUBMENU_PADDING, width - SUBMENU_PADDING - size.width)
            }
        }
        // Its first item level with the item it hangs from: up by its own
        // inset (border and padding), which is this menu's too.
        const first = el.querySelector('.ezco-mde-context-menu-item')?.getBoundingClientRect()
        const inset = first ? first.top - size.top : 0
        let top = item.top - inset
        top = Math.max(SUBMENU_PADDING, Math.min(top, height - SUBMENU_PADDING - size.height))

        // Relative to this menu's padding box (inside its border).
        el.style.left = `${(left - menu.left - this.dom.clientLeft).toFixed(2)}px`
        el.style.top = `${(top - menu.top - this.dom.clientTop).toFixed(2)}px`
        el.dataset.side = side
    }

    private openSoon(index: number): void {
        this.cancelClose()
        if (this.sub?.index === index) return
        this.cancelOpen()
        this.openTimer = setTimeout(() => {
            this.openTimer = null
            this.openSubmenu(index)
        }, SUBMENU_OPEN_DELAY)
    }

    private closeSoon(): void {
        this.cancelOpen()
        if (!this.sub || this.closeTimer) return
        this.closeTimer = setTimeout(() => {
            this.closeTimer = null
            this.closeSubmenu()
        }, SUBMENU_CLOSE_DELAY)
    }

    private cancelOpen(): void {
        if (this.openTimer) clearTimeout(this.openTimer)
        this.openTimer = null
    }

    private cancelClose(): void {
        if (this.closeTimer) clearTimeout(this.closeTimer)
        this.closeTimer = null
    }

    private clearTimers(): void {
        this.cancelOpen()
        this.cancelClose()
    }

    private handleKeyDown(e: KeyboardEvent): void {
        // A submenu holding the focus takes the key (and hands it on to
        // its own, if that holds it).
        if (this.sub?.menu.dom.contains(document.activeElement)) {
            this.sub.menu.handleKeyDown(e)
            return
        }
        const focused = this.items[this.focusedIndex]
        // On a choice row ←/→ move the choice, applied at once; Enter and
        // Space have nothing more to do there (and must not reach the page).
        const choice = this.choices.get(this.focusedIndex)
        if (choice && (this.itemButtons[this.focusedIndex].contains(document.activeElement) || document.activeElement === this.dom)) {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault()
                e.stopPropagation()
                choice.step(e.key === 'ArrowRight' ? 1 : -1)
                return
            }
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                return
            }
        }
        switch (e.key) {
            case 'ArrowDown':
                e.preventDefault()
                e.stopPropagation()
                this.closeSubmenu()
                this.moveFocus(1)
                break
            case 'ArrowUp':
                e.preventDefault()
                e.stopPropagation()
                this.closeSubmenu()
                this.moveFocus(-1)
                break
            case 'ArrowRight':
                // Into the item's submenu, its first item focused.
                if (focused?.submenu && document.activeElement === this.itemButtons[this.focusedIndex]) {
                    e.preventDefault()
                    e.stopPropagation()
                    this.openSubmenu(this.focusedIndex, true)
                }
                break
            case 'ArrowLeft':
                // Back to the item this submenu hangs from.
                if (this.parent) {
                    e.preventDefault()
                    e.stopPropagation()
                    this.parent.closeSubmenu(true)
                }
                break
            case 'Home':
                e.preventDefault()
                e.stopPropagation()
                this.closeSubmenu()
                this.setFocus(this.firstEnabledIndex())
                break
            case 'End':
                e.preventDefault()
                e.stopPropagation()
                this.closeSubmenu()
                this.setFocus(this.lastEnabledIndex())
                break
            case 'Enter':
            case ' ':
                e.preventDefault()
                e.stopPropagation()
                // The keys' way into a submenu: its first item focused
                // (a press leaves the focus on the item pressed).
                if (focused?.submenu) this.openSubmenu(this.focusedIndex, true)
                else this.itemButtons[this.focusedIndex]?.click()
                break
            case 'Escape':
                e.preventDefault()
                e.stopPropagation()
                // A submenu standing open without the focus (opened by the
                // pointer) goes first: Escape steps back one list at a time.
                if (this.sub) this.closeSubmenu(true)
                else this.options.onClose?.('escape')
                break
            case 'Tab':
                // Close on Tab so focus returns to the page rather than
                // wandering through other menu items + losing context.
                e.preventDefault()
                this.options.onClose?.('tab')
                break
        }
    }

    private moveFocus(delta: number): void {
        if (this.itemButtons.length === 0) return
        // From no item (a menu opened by the pointer): ↓ to the first, ↑
        // to the last.
        let index = this.focusedIndex < 0 ? (delta > 0 ? -1 : 0) : this.focusedIndex
        for (let step = 0; step < this.itemButtons.length; step++) {
            index = (index + delta + this.itemButtons.length) % this.itemButtons.length
            if (!this.disabledAt(index)) {
                this.setFocus(index)
                return
            }
        }
    }

    private setFocus(index: number): void {
        if (index < 0 || index >= this.itemButtons.length) return
        // A choice row's stop is its chosen segment (the control keeps its
        // own tab index).
        if (!this.choices.has(this.focusedIndex)) this.itemButtons[this.focusedIndex]?.setAttribute('tabindex', '-1')
        this.focusedIndex = index
        const choice = this.choices.get(index)
        if (choice) {
            choice.chosen().focus()
            return
        }
        const target = this.itemButtons[index]
        target.setAttribute('tabindex', '0')
        target.focus()
    }

    private firstEnabledIndex(): number {
        return this.itemButtons.findIndex((_, i) => !this.disabledAt(i))
    }

    private disabledAt(index: number): boolean {
        return (this.itemButtons[index] as HTMLButtonElement | undefined)?.disabled === true
    }

    private lastEnabledIndex(): number {
        for (let i = this.itemButtons.length - 1; i >= 0; i--) {
            if (!this.disabledAt(i)) return i
        }
        return -1
    }
}
