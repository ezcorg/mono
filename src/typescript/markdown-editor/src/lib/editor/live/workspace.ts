// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { covers } from '@joinezco/vault'
import { decodeChange } from '@automerge/automerge/slim'
import { settingsOf } from '../settings'
import { shareOf, viewOf } from './share'
import { liveTiming } from '../link-preview/extension'
import { hueOf, setPresent, type LiveStorage } from './live'
import { consentTo, freeCopyName, writablePath } from './fence-files'
import type { LivePort, LiveSession, RejectionNotice } from './sync-plugin'
import { DOMSerializer, Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model'
import { conflictCopyName } from '@joinezco/storage'
import { persistenceOf } from '../extensions/filesystem'
import { namesNote } from '../extensions/self-fence'
import { CHECK_ICON, CLOSE_ICON } from '../ui/icons'
import { ContextMenu, type ContextMenuEntry } from '../ui/context-menu'
import { menuPopover, type Popover } from '../ui/popover'
import { katexRenderer, type MathRenderer } from '../extensions/math'
import { ownLineCard, ownLineUrl, quietCard } from '../extensions/rich-embeds'
import { calloutIcon, calloutType } from '../extensions/callout'
import { CODE_PEER, CODE_SUGGESTION, type CodePeerSpec, type CodeSuggestionSpec } from '../extensions/code-inner'
import { showHeldCaret, suggestedWindow, updateSuggestedWindow, type WindowArgs } from './suggested-code'

// ==============================================================================
// Suggestions as a workspace, and the others' carets
// ==============================================================================
//
// A commenter's change is held beside the document (sync-plugin.ts). Here it
// is shown in the note, as a workspace (§5's Apply and Discard): what it
// deletes struck through, what it inserts tinted after it, and, for a
// contributor, a small bar with Accept and Reject, reached from the text by
// ↓ (↑ goes back, ←/→ between the buttons, Enter presses). Accept makes a
// contributor's change depending on the suggestion (its author stays the
// suggester); Reject drops it here. A commenter sees their own suggestions
// marked pending until a contributor's change takes them.
//
// Presence: each peer's caret, a thin bar in its writer's hue with a name
// tag, sent on the live channel as a small message when the selection moves
// (at most every 100 ms), dropped when the peer goes or falls silent.

export const suggestionsKey = new PluginKey<DecorationSet>('liveSuggestions')
const presenceKey = new PluginKey<DecorationSet>('livePresence')

// ------------------------------------------------------------------------------
// One suggestion per stretch of a suggester's work
// ------------------------------------------------------------------------------
//
// A commenter's every pause (and every word, by the flush rule) is a change of
// its own, each built on her previous one, so each held change used to be
// shown as a suggestion: the first of them, then the first and the second
// together, and so on, every one with a bar, and text she took back still
// standing in the earlier ones. Here they are grouped: the changes of one
// suggester, each made on the one before (a chain in the Automerge graph),
// are one suggestion while each edit touches the stretch the ones before it
// changed; an edit elsewhere starts another. A suggestion is shown as what
// the note would become with its chain (the fork `suggested(tip)`) compared
// with the note before it: what she typed and then deleted is in neither,
// so it is shown nowhere. Accept applies the chain to its tip (and, as the
// graph requires, the suggestions of hers it was built on); Reject drops the
// chain and those built on it, which cannot be taken without it.

/** What `b` changes of `a`: the range of `a` it replaces (to `toA`), its new
 *  end in `b` (`toB`), and the text it puts there. */
function changed(a: PMNode, b: PMNode): { from: number; toA: number; toB: number; inserted: string } | null {
    const range = diffRange(a, b, 0)
    return range ? { ...range, inserted: b.textBetween(range.from, range.toB, '\n') } : null
}

/**
 * Where `b` differs from `a`, found block by block from the top: the
 * children equal at either end are set aside; when one child differs on
 * each side and the two are the same kind of container, the search goes
 * into it; at a textblock, the characters are compared. A diff of the whole
 * documents from either end independently (`findDiffStart`/`findDiffEnd`)
 * matched an item added after item 1 against item 2 at their texts'
 * common start and end: the new item's word was drawn glued to the start
 * of item 2, in its bold.
 */
function diffRange(a: PMNode, b: PMNode, offset: number): { from: number; toA: number; toB: number } | null {
    if (a.isTextblock && b.isTextblock) {
        const start = a.content.findDiffStart(b.content)
        if (start == null) return null
        let { a: endA, b: endB } = a.content.findDiffEnd(b.content)!
        const overlap = start - Math.min(endA, endB)
        if (overlap > 0) {
            endA += overlap
            endB += overlap
        }
        return { from: offset + start, toA: offset + endA, toB: offset + endB }
    }
    let first = 0
    while (first < a.childCount && first < b.childCount && a.child(first).eq(b.child(first))) first++
    let endA = a.childCount
    let endB = b.childCount
    while (endA > first && endB > first && a.child(endA - 1).eq(b.child(endB - 1))) {
        endA--
        endB--
    }
    if (first === endA && first === endB) return null
    let from = offset
    for (let i = 0; i < first; i++) from += a.child(i).nodeSize
    if (endA - first === 1 && endB - first === 1 && a.child(first).sameMarkup(b.child(first)) && !a.child(first).isLeaf) {
        const inner = diffRange(a.child(first), b.child(first), from + 1)
        if (inner) return inner
    }
    let toA = from
    for (let i = first; i < endA; i++) toA += a.child(i).nodeSize
    let toB = from
    for (let i = first; i < endB; i++) toB += b.child(i).nodeSize
    return { from, toA, toB }
}

/**
 * Where code `b` differs from `a`, as runs `{ from, to, insert }` of `a`
 * (characters `from`–`to` replaced by `insert`), from the longest common
 * subsequence of their characters; one run for the whole when the two are
 * too long to compare that way (a dynamic programme of |a|·|b|).
 */
export function codeDiff(a: string, b: string): { from: number; to: number; insert: string }[] {
    if (a.length * b.length > 250_000) return [{ from: 0, to: a.length, insert: b }]
    const n = a.length
    const m = b.length
    const table: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    const runs: { from: number; to: number; insert: string }[] = []
    let i = 0
    let j = 0
    let open: { from: number; to: number; insert: string } | null = null
    const close = () => {
        if (open) runs.push(open)
        open = null
    }
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j]) {
            close()
            i++
            j++
        } else if (j < m && (i === n || table[i][j + 1] >= table[i + 1][j])) {
            open ??= { from: i, to: i, insert: '' }
            open.insert += b[j++]
        } else {
            open ??= { from: i, to: i, insert: '' }
            open.to = ++i
        }
    }
    close()
    return runs.length ? runs : [{ from: 0, to: 0, insert: '' }]
}

/** A fragment's text, its blocks on lines of their own. */
const textOf = (content: Fragment) => {
    const lines: string[] = []
    let inline = ''
    content.forEach((node) => {
        if (node.isInline) inline += node.isText ? node.text : node.textContent
        else lines.push(node.textBetween(0, node.content.size, '\n', ' '))
    })
    return inline + lines.join('\n')
}

/** A suggestion as shown: a chain of one suggester's changes. */
export interface SuggestionGroup {
    /** The last change of the chain: what Accept takes (with all before it). */
    tip: string
    /** Its changes, oldest first. */
    members: string[]
    author: string
    /** Suggestions of the same suggester it was built on (its Accept brings
     *  them in too). */
    before: number
    /** The note's range it replaces, and with what (empty: it changes
     *  nothing now, all of it taken back). */
    from: number
    to: number
    inserted: string
    /** What the note says there now. */
    deleted: string
    /** The suggestions (their tips) of hers it was built on: Accept brings
     *  them in with it. */
    earlier: string[]
    /** The suggestions of hers built on it: Reject drops them with it. */
    later: string[]
    /**
     * How it is shown. `inline`: a change inside one textblock; `from`–`to`
     * is text of the note struck, and `content` (inline nodes, with their
     * marks) is put at `to`. `block`: a change across blocks (an item added
     * to a list, a fence, a table, a paragraph split); `from`–`to` covers
     * whole blocks of the note, each struck, and `content` (whole blocks of
     * the same parent) is put after them, drawn as the blocks they are.
     */
    shape: 'inline' | 'block'
    content: Fragment
}

// ------------------------------------------------------------------------------
// What a suggestion changes, as structure
// ------------------------------------------------------------------------------
//
// A suggestion used to be shown as its text (`textBetween`) in one inline
// widget: list items a commenter added were drawn as one flat sentence
// under the list, a fence as a line of plain words. Here the change is read
// as ProseMirror has it. A change inside one textblock stays inline (its
// inserted inline nodes, marks and all). Any other is widened to whole
// blocks of the deepest parent holding both of its ends (the list, a list
// item, the document), so what is shown is always a run of complete
// blocks: the note's struck, the fork's drawn after them as blocks of the
// same parent (an `<li>` in the `<ol>`, numbered by the list itself).
// Blocks the same on both sides at either end are left out.

interface Shape {
    shape: 'inline' | 'block'
    /** The range of `base` it replaces. */
    from: number
    to: number
    content: Fragment
}

function shapeOf(base: PMNode, after: PMNode, range: { from: number; toA: number; toB: number }): Shape {
    const $a = base.resolve(range.from)
    const $b = after.resolve(range.from)
    const depth = Math.min($a.sharedDepth(range.toA), $b.sharedDepth(range.toB))
    // The diff's start is the same place in both (an equal prefix), so the
    // ancestors at that depth are the same node's two versions.
    if ($a.node(depth).isTextblock && $b.node(depth).isTextblock) {
        return { shape: 'inline', from: range.from, to: range.toA, content: after.slice(range.from, range.toB).content }
    }
    // Whole children of the parent at `depth`, on both sides.
    const $aEnd = base.resolve(range.toA)
    const $bEnd = after.resolve(range.toB)
    let from = $a.depth > depth ? $a.before(depth + 1) : range.from
    let toA = $aEnd.depth > depth ? $aEnd.after(depth + 1) : range.toA
    let toB = $bEnd.depth > depth ? $bEnd.after(depth + 1) : range.toB
    // Equal blocks at either end are not part of it.
    for (;;) {
        const a = from < toA ? base.nodeAt(from) : null
        const b = from < toB ? after.nodeAt(from) : null
        if (!a || !b || !a.eq(b)) break
        from += a.nodeSize
    }
    for (;;) {
        const a = toA > from ? base.resolve(toA).nodeBefore : null
        const b = toB > from ? after.resolve(toB).nodeBefore : null
        if (!a || !b || !a.eq(b)) break
        toA -= a.nodeSize
        toB -= b.nodeSize
    }
    return { shape: 'block', from, to: toA, content: after.slice(from, toB).content }
}

/**
 * The suggestions to show over `doc` (the note the session mirrors): the
 * held changes, not dropped, grouped into stretches of one suggester's
 * work (above). Those that change nothing are left out.
 */
