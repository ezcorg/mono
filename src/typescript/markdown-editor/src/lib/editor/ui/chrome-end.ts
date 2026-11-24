// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'

// ==============================================================================
// The chrome's end: where small indicators stand (live status, save state)
// ==============================================================================
//
// Beside the toolbar, never inside it: the toolbar's field is for input,
// and the indicators say the window's state (who else is here, whether the
// note is saved). With a toolbar, the slot goes where the host asks
// (`toolbar.indicators.mount`: the demo's title bar, before its theme
// switch); a host that names no place gets it right after the toolbar's
// panel, in the toolbar's own mount, outside the pill. Without a toolbar it
// stands quiet in the note's top right corner, over the note's column.
// After the panel in the page's order, so Tab reaches the indicators after
// the field. One slot per editor, shared by the indicators, which line up
// in it in their `order`; empty, it takes no room (styles.ts).

interface ToolbarPlace {
    panel: HTMLElement
    /** The host's place for the indicators, if it named one. */
    mount?: () => HTMLElement | null
    /** The host's place for what stands at the chrome's start, if it named one. */
    start?: () => HTMLElement | null
}

const toolbars = new WeakMap<object, ToolbarPlace>()
const slots = new WeakMap<object, HTMLElement>()
/** The slots at the chrome's start (the side panel's button), by editor. */
const starts = new WeakMap<object, HTMLElement>()

/** The toolbar's panel for `editor` (toolbar.ts) and the host's place for
 *  the indicators (`toolbar.indicators.mount`), or none. */
export function setToolbarPanel(editor: object, panel: HTMLElement | null, mount?: () => HTMLElement | null, start?: () => HTMLElement | null): void {
    if (panel) {
        toolbars.set(editor, { panel, mount, start })
        return
    }
    toolbars.delete(editor)
    // The toolbar gone: the slot goes with it; its parts find the corner
    // when they next draw.
    const slot = slots.get(editor)
    slots.delete(editor)
    slot?.remove()
    const startSlot = starts.get(editor)
    starts.delete(editor)
    startSlot?.remove()
}

/** The editor's chrome outside its root: the toolbar's panel and the
 *  indicators' slot, where they are. Keys meant for the editor (⌘S) are
 *  its there too. */
export function chromeOutside(editor: object): HTMLElement[] {
    const toolbar = toolbars.get(editor)
    return [starts.get(editor), toolbar?.panel, slots.get(editor)].filter((el): el is HTMLElement => !!el)
}

// ==============================================================================
// The chrome's start: what stands before the toolbar (the side panel's button)
// ==============================================================================
//
// The mirror of the end: a slot right before the toolbar's panel, in the
// toolbar's own mount, so it is before the field (and a workspace's first
// tab) in the page's order and Tab reaches it first. In a workspace that
// is the start of the pane's bar. An editor without a toolbar has no
// start: what would stand there keeps its key and its menu row. A host
// whose toolbar does not begin at its window's start (a field centred in a
// title bar) names the place itself (`toolbar.start.mount`), as it may for
// the indicators.

/** Put `part` at the chrome's start for `editor`. False before it can be
 *  (no toolbar, or the toolbar not mounted yet): ask again later. */
export function placeAtChromeStart(editor: Editor, part: HTMLElement): boolean {
    const toolbar = toolbars.get(editor)
    if (!toolbar?.panel.parentElement) return false
    let slot = starts.get(editor)
    if (!slot) {
        slot = document.createElement('span')
        slot.className = 'ezco-mde-chrome-start'
        starts.set(editor, slot)
    }
    const host = toolbar.start?.() ?? null
    if (host) {
        if (slot.parentElement !== host) host.append(slot)
    } else if (toolbar.panel.previousElementSibling !== slot) toolbar.panel.before(slot)
    if (part.parentElement !== slot) slot.append(part)
    return true
}

/** The slot at the chrome's end for `editor`, placed, or null before it
 *  can be (the toolbar not mounted yet, the editor not mounted). */
export function chromeEnd(editor: Editor): HTMLElement | null {
    const toolbar = toolbars.get(editor)
    if (toolbar) {
        let slot = slots.get(editor)
        if (!slot) {
            slot = document.createElement('span')
            slot.className = 'ezco-mde-chrome-end'
            slots.set(editor, slot)
        }
        const host = toolbar.mount?.() ?? null
        if (host) {
            if (slot.parentElement !== host) host.append(slot)
        } else if (toolbar.panel.parentElement) {
            if (toolbar.panel.nextElementSibling !== slot) toolbar.panel.after(slot)
        } else return null
        return slot
    }
    let host: HTMLElement | null = null
    try {
        host = editor.isDestroyed ? null : editor.view.dom.parentElement
    } catch {
        return null
    }
    if (!host) return null
    let corner = host.querySelector<HTMLElement>(':scope > .ezco-mde-chrome-end')
    if (!corner) {
        corner = document.createElement('span')
        corner.className = 'ezco-mde-chrome-end is-corner'
        host.prepend(corner)
    }
    return corner
}

/** Put `part` in the chrome's end (moving it there when the toolbar came
 *  after it), at `order` among its parts. */
export function placeAtChromeEnd(editor: Editor, part: HTMLElement, order: number): void {
    const slot = chromeEnd(editor)
    if (!slot) return
    part.dataset.order = String(order)
    if (part.parentElement === slot) return
    const next = [...slot.children].find((child) => Number((child as HTMLElement).dataset.order) > order)
    slot.insertBefore(part, next ?? null)
    // A corner left behind when the toolbar arrived goes.
    for (const corner of document.querySelectorAll<HTMLElement>('.ezco-mde-chrome-end.is-corner')) if (corner !== slot && corner.childElementCount === 0) corner.remove()
}

// ==============================================================================
// A host's chrome outside a workspace (the app's menu button)
// ==============================================================================
//
// A workspace takes its keys (the tabs', the splits', the settings page's)
// only from inside its own element, or with the focus nowhere. A host's
// control for it that stands outside (the app's menu button, in a title
// bar) holds the focus right after it is used: registered here, a key
// pressed on it is the workspace's too. Kept apart from the workspace's
// module so the control's (ui/app-menu.ts) need not import it.

const outside = new Map<Element, () => object | null | undefined>()

/** `element` is chrome of whatever `owner()` gives (a workspace), though
 *  it stands outside it. The removal. */
export function registerOutsideChrome(element: Element, owner: () => object | null | undefined): () => void {
    outside.set(element, owner)
    return () => void outside.delete(element)
}

/** Whether `target` is in chrome registered as `owner`'s. */
export function inOutsideChrome(owner: object, target: Node | null): boolean {
    if (!target) return false
    for (const [element, of] of outside) if (element.contains(target) && of() === owner) return true
    return false
}
