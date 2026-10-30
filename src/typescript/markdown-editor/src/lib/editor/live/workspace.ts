import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { covers } from '@joinezco/vault'
import { decodeChange } from '@automerge/automerge/slim'
import { settingsOf } from '../settings'
import { shareOf, viewOf } from './share'
import type { LiveStorage } from './live'
import type { LivePort, LiveSession, RejectionNotice } from './sync-plugin'
import type { Node as PMNode } from '@tiptap/pm/model'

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

const suggestionsKey = new PluginKey<DecorationSet>('liveSuggestions')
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
    const start = a.content.findDiffStart(b.content)
    if (start == null) return null
    let { a: endA, b: endB } = a.content.findDiffEnd(b.content)!
    const overlap = start - Math.min(endA, endB)
    if (overlap > 0) {
        endA += overlap
        endB += overlap
    }
    return { from: start, toA: endA, toB: endB, inserted: b.textBetween(start, endB, '\n') }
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
        const from = back(range.from, group.baseChain)
        const to = Math.max(from, back(range.toA, group.baseChain))
        out.push({ tip, members: group.members, author, before: group.before, from, to, inserted: range.inserted, deleted: doc.textBetween(from, to, '\n'), earlier: [], later: [], chain: group.baseChain, root: group.root })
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
    const out = new Set(group.members)
    for (let grew = true; grew; ) {
        grew = false
        for (const s of session.suggestions()) {
            if (s.dropped || out.has(s.hash) || s.author !== group.author) continue
            if (s.deps.some((dep) => out.has(dep))) {
                out.add(s.hash)
                grew = true
            }
        }
    }
    session.rejectSuggestions([...out])
}

/** The bar under a suggestion: who suggested it (and, when another
 *  suggestion overlaps it, which text it is), Accept, Reject. Pointing at
 *  it outlines its text. */
function bar(view: EditorView, storage: LiveStorage, group: SuggestionGroup, canAccept: boolean, named: boolean): HTMLElement {
    const dom = document.createElement('span')
    dom.className = 'ezco-mde-suggestion-bar'
    dom.dataset.suggestion = group.tip
    dom.contentEditable = 'false'
    const who = document.createElement('span')
    who.className = 'ezco-mde-suggestion-who'
    const name = storage.nameOf(keyOfAuthor(group.author))
    const what = group.inserted ? `“${quote(group.inserted)}”` : `deleting “${quote(group.deleted)}”`
    who.textContent = `Suggested by ${name}${named ? ` · ${what}` : ''}${canAccept ? '' : ' · pending'}`
    dom.title = group.inserted ? `${name} suggests “${group.inserted}”${group.deleted ? ` for “${group.deleted}”` : ''}` : `${name} suggests deleting “${group.deleted}”`
    dom.append(who)
    // Outlined: the text a button would take or drop (its own, and the
    // suggestions it brings or drops with it), or, the bar pointed at, its own.
    const outline = (on: boolean, tips: string[] = [group.tip]) => {
        for (const el of view.dom.querySelectorAll<HTMLElement>('[data-suggestion]:not(.ezco-mde-suggestion-bar)')) {
            el.classList.toggle('is-pointed', on && tips.includes(el.dataset.suggestion!))
        }
    }
    dom.addEventListener('mouseenter', () => outline(true))
    dom.addEventListener('mouseleave', () => outline(false))
    if (canAccept) {
        const more = (n: number) => (n > 0 ? ` and ${n} more` : '')
        const accept = button(`Accept${more(group.earlier.length)}`, () => {
            storage.session?.acceptSuggestion(group.tip)
            view.focus()
        })
        accept.classList.add('is-accept')
        if (group.before > 0) accept.title = `With the ${group.before === 1 ? 'suggestion' : `${group.before} suggestions`} of ${name}’s it was made on`
        const reject = button(`Reject${more(group.later.length)}`, () => {
            if (storage.session) rejectGroup(storage.session, group)
            view.focus()
        })
        if (group.later.length > 0) reject.title = `With the ${group.later.length === 1 ? 'suggestion' : `${group.later.length} suggestions`} of ${name}’s made on it`
        dom.append(accept, reject)
        const affects = (b: HTMLButtonElement) => (b === accept ? [group.tip, ...group.earlier] : [group.tip, ...group.later])
        for (const b of [accept, reject]) {
            b.addEventListener('mouseenter', () => outline(true, affects(b)))
            b.addEventListener('mouseleave', () => outline(true))
            b.addEventListener('focus', () => outline(true, affects(b)))
        }
        dom.addEventListener('focusout', () => outline(false))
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
    }
    return dom
}