export function suggestionGroups(session: LiveSession, doc: PMNode): SuggestionGroup[] {
    // Kept per session revision and document: the grouping forks the
    // document once per held change (quadratic in a suggester's changes),
    // and a draw asks for it more than once (the decorations, the status's
    // words, its dot).
    const kept = groupsKept.get(session)
    if (kept && kept.revision === session.revision && kept.doc === doc) return kept.groups
    groupingRuns.set(session, (groupingRuns.get(session) ?? 0) + 1)
    const groups = groupSuggestions(session, doc)
    groupsKept.set(session, { revision: session.revision, doc, groups })
    return groups
}

const groupsKept = new WeakMap<LiveSession, { revision: number; doc: PMNode; groups: SuggestionGroup[] }>()
const groupingRuns = new WeakMap<LiveSession, number>()
/** How many times the grouping was worked out for `session` (tests). */
export const suggestionGroupingRuns = (session: LiveSession) => groupingRuns.get(session) ?? 0

function groupSuggestions(session: LiveSession, doc: PMNode): SuggestionGroup[] {
    const held = session.suggestions().filter((s) => !s.dropped && s.author)
    const byHash = new Map(held.map((s) => [s.hash, s]))
    // Each change's parent: the change of the same suggester it was made on.
    const parentOf = (hash: string) => byHash.get(hash)!.deps.find((dep) => byHash.get(dep)?.author === byHash.get(hash)!.author) ?? null
    const children = new Map<string, string[]>()
    for (const s of held) {
        const parent = parentOf(s.hash)
        if (parent) children.set(parent, [...(children.get(parent) ?? []), s.hash])
    }
    const forks = new Map<string, PMNode | null>()
    const fork = (hash: string) => {
        if (!forks.has(hash)) forks.set(hash, session.suggested(hash))
        return forks.get(hash)!
    }
    type Open = { members: string[]; base: PMNode; baseChain: Region[]; before: number; root: string }
    type Region = { from: number; toA: number; toB: number }
    const out: (SuggestionGroup & { chain: Region[]; root: string })[] = []
    // A position of a fork carried back to `doc`, over the groups before it.
    const back = (pos: number, chain: Region[]) => {
        for (let i = chain.length - 1; i >= 0; i--) {
            const r = chain[i]
            pos = pos >= r.toB ? pos - (r.toB - r.toA) : pos > r.from ? r.from : pos
        }
        return pos
    }
    const close = (group: Open, author: string): Region | null => {
        const tip = group.members[group.members.length - 1]
        const after = fork(tip)
        if (!after) return null
        const range = changed(group.base, after)
        if (!range) return null
        const shape = shapeOf(group.base, after, range)
        const from = back(shape.from, group.baseChain)
        const to = Math.max(from, back(shape.to, group.baseChain))
        const inserted = shape.content.size > 0 ? textOf(shape.content) : ''
        out.push({ tip, members: group.members, author, before: group.before, from, to, inserted, deleted: doc.textBetween(from, to, '\n'), earlier: [], later: [], chain: group.baseChain, root: group.root, shape: shape.shape, content: shape.content })
        return range
    }
    const walk = (hash: string, group: Open, previous: PMNode) => {
        const author = byHash.get(hash)!.author!
        const now = fork(hash)
        if (!now) return
        // Whether this change touches the stretch the group changed so far.
        const mine = changed(previous, now)
        const sofar = changed(group.base, previous)
        const touches = group.members.length === 0 || !sofar || !mine || (mine.from <= sofar.toB && mine.toA >= sofar.from)
        let current = group
        if (!touches) {
            const region = close(group, author)
            current = { members: [], base: previous, baseChain: region ? [...group.baseChain, region] : group.baseChain, before: group.before + 1, root: group.root }
        }
        current.members.push(hash)
        const next = children.get(hash) ?? []
        if (next.length === 0) {
            close(current, author)
            return
        }
        // A branch (rare: two changes on one) goes on as groups of its own.
        next.forEach((child, i) => walk(child, i === 0 ? current : { members: [...current.members], base: current.base, baseChain: current.baseChain, before: current.before, root: current.root }, now))
    }
    for (const s of held) if (!parentOf(s.hash)) walk(s.hash, { members: [], base: doc, baseChain: [], before: 0, root: s.hash }, doc)
    // Of one chain, which come before and after each.
    for (const group of out) {
        const same = out.filter((other) => other.root === group.root && other !== group)
        group.earlier = same.filter((other) => other.before < group.before).map((other) => other.tip)
        group.later = same.filter((other) => other.before > group.before).map((other) => other.tip)
    }
    return out.map(({ chain: _chain, root: _root, ...group }) => group)
}

function button(label: string, onPress: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ezco-mde-suggestion-button'
    b.textContent = label
    b.addEventListener('mousedown', (event) => event.preventDefault())
    b.addEventListener('click', onPress)
    return b
}

/** A short quote of a suggestion's text, for the bar when two overlap. */
const quote = (text: string) => {
    const flat = text.replace(/\s+/g, ' ').trim()
    return flat.length > 24 ? `${flat.slice(0, 23)}…` : flat
}

/**
 * Reject a suggestion: its chain dropped here, and every held change of the
 * same suggester built on it (they cannot be taken without it).
 */
export function rejectGroup(session: LiveSession, group: SuggestionGroup): void {
    rejectGroups(session, [group])
}

/** Reject several (a run's): one rejection naming them all. */
export function rejectGroups(session: LiveSession, groups: SuggestionGroup[]): void {
    const author = groups[0]?.author
    const out = new Set(groups.flatMap((group) => group.members))
    for (let grew = true; grew; ) {
        grew = false
        for (const s of session.suggestions()) {
            if (s.dropped || out.has(s.hash) || s.author !== author) continue
            if (s.deps.some((dep) => out.has(dep))) {
                out.add(s.hash)
                grew = true
            }
        }
    }
    session.rejectSuggestions([...out])
}

/**
 * The controls beside a suggestion: ✓ (accept) and × (reject), two small
 * glyph buttons in the chrome's language, at the end of what it inserts
 * (or of what it deletes). Who suggested it, and what a press brings or
 * drops with it ("and 1 more"), are in their `title`s; the suggester's hue
 * is the controls' ring, so two suggesters' controls side by side are told
 * apart; pointing at them or focusing one outlines the text it acts on.
 * ↓ from the end of the block the suggestion stands in (or before) reaches
 * ✓, ←/→ go between the two, Enter presses, ↑ or Escape go back.
 */
function controls(view: EditorView, storage: LiveStorage, group: SuggestionGroup, named: boolean, files: FileProposal[], host: HostFiles | null, all: SuggestionGroup[] = [], run: SuggestionGroup[] = [group]): HTMLElement {
    // The run's other suggestions (before this one, which ends it): taken
    // or dropped with it.
    const others = run.filter((g) => g !== group)
    const runTips = run.map((g) => g.tip)
    const dom = document.createElement('span')
    dom.className = 'ezco-mde-suggestion-controls'
    dom.dataset.suggestion = group.tip
    dom.dataset.authorHue = String(hueOf(keyOfAuthor(group.author)))
    dom.contentEditable = 'false'
    const name = storage.nameOf(keyOfAuthor(group.author))
    const what = group.inserted ? `“${quote(group.inserted)}”` : `deleting “${quote(group.deleted)}”`
    const about = named ? `: ${what}` : ''
    // Outlined: the text a button would take or drop (its own, and the
    // suggestions it brings or drops with it), or, pointed at, its own.
    // The run's tips as they are now: these controls are kept while the
    // suggester types on (their key is the run's first changes), and a tip
    // moves with every word, so the drawing carries the newer one.
    const tipsNow = () => run.map((g) => nowOf(g).tip)
    const outline = (on: boolean, tips: string[] = tipsNow()) => pointAt(view, on ? tips : [])
    // Pointed at as a whole: every suggestion either button commits (the
    // run, and what its ✓ brings or its × drops with it: one chain), not
    // only the run's own (m5 acceptance, suggest #2).
    dom.addEventListener('mouseenter', () => outline(true, everything()))
    dom.addEventListener('mouseleave', () => outline(false))
    // What else a press takes or drops, quoted as two suggesters' overlapping
    // stretches are: "with Carol’s “One.” it was made on".
    const said = (tip: string) => {
        const other = all.find((g) => g.tip === tip)
        return other ? (other.inserted ? `“${quote(other.inserted)}”` : `deleting “${quote(other.deleted)}”`) : 'a suggestion'
    }
    const more = (tips: string[], how: string) => (tips.length > 0 ? `, with ${name}’s ${tips.map(said).join(', ')} ${how}` : '')
    const conflict = files.find((file) => file.exists)
    // The suggestion as it is at the press, not as it was when these
    // controls were drawn: the suggester's later words may have arrived
    // since (the group grew, its tip moved). Accepting the old tip took
    // the first words and left the rest a new suggestion.
    const nowOf = (which: SuggestionGroup) => {
        const session = storage.session
        if (!session) return which
        return suggestionGroups(session, view.state.doc).find((g) => g.members.includes(which.tip)) ?? which
    }
    const now = () => nowOf(group)
    // The run's others in first: those this one was not made on (the
    // others it was made on come with it).
    const acceptOthers = (current: SuggestionGroup) => {
        for (const other of others) if (!current.earlier.includes(other.tip)) storage.session?.acceptSuggestion(nowOf(other).tip)
    }
    const many = others.length > 0 ? `${run.length} suggestions` : 'suggestion'
    const accept = glyphButton(CHECK_ICON, 'is-accept', `Accept ${many} by ${name}${about}${more(group.earlier.filter((tip) => !runTips.includes(tip)), 'it was made on')}${conflict ? ` (a file named ${conflict.path} exists here: choose which to keep)` : ''}`, async () => {
        const current = now()
        const proposed = current === group ? files : proposedFiles(current, view.state.doc, new Map(), host ? persistenceOf(host.editor)?.options.filepath : undefined)
        // Looked up again at the press: the vault may have changed since.
        if (host) for (const file of proposed) if (!file.hidden) file.exists = await host.fs.exists(file.path).catch(() => false)
        acceptOthers(current)
        if (proposed.some((file) => file.exists && !file.hidden)) chooseForFile(view, storage, current, proposed, host, accept)
        else void acceptGroup(view, storage, current, proposed, null, host)
    })
    const reject = glyphButton(CLOSE_ICON, 'is-reject', `Reject${others.length ? ` ${many}` : ''}${named ? ` ${others.length ? '' : 'suggestion '}by ${name}${about}` : ''}${more(run.flatMap((g) => g.later).filter((tip) => !runTips.includes(tip)), 'made on it')}`, () => {
        if (storage.session) rejectGroups(storage.session, run.map(nowOf))
        view.focus()
    })
    dom.append(accept, reject)
    const everything = () => [...new Set([...affects(accept), ...affects(reject)])]
    const affects = (b: HTMLButtonElement) => {
        const current = run.map(nowOf)
        return [...new Set([...current.map((g) => g.tip), ...current.flatMap((g) => (b === accept ? g.earlier : g.later))])]
    }
    for (const b of [accept, reject]) {
        b.addEventListener('mouseenter', () => outline(true, affects(b)))
        b.addEventListener('mouseleave', () => outline(true, everything()))
        b.addEventListener('focus', () => outline(true, affects(b)))
    }
    dom.addEventListener('focusout', (event) => {
        if (!dom.contains(event.relatedTarget as Node | null)) outline(false)
    })
    dom.addEventListener('keydown', (event) => {
        const buttons = [accept, reject]
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            buttons[(at + 1) % 2].focus()
        } else if (event.key === 'ArrowUp' || event.key === 'Escape') {
            event.preventDefault()
            view.focus()
        }
    })
    return dom
}

