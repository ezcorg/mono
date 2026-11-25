// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What a shell shows where the editor would be while there is no host:
 * the daemon's person is deciding, or the answer was no (sdk.md,
 * "Refusing is not lacking").
 *
 * Plain DOM in the editor's own tokens (with fallbacks, for a shell that
 * has mounted no editor yet), so both shells show the same words and the
 * same two ways on. No host is chosen behind this screen: only a press on
 * one of its buttons moves on.
 */
import type { HostAction } from '@joinezco/markdown-editor'

const CSS = `
.ezco-host-screen { box-sizing: border-box; height: 100%; min-height: 12rem; display: flex; align-items: center; justify-content: center; padding: 32px 24px;
  font: 13px/1.5 var(--ezco-mde-chrome-font, system-ui, sans-serif); color: var(--ezco-mde-text, CanvasText); background: var(--ezco-mde-bg, Canvas); }
.ezco-host-screen-box { max-width: 30rem; display: flex; flex-direction: column; gap: 8px; }
.ezco-host-screen-title { font-size: 15px; font-weight: 600; margin: 0; }
.ezco-host-screen-detail { margin: 0; color: var(--ezco-mde-muted, GrayText); overflow-wrap: anywhere; }
.ezco-host-screen-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.ezco-host-screen button { font: inherit; color: inherit; padding: 4px 12px; border-radius: 6px; cursor: pointer;
  border: 1px solid var(--ezco-mde-border, color-mix(in srgb, currentColor 25%, transparent)); background: transparent; }
.ezco-host-screen button:first-child { background: var(--ezco-mde-accent, Highlight); border-color: transparent; color: var(--ezco-mde-accent-contrast, HighlightText); }
.ezco-host-screen button:focus-visible { outline: 2px solid var(--ezco-mde-accent, Highlight); outline-offset: 2px; }
`

/** A screen saying `title` and `detail`, with a button per action. */
export function hostScreen(title: string, detail: string, actions: HostAction[] = []): HTMLElement {
    if (!document.getElementById('ezco-host-screen-style')) {
        const style = document.createElement('style')
        style.id = 'ezco-host-screen-style'
        style.textContent = CSS
        document.head.appendChild(style)
    }
    const screen = document.createElement('div')
    screen.className = 'ezco-host-screen'
    screen.setAttribute('role', 'status')
    const box = document.createElement('div')
    box.className = 'ezco-host-screen-box'
    const heading = document.createElement('h1')
    heading.className = 'ezco-host-screen-title'
    heading.textContent = title
    const words = document.createElement('p')
    words.className = 'ezco-host-screen-detail'
    // A sentence ends with its stop, whoever worded it.
    words.textContent = /[.?!)]$/.test(detail.trim()) || !detail.trim() ? detail : `${detail.trim()}.`
    box.append(heading, words)
    if (actions.length) {
        const row = document.createElement('div')
        row.className = 'ezco-host-screen-actions'
        for (const action of actions) {
            const button = document.createElement('button')
            button.type = 'button'
            button.textContent = action.label
            button.addEventListener('click', () => action.run())
            row.appendChild(button)
        }
        box.appendChild(row)
    }
    screen.appendChild(box)
    return screen
}

/**
 * A restart that does not lose words: "Choose the host again" reloads
 * the window, and a note with edits its host never took (the daemon went
 * away, the grant was revoked) would lose them. Asked first, with the
 * note's text offered to the clipboard: an explicit act of the person's,
 * not another host stepping in.
 */
export function unsavedGuard(restart: () => void, unsaved: () => string | null): () => void {
    return () => {
        const text = unsaved()
        if (text === null) return restart()
        const overlay = document.createElement('div')
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:color-mix(in srgb, var(--ezco-mde-bg, Canvas) 92%, transparent)'
        const close = () => overlay.remove()
        overlay.appendChild(
            hostScreen('This note has edits its host did not take', 'Starting again on another host would lose them. Copy the note’s text first, and paste it where it belongs after.', [
                {
                    label: 'Copy the note’s text',
                    run: () => void navigator.clipboard.writeText(text).catch(() => {}),
                },
                { label: 'Start again without them', run: restart },
                { label: 'Cancel', run: close },
            ]),
        )
        document.body.appendChild(overlay)
    }
}