/** How long a rejection's notice stays unless put away sooner (ms). */
const NOTICE_MS = 15_000

/** A rejected suggestion of one's own, where it stood: its text struck and
 *  muted, "Rejected by Alice", and a × to put it away. */
function rejected(view: EditorView, storage: LiveStorage, notice: RejectionNotice): HTMLElement {
    const dom = document.createElement('span')
    dom.className = 'ezco-mde-suggestion-rejected'
    dom.contentEditable = 'false'
    const by = notice.by ? storage.nameOf(keyOfAuthor(notice.by)) : 'someone'
    dom.title = `Rejected by ${by}: it was never in the note`
    const text = document.createElement('span')
    text.className = 'ezco-mde-suggestion-rejected-text'
    text.textContent = notice.text
    const bar = document.createElement('span')
    bar.className = 'ezco-mde-suggestion-bar'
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

export function suggestionsPlugin(editor: Editor, storage: LiveStorage): Plugin {
    const decorate = (state: EditorState): DecorationSet => {
        const session = storage.session
        if (!session) return DecorationSet.empty
        const share = shareOf(editor)?.state?.share
        const canAccept = !share || covers(share.role, 'contribute')
        const decorations: Decoration[] = []
        const groups = suggestionGroups(session, state.doc)
        // Two suggestions over one stretch (two suggesters): each bar says
        // which text it is about.
        const overlaps = (g: SuggestionGroup) => groups.some((other) => other !== g && other.from <= g.to && other.to >= g.from)
        for (const group of groups) {
            if (group.to > group.from) decorations.push(Decoration.inline(group.from, group.to, { class: 'ezco-mde-suggestion-del', 'data-suggestion': group.tip }))
            if (group.inserted) {
                decorations.push(Decoration.widget(group.to, () => {
                    const ins = document.createElement('span')
                    ins.className = 'ezco-mde-suggestion-ins'
                    ins.contentEditable = 'false'
                    ins.dataset.suggestion = group.tip
                    ins.textContent = group.inserted
                    return ins
                }, { side: 1, key: `ins-${group.tip}-${group.inserted}` }))
            }
            const named = overlaps(group)
            decorations.push(Decoration.widget(group.to, (view) => bar(view, storage, group, canAccept, named), { side: 2, key: `bar-${group.tip}-${canAccept}-${named}-${group.from}-${group.to}-${group.earlier.length}-${group.later.length}`, stopEvent: () => true, ignoreSelection: true }))
        }
        // A suggestion of this replica's that was rejected: shown where it
        // stood, struck and muted, with who rejected it, until put away.
        for (const notice of session.rejections()) {
            decorations.push(Decoration.widget(Math.min(notice.from, state.doc.content.size), (view) => rejected(view, storage, notice), { side: 1, key: `rejected-${notice.time}-${notice.from}`, stopEvent: () => true, ignoreSelection: true }))
        }
        // A commenter's own suggestions, in their own note: pending.
        if (share && !canAccept) {
            const pending = session.pendingOwn()
            if (pending.size > 0) {
                for (const run of session.authorsBetween(0, state.doc.content.size)) {
                    if (pending.has(run.hash)) decorations.push(Decoration.inline(run.from, run.to, { class: 'ezco-mde-suggestion-pending' }))
                }
            }
        }
        return DecorationSet.create(state.doc, decorations)
    }
    return new Plugin<DecorationSet>({
        key: suggestionsKey,
        state: {
            init: () => DecorationSet.empty,
            apply: (tr, set, _old, state) => (tr.getMeta(suggestionsKey) ? decorate(state) : tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
        },
        props: {
            decorations: (state) => suggestionsKey.getState(state),
            handleKeyDown: (view, event) => {
                // ↓ at the end of the block a suggestion stands in: its bar.
                if (event.key !== 'ArrowDown' || !view.endOfTextblock('down')) return false
                const { $head } = view.state.selection
                const end = $head.end()
                const bars = [...view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-bar')]
                const here = bars.find((dom) => {
                    const pos = view.posAtDOM(dom, 0)
                    return pos >= $head.start() && pos <= end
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
    port: LivePort
    seen: number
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
    const order: string[] = []
    for (const hash of members) {
        const held = byHash.get(hash)
        if (!held) continue
        const decoded = decodeChange(held.change.bytes)
        decoded.ops.forEach((op, i) => {
            const id = `${decoded.startOp + i}@${decoded.actor}`
            const o = op as { action: string; insert?: boolean; elemId?: string; value?: unknown }
            if (o.action === 'del' && o.elemId) {
                const at = order.indexOf(o.elemId)
                if (at >= 0) order.splice(at, 1)
            } else if (o.insert) {
                const after = o.elemId ? order.indexOf(o.elemId) : -1
                order.splice(after + 1, 0, id)
            }
        })
    }
    const at = order.indexOf(target)
    return at < 0 ? order.length : at + 1
}

/** The end of `key`'s latest suggestion (by its tip's time), or null. */
function latestSuggestionEnd(session: LiveSession, doc: PMNode, key: string): number | null {
    const time = new Map(session.suggestions().map((s) => [s.hash, s.time]))
    const theirs = suggestionGroups(session, doc).filter((group) => keyOfAuthor(group.author) === key)
    if (!theirs.length) return null
    return theirs.reduce((latest, group) => ((time.get(group.tip) ?? 0) >= (time.get(latest.tip) ?? 0) ? group : latest)).to
}

export function presence(editor: Editor, storage: LiveStorage, hueOf: (key: string) => number): Presence {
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
            if (pos === null || pos > state.doc.content.size) continue
            // A caret in the front matter (a note opened puts it at its
            // start, which is there) is drawn where the note's text begins:
            // the front matter's text is hidden at rest, and a caret in it
            // was drawn nowhere a person could see.
            const first = state.doc.firstChild
            if (first?.type.name === 'frontMatter' && pos <= first.nodeSize) pos = Math.min(first.nodeSize + 1, state.doc.content.size)
            const at = TextSelection.near(state.doc.resolve(pos)).head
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
                        const ins = dom.parentElement?.querySelector<HTMLElement>(`.ezco-mde-suggestion-ins[data-suggestion="${CSS.escape(tip)}"]`)
                        const textNode = ins?.firstChild
                        if (!ins || !textNode || textNode.nodeType !== Node.TEXT_NODE) return
                        // After the character it follows; at the words' end
                        // too, since the bar after them can take the empty
                        // caret box onto its own line.
                        const length = (textNode.textContent ?? '').length
                        const k = Math.min(Math.max(1, offset), length)
                        const range = document.createRange()
                        range.setStart(textNode, k - 1)
                        range.setEnd(textNode, k)
                        const rects = range.getClientRects()
                        const char = rects[rects.length - 1]
                        if (!char) return
                        const at = { left: char.right, top: char.top }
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
            const cursor = storage.session?.cursorAt(editor.state.selection.head)
            if (!cursor || cursor === sentCursor) return
            last = Date.now()
            sentCursor = cursor
            session.sendEphemeral({ t: 'presence', key: share.device.id, name: storage.nameOf(share.device.id) === 'You' ? shortName(share) : storage.nameOf(share.device.id), cursor })
        }
        if (immediately || now - last >= 100) {
            if (pending) clearTimeout(pending)
            go()
        } else if (!pending) pending = setTimeout(go, 100 - (now - last))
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
        }, 10_000)
        const sweep = setInterval(() => {
            const cutoff = Date.now() - 30_000
            let gone = false
            for (const [key, caret] of carets) if (caret.seen < cutoff) gone = carets.delete(key) || gone
            if (gone) redraw()
        }, 5000)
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
                },
            }
        },
    })

    return {
        plugin,
        receive(body, from) {
            // A peer leaving says so (a `MessagePort`'s close is not heard in
            // every browser), or that it left the note for another file
            // (`away`, live.ts): its caret goes.
            if (body.t === 'bye' || body.t === 'away') {
                for (const [key, caret] of carets) if (caret.port === from) carets.delete(key)
                redraw()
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
            carets.set(body.key, { key: body.key, name: String(body.name ?? body.key.slice(0, 8)).slice(0, 40), hue: hueOf(body.key), cursor: known?.cursor ?? body.cursor, next: body.cursor, port: from, seen: Date.now() })
            redraw()
        },
        prune() {
            const peers = new Set(storage.session?.peers() ?? [])
            let gone = false
            for (const [key, caret] of carets) if (!peers.has(caret.port)) gone = carets.delete(key) || gone
            if (gone) redraw()
        },
        send,
        redraw: () => {
            if (carets.size) redraw()
        },
        carets: () => [...carets.values()],
    }
}

/** What this device is called to the others: its grant's name, else its key's start. */
function shortName(share: { device: { id: string }; auth: { all(): { kind: string; subject?: string; name?: string }[] } }): string {
    const named = share.auth.all().find((record) => record.kind === 'grant' && record.subject === share.device.id && record.name)
    return named?.name ?? share.device.id.slice(0, 8)
}