/**
 * Outline the text of the suggestions `tips` (none: no outline). A drawn
 * insertion is a widget, whose classes may change; a struck stretch is the
 * note's own text under a decoration, and a class set on it is a DOM change
 * ProseMirror observes: it drew the block again, with the controls in it,
 * between a press's mousedown and its mouseup, so no click was delivered.
 * Struck text is outlined by a rule in a sheet of the editor's own instead.
 */
function pointAt(view: EditorView, tips: string[]): void {
    let sheet = pointedSheets.get(view)
    if (!sheet) {
        sheet = document.createElement('style')
        sheet.dataset.ezcoMde = 'suggestion-pointed'
        document.head.append(sheet)
        pointedSheets.set(view, sheet)
    }
    const quoted = (tip: string) => JSON.stringify(tip)
    // Everything drawn for them: the note's struck text, the inserted words,
    // a suggested window or card, the struck and inserted code (codeblock's
    // marks carry the same attribute), never their controls.
    sheet.textContent = tips.length === 0 ? '' : `${tips.map((tip) => `[data-suggestion=${quoted(tip)}]:not(.ezco-mde-suggestion-controls)`).join(', ')} { outline: 1px solid var(--ezco-mde-suggestion-color); outline-offset: 1px; border-radius: 2px; }`
}
const pointedSheets = new WeakMap<EditorView, HTMLStyleElement>()

function glyphButton(icon: string, kind: string, title: string, onPress: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `ezco-mde-suggestion-button ${kind}`
    b.innerHTML = icon
    b.title = title
    b.setAttribute('aria-label', title)
    b.addEventListener('mousedown', (event) => event.preventDefault())
    b.addEventListener('click', onPress)
    return b
}

// ------------------------------------------------------------------------------
// A file proposed: a suggested fence named by a file the note does not name
// ------------------------------------------------------------------------------
//
// A commenter may suggest a fence named by a file (`/code`, a name in its
// field, its text). Shown to a contributor as the fence it is, under its
// file's name, marked as proposed; accepting it puts the fence in the note
// and creates the file in this replica's vault with the fence's text. The
// commenter could not see this vault: a file of that name may exist here.
// Then the card says so ("a file of this name exists") and ✓ asks which to
// keep: this vault's file (left as it is, and nothing of it put into the
// shared note: the accepted fence keeps its name with an empty body, as a
// guessed name must not publish the file), or the suggested text written
// beside it as a conflict copy (the fence then names the copy). Never
// written over. A hidden path (`.settings/…`) or one out of the vault is
// never written, whoever accepts (`writablePath`, `share-paths.ts`).
// The files created are consented to (`consentTo`): live, the note's
// writer goes on writing their fences through (`fence-files.ts`).

/** A file a suggestion proposes. `exists`: whether this vault has a file
 *  of that name (null until looked up). */
export interface FileProposal {
    path: string
    content: string
    exists: boolean | null
    /** A hidden path or one out of the vault: never written. */
    hidden: boolean
}

const FENCE = 'ezcodeBlock'

/** The fences named by a file in what a suggestion inserts, whose file no
 *  fence of the note names now (a region, `file#L2-L5`, is a view of a
 *  file, not a new one), and that do not name the note itself (`note`: a
 *  self-fence is a window on the note, never a file to make). */
export function proposedFiles(group: Pick<SuggestionGroup, 'content'>, doc: PMNode, known: Map<string, boolean>, note: string | undefined): FileProposal[] {
    const named = new Set<string>()
    doc.descendants((node) => {
        if (node.type.name === FENCE && node.attrs.file) named.add(node.attrs.file)
        return !node.isTextblock
    })
    const out: FileProposal[] = []
    group.content.descendants((node) => {
        if (node.type.name === FENCE && node.attrs.file && !node.attrs.lines && !named.has(node.attrs.file) && !namesNote(node.attrs.file, note)) {
            const hidden = !writablePath(node.attrs.file)
            out.push({ path: node.attrs.file, content: node.textContent, exists: hidden ? false : known.get(node.attrs.file) ?? null, hidden })
        }
        return !node.isTextblock
    })
    return out
}

/** The host's files, as the note's own filesystem has them. */
interface HostFiles {
    editor: Editor
    fs: { exists(path: string): Promise<boolean>; readFile(path: string): Promise<string>; writeFile(path: string, data: string): Promise<void>; mkdir(path: string, options?: { recursive?: boolean }): Promise<void> }
    versions?: { keeps(path: string): boolean; head(path: string): Promise<{ id: string } | null>; put(path: string, base: string | null, content: string): Promise<unknown> }
}

const hostFilesOf = (editor: Editor): HostFiles | null => {
    const options = persistenceOf(editor)?.options
    return options?.fs ? { editor, fs: options.fs as unknown as HostFiles['fs'], versions: options.versions as unknown as HostFiles['versions'] } : null
}

async function writeHostFile(files: HostFiles, path: string, content: string): Promise<void> {
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    if (parent) await files.fs.mkdir(parent, { recursive: true }).catch(() => {})
    if (files.versions?.keeps(path)) await files.versions.put(path, (await files.versions.head(path))?.id ?? null, content)
    else await files.fs.writeFile(path, content)
}

/** The accepted fence for `file`: named by it, holding its suggested text. */
function fenceOf(view: EditorView, file: FileProposal): { pos: number; node: PMNode } | null {
    let found: { pos: number; node: PMNode } | null = null
    view.state.doc.descendants((node, pos) => {
        if (found) return false
        if (node.type.name === FENCE && node.attrs.file === file.path && node.textContent === file.content) found = { pos, node }
        return !node.isTextblock
    })
    return found
}

/**
 * Accept a suggestion, and create the files it proposes. `keep` decides a
 * file that exists here: `yours` leaves it as it is and empties the
 * accepted fence's body (nothing of the file goes into the shared note),
 * `copy` writes the suggested text as a conflict copy beside it and names
 * the fence by the copy. A file that exists with no choice made is never
 * written; a hidden path never at all.
 */
async function acceptGroup(view: EditorView, storage: LiveStorage, group: SuggestionGroup, files: FileProposal[], keep: 'yours' | 'copy' | null = null, host: HostFiles | null = null): Promise<void> {
    const session = storage.session
    if (!session) return
    session.acceptSuggestion(group.tip)
    view.focus()
    if (!host) return
    for (const file of files) {
        if (file.hidden || !writablePath(file.path)) continue
        const exists = await host.fs.exists(file.path).catch(() => false)
        if (!exists) {
            await writeHostFile(host, file.path, file.content).then(() => consentTo(host.editor, file.path, file.content)).catch((error) => console.error(`suggestion: could not create ${file.path}`, error))
            continue
        }
        const fence = fenceOf(view, file)
        if (!fence) continue
        if (keep === 'yours') {
            // Never this vault's text into the shared note: the fence keeps
            // the name, its body emptied (the suggested text taken out).
            const at = fenceOf(view, file)
            if (at && at.node.content.size > 0) view.dispatch(view.state.tr.delete(at.pos + 1, at.pos + at.node.nodeSize - 1))
        } else if (keep === 'copy') {
            const copy = await freeCopyName(host.fs, file.path, group.tip.slice(0, 6))
            await writeHostFile(host, copy, file.content).then(() => consentTo(host.editor, copy, file.content)).catch((error) => console.error(`suggestion: could not write ${copy}`, error))
            const at = fenceOf(view, file)
            if (at) view.dispatch(view.state.tr.setNodeMarkup(at.pos, undefined, { ...at.node.attrs, file: copy }))
        }
    }
}

/** ✓ on a suggestion proposing a file this vault has: which to keep. */
function chooseForFile(view: EditorView, storage: LiveStorage, group: SuggestionGroup, files: FileProposal[], host: HostFiles | null, at: HTMLElement): void {
    const existing = files.filter((file) => file.exists).map((file) => file.path)
    const one = existing.length === 1 ? existing[0] : `${existing.length} files`
    let menu: Popover | null = null
    const choose = (keep: 'yours' | 'copy') => () => {
        menu?.hide()
        void acceptGroup(view, storage, group, files, keep, host)
    }
    const items: ContextMenuEntry[] = [
        // First and highlighted: the safe row (nothing written, nothing of
        // the file put into the note).
        { label: `Keep your ${one} (its contents stay private)`, onSelect: choose('yours') },
        { label: existing.length === 1 ? `Save theirs as ${conflictCopyName(existing[0], { id: group.tip.slice(0, 6) })}` : 'Save theirs as conflict copies', onSelect: choose('copy') },
    ]
    menu = menuPopover(at, new ContextMenu({ items, className: 'ezco-mde-suggestion-file-menu', onClose: () => { menu?.hide(); at.focus() } }), { placement: 'bottom-start' })
}

/** How long a rejection's notice stays unless put away sooner (ms). */
const NOTICE_MS = 15_000

/** A press on drawn words (a suggestion's, not the note's text, so no caret
 *  can go into them): the caret where they stand. Left to the browser, it
 *  went to the nearest editable place it found: in Chromium the next item,
 *  in Firefox nowhere the next keys reached. Buttons in them keep theirs. */
function caretOnPress(dom: HTMLElement, view: EditorView, getPos: () => number | undefined): void {
    dom.addEventListener('mousedown', (event) => {
        if (event.button !== 0 || (event.target as Element).closest?.('button, .ezco-mde-suggestion-controls')) return
        const pos = getPos()
        if (pos === undefined) return
        event.preventDefault()
        view.focus()
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
    })
}

/** A rejected suggestion of one's own, where it stood: its text struck and
 *  muted, "Rejected by Alice", and a × to put it away. */
function rejected(view: EditorView, storage: LiveStorage, notice: RejectionNotice, getPos: () => number | undefined): HTMLElement {
    const dom = document.createElement('span')
    dom.className = 'ezco-mde-suggestion-rejected'
    dom.contentEditable = 'false'
    caretOnPress(dom, view, getPos)
    const by = notice.by ? storage.nameOf(keyOfAuthor(notice.by)) : 'someone'
    dom.title = `Rejected by ${by}: it was never in the note`
    const text = document.createElement('span')
    text.className = 'ezco-mde-suggestion-rejected-text'
    text.textContent = notice.text
    const bar = document.createElement('span')
    bar.className = 'ezco-mde-suggestion-notice'
    const who = document.createElement('span')
    who.className = 'ezco-mde-suggestion-who'
    who.textContent = `Rejected by ${by}`
    const dismiss = button('×', () => {
        storage.session?.dismissRejection(notice)
        view.focus()
    })
    dismiss.setAttribute('aria-label', 'Dismiss')
    bar.append(who, dismiss)
    dom.append(text, bar)
    // Gone by itself after a while (a timer per notice, cleared with it).
    const timer = setTimeout(() => storage.session?.dismissRejection(notice), Math.max(0, notice.time + NOTICE_MS - Date.now()))
    new MutationObserver((_, observer) => {
        if (!dom.isConnected) {
            clearTimeout(timer)
            observer.disconnect()
        }
    }).observe(view.dom, { childList: true, subtree: true })
    return dom
}

