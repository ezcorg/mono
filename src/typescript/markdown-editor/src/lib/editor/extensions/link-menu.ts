import { Editor, Extension, getMarkRange } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { caretRect, popover, type Popover } from '../ui/popover'
import { LinkPopover, type LinkPopoverPreview } from '../ui/link-popover'
import type { WikilinkStorage } from './wikilink'

/**
 * Inline link affordances:
 *
 * - A plain click on a link just places the caret (Link is configured with
 *   `openOnClick: false`) and reveals an inline popover with the URL to edit
 *   (`ui/link-popover.ts`: the input, its ×, one Apply glyph, and the link
 *   preview's card under them when a host gives previews).
 * - Following the link requires the platform "open" gesture — ⌘-click on
 *   macOS, Ctrl-click elsewhere (we accept either) — or, for keyboard-only
 *   use, the popover's focusable "Open" control and the `Mod-Enter`
 *   shortcut while the caret is in a link.
 * - Creating / editing a link uses the popover's inline URL input (no more
 *   `window.prompt`).
 *
 * Placed by the shared popover (`ui/popover.ts`) by the link's own rect,
 * with the editable as its reference (the popover writes nothing on it).
 */

/**
 * Follow a link's destination. A path into the vault (or a bare `#fragment`)
 * opens in the editor through the wikilink extension's resolver, so a
 * Markdown link and a wikilink to the same note behave the same; anything
 * else (a URL, `mailto:`) opens in a new tab.
 */
export function followHref(editor: Editor, href: string): void {
    const wikilink = (editor.storage as any).wikilink as WikilinkStorage | undefined
    if (wikilink && href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//')) {
        const hash = href.indexOf('#')
        const path = hash < 0 ? href : href.slice(0, hash)
        const fragment = hash < 0 ? null : decodeFragment(href.slice(hash + 1))
        void wikilink.follow(path, fragment, 'markdown').then((followed) => {
            if (!followed && path) openHref(href)
        })
        return
    }
    openHref(href)
}

function decodeFragment(fragment: string): string {
    try {
        return decodeURIComponent(fragment)
    } catch {
        return fragment
    }
}

function openHref(href: string): void {
    if (!href || typeof window === 'undefined') return
    // Open as a normal new tab. Passing a window-features string (e.g.
    // 'noopener') makes browsers treat this as a *popup*, which the blocker
    // can silently drop on the first programmatic call — the cause of links
    // appearing to need a second ⌘-click / ⌘-Enter to open. Sever `opener`
    // afterwards instead, to keep the reverse-tabnabbing protection.
    const win = window.open(href, '_blank')
    if (win) win.opener = null
}

class LinkPopoverView {
    private editor: Editor
    private view: EditorView
    private popover: LinkPopover
    private popup: Popover | null = null
    private mode: 'hidden' | 'shown' = 'hidden'
    // True while the URL input has focus — `update()` won't disturb the
    // popover then (so an in-progress edit isn't reset by editor activity).
    private editing = false
    // Identifies the link currently shown so repeated `update()`s for the
    // same link just reposition rather than rebuilding the popover.
    private shownKey: string | null = null
    // Set when the user dismisses the popover (Esc / click-out) while the
    // caret is still inside a link, so `update()` doesn't immediately reopen
    // it (incl. while they keep typing in that link). Cleared when the caret
    // leaves any link, or a fresh click lands in the editor.
    private dismissed = false
    private getRect: () => DOMRect = () => new DOMRect()
    private onDocMouseDown: (e: MouseEvent) => void
    private onDocKeyDown: (e: KeyboardEvent) => void

