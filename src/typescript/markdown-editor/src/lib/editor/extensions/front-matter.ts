// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Front matter: the YAML block a note may open with, between `---` fences.
 * It is where a note keeps its properties, and its identity (`id:`, RFC §3).
 *
 * The node holds the YAML exactly as written and serializes it back
 * untouched. It is a plain text block of the note (`content: 'text*'`,
 * `code: true`) with no node view: the YAML is edited as the note's own
 * text, with the note's caret, keys and undo, so there is no second editor
 * to keep in step. How it looks is decoration (`front-matter-view.ts`): at
 * rest, with the caret elsewhere, one muted line of the properties' values
 * above the title; with the caret in it, the YAML itself in the code face,
 * keys muted, links drawn as their names, a line that is not YAML
 * underlined. Arrowing up from the note's first line, a press on the line,
 * or "Edit properties" (the gutter menu) puts the caret in; Escape, or
 * arrowing down past its last line, takes it out, and the YAML closes to
 * the line again unless the reader keeps it open (`frontMatter.collapsed`).
 *
 * A note gets front matter by typing `---` on its first line, which asks
 * whether it is front matter or a divider (both are `---`), by pasting a
 * `---` block at the top (`markdown-paste.ts`), or by the "Front matter"
 * slash command. The document admits front matter only as its first node:
 * `FrontMatterDocument` replaces the default document for that.
 *
 * With `assignId`, a note opened without an `id:` is given one (as an edit,
 * so autosave writes it, and outside the undo history); with `ensure`, a
 * note opened without front matter is given an empty block. Both are the
 * host's policy, not the editor's: a viewer that must not write leaves
 * them unset.
 */
import { Editor, Node, mergeAttributes } from '@tiptap/core'
import { settingsOf } from '../settings'
import Document from '@tiptap/extension-document'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import type { EditorView as PMView } from '@tiptap/pm/view'
import { normalizePath } from '@joinezco/storage'
import { isNote } from '@joinezco/vault'
import type { MarkdownNodeSpec } from 'tiptap-markdown'
import { setupOnce } from './markdown-it'
import { persistenceOf } from './filesystem'
import { SuggestionMenu } from '../ui/suggestion-menu'
import { frontMatterView, redrawFrontMatter } from './front-matter-view'

export interface FrontMatterOptions {
    /** Give a note opened without an `id:` a new one. */
    assignId?: () => string
    /** Give a note opened without front matter an empty block of
     *  properties, so every note starts with its header to fill in. */
    ensure?: boolean
}

export interface FrontMatterStorage {
    /** Whether the YAML closes to its line when the caret is elsewhere
     *  (`frontMatter.collapsed`; the editor's own default without settings). */
    autoCollapse: boolean
    markdown: MarkdownNodeSpec
}

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        frontMatter: {
            /** Open the front matter with the caret at the end of its YAML. */
            editFrontMatter: () => ReturnType
            /** Give the note front matter (empty) if it has none, and open it. */
            insertFrontMatter: () => ReturnType
            /** Open the front matter (made if there is none) on a fresh last
             *  line, for a property to be typed. */
            addFrontMatterProperty: () => ReturnType
            /** Take the front matter out of the note. */
            removeFrontMatter: () => ReturnType
            /** Fold the YAML away when it is not being edited, or keep it open. */
            setFrontMatterAutoCollapse: (on: boolean) => ReturnType
        }
    }
}

/** Transactions that put the caret in the front matter on purpose. */
export const frontMatterKey = new PluginKey('frontMatter')
/** The document, with room for front matter before its blocks. */
export const FrontMatterDocument = Document.extend({
    content: 'frontMatter? block+',
})

