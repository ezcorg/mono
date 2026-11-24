// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A pane's tabs as a list in its side panel (`layout.tabs: side`, mission
 * 10 item 4): what browsers call vertical tabs. One row a tab (the file's
 * icon, its name, and at the row's end one slot holding the dirty dot or
 * the ×), the shown tab a filled row, "New tab" a row pinned under the
 * list. The workspace decides when the list is drawn and in which rail
 * (workspace.ts, "Tabs in the side panel"); this module is the list
 * itself: its rows, its keys, its drag.
 *
 * One element for the pane, whichever tab is shown. Each tab has an
 * editor and a rail of its own, so the list is *moved* to the shown tab's
 * rail at a switch (`moveTo`), its scroll put back: the row under the
 * pointer is the same element at the same place before and after a press.
 * A row drawn is kept and patched (a name, the dot, the order), so a
 * switch or a save puts nothing in and takes nothing out.
 *
 * The order is the model's (`TabGroup.move`), so the top strip follows a
 * reorder made here. A row is moved by a pointer's drag (after 4px, a
 * line showing where it will land; Escape cancels) or by Alt+↑ / Alt+↓ on
 * the focused row.
 *
 * TODO: a row dragged to another pane's list (moving a tab between
 * panes) is not built: the drag stays in its own list.
 * TODO: reordering by touch (a long press, then a drag) is not built: a
 * touch on the list scrolls it.
 */
import { TAB_CLOSE_ICON, TAB_DIRTY_ICON, TAB_NEW_ICON } from '../editor/ui/icons'
import type { TabGroup, WorkspaceTab } from './tabs'

/** What the list asks of its pane. */
export interface SideTabsHost {
    readonly tabs: TabGroup
    /** A tab's icon: a glyph of the icon font and its colour, or markup
     *  (an SVG) for a tab that is no file. The same the strip draws. */
    icon(tab: WorkspaceTab): { glyph: string; color?: string }
    /** Show a tab, the focus into its note (the shown one: the focus alone). */
    show(id: string): void
    close(id: string): void
    add(): void
    /** The key that opens a new tab, as a label (`⌥⌘N`), or ''. */
    newTabKey(): string
}

export interface SideTabs {
    /** The section (`.ezco-mde-side-tabs`): a panel of the rail. */
    readonly element: HTMLElement
    /** Put the section first in `rail`, its scroll kept; `null` takes it
     *  out of the page. */
    moveTo(rail: HTMLElement | null): void
    /** Whether a key in the list is closing or moving a tab right now:
     *  the focus is the list's to keep, not the note's to take. */
    keepsFocus(): boolean
    destroy(): void
}

/** A row's parts, kept for patching. */
interface Row {
    element: HTMLElement
    icon: HTMLElement
    name: HTMLElement
    folder: HTMLElement
    close: HTMLElement
}

/** How far a pressed row must be carried before it is a drag, in px. */
const DRAG_AFTER = 4
/** How near the list's top or bottom edge a drag scrolls it, and by how much a move. */
const SCROLL_EDGE = 16
const SCROLL_STEP = 10

const el = (tag: string, className: string) => {
    const element = document.createElement(tag)
    element.className = className
    return element
}

/** A path's last part and the folder before it (`work/`, '' at the root). */
function split(path: string): { name: string; folder: string } {
    const at = path.lastIndexOf('/')
    return at < 0 ? { name: path, folder: '' } : { name: path.slice(at + 1), folder: path.slice(0, at + 1) }
}

/**
 * What each row says: a file's base name without its folder, the folder
 * after it only where two tabs of the list share the name; "Untitled" for
 * an empty one (not "New tab": that is the row under the list, and the
 * two read as one thing said twice); a tab that is no file (a host's own title: the settings
 * page) its title as given.
 */
function labelsOf(tabs: readonly WorkspaceTab[]): Map<string, { name: string; folder: string; quiet: boolean; title: string }> {
    const isFile = (tab: WorkspaceTab) => tab.path !== null && tab.title === tab.path
    const count = new Map<string, number>()
    for (const tab of tabs) {
        if (!isFile(tab)) continue
        const { name } = split(tab.path!)
        count.set(name, (count.get(name) ?? 0) + 1)
    }
    const labels = new Map<string, { name: string; folder: string; quiet: boolean; title: string }>()
    for (const tab of tabs) {
        if (isFile(tab)) {
            const { name, folder } = split(tab.path!)
            labels.set(tab.id, { name, folder: (count.get(name) ?? 0) > 1 ? folder : '', quiet: false, title: tab.path! })
        } else if (tab.path === null) labels.set(tab.id, { name: 'Untitled', folder: '', quiet: true, title: 'Untitled' })
        else labels.set(tab.id, { name: tab.title, folder: '', quiet: false, title: tab.title })
    }
    return labels
}

