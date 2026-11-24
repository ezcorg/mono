// SPDX-License-Identifier: AGPL-3.0-only
import { Extension } from '@tiptap/core'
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
 * TODO: a link has no key (the selection menu's Link shows none), and the
 * headings', the quote's and the lists' keys are still fixed (`FIXED_KEYS`
 * in keys.ts).
 */
const MARKS: [KeyPath, string, readonly string[]][] = [
    // Tiptap binds the capital too (Caps Lock held with ⌘B).
    ['keys.bold', 'bold', ['Mod-b', 'Mod-B']],
    ['keys.italic', 'italic', ['Mod-i', 'Mod-I']],
    ['keys.strike', 'strike', ['Mod-Shift-s']],
    ['keys.code', 'code', ['Mod-e']],
]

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
        return [keysPlugin(editor, 'markKeys', bindings, builtIn)]
    },
})
