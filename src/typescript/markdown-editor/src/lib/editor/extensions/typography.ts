// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Typing replacements: `--` becomes an em dash and `...` an ellipsis as
 * they are typed in prose, each a setting (`typography.emDash`,
 * `typography.ellipsis`), and an undo of a replacement sticks.
 *
 * Before this the editor replaced nothing itself (no Tiptap Typography,
 * no markdown-it typographer): the replacements a reader saw were the
 * platform's (macOS's "smart dashes" in a WebKit view: eznote, Safari),
 * which fire at the next key, come back after an undo the moment one types
 * on, and reach inline code. Now the editor does them, and asks the
 * platform not to:
 *
 * - **Ours.** Input rules, so never in code (Tiptap's input rules skip a
 *   `code` node and the `code` mark: inline code, fences, the front
 *   matter are never touched) and never a divider's or the front matter's
 *   `---` (the dash fires on the key *after* `--`, and only after a
 *   character that is not a hyphen: `---` on a line of its own never
 *   matches). The ellipsis fires on the third dot (not a fourth). A code
 *   span still being typed (after an unclosed backtick on the line) counts
 *   as code.
 * - **An undo sticks.** Ctrl/⌘+Z (or Backspace) right after a
 *   replacement gives back what was typed (Tiptap's `undoInputRule`, which
 *   history's undo is not: that took the key that fired the rule away
 *   too, and the next key fired it again), and the restored characters
 *   are *kept*: a range this plugin maps through every edit, where no rule
 *   fires again (`Wait--` undone, then `-` typed, stays `Wait---`).
 * - **Off by default** (the lead's decision: no replacement was there
 *   before in Chromium or Firefox, and `--` stands for itself in `a --> b`,
 *   `<!-- x`, `use --verbose`, a table's `|:--|`).
 * - **The platform's.** A platform substitution of the same characters
 *   (`beforeinput` replacing `--` with `—`, or `...` with `…`) is always
 *   refused, the settings on or off, and inline code carries
 *   `spellcheck="false" autocorrect="off"` (index.ts's code mark), which
 *   WebKit's substitutions honour. Not verifiable on this Linux VM (no
 *   WebKit with smart dashes): TODO check on macOS in eznote.
 */
import { Extension, InputRule, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { settingsOf } from '../settings'

const EM_DASH = '—'
const ELLIPSIS = '…'

/** A replacement just made: where it stands and what was typed. */
interface Replaced {
    from: number
    to: number
    typed: string
}

interface TypographyState {
    /** The replacement the last transaction made, until anything else happens. */
    last: Replaced | null
    /** Ranges given back by an undo, where no rule fires again. */
    kept: Array<{ from: number; to: number }>
}

export const typographyKey = new PluginKey<TypographyState>('typography')

/** Whether `path` is on for this editor (the defaults before settings arrive). */
const enabled = (editor: Editor, path: 'typography.emDash' | 'typography.ellipsis') =>
    settingsOf(editor)?.get(path) ?? false

/** Whether `[from, to)` touches a kept range. */
function isKept(state: EditorState, from: number, to: number): boolean {
    return (typographyKey.getState(state)?.kept ?? []).some((k) => k.from < to && k.to > from)
}

/** A rule replacing `find`'s first group (the characters before the key)
 *  with `by`, the typed key after it kept as typed. */
function replacement(editor: Editor, path: 'typography.emDash' | 'typography.ellipsis', find: RegExp, by: string) {
    return new InputRule({
        find,
        handler: ({ state, range, match }) => {
            if (!enabled(editor, path)) return null
            // `match[1]` is what is replaced, `match[2]` the key after it (empty
            // for the ellipsis, which fires on its own third dot). The match
            // may start with a character it only looks at (`match[0]` longer).
            const lead = match[0].length - match[1].length - (match[2]?.length ?? 0)
            const from = range.from + lead
            const replacedTo = from + match[1].length
            if (isKept(state, from, replacedTo)) return null
            // Inside a code span still being typed (an odd number of
            // backticks before it on the line, not yet a code mark): code.
            const $from = state.doc.resolve(from)
            const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
            if ((before.match(/`/g)?.length ?? 0) % 2 === 1) return null
            // The key just typed is not in the document yet: the end of the
            // match past what the document holds.
            const key = match[0].slice(range.to - range.from)
            const typed = state.doc.textBetween(from, range.to) + key
            const after = match[2] ?? ''
            const marks = state.doc.resolve(from).marks()
            const tr = state.tr
            tr.replaceWith(from, range.to, state.schema.text(by + after, marks))
            tr.setMeta(typographyKey, { from, to: from + by.length + after.length, typed } satisfies Replaced)
        },
    })
}

/** Gives the last replacement back as typed, kept from the rules after. */
function undoReplacement(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
    const last = typographyKey.getState(state)?.last
    if (!last) return false
    if (dispatch) {
        const marks = state.doc.resolve(last.from).marks()
        const tr = state.tr.replaceWith(last.from, last.to, state.schema.text(last.typed, marks))
        tr.setMeta(typographyKey, { keep: { from: last.from, to: last.from + last.typed.length } })
        dispatch(tr.scrollIntoView())
    }
    return true
}

export const Typography = Extension.create({
    name: 'typography',

    addInputRules() {
        const editor = this.editor
        return [
            // `--` after a character that is not a hyphen, fired by the key
            // after it when that is not a hyphen either (so `---` stays).
            // Not part of an arrow or an HTML comment (`-->`, `<!--`,
            // `<--`).
            replacement(editor, 'typography.emDash', /[^-!<](--)([^->])$/, EM_DASH),
            // `...` not after a dot, fired by the third dot.
            replacement(editor, 'typography.ellipsis', /(?:^|[^.])(\.\.\.)()$/, ELLIPSIS),
        ]
    },

    // Ahead of the core keymap (Backspace's own `undoInputRule`) and
    // history's Mod-z.
    priority: 1000,

    addKeyboardShortcuts() {
        const undo = () => undoReplacement(this.editor.state, (tr) => this.editor.view.dispatch(tr))
        return { 'Mod-z': undo, Backspace: undo }
    },

    addProseMirrorPlugins() {
        return [
            new Plugin<TypographyState>({
                key: typographyKey,
                state: {
                    init: () => ({ last: null, kept: [] }),
                    apply(tr, prev) {
                        const meta = tr.getMeta(typographyKey) as (Replaced | { keep: { from: number; to: number } }) | undefined
                        // Kept ranges follow the text; one deleted goes.
                        let kept = tr.docChanged
                            ? prev.kept.map((k) => ({ from: tr.mapping.map(k.from, 1), to: tr.mapping.map(k.to, -1) })).filter((k) => k.to > k.from)
                            : prev.kept
                        if (meta && 'keep' in meta) kept = [...kept, meta.keep]
                        const last = meta && 'typed' in meta ? meta : tr.docChanged || tr.selectionSet ? null : prev.last
                        return { last, kept }
                    },
                },
                props: {
                    // The platform's own substitution of the same characters is
                    // always refused (see the head of the file): with ours off
                    // nothing is replaced, with ours on ours does it, with its
                    // sticky undo, and never in code. An Edit menu's Undo
                    // (`historyUndo`) right after one of ours is ours too.
                    handleDOMEvents: {
                        beforeinput(view, event) {
                            const input = event as InputEvent
                            if (input.inputType === 'historyUndo') {
                                if (!undoReplacement(view.state, (tr) => view.dispatch(tr))) return false
                                event.preventDefault()
                                return true
                            }
                            if (input.inputType !== 'insertReplacementText' && input.inputType !== 'insertText') return false
                            const data = input.data ?? input.dataTransfer?.getData('text/plain') ?? ''
                            const range = input.getTargetRanges?.()[0]
                            if (!range || range.collapsed) return false
                            const off = data.includes(EM_DASH) || data.includes(ELLIPSIS)
                            // Only a substitution: what it replaces is the
                            // characters it stands for.
                            const replaced = range.startContainer === range.endContainer ? (range.startContainer.textContent ?? '').slice(range.startOffset, range.endOffset) : ''
                            if (off && /^(--|\.\.\.)$/.test(replaced)) {
                                event.preventDefault()
                                return true
                            }
                            void view
                            return false
                        },
                    },
                },
            }),
        ]
    },
})
