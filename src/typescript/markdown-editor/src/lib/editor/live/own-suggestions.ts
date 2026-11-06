// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { covers } from '@joinezco/vault'
import { shareOf, viewOf } from './share'
import type { LiveStorage } from './live'
import { CLOSE_ICON, stroke, svg } from '../ui/icons'
import { hashOf, suggestionSerializer, suggestionsKey } from './workspace'
import { liveSessionKey } from './sync-plugin'
import { CODE_SUGGESTION, type CodeSuggestionSpec } from '../extensions/code-inner'

// ==============================================================================
// A suggester's own pending changes, as she sees them
// ==============================================================================
//
// A commenter's changes are in her own document (sync-plugin.ts: made here,
// or read back from her sidecar on a return), and held as suggestions by
// everyone else. She sees them the way the others do, from the first key:
// what she adds tinted as a suggestion, what she takes out struck where it
// stood, every stretch of them with a × that withdraws it. They are drawn
// against the note as the others have it, the document without her
// pending changes (`LiveSession.pendingBase`), compared with the editor's
// document at every transaction (what she types before it becomes a change
// is pending too). Until m5 the marking came from the authorship index
// (`authorsBetween`), only once a pause had made a change, insertions only;
// and on a return to the note her changes were read back as held
// suggestions of someone else's, drawn as widgets (item 1).
//
// A stretch is a run of her changes with none of the note's own words
// between them (adjacent blocks, a deletion and the insertion beside it):
// one × each, at the stretch's end.

type OwnState = { set: DecorationSet; stretches: OwnStretch[]; last?: { from: number; to: number } | null; rebase?: number | null }
const ownKey = new PluginKey<OwnState>('liveOwnSuggestions')

/** One difference between the note as the others have it (`base`) and as
 *  she has it: `baseFrom`–`baseTo` of the base replaced by `from`–`to` of
 *  hers; `block` when whole blocks (of one parent) are replaced. */
export interface OwnRun {
    from: number
    to: number
    baseFrom: number
    baseTo: number
    block: boolean
}

/** Runs with none of the note's own words between them. */
export interface OwnStretch {
    runs: OwnRun[]
    from: number
    to: number
}

// ------------------------------------------------------------------------------
// The difference, as structure
// ------------------------------------------------------------------------------

const FENCE = 'ezcodeBlock'

/** A textblock's content as tokens of one position each: a character with
 *  its marks, or an inline node. */
function tokens(block: PMNode): string[] {
    const out: string[] = []
    block.forEach((child) => {
        if (child.isText) {
            const marks = child.marks.map((mark) => `${mark.type.name}${JSON.stringify(mark.attrs)}`).join('|')
            for (let i = 0; i < child.text!.length; i++) out.push(`${marks}\u0001${child.text![i]}`)
        } else out.push(`\u0000${JSON.stringify(child.toJSON())}`)
    })
    return out
}

/** Where token lists `a` and `b` differ, as runs of `a` replaced by runs of
 *  `b` (a longest common subsequence, past their common ends; one run for
 *  the whole middle when it is too long to compare that way). */
function tokenDiff(a: string[], b: string[]): { aFrom: number; aTo: number; bFrom: number; bTo: number }[] {
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) start++
    let endA = a.length
    let endB = b.length
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--
        endB--
    }
    if (start === endA && start === endB) return []
    const n = endA - start
    const m = endB - start
    if (n * m > 250_000) return [{ aFrom: start, aTo: endA, bFrom: start, bTo: endB }]
    const table: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = a[start + i] === b[start + j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    const runs: { aFrom: number; aTo: number; bFrom: number; bTo: number }[] = []
    let open: (typeof runs)[number] | null = null
    let i = 0
    let j = 0
    while (i < n || j < m) {
        if (i < n && j < m && a[start + i] === b[start + j]) {
            if (open) runs.push(open)
            open = null
            i++
            j++
        } else if (j < m && (i === n || table[i][j + 1] >= table[i + 1][j])) {
            open ??= { aFrom: start + i, aTo: start + i, bFrom: start + j, bTo: start + j }
            open.bTo = start + ++j
        } else {
            open ??= { aFrom: start + i, aTo: start + i, bFrom: start + j, bTo: start + j }
            open.aTo = start + ++i
        }
    }
    if (open) runs.push(open)
    return runs
}

