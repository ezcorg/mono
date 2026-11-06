// SPDX-License-Identifier: AGPL-3.0-only
/**
 * How the front matter looks (front-matter.ts holds the node, its syntax
 * and its commands). The node is a plain text block of the note, the YAML
 * as written; nothing here changes a character of it. All of it is
 * decoration over that text:
 *
 * - **At rest** (the caret elsewhere, `frontMatter.collapsed` on): the
 *   YAML is hidden and one muted line stands in for it above the title,
 *   in the chrome's face: each property's value after its key as a muted
 *   label (`tags design, editor · date 2026-10-26 · related Other note`),
 *   the keys in `frontMatter.quiet` (`id`) left out, and `title` too when
 *   the note's first heading says the same. With nothing left to show
 *   there is no line at all. `frontMatter.summary` makes it a count
 *   (`6 properties`) or nothing; `hidden` (the default) a blank line of
 *   the same height with nothing in it, the block's gutter glyph the sign
 *   that something is there. The line is focusable: a press, or Enter
 *   on it, opens the YAML; a press on a link in it follows the link.
 * - **Open** (the caret inside): the YAML itself, in the code face (YAML's
 *   meaning is in its indentation, which a proportional face hides), with
 *   no surface: keys, dashes, quotes and comments muted, the quiet keys'
 *   lines fainter, `[[links]]` in the link colour and drawn as the link's
 *   name (their brackets and quotes hidden) on every line but the caret's.
 *   A line the YAML parser rejects is underlined in the danger colour and
 *   says so on hover; it is kept as written, never corrected.
 *
 * The keys that help typing (Enter's indent, Escape, Backspace in an empty
 * block, ⌘-click on a link) are here too; ⌘/Ctrl-Enter on a link is
 * `WikilinkKeys`' (wikilink.ts), and `[[` completion the wikilink menu's.
 */
import type { Editor } from '@tiptap/core'
import type { Node as PMNode, NodeType } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { parseWikilink } from '@joinezco/vault'
import { parseDocument } from 'yaml'
import { settingsOf } from '../settings'
import { suggestionMenuOpen } from '../ui/suggestion-menu'

export const frontMatterViewKey = new PluginKey('frontMatterView')

/** Draw the front matter again (a setting that shapes it changed). */
export function redrawFrontMatter(view: EditorView) {
    view.dispatch(view.state.tr.setMeta(frontMatterViewKey, 'redraw').setMeta('addToHistory', false))
}

// ==============================================================================
// Reading the properties (for the resting line)
// ==============================================================================

/** A property as the resting line shows it. */
export interface RestingProperty {
    key: string
    /** The value's items: one for a scalar, one per entry of a list. */
    items: string[]
}

