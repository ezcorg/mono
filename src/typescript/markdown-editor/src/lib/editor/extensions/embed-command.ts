// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `/embed`: putting a player (or a page's card) into the note from a link
 * or a platform's "Embed" code.
 *
 * The slash command opens a small prompt under the caret ("Paste a link or
 * embed code…"), the link popover's input and Apply glyph. Enter decides:
 *
 *     a provider's URL               → `![](url)`, drawn as its player card
 *     an `<iframe src=…>` snippet    → the same, its `src` mapped back to the
 *                                      provider's URL (`embedSnippet`)
 *     a snippet no provider knows    → refused: a quiet line in the prompt,
 *                                      never an iframe to an unknown host
 *     any other http(s) URL          → the URL on its own line, a bare link
 *                                      (a host's link preview draws its card)
 *     anything else                  → a line saying what the prompt takes
 *
 * Why a prompt rather than an empty `![]()` in the note: an empty image
 * is awkward to edit (an atom, nothing to type into) and would be written
 * to the file if left; the prompt writes nothing until Enter, and Escape
 * leaves the note as it was. Why `![](url)` for a provider's URL rather
 * than the bare URL (which shows the same card): it is the explicit form,
 * "embed this", that reads elsewhere as an image's link; a pasted bare URL
 * stays the implicit form.
 *
 * A snippet pasted straight into the note gets the same mapping
 * (markdown-paste.ts calls `pasteEmbedSnippet`).
 */
import type { Editor } from '@tiptap/core'
import { button, labelled } from '../ui/dom'
import { CHECK_ICON } from '../ui/icons'
import { caretRect, popover, type Popover } from '../ui/popover'
import { embedSnippet, matchProvider } from './embed-providers'
import { configuredProviders } from './rich-embeds'

// ==============================================================================
// What the prompt's text comes to
// ==============================================================================

/** What a prompt's (or a paste's) text is: a URL to put in the note, as an
 *  embed (`![](url)`) or a link on its own line, or why it is refused. */
export type EmbedInput = { url: string; embed: boolean } | { notice: string }

export function readEmbedInput(editor: Editor, text: string): EmbedInput {
    const value = text.trim()
    const providers = configuredProviders(editor)
    const snippet = embedSnippet(providers, value)
    if (snippet) return 'url' in snippet ? { url: snippet.url, embed: true } : { notice: `No player is known for ${snippet.refused}: nothing embedded.` }
    if (/^<iframe\b/i.test(value)) return { notice: 'This embed code names no address (`src`).' }
    if (!/^https?:\/\/\S+$/i.test(value)) return { notice: 'Paste a link (https://…) or a platform’s embed code.' }
    return { url: value, embed: !!matchProvider(providers, value) }
}

// ==============================================================================
// Putting it into the note
// ==============================================================================

/**
 * Put `url` at `at` on a line of its own: `![](url)` when `embed`, else the
 * URL as a bare link. In an empty paragraph it fills it; in one with text
 * it becomes a paragraph of its own there (the text split around it).
 */
export function insertEmbed(editor: Editor, at: number, url: string, embed: boolean): void {
    const content = embed
        ? [{ type: 'image', attrs: { src: url, alt: '' } }]
        : [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url, form: 'bare' } }] }]
    const $at = editor.state.doc.resolve(Math.min(at, editor.state.doc.content.size))
    const block = { type: 'paragraph', content }
    const chain = editor.chain().focus()
    if ($at.parent.type.name === 'paragraph' && $at.parent.content.size === 0) chain.insertContentAt($at.pos, content)
    // A paragraph of its own, in the block the caret's paragraph is in (a
    // list item keeps it: inserted into the text, a block would be put
    // after the whole list): before the text at its start, after it at its
    // end, between its halves in its middle.
    else if ($at.parentOffset === 0) chain.insertContentAt($at.before(), block)
    else if ($at.parentOffset === $at.parent.content.size) chain.insertContentAt($at.after(), block)
    else chain.setTextSelection($at.pos).splitBlock().command(({ tr }) => {
        tr.insert(tr.selection.$from.before(), editor.schema.nodeFromJSON(block))
        return true
    })
    chain.scrollIntoView().run()
}

/** A snippet pasted into the note: put in when known; refused (the prompt
 *  open with the snippet and why) when not. Returns whether `text` was a
 *  snippet at all (the paste is then handled). */
export function pasteEmbedSnippet(editor: Editor, text: string): boolean {
    if (!/^\s*<iframe\b/i.test(text)) return false
    const at = editor.state.selection.from
    const read = readEmbedInput(editor, text)
    if ('url' in read) insertEmbed(editor, at, read.url, read.embed)
    else openEmbedPrompt(editor, at, { value: text.trim(), notice: read.notice })
    return true
}

// ==============================================================================
// The prompt
// ==============================================================================

let open: { popup: Popover; close: () => void } | null = null

/**
 * Open the prompt under the caret at `at`. `value` and `notice` fill it
 * (a refused paste). One prompt at a time; Escape or a press elsewhere
 * closes it with nothing written.
 */
export function openEmbedPrompt(editor: Editor, at: number, options: { value?: string; notice?: string } = {}): void {
    open?.close()
    const view = editor.view
    const form = document.createElement('form')
    form.className = 'ezco-mde-link-popover ezco-mde-embed-prompt'
    form.tabIndex = -1
    const row = document.createElement('div')
    row.className = 'ezco-mde-link-popover-row'
    const field = document.createElement('span')
    field.className = 'ezco-mde-link-popover-field'
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'ezco-mde-link-popover-input'
    input.placeholder = 'Paste a link or embed code…'
    input.setAttribute('aria-label', 'Link or embed code')
    input.value = options.value ?? ''
    field.append(input)
    const apply = labelled(button('ezco-mde-link-popover-apply'), 'Apply')
    apply.type = 'submit'
    apply.innerHTML = CHECK_ICON
    row.append(field, apply)
    // The quiet line: why what was given is not embedded.
    const notice = document.createElement('div')
    notice.className = 'ezco-mde-embed-prompt-notice'
    notice.setAttribute('role', 'status')
    const say = (text: string | undefined) => {
        notice.textContent = text ?? ''
        notice.hidden = !text
        popup.update()
    }
    form.append(row, notice)

    const close = (refocus = true) => {
        if (open?.popup !== popup) return
        open = null
        popup.hide()
        popup.destroy()
        if (refocus && !editor.isDestroyed) view.focus()
    }
    const popup = popover(view.dom, form, {
        rect: () => caretRect(view, Math.min(at, view.state.doc.content.size)),
        placement: 'bottom-start',
        maxWidth: 'none',
        onPressOutside: () => close(false),
    })
    open = { popup, close }

    form.addEventListener('submit', (e) => {
        e.preventDefault()
        const read = readEmbedInput(editor, input.value)
        if ('notice' in read) return say(read.notice)
        close(false)
        insertEmbed(editor, at, read.url, read.embed)
    })
    form.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        close()
    })
    // A press in the prompt keeps the note's selection (the input its caret).
    form.addEventListener('mousedown', (e) => {
        if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault()
    })
    // Typing again clears the notice.
    input.addEventListener('input', () => say(undefined))

    popup.show()
    say(options.notice)
    requestAnimationFrame(() => {
        input.focus()
        input.select()
    })
}