export function createSideTabs(host: SideTabsHost): SideTabs {
    const { tabs } = host

    // ==========================================================================
    // The parts: the list (what scrolls), the line of a drag, "New tab"
    // ==========================================================================

    // No heading: the list is named for a screen reader alone (the owner's
    // rule for every panel).
    const element = el('div', 'ezco-mde-side-tabs')
    const list = el('div', 'ezco-mde-side-tabs-list')
    list.setAttribute('role', 'tablist')
    list.setAttribute('aria-orientation', 'vertical')
    list.setAttribute('aria-label', 'Tabs')
    const line = el('div', 'ezco-mde-side-tabs-line')
    line.hidden = true
    const add = el('button', 'ezco-mde-side-tabs-new') as HTMLButtonElement
    add.type = 'button'
    add.tabIndex = -1
    const addIcon = el('span', 'ezco-mde-side-tabs-icon')
    addIcon.innerHTML = TAB_NEW_ICON
    const addName = el('span', 'ezco-mde-side-tabs-name')
    addName.textContent = 'New tab'
    add.append(addIcon, addName)
    // (As the strip's "+": a press takes no focus from the note.)
    add.addEventListener('mousedown', (event) => event.preventDefault())
    add.addEventListener('click', () => host.add())
    element.append(list, add)

    const rows = new Map<string, Row>()
    const ordered = () => tabs.tabs().map((tab) => rows.get(tab.id)?.element).filter((row): row is HTMLElement => !!row)
    let keeping = 0

    // ==========================================================================
    // Drawing: a row per tab, kept and patched
    // ==========================================================================

    function make(id: string): Row {
        const row = el('div', 'ezco-mde-side-tabs-row')
        row.setAttribute('role', 'tab')
        row.dataset.tab = id
        const icon = el('span', 'ezco-mde-side-tabs-icon')
        const name = el('span', 'ezco-mde-side-tabs-name')
        const folder = el('span', 'ezco-mde-side-tabs-folder')
        // The slot at the row's end: the dot and the ×, one over the other
        // (styles.ts shows one of them).
        const end = el('span', 'ezco-mde-side-tabs-end')
        const dot = el('span', 'ezco-mde-side-tabs-dot')
        dot.innerHTML = TAB_DIRTY_ICON
        // (A button inside a `tab` is not allowed: a span with the role,
        // out of the Tab order; Delete is its key.)
        const close = el('span', 'ezco-mde-side-tabs-close')
        close.setAttribute('role', 'button')
        close.innerHTML = TAB_CLOSE_ICON
        end.append(dot, close)
        row.append(icon, name, folder, end)
        // A press takes no focus from the note (the strip's tabs do the
        // same); the keyboard reaches a row by Tab and the arrows.
        row.addEventListener('mousedown', (event) => event.preventDefault())
        row.addEventListener('pointerdown', (event) => press(event, id))
        row.addEventListener('click', (event) => {
            if (dragged) return
            if ((event.target as Element).closest('.ezco-mde-side-tabs-close')) host.close(id)
            else host.show(id)
        })
        // The middle button closes, as a browser's tab.
        row.addEventListener('auxclick', (event) => {
            if (event.button !== 1) return
            event.preventDefault()
            host.close(id)
        })
        return { element: row, icon, name, folder, close }
    }

    function update() {
        const all = tabs.tabs()
        const shown = tabs.active()
        const labels = labelsOf(all)
        const focused = element.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
        const live = new Set<string>()
        all.forEach((tab, index) => {
            live.add(tab.id)
            let row = rows.get(tab.id)
            if (!row) {
                row = make(tab.id)
                rows.set(tab.id, row)
            }
            const label = labels.get(tab.id)!
            const icon = host.icon(tab)
            // Markup (an SVG) or a glyph of the icon font.
            if (/^<[a-z]/i.test(icon.glyph)) {
                if (row.icon.innerHTML !== icon.glyph) row.icon.innerHTML = icon.glyph
            } else if (row.icon.textContent !== icon.glyph) row.icon.textContent = icon.glyph
            if (row.name.textContent !== label.name) row.name.textContent = label.name
            if (row.folder.textContent !== label.folder) row.folder.textContent = label.folder
            row.folder.hidden = !label.folder
            if (row.element.title !== label.title) {
                row.element.title = label.title
                row.close.setAttribute('aria-label', `Close ${label.name}`)
            }
            const selected = String(tab.id === shown?.id)
            if (row.element.getAttribute('aria-selected') !== selected) row.element.setAttribute('aria-selected', selected)
            // One Tab stop for the list: the shown tab's row.
            const stop = tab.id === shown?.id ? 0 : -1
            if (row.element.tabIndex !== stop) row.element.tabIndex = stop
            row.element.classList.toggle('is-quiet', label.quiet)
            row.element.classList.toggle('is-dirty', tab.dirty)
            // In the model's order, moving only a row that is out of place.
            if (list.children[index] !== row.element) list.insertBefore(row.element, list.children[index] ?? null)
        })
        for (const [id, row] of rows) {
            if (live.has(id)) continue
            row.element.remove()
            rows.delete(id)
        }
        // (The line of a drag is the list's last child, after every row.)
        if (list.lastElementChild !== line) list.append(line)
        // A row moved in the page loses the focus it held: given back.
        if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true })
        // (Only while the list is in the page: the key is read from the
        // pane's editor, and asking for it makes the pane's first editor.)
        if (element.isConnected) retitle()
    }

    /** "New tab"'s tooltip, with the key that does the same. */
    function retitle() {
        const key = host.newTabKey()
        const title = `New tab${key ? ` (${key})` : ''}`
        if (add.title !== title) add.title = title
    }

    /** The shown tab's row brought into the list's view (the list's own
     *  scroll alone: `scrollIntoView` would scroll the note's pane too). */
    function reveal() {
        const row = rows.get(tabs.active()?.id ?? '')?.element
        if (!row || !list.clientHeight) return
        const l = list.getBoundingClientRect()
        const r = row.getBoundingClientRect()
        if (r.top < l.top) list.scrollTop -= l.top - r.top
        else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom
    }

    /** The list's ends marked while there are rows past them (styles.ts
     *  fades the end), as the strip marks its own: a row cut in half at
     *  the list's edge says "more" only by accident. */
    function markEdges() {
        const max = list.scrollHeight - list.clientHeight
        const above = max > 1 && list.scrollTop > 0.5
        const below = max > 1 && list.scrollTop < max - 0.5
        if (list.classList.contains('has-more-above') !== above) list.classList.toggle('has-more-above', above)
        if (list.classList.contains('has-more-below') !== below) list.classList.toggle('has-more-below', below)
    }
    list.addEventListener('scroll', markEdges, { passive: true })
    // The panel's height changed (the window's, a split's): more or fewer
    // rows fit. (A frame later: marking inside the observer's own turn
    // is the loop the browser complains of.)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => requestAnimationFrame(markEdges))
    observer?.observe(list)

    const unsubscribe = tabs.subscribe((event) => {
        update()
        if (event.type === 'activate') reveal()
        markEdges()
    })
    update()

    // ==========================================================================
    // The keys: one Tab stop, the arrows within it
    // ==========================================================================

    /** Do `act` (a close, a move) with the focus kept in the list: on the
     *  row at `index` after it, or the last one. */
    function keepingFocus(index: number, act: () => void) {
        keeping++
        try {
            act()
        } finally {
            keeping--
        }
        const after = ordered()
        const row = after[Math.min(index, after.length - 1)]
        if (row?.isConnected) row.focus()
        else pendingFocus = index
    }
    /** A row to focus once the section is back in the page (the shown tab
     *  closed: the list is between two rails for a moment). */
    let pendingFocus: number | null = null

    element.addEventListener('keydown', (event) => {
        const stop = (event.target as Element).closest<HTMLElement>('.ezco-mde-side-tabs-row, .ezco-mde-side-tabs-new')
        if (!stop || !element.contains(stop)) return
        const all = ordered()
        const stops = [...all, add]
        const at = stops.indexOf(stop)
        const id = stop.dataset.tab
        const take = () => {
            event.preventDefault()
            event.stopPropagation()
        }
        // Alt+↑ / Alt+↓: the focused row moved a place.
        if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            if (id === undefined) return
            take()
            const to = at + (event.key === 'ArrowDown' ? 1 : -1)
            if (to < 0 || to >= all.length) return
            keepingFocus(to, () => tabs.move(id, to))
            return
        }
        if (event.altKey || event.metaKey || event.ctrlKey) return
        if (event.key === 'ArrowDown') {
            take()
            stops[at + 1]?.focus()
        } else if (event.key === 'ArrowUp') {
            take()
            stops[at - 1]?.focus()
        } else if (event.key === 'Home') {
            take()
            all[0]?.focus()
        } else if (event.key === 'End') {
            take()
            all[all.length - 1]?.focus()
        } else if ((event.key === 'Enter' || event.key === ' ') && id !== undefined) {
            // ("New tab" is a button: Enter and Space are its own.)
            take()
            host.show(id)
        } else if ((event.key === 'Delete' || event.key === 'Backspace') && id !== undefined) {
            take()
            // One press, one tab: the key's own repeats (a held key) close
            // nothing, or the focus moving to the next row would close
            // tab after tab (host review m118, 9).
            if (event.repeat) return
            keepingFocus(at, () => host.close(id))
        }
    })

    // ==========================================================================
    // Reorder by drag: a line where the row will land
    // ==========================================================================

    /** A row pressed, and whether it has been carried far enough to drag. */
    let pressed: { id: string; x: number; y: number; pointer: number; dragging: boolean; to: number | null } | null = null
    /** A drag just ended: the click its release makes is not a press. */
    let dragged = false

    function press(event: PointerEvent, id: string) {
        if (event.button !== 0 || event.pointerType === 'touch' || (event.target as Element).closest('.ezco-mde-side-tabs-close')) return
        end(false)
        pressed = { id, x: event.clientX, y: event.clientY, pointer: event.pointerId, dragging: false, to: null }
        document.addEventListener('pointermove', onMove, true)
        document.addEventListener('pointerup', onUp, true)
        document.addEventListener('pointercancel', onCancel, true)
    }

    /** Where a row dropped at `y` would go: its index among the rows as
     *  they stand (0 before the first, `length` after the last). */
    function gapAt(y: number): number {
        const all = ordered()
        for (let i = 0; i < all.length; i++) {
            const r = all[i].getBoundingClientRect()
            if (y < r.top + r.height / 2) return i
        }
        return all.length
    }

    function onMove(event: PointerEvent) {
        if (!pressed || event.pointerId !== pressed.pointer) return
        const row = rows.get(pressed.id)?.element
        if (!row) return end(false)
        if (!pressed.dragging) {
            if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < DRAG_AFTER) return
            pressed.dragging = true
            row.classList.add('is-dragging')
            element.classList.add('is-reordering')
            document.addEventListener('keydown', onDragKey, true)
        }
        event.preventDefault()
        // Near an edge of a list that scrolls: scrolled toward it.
        const l = list.getBoundingClientRect()
        if (event.clientY < l.top + SCROLL_EDGE) list.scrollTop -= SCROLL_STEP
        else if (event.clientY > l.bottom - SCROLL_EDGE) list.scrollTop += SCROLL_STEP
        const all = ordered()
        const from = all.indexOf(row)
        const gap = gapAt(event.clientY)
        // The gaps on either side of the row itself change nothing: no line.
        if (gap === from || gap === from + 1) {
            pressed.to = null
            line.hidden = true
            return
        }
        // The model's index once the row is out of its old place.
        pressed.to = gap > from ? gap - 1 : gap
        // The line in the gap (1px between two rows), centred on it.
        const before = all[gap]
        const last = all[all.length - 1]
        // (At the list's two ends it is kept inside the list: past them it
        // would be cut off, or give the list a pixel more to scroll.)
        const top = gap === 0 ? 0 : before ? before.offsetTop - 1.5 : last.offsetTop + last.offsetHeight - 2
        line.style.top = `${top}px`
        line.hidden = false
    }

    function onUp(event: PointerEvent) {
        if (!pressed || event.pointerId !== pressed.pointer) return
        end(true)
    }
    function onCancel(event: PointerEvent) {
        if (!pressed || event.pointerId !== pressed.pointer) return
        end(false)
    }
    function onDragKey(event: KeyboardEvent) {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        end(false)
    }

    /** The press over: with `drop`, a row being dragged goes where the
     *  line says. */
    function end(drop: boolean) {
        const was = pressed
        pressed = null
        document.removeEventListener('pointermove', onMove, true)
        document.removeEventListener('pointerup', onUp, true)
        document.removeEventListener('pointercancel', onCancel, true)
        document.removeEventListener('keydown', onDragKey, true)
        line.hidden = true
        element.classList.remove('is-reordering')
        if (!was) return
        rows.get(was.id)?.element.classList.remove('is-dragging')
        if (!was.dragging) return
        // The release's click (it lands on the row pressed, or on what the
        // pointer was let go over) shows no tab.
        dragged = true
        setTimeout(() => (dragged = false), 0)
        if (drop && was.to !== null) tabs.move(was.id, was.to)
    }

    return {
        element,
        moveTo(rail) {
            if (!rail) {
                if (element.isConnected) end(false)
                element.remove()
                return
            }
            if (element.parentElement === rail && rail.firstElementChild === element) return
            // A scroller taken out of the page forgets its scroll.
            const top = list.scrollTop
            const drawn = element.isConnected
            rail.prepend(element)
            list.scrollTop = top
            // First drawn (the tabs just moved to the panel, a window
            // opened with them there): the shown tab's row in view.
            if (!drawn) reveal()
            markEdges()
            retitle()
            if (pendingFocus !== null) {
                const after = ordered()
                after[Math.min(pendingFocus, after.length - 1)]?.focus()
                pendingFocus = null
            }
        },
        keepsFocus: () => keeping > 0,
        destroy() {
            end(false)
            unsubscribe()
            observer?.disconnect()
            element.remove()
        },
    }
}
