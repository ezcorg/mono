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
  font: 13px/1.5 var(--ezco-mde-chrome-font, system-ui, sans-serif); color: var(--ezco-mde-fg, CanvasText); background: var(--ezco-mde-bg, Canvas); }
.ezco-host-screen-box { max-width: 30rem; display: flex; flex-direction: column; gap: 8px; }
.ezco-host-screen-title { font-size: 15px; font-weight: 600; margin: 0; }
.ezco-host-screen-detail { margin: 0; color: var(--ezco-mde-context-menu-item-color-muted, GrayText); overflow-wrap: anywhere; }
.ezco-host-screen-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.ezco-host-screen button { font: inherit; color: inherit; padding: 4px 12px; border-radius: 6px; cursor: pointer;
  border: 1px solid var(--ezco-mde-line-field, color-mix(in srgb, currentColor 25%, transparent)); background: var(--ezco-mde-surface-field-clear, transparent); }
.ezco-host-screen button:first-child { background: var(--ezco-mde-accent, Highlight); border-color: transparent; color: var(--ezco-mde-accent-fg, HighlightText); }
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
 * A question over the window, its answers as buttons: for a choice that
 * must not be one press (showing a daemon's own files in place of the
 * notes). Any answer takes the question away, then runs.
 */
export function askOver(title: string, detail: string, actions: HostAction[]): void {
    document.querySelector('.ezco-host-ask-over')?.remove()
    const overlay = document.createElement('div')
    overlay.className = 'ezco-host-ask-over'
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:color-mix(in srgb, var(--ezco-mde-bg, Canvas) 92%, transparent)'
    overlay.appendChild(
        hostScreen(
            title,
            detail,
            actions.map((action) => ({
                label: action.label,
                run() {
                    overlay.remove()
                    action.run()
                },
            })),
        ),
    )
    document.body.appendChild(overlay)
}