/** Whether two blocks are compared inside (the same kind, attributes and
 *  all) rather than replaced whole. A fence too: its runs are drawn by its
 *  code block (`codeSuggestion` specs, below). */
const pairable = (a: PMNode, b: PMNode) => !a.isLeaf && a.sameMarkup(b)

/**
 * The runs where `doc` differs from `base`, block by block from the top:
 * equal children at either end set aside, the children that pair at
 * either end of the rest compared inside, what is left replaced whole.
 * `offA`/`offB`: where `a`'s and `b`'s content start.
 */
function diffInto(a: PMNode, b: PMNode, offA: number, offB: number, out: OwnRun[]): void {
    if (a.isTextblock && b.isTextblock) {
        // Runs a few equal characters apart are one: a replacement's
        // subsequence matches ("text." under "words and then more" keeps
        // its t, e) would cut it into pieces, each a stretch of its own,
        // where the others see one suggestion (their grouping diffs the
        // stretch from its ends). Apart by a word or more: two.
        const ta = tokens(a)
        const runs = tokenDiff(ta, tokens(b))
        const merged: typeof runs = []
        for (const run of runs) {
            const last = merged[merged.length - 1]
            const gap = last ? ta.slice(last.aTo, run.aFrom).map((token) => token.slice(token.indexOf('\u0001') + 1)).join('') : ''
            if (last && (gap.length <= 3 || !/\s/.test(gap))) {
                last.aTo = run.aTo
                last.bTo = run.bTo
            } else merged.push({ ...run })
        }
        for (const run of merged) out.push({ baseFrom: offA + run.aFrom, baseTo: offA + run.aTo, from: offB + run.bFrom, to: offB + run.bTo, block: false })
        return
    }
    const ac: PMNode[] = []
    const bc: PMNode[] = []
    a.forEach((child) => ac.push(child))
    b.forEach((child) => bc.push(child))
    let s = 0
    let posA = offA
    let posB = offB
    while (s < ac.length && s < bc.length && ac[s].eq(bc[s])) {
        posA += ac[s].nodeSize
        posB += bc[s].nodeSize
        s++
    }
    let ea = ac.length
    let eb = bc.length
    let endA = offA + a.content.size
    let endB = offB + b.content.size
    while (ea > s && eb > s && ac[ea - 1].eq(bc[eb - 1])) {
        ea--
        eb--
        endA -= ac[ea].nodeSize
        endB -= bc[eb].nodeSize
    }
    while (s < ea && s < eb && pairable(ac[s], bc[s])) {
        if (!ac[s].eq(bc[s])) diffInto(ac[s], bc[s], posA + 1, posB + 1, out)
        posA += ac[s].nodeSize
        posB += bc[s].nodeSize
        s++
    }
    const tail: OwnRun[] = []
    while (ea > s && eb > s && pairable(ac[ea - 1], bc[eb - 1])) {
        ea--
        eb--
        endA -= ac[ea].nodeSize
        endB -= bc[eb].nodeSize
        if (!ac[ea].eq(bc[eb])) {
            const inner: OwnRun[] = []
            diffInto(ac[ea], bc[eb], endA + 1, endB + 1, inner)
            tail.unshift(...inner)
        }
    }
    if (s < ea || s < eb) out.push({ baseFrom: posA, baseTo: endA, from: posB, to: endB, block: true })
    out.push(...tail)
}

/** Where her note differs from the others' (`base`), in her note's order. */
export function ownRuns(base: PMNode, doc: PMNode): OwnRun[] {
    const out: OwnRun[] = []
    diffInto(base, doc, 0, 0, out)
    return out
}

/** The runs in stretches: those with only blank text of hers between. */
export function ownStretches(runs: OwnRun[], doc: PMNode): OwnStretch[] {
    const out: OwnStretch[] = []
    for (const run of runs) {
        const last = out[out.length - 1]
        if (last && run.from >= last.to && doc.textBetween(last.to, run.from, '\n', ' ').trim() === '') {
            last.runs.push(run)
            last.to = Math.max(last.to, run.to)
        } else out.push({ runs: [run], from: run.from, to: run.to })
    }
    return out
}

