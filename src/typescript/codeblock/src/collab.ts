// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Other people in the code: their carets and selections, and the changes
// they propose
// ==============================================================================
//
// A host that shares the code (the markdown editor's live mode, whose
// fences are code blocks) knows where the others' carets are and what they
// propose; the code block knows how to draw inside CodeMirror. These two
// fields are that seam: the host dispatches what it knows, in this
// editor's own positions, and the block draws it as decorations. Nothing
// here knows about sessions, CRDTs or who may accept: the host's controls
// (✓/×) come in as a DOM factory, its colours through `attributes` its own
// styles key off. The classes are the block's, with a quiet base theme a
// host restyles:
//
// - `cm-peer-caret` (an empty inline box holding `cm-peer-caret-bar` and
//   `cm-peer-caret-name`, drawn out of the flow, so a click where it stands
//   reaches the text), `cm-peer-selection` (a mark over a selection);
// - `cm-suggestion-del` (text a suggestion removes, struck),
//   `cm-suggestion-ins` (text it puts in, a widget after the struck text),
//   `cm-suggestion-line-ins` / `cm-suggestion-line-del` (every line of the
//   code proposed, or removed), `cm-suggestion-controls` (the host's
//   controls' slot, after the suggestion's end).

import { StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'

// ------------------------------------------------------------------------------
// Peer carets
// ------------------------------------------------------------------------------

/** Another person's caret in this code, and their selection when `anchor`
 *  is given and differs from `head`. Positions are this editor's. */
export interface PeerCaret {
    /** Who: stable across updates (one caret per key). */
    key: string
    /** The name on the caret's tag. */
    name: string
    head: number
    anchor?: number
    /** Set on the caret's element and the selection's marks (a host's
     *  styles key off them: the markdown editor's `data-author-hue`). */
    attributes?: Record<string, string>
    /** The caret stands inside a suggestion's proposed text (the suggester
     *  typing in it): drawn there, after `offset` of the characters the
     *  suggestion `id` proposes (its parts in order), not at `head`. */
    inSuggestion?: { id: string; offset: number }
    /** False: the selection alone, no caret (the person's caret is outside
     *  this code: a selection that runs into it from the host's text or
     *  through it). Not reported by `peerCaretsOf`. */
    caret?: boolean
}

/** The carets to draw, all at once (an empty list draws none). */
export const setPeerCarets = StateEffect.define<PeerCaret[]>()

class PeerCaretWidget extends WidgetType {
    constructor(readonly caret: PeerCaret) {
        super()
    }
    eq(other: PeerCaretWidget) {
        return other.caret.key === this.caret.key && other.caret.name === this.caret.name && JSON.stringify(other.caret.attributes ?? {}) === JSON.stringify(this.caret.attributes ?? {})
    }
    toDOM() {
        const dom = document.createElement('span')
        dom.className = 'cm-peer-caret'
        dom.dataset.peer = this.caret.key
        for (const [name, value] of Object.entries(this.caret.attributes ?? {})) dom.setAttribute(name, value)
        const bar = document.createElement('span')
        bar.className = 'cm-peer-caret-bar'
        const tag = document.createElement('span')
        tag.className = 'cm-peer-caret-name'
        tag.textContent = this.caret.name
        dom.append(bar, tag)
        return dom
    }
    ignoreEvent() {
        return false
    }
}

/** Positions clamped to the document (a caret sent before the text it
 *  names arrived is drawn at the nearest end). */
const clamp = (state: EditorState, pos: number) => Math.max(0, Math.min(pos, state.doc.length))

function caretDecorations(state: EditorState, carets: PeerCaret[]): DecorationSet {
    const ranges: Range<Decoration>[] = []
    for (const caret of carets) {
        // Drawn by its suggestion's words (suggestionDecorations).
        if (caret.inSuggestion) continue
        const head = clamp(state, caret.head)
        const anchor = caret.anchor === undefined ? head : clamp(state, caret.anchor)
        if (anchor !== head) {
            ranges.push(Decoration.mark({ class: 'cm-peer-selection', attributes: { 'data-peer': caret.key, ...(caret.attributes ?? {}) } }).range(Math.min(anchor, head), Math.max(anchor, head)))
        }
        if (caret.caret === false) continue
        // `side: 1`: after the position, so this editor's own caret at the
        // same place stands before it, in the text.
        ranges.push(Decoration.widget({ widget: new PeerCaretWidget(caret), side: 1 }).range(head))
    }
    return Decoration.set(ranges, true)
}

const peerCaretsField = StateField.define<{ carets: PeerCaret[]; decorations: DecorationSet }>({
    create: () => ({ carets: [], decorations: Decoration.none }),
    update(value, tr) {
        let carets = value.carets
        for (const effect of tr.effects) if (effect.is(setPeerCarets)) carets = effect.value
        if (carets !== value.carets) return { carets, decorations: caretDecorations(tr.state, carets) }
        // Mapped over this editor's edits until the host says again.
        if (tr.docChanged) {
            const mapped = carets.map((c) => ({ ...c, head: tr.changes.mapPos(c.head, 1), anchor: c.anchor === undefined ? undefined : tr.changes.mapPos(c.anchor, 1) }))
            return { carets: mapped, decorations: value.decorations.map(tr.changes) }
        }
        return value
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

/** A caret as drawn: where it is (line 1-based, column the characters
 *  before it on its line), the bar's box, and the x of the edge of the
 *  character it follows (or, at a line's start, precedes), measured with a
 *  DOM `Range` over the drawn text: a test compares the two. */
export interface DrawnPeerCaret {
    key: string
    head: number
    anchor: number
    line: number
    column: number
    rect: { x: number; y: number; width: number; height: number } | null
    charX: number | null
}

/** The x of the drawn character edge at `pos`: the right edge of the
 *  character before it on its line, else the left edge of the one after. */
export function charEdgeX(view: EditorView, pos: number): number | null {
    const line = view.state.doc.lineAt(pos)
    // The line's own text nodes, in order: not what a widget draws in it
    // (a caret's name tag, a suggestion's words), which a Range over the
    // positions would take in.
    const lineDom = [...view.contentDOM.querySelectorAll<HTMLElement>(':scope > .cm-line')].find((el) => {
        try {
            return view.posAtDOM(el, 0) === line.from
        } catch {
            return false
        }
    })
    if (!lineDom) return null
    const texts: Text[] = []
    const walker = document.createTreeWalker(lineDom, NodeFilter.SHOW_TEXT, {
        // A widget of the line's own (a host's editor around the code is
        // not editable either: only matches inside the line count).
        acceptNode: (n) => {
            const widget = n.parentElement?.closest('[contenteditable="false"], .cm-peer-caret, .cm-suggestion-ins, .cm-suggestion-controls')
            return widget && lineDom.contains(widget) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
        },
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text)
    /** The `k`-th character of the line (0-based) as a text node and offset. */
    const charAt = (k: number): [Text, number] | null => {
        for (const text of texts) {
            if (k < text.length) return [text, k]
            k -= text.length
        }
        return null
    }
    const edge = (k: number, side: 'left' | 'right') => {
        const at = charAt(k)
        if (!at) return null
        const range = document.createRange()
        range.setStart(at[0], at[1])
        range.setEnd(at[0], at[1] + 1)
        const rects = [...range.getClientRects()]
        const rect = side === 'right' ? rects[rects.length - 1] : rects[0]
        return rect ? rect[side] : null
    }
    const column = pos - line.from
    if (column > 0) return edge(column - 1, 'right')
    if (line.length > 0) return edge(0, 'left')
    return null
}

/** The carets drawn in `view` now, measured (see `DrawnPeerCaret`). */
export function peerCaretsOf(view: EditorView): DrawnPeerCaret[] {
    const value = view.state.field(peerCaretsField, false)
    if (!value) return []
    const parts = view.state.field(suggestionsField, false)?.suggestions ?? []
    return value.carets.filter((caret) => caret.caret !== false).map((caret) => {
        const el = view.dom.querySelector<HTMLElement>(`.cm-peer-caret[data-peer="${CSS.escape(caret.key)}"] .cm-peer-caret-bar`)
        const box = el?.getBoundingClientRect()
        const rect = box && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : null
        const placed = caret.inSuggestion ? placeInParts(parts, caret.inSuggestion) : null
        if (caret.inSuggestion && placed) {
            // Where it is in the code as the suggester has it: the line and
            // column the proposed text makes.
            const to = clamp(view.state, placed.part.to)
            const line = view.state.doc.lineAt(to)
            const before = (placed.part.insert ?? '').slice(0, placed.offset)
            const nl = before.lastIndexOf('\n')
            const lines = before.split('\n').length - 1
            return { key: caret.key, head: to, anchor: to, line: line.number + lines, column: nl >= 0 ? placed.offset - nl - 1 : to - line.from + placed.offset, rect, charX: el ? insertedEdgeX(el.parentElement!) ?? (placed.offset === 0 ? charEdgeX(view, to) : null) : null }
        }
        const head = clamp(view.state, caret.head)
        const anchor = caret.anchor === undefined ? head : clamp(view.state, caret.anchor)
        const line = view.state.doc.lineAt(head)
        return { key: caret.key, head, anchor, line: line.number, column: head - line.from, rect, charX: charEdgeX(view, head) }
    })
}

// ------------------------------------------------------------------------------
// Suggestions
// ------------------------------------------------------------------------------

/** A change someone proposes to this code. Positions are this editor's. */
export interface CodeSuggestion {
    /** Which suggestion (its widgets are kept while it stays the same). */
    id: string
    /** The code it replaces, struck (`from === to`: it only inserts). */
    from: number
    to: number
    /** What it proposes in its place, drawn after the struck text. */
    insert?: string
    /** Every line of the code is proposed (a new block), or removed. */
    lines?: 'inserted' | 'deleted'
    /** The suggester's own view of her pending change: `from`–`to` is
     *  the text she proposes, already in the code (tinted, not struck),
     *  and `insert` what she took out (struck, before it). */
    own?: boolean
    /** Set on its marks and widgets (a host's `data-suggestion`, `title`). */
    attributes?: Record<string, string>
    /** The host's controls (✓/×), drawn after the suggestion's end. */
    controls?: () => HTMLElement
    /** What the controls stand for: while it stays the same (and `id`), the
     *  controls drawn are kept, not made again (nothing flashes while the
     *  suggester types on, and a press in progress is not lost). A host's
     *  controls that look their suggestion up at the press may keep it the
     *  same across the suggestion's growth. Without it: `id` and the text. */
    controlsKey?: string
}

/** The suggestions to draw, all at once. */
export const setCodeSuggestions = StateEffect.define<CodeSuggestion[]>()

/** A caret drawn inside proposed text: its element (as `PeerCaretWidget`'s). */
function caretElement(caret: PeerCaret): HTMLElement {
    const dom = document.createElement('span')
    dom.className = 'cm-peer-caret'
    dom.dataset.peer = caret.key
    for (const [name, value] of Object.entries(caret.attributes ?? {})) dom.setAttribute(name, value)
    const bar = document.createElement('span')
    bar.className = 'cm-peer-caret-bar'
    const tag = document.createElement('span')
    tag.className = 'cm-peer-caret-name'
    tag.textContent = caret.name
    dom.append(bar, tag)
    return dom
}

/** The x of the right edge of the proposed character before a caret drawn
 *  in proposed text (`caret` its element), or of the left edge of the one
 *  after it at a piece's start; null with neither. */
function insertedEdgeX(caret: HTMLElement): number | null {
    const edge = (node: Node | null, side: 'left' | 'right') => {
        if (!node || node.nodeType !== 3 || !node.textContent) return null
        const range = document.createRange()
        const at = side === 'right' ? node.textContent.length - 1 : 0
        range.setStart(node, at)
        range.setEnd(node, at + 1)
        const rects = [...range.getClientRects()]
        const rect = side === 'right' ? rects[rects.length - 1] : rects[0]
        return rect ? rect[side] : null
    }
    return edge(caret.previousSibling, 'right') ?? edge(caret.nextSibling, 'left')
}

/** What a suggester took out of the code, struck where it stood (her own
 *  view: `CodeSuggestion.own`). Newlines drawn as `⏎`: it stands inline. */
class StruckWidget extends WidgetType {
    constructor(readonly id: string, readonly text: string, readonly attributes: Record<string, string>) {
        super()
    }
    eq(other: StruckWidget) {
        return other.id === this.id && other.text === this.text && JSON.stringify(other.attributes) === JSON.stringify(this.attributes)
    }
    toDOM() {
        const dom = document.createElement('span')
        dom.className = 'cm-suggestion-del'
        for (const [name, value] of Object.entries(this.attributes)) dom.setAttribute(name, value)
        dom.textContent = this.text.replace(/\n/g, '⏎')
        return dom
    }
    ignoreEvent() {
        return false
    }
}

/** One line's worth of a suggestion's proposed text (the text up to a
 *  newline, or after one), with the carets standing in it. The first is
 *  drawn inline where the text goes; each after a newline as a line of its
 *  own under it (a block widget, classed as a line), so proposed lines
 *  read as lines. */
class PieceWidget extends WidgetType {
    constructor(readonly id: string, readonly text: string, readonly carets: { caret: PeerCaret; offset: number }[], readonly attributes: Record<string, string>, readonly block: boolean) {
        super()
    }
    get estimatedHeight() {
        return this.block ? 20 : -1
    }
    private signature() {
        return JSON.stringify([this.id, this.text, this.block, this.attributes, this.carets.map(({ caret, offset }) => [caret.key, caret.name, caret.attributes, offset])])
    }
    eq(other: PieceWidget) {
        return other.signature() === this.signature()
    }
    private fill(dom: HTMLElement) {
        dom.className = this.block ? 'cm-line cm-suggestion-ins-line' : 'cm-suggestion-ins'
        for (const [name, value] of Object.entries(this.attributes)) dom.setAttribute(name, value)
        const pieces: Node[] = []
        let at = 0
        for (const { caret, offset } of [...this.carets].sort((a, b) => a.offset - b.offset)) {
            if (offset > at) pieces.push(document.createTextNode(this.text.slice(at, offset)))
            pieces.push(caretElement(caret))
            at = Math.max(at, offset)
        }
        if (at < this.text.length || pieces.length === 0) pieces.push(document.createTextNode(this.text.slice(at)))
        if (this.block) {
            // The words of a proposed line, tinted as inline ones are.
            const words = document.createElement('span')
            words.className = 'cm-suggestion-ins'
            words.append(...pieces)
            dom.replaceChildren(words)
        } else dom.replaceChildren(...pieces)
    }
    toDOM() {
        const dom = document.createElement(this.block ? 'div' : 'span')
        this.fill(dom)
        return dom
    }
    // The words grew, or a caret moved in them: the same element, filled again.
    updateDOM(dom: HTMLElement) {
        if (dom.tagName !== (this.block ? 'DIV' : 'SPAN')) return false
        this.fill(dom)
        return true
    }
    ignoreEvent() {
        return true
    }
}

/** Where a caret after `offset` proposed characters of suggestion `id`
 *  stands: which part (in order) and how far into its text. */
function placeInParts(suggestions: CodeSuggestion[], where: { id: string; offset: number }): { part: CodeSuggestion; offset: number } | null {
    const parts = suggestions.filter((s) => s.id === where.id && s.insert).sort((a, b) => a.to - b.to)
    let left = Math.max(0, where.offset)
    for (const [i, part] of parts.entries()) {
        const length = part.insert!.length
        if (left <= length || i === parts.length - 1) return { part, offset: Math.min(left, length) }
        left -= length
    }
    return null
}

class ControlsWidget extends WidgetType {
    constructor(readonly suggestion: CodeSuggestion, readonly signature: string) {
        super()
    }
    eq(other: ControlsWidget) {
        return other.signature === this.signature
    }
    toDOM() {
        const slot = document.createElement('span')
        slot.className = 'cm-suggestion-controls'
        const controls = this.suggestion.controls?.()
        if (controls) slot.append(controls)
        return slot
    }
    // The host's buttons take their own presses.
    ignoreEvent() {
        return true
    }
}

const controlsSignature = (s: CodeSuggestion) => s.controlsKey ?? `${s.id}:${s.from}:${s.to}:${s.insert ?? ''}:${s.lines ?? ''}:${s.own ? 'own' : ''}`

function suggestionDecorations(state: EditorState, suggestions: CodeSuggestion[]): DecorationSet {
    const ranges: Range<Decoration>[] = []
    // Carets standing in proposed text, by the part and offset they are in.
    const carets = state.field(peerCaretsField, false)?.carets ?? []
    const held = new Map<CodeSuggestion, { caret: PeerCaret; offset: number }[]>()
    for (const caret of carets) {
        if (!caret.inSuggestion) continue
        const placed = placeInParts(suggestions, caret.inSuggestion)
        if (!placed) continue
        if (!held.has(placed.part)) held.set(placed.part, [])
        held.get(placed.part)!.push({ caret, offset: placed.offset })
    }
    for (const s of suggestions) {
        const attributes = s.attributes ?? {}
        if (s.lines) {
            const cls = s.lines === 'inserted' ? 'cm-suggestion-line-ins' : 'cm-suggestion-line-del'
            for (let n = 1; n <= state.doc.lines; n++) ranges.push(Decoration.line({ class: cls, attributes }).range(state.doc.line(n).from))
        }
        const from = clamp(state, s.from)
        const to = clamp(state, Math.max(s.from, s.to))
        if (s.own) {
            // Hers: what she typed is the code's own text, tinted; what she
            // took out stands struck before it.
            if (to > from) ranges.push(Decoration.mark({ class: 'cm-suggestion-ins', attributes }).range(from, to))
            if (s.insert) ranges.push(Decoration.widget({ widget: new StruckWidget(s.id, s.insert, attributes), side: -1 }).range(from))
            if (s.controls) ranges.push(Decoration.widget({ widget: new ControlsWidget(s, controlsSignature(s)), side: 2 }).range(s.lines ? state.doc.length : to))
            continue
        }
        if (to > from) ranges.push(Decoration.mark({ class: 'cm-suggestion-del', attributes }).range(from, to))
        if (s.insert) {
            // Each line of it as a line: the first where it goes, the
            // others under the line it goes in.
            const segments = s.insert.split('\n')
            const here = held.get(s) ?? []
            let start = 0
            segments.forEach((text, k) => {
                const end = start + text.length
                const inPiece = here.filter(({ offset }) => offset >= start && offset <= end && (k === segments.length - 1 || offset < end + 1)).map(({ caret, offset }) => ({ caret, offset: offset - start }))
                const widget = new PieceWidget(s.id, text, inPiece, attributes, k > 0)
                if (k === 0) ranges.push(Decoration.widget({ widget, side: 1 }).range(to))
                else ranges.push(Decoration.widget({ widget, side: 1 + k, block: true }).range(state.doc.lineAt(to).to))
                start = end + 1
            })
        }
        if (s.controls) {
            // After the suggestion: its insertion's end, or the whole code's
            // end for a block proposed or removed.
            // A proposed text of several lines: at the end of the line it goes
            // in (its own lines are blocks under it, where none can stand).
            const at = s.lines ? state.doc.length : s.insert?.includes('\n') ? state.doc.lineAt(to).to : to
            ranges.push(Decoration.widget({ widget: new ControlsWidget(s, controlsSignature(s)), side: s.insert?.includes('\n') ? 0 : 2 }).range(at))
        }
    }
    return Decoration.set(ranges, true)
}

const suggestionsField = StateField.define<{ suggestions: CodeSuggestion[]; decorations: DecorationSet; revision: number }>({
    create: () => ({ suggestions: [], decorations: Decoration.none, revision: 0 }),
    update(value, tr) {
        let next = value.suggestions
        for (const effect of tr.effects) if (effect.is(setCodeSuggestions)) next = effect.value
        // Carets in proposed text are drawn by it: new carets, drawn again.
        if (next !== value.suggestions || tr.effects.some((e) => e.is(setPeerCarets))) {
            // A new list: the controls whose `controlsKey` (or content) is
            // the same stay the elements drawn (ControlsWidget.eq).
            return { suggestions: next, decorations: suggestionDecorations(tr.state, next), revision: value.revision + 1 }
        }
        if (tr.docChanged) return { ...value, decorations: value.decorations.map(tr.changes) }
        return value
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

/** The suggestions drawn in `view` (tests, a host's keys). */
export const codeSuggestionsOf = (view: EditorView): CodeSuggestion[] => view.state.field(suggestionsField, false)?.suggestions ?? []

// ------------------------------------------------------------------------------
// The extension and its base look
// ------------------------------------------------------------------------------

const collabTheme = EditorView.baseTheme({
    // The caret: an empty inline box; its bar and tag drawn out of the flow
    // and out of the pointer's way, so a click where it stands lands in the
    // text (an inline-block there took the native caret).
    '.cm-peer-caret': { position: 'relative', display: 'inline', width: '0', userSelect: 'none', pointerEvents: 'none' },
    '.cm-peer-caret-bar': { position: 'absolute', left: '-1px', top: '0', bottom: '0', height: '1.2em', width: '2px', background: 'var(--cm-peer-color, currentColor)' },
    '.cm-peer-caret-name': {
        position: 'absolute',
        left: '-1px',
        bottom: '1.2em',
        padding: '0 3px',
        fontSize: '10px',
        lineHeight: '14px',
        whiteSpace: 'nowrap',
        color: 'var(--cm-peer-name-color, white)',
        background: 'var(--cm-peer-color, currentColor)',
        borderRadius: '2px 2px 2px 0',
    },
    // On the first line the tag would stand over the scroller's top edge,
    // which clips it: under the line instead.
    '.cm-content > .cm-line:first-child .cm-peer-caret-name': { bottom: 'auto', top: '1.2em', borderRadius: '0 2px 2px 2px' },
    '.cm-peer-selection': { background: 'var(--cm-peer-selection, rgba(127, 127, 127, 0.25))' },
    '.cm-suggestion-del': { textDecoration: 'line-through', color: 'var(--cm-suggestion-del-color, inherit)' },
    '.cm-suggestion-ins': { background: 'var(--cm-suggestion-ins-bg, rgba(127, 127, 127, 0.2))', userSelect: 'none' },
    '.cm-suggestion-line-ins': { background: 'var(--cm-suggestion-ins-bg, rgba(127, 127, 127, 0.12))' },
    '.cm-suggestion-line-del': { textDecoration: 'line-through' },
    '.cm-suggestion-ins-line': { userSelect: 'none' },
    '.cm-suggestion-controls': { display: 'inline-block', marginLeft: '6px', verticalAlign: 'middle' },
})

/** Peer carets and suggestions (part of `codeblock()`; a plain CodeMirror
 *  host adds it itself). */
export function collab(): Extension {
    return [peerCaretsField, suggestionsField, collabTheme]
}
