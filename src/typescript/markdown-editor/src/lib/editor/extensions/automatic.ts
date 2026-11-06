// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Automatic transactions, and the one rule they all keep: **an undone
 * automatic change is not made again by the same next key.**
 *
 * An automatic transaction is one the editor makes on its own in answer
 * to a key: a typing replacement (`--` to an em dash, a straight quote to
 * a curly one), a selection wrapped in quotes, brackets or code, and every
 * input rule (a list from `- `, a heading from `# `, a task, a quote, a
 * divider, bold from `**…**`).
 *
 * The maintainer's pattern (m5): "if the user undoes an automatic
 * transaction, and then their next move is to perform the same action
 * which would trigger automatic behavior, the automatic behavior should
 * not be applied. If they do something in between though, the automatic
 * behavior should apply again." So:
 *
 * 1. **Recorded.** Each automatic transaction says so: ours with
 *    `markAutomatic(tr, rule, input)`, Tiptap's input rules by the meta
 *    their plugin already stores for `undoInputRule` (found by the
 *    plugins' `isInputRules`), so a rule added anywhere goes through here
 *    without a line of its own. The last one is kept with the input that
 *    fired it (the range it was typed over and the text) and its steps,
 *    until anything else changes the note or moves the caret.
 * 2. **Undone.** ⌘/Ctrl+Z (or an Edit menu's Undo, `historyUndo`) right
 *    after it inverts its steps and puts the selection back as it was
 *    before the key: the note as it stood before the key, the key not
 *    typed (history's own undo would take back whatever the history
 *    grouped with it: the word typed before `--`). Not added to the
 *    history, which maps its events past it; a second ⌘Z is history's.
 *    Backspace right after an input rule stays Tiptap's `undoInputRule`
 *    (the characters typed given back as text: nothing left to fire).
 * 3. **Armed, once.** The undo arms the input that fired it: when the very
 *    next input is the same text over the same range, it is inserted as
 *    typed, before any rule or wrap sees it (this plugin's
 *    `handleTextInput` runs first: the extension's priority is the
 *    highest). Any other transaction that changes the note or the
 *    selection disarms it, and the rule fires again as usual.
 *
 * Rules fired by Enter (Tiptap's input rules run on Enter with `\n` as
 * the text: a fence's ```` ```lang ````, `$$`, and any rule ending in `\s`:
 * `# ` a heading, `> ` a quote, `* `, `+ `, `1. ` a list) are recorded and
 * undone the same way. An armed Enter is Enter's own commands without the
 * rules: a list item split (`splitListItem` for list and task items), then
 * the core keymap's (`newlineInCode`, `createParagraphNear`,
 * `liftEmptyBlock`, `splitBlock`), the same order Tiptap's keymaps try
 * them in (the input rules plugin, which comes after this one, never sees
 * the key).
 *
 * Not routed: Tiptap's paste rules and the link's autolink (an
 * `appendTransaction`, not an input), and redo: the undo is outside the
 * history, so ⌘⇧Z after it has nothing of the automatic change to redo. A
 * peer's change arriving between the undo and the key (live mode) is a
 * transaction that changes the note, and disarms it.
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { Step } from '@tiptap/pm/transform'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

/** The key that fired an automatic change: the range it was typed over
 *  (a selection, or the caret: `from === to`) and its text. */
export interface AutomaticInput {
    from: number
    to: number
    text: string
}

interface Applied {
    /** The rule's name (`typography.emDash`, `quote-wrap`, `input-rule`). */
    rule: string
    input: AutomaticInput
    /** Its steps and the documents they applied to, to invert them. */
    steps: readonly Step[]
    docs: readonly PMNode[]
    /** The selection before the key. */
    anchor: number
    head: number
    /** The transaction itself: what other plugins append to it is its. */
    root: Transaction
}

interface AutomaticState {
    /** The last automatic transaction, while nothing else has happened. */
    last: Applied | null
    /** An input an undo armed: the next input, if it is this one, is typed plain. */
    armed: (AutomaticInput & { rule: string }) | null
}

type Meta = { rule: string; input: AutomaticInput } | { undone: AutomaticInput & { rule: string } } | { plain: true }

export const automaticKey = new PluginKey<AutomaticState>('automatic')

/** Mark `tr` as an automatic change fired by `input` (`rule` names it, for
 *  the test surface and the logs). Every automatic transaction of ours
 *  goes through here; Tiptap's input rules are recognised on their own. */
export function markAutomatic(tr: Transaction, rule: string, input: AutomaticInput): Transaction {
    return tr.setMeta(automaticKey, { rule, input } satisfies Meta)
}

/** What the plugin says now (the test surface, the tests). */
export function automaticState(state: EditorState): { last: string | null; armed: string | null } {
    const s = automaticKey.getState(state)
    return { last: s?.last?.rule ?? null, armed: s?.armed?.rule ?? null }
}

/** Tiptap's input rule that `tr` ran, if it ran one: its plugin's meta. */
function inputRuleOf(tr: Transaction, state: EditorState): { transform: Transaction; from: number; to: number; text: string } | null {
    for (const plugin of state.plugins) {
        if (!(plugin.spec as { isInputRules?: boolean }).isInputRules) continue
        const meta = tr.getMeta(plugin) as { transform: Transaction; from: number; to: number; text: string } | undefined
        if (meta?.transform) return meta
    }
    return null
}

/** The last automatic change undone, as the note stood before its key;
 *  the key armed. False when the last transaction was not automatic. */
export function undoAutomatic(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
    const last = automaticKey.getState(state)?.last
    if (!last) return false
    if (dispatch) {
        const tr = state.tr
        for (let i = last.steps.length - 1; i >= 0; i--) tr.step(last.steps[i].invert(last.docs[i]))
        const size = tr.doc.content.size
        const clamp = (n: number) => Math.max(0, Math.min(n, size))
        tr.setSelection(TextSelection.create(tr.doc, clamp(last.anchor), clamp(last.head)))
        tr.setMeta(automaticKey, { undone: { ...last.input, rule: last.rule } } satisfies Meta)
        tr.setMeta('addToHistory', false)
        dispatch(tr.scrollIntoView())
    }
    return true
}

export const Automatic = Extension.create({
    name: 'automatic',

    // First of all: its `handleTextInput` must see an armed key before any
    // rule, wrap or replacement does, and its ⌘Z come before history's.
    priority: 10000,

    addKeyboardShortcuts() {
        return { 'Mod-z': () => undoAutomatic(this.editor.state, (tr) => this.editor.view.dispatch(tr)) }
    },

    addProseMirrorPlugins() {
        const editor = this.editor
        return [
            new Plugin<AutomaticState>({
                key: automaticKey,
                state: {
                    init: () => ({ last: null, armed: null }),
                    apply(tr, prev, oldState, newState) {
                        const meta = tr.getMeta(automaticKey) as Meta | undefined
                        if (meta && 'undone' in meta) return { last: null, armed: meta.undone }
                        if (meta && 'plain' in meta) return { last: null, armed: null }
                        // Ours (which may also be a Tiptap input rule: ours names it).
                        const rule = meta && 'rule' in meta ? meta : null
                        const tiptap = inputRuleOf(tr, newState)
                        if ((rule || tiptap) && tr.docChanged) {
                            const input = rule?.input ?? { from: tiptap!.from, to: tiptap!.to, text: tiptap!.text }
                            return {
                                last: { rule: rule?.rule ?? 'input-rule', input, steps: tr.steps, docs: tr.docs, anchor: oldState.selection.anchor, head: oldState.selection.head, root: tr },
                                armed: null,
                            }
                        }
                        // What another plugin appends to the automatic change (a
                        // heading's anchor, a trailing paragraph) is part of it:
                        // undone with it, and it is still the last.
                        const root = tr.getMeta('appendedTransaction') as Transaction | undefined
                        if (root && prev.last && prev.last.root === root) {
                            return { last: { ...prev.last, steps: [...prev.last.steps, ...tr.steps], docs: [...prev.last.docs, ...tr.docs] }, armed: null }
                        }
                        // Anything else that changes the note or moves the
                        // caret: the last change is no longer "right before",
                        // and an armed key is disarmed (something in between).
                        if (tr.docChanged || tr.selectionSet) return prev.last || prev.armed ? { last: null, armed: null } : prev
                        return prev
                    },
                },
                props: {
                    handleTextInput(view: EditorView, from: number, to: number, text: string) {
                        const armed = automaticKey.getState(view.state)?.armed
                        if (!armed || armed.from !== from || armed.to !== to || armed.text !== text) return false
                        // The same key at the same place, right after the undo:
                        // typed as it is, no rule.
                        const tr = view.state.tr.insertText(text, from, to)
                        tr.setMeta(automaticKey, { plain: true } satisfies Meta)
                        view.dispatch(tr.scrollIntoView())
                        return true
                    },
                    handleKeyDown(view: EditorView, event: KeyboardEvent) {
                        if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false
                        const armed = automaticKey.getState(view.state)?.armed
                        const { from, to } = view.state.selection
                        if (!armed || armed.text !== '\n' || armed.from !== from || armed.to !== to) return false
                        const types = view.state.schema.nodes
                        return editor.commands.first(({ commands }) => [
                            ...(types.listItem ? [() => commands.splitListItem('listItem')] : []),
                            ...(types.taskItem ? [() => commands.splitListItem('taskItem')] : []),
                            () => commands.newlineInCode(),
                            () => commands.createParagraphNear(),
                            () => commands.liftEmptyBlock(),
                            () => commands.splitBlock(),
                        ])
                    },
                    handleDOMEvents: {
                        // An Edit menu's Undo (or a platform's) right after an
                        // automatic change is this undo too.
                        beforeinput(view, event) {
                            if ((event as InputEvent).inputType !== 'historyUndo') return false
                            if (!undoAutomatic(view.state, (tr) => view.dispatch(tr))) return false
                            event.preventDefault()
                            return true
                        },
                    },
                },
            }),
        ]
    },
})
