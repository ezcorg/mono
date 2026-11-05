// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Inline link popover, shown when the caret is inside a link (or when
 * creating a link from a selection). One always-editable surface:
 *
 *     [ https://example.com/page        × ] [▶|⌖] [✓]
 *     ┌──────────────────────────────────────┐
 *     │ the link's preview card              │   (when a host gives one)
 *     └──────────────────────────────────────┘
 *
 * - The URL is a text input; the × at its right end clears it.
 * - One icon button, "Apply" (✓), commits the input. It is muted while the
 *   input says what the link already says; Enter submits either way.
 * - An empty target is no link: applying it removes the link (its text
 *   stays), and Backspace or Delete in an input that is *already* empty
 *   removes it and closes the popover. A press that empties the input only
 *   edits it, so a one-character URL takes two Backspaces to remove.
 * - A feature may lend a preview of the input's URL (`LinkPopoverPreview`,
 *   the link preview's card), drawn under the input and following it as it
 *   is edited (debounced). What puts something back into the note stands
 *   on the input's line as an icon, before Apply, its title saying what it
 *   does: the pin ("Show in note", the card put back, with the target as
 *   edited) or the player ("Show the YouTube player in the note again",
 *   for a player removed by its ×). Both are icons, in the one place:
 *   words under the input were cut off in a narrow popover, and the pin at
 *   the card's corner was a second place to look for the same act.
 *
 * Why one button rather than "Save" and "Remove": fewer words in the chrome,
 * the destructive act is where the text is (the input), and "an empty target
 * is no link" is how a link field reads anywhere. Following a link is a
 * separate gesture (⌘/Ctrl-click or Mod-Enter), so there is no "Open".
 *
 * Keyboard reach: Tab goes input → the put-back icon → Apply → the card;
 * Escape cancels. The × is for the pointer (`tabindex="-1"`): from the
 * keyboard, clearing is select-all and Backspace.
 *
 * The component owns its DOM; the LinkMenu extension hosts it inside a Tippy
 * popover.
 */
import { button, glyph, labelled } from './dom'
import { CHECK_ICON, CLOSE_ICON, PIN_ICON, PLAYER_ICON } from './icons'

export interface LinkPopoverCallbacks {
    /** Commit the URL (empty string ⇒ caller should remove). */
    onSave: (href: string) => void
    /** Remove the link mark, keeping the text. */
    onRemove: () => void
    /** Dismiss without changing anything. */
    onCancel: () => void
    /** The input gained (true) / lost (false) focus — used to avoid the host
     *  re-rendering the popover out from under an in-progress edit. */
    onFocusChange?: (focused: boolean) => void
    /** The popover's size changed (a preview came or went): place it again. */
    onResize?: () => void
}

/** A preview of a URL for the popover to show under its input: the card's
 *  element, and, when the link's card can be put back into the note, what
 *  does that (the pin), given the input's target as it stands (the pin
 *  applies an edited target too). */
export interface LinkPopoverPreviewCard {
    dom: HTMLElement
    pin?: (href: string) => void
}

/** Something to put back rather than a card to show: a player the reader
 *  removed from an own-line URL ("Show player"), given the input's target
 *  as it stands. */
export interface LinkPopoverPreviewAction {
    action: { label: string; title: string; run: (href: string) => void }
}

/** A preview offered rather than shown: a "Preview" button whose press
 *  asks for the card (a link the writer marked plain is fetched only so). */
export interface LinkPopoverPreviewOffer {
    ask: () => Promise<LinkPopoverPreviewCard | null>
}

/** What lends the popover its preview: the card for `href` (the input's
 *  value), an offer of it, or null for none. Aborted when the input moves on. */
export type LinkPopoverPreview = (href: string, signal: AbortSignal) => Promise<LinkPopoverPreviewCard | LinkPopoverPreviewOffer | LinkPopoverPreviewAction | null>

/** How long the input rests before its URL is previewed. */
export const PREVIEW_DEBOUNCE_MS = 400

export class LinkPopover {
    public readonly dom: HTMLFormElement
    private readonly cb: LinkPopoverCallbacks
    private readonly inputEl: HTMLInputElement
    private readonly clearBtn: HTMLButtonElement
    private readonly applyBtn: HTMLButtonElement
    /** The icon that puts something back into the note (the pin, the
     *  player), on the input's line; hidden while there is none. */
    private readonly restoreBtn: HTMLButtonElement
    private restore: ((href: string) => void) | null = null
    private readonly previewEl: HTMLElement
    /** The link's href as the note has it: Apply is muted while the input says the same. */
    private current = ''
    private preview: LinkPopoverPreview | null = null
    private previewTimer: ReturnType<typeof setTimeout> | undefined
    private previewAbort: AbortController | null = null
    /** The URL the shown (or loading) preview is of. */
    private previewed: string | null = null

    constructor(cb: LinkPopoverCallbacks) {
        this.cb = cb

        // A <form> so Enter applies.
        this.dom = document.createElement('form')
        this.dom.className = 'ezco-mde-link-popover'
        this.dom.tabIndex = -1
        this.dom.addEventListener('submit', (e) => {
            e.preventDefault()
            this.cb.onSave(this.inputEl.value.trim())
        })
        // Don't let interacting with the popover collapse the editor selection
        // (but leave the input alone so it can take focus / caret).
        this.dom.addEventListener('mousedown', (e) => {
            if ((e.target as HTMLElement)?.tagName !== 'INPUT') e.preventDefault()
        })
        this.dom.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                this.cb.onCancel()
            }
        })

        const row = document.createElement('div')
        row.className = 'ezco-mde-link-popover-row'
        const field = document.createElement('span')
        field.className = 'ezco-mde-link-popover-field'

        this.inputEl = document.createElement('input')
        this.inputEl.type = 'text'
        this.inputEl.className = 'ezco-mde-link-popover-input'
        this.inputEl.placeholder = 'Paste or type a link…'
        this.inputEl.setAttribute('aria-label', 'Link URL')
        this.inputEl.addEventListener('focus', () => this.cb.onFocusChange?.(true))
        this.inputEl.addEventListener('blur', () => this.cb.onFocusChange?.(false))
        this.inputEl.addEventListener('input', () => {
            this.refreshControls()
            this.previewSoon()
        })
        // Backspace or Delete in an input already empty: the link goes. Read
        // before the key acts, so the press that empties it is only an edit.
        this.inputEl.addEventListener('keydown', (e) => {
            // (Not while an input method composes: its Backspace edits the composition.)
            if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
            if (this.inputEl.value !== '') return
            e.preventDefault()
            this.cb.onRemove()
        })

        // The × at the input's right end: empties the target (applying that,
        // or Backspace once more, removes the link).
        this.clearBtn = glyph(CLOSE_ICON, 'Clear the link’s target', 'ezco-mde-link-popover-clear', () => {
            this.inputEl.value = ''
            this.refreshControls()
            this.previewSoon(0)
            this.inputEl.focus()
        })
        this.clearBtn.tabIndex = -1
        field.append(this.inputEl, this.clearBtn)

        this.applyBtn = labelled(button('ezco-mde-link-popover-apply'), 'Apply')
        this.applyBtn.type = 'submit'
        this.applyBtn.innerHTML = CHECK_ICON
        this.restoreBtn = button('ezco-mde-link-popover-restore')
        this.restoreBtn.hidden = true
        this.restoreBtn.addEventListener('mousedown', (e) => e.preventDefault())
        this.restoreBtn.addEventListener('click', (e) => {
            e.preventDefault()
            this.restore?.(this.inputEl.value.trim())
        })
        row.append(field, this.restoreBtn, this.applyBtn)

        this.previewEl = document.createElement('div')
        this.previewEl.className = 'ezco-mde-link-popover-preview'
        this.previewEl.hidden = true

        this.dom.replaceChildren(row, this.previewEl)
    }

    /** Show `href` in the input (the link's, or '' for a new one). `focus`
     *  selects the input for immediate editing (used when creating a link).
     *  `preview`, when a feature lends one, previews the input's URL now and
     *  as it is edited. */
    show(href: string, focus: boolean, preview: LinkPopoverPreview | null = null): void {
        this.inputEl.value = href
        this.current = href
        this.preview = preview
        this.previewed = null
        this.refreshControls()
        this.previewSoon(0)
        if (focus) {
            requestAnimationFrame(() => {
                this.inputEl.focus()
                this.inputEl.select()
            })
        }
    }

    /** The popover went away: no preview keeps loading for it. */
    hidden(): void {
        clearTimeout(this.previewTimer)
        this.previewAbort?.abort()
        this.previewAbort = null
        this.previewed = null
        this.setPreview(null)
    }

    destroy(): void {
        this.hidden()
        this.dom.remove()
    }

    /** Apply muted while there is nothing to apply; the × only over text. */
    private refreshControls(): void {
        const value = this.inputEl.value.trim()
        const unchanged = value === this.current
        this.applyBtn.classList.toggle('is-muted', unchanged)
        this.applyBtn.setAttribute('aria-disabled', String(unchanged))
        this.clearBtn.hidden = this.inputEl.value === ''
    }

    // ── The preview under the input ────────────────────────────────

    /** Preview the input's URL after it has rested `delay` ms. */
    private previewSoon(delay = PREVIEW_DEBOUNCE_MS): void {
        clearTimeout(this.previewTimer)
        const href = this.inputEl.value.trim()
        if (!this.preview) {
            this.dom.dataset.previewFor = href
            return this.setPreview(null)
        }
        // Already showing (or fetching) this one: nothing to do.
        if (href === this.previewed) return
        // The preview's state on the popover's element (outside the note:
        // no view observes it), for a test to wait on rather than sleep out
        // the rest: pending while the rest runs or the card loads, then
        // `data-preview-for` the URL shown.
        this.dom.dataset.previewPending = 'true'
        this.previewTimer = setTimeout(() => void this.previewNow(href), delay)
    }

    private async previewNow(href: string): Promise<void> {
        this.previewAbort?.abort()
        this.previewed = href
        if (!href || !this.preview) return this.setPreview(null)
        const abort = new AbortController()
        this.previewAbort = abort
        // The old card stays while the new one loads (no flicker while
        // typing); it goes when the answer is "none".
        const card = await this.preview(href, abort.signal).catch(() => null)
        if (abort.signal.aborted) return
        this.dom.dataset.previewFor = href
        delete this.dom.dataset.previewPending
        if (card && 'ask' in card) return this.setOffer(card, abort.signal)
        if (card && 'action' in card) return this.setAction(card)
        this.setPreview(card)
    }

    /** The "Preview" button standing for a card not fetched yet. */
    private setOffer(offer: LinkPopoverPreviewOffer, signal: AbortSignal): void {
        this.setRestore(null)
        const ask = button('ezco-mde-link-popover-ask', 'Preview')
        ask.setAttribute('aria-label', 'Preview the link')
        ask.addEventListener('click', (e) => {
            e.preventDefault()
            ask.disabled = true
            void offer.ask().then((card) => {
                if (signal.aborted) return
                if (card) this.setPreview(card)
                else {
                    ask.textContent = 'No preview'
                    this.cb.onResize?.()
                }
            }, () => (ask.disabled = false))
        })
        this.previewEl.replaceChildren(ask)
        this.previewEl.hidden = false
        this.cb.onResize?.()
    }

    /** The put-back icon as `kind` (a player's or the pin), or hidden. The
     *  one button, its icon and title swapped: nothing on the line is drawn
     *  again when the answer is the same. */
    private setRestore(kind: 'player' | 'pin' | null, title = '', run: ((href: string) => void) | null = null): void {
        this.restore = run
        this.restoreBtn.hidden = !kind
        if (!kind) return
        if (this.restoreBtn.dataset.kind !== kind) {
            this.restoreBtn.dataset.kind = kind
            this.restoreBtn.innerHTML = kind === 'player' ? PLAYER_ICON : PIN_ICON
        }
        // The class "Show player" had, so a host's selector still finds it.
        this.restoreBtn.classList.toggle('ezco-mde-link-popover-action', kind === 'player')
        if (this.restoreBtn.title !== title) labelled(this.restoreBtn, title)
    }

    /** A player to put back ("Show player"): the icon on the input's line,
     *  nothing under it. */
    private setAction({ action }: LinkPopoverPreviewAction): void {
        this.setRestore('player', action.title, action.run)
        if (!this.previewEl.hidden) {
            this.previewEl.replaceChildren()
            this.previewEl.hidden = true
        }
        this.cb.onResize?.()
    }

    private setPreview(card: LinkPopoverPreviewCard | null): void {
        // The pin when the card can be put back; else no put-back icon.
        if (card?.pin) this.setRestore('pin', 'Show in note', card.pin)
        else this.setRestore(null)
        if (!card) {
            if (this.previewEl.hidden) return
            this.previewEl.replaceChildren()
            this.previewEl.hidden = true
            this.cb.onResize?.()
            return
        }
        this.previewEl.replaceChildren(card.dom)
        this.previewEl.hidden = false
        this.cb.onResize?.()
    }
}