// ------------------------------------------------------------------------------
// Drawn
// ------------------------------------------------------------------------------

/** Whether this editor is a suggester's: in a share it may only comment on. */
function suggesting(editor: Editor, storage: LiveStorage): boolean {
    const share = shareOf(editor)?.state?.share
    return !!storage.session && !!share && !covers(share.role, 'contribute') && covers(share.role, 'comment')
}

function draw(editor: Editor, storage: LiveStorage, state: EditorState, typed: boolean): { set: DecorationSet; stretches: OwnStretch[] } {
    const empty = { set: DecorationSet.empty, stretches: [] as OwnStretch[] }
    const session = storage.session
    if (!session || !suggesting(editor, storage)) return empty
    // Her first key is an edit the session has not taken yet (it reads the
    // state after this): pending already.
    if (!typed && !session.hasPendingOwn()) return empty
    const base = session.pendingBase()
    if (!base) return empty
    const doc = state.doc
    let runs: OwnRun[]
    try {
        runs = ownRuns(base, doc)
    } catch {
        return empty
    }
    if (runs.length === 0) return empty
    const stretches = ownStretches(runs, doc)
    const serializer = suggestionSerializer(state.schema, [], editor)
    const decorations: Decoration[] = []
    const title = 'Your suggestion · pending'
    for (const [n, stretch] of stretches.entries()) {
        const control = () => withdrawControl(viewOf(editor)!, editor, storage, n, stretches.length)
        // The stretch's × drawn in a code window already (its last run in
        // a fence, or a fence its last block).
        let controlsInCode = false
        for (const [i, run] of stretch.runs.entries()) {
            const last = i === stretch.runs.length - 1
            // Not in the front matter: its text is the editor's own code
            // view's, hidden at rest by decorations of its own
            // (front-matter-view.ts), and a decoration of hers there put
            // Firefox's caret before the newline she had just typed
            // (accept-c-suggest-front-matter). TODO: mark her pending
            // properties on its resting line.
            if (!run.block && doc.resolve(run.from).parent.type.name === 'frontMatter') {
                if (last) controlsInCode = true
                continue
            }
            // Inside a fence: drawn by its code block (ProseMirror draws
            // nothing in a node view without content): her text tinted, what
            // she took out struck before it, the × after her last run.
            if (!run.block && doc.resolve(run.from).parent.type.name === FENCE) {
                const removed = base.textBetween(run.baseFrom, run.baseTo)
                const signature = `own-${n}-${i}-${hashOf(removed)}-${run.to - run.from}-${last ? stretches.length : ''}`
                const spec: CodeSuggestionSpec = { id: `own-${n}-${i}`, length: run.to - run.from, ...(removed ? { insert: removed } : {}), own: true, attributes: { title }, controls: last ? control : undefined, controlsKey: `own-ctl-${n}-${stretches.length}`, signature }
                decorations.push(Decoration.widget(run.to, () => document.createElement('span'), { side: 1, key: `code-${signature}`, ignoreSelection: true, [CODE_SUGGESTION]: spec }))
                if (last) controlsInCode = true
                continue
            }
            // What she takes out, struck where it stood (before what she
            // puts there).
            if (run.baseTo > run.baseFrom) {
                const removed = base.slice(run.baseFrom, run.baseTo)
                const key = `own-del-${run.block ? 'b' : 'i'}-${hashOf(JSON.stringify(removed.content.toJSON()))}`
                decorations.push(Decoration.widget(run.from, () => {
                    if (!run.block) {
                        const span = document.createElement('span')
                        span.className = 'ezco-mde-suggestion-del is-own'
                        span.contentEditable = 'false'
                        span.title = title
                        span.textContent = base.textBetween(run.baseFrom, run.baseTo, '\n', ' ')
                        return span
                    }
                    const wrap = document.createElement('div')
                    wrap.className = 'ezco-mde-suggestion-own-struck'
                    wrap.contentEditable = 'false'
                    removed.content.forEach((node) => {
                        const dom = serializer.serializeNode(node) as HTMLElement
                        dom.classList.add('ezco-mde-suggestion-del', 'is-block', 'is-own')
                        dom.title = title
                        wrap.append(dom)
                    })
                    return wrap
                }, { side: -1, key, ignoreSelection: true, stopEvent: () => true }))
            }
            // What she puts in, tinted as a suggestion.
            if (run.to > run.from) {
                if (!run.block) decorations.push(Decoration.inline(run.from, run.to, { class: 'ezco-mde-suggestion-pending', title }))
                else
                    doc.nodesBetween(run.from, run.to, (node, pos) => {
                        if (pos < run.from) return true
                        if (pos + node.nodeSize > run.to) return false
                        if (node.type.name !== FENCE) {
                            decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'ezco-mde-suggestion-pending is-block', title }))
                            return true
                        }
                        // A fence she adds: every line of it tinted by its
                        // code block, the × after its code when it ends the
                        // stretch.
                        const ends = last && pos + node.nodeSize === run.to
                        const signature = `own-${n}-${i}-${pos}-fence-${ends ? stretches.length : ''}`
                        const spec: CodeSuggestionSpec = { id: `own-${n}-${i}-${pos}`, length: 0, lines: 'inserted', own: true, attributes: { title }, controls: ends ? control : undefined, controlsKey: `own-ctl-${n}-${stretches.length}`, signature }
                        decorations.push(Decoration.widget(pos + 1 + node.content.size, () => document.createElement('span'), { side: 1, key: `code-${signature}`, ignoreSelection: true, [CODE_SUGGESTION]: spec }))
                        if (ends) controlsInCode = true
                        return false
                    })
            }
            if (!last || controlsInCode) continue
            // The stretch's ×: at its end, in the last textblock it reaches
            // (a widget between blocks would stand on a line of its own).
            let at = stretch.to
            const $end = doc.resolve(Math.min(at, doc.content.size))
            if (!$end.parent.isTextblock) {
                const before = $end.nodeBefore
                if (before && before.type.name !== FENCE) {
                    let end: number | null = null
                    before.descendants((child, offset) => {
                        if (child.isTextblock) end = $end.pos - before.nodeSize + 1 + offset + child.nodeSize - 1
                        return !child.isTextblock
                    })
                    if (before.isTextblock) end = $end.pos - 1
                    if (end !== null) at = end
                }
            }
            decorations.push(Decoration.widget(at, (view) => withdrawControl(view, editor, storage, n, stretches.length), { side: 2, key: `own-ctl-${n}-${stretches.length}`, ignoreSelection: true, stopEvent: () => true }))
        }
    }
    return { set: DecorationSet.create(doc, decorations), stretches }
}