    constructor(view: EditorView, editor: Editor) {
        this.view = view
        this.editor = editor

        this.popover = new LinkPopover({
            onRemove: () => this.remove(),
            onSave: (href) => this.save(href),
            onCancel: () => this.cancel(),
            onFocusChange: (focused) => { this.editing = focused },
            onResize: () => this.popup?.update(),
        })

        // A press outside the editor and the popover closes it (the popover's
        // own `onPressOutside`); this hears the presses in the editor.
        this.onDocMouseDown = (e: MouseEvent) => {
            const t = e.target as Node | null
            // A fresh click in the editor clears any dismissal, so clicking a
            // link (even the just-dismissed one) reopens its popover. The
            // click may not change the selection (clicking where the caret
            // already is dispatches no transaction, so `update()` wouldn't
            // run), so re-evaluate on the next frame.
            if (t && this.view.dom.contains(t)) {
                this.dismissed = false
                requestAnimationFrame(() => { if (!this.editing) this.update(this.view) })
            }
        }
        document.addEventListener('mousedown', this.onDocMouseDown, true)

        // Escape closes the popover from anywhere — when the caret (not the
        // input) holds focus, the popover's own keydown handler wouldn't see
        // it.
        this.onDocKeyDown = (e: KeyboardEvent) => {
            if (this.mode === 'hidden' || e.key !== 'Escape') return
            // Only while the caret or the popover has focus: an Escape
            // pressed in the file tree or a dialog is theirs.
            const active = document.activeElement
            if (!(this.view.dom.contains(active) || this.popover.dom.contains(active))) return
            e.preventDefault()
            e.stopPropagation()
            this.cancel()
        }
        document.addEventListener('keydown', this.onDocKeyDown, true)
    }

    update(view: EditorView) {
        this.view = view
        // Don't disturb an open editor input.
        if (this.editing) return
        // Show whenever the caret is inside a link, hide only when it leaves.
        // (We deliberately don't gate on `view.hasFocus()`: during a click's
        // own dispatch the editable isn't focused yet, and async codeblock
        // transactions can momentarily move focus — both would otherwise stop
        // the popover from ever appearing or make it flicker.)
        const range = this.linkRangeAtSelection()
        const href = this.currentHref()
        // Require an actual href. With the caret right *before* a link,
        // getMarkRange still finds the adjacent link's range, but the caret
        // isn't inside the mark (no active link → empty href); don't show the
        // popover there.
        if (!range || !href || this.selectionInCode()) {
            this.dismissed = false // caret left the link → allow showing again
            this.hide()
            return
        }
        if (this.dismissed) {
            this.hide()
            return
        }
        this.showFor(range)
    }

    destroy() {
        document.removeEventListener('mousedown', this.onDocMouseDown, true)
        document.removeEventListener('keydown', this.onDocKeyDown, true)
        this.popup?.destroy()
        this.popup = null
        this.popover.destroy()
    }

    // ── selection / link helpers ────────────────────────────────
    private linkRangeAtSelection(): { from: number; to: number } | null {
        const { state } = this.view
        const markType = state.schema.marks.link
        if (!markType) return null
        const range = getMarkRange(state.doc.resolve(state.selection.from), markType)
        return range ?? null
    }

    /** The link preview's card for the popover (link-preview/extension.ts),
     *  for the link at `range` (null while a link is being made), or null
     *  without a host's `linkPreview`. Read from the storage, not imported,
     *  as that extension imports `followHref` from here. */
    private previewFor(range: { from: number; to: number } | null, href: string): LinkPopoverPreview | null {
        const previews = (this.editor.storage as any).linkPreviews as
            | { popoverPreview?: (link: { from: number; to: number; href: string } | null, done: () => void) => LinkPopoverPreview | null }
            | undefined
        // The pin's work puts the card back into the note: this popover is
        // done then, and stays shut while the caret is in the link (as after
        // Escape), or it would open again at once over the card.
        const done = () => {
            this.dismissed = true
            this.hide()
        }
        return previews?.popoverPreview?.(range ? { ...range, href } : null, done) ?? null
    }

    private selectionInCode(): boolean {
        const { $from } = this.view.state.selection
        return !!$from.parent?.type.spec.code
    }

    private currentHref(): string {
        return (this.editor.getAttributes('link').href as string | undefined) ?? ''
    }

    /** Reference rect for Tippy: the link's rendered `<a>` if present, else
     *  the current selection's coordinates. */
    private anchorRect(range: { from: number; to: number } | null): DOMRect {
        if (range) {
            try {
                const { node } = this.view.domAtPos(range.from)
                const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null
                const a = el?.closest('a') as HTMLElement | null
                if (a) return a.getBoundingClientRect()
            } catch { /* fall through */ }
        }
        try {
            return caretRect(this.view, this.view.state.selection.from)
        } catch {
            return new DOMRect()
        }
    }

    private ensurePopup() {
        if (this.popup) return
        this.popup = popover(this.view.dom, this.popover.dom, {
            rect: () => this.getRect(),
            placement: 'top',
            // Its own width (styles.ts: 320px, the preview card inside it):
            // within tippy's 350px cap, which once cut off a fourth button.
            maxWidth: 'none',
            // A press in the editor is the editor's (`update` decides); one
            // elsewhere dismisses it, or cancels an edit in progress.
            onPressOutside: () => (this.editing ? this.cancel() : this.hide()),
        })
    }

