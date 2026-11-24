// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Editor } from '@tiptap/core'
import { keysPlugin, type KeyPath } from '../keys'

/**
 * The marks' keys as settings: bold, italic, strikethrough and inline code
 * (`keys.bold`, `keys.italic`, `keys.strike`, `keys.code`; ⌘B, ⌘I, ⇧⌘S and
 * ⌘E by default, as before).
 *
 * They were Tiptap's own, fixed in each mark's keymap. The selection menu
 * shows the key beside each of these marks (mission 10, item 6b), and a
 * key shown must be the key in effect: so the keys are read from the
 * settings at each press (`keysPlugin`), as the palette's and the
 * comment's are, and the menu reads the same setting (`keyFor`).
 *
 * Tiptap's own bindings stay in the marks' keymaps (StarterKit gives no
 * way to turn a mark's shortcuts off without replacing the mark). With a
 * key at its default they are never reached: this plugin comes first and
 * does the same. With a key moved, the default is taken here and does
 * nothing (`builtIn`), so the old key does not go on working beside the
 * new one, and the browser's own bold or italic of an editable does not
 * answer it either.
 *
 * A link's key is here too (`keys.link`, ⌘K: mission 10's fix round), a
 * key of the editor's own: nothing bound it before, so it retires none.
 *
 * TODO: the headings', the quote's and the lists' keys are still fixed
 * (`FIXED_KEYS` in keys.ts).
 */
const MARKS: [KeyPath, string, readonly string[]][] = [
    // Tiptap binds the capital too (Caps Lock held with ⌘B).
    ['keys.bold', 'bold', ['Mod-b', 'Mod-B']],
    ['keys.italic', 'italic', ['Mod-i', 'Mod-I']],
    ['keys.strike', 'strike', ['Mod-Shift-s']],
    ['keys.code', 'code', ['Mod-e']],
]

/**
 * A link for the selection, as the selection menu's Link row and
 * `keys.link` do it: a selection that is all link has the link taken off
 * it (and off it alone); otherwise the inline link field opens (LinkMenu)
 * for the selection, or for the link the caret is in. False where there is
 * nothing to link (a caret in plain text) or no link field: the key is
 * then left to whatever else wants it.
 */
export function linkSelection(editor: Editor): boolean {
    if (!editor.schema.marks.link) return false
    const { empty } = editor.state.selection
    if (!empty && editor.isActive('link')) return editor.chain().focus().unsetMark('link').run()
    if (empty && !editor.isActive('link')) return false
    const field = (editor.storage as unknown as Record<string, { view?: { startEdit?: () => void } } | undefined>).linkMenu?.view
    if (!field?.startEdit) return false
    editor.chain().focus().run()
    field.startEdit()
    return true
}

export const MarkKeys = Extension.create({
    name: 'markKeys',

    // Ahead of the marks' own keymaps (Tiptap's default priority, 100).
    priority: 200,

    addProseMirrorPlugins() {
        const editor = this.editor
        const bindings: Partial<Record<KeyPath, () => boolean>> = {}
        const builtIn: Partial<Record<KeyPath, readonly string[]>> = {}
        for (const [path, mark, own] of MARKS) {
            // A schema without the mark (a host's own set of extensions)
            // binds nothing for it.
            if (!editor.schema.marks[mark]) continue
            bindings[path] = () => editor.commands.toggleMark(mark)
            builtIn[path] = own
        }
        bindings['keys.link'] = () => linkSelection(editor)
        return [keysPlugin(editor, 'markKeys', bindings, builtIn)]
    },
})