/** Two small crosses: every pending suggestion of hers. */
const WITHDRAW_ALL_ICON = svg(`<path ${stroke} stroke-width="1.4" d="M2.5 4.5l5 5M7.5 4.5l-5 5M8.5 6.5l5 5M13.5 6.5l-5 5"/>`)

/** A stretch's ×: withdraws it (the stretch it is drawn for, found again
 *  at the press); with more than one stretch, beside it the "all" glyph,
 *  every one. ←/→ between them, ↑ or Escape back to the note. */
function withdrawControl(view: EditorView, editor: Editor, storage: LiveStorage, index: number, count: number): HTMLElement {
    const dom = document.createElement('span')
    // Its own class, not the contributor's controls' (`ezco-mde-suggestion-
    // controls`): the same look (styles.ts), told apart by tests and hosts.
    dom.className = 'ezco-mde-suggestion-withdraw'
    dom.contentEditable = 'false'
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ezco-mde-suggestion-button is-reject is-withdraw'
    b.innerHTML = CLOSE_ICON
    const label = 'Withdraw this suggestion'
    b.title = label
    b.setAttribute('aria-label', label)
    b.addEventListener('mousedown', (event) => event.preventDefault())
    b.addEventListener('click', () => {
        withdrawSuggestions(editor, storage, (_, i) => i === index)
        view.focus()
    })
    dom.append(b)
    if (count > 1) {
        const all = document.createElement('button')
        all.type = 'button'
        all.className = 'ezco-mde-suggestion-button is-reject is-withdraw-all'
        all.innerHTML = WITHDRAW_ALL_ICON
        const allLabel = `Withdraw all ${count} of your suggestions`
        all.title = allLabel
        all.setAttribute('aria-label', allLabel)
        all.addEventListener('mousedown', (event) => event.preventDefault())
        all.addEventListener('click', () => {
            withdrawAll(editor, storage)
            view.focus()
        })
        dom.append(all)
    }
    dom.addEventListener('keydown', (event) => {
        const buttons = [...dom.querySelectorAll('button')]
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && buttons.length > 1) {
            event.preventDefault()
            buttons[(at + 1) % buttons.length].focus()
        } else if (event.key === 'ArrowUp' || event.key === 'Escape') {
            event.preventDefault()
            view.focus()
        }
    })
    return dom
}