/** A string's hash, for a widget's key (the same content, the same key). */
export const hashOf = (text: string) => {
    let h = 0
    for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0
    return (h >>> 0).toString(36)
}

/**
 * What a suggestion inserts, drawn: the schema's own `toDOM` for every node
 * and mark, but a fence as a small card (its file's name, or its language,
 * over its code): a fence's view is CodeMirror, which a widget does not run.
 * A proposed file's card says so, and says when a file of its name exists.
 */
export function suggestionSerializer(schema: Schema, files: FileProposal[], editor?: Editor): DOMSerializer {
    const base = DOMSerializer.fromSchema(schema)
    if (!schema.nodes[FENCE]) return base
    // Math as the note draws it (KaTeX, or the host's renderer), not its TeX.
    const renderer = (editor?.extensionManager.extensions.find((e) => e.name === 'mathInline')?.options as { renderer?: MathRenderer } | undefined)?.renderer ?? katexRenderer
    // The formula is drawn into an element of its own: the renderer
    // replaces what it is given, and the controls may stand beside it.
    const math = (display: boolean) => (node: PMNode) => {
        const outer = document.createElement(display ? 'div' : 'span')
        outer.className = display ? 'ezco-mde-math ezco-mde-math-block' : 'ezco-mde-math'
        const el = document.createElement('span')
        el.textContent = node.textContent
        outer.append(el)
        void Promise.resolve(renderer(node.textContent, el, { displayMode: display })).catch(() => {})
        return outer
    }
    const extra: Record<string, (node: PMNode) => Node> = {}
    if (schema.nodes.mathInline) extra.mathInline = math(false)
    if (schema.nodes.mathBlock) extra.mathBlock = math(true)
    // A callout as its node view draws it (styles.ts lays it out as a grid
    // of icon, content, fold): the kind's icon, then title and body.
    if (schema.nodes.callout) {
        extra.callout = (node: PMNode) => {
            const dom = document.createElement('div')
            dom.className = 'ezco-mde-callout'
            dom.setAttribute('data-callout-type', calloutType(node.attrs.kind))
            const icon = document.createElement('span')
            icon.className = 'ezco-mde-callout-icon'
            icon.textContent = calloutIcon(node.attrs.kind)
            const content = document.createElement('div')
            content.className = 'ezco-mde-callout-content'
            content.append(self.serializeFragment(node.content))
            const fold = document.createElement('span')
            fold.className = 'ezco-mde-callout-fold'
            dom.append(icon, content, fold)
            return dom
        }
    }
    // A note or file embedded (`![[README.md]]`): the quiet card naming it.
    // Its contents (a note's section, an image) are what the embed's node
    // view reads from the vault: drawn once accepted.
    if (schema.nodes.embed) extra.embed = (node: PMNode) => quietCard(String(node.attrs.target ?? node.textContent), `Embeds ${node.attrs.target ?? ''}`)
    // A URL on its own line: its card (a provider's player placeholder, a
    // preview's card), as the note draws it, after the link.
    if (editor && schema.nodes.paragraph) {
        extra.paragraph = (node: PMNode) => {
            // Its inline content through this serializer (an embed's card,
            // a formula), not the schema's own.
            const dom = document.createElement('p')
            dom.append(self.serializeFragment(node.content))
            const href = ownLineUrl(node)
            const card = href ? ownLineCard(editor, href, node) : null
            const view = viewOf(editor)
            // A link preview not in the cache yet: asked for, as the note's own
            // own-line card asks (the host's fetch, through the preview's
            // cache), and the suggestion drawn again when it comes. Before,
            // the host saw a bare link until ✓ while the peer saw the card.
            if (href && !card && view) askPreview(editor, view, href)
            if (card && view) {
                const el = card.widget(view, () => undefined)
                el.classList.add('ezco-mde-own-line-card')
                dom.append(el)
            }
            return dom
        }
    }
    const self: DOMSerializer = new DOMSerializer({
        ...base.nodes,
        ...extra,
        [FENCE]: (node: PMNode) => {
            const card = document.createElement('div')
            card.className = 'ezco-mde-suggestion-fence'
            const head = document.createElement('div')
            head.className = 'ezco-mde-suggestion-fence-head'
            const name = document.createElement('span')
            name.className = 'ezco-mde-suggestion-fence-name'
            name.textContent = node.attrs.file || node.attrs.language || 'text'
            head.append(name)
            const proposal = node.attrs.file ? files.find((file) => file.path === node.attrs.file) : undefined
            if (proposal) {
                card.dataset.file = proposal.path
                const tag = document.createElement('span')
                tag.className = 'ezco-mde-suggestion-fence-tag'
                tag.textContent = proposal.hidden ? 'a hidden path: never written' : proposal.exists ? 'a file of this name exists' : 'new file'
                if (proposal.exists || proposal.hidden) tag.classList.add('is-conflict')
                head.append(tag)
            }
            const code = document.createElement('pre')
            code.className = 'ezco-mde-suggestion-fence-code'
            code.textContent = node.textContent
            card.append(head, code)
            return card
        },
    }, base.marks)
    return self
}

/** Previews asked for by suggestions, per editor (each URL once). */
const askedPreviews = new WeakMap<Editor, Set<string>>()
/** How many such previews have come in, per editor (part of the keys). */
const previewsIn = new WeakMap<Editor, number>()
/** When each suggested own-line URL was last drawn, per editor. */
const drawnPreviews = new WeakMap<Editor, Map<string, number>>()
/**
 * A suggested own-line URL's preview, asked for once it has stood still:
 * a commenter typing a URL live suggests it a change at a time
 * (`https://previe`, `https://preview.examp`, …), and each part was asked
 * of the host. Asked live mode's `maxWait` after it was first drawn (the
 * longest a peer typing on goes without a change), unless a longer URL of
 * which it is the start was drawn since (the next part came: it was
 * half-typed); as the note's own-line URLs from a peer (link-preview).
 */
function askPreview(editor: Editor, view: EditorView, href: string): void {
    const cache = (editor.storage as { linkPreviews?: { cache?: { request(href: string, fetch: unknown): Promise<unknown> } | null } }).linkPreviews?.cache
    const host = (editor.extensionManager.extensions.find((e) => e.name === 'linkPreviews')?.options as { host?: { fetch?: unknown } | null } | undefined)?.host
    if (!cache || !host?.fetch) return
    if (!askedPreviews.has(editor)) askedPreviews.set(editor, new Set())
    if (!drawnPreviews.has(editor)) drawnPreviews.set(editor, new Map())
    const asked = askedPreviews.get(editor)!
    const drawn = drawnPreviews.get(editor)!
    const first = !drawn.has(href)
    drawn.set(href, Date.now())
    if (asked.has(href) || !first) return
    const since = Date.now()
    setTimeout(() => {
        if (editor.isDestroyed || asked.has(href)) return
        const superseded = [...drawn].some(([other, at]) => other !== href && other.startsWith(href) && at >= since)
        if (superseded) return
        ask()
    }, liveTiming(editor).maxWait)
    const ask = () => {
    asked.add(href)
    void cache.request(href, host.fetch).then((preview) => {
        if (!preview || editor.isDestroyed) return
        // A new key for the drawn blocks (widgets are kept by key).
        previewsIn.set(editor, (previewsIn.get(editor) ?? 0) + 1)
        redrawSuggestions(view)
    }).catch(() => {})
    }
}

/** Where a block's controls go: the end of its last line of text. */
function lastLine(dom: HTMLElement): HTMLElement {
    const lines = [...dom.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, td, th, li, .ezco-mde-callout-title, .ezco-mde-suggestion-fence-head')]
    // The last with text of its own: an empty paragraph after an own-line
    // URL, an empty row of a table, left the controls standing alone.
    const own = (el: HTMLElement) => [...el.childNodes].some((n) => (n.nodeType === 3 && n.textContent!.trim()) || (n.nodeType === 1 && !(n as HTMLElement).matches('p, ul, ol, li, div, table') && (!!(n as HTMLElement).textContent!.trim() || (n as HTMLElement).matches('img, hr, .katex, .ezco-mde-own-line-card') || !!(n as HTMLElement).querySelector('img'))))
    const withText = lines.filter(own)
    return withText.length > 0 ? withText[withText.length - 1] : lines.length > 0 ? lines[lines.length - 1] : dom
}

/**
 * The controls put after a line's last word, the two kept together
 * (`white-space: nowrap`): at the end of a full line the pill wrapped onto
 * a line of its own, away from the text it is about.
 */
function attachControls(line: HTMLElement, controls: HTMLElement): void {
    // A fence card's head is a row of its own: the pill at its end.
    if (line.matches('.ezco-mde-suggestion-fence-head')) return void line.append(controls)
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
    let last: Text | null = null
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent!.trim() && !node.parentElement!.closest('.ezco-mde-own-line-card, .ezco-mde-suggestion-controls')) last = node as Text
    }
    const tail = document.createElement('span')
    tail.className = 'ezco-mde-suggestion-tail'
    // A link, a wikilink, an embed or a formula is kept whole: the controls
    // go after it (inside an `<a>`, a press on ✓ followed the link).
    let atom = last?.parentElement?.closest<HTMLElement>('a, [data-wikilink], [data-embed], .ezco-mde-math, [contenteditable="false"]')
    // The insertion's own span is not-editable too: only a formula as the
    // line is kept whole.
    if (atom === line && !line.matches('.ezco-mde-math')) atom = null
    if (last && atom && line.contains(atom)) {
        // The line is itself one (a math block): after its content.
        if (atom === line) return void line.append(controls)
        atom.replaceWith(tail)
        tail.append(atom, controls)
        return
    }
    if (last) {
        const text = last.textContent!
        const cut = text.trimEnd().search(/\S+$/)
        const word = last.splitText(Math.max(0, cut))
        word.replaceWith(tail)
        tail.append(word, controls)
        return
    }
    line.append(controls)
}