    // ── states ──────────────────────────────────────────────────
    /** Show the popover for the link at `range` (URL prefilled, not focused —
     *  the caret stays in the editor). */
    private showFor(range: { from: number; to: number }) {
        const href = this.currentHref()
        const key = `${range.from}:${range.to}:${href}`
        this.getRect = () => this.anchorRect(range)
        this.ensurePopup()
        if (this.mode === 'shown' && this.shownKey === key) {
            return
        }
        // Already open and moving to a *different* link (caret jumped from one
        // link to another): Tippy caches its position and `show()` on a visible
        // instance doesn't re-measure, so it would stay anchored to the old
        // link. Force the popper to recompute against the new anchor rect.
        const reanchor = this.mode === 'shown'
        this.popover.show(href, false, this.previewFor(range, href))
        this.popup!.show()
        this.mode = 'shown'
        this.shownKey = key
        if (reanchor) this.popup!.update()
    }

    /** Open the popover with its input focused — used by the selection menu's
     *  "Link" action to create a link on the current selection. */
    startEdit() {
        // Mark editing *now*, not when the input's focus event fires a frame
        // later (the input is focused via rAF). The caller typically runs an
        // `editor.focus()` chain right before this, whose transaction triggers
        // `update()` — which, with no link mark yet (empty href), would
        // otherwise immediately hide the popover we're trying to open.
        this.editing = true
        this.dismissed = false
        const range = this.linkRangeAtSelection()
        this.getRect = () => this.anchorRect(range)
        this.ensurePopup()
        this.popover.show(this.currentHref(), true, this.previewFor(range, this.currentHref()))
        this.popup!.show()
        this.mode = 'shown'
        this.shownKey = null
    }

    private save(href: string) {
        this.editing = false
        const chain = this.editor.chain().focus().extendMarkRange('link')
        if (href === '') chain.unsetLink().run()
        else chain.setLink({ href }).run()
        this.hide()
    }

    private remove() {
        this.editing = false
        this.editor.chain().focus().extendMarkRange('link').unsetLink().run()
        this.hide()
    }

    private cancel() {
        this.editing = false
        // Stay dismissed until the caret leaves the link (so it doesn't pop
        // back up on the next keystroke / cursor move within it).
        this.dismissed = !!this.linkRangeAtSelection()
        this.hide()
        this.editor.view.focus()
    }

    private hide() {
        if (this.mode === 'hidden') return
        this.mode = 'hidden'
        this.editing = false
        this.shownKey = null
        this.popover.hidden()
        this.popup?.hide()
    }
}

interface LinkMenuStorage {
    view: LinkPopoverView | null
}

export const LinkMenu = Extension.create<unknown, LinkMenuStorage>({
    name: 'linkMenu',

    addStorage() {
        return { view: null }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const storage = this.storage
        return [
            new Plugin({
                key: new PluginKey('linkMenu'),
                props: {
                    // ⌘/Ctrl-click follows the link; a plain click is left to
                    // place the caret (Link's openOnClick is false).
                    handleDOMEvents: {
                        click: (_view, event) => {
                            if (!(event.metaKey || event.ctrlKey)) return false
                            const a = (event.target as HTMLElement | null)?.closest?.('a') as HTMLAnchorElement | null
                            // The attribute as written (`a.href` is resolved
                            // against the page, which a vault path is not).
                            const href = a?.getAttribute('href')
                            if (a && href && !a.hasAttribute('data-wikilink')) {
                                event.preventDefault()
                                followHref(editor, href)
                                return true
                            }
                            return false
                        },
                    },
                },
                view: (editorView) => {
                    const popoverView = new LinkPopoverView(editorView, editor)
                    storage.view = popoverView
                    const origDestroy = popoverView.destroy.bind(popoverView)
                    popoverView.destroy = () => {
                        storage.view = null
                        origDestroy()
                    }
                    return popoverView
                },
            }),
        ]
    },

    addKeyboardShortcuts() {
        return {
            // Keyboard-only follow: open the link under the caret.
            'Mod-Enter': () => {
                const href = (this.editor.getAttributes('link').href as string | undefined) ?? ''
                if (!href) return false
                followHref(this.editor, href)
                return true
            },
        }
    },
})