// ------------------------------------------------------------------------------
// Withdrawn
// ------------------------------------------------------------------------------

/**
 * Withdraw her pending stretches `pick` chooses: every pending change of
 * hers leaves (sync-plugin's `withdrawOwn`, which tells the others), and
 * the stretches she keeps are made again on top, one change per stretch,
 * from the note's end, and the one holding `last` (a position of her note)
 * made last. Whether anything was withdrawn.
 *
 * `rebase`: nothing withdrawn, every stretch made again (below, `last`
 * the one she is editing).
 */
export function withdrawSuggestions(editor: Editor, storage: LiveStorage, pick: (stretch: OwnStretch, index: number) => boolean, { rebase = false, last = null }: { rebase?: boolean; last?: number | null } = {}): boolean {
    const session = storage.session
    const view = viewOf(editor)
    if (!session || !view) return false
    void session.flush()
    const base = session.pendingBase()
    if (!base) return false
    const doc = view.state.doc
    const stretches = ownStretches(ownRuns(base, doc), doc)
    const out = stretches.filter((stretch, i) => pick(stretch, i))
    if (out.length === 0 && !rebase) return false
    if (stretches.length === 0) return false
    // What she keeps: her note with the chosen stretches put back as the
    // others have it.
    const revert = view.state.tr
    for (const run of out.flatMap((stretch) => stretch.runs).sort((x, y) => y.from - x.from)) revert.replace(run.from, run.to, base.slice(run.baseFrom, run.baseTo))
    const kept = revert.doc
    const { anchor, head } = view.state.selection
    const caret = { anchor: revert.mapping.map(anchor), head: revert.mapping.map(head) }
    const keptLast = last === null ? null : revert.mapping.map(last)
    if (!session.withdrawOwn()) return false
    // Typed again, a change per stretch: from the note's end (each one's
    // positions stand while those after it go in), the one being edited
    // last, so her next keys touch the stretch of her last change (the
    // others' grouping: workspace.ts, `suggestionGroups`).
    const now = view.state.doc
    const again = ownStretches(ownRuns(now, kept), kept).reverse()
    const editing = keptLast === null ? -1 : again.findIndex((stretch) => stretch.from <= keptLast && stretch.to >= keptLast)
    if (editing >= 0) again.push(...again.splice(editing, 1))
    const mapping = new Mapping()
    // Recorded as made again (sync-plugin's `rebases`): taken out in turn if
    // an acceptance of what was withdrawn comes back.
    session.recreating = true
    try {
        for (const stretch of again) {
            const tr = view.state.tr
            for (const run of [...stretch.runs].reverse()) tr.replace(mapping.map(run.baseFrom, 1), mapping.map(run.baseTo, -1), kept.slice(run.from, run.to))
            mapping.appendMapping(tr.mapping)
            view.dispatch(tr.setMeta('addToHistory', false))
            void session.flush()
        }
    } finally {
        session.recreating = false
    }
    const size = view.state.doc.content.size
    try {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(caret.anchor, size), Math.min(caret.head, size))).setMeta('addToHistory', false))
    } catch {
        // (not a place for a caret: it stays where the last edit left it)
    }
    return true
}

/** Her pending stretches drawn now (the palette's commands ask). */
export function ownStretchesOf(editor: Editor): OwnStretch[] {
    const view = viewOf(editor)
    return view ? (ownKey.getState(view.state)?.stretches ?? []) : []
}

/** Withdraw every pending suggestion of hers. */
export const withdrawAll = (editor: Editor, storage: LiveStorage) => withdrawSuggestions(editor, storage, () => true)

