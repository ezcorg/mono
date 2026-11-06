// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Typing replacements, as they are typed in prose: `--` an em dash, `...`
 * an ellipsis, straight quotes curly ones (opening and closing, double and
 * single, an apostrophe inside a word), each a setting
 * (`typography.emDash`, `typography.ellipsis`, `typography.doubleQuotes`,
 * `typography.singleQuotes`), all on by default (the maintainer, m5: "Yes,
 * turn them on by default. Include quote replacements as well").
 *
 * Before m4 the editor replaced nothing itself: the replacements a reader
 * saw were the platform's (macOS's "smart dashes" in a WebKit view), which
 * came back after an undo and reached inline code. Now the editor does
 * them, and asks the platform not to:
 *
 * - **Input rules**, so never in code: Tiptap's input rules skip a `code`
 *   node and the `code` mark (inline code, fences, the front matter, which
 *   is a code block of the note), and a code span still being typed (an
 *   odd number of backticks before the caret on its line) counts as code.
 *   The title bar's field, a code window and the settings file are not
 *   ProseMirror at all: nothing here reaches them.
 * - **The dash** fires on the key after `--`, between words (`one--two`)
 *   or between spaces (`one -- two`): never on a third hyphen (`---`, a
 *   divider's, the front matter's), an arrow or an HTML comment (`-->`,
 *   `<!--`, `<--`), nor a flag (`--verbose`: after a space, before a
 *   letter). The ellipsis fires on the third dot, not after a fourth.
 * - **Quotes** open after the start of the text, a space, an opening
 *   bracket, a dash or another opening quote; otherwise they close (an
 *   apostrophe inside a word is the closing single quote: it’s). With a
 *   selection, `"` wraps it in quotes instead (wrap-selection.ts).
 * - **Undo** is the automatic transactions' own (automatic.ts): ⌘Z right
 *   after a replacement gives the note back as it was before the key, and
 *   the same key typed again right after is typed plain; Backspace right
 *   after gives the characters typed back (Tiptap's `undoInputRule`).
 *   Anything else in between and the rule fires again.
 * - **The platform's.** A platform substitution of the same characters
 *   (`beforeinput` replacing `--` with `—`, `...` with `…`, a straight
 *   quote with a curly one) is always refused, ours on or off, and inline
 *   code carries `spellcheck="false" autocorrect="off"` (index.ts's code
 *   mark), which WebKit's substitutions honour. Not verifiable on this
 *   Linux VM (no WebKit with smart dashes and quotes): TODO check on macOS
 *   in eznote.
 */
import { Extension, InputRule, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { settingsOf, type SettingPath } from '../settings'
import { markAutomatic } from './automatic'

const EM_DASH = '—'
const ELLIPSIS = '…'
const QUOTES = { '"': ['“', '”'], "'": ['‘', '’'] } as const

type TypographyPath = Extract<SettingPath, `typography.${string}`>

/** Whether `path` is on for this editor (the editor's defaults, on, before
 *  the settings arrive or in an editor without them). */
const enabled = (editor: Editor, path: TypographyPath) => settingsOf(editor)?.get(path) ?? true

/** A leaf that is not text, in a textblock's text as read here. */
const LEAF = '￼'

/** The textblock's text before `pos`. */
function textBefore(state: EditorState, pos: number): string {
    const $pos = state.doc.resolve(pos)
    return $pos.parent.textBetween(0, $pos.parentOffset, undefined, LEAF)
}

/** Inside a code span still being typed (an odd number of backticks before
 *  it on the line, not yet a code mark): code. */
const inOpenCode = (before: string) => (before.match(/`/g)?.length ?? 0) % 2 === 1

/**
 * Inside syntax that is not prose, still being typed, read from the text
 * before the key as the code span is: a wikilink's target (`[[it's]]`
 * names another note once curled), math (`$f'(x)$`, a prime), a URL (a
 * word with `scheme://` or `www.`, and a link's `](…)` destination), an
 * HTML tag's attributes (`<a title="x">`). Curled or dashed, each changed
 * what it names or means (the critic, m5).
 */
function inSyntax(before: string): boolean {
    if (before.lastIndexOf('[[') > before.lastIndexOf(']]')) return true
    // An odd `$`, the last one opening math (not a price: `$5`, `$ 5`).
    if ((before.match(/(?<!\\)\$/g)?.length ?? 0) % 2 === 1 && /\$[^\s\d$][^$]*$/.test(before)) return true
    const word = before.slice(Math.max(before.lastIndexOf(' '), before.lastIndexOf('\t'), before.lastIndexOf('\u00a0')) + 1)
    if (/[a-z][a-z0-9+.-]*:\/\/|^(?:[(<"'\u201C\u2018])?www\./i.test(word)) return true
    const dest = before.lastIndexOf('](')
    if (dest >= 0 && !before.slice(dest).includes(')')) return true
    const tag = before.search(/<[A-Za-z!/][^<>]*$/)
    if (tag >= 0) return true
    return false
}

/**
 * A rule replacing the characters before the key and the key: `find`
 * matches the text with the key at its end; `replace` says, from the
 * match, how many characters at the match's end are replaced (the key
 * among them) and by what, or null to leave them.
 */
function rule(editor: Editor, path: TypographyPath, find: RegExp, replace: (match: RegExpMatchArray, before: string) => { length: number; by: string } | null) {
    return new InputRule({
        find,
        handler: ({ state, range, match }) => {
            if (!enabled(editor, path)) return null
            // A selection typed over is the wrap's (wrap-selection.ts) or a
            // plain replacement's, never a rule's.
            if (!state.selection.empty) return null
            // The key just typed is not in the document yet: it is the end
            // of the match past what the document holds.
            const key = match[0].slice(range.to - range.from)
            // Enter runs the input rules too (`\n` as the key): never a
            // replacement (a dash before Enter once put a newline into the
            // paragraph's text).
            if (key === '\n') return null
            const before = textBefore(state, range.to)
            if (inOpenCode(before) || inSyntax(before)) return null
            const made = replace(match, before)
            if (!made) return null
            // What is replaced: the last `length` characters of the match, of
            // which the key is the last (not in the document).
            const from = range.to - (made.length - key.length)
            const marks = state.doc.resolve(from).marks()
            const tr = state.tr
            tr.replaceWith(from, range.to, state.schema.text(made.by, marks))
            markAutomatic(tr, path, { from: range.to, to: range.to, text: key })
        },
    })
}

/** Whether a quote typed after `before` opens (else it closes). */
function opens(before: string): boolean {
    const prev = [...before].at(-1)
    return prev === undefined || prev === LEAF || /[\s([{<—–“‘/-]/.test(prev)
}

export const Typography = Extension.create({
    name: 'typography',

    // Ahead of the other input rules (lists, marks), so a quote or a dash
    // typed where another rule matches too is a replacement first.
    priority: 1000,

    addInputRules() {
        const editor = this.editor
        return [
            // `--` then a key: between words (`one--two`, the key a letter or
            // anything but a hyphen or `>`), or between spaces (`one -- two`).
            // Never `---`, `-->`, `<!--`, `<--`, nor a flag (` --verbose`).
            rule(editor, 'typography.emDash', /(?:[^\s!<-]--[^->]|\s--\s)$/, (match) => {
                // The key after the dash is typed as it would be after a
                // dash: a quote there opens (`said--"no"`, where the dash
                // once took the quote's turn and left it straight).
                const key = match[0].slice(-1)
                const quote = key === '"' ? 'typography.doubleQuotes' : key === "'" ? 'typography.singleQuotes' : null
                const after = quote && enabled(editor, quote) ? QUOTES[key as '"' | "'"][0] : key
                return { length: 3, by: EM_DASH + after }
            }),
            // `...` not after a dot, fired by the third dot.
            rule(editor, 'typography.ellipsis', /(?:^|[^.])\.\.\.$/, () => ({ length: 3, by: ELLIPSIS })),
            rule(editor, 'typography.doubleQuotes', /"$/, (_match, before) => ({ length: 1, by: QUOTES['"'][opens(before) ? 0 : 1] })),
            rule(editor, 'typography.singleQuotes', /'$/, (_match, before) => ({ length: 1, by: QUOTES["'"][opens(before) ? 0 : 1] })),
        ]
    },

    addProseMirrorPlugins() {
        return [
            new Plugin({
                key: new PluginKey('typography'),
                props: {
                    // The platform's own substitution of the same characters is
                    // always refused (see the head of the file): with ours off
                    // nothing is replaced, with ours on ours does it, with its
                    // undo, and never in code.
                    handleDOMEvents: {
                        beforeinput(_view, event) {
                            const input = event as InputEvent
                            if (input.inputType !== 'insertReplacementText' && input.inputType !== 'insertText') return false
                            const data = input.data ?? input.dataTransfer?.getData('text/plain') ?? ''
                            const range = input.getTargetRanges?.()[0]
                            if (!range || range.collapsed) return false
                            const theirs = /[—…“”‘’]/.test(data)
                            // Only a substitution: what it replaces is the
                            // characters it stands for.
                            const replaced = range.startContainer === range.endContainer ? (range.startContainer.textContent ?? '').slice(range.startOffset, range.endOffset) : ''
                            if (theirs && /^(--|\.\.\.|"|')$/.test(replaced)) {
                                event.preventDefault()
                                return true
                            }
                            return false
                        },
                    },
                },
            }),
        ]
    },
})
