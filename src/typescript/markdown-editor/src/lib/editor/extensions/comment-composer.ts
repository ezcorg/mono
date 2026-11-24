// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Where a comment is written: the editor itself, in small. The composer is
 * a Tiptap editor built from the extensions its host gives it (the note's
 * own `markdownSetup` without the chrome around the note, so code blocks
 * open and reference the same files, `[[links]]` resolve the same way,
 * `:emoji:` and slash commands work; `minimalSetup` when a host gives
 * none), with the note's content styles, so what is typed is Markdown
 * authored as in the note and what is posted is the Markdown the editor
 * would write. What is typed is reported as it changes, so a host can
 * keep it as a draft.
 *
 * The composer is two pieces its host places: the `field` (the small
 * editor) and `post`, its one action, an icon button (mission 10, item 2:
 * the maintainer asked for Cancel to go and for the text button to become
 * "a simple icon button" with no coloured border). The button is a disc
 * of one size in every state: faint and disabled while there is nothing
 * to post, the ink once there is (the text's colour as its fill, never
 * the accent: beside the writer's tinted disc a second blue one read as
 * its twin). It stands over the field's bottom right corner, and the
 * text's last line keeps clear of it (styles.ts), so the text has the
 * field's whole width on every other line.
 *
 * The ways out, now that no button cancels:
 *
 * - ⌘/Ctrl+Enter, or the button: post.
 * - Escape: `onCancel` (put away; the host decides what is kept).
 * - Backspace or Delete in an *empty* field (one empty paragraph and
 *   nothing else: an empty bullet, task item or heading is edited as in
 *   the note): `onDiscard`, when the host gives one (the draft given up
 *   for good). With text in the field they edit, as ever; a composer without `onDiscard` (an edit of a posted
 *   comment) never takes them. A press of its own only: a held key's
 *   repeats never give a draft up.
 * - Tab goes from the field to the button and back (`cycle`: and round,
 *   for a composer that floats on its own, so the focus never falls to
 *   the page).
 */
import { Editor, Extension, type AnyExtension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { fallbackExtensions } from './comment-render'
import { COMPOSER_CHECK_ICON, COMPOSER_SEND_ICON } from '../ui/icons'

export interface ComposerOptions {
    /** The note's editor: the composer resolves and follows wikilinks as it does. */
    editor: Editor
    /** The extensions to build the composer from (see the module comment). */
    extensions?: AnyExtension[]
    placeholder: string
    /** What the button does, as its name (`aria-label`): "Comment",
     *  "Reply", "Save". It shows no text. */
    submitLabel: string
    /** The button's glyph: an arrow for what is sent (the default), a
     *  check for a change kept (an edit's Save). */
    submitIcon?: 'send' | 'check'
    /** Text to start with (a kept draft, a message being edited). */
    initial?: string
    onSubmit: (markdown: string) => void
    /** Escape. */
    onCancel: () => void
    /** Backspace or Delete in the empty field: the draft is given up.
     *  Without it the keys only ever edit. */
    onDiscard?: () => void
    /** Whether Tab stays between the field and the button, round and
     *  round (a composer floating on its own: the element after it in the
     *  page is nothing a writer means to reach). Otherwise Tab moves on as
     *  the page orders it. */
    cycle?: boolean
    /** What is typed, as it changes. */
    onChange?: (markdown: string) => void
}

/** A hint in an empty composer, as the styles show it. */
const placeholderPlugin = (text: string) =>
    new Plugin({
        key: new PluginKey('composerPlaceholder'),
        props: {
            decorations(state) {
                const { doc } = state
                const first = doc.firstChild
                if (doc.childCount !== 1 || !first || first.type.name !== 'paragraph' || first.content.size) return DecorationSet.empty
                return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: 'is-empty', 'data-placeholder': text })])
            },
        },
    })

export class Composer {
    /** The small editor. */
    readonly field: HTMLElement
    /** The one action: an icon button named `submitLabel`. */
    readonly post: HTMLButtonElement
    readonly editor: Editor