/** The `id:` of the open document's front matter, or null. */
export function documentId(editor: Editor): string | null {
    const first = editor.state.doc.firstChild
    if (first?.type.name !== 'frontMatter') return null
    const m = /^id[ \t]*:[ \t]*(.*?)[ \t]*$/m.exec(first.textContent)
    const value = m?.[1].replace(/^(['"])(.*)\1$/, '$2').trim()
    return value || null
}

/** The top-level keys of `yaml`, as far as its lines say (no parse: the
 *  line is a summary, and the YAML may be mid-edit). */
export function topLevelKeys(yaml: string): string[] {
    const keys: string[] = []
    for (const line of yaml.split('\n')) {
        const m = /^([A-Za-z0-9_.-]+)[ \t]*:(?:[ \t]|$)/.exec(line)
        if (m) keys.push(m[1])
    }
    return keys
}

/** The dashes that open front matter, as typed (macOS may have made the
 *  first two an em dash). */
const DASHES = new Set(['---', '—-'])

/**
 * Whether dashes typed over `range` are the first line of a note that has
 * no front matter yet: the first block of the document, a paragraph that
 * holds nothing but them. Then they are not a divider (yet): the front
 * matter extension asks which (`horizontal-rule.ts` leaves them be).
 */
export function asksForFrontMatter(state: EditorState, range: { from: number; to: number }, match: string): boolean {
    if (!state.schema.nodes.frontMatter || !DASHES.has(match)) return false
    const $from = state.doc.resolve(range.from)
    if ($from.depth !== 1 || $from.index(0) !== 0 || $from.parent.type.name !== 'paragraph') return false
    // Nothing in the paragraph but the dashes typed so far (the last is
    // still on its way in).
    return $from.parent.textContent === match.slice(0, range.to - range.from)
}

export const FrontMatter = Node.create<FrontMatterOptions, FrontMatterStorage>({
    name: 'frontMatter',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    isolating: true,

    addOptions() {
        return { assignId: undefined, ensure: false }
    },

    addAttributes() {
        return {
            // The closing fence as written: `---`, or YAML's `...`.
            close: {
                default: '---',
                parseHTML: (el) => (el.getAttribute('data-close') === '...' ? '...' : '---'),
                renderHTML: (attrs) => ({ 'data-close': attrs.close }),
            },
        }
    },

    parseHTML() {
        return [
            {
                tag: 'pre[data-front-matter]',
                preserveWhitespace: 'full',
                priority: 60,
                // The YAML comes in an attribute: a newline at the start of a
                // `<pre>` is dropped by HTML parsing, and the text is parsed
                // twice on its way in. Pasted HTML has only the text.
                getContent: (dom, schema) => {
                    const yaml = (dom as HTMLElement).getAttribute('data-yaml') ?? dom.textContent ?? ''
                    return yaml ? Fragment.from(schema.text(yaml)) : Fragment.empty
                },
            },
        ]
    },

    renderHTML({ HTMLAttributes }) {
        return ['pre', mergeAttributes(HTMLAttributes, { 'data-front-matter': '', class: 'ezco-mde-front-matter' }), 0]
    },

    addStorage() {
        return {
            autoCollapse: true,
            markdown: {
                serialize(state: any, node: PMNode) {
                    state.write('---\n')
                    if (node.textContent) {
                        state.text(node.textContent, false)
                        // Every line of the YAML ends here, a blank last one included.
                        state.write('\n')
                    }
                    state.write(node.attrs.close)
                    state.closeBlock(node)
                },
                parse: {
                    setup: (markdownit: any) => setupOnce(markdownit, 'frontMatter', () => {
                        markdownit.block.ruler.before(
                            'table',
                            'ezco_front_matter',
                            (state: any, startLine: number, endLine: number, silent: boolean) => {
                                // Only the first line of the document, unindented.
                                if (startLine !== 0 || state.parentType !== 'root' || state.sCount[0] !== 0) return false
                                const line = (n: number) => state.src.slice(state.bMarks[n], state.eMarks[n])
                                if (line(0) !== '---') return false
                                let close = -1
                                for (let n = 1; n < endLine; n++) {
                                    const text = line(n)
                                    if (text === '---' || text === '...') {
                                        close = n
                                        break
                                    }
                                }
                                if (close < 0) return false
                                if (silent) return true
                                const token = state.push('ezco_front_matter', 'pre', 0)
                                token.content = close > 1 ? state.src.slice(state.bMarks[1], state.eMarks[close - 1]) : ''
                                token.meta = { close: line(close) }
                                token.map = [0, close + 1]
                                state.line = close + 1
                                return true
                            },
                        )
                        const esc = markdownit.utils.escapeHtml
                        markdownit.renderer.rules.ezco_front_matter = (tokens: any[], idx: number) =>
                            `<pre data-front-matter="" data-close="${esc(tokens[idx].meta.close)}" data-yaml="${esc(tokens[idx].content)}"></pre>`
                    }),
                },
            } as MarkdownNodeSpec,
        }
    },

    addProseMirrorPlugins() {
        const type = this.type
        const editor = this.editor
        let prompt: DashesPrompt | null = null
        return [
            frontMatterView(editor, type),
            new Plugin({
                key: new PluginKey('frontMatterCaret'),
                // A document's first caret position is inside its front matter,
                // so loading a note (or "focus the start") would open on the
                // YAML. The caret goes there only when sent (a click, an arrow
                // key); anything else lands at the start of the body.
                appendTransaction(transactions, oldState, newState) {
                    // A selection (select all, a drag over the top of the note)
                    // is left as it is: only a caret is moved.
                    if (!newState.selection.empty) return null
                    if (!inFrontMatter(newState, type) || inFrontMatter(oldState, type)) return null
                    const deliberate = transactions.some((tr) => tr.getMeta(frontMatterKey) || tr.getMeta('pointer'))
                    return deliberate ? null : newState.tr.setSelection(bodyStart(newState))
                },
            }),
            // `---` typed as the first line of a note without front matter:
            // front matter or a divider? Both are written the same.
            new Plugin({
                key: new PluginKey('frontMatterPrompt'),
                view: (view) => (prompt = new DashesPrompt(editor, view, type)),
                props: {
                    handleKeyDown: (_, event) => prompt?.handleKeyDown(event) ?? false,
                },
            }),
        ]
    },

    addCommands() {
        const type = this.type
        const storage = this.storage
        /** The caret sent into the front matter at `pos` of `tr`'s document, the editor focused. */
        const enter = (tr: import('@tiptap/pm/state').Transaction, pos: number, view: PMView) => {
            tr.setSelection(TextSelection.create(tr.doc, pos)).setMeta(frontMatterKey, 'enter')
            // The caret shows only in an editor that holds the focus (the
            // editable itself: not the resting line, nor the block's menu,
            // though both are inside it): one that does not is given it,
            // once the selection is in place.
            requestAnimationFrame(() => {
                if (!view.isDestroyed && !view.hasFocus()) view.focus()
            })
        }
        return {
            editFrontMatter:
                () =>
                ({ state, tr, dispatch, view }) => {
                    const first = state.doc.firstChild
                    if (first?.type !== type) return false
                    if (dispatch) enter(tr, first.nodeSize - 1, view)
                    return true
                },
            insertFrontMatter:
                () =>
                ({ state, tr, dispatch, view }) => {
                    const first = state.doc.firstChild
                    if (first?.type === type) {
                        if (dispatch) enter(tr, first.nodeSize - 1, view)
                        return true
                    }
                    if (dispatch) {
                        tr.insert(0, type.create())
                        enter(tr, 1, view)
                    }
                    return true
                },
            addFrontMatterProperty:
                () =>
                ({ state, tr, dispatch, view }) => {
                    if (dispatch) {
                        let first = state.doc.firstChild
                        if (first?.type !== type) {
                            tr.insert(0, type.create())
                            first = tr.doc.firstChild!
                        }
                        // A fresh line at the end for the property, unless the
                        // YAML already ends on one (or has nothing yet).
                        let end = first.nodeSize - 1
                        const text = first.textContent
                        if (text && !text.endsWith('\n')) {
                            tr.insertText('\n', end)
                            end++
                        }
                        enter(tr, end, view)
                    }
                    return true
                },
            removeFrontMatter:
                () =>
                ({ state, tr, dispatch, view }) => {
                    const first = state.doc.firstChild
                    if (first?.type !== type) return false
                    if (dispatch) {
                        tr.delete(0, first.nodeSize)
                        tr.setSelection(Selection.near(tr.doc.resolve(0), 1))
                        requestAnimationFrame(() => {
                            if (!view.isDestroyed) view.focus()
                        })
                    }
                    return true
                },
            setFrontMatterAutoCollapse:
                (on) =>
                () => {
                    if (storage.autoCollapse !== on) {
                        storage.autoCollapse = on
                        // Kept in the settings when the editor has them; without,
                        // for this editor's life only (no store of its own).
                        void settingsOf(this.editor)?.set('frontMatter.collapsed', on)
                        redrawFrontMatter(this.editor.view)
                    }
                    return true
                },
        }
    },


    addKeyboardShortcuts() {
        return {
            // Up from the first line of the note: into the YAML, at its end.
            ArrowUp: () => {
                const { state, view } = this.editor
                const { $from, empty } = state.selection
                if (!empty || $from.depth < 1 || $from.index(0) !== 1 || state.doc.firstChild?.type !== this.type) return false
                if (!view.endOfTextblock('up')) return false
                return this.editor.commands.editFrontMatter()
            },
        }
    },

    onCreate() {
        const { state, view } = this.editor
        if (inFrontMatter(state, this.type)) view.dispatch(state.tr.setSelection(bodyStart(state)).setMeta('addToHistory', false))
        // The fold from the settings, when the editor has them, and as they
        // change; the line's other settings (`summary`, `quiet`) are read
        // as it is drawn, so any change redraws it.
        const settings = settingsOf(this.editor)
        if (settings) {
            const storage = this.storage
            const sync = () => {
                storage.autoCollapse = settings.get('frontMatter.collapsed')
                if (!view.isDestroyed) redrawFrontMatter(view)
            }
            sync()
            unsubscribeSettings.set(this.editor, settings.subscribe(sync))
        }
        const { assignId, ensure } = this.options
        const editor = this.editor
        const type = this.type
        const persistence = persistenceOf(editor)
        // Notes come by being loaded (a filesystem and a path), or given at
        // creation: the latter gets its block now.
        const loads = !!(persistence?.options.fs && persistence.options.filepath)
        if (ensure && !loads) ensureBlock(editor, type)
        if ((!assignId && !ensure) || !persistence || !loads) return
        unsubscribers.set(
            editor,
            persistence.subscribe((event) => {
                // A note, loaded into the rich-text editor (not a code file).
                if (event.type !== 'load' || persistence.codeView || !isNote(normalizePath(event.path))) return
                // A note this editor may not write (a share's, held to read or
                // comment): taken as it is, given nothing.
                if ((editor.storage as { share?: { mayWrite?: () => boolean } }).share?.mayWrite?.() === false) return
                if (assignId) ensureId(editor, type, assignId)
                else ensureBlock(editor, type)
            }),
        )
    },

    onDestroy() {
        unsubscribeSettings.get(this.editor)?.()
        unsubscribeSettings.delete(this.editor)
        unsubscribers.get(this.editor)?.()
        unsubscribers.delete(this.editor)
    },
})

const unsubscribers = new WeakMap<Editor, () => void>()
const unsubscribeSettings = new WeakMap<Editor, () => void>()

function inFrontMatter(state: EditorState, type: PMNode['type']): boolean {
    const { $head } = state.selection
    return state.doc.firstChild?.type === type && $head.depth >= 1 && $head.before(1) === 0
}

/** The first caret position after the front matter. */
function bodyStart(state: EditorState): Selection {
    return Selection.near(state.doc.resolve(state.doc.firstChild!.nodeSize))
}

/** Give the document an `id:` if its front matter has none (or has none at all). */
export function ensureId(editor: Editor, type: PMNode['type'], assignId: () => string) {
    const { state } = editor
    const first = state.doc.firstChild
    const tr = state.tr
    if (first?.type === type) {
        const text = first.textContent
        const line = /^id[ \t]*:[ \t]*(.*?)[ \t]*$/m.exec(text)
        if (line && line[1].replace(/^(['"])(.*)\1$/, '$2').trim()) return
        if (line) {
            // `id:` with no value: fill it in, where it is.
            const at = 1 + line.index + line[0].length
            tr.insertText(`${/[ \t]$/.test(line[0]) ? '' : ' '}${assignId()}`, at)
        } else {
            tr.insertText(text ? `id: ${assignId()}\n` : `id: ${assignId()}`, 1)
        }
    } else {
        tr.insert(0, type.create(null, state.schema.text(`id: ${assignId()}`)))
    }
    editor.view.dispatch(tr.setMeta('addToHistory', false))
}

/** Give the document an empty block of front matter if it has none. */
function ensureBlock(editor: Editor, type: PMNode['type']) {
    const { state } = editor
    if (state.doc.firstChild?.type === type) return
    editor.view.dispatch(state.tr.insert(0, type.create()).setMeta('addToHistory', false))
}

// ─────────────────────────────────────────────────────────────────────────
// `---` on the first line
// ─────────────────────────────────────────────────────────────────────────

/**
 * The menu under `---` typed as the first line of a note that has no front
 * matter: front matter, or a divider. Until one is chosen the dashes stay
 * text (`horizontal-rule.ts` holds its rule off for them); typing on,
 * moving away or Escape leaves them so, and a later `---` elsewhere is a
 * divider as ever.
 */
class DashesPrompt {
    private menu: SuggestionMenu
    private range: { from: number; to: number } | null = null
    /** Set when the dashes were just typed: landing the caret after dashes
     *  already there does not ask again. */
    private armed = false

    constructor(
        private editor: Editor,
        view: PMView,
        private type: PMNode['type'],
    ) {
        this.menu = new SuggestionMenu({
            view,
            range: () => this.range,
            className: 'ezco-mde-slash-menu ezco-mde-dashes-menu',
            label: 'Front matter or a divider',
            atTop: 'wrap',
            onClose: () => {
                this.armed = false
                this.hide()
            },
        })
        this.onUpdate = this.onUpdate.bind(this)
        editor.on('update', this.onUpdate)
        editor.on('selectionUpdate', this.onUpdate)
    }

    private onUpdate({ transaction }: { transaction: { docChanged: boolean } }) {
        const { state } = this.editor
        const first = state.doc.firstChild
        const { selection } = state
        const dashes = first?.type.name === 'paragraph' && DASHES.has(first.textContent) && first.textContent
        const atEnd = selection.empty && selection.$from.depth === 1 && selection.$from.index(0) === 0 && selection.$from.parentOffset === (dashes ? dashes.length : -1)
        if (!dashes || !atEnd || state.doc.firstChild?.type === this.type) {
            this.armed = false
            this.hide()
            return
        }
        if (transaction.docChanged) this.armed = true
        if (!this.armed || this.menu.isOpen) return
        this.range = { from: 1, to: 1 + dashes.length }
        this.menu.show(
            [
                { icon: '---', title: 'Front matter', description: 'The note’s properties, as YAML at its top', onSelect: () => this.frontMatter() },
                { icon: '—', title: 'Divider', description: 'A horizontal rule', onSelect: () => this.divider() },
            ],
            '',
        )
    }

    handleKeyDown(event: KeyboardEvent): boolean {
        return this.menu.handleKeyDown(event)
    }

    /** The dashes made the note's front matter, empty, open for its properties. */
    private frontMatter() {
        const { state, view } = this.editor
        const first = state.doc.firstChild!
        const tr = state.tr
        // The paragraph goes, unless it is all the note has (the body needs a block).
        const replacement = state.doc.childCount > 1 ? [this.type.create()] : [this.type.create(), state.schema.nodes.paragraph.create()]
        tr.replaceWith(0, first.nodeSize, replacement)
        tr.setSelection(TextSelection.create(tr.doc, 1)).setMeta(frontMatterKey, 'enter')
        view.dispatch(tr)
        view.focus()
        this.hide()
    }

    /** The dashes made a divider, as the input rule would have: the rule
     *  before the paragraph, which keeps the caret, emptied. */
    private divider() {
        const { state, view } = this.editor
        const hr = state.schema.nodes.horizontalRule
        if (!hr) return
        const first = state.doc.firstChild!
        const rule = hr.create()
        const tr = state.tr.insert(0, rule)
        const start = rule.nodeSize + 1
        tr.delete(start, start + first.textContent.length)
        tr.setSelection(TextSelection.create(tr.doc, start))
        view.dispatch(tr.scrollIntoView())
        view.focus()
        this.hide()
    }

    private hide() {
        this.menu.hide()
        this.range = null
    }

    destroy() {
        this.editor.off('update', this.onUpdate)
        this.editor.off('selectionUpdate', this.onUpdate)
        this.hide()
    }
}