export function suggestionsPlugin(editor: Editor, storage: LiveStorage): Plugin {
    // Whether a proposed file exists in this vault, looked up once a name
    // is seen; the suggestions are drawn again when an answer comes.
    const known = new Map<string, boolean>()
    const asking = new Set<string>()
    const lookUp = (files: FileProposal[]) => {
        const host = hostFilesOf(editor)
        for (const file of files) {
            if (!host || known.has(file.path) || asking.has(file.path)) continue
            asking.add(file.path)
            void host.fs.exists(file.path).catch(() => false).then((exists) => {
                asking.delete(file.path)
                known.set(file.path, exists)
                const view = viewOf(editor)
                if (view) redrawSuggestions(view)
            })
        }
    }
    // The suggested windows' new contents, sent once the view has drawn
    // (a kept window's widget is not drawn again).
    const windowUpdates = new Map<string, WindowArgs>()
    const decorate = (state: EditorState): DecorationSet => {
        const session = storage.session
        if (!session) return DecorationSet.empty
        const share = shareOf(editor)?.state?.share
        const canAccept = !share || covers(share.role, 'contribute')
        const host = canAccept ? hostFilesOf(editor) : null
        const decorations: Decoration[] = []
        const groups = suggestionGroups(session, state.doc)
        // Two suggestions over one stretch (two suggesters): each one's
        // controls say which text they are about.
        const overlaps = (g: SuggestionGroup) => groups.some((other) => other !== g && other.from <= g.to && other.to >= g.from)
        // Runs: one suggester's suggestions with none of the note's own
        // words between them (adjacent blocks, a word and the fence after
        // it), in the note's order. One control per run, at its end, which
        // takes or drops the whole run (m5 suggest item 3: each suggestion
        // had its own, and a run ending in a fence showed one in the prose
        // and one in the code).
        const runOf = new Map<SuggestionGroup, SuggestionGroup[]>()
        let run: SuggestionGroup[] = []
        for (const g of [...groups].sort((a, b) => a.from - b.from || a.to - b.to)) {
            const last = run[run.length - 1]
            if (last && last.author === g.author && g.from >= last.to && state.doc.textBetween(last.to, g.from, '\n', ' ').trim() === '') run.push(g)
            else run = [g]
            runOf.set(g, run)
        }
        for (const group of groups) {
            const files = canAccept ? proposedFiles(group, state.doc, known, persistenceOf(editor)?.options.filepath) : []
            lookUp(files.filter((file) => file.exists === null))
            const name = storage.nameOf(keyOfAuthor(group.author))
            const pending = canAccept ? '' : ' · pending'
            const title = `Suggested by ${name}${pending}`
            const named = overlaps(group)
            const tip = group.tip
            const serializer = suggestionSerializer(state.schema, files, editor)
            const groupRun = runOf.get(group) ?? [group]
            // This suggestion's controls, if it ends its run (the run's).
            const ownsControls = canAccept && groupRun[groupRun.length - 1] === group
            const makeControls = () => (ownsControls ? controls(viewOf(editor)!, storage, group, named, files, host, groups, groupRun) : null)
            const others = hashOf([...group.earlier, ...group.later].map((tip) => groups.find((g) => g.tip === tip)?.inserted ?? tip).join('|'))
            const stateKey = `${ownsControls}-${hashOf(groupRun.map((g) => g.members[0]).join(','))}-${named}-${group.earlier.length}-${group.later.length}-${others}-${files.map((f) => `${f.path}:${f.exists}`).join(',')}`
            // In the front matter: its text is hidden at rest (a resting
            // line stands in), so a suggestion drawn inside it was 0 px tall
            // and its controls out of reach. Drawn instead as a card right
            // after the block: the properties as they would read, the
            // changed lines marked, ✓ and × on its head.
            const $from = state.doc.resolve(Math.min(group.from, state.doc.content.size))
            if ($from.parent.type.name === 'frontMatter') {
                const block = $from.parent
                const start = $from.start()
                const before = block.textContent
                const nowText = before.slice(0, group.from - start) + (group.shape === 'inline' ? textOf(group.content) : group.inserted) + before.slice(group.to - start)
                decorations.push(Decoration.widget($from.after(), () => {
                    const card = document.createElement('div')
                    card.className = 'ezco-mde-suggestion-fence ezco-mde-suggestion-ins is-block ezco-mde-suggestion-properties'
                    card.contentEditable = 'false'
                    card.dataset.suggestion = tip
                    card.title = title
                    const head = document.createElement('div')
                    head.className = 'ezco-mde-suggestion-fence-head'
                    const name = document.createElement('span')
                    name.className = 'ezco-mde-suggestion-fence-name'
                    name.textContent = 'properties'
                    head.append(name)
                    const code = document.createElement('pre')
                    code.className = 'ezco-mde-suggestion-fence-code'
                    // Each line as it would read; the lines it adds or changes marked.
                    const old = new Set(before.split('\n'))
                    for (const [i, line] of nowText.split('\n').entries()) {
                        if (i > 0) code.append('\n')
                        const span = document.createElement('span')
                        span.textContent = line
                        if (!old.has(line)) span.className = 'is-changed'
                        code.append(span)
                    }
                    const ctl = makeControls()
                    if (ctl) head.append(ctl)
                    card.append(head, code)
                    return card
                }, { side: 1, key: `fm-${tip}-${hashOf(nowText)}-${stateKey}`, stopEvent: () => true, ignoreSelection: true }))
                continue
            }
            // Inside a fence: drawn by its code block (code-inner.ts), its
            // struck code, its words and the controls after them. ProseMirror
            // draws nothing inside a node view without content.
            if (group.shape === 'inline' && $from.parent.type.name === FENCE) {
                const insert = group.content.size > 0 ? textOf(group.content) : ''
                // The stretch as code changes go: each run of what it takes
                // out and puts in drawn where it is (" green" after "red",
                // a new line after "blue"), not the whole stretch struck and
                // typed again. The controls after the last.
                const parts = codeDiff(state.doc.textBetween(group.from, group.to), insert)
                const attributes = { 'data-suggestion': tip, title, 'data-author-hue': String(hueOf(keyOfAuthor(group.author))) }
                parts.forEach((part, i) => {
                    const last = i === parts.length - 1
                    const signature = `${tip}-${i}-${hashOf(part.insert)}-${part.to - part.from}-${last ? stateKey : ''}`
                    const spec: CodeSuggestionSpec = { id: tip, length: part.to - part.from, insert: part.insert, attributes, controls: ownsControls && last ? () => makeControls()! : undefined, controlsKey: `${group.members[0]}-${stateKey}`, signature }
                    decorations.push(Decoration.widget(group.from + part.to, () => document.createElement('span'), { side: 1, key: `code-${signature}`, ignoreSelection: true, [CODE_SUGGESTION]: spec }))
                })
                continue
            }
            if (group.shape === 'inline') {
                if (group.to > group.from) decorations.push(Decoration.inline(group.from, group.to, { class: 'ezco-mde-suggestion-del', 'data-suggestion': tip, title }))
                if (group.content.size > 0) {
                    // The controls inside the insertion, after its last word.
                    decorations.push(Decoration.widget(group.to, (view, getPos) => {
                        const ins = document.createElement('span')
                        ins.className = 'ezco-mde-suggestion-ins'
                        ins.contentEditable = 'false'
                        ins.dataset.suggestion = tip
                        ins.title = title
                        caretOnPress(ins, view, getPos)
                        ins.append(serializer.serializeFragment(group.content))
                        const ctl = makeControls()
                        if (ctl) attachControls(ins, ctl)
                        return ins
                    }, { side: 1, key: `ins-${tip}-${hashOf(JSON.stringify(group.content.toJSON()))}-${stateKey}`, stopEvent: () => true, ignoreSelection: true }))
                } else if (ownsControls) {
                    decorations.push(Decoration.widget(group.to, () => makeControls()!, { side: 2, key: `controls-${tip}-${group.from}-${group.to}-${stateKey}`, stopEvent: () => true, ignoreSelection: true }))
                }
                continue
            }
            // Whole blocks: the note's struck, the suggested drawn after them.
            const struck: { pos: number; node: PMNode }[] = []
            state.doc.nodesBetween(group.from, group.to, (node, pos) => {
                if (pos < group.from) return true
                struck.push({ pos, node })
                return false
            })
            // A struck fence is said so to its group's tabs (`struckFence`:
            // its own tab's name struck, not its neighbours').
            for (const { pos, node } of struck) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'ezco-mde-suggestion-del is-block', 'data-suggestion': tip, title }, node.type.name === FENCE ? { struckFence: true } : undefined))
            const blocks: PMNode[] = []
            group.content.forEach((node) => blocks.push(node))
            // A struck fence: every line of its code struck by its code block
            // (a class on its element is CodeMirror's to rewrite), and, when
            // the suggestion only takes blocks out and the fence is the last,
            // the controls after its code (inside it, where the prose rule
            // below would put them, nothing is drawn).
            struck.forEach(({ pos, node }, i) => {
                if (node.type.name !== FENCE) return
                const withControls = blocks.length === 0 && ownsControls && i === struck.length - 1
                const signature = `${tip}-del-${node.content.size}-${withControls ? stateKey : ''}`
                const spec: CodeSuggestionSpec = { id: tip, length: node.content.size, lines: 'deleted', attributes: { 'data-suggestion': tip, title }, controls: withControls ? () => makeControls()! : undefined, signature }
                decorations.push(Decoration.widget(pos + 1 + node.content.size, () => document.createElement('span'), { side: 1, key: `code-${signature}`, ignoreSelection: true, [CODE_SUGGESTION]: spec }))
            })
            const lastStruck = struck[struck.length - 1]
            const controlsInFence = blocks.length === 0 && lastStruck?.node.type.name === FENCE
            // The controls go on the last block with something in it: an
            // empty paragraph after an own-line URL (Enter) or a divider
            // left them standing alone on a line of their own.
            let withControls = blocks.length - 1
            const visible = (node: PMNode) => {
                if (node.isLeaf || node.textContent.trim()) return true
                let leaf = false
                node.descendants((child) => {
                    if (child.isInline && child.isLeaf) leaf = true
                    return !leaf
                })
                return leaf
            }
            while (withControls > 0 && !visible(blocks[withControls])) withControls--
            // Each block's text starts after how many of the suggestion's
            // characters (a caret in a suggested fence is placed by them).
            const starts: number[] = []
            blocks.reduce((at, node) => (starts.push(at), at + node.textContent.length), 0)
            // Runs of suggested fences: one code window each, drawn by
            // codeblock (suggested-code.ts), the run's fences its tabs.
            const fenceRun = (i: number) => {
                let end = i
                while (end < blocks.length && blocks[end].type.name === FENCE) end++
                return end
            }
            // A window opens its blocks on the note's filesystem (a name
            // only, nothing read): without one, the card below.
            const windowed = !!persistenceOf(editor)?.options.fs
            for (let i = 0; i < blocks.length; ) {
                if (blocks[i].type.name !== FENCE || !windowed) {
                    i++
                    continue
                }
                const end = fenceRun(i)
                const run = blocks.slice(i, end)
                const runStarts = starts.slice(i, end)
                const last = withControls >= i && withControls < end
                const first = i
                const attributes = { 'data-suggestion': tip, title }
                const tagFor = (fence: PMNode) => {
                    const proposal = fence.attrs.file ? files.find((file) => file.path === fence.attrs.file) : undefined
                    if (!proposal) return null
                    const tag = document.createElement('span')
                    tag.className = 'ezco-mde-suggestion-fence-tag'
                    tag.textContent = proposal.hidden ? 'a hidden path: never written' : proposal.exists ? 'a file of this name exists' : 'new file'
                    if (proposal.exists || proposal.hidden) tag.classList.add('is-conflict')
                    return tag
                }
                const destroyers = new WeakMap<Node, () => void>()
                const args: WindowArgs = {
                    tip,
                    fences: run,
                    starts: runStarts,
                    controls: (fence) => {
                        const tag = tagFor(fence)
                        const ctl = last ? makeControls() : null
                        if (!tag && !ctl) return null
                        const slot = document.createElement('span')
                        slot.className = 'ezco-mde-suggestion-code-controls'
                        if (tag) slot.append(tag)
                        if (ctl) slot.append(ctl)
                        return slot
                    },
                    attributes,
                }
                // Kept while the suggester types on (nothing flashes): by the
                // suggestion's first change (its tip moves with every word),
                // the run's place and its fences' names; a new text is sent
                // to the window drawn (`updateSuggestedWindow`, after the
                // view's update). The controls look the suggestion up at
                // their press (`now()`), so kept ones act on it as it is.
                const kept = `${group.members[0]}-${first}-${hashOf(run.map((n) => `${n.attrs.file ?? ''}:${n.attrs.language ?? ''}`).join('|'))}${last ? `-${stateKey}` : ''}`
                windowUpdates.set(kept, args)
                decorations.push(Decoration.widget(group.to, () => {
                    const made = suggestedWindow(editor, kept, args)
                    if (!made) return document.createElement('span')
                    destroyers.set(made.dom, made.destroy)
                    return made.dom
                }, {
                    side: 1 + first,
                    key: `win-${kept}`,
                    stopEvent: () => true,
                    ignoreSelection: true,
                    destroy: (dom: Node) => destroyers.get(dom)?.(),
                }))
                i = end
            }
            blocks.forEach((node, i) => {
                // Drawn above as a code window.
                if (node.type.name === FENCE && windowed) return
                const last = i === withControls
                decorations.push(Decoration.widget(group.to, () => {
                    let dom = serializer.serializeNode(node) as HTMLElement
                    // A void element (a divider) holds nothing: wrapped, so
                    // the controls stand beside it.
                    if (last && /^(HR|IMG|BR)$/.test(dom.tagName)) {
                        const wrap = document.createElement('div')
                        wrap.className = 'ezco-mde-suggestion-void'
                        wrap.append(dom)
                        dom = wrap
                    }
                    dom.classList.add('ezco-mde-suggestion-ins', 'is-block')
                    dom.contentEditable = 'false'
                    dom.dataset.suggestion = tip
                    dom.title = title
                    if (last) {
                        const ctl = makeControls()
                        if (ctl) attachControls(lastLine(dom), ctl)
                    }
                    return dom
                }, { side: 1 + i, key: `ins-${tip}-${i}-${hashOf(JSON.stringify(node.toJSON()))}-p${previewsIn.get(editor) ?? 0}${last ? `-${stateKey}` : ''}`, stopEvent: () => true, ignoreSelection: true }))
            })
            // Only struck (blocks taken out): the controls at the end of the
            // last struck block's text, or after it when it has none.
            if (blocks.length === 0 && ownsControls && struck.length > 0 && !controlsInFence) {
                let at = group.to
                const { pos, node } = struck[struck.length - 1]
                node.descendants((child, offset) => {
                    if (child.isTextblock) at = pos + 1 + offset + child.nodeSize - 1
                    return !child.isTextblock
                })
                if (node.isTextblock) at = pos + node.nodeSize - 1
                decorations.push(Decoration.widget(at, () => makeControls()!, { side: 2, key: `controls-${tip}-${at}-${stateKey}`, stopEvent: () => true, ignoreSelection: true }))
            }
        }
        // A suggestion of this replica's that was rejected: shown where it
        // stood, struck and muted, with who rejected it, until put away.
        for (const notice of session.rejections()) {
            decorations.push(Decoration.widget(Math.min(notice.from, state.doc.content.size), (view, getPos) => rejected(view, storage, notice, getPos), { side: 1, key: `rejected-${notice.time}-${notice.from}`, stopEvent: () => true, ignoreSelection: true }))
        }
        // A commenter's own suggestions, in their own note: drawn by
        // own-suggestions.ts, at every edit.
        return DecorationSet.create(state.doc, decorations)
    }
    return new Plugin<DecorationSet>({
        key: suggestionsKey,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, set, _old, state) => (tr.getMeta(suggestionsKey) ? decorate(state) : tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
        },
        view: () => ({
            update: () => {
                for (const [kept, args] of windowUpdates) updateSuggestedWindow(editor, kept, args)
                windowUpdates.clear()
            },
        }),
        props: {
            decorations: (state) => suggestionsKey.getState(state),
            handleKeyDown: (view, event) => {
                // End on the last line of a block whose end holds a suggestion
                // (its words and ✓/× drawn there, not editable; or one's own
                // rejected one, struck, with its notice): the block's end. Firefox's End stopped short of that widget and did not
                // move, so ↓ went on to the next block and ✓ was never reached.
                if (event.key === 'End' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                    const { $head, empty } = view.state.selection
                    if (!empty || !$head.parent.isTextblock) return false
                    const end = $head.end()
                    if ($head.pos === end) return false
                    const atEnd = [...view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-controls, .ezco-mde-suggestion-withdraw, .ezco-mde-suggestion-ins, .ezco-mde-suggestion-rejected')].some((dom) => {
                        try {
                            return view.posAtDOM(dom, 0) === end
                        } catch {
                            return false
                        }
                    })
                    if (!atEnd) return false
                    // Only from the block's last line of its own text (End is
                    // the line's end): the caret's line and the end's are one.
                    const here = view.coordsAtPos($head.pos)
                    const last = view.coordsAtPos(end, -1)
                    if (here.bottom < last.top + 1) return false
                    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)))
                    event.preventDefault()
                    return true
                }
                // ↓ at the end of a block: the controls of a suggestion in
                // it, or of one standing between it and the next block of
                // text (blocks a suggestion adds after it).
                if (event.key === 'ArrowUp') {
                    // ↑ at the start of a block: the controls of a suggestion
                    // standing between it and the block of text before (a
                    // suggested property, drawn after the front matter).
                    const { $head } = view.state.selection
                    if ($head.parentOffset !== 0 && !view.endOfTextblock('up')) return false
                    const previous = Selection.findFrom(view.state.doc.resolve($head.before()), -1, true)
                    const since = previous ? previous.$from.end() : 0
                    const here = [...view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-controls, .ezco-mde-suggestion-withdraw')].find((dom) => {
                        const pos = view.posAtDOM(dom, 0)
                        return pos >= since && pos <= $head.start()
                    })
                    const first = here?.querySelector('button')
                    if (!first) return false
                    event.preventDefault()
                    first.focus()
                    return true
                }
                if (event.key !== 'ArrowDown') return false
                const { $head } = view.state.selection
                // At the block's last line. Or at its text's end: Chromium's
                // `endOfTextblock` measures the caret's line and said no with
                // a peer's caret drawn at the same place.
                // Or on the line holding the block's last own words, when the
                // lines below are a suggestion's drawn words (they wrap): ↓
                // finds nothing editable there and stopped at the block's end.
                const onLastOwnLine = () => {
                    if (!$head.parent.isTextblock) return false
                    const here = view.coordsAtPos($head.pos)
                    const last = view.coordsAtPos($head.end(), -1)
                    return here.bottom >= last.top + 1
                }
                if (!view.endOfTextblock('down') && !($head.parent.isTextblock && $head.parentOffset === $head.parent.content.size) && !onLastOwnLine()) return false
                const next = Selection.findFrom(view.state.doc.resolve($head.after()), 1, true)
                const until = next ? next.$from.start() - 1 : view.state.doc.content.size
                const here = [...view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-controls, .ezco-mde-suggestion-withdraw')].find((dom) => {
                    const pos = view.posAtDOM(dom, 0)
                    return pos >= $head.start() && pos <= until
                })
                const first = here?.querySelector('button')
                if (!first) return false
                event.preventDefault()
                first.focus()
                return true
            },
        },
    })
}

