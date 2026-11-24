// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A segmented control: a few choices side by side, one of them chosen, as
 * a macOS settings window has. One look wherever it stands (the menu's
 * Theme row, the settings page), so it is one piece of markup: a track
 * holding a button per choice, the chosen one raised (styles.ts,
 * `.ezco-mde-segmented`).
 *
 * The buttons are radios of whatever the caller's widget is (`radio` in a
 * `radiogroup`, `menuitemradio` in a menu). ←/→ (and ↑/↓ outside a menu,
 * whose own they are) move the choice and apply it at once, as a native
 * radio group does; only the chosen button is a Tab stop.
 */
export interface SegmentedOption<V extends string> {
    value: V
    /** Its name: the button's accessible name and title, and its text
     *  when `labels` are drawn. */
    label: string
    /** A drawn icon (ui/icons.ts), before the label or instead of it. */
    icon?: string
}

export interface SegmentedOptions<V extends string> {
    options: readonly SegmentedOption<V>[]
    value: V
    /** What the whole control is for (its accessible name). */
    label: string
    onChoose: (value: V) => void
    /** The buttons' role: `radio` (a `radiogroup`) by default. */
    role?: 'radio' | 'menuitemradio'
    /** Draw each choice's name beside its icon (off: the icon alone, the
     *  name as its title). */
    labels?: boolean
    /** Take ←/→ here (off where the owner handles the keys: a menu). */
    keys?: boolean
}

export interface Segmented<V extends string> {
    readonly element: HTMLElement
    /** The choice shown (no `onChoose`). */
    set(value: V): void
    value(): V
    /** Move the choice by `step` and choose it; the chosen button focused. */
    step(step: 1 | -1): void
    /** The chosen button (what takes the focus). */
    chosen(): HTMLButtonElement
}

export function segmented<V extends string>(options: SegmentedOptions<V>): Segmented<V> {
    const element = document.createElement('span')
    element.className = 'ezco-mde-segmented'
    const role = options.role ?? 'radio'
    element.setAttribute('role', role === 'radio' ? 'radiogroup' : 'group')
    element.setAttribute('aria-label', options.label)
    let value = options.value
    const buttons = options.options.map((option) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'ezco-mde-segment'
        button.setAttribute('role', role)
        button.setAttribute('aria-label', option.label)
        button.title = option.label
        button.dataset.value = option.value
        if (option.icon) button.innerHTML = option.icon
        if (options.labels || !option.icon) button.append(option.label)
        // The press chooses; the focus stays where the owner keeps it.
        button.addEventListener('mousedown', (event) => event.preventDefault())
        button.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            choose(option.value, true)
        })
        element.appendChild(button)
        return button
    })
    const show = () => {
        for (const button of buttons) {
            const on = button.dataset.value === value
            button.setAttribute('aria-checked', String(on))
            button.tabIndex = on ? 0 : -1
        }
    }
    const chosen = () => buttons.find((button) => button.dataset.value === value) ?? buttons[0]
    const choose = (next: V, focus: boolean) => {
        const changed = next !== value
        value = next
        show()
        if (focus) chosen().focus()
        if (changed) options.onChoose(next)
    }
    const step = (by: 1 | -1) => {
        const at = options.options.findIndex((option) => option.value === value)
        // Not round the ends: a segmented control has a first and a last.
        const next = options.options[Math.max(0, Math.min(options.options.length - 1, at + by))]
        choose(next.value, true)
    }
    if (options.keys !== false && role === 'radio') {
        element.addEventListener('keydown', (event) => {
            const by = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
            if (!by) return
            event.preventDefault()
            event.stopPropagation()
            step(by)
        })
    }
    show()
    return {
        element,
        set(next) {
            value = next
            show()
        },
        value: () => value,
        step,
        chosen,
    }
}