/** A value as written, its quotes off and a trailing comment cut. */
function unquote(value: string): string {
    const v = value.trim()
    const q = /^(['"])(.*)\1$/.exec(v)
    if (q) return q[2]
    return v.replace(/[ \t]+#.*$/, '')
}

/**
 * The top-level properties of `yaml`, read from its lines rather than
 * parsed: the line shows what was written (a date as typed, `true` as the
 * word), and still shows something while the YAML is mid-edit or invalid.
 * A block or flow list gives its entries; a nested map its `key: value`
 * lines; a `|` or `>` block its text, joined to one line.
 */
export function propertiesOf(yaml: string): RestingProperty[] {
    const props: RestingProperty[] = []
    const lines = yaml.split('\n')
    for (let i = 0; i < lines.length; i++) {
        const m = /^([A-Za-z0-9_.-]+)[ \t]*:(?:[ \t]+(.*))?$/.exec(lines[i])
        if (!m) continue
        const value = (m[2] ?? '').trim()
        // What is indented under the key belongs to it.
        const under: string[] = []
        while (i + 1 < lines.length && (/^[ \t]+\S/.test(lines[i + 1]) || (/^-[ \t]/.test(lines[i + 1]) && !value))) under.push(lines[++i].trim())
        let items: string[]
        if (/^[|>][+-]?\d*$/.test(value)) items = [under.join(' ')]
        else if (/^\[.*\]$/.test(value)) items = value.slice(1, -1).split(',').map(unquote).filter(Boolean)
        else if (value && !value.startsWith('#')) items = [unquote(value)]
        else if (under.every((l) => l.startsWith('-') || l.startsWith('#'))) items = under.filter((l) => l.startsWith('-')).map((l) => unquote(l.replace(/^-[ \t]*/, '')))
        else items = [under.filter((l) => !l.startsWith('#')).join(', ')]
        props.push({ key: m[1], items })
    }
    return props
}

/** The link an item is, as its parts, or null. */
function linkIn(item: string) {
    const m = /^\[\[([^\]]+)\]\]$/.exec(item.trim())
    return m ? parseWikilink(m[1]) : null
}

/** The text a link shows: its alias, else its target. */
const linkName = (link: { target: string; fragment: string | null; alias: string | null }) => link.alias || link.target || `#${link.fragment ?? ''}`

// ==============================================================================
// Links in the YAML
// ==============================================================================

const LINK = /\[\[([^\]\n]+)\]\]/g

/** The `[[link]]` of the front matter at `offset` of its text, or null. */
function linkAtOffset(text: string, offset: number) {
    for (const m of text.matchAll(LINK)) {
        if (m.index! <= offset && offset <= m.index! + m[0].length) return parseWikilink(m[1])
    }
    return null
}

/** The link under the caret when the caret is in the front matter: for
 *  ⌘/Ctrl-Enter (`WikilinkKeys`). */
export function frontMatterLinkAt(state: EditorState) {
    const first = state.doc.firstChild
    const { $head, empty } = state.selection
    if (!empty || first?.type.name !== 'frontMatter' || $head.depth < 1 || $head.before(1) !== 0) return null
    return linkAtOffset(first.textContent, $head.pos - 1)
}

function follow(editor: Editor, link: { target: string; fragment: string | null }) {
    const wikilink = (editor.storage as unknown as Record<string, { follow?: (t: string, f: string | null) => Promise<boolean> } | undefined>).wikilink
    void wikilink?.follow?.(link.target, link.fragment)
}

// ==============================================================================
// Validity (a real parse, only to say where; never to rewrite)
// ==============================================================================

let lastChecked: { yaml: string; lines: Map<number, string> } | null = null

/** The lines (0-based) the YAML parser rejects, with its message. */
function invalidLines(yaml: string): Map<number, string> {
    if (lastChecked?.yaml === yaml) return lastChecked.lines
    const lines = new Map<number, string>()
    try {
        for (const error of parseDocument(yaml, { prettyErrors: false, uniqueKeys: true }).errors) {
            const line = yaml.slice(0, error.pos[0]).split('\n').length - 1
            if (!lines.has(line)) lines.set(line, error.message.split('\n')[0])
        }
    } catch {
        // The parser reports rather than throws; should it throw, say nothing.
    }
    lastChecked = { yaml, lines }
    return lines
}

// ==============================================================================
// The decorations
// ==============================================================================

interface Drawn {
    key: string
    set: DecorationSet
}

/** The settings that shape the drawing, the editor's defaults without any. */
function shape(editor: Editor) {
    const settings = settingsOf(editor)
    const quiet = settings?.get('frontMatter.quiet')
    // The fold is the extension's storage: synced from the settings when
    // the editor has them, the editor's own switch when it has none.
    const storage = (editor.storage as unknown as Record<string, { autoCollapse?: boolean } | undefined>).frontMatter
    return {
        collapsed: storage?.autoCollapse ?? true,
        summary: settings?.get('frontMatter.summary') ?? 'hidden',
        quiet: new Set(Array.isArray(quiet) ? quiet.filter((k): k is string => typeof k === 'string') : ['id']),
    }
}

/** The note's first heading's text, for leaving out a `title` that repeats it. */
function firstHeading(doc: PMNode): string | null {
    for (let i = 0; i < doc.childCount; i++) if (doc.child(i).type.name === 'heading') return doc.child(i).textContent.trim()
    return null
}

/** What the resting line shows, as props, or a count, or nothing. */
function restingProps(yaml: string, doc: PMNode, quiet: Set<string>): RestingProperty[] {
    const heading = firstHeading(doc)
    const props = propertiesOf(yaml).filter((p) => !quiet.has(p.key) && !(p.key === 'title' && p.items.join(', ') === heading))
    // Links first: the line is cut at the column's edge, and a link is what
    // a press on the line can follow. Otherwise in the order written.
    const links = (p: RestingProperty) => (p.items.some((item) => linkIn(item)) ? 0 : 1)
    return props.sort((a, b) => links(a) - links(b))
}

function draw(state: EditorState, type: NodeType, editor: Editor, previous: Drawn | null): Drawn {
    const first = state.doc.firstChild
    if (first?.type !== type) return { key: '', set: DecorationSet.empty }
    const { $head } = state.selection
    const inside = $head.depth >= 1 && $head.before(1) === 0
    const { collapsed, summary, quiet } = shape(editor)
    const open = inside || !collapsed
    const yaml = first.textContent
    const caretLine = inside ? yaml.slice(0, $head.pos - 1).split('\n').length - 1 : -1
    const heading = open ? '' : firstHeading(state.doc) ?? ''
    // The drawing depends on these alone: the same, the set stands (the
    // block is always first, so nothing after it moves its positions).
    const key = JSON.stringify([yaml, open, caretLine, summary, [...quiet], heading])
    if (previous?.key === key) return previous

    const decos: Decoration[] = []
    const nodeClass = (extra: string) => Decoration.node(0, first.nodeSize, { class: `ezco-mde-front-matter ${extra}`, spellcheck: 'false' })

    if (!open) {
        // `hidden` (the default since m5: the maintainer's "it typically
        // doesn't serve a visual purpose"): a blank line where the
        // properties are, nothing in it; the block's glyph in the gutter
        // (block-actions.ts), a press on the blank line, or the caret
        // moved up into it opens the YAML.
        const hidden = summary === 'hidden'
        const props = summary === 'none' || hidden ? [] : restingProps(yaml, state.doc, quiet)
        const blank = !props.length && !hidden
        decos.push(nodeClass(`is-resting${blank ? ' is-blank' : ''}${hidden ? ' is-hidden' : ''}`))
        if (yaml) decos.push(Decoration.inline(1, 1 + yaml.length, { class: 'ezco-mde-fm-hidden' }))
        if (!blank) {
            const count = summary === 'count' ? propertiesOf(yaml).filter((p) => !quiet.has(p.key)).length : null
            decos.push(Decoration.widget(1, () => restingLine(props, count, editor, hidden), { side: -1, key: `rest:${key}`, ignoreSelection: true, stopEvent: () => true }))
        }
        return { key, set: DecorationSet.create(state.doc, decos) }
    }

    decos.push(nodeClass('is-open'))
    if (!yaml) decos.push(Decoration.widget(1, placeholder, { side: 1, key: 'placeholder' }))
    const invalid = invalidLines(yaml)
    const mark = (from: number, to: number, cls: string, attrs: Record<string, string> = {}) => {
        if (to > from) decos.push(Decoration.inline(from, to, { class: cls, ...attrs }))
    }
    let at = 1
    yaml.split('\n').forEach((line, n) => {
        const comment = /^([ \t]*)#.*$/.exec(line)
        if (comment) mark(at + comment[1].length, at + line.length, 'ezco-mde-fm-comment')
        else {
            // `key:` at any depth, after a list's dash or not.
            const key = /^([ \t]*(?:-[ \t]+)?)([^\s:#'"[\]{}][^:#]*?[ \t]*:)(?=[ \t]|$)/.exec(line)
            const top = /^([A-Za-z0-9_.-]+)[ \t]*:/.exec(line)
            if (top && quiet.has(top[1])) mark(at, at + line.length, 'ezco-mde-fm-quiet')
            if (key) mark(at + key[1].length, at + key[1].length + key[2].length, 'ezco-mde-fm-key')
            const dash = /^([ \t]*)-(?=[ \t]|$)/.exec(line)
            if (dash) mark(at + dash[1].length, at + dash[1].length + 1, 'ezco-mde-fm-punct')
            // A trailing comment, outside quotes.
            const trailing = /^[^"'#]*?[ \t](#.*)$/.exec(line)
            if (trailing) mark(at + line.length - trailing[1].length, at + line.length, 'ezco-mde-fm-comment')
            // Quotes around a value or an entry.
            for (const q of line.matchAll(/(?<=(?::|-|\[|,)[ \t]*)(["'])(.*?)\1/g)) {
                mark(at + q.index!, at + q.index! + 1, 'ezco-mde-fm-punct')
                mark(at + q.index! + q[0].length - 1, at + q.index! + q[0].length, 'ezco-mde-fm-punct')
            }
            for (const l of line.matchAll(LINK)) {
                const from = at + l.index!
                const to = from + l[0].length
                const parts = parseWikilink(l[1])
                if (n === caretLine || !parts) {
                    mark(from, to, 'ezco-mde-fm-link')
                    continue
                }
                // Off the caret's line: the link's name alone. Its brackets,
                // its target before an alias, and the quotes around it are
                // hidden (still the text: the caret's line shows them all).
                const bar = parts.alias !== null ? l[0].indexOf('|') : -1
                const nameFrom = bar > 0 ? from + bar + 1 : from + 2
                const nameTo = to - 2
                const quoted = /["']/.test(line[l.index! - 1] ?? '') && line[l.index! - 1] === line[l.index! + l[0].length]
                mark(quoted ? from - 1 : from, nameFrom, 'ezco-mde-fm-hidden')
                mark(nameFrom, nameTo, 'ezco-mde-fm-link is-named', { 'data-target': parts.target })
                mark(nameTo, quoted ? to + 1 : to, 'ezco-mde-fm-hidden')
            }
        }
        const problem = invalid.get(n)
        if (problem !== undefined) {
            const lead = /^[ \t]*/.exec(line)![0].length
            mark(at + lead, at + Math.max(line.length, lead + 1), 'ezco-mde-fm-invalid', { title: `Not valid YAML, kept as written: ${problem}` })
        }
        at += line.length + 1
    })
    return { key, set: DecorationSet.create(state.doc, decos) }
}

function placeholder(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'ezco-mde-fm-placeholder'
    span.contentEditable = 'false'
    span.textContent = 'key: value'
    return span
}

/** The resting line: `key value · key value` (or a count), muted. */
function restingLine(props: RestingProperty[], count: number | null, editor: Editor, hidden = false): HTMLElement {
    const line = document.createElement('span')
    line.className = hidden ? 'ezco-mde-fm-rest is-hidden' : 'ezco-mde-fm-rest'
    line.contentEditable = 'false'
    line.tabIndex = 0
    line.setAttribute('role', 'button')
    const span = (cls: string, text: string) => {
        const s = document.createElement('span')
        s.className = cls
        s.textContent = text
        return s
    }
    if (count !== null) line.append(span('ezco-mde-fm-rest-value', `${count} ${count === 1 ? 'property' : 'properties'}`))
    else {
        props.forEach((p, i) => {
            if (i) line.append(span('ezco-mde-fm-rest-sep', ' · '))
            line.append(span('ezco-mde-fm-rest-key', p.key))
            const value = span('ezco-mde-fm-rest-value', '')
            p.items.forEach((item, j) => {
                if (j) value.append(', ')
                const link = linkIn(item)
                if (!link) {
                    value.append(item)
                    return
                }
                const a = span('ezco-mde-fm-rest-link ezco-mde-wikilink', linkName(link))
                a.addEventListener('mousedown', (e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    follow(editor, link)
                })
                value.append(a)
            })
            if (!p.items.some(Boolean)) value.textContent = '—'
            line.append(value)
        })
    }
    // The whole line, readable on hover where the column cuts it short.
    const shownItem = (item: string) => {
        const link = linkIn(item)
        return link ? linkName(link) : item
    }
    const full = count !== null ? line.textContent! : props.map((p) => `${p.key}: ${p.items.map(shownItem).join(', ')}`).join(' · ')
    line.setAttribute('aria-label', hidden ? 'Properties, hidden. Press Enter to show and edit them.' : `Properties: ${full}. Press Enter to edit.`)
    if (!hidden) line.title = full
    // A press (anywhere but on a link) or Enter opens the YAML, the caret
    // at its end; Escape gives the focus back to the note.
    line.addEventListener('mousedown', (e) => {
        e.preventDefault()
        editor.commands.editFrontMatter()
    })
    line.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            editor.commands.editFrontMatter()
        } else if (e.key === 'Escape') {
            e.preventDefault()
            editor.view.focus()
        }
    })
    return line
}

// ==============================================================================
// The plugin
// ==============================================================================

export function frontMatterView(editor: Editor, type: NodeType): Plugin<Drawn> {
    const inside = (state: EditorState) => {
        const { $head } = state.selection
        return state.doc.firstChild?.type === type && $head.depth >= 1 && $head.before(1) === 0
    }
    return new Plugin<Drawn>({
        key: frontMatterViewKey,
        state: {
            init: (_, state) => draw(state, type, editor, null),
            apply: (_tr, previous, _old, state) => draw(state, type, editor, previous),
        },
        props: {
            decorations: (state) => frontMatterViewKey.getState(state)?.set,
            handleClick(view, pos, event) {
                // ⌘/Ctrl-click on a link in the YAML follows it (a plain
                // click places the caret, to edit it).
                if (!(event.metaKey || event.ctrlKey) || !inside(view.state)) return false
                const link = linkAtOffset(view.state.doc.firstChild!.textContent, pos - 1)
                if (!link) return false
                follow(editor, link)
                return true
            },
            handleKeyDown(view, event) {
                const { state } = view
                // A menu over the caret (the `[[` completion) has the keys.
                if (!inside(state) || suggestionMenuOpen(view)) return false
                const first = state.doc.firstChild!
                const { $head, empty } = state.selection
                if (event.key === 'Escape') {
                    view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(first.nodeSize), 1)).scrollIntoView())
                    return true
                }
                if (event.key === 'Backspace' && empty && first.content.size === 0) {
                    return editor.commands.removeFrontMatter()
                }
                // Enter keeps the line's indent and a list's dash; after a
                // bare `key:` it indents, for a map or a list under the key
                // (the dash is the writer's to type: `- ` makes it a list).
                if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && empty) {
                    const text = first.textContent
                    const offset = $head.pos - 1
                    const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset)
                    const lead = /^[ \t]*(?:-[ \t]+)?/.exec(line)![0]
                    // An empty entry (`  - ` alone) ends the list: Enter takes its dash away.
                    if (lead && lead === line && /-[ \t]+$/.test(lead)) {
                        view.dispatch(state.tr.delete($head.pos - line.length, $head.pos).scrollIntoView())
                        return true
                    }
                    const indent = /^[ \t]*(?:-[ \t]+)?[^\s:#][^:#]*:[ \t]*$/.test(line) ? ' '.repeat(lead.length + 2) : lead
                    view.dispatch(state.tr.insertText(`\n${indent}`, $head.pos).scrollIntoView())
                    return true
                }
                return false
            },
        },
    })
}