/** Redraw the suggestions (a session update: one held, one accepted). */
export function redrawSuggestions(view: EditorView): void {
    view.dispatch(view.state.tr.setMeta(suggestionsKey, true))
}

const keyOfAuthor = (author: string) => {
    const bytes = new Uint8Array((author.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// ------------------------------------------------------------------------------
// Presence
// ------------------------------------------------------------------------------

interface Caret {
    key: string
    name: string
    hue: number
    /** The last cursor this replica could place, and the newest heard, when
     *  it names a character not here yet (a presence can come before the
     *  change it follows, which waits for its verification). */
    cursor: string
    next: string | null
    /** The other end of their selection (an Automerge cursor, as `cursor`),
     *  or null with none. */
    anchor: string | null
    port: LivePort
    seen: number
    /** When its connection went with none to the person standing
     *  (`prune`): it goes `grace` later unless they are heard again. */
    orphaned?: number
    /** Where it was last drawn in this note (a position), and its
     *  selection's other end there; null when it is drawn nowhere. */
    at: number | null
    anchorAt: number | null
}

export interface Presence {
    plugin: Plugin
    /** A peer's presence message. */
    receive(body: Record<string, unknown>, from: LivePort): void
    /** The session's peers changed: carets of those gone are dropped. */
    prune(): void
    /** This replica's selection, sent (throttled; `now`, at once: a change
     *  made here, which the others are about to show; `again`, even where
     *  it was last sent: a peer back from another file has none). */
    send(now?: boolean, again?: boolean): void
    /** The carets drawn again (a held change arrived: a caret naming one
     *  of its characters can be placed now). */
    redraw(): void
    carets(): Caret[]
    /** This replica's caret waits for the throttle to be sent (tests). */
    pending(): boolean
}

/** The changes' op ranges, by hash (a change is immutable). */
const opRanges = new Map<string, { actor: string; from: number; to: number }>()

/**
 * Where a caret naming a character of a held suggestion is drawn: the end
 * of the suggestion group that holds the change which inserted it, or null
 * when no held change has it. A cursor is `<counter>@<actor>`, the op that
 * made the character.
 */
function heldCaretPosition(session: LiveSession, doc: PMNode, cursor: string, key: string): { pos: number; tip: string; offset: number } | null {
    const m = /^(\d+)@([0-9a-f]+)$/.exec(cursor)
    if (!m) return null
    const counter = Number(m[1])
    const actor = m[2]
    let hash: string | null = null
    for (const held of session.suggestions()) {
        if (held.dropped) continue
        let range = opRanges.get(held.hash)
        if (!range) {
            const decoded = decodeChange(held.change.bytes)
            range = { actor: decoded.actor, from: decoded.startOp, to: decoded.startOp + decoded.ops.length }
            opRanges.set(held.hash, range)
        }
        if (range.actor === actor && counter >= range.from && counter < range.to) {
            hash = held.hash
            break
        }
    }
    if (!hash) return null
    // The suggestion of this caret's writer that holds the change (another
    // suggester's never: their changes may build on hers).
    const group = suggestionGroups(session, doc).find((g) => g.members.includes(hash!) && keyOfAuthor(g.author) === key)
    if (!group) return null
    return { pos: group.to, tip: group.tip, offset: offsetInGroup(session, group.members, `${counter}@${actor}`) }
}

/**
 * Where, in a group's inserted text, the character an op made stands
 * (characters before it, plus one): the group's changes replayed as a
 * sequence (each insertion after the element it names, each deletion
 * taken out), which is what their order makes of the text with no one
 * else typing in it. Approximate otherwise; the caret's drawing clamps it.
 */
function offsetInGroup(session: LiveSession, members: string[], target: string): number {
    const byHash = new Map(session.suggestions().map((s) => [s.hash, s]))
    // Each element inserted, and whether it is a character (a block's
    // marker, made by Enter, is an element of the text with no character
    // drawn: the drawing has a new block there instead).
    const order: { id: string; char: boolean }[] = []
    for (const hash of members) {
        const held = byHash.get(hash)
        if (!held) continue
        const decoded = decodeChange(held.change.bytes)
        decoded.ops.forEach((op, i) => {
            const id = `${decoded.startOp + i}@${decoded.actor}`
            const o = op as { action: string; insert?: boolean; elemId?: string; value?: unknown }
            if (o.action === 'del' && o.elemId) {
                const at = order.findIndex((e) => e.id === o.elemId)
                if (at >= 0) order.splice(at, 1)
            } else if (o.insert) {
                const after = o.elemId ? order.findIndex((e) => e.id === o.elemId) : -1
                order.splice(after + 1, 0, { id, char: o.action === 'set' && typeof o.value === 'string' })
            }
        })
    }
    const at = order.findIndex((e) => e.id === target)
    const chars = order.slice(0, at < 0 ? order.length : at + 1).filter((e) => e.char).length
    // A marker named (the caret right after Enter): the start of its block,
    // before the next character; a negative offset says so.
    return at >= 0 && !order[at].char ? -(chars + 1) : chars
}

/** Whether the character after `offset` of suggestion `tip`'s inserted
 *  text (`offsetInGroup`) stands in one of its top-level fences: those
 *  are drawn as code windows, which draw the caret. */
function fenceOffsetIn(session: LiveSession, doc: PMNode, tip: string, offset: number): boolean {
    const group = suggestionGroups(session, doc).find((g) => g.tip === tip)
    if (!group || group.shape !== 'block') return false
    const chars = offset < 0 ? -offset - 1 : offset
    let start = 0
    let found = false
    group.content.forEach((node) => {
        const end = start + node.textContent.length
        if (node.type.name === FENCE && (offset < 0 ? chars === start : chars >= start && chars <= end)) found = true
        start = end
    })
    return found
}

/**
 * How many of an in-fence suggestion's proposed characters stand before
 * the caret `cursor` (a character it proposes), counted in the code's
 * order (`codeDiff`'s runs, as codeblock draws them): read from where the
 * cursor is in the suggestion's fork. `offsetInGroup` counts in the order
 * the characters were typed, which is not the code's when some follow the
 * note's own characters (" green" after "red", then a line after "blue").
 */
function pendingOffset(session: LiveSession, doc: PMNode, tip: string, cursor: string): number | null {
    const group = suggestionGroups(session, doc).find((g) => g.tip === tip)
    const at = session.suggestedPosition(tip, cursor)
    if (!group || group.shape !== 'inline' || at === null) return null
    const k = at - group.from
    const runs = codeDiff(doc.textBetween(group.from, group.to), textOf(group.content))
    let a = 0
    let b = 0
    let inserted = 0
    for (const run of runs) {
        b += run.from - a
        if (k <= b) return inserted
        const take = Math.min(run.insert.length, k - b)
        inserted += take
        if (take < run.insert.length) return inserted
        b += run.insert.length
        a = run.to
    }
    return inserted
}

/** The end of `key`'s latest suggestion (by its tip's time), or null. */
function latestSuggestionEnd(session: LiveSession, doc: PMNode, key: string): number | null {
    const time = new Map(session.suggestions().map((s) => [s.hash, s.time]))
    const theirs = suggestionGroups(session, doc).filter((group) => keyOfAuthor(group.author) === key)
    if (!theirs.length) return null
    return theirs.reduce((latest, group) => ((time.get(group.tip) ?? 0) >= (time.get(latest.tip) ?? 0) ? group : latest)).to
}

/** Presence's windows (ms): see `LiveHostOptions.presenceTiming`. */
export interface PresenceTiming {
    /** The least time between two sends of this replica's caret (100). */
    throttle?: number
    /** How often this replica's caret is said again, so an idle peer's
     *  stays drawn (10 s). */
    heartbeat?: number
    /** A peer's caret not heard of for this long goes (30 s). */
    forget?: number
    /** How often carets are looked at for that (5 s). */
    sweep?: number
    /** How long a caret outlives its connection when no other connection
     *  to its person stands (500 ms): a connection closed and opened again
     *  (the relay's) left the caret undrawn until the next message. A
     *  person who leaves says so (`bye`, `away`) and goes at once. */
    grace?: number
}

export function presence(editor: Editor, storage: LiveStorage, hueOf: (key: string) => number, timing: PresenceTiming = {}): Presence {
    const throttle = timing.throttle ?? 100
    const carets = new Map<string, Caret>()
    let last = 0
    let pending: ReturnType<typeof setTimeout> | null = null
    let sentCursor: string | null = null
    const enabled = () => settingsOf(editor)?.get('live.presence') !== false && storage.presenceAllowed()

    const decorate = (state: EditorState): DecorationSet => {
        const session = storage.session
        if (!session || !enabled()) return DecorationSet.empty
        const decorations: Decoration[] = []
        for (const caret of carets.values()) {
            caret.hue = hueOf(caret.key)
            // Against the state being made, not the view's (a peer's change
            // being dispatched: the CRDT is ahead of the view then).
            let pos: number | null = null
            // Drawn after a suggestion's inserted words (side 1) and before
            // its bar (side 2) when it stands in that suggestion.
            let inSuggestion = false
            /** Within a suggestion's inserted words: which, and after how many characters. */
            let within: { tip: string; offset: number } | null = null
            if (caret.next !== null) {
                pos = session.positionOf(caret.next, state.doc)
                if (pos !== null) {
                    caret.cursor = caret.next
                    caret.next = null
                } else {
                    // A commenter typing: the cursor names a character of a
                    // suggestion held beside the note. Drawn where that
                    // suggestion stands (its group's end), not left where
                    // the caret was before (Chromium kept it there).
                    const held = heldCaretPosition(session, state.doc, caret.next, caret.key)
                    if (held) {
                        pos = held.pos
                        inSuggestion = true
                        within = { tip: held.tip, offset: held.offset }
                    }
                }
            }
            pos ??= session.positionOf(caret.cursor, state.doc)
            // A commenter's caret in their own pending suggestion names a
            // character this replica holds beside the note, not in it:
            // drawn where that suggestion stands (the end of its latest),
            // not nowhere (the peer back from another file saw none).
            if (pos === null) {
                pos = latestSuggestionEnd(session, state.doc, caret.key)
                if (pos !== null) inSuggestion = true
            }
            caret.at = null
            caret.anchorAt = null
            // In a suggested fence (drawn as a code window by its suggestion,
            // suggested-code.ts): its caret is that window's to draw.
            const inWindow = within ? fenceOffsetIn(session, state.doc, within.tip, within.offset) : false
            showHeldCaret(editor, caret.key, inWindow && within ? { tip: within.tip, offset: within.offset, caret: { key: caret.key, name: caret.name, attributes: { 'data-author': caret.key, 'data-author-hue': String(caret.hue) } } } : null)
            if (inWindow) continue
            if (pos === null || pos > state.doc.content.size) continue
            // A caret in the front matter (a note opened puts it at its
            // start, which is there) is drawn where the note's text begins:
            // the front matter's text is hidden at rest, and a caret in it
            // was drawn nowhere a person could see.
            const first = state.doc.firstChild
            if (first?.type.name === 'frontMatter' && pos <= first.nodeSize) pos = Math.min(first.nodeSize + 1, state.doc.content.size)
            const at = TextSelection.near(state.doc.resolve(pos)).head
            caret.at = at
            // Their selection's other end, where it resolves (an anchor
            // naming a character not here yet draws the caret alone).
            // TODO: an end in a commenter's own pending text (held beside
            // the note, `inSuggestion`) is not resolved either: such a
            // selection degrades to the caret alone. Drawing it needs the
            // anchor placed in the suggestion's drawn words, as the caret is
            // (`heldCaretPosition`).
            const anchorPos = caret.anchor && !inSuggestion ? session.positionOf(caret.anchor, state.doc) : null
            caret.anchorAt = anchorPos !== null && anchorPos <= state.doc.content.size ? anchorPos : null
            const attributes = { 'data-author': caret.key, 'data-author-hue': String(caret.hue) }
            // Their selection, in their hue, under the caret: in prose an
            // inline decoration over the range (ProseMirror splits it per
            // text node, across blocks too); in each fence it passes
            // through, the code block's own selection mark (a fence draws
            // nothing of ProseMirror's inside it), the caret's own fence
            // with the caret below.
            if (caret.anchorAt !== null && caret.anchorAt !== at) {
                const from = Math.min(at, caret.anchorAt)
                const to = Math.max(at, caret.anchorAt)
                decorations.push(Decoration.inline(from, to, { class: 'ezco-mde-presence-selection', ...attributes }, { presenceSelection: caret.key }))
                state.doc.nodesBetween(from, to, (node, pos) => {
                    if (node.type.name !== 'ezcodeBlock') return !node.isTextblock
                    const start = pos + 1
                    const end = pos + node.nodeSize - 1
                    // The caret's own fence is drawn with the caret, below.
                    if (at >= start && at <= end) return false
                    const lo = Math.max(from, start)
                    const hi = Math.min(to, end)
                    if (hi <= lo) return false
                    const peer: CodePeerSpec = { key: caret.key, name: caret.name, anchorDelta: lo - hi, caret: false, attributes }
                    decorations.push(Decoration.widget(hi, () => document.createElement('span'), { side: 1, key: `presence-code-sel-${caret.key}-${caret.hue}-${hi - lo}`, ignoreSelection: true, [CODE_PEER]: peer }))
                    return false
                })
            }
            // Inside a fence: drawn by its code block (code-inner.ts), with
            // the selection's part in this fence (the other end clamped to
            // the fence when it lies outside). ProseMirror draws nothing
            // inside a node view without content.
            const $at = state.doc.resolve(at)
            if ($at.parent.type.name === 'ezcodeBlock') {
                const start = $at.start()
                const end = $at.end()
                const delta = caret.anchorAt !== null && !inSuggestion ? Math.max(start, Math.min(end, caret.anchorAt)) - at : 0
                // In the suggester's own pending words (a suggestion inside
                // this fence): drawn among them, after the characters it
                // follows, as the suggester has it (codeblock places it by
                // the suggestion's parts).
                const inside = within ? { id: within.tip, offset: pendingOffset(session, state.doc, within.tip, caret.next ?? caret.cursor) ?? within.offset } : undefined
                const peer: CodePeerSpec = { key: caret.key, name: caret.name, anchorDelta: delta, inSuggestion: inside, attributes }
                decorations.push(Decoration.widget(at, () => document.createElement('span'), { side: 1, key: `presence-code-${caret.key}-${caret.name}-${caret.hue}-${delta}-${inside ? `${inside.id}:${inside.offset}` : ''}`, ignoreSelection: true, [CODE_PEER]: peer }))
                continue
            }
            decorations.push(Decoration.widget(at, () => {
                // Chrome, not content: not editable (ProseMirror ignores what
                // happens inside), not selectable, not hit by the pointer
                // (styles.ts), an empty inline box with the bar and the tag
                // drawn out of the flow, so a click where it stands places the
                // caret in the text under it.
                const dom = document.createElement('span')
                dom.className = 'ezco-mde-presence'
                dom.contentEditable = 'false'
                dom.dataset.authorHue = String(caret.hue)
                dom.dataset.author = caret.key
                const bar = document.createElement('span')
                bar.className = 'ezco-mde-presence-bar'
                const tag = document.createElement('span')
                tag.className = 'ezco-mde-presence-name'
                tag.textContent = caret.name
                dom.append(bar, tag)
                // Inside a suggestion's inserted words (the caret's writer
                // went back into them): the bar and tag moved over the
                // character it follows, measured once both are drawn.
                if (within) {
                    const { tip, offset } = within
                    requestAnimationFrame(() => {
                        // The suggestion's drawn text, piece by piece (an
                        // insertion inline, or blocks: items, paragraphs),
                        // without its controls or anyone's caret.
                        const root = dom.closest('.ezco-mde-body') ?? document
                        const texts: Text[] = []
                        for (const piece of root.querySelectorAll<HTMLElement>(`.ezco-mde-suggestion-ins[data-suggestion="${CSS.escape(tip)}"]`)) {
                            const walker = document.createTreeWalker(piece, NodeFilter.SHOW_TEXT, {
                                acceptNode: (n) => (n.parentElement?.closest('.ezco-mde-suggestion-controls, .ezco-mde-presence') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
                            })
                            for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent) texts.push(n as Text)
                        }
                        if (!texts.length) return
                        // The k-th character (1-based) of the drawn text.
                        const charRect = (k: number) => {
                            let left = k
                            for (const text of texts) {
                                const length = text.textContent!.length
                                if (left <= length) {
                                    const range = document.createRange()
                                    range.setStart(text, left - 1)
                                    range.setEnd(text, left)
                                    const rects = range.getClientRects()
                                    return rects[rects.length - 1] ?? null
                                }
                                left -= length
                            }
                            return null
                        }
                        const total = texts.reduce((n, text) => n + text.textContent!.length, 0)
                        let at: { left: number; top: number } | null = null
                        if (offset < 0) {
                            // At a block's start: before its first character.
                            const next = charRect(Math.min(-offset, total))
                            if (next) at = -offset <= total ? { left: next.left, top: next.top } : { left: next.right, top: next.top }
                        } else {
                            const char = charRect(Math.min(Math.max(1, offset), total))
                            if (char) at = { left: char.right, top: char.top }
                        }
                        if (!at) return
                        const here = dom.getBoundingClientRect()
                        const shift = `translate(${at.left - here.left}px, ${at.top - here.top}px)`
                        bar.style.transform = shift
                        tag.style.transform = shift
                    })
                }
                return dom
                // `side: 1`: drawn after the position, so this editor's own
                // caret at the same position stands before it, in the text.
            }, { side: inSuggestion ? 1.5 : 1, key: `presence-${caret.key}-${caret.name}-${inSuggestion}-${within?.tip ?? ''}-${within?.offset ?? ''}`, ignoreSelection: true }))
        }
        return DecorationSet.create(state.doc, decorations)
    }

    const redraw = () => {
        // The people drawn (and this replica) are the people present: their
        // tints spread apart (live.ts `setPresent`); everything tinted by
        // person is drawn again when one moves (the status's circles, the
        // authors' tints).
        const self = shareOf(editor)?.state?.share?.device.id
        if (setPresent(storage, [...(self ? [self] : []), ...carets.keys()])) (storage as { notify?: () => void }).notify?.()
        viewOf(editor)?.dispatch(editor.state.tr.setMeta(presenceKey, true))
    }

    const send = (immediately = false, again = false) => {
        // `again`: sent even if it is where it was last said to be (a peer
        // that was away has no caret of this replica's any more).
        if (again) sentCursor = null
        const session = storage.session
        const share = shareOf(editor)?.state?.share
        if (!session || !share || !enabled()) return
        const now = Date.now()
        // The caret as it is when the message goes, not when it was asked for.
        const go = () => {
            pending = null
            const { head, anchor: anchorPos, empty } = editor.state.selection
            const cursor = storage.session?.cursorAt(head)
            // The selection's other end, as a cursor too (`anchor`): drawn by
            // the others as a selection (inside a fence by its code block;
            // prose selections are the presence-selection stream's).
            const anchor = empty ? null : storage.session?.cursorAt(anchorPos) ?? null
            const said = `${cursor}|${anchor ?? ''}`
            if (!cursor || said === sentCursor) return
            last = Date.now()
            sentCursor = said
            session.sendEphemeral({ t: 'presence', key: share.device.id, name: storage.nameOf(share.device.id) === 'You' ? shortName(share) : storage.nameOf(share.device.id), cursor, ...(anchor ? { anchor } : {}) })
        }
        if (immediately || now - last >= throttle) {
            if (pending) clearTimeout(pending)
            go()
        } else if (!pending) pending = setTimeout(go, throttle - (now - last))
    }

    // This replica's caret again every 10 s, so an idle peer's stays; and
    // carets of peers silent for half a minute go. Kept by the plugin's
    // view: ProseMirror builds every plugin view again when a plugin is
    // registered (live mode's own, as it starts), and timers made once and
    // cleared by the first view's `destroy` stopped for good there.
    const startTimers = () => {
        const heartbeat = setInterval(() => {
            sentCursor = null
            send()
        }, timing.heartbeat ?? 10_000)
        const sweep = setInterval(() => {
            const cutoff = Date.now() - (timing.forget ?? 30_000)
            let gone = false
            for (const [key, caret] of carets) if (caret.seen < cutoff) gone = carets.delete(key) || gone
            if (gone) redraw()
        }, timing.sweep ?? 5000)
        return () => {
            clearInterval(heartbeat)
            clearInterval(sweep)
        }
    }

    const plugin = new Plugin<DecorationSet>({
        key: presenceKey,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, set, _old, state) => (tr.getMeta(presenceKey) || tr.docChanged ? decorate(state) : set),
        },
        props: { decorations: (state) => presenceKey.getState(state) },
        view: () => {
            const stopTimers = startTimers()
            return {
                update: (view, previous) => {
                    if (!previous.selection.eq(view.state.selection) || previous.doc !== view.state.doc) send()
                },
                destroy: () => {
                    stopTimers()
                    if (pending) clearTimeout(pending)
                    pending = null
                    if (pruneAgain) clearTimeout(pruneAgain)
                    pruneAgain = null
                },
            }
        },
    })

    let pruneAgain: ReturnType<typeof setTimeout> | null = null
    const api: Presence = {
        plugin,
        receive(body, from) {
            // A peer leaving says so (a `MessagePort`'s close is not heard in
            // every browser), or that it left the note for another file
            // (`away`, live.ts): its caret goes.
            if (body.t === 'bye' || body.t === 'away') {
                // A `bye` on a connection replaced by another to the same
                // person (twins, live.ts) is the old connection's, not the
                // person's: the caret moves to the one that stands.
                const remote = (from as { remote?: string }).remote
                const successor = body.t === 'bye' && remote ? (storage.session?.peers() ?? []).find((port) => port !== from && (port as { remote?: string }).remote === remote) : undefined
                for (const [key, caret] of carets) {
                    if (caret.port !== from) continue
                    if (successor) caret.port = successor
                    else carets.delete(key)
                }
                if (!successor) redraw()
                return
            }
            if (body.t !== 'presence' || typeof body.key !== 'string' || typeof body.cursor !== 'string') return
            // The key a caret names must be the one the transport proved at
            // the other end of its connection, where there is one.
            const proven = (from as { remote?: string }).remote
            if (proven !== undefined && proven !== body.key) return
            const share = shareOf(editor)?.state?.share
            // Only a holder's: a caret naming a key with no grant is not drawn.
            if (share && !share.auth.roleOf(body.key)) return
            const known = carets.get(body.key)
            const anchor = typeof body.anchor === 'string' ? body.anchor : null
            carets.set(body.key, { key: body.key, name: String(body.name ?? body.key.slice(0, 8)).slice(0, 40), hue: hueOf(body.key), cursor: known?.cursor ?? body.cursor, next: body.cursor, anchor, port: from, seen: Date.now(), at: known?.at ?? null, anchorAt: known?.anchorAt ?? null })
            redraw()
        },
        prune() {
            const live = storage.session?.peers() ?? []
            const peers = new Set(live)
            // A caret is a person's, not a connection's: when its port is
            // gone but another connection to the same person stands (the
            // relay replaced it: a new port proven to the same `remote`),
            // it moves to that port and stays drawn. Dropped and drawn
            // again by the next presence message, it vanished for frames.
            const remoteOf = (port: LivePort) => (port as { remote?: string }).remote
            // With none standing, it outlives the connection by `grace`: a
            // connection closed and opened again (the relay's churn,
            // SESSION.md) is followed by the person's next message within
            // frames, which takes the caret over (`receive` sets it anew).
            const grace = timing.grace ?? 500
            const now = Date.now()
            let gone = false
            let orphans = false
            for (const [key, caret] of carets) {
                if (peers.has(caret.port)) continue
                const remote = remoteOf(caret.port) ?? key
                const successor = live.find((port) => remoteOf(port) === remote)
                if (successor) {
                    caret.port = successor
                    caret.orphaned = undefined
                } else if (caret.orphaned === undefined) {
                    caret.orphaned = now
                    orphans = true
                } else if (now - caret.orphaned >= grace) gone = carets.delete(key) || gone
                else orphans = true
            }
            if (gone) redraw()
            if (orphans) {
                if (pruneAgain) clearTimeout(pruneAgain)
                pruneAgain = setTimeout(() => {
                    pruneAgain = null
                    api.prune()
                }, grace)
            }
        },
        send,
        redraw: () => {
            if (carets.size) redraw()
        },
        carets: () => [...carets.values()],
        pending: () => pending !== null,
    }
    return api
}

/** What this device is called to the others: its grant's name, else its key's start. */
function shortName(share: { device: { id: string }; auth: { all(): { kind: string; subject?: string; name?: string }[] } }): string {
    const named = share.auth.all().find((record) => record.kind === 'grant' && record.subject === share.device.id && record.name)
    return named?.name ?? share.device.id.slice(0, 8)
}
