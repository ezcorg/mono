// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import type { Rights, ShareScope } from '@joinezco/vault'
import { popover, type Popover } from '../ui/popover'
import { shareOf } from './share'
import { persistenceOf } from '../extensions/filesystem'
import { liveByDefault } from './live'

// ==============================================================================
// The share dialog: what to share, who may do what, Enter for the link
// ==============================================================================
//
// Keyboard first, in the chrome's language (the context menu's surface, its
// 13px rows, a check on the chosen one): two groups of choices, ↑/↓ choose
// within a group, Tab and ⇧Tab go from one group to the other, Enter makes
// the share and shows its link selected for copying, Escape closes. It
// stands over the top of the note, as the palette that opened it did.

const SCOPES: { value: ShareScope; label: string }[] = [
    { value: 'note', label: 'This note' },
    { value: 'linked', label: 'With the notes it links to' },
    { value: 'all', label: 'The whole vault' },
]
const RIGHTS_CHOICES: { value: Rights; label: string }[] = [
    { value: 'read', label: 'Can read' },
    { value: 'comment', label: 'Can comment and suggest' },
    { value: 'edit', label: 'Can edit' },
]

let open: Popover | null = null

/** The rect a dialog stands under: the top of the note's visible part. */
function topOfNote(editor: Editor): () => DOMRect {
    return () => {
        const rect = editor.view.dom.getBoundingClientRect()
        const top = Math.max(rect.top, 0) + 8
        return new DOMRect(rect.left + rect.width / 2, top, 0, 0)
    }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

function show(editor: Editor, dom: HTMLElement, focus: () => void): Popover {
    open?.destroy()
    const made = popover(editor.view.dom, dom, {
        placement: 'bottom',
        rect: topOfNote(editor),
        maxWidth: 'none',
        offset: [0, 0],
        onPressOutside: () => close(editor, false),
    })
    open = made
    made.show()
    requestAnimationFrame(focus)
    return made
}

function close(editor: Editor, refocus = true): void {
    open?.destroy()
    open = null
    if (refocus) editor.commands.focus()
}

/** A group of choices as radios: ↑/↓ choose, the chosen one checked. */
function radios<T extends string>(label: string, choices: { value: T; label: string }[], initial: T, onChange: (value: T) => void) {
    const group = el('div', 'ezco-mde-share-group')
    group.setAttribute('role', 'radiogroup')
    group.setAttribute('aria-label', label)
    group.append(el('div', 'ezco-mde-share-heading', label))
    let value = initial
    const buttons = choices.map((choice) => {
        const button = el('button', 'ezco-mde-context-menu-item')
        button.type = 'button'
        button.setAttribute('role', 'radio')
        button.dataset.value = choice.value
        button.append(choice.label, el('span', 'ezco-mde-context-menu-check', '✓'))
        button.addEventListener('click', () => choose(choice.value, true))
        group.append(button)
        return button
    })
    const choose = (next: T, focus: boolean) => {
        value = next
        for (const button of buttons) {
            const on = button.dataset.value === value
            button.setAttribute('aria-checked', String(on))
            button.tabIndex = on ? 0 : -1
            if (on && focus) button.focus()
        }
        onChange(value)
    }
    choose(initial, false)
    group.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const at = choices.findIndex((choice) => choice.value === value)
        const next = (at + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length
        choose(choices[next].value, true)
    })
    return { group, focus: () => buttons.find((button) => button.dataset.value === value)?.focus() }
}

/** "Share this note…": the dialog, then the link. */
export function openShareDialog(editor: Editor): void {
    const share = shareOf(editor)
    if (!share?.options) return
    let scope: ShareScope = 'note'
    // The least a link lets its holder do, unless chosen otherwise.
    let rights: Rights = 'read'
    const dom = el('div', 'ezco-mde-context-menu ezco-mde-share-dialog')
    dom.setAttribute('role', 'dialog')
    dom.setAttribute('aria-label', 'Share this note')
    dom.append(el('div', 'ezco-mde-share-title', 'Share this note'))
    const what = radios('What', SCOPES, scope, (value) => (scope = value))
    const who = radios('Who may', RIGHTS_CHOICES, rights, (value) => (rights = value))
    const foot = el('div', 'ezco-mde-share-hint', 'Enter makes the link · Esc closes')
    dom.append(what.group, who.group, foot)
    const groups = [what, who]
    let made = false

    dom.addEventListener('keydown', async (event) => {
        if (event.key === 'Escape') {
            event.preventDefault()
            close(editor)
            return
        }
        if (event.key === 'Tab' && !made) {
            event.preventDefault()
            const at = groups.findIndex((g) => g.group.contains(document.activeElement))
            groups[(at + (event.shiftKey ? groups.length - 1 : 1) + groups.length) % groups.length].focus()
            return
        }
        if (event.key === 'Enter' && !made) {
            event.preventDefault()
            made = true
            foot.textContent = 'Making the share…'
            // A note shared already (this scope) is one share: the link is
            // a link of it, and the dialog says so.
            const entry = persistenceOf(editor)?.options.filepath
            const again = !!entry && !!share.noteShare?.(entry, scope)
            try {
                const link = await share.make({ scope, rights })
                what.group.remove()
                who.group.remove()
                const field = el('input', 'ezco-mde-share-link')
                field.readOnly = true
                field.value = link
                field.setAttribute('aria-label', 'The share link')
                foot.textContent = again ? 'Shared already: a link of the same share (⌘C) · Esc closes' : 'Copy the link (⌘C) · Esc closes'
                dom.insertBefore(field, foot)
                open?.update()
                field.focus()
                field.select()
                void liveByDefault(editor)
            } catch (error) {
                made = false
                foot.textContent = `Not shared: ${String((error as Error)?.message ?? error)}`
            }
        }
    })
    show(editor, dom, () => what.focus())
}

/** "Open share link…": a field for the link, Enter joins. */
export function openShareLinkDialog(editor: Editor): void {
    const share = shareOf(editor)
    if (!share?.options) return
    const dom = el('div', 'ezco-mde-context-menu ezco-mde-share-dialog')
    dom.setAttribute('role', 'dialog')
    dom.setAttribute('aria-label', 'Open a share link')
    dom.append(el('div', 'ezco-mde-share-title', 'Open a share link'))
    const field = el('input', 'ezco-mde-share-link')
    field.placeholder = 'https://notes.joinez.co/#v=1&share=…'
    field.setAttribute('aria-label', 'The share link')
    const foot = el('div', 'ezco-mde-share-hint', 'Enter opens it · Esc closes')
    dom.append(field, foot)
    dom.addEventListener('keydown', async (event) => {
        if (event.key === 'Escape') {
            event.preventDefault()
            close(editor)
        } else if (event.key === 'Enter') {
            event.preventDefault()
            foot.textContent = 'Joining…'
            try {
                await share.open(field.value.trim())
                close(editor)
                void liveByDefault(editor)
            } catch (error) {
                foot.textContent = `Not opened: ${String((error as Error)?.message ?? error)}`
            }
        }
    })
    show(editor, dom, () => field.focus())
}

/** The dialog open now, if any (tests). */
export const shareDialog = () => (open ? (open.dom.querySelector('.ezco-mde-share-dialog') as HTMLElement | null) : null)
