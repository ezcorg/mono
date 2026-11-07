// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import type { Node as PMNode, Slice } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { AttrStep, Mapping, ReplaceAroundStep, ReplaceStep, type Step } from '@tiptap/pm/transform'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { covers } from '@joinezco/vault'
import { fileReadMeta, loadedDocumentMeta, persistenceOf } from '../extensions/filesystem'
import { isDoodle } from '../extensions/doodle'
import { MARKDOWN_PASTE } from '../extensions/markdown-paste'
import { ACCEPTED_HERE, IMPORTED, PEER_CHANGE } from './sync-plugin'
import type { ShareStorage } from './share'

// ==============================================================================
// The owner's explicit acts, the only way a share grows (m5-share-coverage.md)
// ==============================================================================
//
// A share covers a file its owner names, and only by an explicit act of the
// person at the owner's replica: an embed, a picture or a doodle they typed
// or pasted into a covered note, or a suggestion they accepted here with ✓.
// The vault reads nothing from the note's versions (an owner's save says who
// saved, not who wrote), so this plugin says, transaction by transaction,
// what was named and how (`Follow.name`, `Follow.taint`), live or not.
//
// What is an act of naming, and what is not:
//
// - Typing and the editor's commands (a menu inserting an embed, an input
//   rule): this person's, as far as the text they replace is theirs too.
//   Each range inserted by this person this session is kept (`own`, mapped
//   through every change), and a part counts only where the range a step
//   replaced was empty or all theirs: completing a contributor's
//   `![[secr` is no naming.
// - A paste: this person's only when every part it brings is one the note
//   has never held from anyone else this session (at its load, or by any
//   act not this person's: \`others\`), and it came from outside the note
//   (the clipboard holds no editor slice) or from text of theirs copied
//   here (the copy's range all theirs). A move by dragging is never. When
//   unsure, it does not count. A paste is known by the DOM event, caught
//   in the capture phase on the document (before any of the editor's own
//   paste routes, some of which dispatch with no paste meta: the m5
//   acceptance's copy-and-paste leak), and by its metas.
// - Never: a peer's change (any session's, `PEER_CHANGE`, unless it is a
//   suggestion this person accepted, `ACCEPTED_HERE`), an undo or a redo
//   (history brings back what was there, whoever wrote it), a load, a
//   refresh (`loadedDocumentMeta`), a restore or an undo of one change
//   from the history panel, a tool's edit (`ezco-edit`), a fence reading its file,
//   the session's import of the file. What came in by any of these is
//   tainted: kept as named by someone else until this person names it.
//
// Only on the share's admin replica (where the vault and its follow are).

const coverageKey = new PluginKey<DecorationSet>('shareCoverage')

/** The parts of a fragment a share takes with it, as Markdown the vault's
 *  parser reads back: `![[target]]`, `![](<src>)`, a doodle's fence. */
function partsIn(node: { descendants(f: (n: PMNode) => boolean | void): void }, into = new Set<string>()): Set<string> {
    node.descendants((child) => {
        partOf(child, into)
        return true
    })
    return into
}
function partOf(node: PMNode, into: Set<string>): void {
    if (node.type.name === 'embed' && typeof node.attrs.target === 'string' && node.attrs.target.trim()) into.add(`![[${node.attrs.target}]]`)
    else if (node.type.name === 'image' && typeof node.attrs.src === 'string' && node.attrs.src.trim()) into.add(`![](<${node.attrs.src}>)`)
    else if (node.type.name === 'ezcodeBlock' && isDoodle(node.attrs)) into.add(`\`\`\`doodle ${node.attrs.file}\n\`\`\``)
}

/** How a transaction came to be. */
type Act = 'own' | 'other' | 'none'

/** Whether every character of `[from, to)` of `doc` is in `own`. */
function allOwn(doc: PMNode, own: DecorationSet, from: number, to: number): boolean {
    if (from >= to) return true
    // The marks' union, as sorted intervals (typing makes one per key).
    const spans: [number, number][] = []
    for (const mark of own.find(from, to).sort((x, y) => x.from - y.from)) {
        const last = spans[spans.length - 1]
        if (last && mark.from <= last[1]) last[1] = Math.max(last[1], mark.to)
        else spans.push([mark.from, mark.to])
    }
    let all = true
    doc.nodesBetween(from, to, (node, pos) => {
        if (!all) return false
        if (!node.isText && !node.isAtom) return true
        const a = Math.max(from, pos)
        const b = Math.min(to, pos + node.nodeSize)
        if (a < b && !spans.some(([x, y]) => x <= a && y >= b)) all = false
        return false
    })
    return all
}