    constructor(private readonly options: ComposerOptions) {
        this.field = document.createElement('div')
        this.field.className = 'ezco-mde-comment-input'

        const submit = () => this.submit()
        // The one action. An icon alone: its name is for a screen reader
        // (`aria-label`), its title says the name and the key for a pointer
        // that rests on it.
        const post = document.createElement('button')
        post.type = 'button'
        post.className = 'ezco-mde-comment-send'
        post.innerHTML = options.submitIcon === 'check' ? COMPOSER_CHECK_ICON : COMPOSER_SEND_ICON
        post.setAttribute('aria-label', options.submitLabel)
        post.title = `${options.submitLabel} (⌘/Ctrl+Enter)`
        post.addEventListener('click', submit)
        this.post = post
        this.arm(options.initial ?? '')

        // Backspace or Delete with nothing in the field gives the draft
        // up. Only then: the key that deletes the last character leaves an
        // empty field open (a second press closes it), and a field holding
        // anything at all (a space, an empty list item) is edited as ever.
        //
        // Never on a key that is held (host review m118, 1): the press
        // that deletes the last character repeats into the empty field,
        // and a repeat that gave the draft up handed the focus, and the
        // repeats after it, to whatever the host focuses next: the note,
        // with the commented words selected, which the next repeat
        // deleted. A repeat in the empty field does nothing at all.
        let held = false
        this.field.addEventListener('keydown', (event) => {
            held = event.repeat
        }, true)
        //
        // "Nothing in the field" is one empty paragraph, exactly (host
        // review m118, 2). Tiptap's `isEmpty` looks into the blocks, so an
        // empty bullet, task item or heading, or two blank lines, counted
        // as empty too, and the Backspace meant to take a "- " back gave
        // the whole draft up.
        const blank = (editor: Editor) => {
            const { doc } = editor.state
            const only = doc.firstChild
            return doc.childCount === 1 && !!only && only.type.name === 'paragraph' && only.content.size === 0
        }
        //
        // Blank lines alone are not nothing, but they are what taking a
        // marker back leaves (the bullet's line and the line the editor
        // keeps after a list), with the caret at the very start, where
        // Backspace has nothing to take: there the key clears the lines
        // away, so the field is empty again and the next press gives the
        // draft up. Without this the stricter "empty" left a field of two
        // blank lines that no Backspace could leave. (Delete likewise,
        // from the very end.)
        const discard = (key: 'Backspace' | 'Delete') => ({ editor }: { editor: Editor }) => {
            if (!options.onDiscard) return false
            if (blank(editor)) {
                if (!held) options.onDiscard()
                return true
            }
            const { doc, selection } = editor.state
            let lines = true
            doc.forEach((block) => {
                if (block.type.name !== 'paragraph' || block.content.size) lines = false
            })
            const atEdge = selection.empty && (key === 'Backspace' ? selection.from <= 1 : selection.to >= doc.content.size - 1)
            if (!lines || !atEdge) return false
            editor.commands.clearContent(true)
            return true
        }
        const keys = Extension.create({
            name: 'composerKeys',
            addKeyboardShortcuts() {
                return {
                    // Both, as the button says (⌘/Ctrl+Enter): `Mod` is ⌘ on a
                    // Mac, and Ctrl+Enter is what the other hand reaches for.
                    'Mod-Enter': () => (submit(), true),
                    'Ctrl-Enter': () => (submit(), true),
                    Escape: () => (options.onCancel(), true),
                    Backspace: discard('Backspace'),
                    Delete: discard('Delete'),
                }
            },
            addProseMirrorPlugins() {
                return [placeholderPlugin(options.placeholder)]
            },
        })
        const base = options.extensions ?? fallbackExtensions(options.editor)
        this.editor = new Editor({
            element: this.field,
            // The keys last: an open menu (emoji, slash) takes Enter and Escape first.
            extensions: [...base, keys],
            content: options.initial ?? '',
            // The note's content styles apply (`ezco-mde-body`); the composer's
            // own rules size it down.
            editorProps: { attributes: { 'aria-label': 'Comment', class: 'ezco-mde-body ezco-mde-comment-text' } },
            onUpdate: () => {
                const markdown = this.value()
                this.arm(markdown)
                options.onChange?.(markdown)
            },
        })
        // A link followed in the composer opens in the note's editor.
        ;(this.editor.storage as any).hostEditor = options.editor

        // Tab between the two pieces. From the field to the button and
        // back is the browser's own (the button follows the field in the
        // page, in every host here). A composer that cycles also takes the
        // turns that would leave it: on from the button comes round to the
        // field, back from the field to the button, and with the button
        // disabled (nothing typed) Tab stays where it is. A Tab the small
        // editor used itself (a list item indented) is left alone.
        const tab = (e: KeyboardEvent) => {
            if (!options.cycle || e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
            const onPost = e.target === post
            if (onPost === e.shiftKey && !post.disabled) return
            e.preventDefault()
            if (onPost) this.editor.commands.focus()
            else if (!post.disabled) post.focus()
        }
        // Escape with the focus on the button is Escape in the field: the
        // small editor's keys do not hear it there, and the card's must not
        // (below).
        post.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            options.onCancel()
        })
        // The composer's keys and clicks are its own: not the card's (which
        // would close on Escape or change what is looked at), nor the note's.
        for (const piece of [this.field, post]) {
            piece.addEventListener('keydown', tab)
            for (const type of ['mousedown', 'click', 'keydown'] as const) piece.addEventListener(type, (e) => e.stopPropagation())
        }
    }

    /** The button armed while there is something to post, disabled (and
     *  quiet, by its styles) while there is not. */
    private arm(markdown: string) {
        this.post.disabled = !markdown.trim()
    }

    private submit() {
        const markdown = this.value().trim()
        if (markdown) this.options.onSubmit(markdown)
    }

    value(): string {
        return (this.editor.storage as any).markdown.getMarkdown() as string
    }

    set(markdown: string) {
        this.editor.commands.setContent(markdown)
    }

    focus() {
        requestAnimationFrame(() => {
            if (!this.editor.isDestroyed) this.editor.commands.focus('end')
        })
    }

    destroy() {
        this.editor.destroy()
        this.field.remove()
        this.post.remove()
    }
}