/** Withdraw those the selection touches. */
export function withdrawSelected(editor: Editor, storage: LiveStorage): boolean {
    const { from, to } = editor.state.selection
    return withdrawSuggestions(editor, storage, (stretch) => stretch.from <= to && stretch.to >= from)
}

/**
 * The plugin. Besides drawing, it keeps which stretch her last edit was in.
 * The others group her changes by chain and place (workspace.ts): a change
 * that does not touch the stretch of the change before it starts a new
 * suggestion, measured against the note as the earlier ones left it. An
 * edit of an earlier stretch of hers (Backspace over words she suggested
 * before typing elsewhere) was then drawn as a suggestion of its own,
 * deleting words the others' note does not have, and her first stretch
 * stayed as it was. So, when she edits a stretch other than the last one,
 * her pending stretches are made again (`withdrawSuggestions` with
 * `rebase`), the one she edits last: each stretch one suggestion again.
 */
export function ownSuggestionsPlugin(editor: Editor, storage: LiveStorage): Plugin {
    // Drawn again at every edit (hers are pending as she types) and at
    // every session update (a change of hers made, an acceptance).
    const redraws = (tr: Transaction) => tr.docChanged || !!tr.getMeta(suggestionsKey)
    type State = { set: DecorationSet; stretches: OwnStretch[]; last: { from: number; to: number } | null; rebase: number | null; session?: unknown }
    let rebasing = false
    return new Plugin<State>({
        key: ownKey,
        state: {
            init: (): State => ({ set: DecorationSet.empty, stretches: [], last: null, rebase: null }),
            apply: (tr, value, _old, state): State => {
                const typed = tr.docChanged && !tr.getMeta(liveSessionKey)
                if (!redraws(tr)) return value
                const drawnNow = draw(editor, storage, state, typed)
                // Which stretch her last change was in is this session's
                // knowledge: after a return (or a reload) it is unknown, and
                // the first edit of a stretch of hers rebases them all
                // (accept-suggest-1-vault-return-*: deleting by hand an
                // earlier word after a return left the host offering it).
                const sameSession = value.session === storage.session
                let last = sameSession && value.last ? { from: tr.mapping.map(value.last.from, -1), to: tr.mapping.map(value.last.to, 1) } : null
                let rebase: number | null = null
                if (typed && drawnNow.stretches.length > 0) {
                    // Where this edit is, in the note after it.
                    let from = Infinity
                    let to = -Infinity
                    tr.mapping.maps.forEach((map, i) => map.forEach((_a, _b, start, end) => {
                        const rest = tr.mapping.slice(i + 1)
                        from = Math.min(from, rest.map(start, -1))
                        to = Math.max(to, rest.map(end, 1))
                    }))
                    if (from <= to) {
                        const touched = drawnNow.stretches.find((stretch) => stretch.from <= to && stretch.to >= from)
                        const lastStretch = last && drawnNow.stretches.find((stretch) => stretch.from <= last!.to && stretch.to >= last!.from)
                        // A stretch that was there before this edit (a new
                        // place is a new suggestion, which the grouping
                        // takes as it is).
                        const earlier = value.stretches.some((stretch) => tr.mapping.map(stretch.from, -1) <= to && tr.mapping.map(stretch.to, 1) >= from)
                        // (Her stretches made again are edits too: the last
                        // one made is the one she was editing.)
                        if (!rebasing && earlier && touched && (lastStretch ? touched !== lastStretch : drawnNow.stretches.length > 1)) rebase = from
                        last = touched ? { from: touched.from, to: touched.to } : { from, to }
                    }
                }
                return { ...drawnNow, last, rebase, session: storage.session }
            },
        },
        view: () => ({
            update: (view) => {
                const at = ownKey.getState(view.state)?.rebase
                if (at === null || at === undefined || rebasing) return
                // After this update (the session has taken the edit): not
                // from inside the view's own update.
                rebasing = true
                queueMicrotask(() => {
                    try {
                        withdrawSuggestions(editor, storage, () => false, { rebase: true, last: at })
                    } finally {
                        rebasing = false
                    }
                })
            },
        }),
        props: {
            decorations: (state) => ownKey.getState(state)?.set,
        },
    })
}
