// SPDX-License-Identifier: AGPL-3.0-only
import { Editor, Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, AllSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { ContextMenu, sectioned, type ContextMenuItem } from '../ui/context-menu'
import { button, pressable } from '../ui/dom'
import { MENU_ICONS } from '../ui/icons'
import { menuPopover, type Popover } from '../ui/popover'
import { FIXED_KEYS, keyFor, keyLabel, type KeyPath } from '../keys'
import { HEADING_ICONS, HEADING_LEVELS, LIST_KIND_NAMES, nestedListKinds } from './block-actions'
import { linkSelection } from './mark-keys'

/**
 * Selection menu.
 *
 * When the user makes a non-empty text selection in prose, a small icon
 * button appears at the *end* of the selection. The button is part of the
 * tab order (Tab from the editor moves focus to it), and activating it
 * (click / Enter / Space) opens a menu of actions that apply to the
 * selected range — inline formatting, links, block conversions.
 *
 * Reuses the shared, keyboard-accessible `ContextMenu` component (the same
 * one the block-action indicator uses). Unlike the slash menu — where the
 * user is still typing and focus must stay in the editor — here we *want*
 * focus to move into the menu, which is exactly what `ContextMenu` does.
 *
 * The menu is divided (a line between sections) by what an action acts on:
 * the text itself (its marks, a link, clearing them), the block the
 * selection is in (what it can become), the list it is in (its depth, and
 * a nested list's kind), and the rest (a comment, a model's rewrite).
 *
 * Mission 10 (item 6b), of mission 9's proposal for this menu, and only
 * these three things (not its horizontal bar, nor where it stands):
 *
 * - every row's icon is a line drawing of one family (`MENU_ICONS`), where
 *   letters ("B", "I", "H1", "1.") and glyphs stood mixed;
 * - a row whose action has a key shows it at its end, the key in effect
 *   (`keyFor`, so a reader's own key is the one shown), or the keymap's
 *   fixed one (`FIXED_KEYS`); a row with no key shows nothing;
 * - the heading levels fold into one row, "Turn into heading", and a
 *   nested list's kinds into another, "Turn into list": each opens a
 *   nested list beside it (`ContextMenuItem.submenu`), its rows the
 *   kinds alone ("Numbers"; the sentence is the row's title). Quote stays a row
 *   of its own: a quote is not a heading, and its row is a switch (it
 *   shows a check and takes the quote off again).
 */

/** The sections of the selection menu. */
const TEXT = 'Text'
const BLOCK = 'Block'
const LIST = 'List'
const MORE = 'More'

interface SelectionAction {
    label: string
    /** An icon of the menu's family (`MENU_ICONS`). */
    icon: string
    /** The section it stands in, under a heading. */
    section: string
    /** The key that does the same: a setting's path (the key in effect is
     *  shown), or a binding the keymaps fix (`FIXED_KEYS`). */
    key?: { path: KeyPath } | { fixed: string }
    isActive?: (editor: Editor) => boolean
    /** One of a set of choices (a heading's level, a list's kind): whether
     *  it is the one in force, which is marked with the menus' check. */
    isCurrent?: (editor: Editor) => boolean
    /** Hide the action entirely when it can't apply to this selection. */
    isAvailable?: (editor: Editor) => boolean
    /** What it does. A row that only folds others (`children`) does nothing. */
    run?: (editor: Editor) => void
    /** What the row's title and a screen reader say beyond its label. */
    description?: string
    /** The actions folded behind this row, offered in a nested list beside
     *  it: the row is shown when any of them is available. */
    children?: SelectionAction[]
}

/** The key of `action` as a person reads it, or nothing. */
function shortcutOf(editor: Editor, action: SelectionAction): string | undefined {
    if (!action.key) return undefined
    return keyLabel('path' in action.key ? keyFor(editor, action.key.path) : action.key.fixed) || undefined
}

// A compact "open contextual actions" affordance. A horizontal three-dot
// (overflow / "more actions") glyph rather than a pencil — the menu isn't
// limited to text-editing, so a neutral menu icon fits the range of
// actions better. Inline SVG so it reads as a deliberate control distinct
// from the prose at any font size.
const SELECTION_MENU_ICON = `
<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
  <circle cx="3.4" cy="8" r="1.45" fill="currentColor"/>
  <circle cx="8" cy="8" r="1.45" fill="currentColor"/>
  <circle cx="12.6" cy="8" r="1.45" fill="currentColor"/>
</svg>`

/** The list-item type the selection's start sits in (`listItem` for
 *  bullet/ordered lists, `taskItem` for task lists), or null when the
 *  selection isn't inside a list. Used to gate the indent/outdent actions
 *  and to decide whether Tab should indent rather than focus the menu. */
function listItemTypeAt(editor: Editor): 'listItem' | 'taskItem' | null {
    const { $from } = editor.state.selection
    for (let d = $from.depth; d > 0; d--) {
        const name = $from.node(d).type.name
        if (name === 'listItem' || name === 'taskItem') return name
    }
    return null
}

function actionsForSelection(editor: Editor): SelectionAction[] {
    const marks = editor.schema.marks
    const actions: SelectionAction[] = []

    if (marks.bold) {
        actions.push({
            label: 'Bold',
            icon: MENU_ICONS.bold,
            section: TEXT,
            key: { path: 'keys.bold' },
            isActive: (e) => e.isActive('bold'),
            run: (e) => e.chain().focus().toggleBold().run(),
        })
    }
    if (marks.italic) {
        actions.push({
            label: 'Italic',
            icon: MENU_ICONS.italic,
            section: TEXT,
            key: { path: 'keys.italic' },
            isActive: (e) => e.isActive('italic'),
            run: (e) => e.chain().focus().toggleItalic().run(),
        })
    }
    if (marks.strike) {
        actions.push({
            label: 'Strikethrough',
            icon: MENU_ICONS.strike,
            section: TEXT,
            key: { path: 'keys.strike' },
            isActive: (e) => e.isActive('strike'),
            run: (e) => e.chain().focus().toggleStrike().run(),
        })
    }
    if (marks.code) {
        actions.push({
            label: 'Inline code',
            icon: MENU_ICONS.code,
            section: TEXT,
            key: { path: 'keys.code' },
            isActive: (e) => e.isActive('code'),
            run: (e) => e.chain().focus().toggleCode().run(),
        })
    }
    if (marks.link) {
        actions.push({
            label: 'Link',
            icon: MENU_ICONS.link,
            section: TEXT,
            key: { path: 'keys.link' },
            isActive: (e) => e.isActive('link'),
            // A selection that is all link: the link taken off it (and off
            // it alone: the rest of a link that reaches past the selection
            // stays a link). Otherwise the inline link editor (LinkMenu)
            // rather than a blocking window.prompt; the editor is focused
            // all the same when the LinkMenu extension isn't installed.
            // (`linkSelection`, mark-keys.ts: what `keys.link` does too.)
            run: (e) => {
                if (!linkSelection(e)) e.chain().focus().run()
            },
        })
    }

    // The marks taken off what is selected: the text's, as the marks are.
    actions.push({
        label: 'Clear formatting',
        icon: MENU_ICONS.clear,
        section: TEXT,
        run: (e) => e.chain().focus().unsetAllMarks().run(),
    })

    // The heading levels, folded into one row. All six (mission 11, A3:
    // it listed 1 and 2 alone, and hid the level the block already was,
    // so in an H1 the fold held "Heading 2" and nothing else: see
    // block-actions.ts, "Turn into heading"). The block's own level is
    // shown and marked, not left out; "Text" turns a heading back. Each
    // shows Tiptap's own key.
    const inHeading = editor.isActive('heading')
    actions.push({
        label: 'Turn into heading',
        icon: MENU_ICONS.heading,
        section: BLOCK,
        children: [
            ...HEADING_LEVELS.map<SelectionAction>((level) => ({
                label: `Heading ${level}`,
                icon: HEADING_ICONS[level],
                section: BLOCK,
                key: { fixed: FIXED_KEYS.heading(level) },
                isCurrent: (e) => e.isActive('heading', { level }),
                // (`can()` is false for the level the block already is.)
                isAvailable: (e) => e.isActive('heading', { level }) || e.can().setHeading({ level }),
                run: (e) => e.chain().focus().setHeading({ level }).run(),
            })),
            {
                label: 'Text',
                icon: MENU_ICONS.text,
                section: BLOCK,
                key: { fixed: FIXED_KEYS.paragraph },
                // Marked in a paragraph, where it is the block's own kind
                // (A fix 8). Offered wherever a level is: in a heading, to
                // turn it back; in a paragraph, to say what it is.
                isCurrent: () => !inHeading,
                isAvailable: (e) => (inHeading ? e.can().setParagraph() : HEADING_LEVELS.some((level) => e.can().setHeading({ level }))),
                run: (e) => e.chain().focus().setParagraph().run(),
            },
        ],
    })
    actions.push({
        label: 'Quote',
        icon: MENU_ICONS.quote,
        section: BLOCK,
        // No key shown: Tiptap's ⇧⌘B for a quote is taken by its bold
        // (keys.ts, `FIXED_KEYS`), so it would be a key that does not act.
        isAvailable: (e) => e.can().toggleBlockquote(),
        isActive: (e) => e.isActive('blockquote'),
        run: (e) => e.chain().focus().toggleBlockquote().run(),
    })
    // Indent / outdent for list selections — a discoverable, pointer-friendly
    // way to bulk-indent the selected items (Tab/Shift+Tab still work too).
    // Only shown inside a list. Their keys are the lists' own: with a
    // selection in a list, Tab indents it (the Tab handler below stands
    // aside there) and Shift-Tab lifts it.
    actions.push({
        label: 'Indent',
        icon: MENU_ICONS.indent,
        section: LIST,
        key: { fixed: FIXED_KEYS.indent },
        isAvailable: (e) => {
            const t = listItemTypeAt(e)
            return !!t && e.can().sinkListItem(t)
        },
        run: (e) => {
            const t = listItemTypeAt(e)
            if (t) e.chain().focus().sinkListItem(t).run()
        },
    })
    actions.push({
        label: 'Outdent',
        icon: MENU_ICONS.outdent,
        section: LIST,
        key: { fixed: FIXED_KEYS.outdent },
        isAvailable: (e) => {
            const t = listItemTypeAt(e)
            return !!t && e.can().liftListItem(t)
        },
        run: (e) => {
            const t = listItemTypeAt(e)
            if (t) e.chain().focus().liftListItem(t).run()
        },
    })

    // The nested list the selection is in or over, made another kind
    // (block-actions.ts, `nestedListActions`): its own items' markers, the
    // list around it and its own sub-lists kept. Here and not in the block
    // menu (m8 C3): the block menu is the top-level block's. One row,
    // "Turn into list", folds the kinds (they were up to five rows); each
    // still says what it does ("Nested list to numbers").
    actions.push({
        label: 'Turn into list',
        icon: MENU_ICONS.list,
        section: LIST,
        // Under "Turn into list" a row is its kind alone ("Numbers"): the
        // full sentence ("Nested list to numbers": it is the innermost
        // list that turns) is its title and its description, and the
        // palette's command of that name (m10's reader: redundant, wide).
        // Every kind, the list's own marked with the menus' check (mission
        // 11, A4: as the heading fold marks the block's level; the kind
        // the list already was used to be left out).
        children: nestedListKinds(editor).map((kind) => ({ label: LIST_KIND_NAMES[kind.kind], description: kind.label, icon: MENU_ICONS[kind.kind], section: LIST, isCurrent: () => kind.current, run: kind.run })),
    })

    // The selected text made a footnote: moved into a numbered definition
    // at the note's end, a reference in its place (footnote.ts,
    // `footnoteFromSelection`). Its icon is the slash command's. No
    // "Citation": the editor reads no citation syntax (Pandoc's `[@key]`),
    // and one that wrote a footnote would be a footnote by another name.
    if (editor.schema.nodes.footnoteReference && editor.schema.nodes.footnoteDefinition) {
        actions.push({
            label: 'Footnote',
            icon: MENU_ICONS.footnote,
            section: MORE,
            isAvailable: (e) => e.can().footnoteFromSelection(),
            run: (e) => e.chain().focus().footnoteFromSelection().run(),
        })
    }

    // A comment on the selection, when the host says who is writing.
    const comments = (editor.storage as any).comments as { author?: () => string | null } | undefined
    if (comments?.author?.()) {
        actions.push({ label: 'Comment', icon: MENU_ICONS.comment, section: MORE, key: { path: 'keys.comment' }, run: (e) => void e.commands.startComment() })
    }

    // Prose actions, when the host gave the editor a model.
    const ai = (editor.storage as any).proseAI as { inference?: unknown; actions: { id: string; label: string }[] } | undefined
    if (ai?.inference) {
        for (const action of ai.actions) {
            actions.push({ label: action.label, icon: MENU_ICONS.spark, section: MORE, run: (e) => void e.commands.runProseAction(action.id) })
        }
    }

    // What applies to this selection: a folding row keeps the children
    // that do, and goes when none does.
    const available = (list: SelectionAction[]): SelectionAction[] =>
        list
            .map((a) => (a.children ? { ...a, children: available(a.children) } : a))
            .filter((a) => (a.children ? a.children.length > 0 : !a.isAvailable || a.isAvailable(editor)))
    return available(actions)
}

class SelectionMenuView {
    private editor: Editor
    private view: EditorView
    private wrapper: HTMLElement
    private btn: HTMLButtonElement
    private popup: Popover | null = null
    private activeMenu: ContextMenu | null = null
    private isOpen = false
    // Whether the button itself currently holds focus. Tracked explicitly
    // (rather than read from `document.activeElement` during a focus event)
    // because the `focusout` that fires on the editor when Tab moves focus
    // to the button races with `activeElement` updating — reading it there
    // intermittently saw `body` and hid the button right as it gained focus.
    private buttonFocused = false
    private onFocusChange: () => void

    constructor(view: EditorView, editor: Editor) {
        this.view = view
        this.editor = editor

        this.wrapper = (view.dom.parentElement as HTMLElement) ?? view.dom
        this.ensureWrapperPositioned()

        this.btn = button('ezco-mde-selection-menu-btn')
        this.btn.style.position = 'absolute'
        this.btn.style.opacity = '0'
        this.btn.style.pointerEvents = 'none'
        this.btn.tabIndex = -1
        this.btn.contentEditable = 'false'
        this.btn.setAttribute('aria-label', 'Selection actions')
        this.btn.setAttribute('aria-haspopup', 'menu')
        this.btn.innerHTML = SELECTION_MENU_ICON

        pressable(this.btn, (_, e) => {
            e.preventDefault()
            this.toggleMenu()
        })
        this.btn.addEventListener('focus', () => {
            this.buttonFocused = true
            this.reposition()
        })
        this.btn.addEventListener('blur', () => {
            this.buttonFocused = false
            this.reposition()
        })

        this.wrapper.appendChild(this.btn)

        // Keep the button visible while focus is on it / the menu, and
        // hide it when focus leaves the editor entirely.
        this.onFocusChange = () => this.reposition()
        view.dom.addEventListener('focusout', this.onFocusChange)
        view.dom.addEventListener('focusin', this.onFocusChange)
    }

    update() {
        // A transaction may have moved/cleared the selection; if the menu
        // is open and the selection changed underneath it, close it.
        if (this.isOpen && this.editor.state.selection.empty) {
            this.closeMenu()
        }
        this.reposition()
    }

    destroy() {
        const popup = this.popup
        this.closeMenu()
        popup?.destroy()
        this.btn.remove()
        this.view.dom.removeEventListener('focusout', this.onFocusChange)
        this.view.dom.removeEventListener('focusin', this.onFocusChange)
        // Intentionally do NOT reset the wrapper's position here. The
        // wrapper is shared with other overlays (block actions), and a
        // leftover `position: relative` is harmless — whereas resetting it
        // can yank the positioning context out from under a sibling
        // overlay that's still live (this happens under React StrictMode's
        // double-mount, where one editor's teardown runs after another's
        // setup).
    }

    /** Ensure the wrapper establishes a positioning context for the
     *  absolutely-positioned button. Re-asserted on each show so the
     *  button stays correctly anchored even if another overlay's teardown
     *  reset the wrapper back to `static`. */
    private ensureWrapperPositioned() {
        if (getComputedStyle(this.wrapper).position === 'static') {
            this.wrapper.style.position = 'relative'
        }
    }

    /** True when the current selection is a non-empty text selection in
     *  prose that supports the contextual actions (i.e. not an atom/node
     *  selection, not inside a code surface). */
    private shouldShow(): boolean {
        const { selection } = this.view.state
        if (selection.empty) return false
        // A comment being written on the selection: its composer stands
        // where the button would, and takes the button's place.
        if ((this.editor.storage as Record<string, any>).comments?.draft?.()) return false
        // Select-all (Cmd/Ctrl-A) yields an `AllSelection`, NOT a
        // `TextSelection` — which is why select-all never used to surface this
        // menu. It spans the whole document, so the per-textblock checks below
        // don't apply (its `$from` resolves to the doc root, not a textblock);
        // show it (anchored at the doc end) whenever focus is in the editor.
        if (selection instanceof AllSelection) return this.hasFocusInside()
        // Otherwise only ordinary range selections in prose. NodeSelections
        // (atoms/images) get no prose actions.
        if (!(selection instanceof TextSelection)) return false
        const { $from } = selection
        const parent = $from.parent
        // Code blocks edit through their own nested editor; offer no
        // prose actions there.
        if (parent.type.spec.code) return false
        if (!parent.isTextblock) return false
        // Keep the affordance while focus is in the editor, or while the
        // user is interacting with the button / its menu.
        return this.hasFocusInside()
    }

    private hasFocusInside(): boolean {
        if (this.view.hasFocus()) return true
        if (this.isOpen) return true
        if (this.buttonFocused) return true
        const active = document.activeElement
        if (!active) return false
        return this.btn.contains(active) || !!this.activeMenu?.dom.contains(active)
    }

    /** Move focus from the editor onto the selection-menu button. Returns
     *  false when the button isn't currently shown. */
    focusButton(): boolean {
        if (!this.shouldShow()) return false
        this.reposition()
        if (this.btn.style.opacity === '0') return false
        this.btn.focus()
        return true
    }

    private reposition() {
        if (!this.shouldShow()) {
            this.btn.style.opacity = '0'
            this.btn.style.pointerEvents = 'none'
            this.btn.tabIndex = -1
            return
        }

        // Anchor at the end of the selection. For a select-all (`AllSelection`)
        // the raw `to` is the document's very end, whose coords `coordsAtPos`
        // can resolve to the editor's bottom-right corner; anchor at the end of
        // the last actual text instead so the affordance sits with the content.
        const { selection } = this.view.state
        let anchorPos = selection.to
        let side = 1
        if (selection instanceof AllSelection) {
            let lastTextEnd = -1
            this.view.state.doc.descendants((node, pos) => {
                if (node.isText) lastTextEnd = pos + node.nodeSize
                return true
            })
            if (lastTextEnd >= 0) {
                anchorPos = lastTextEnd
                side = -1 // measure the end of the last char, not the next slot
            }
        }
        let coords
        try {
            coords = this.view.coordsAtPos(anchorPos, side)
        } catch {
            this.btn.style.opacity = '0'
            return
        }

        this.ensureWrapperPositioned()
        const wrapperRect = this.wrapper.getBoundingClientRect()
        // Anchor the button just *below* the end of the selection (the next
        // row), aligned to the selection's end x — rather than floating to
        // the right of the last character. This keeps the affordance out of
        // the line of text and reads as "actions for what's above".
        const left = coords.right - wrapperRect.left + this.wrapper.scrollLeft - 2
        const top = coords.bottom - wrapperRect.top + this.wrapper.scrollTop + 3

        this.btn.style.left = `${left}px`
        this.btn.style.top = `${top}px`
        this.btn.style.opacity = '1'
        this.btn.style.pointerEvents = 'auto'
        this.btn.tabIndex = 0
    }

    /** The menu opened from the keys (⇧F10, the menu key): the button
     *  shown and focused, then its menu, its first item focused. False
     *  when there is no selection to act on. */
    openFromKeys(): boolean {
        if (!this.focusButton()) return false
        this.openMenu()
        return this.isOpen
    }

    private toggleMenu() {
        if (this.isOpen) {
            this.closeMenu({ restoreEditorFocus: true })
        } else {
            this.openMenu()
        }
    }

    private openMenu() {
        if (this.isOpen) return
        const actions = actionsForSelection(this.editor)
        if (actions.length === 0) return
        this.isOpen = true

        // A row: its icon, its label (checked when its mark or block is the
        // selection's), its key at the end; a folding row its nested list.
        const row = (action: SelectionAction): ContextMenuItem => ({
            label: action.label,
            icon: action.icon,
            shortcut: shortcutOf(this.editor, action),
            // Checked at its end, and said to a screen reader.
            ...(action.isCurrent || action.isActive ? { selected: !!(action.isCurrent ?? action.isActive)!(this.editor) } : {}),
            ...(action.description ? { description: action.description } : {}),
            ...(action.children
                ? { submenu: action.children.map(row) }
                : {
                      onSelect: () => {
                          this.closeMenu()
                          action.run?.(this.editor)
                      },
                  }),
        })
        const menu = new ContextMenu({
            className: 'ezco-mde-selection-menu',
            items: sectioned(actions, row),
            onClose: () => this.closeMenu({ restoreEditorFocus: true }),
        })
        this.activeMenu = menu

        this.popup?.destroy()
        // To the *right* of the icon, following the reading flow from where
        // the selection ended; to the left, under or above it only when
        // there is no room on the right.
        this.popup = menuPopover(this.btn, menu, {
            placement: 'right-start',
            flip: ['left-start', 'bottom-start', 'top-start'],
            onHide: () => {
                this.isOpen = false
                this.activeMenu = null
                this.popup = null
                // The menu held focus: the button stays only if the editor
                // has it back (an action's chain, a dismissal) or gets it.
                this.reposition()
            },
        })
    }

    private closeMenu(opts: { restoreEditorFocus?: boolean } = {}) {
        if (!this.isOpen) return
        this.isOpen = false
        if (opts.restoreEditorFocus) {
            // The action runs its own `.focus()` chain; for plain
            // dismissals (Esc / Tab / click-out) return focus to the
            // editor at the still-live selection.
            this.editor.view.focus()
        }
        this.popup?.hide()
    }
}

interface SelectionMenuStorage {
    selectionMenuView: SelectionMenuView | null
}

export const SelectionMenu = Extension.create<unknown, SelectionMenuStorage>({
    name: 'selectionMenu',

    // Run the Tab handler ahead of list-indent and other default keymaps
    // so a non-empty selection sends focus to the menu button.
    priority: 1000,

    addStorage() {
        return { selectionMenuView: null }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        const storage = this.storage
        return [
            new Plugin({
                key: new PluginKey('selectionMenu'),
                view: (view) => {
                    const menuView = new SelectionMenuView(view, editor)
                    storage.selectionMenuView = menuView
                    const origDestroy = menuView.destroy.bind(menuView)
                    menuView.destroy = () => {
                        storage.selectionMenuView = null
                        origDestroy()
                    }
                    return menuView
                },
                props: {
                    handleKeyDown: (_view, event) => {
                        // ⇧F10 or the menu key: the selection's menu, from
                        // the keys alone (host review H1: in a list Tab
                        // indents, so nothing else reached it there).
                        // Nothing else in the note takes these keys.
                        if ((event.key === 'F10' && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) || event.key === 'ContextMenu') {
                            const menuView = storage.selectionMenuView
                            if (menuView?.openFromKeys()) {
                                event.preventDefault()
                                return true
                            }
                            return false
                        }
                        if (event.key !== 'Tab' || event.shiftKey) return false
                        const menuView = storage.selectionMenuView
                        if (!menuView) return false
                        // In a list, Tab's natural job is to indent the selected
                        // item(s) — don't hijack it; let the list keymap handle
                        // it (Shift+Tab already falls through to outdent, and the
                        // menu's Indent/Outdent items cover the pointer path).
                        // Elsewhere Tab has no editing role in prose, so we use
                        // it to move focus to the contextual-actions button.
                        if (listItemTypeAt(editor)) return false
                        if (menuView.focusButton()) {
                            event.preventDefault()
                            return true
                        }
                        return false
                    },
                },
            }),
        ]
    },
})