const sliceKey = (slice: Slice) => JSON.stringify(slice.content.toJSON() ?? null)

export function coveragePlugin(editor: Editor, storage: ShareStorage): Plugin<DecorationSet> {
    const followsOf = (note: string) =>
        storage
            .shares()
            .map((state) => state.share)
            .filter((share) => !!share.following && covers(share.role, 'admin') && share.covers(note))
            .map((share) => share.following!)
    /** A paste or a drop under way: whether what it brings is this
     *  person's (set by the DOM event, read by the transactions it makes). */
    let pasting: { own: boolean; internal: boolean } | null = null
    let pastingTimer: ReturnType<typeof setTimeout> | undefined
    /** The parts each note has held from anyone but this person this
     *  session: at its load, and by every act not this person's. */
    const others = new Map<string, Set<string>>()
    const othersOf = (note: string) => others.get(note) ?? others.set(note, new Set()).get(note)!
    /** What this person last copied or cut here, and whether it was all theirs. */
    let copied: { key: string; own: boolean } | null = null
    const tell = (named: Set<string>, tainted: Set<string>, strict: boolean) => {
        const note = persistenceOf(editor)?.options.filepath
        if (!note || (!named.size && !tainted.size)) return
        for (const follow of followsOf(note)) {
            if (tainted.size) void follow.taint(note, [...tainted].join('\n\n'))
            if (named.size) void follow.name(note, [...named].join('\n\n'), { strict })
        }
    }
    const actOf = (tr: Transaction): Act => {
        if (tr.getMeta(loadedDocumentMeta) || tr.getMeta(fileReadMeta) || tr.getMeta(IMPORTED)) return 'none'
        if (tr.getMeta(PEER_CHANGE)) return tr.getMeta(ACCEPTED_HERE) ? 'own' : 'other'
        if (tr.getMeta('history$')) return 'other'
        // A restore or an undo of one change from the history panel, or an
        // edit by a tool (\`edits.ts\`): text from elsewhere, not typed here.
        if (tr.getMeta('ezco-edit')) return 'other'
        if (pasting || tr.getMeta('paste') || tr.getMeta(MARKDOWN_PASTE) || tr.getMeta('uiEvent') === 'paste' || tr.getMeta('uiEvent') === 'drop') return pasting?.own ? 'own' : 'other'
        return 'own'
    }
    const copy = (view: { state: EditorState }) => {
        const { from, to } = view.state.selection
        const own = coverageKey.getState(view.state) ?? DecorationSet.empty
        copied = { key: sliceKey(view.state.selection.content()), own: allOwn(view.state.doc, own, from, to) }
        return false
    }
    const paste = (event: ClipboardEvent | DragEvent, drop: boolean) => {
        const data = 'clipboardData' in event ? event.clipboardData : (event as DragEvent).dataTransfer
        const internal = /data-pm-slice/.test(data?.getData('text/html') ?? '')
        // From outside the note, this person's; from the note, only text of
        // theirs they copied (checked against the slice in `apply`); a drag
        // within the note is a move.
        pasting = { own: !internal ? true : !drop && !!copied?.own, internal }
        // Kept until the paste's transaction has come: ProseMirror takes a
        // paste whose data it cannot read at once (Chromium, now and then)
        // through a hidden element, a moment later. A second at most.
        clearTimeout(pastingTimer)
        pastingTimer = setTimeout(() => (pasting = null), 1000)
        return false
    }
    return new Plugin<DecorationSet>({
        key: coverageKey,
        state: {
            init: () => DecorationSet.empty,
            apply(tr, own, _old, next) {
                if (!tr.docChanged) return own
                const note = persistenceOf(editor)?.options.filepath
                const tracked = !!note && followsOf(note).length > 0
                let act = actOf(tr)
                const known = note ? othersOf(note) : new Set<string>()
                // A note read in: everything in it is someone's, not this act's.
                if (tr.getMeta(loadedDocumentMeta)) for (const part of partsIn(next.doc)) known.add(part)
                const pasted = !!pasting || !!tr.getMeta('paste') || !!tr.getMeta(MARKDOWN_PASTE) || tr.getMeta('uiEvent') === 'paste' || tr.getMeta('uiEvent') === 'drop'
                if (act === 'own' && pasted) {
                    const brought = new Set<string>()
                    for (const step of tr.steps) if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) partsIn((step as unknown as { slice: Slice }).slice.content, brought)
                    // Any part the note held from someone else: not this
                    // person's to name by pasting it.
                    if ([...brought].some((part) => known.has(part))) act = 'other'
                    // An internal paste: only the slice of theirs they copied.
                    if (pasting?.internal && (!copied?.own || tr.steps.some((step) => step instanceof ReplaceStep && step.slice.size > 0 && sliceKey(step.slice) !== copied!.key))) act = 'other'
                }
                const named = new Set<string>()
                const tainted = new Set<string>()
                let set = own
                tr.steps.forEach((step: Step, i) => {
                    const before = tr.docs[i]
                    const after = tr.docs[i + 1] ?? tr.doc
                    if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
                        const { from, to } = step as unknown as { from: number; to: number }
                        const slice = (step as unknown as { slice: Slice }).slice
                        const mine = act === 'own' && (step instanceof ReplaceAroundStep || allOwn(before, set, from, to))
                        set = set.map(new Mapping([step.getMap()]), after)
                        const parts = partsIn(slice.content)
                        for (const part of parts) (mine ? named : act === 'none' ? known : tainted).add(part)
                        if (mine && slice.size > 0) {
                            const start = step.getMap().map(from, -1)
                            const end = Math.min(after.content.size, start + slice.size)
                            if (start < end) set = set.add(after, [Decoration.inline(start, end, {}, { own: true })])
                        }
                    } else {
                        set = set.map(new Mapping([step.getMap()]), after)
                        // An attribute set (an embed retargeted): the node's part.
                        if (step instanceof AttrStep && act !== 'none') {
                            const node = after.nodeAt((step as unknown as { pos: number }).pos)
                            if (node) {
                                const parts = new Set<string>()
                                partOf(node, parts)
                                for (const part of parts) (act === 'own' ? named : tainted).add(part)
                            }
                        }
                    }
                })
                for (const part of tainted) known.add(part)
                // The paste's own transaction has come: what follows is not it.
                if (pasting && (tr.getMeta('paste') || tr.getMeta(MARKDOWN_PASTE) || tr.getMeta('uiEvent') === 'paste' || tr.getMeta('uiEvent') === 'drop')) {
                    const done = pasting
                    queueMicrotask(() => {
                        if (pasting === done) pasting = null
                    })
                }
                if (tracked) {
                    // Only what is in the note now (a part typed and taken out
                    // again in one change names nothing).
                    const now = partsIn(next.doc)
                    for (const part of [...named]) if (!now.has(part)) named.delete(part)
                    queueMicrotask(() => tell(named, tainted, pasted))
                }
                return set
            },
        },
        view(view) {
            // In the capture phase, on the document: ahead of every handler
            // of the editor's (a paste route of its own may dispatch with no
            // paste meta, and a copy handler may stop the event).
            const inEditor = (event: Event) => event.target instanceof Node && view.dom.contains(event.target)
            const onCopy = (event: Event) => void (inEditor(event) && copy(view))
            const onPaste = (event: Event) => void (inEditor(event) && paste(event as ClipboardEvent, false))
            const onDrop = (event: Event) => void (inEditor(event) && paste(event as DragEvent, true))
            const doc = view.dom.ownerDocument
            doc.addEventListener('copy', onCopy, true)
            doc.addEventListener('cut', onCopy, true)
            doc.addEventListener('paste', onPaste, true)
            doc.addEventListener('drop', onDrop, true)
            return {
                destroy() {
                    doc.removeEventListener('copy', onCopy, true)
                    doc.removeEventListener('cut', onCopy, true)
                    doc.removeEventListener('paste', onPaste, true)
                    doc.removeEventListener('drop', onDrop, true)
                },
            }
        },
    })
}
