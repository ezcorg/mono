import type { Editor } from '@tiptap/core'

// ==============================================================================
// The chrome's end: where small indicators stand (live status, save state)
// ==============================================================================
//
// At the toolbar's right end when the editor has a toolbar (its panel,
// wherever the host mounted it: a window's title bar in the demo); without
// one, quiet in the note's top right corner, over the note's column. The
// slot is made on first use and shared, so the indicators line up in it in
// the order they were added. Empty, it takes no room (styles.ts).

const panels = new WeakMap<object, HTMLElement>()

/** The toolbar's panel for `editor` (toolbar.ts), or none. */
export function setToolbarPanel(editor: object, panel: HTMLElement | null): void {
    if (panel) panels.set(editor, panel)
    else panels.delete(editor)
}

/** The slot at the chrome's end for `editor`, or null before it is mounted. */
export function chromeEnd(editor: Editor): HTMLElement | null {
    const panel = panels.get(editor)
    if (panel) {
        let slot = panel.querySelector<HTMLElement>(':scope > .ezco-mde-chrome-end')
        if (!slot) {
            slot = document.createElement('span')
            slot.className = 'ezco-mde-chrome-end'
            panel.append(slot)
        }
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
